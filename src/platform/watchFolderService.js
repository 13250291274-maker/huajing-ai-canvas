'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_WATCH_FILE_BYTES = 50 * 1024 * 1024;
const DEFAULT_STABLE_WAIT_MS = 400;
const DEFAULT_POLL_INTERVAL_MS = 1500;

function normalizeComparePath(value, pathApi = path) {
  const resolved = pathApi.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function pathsOverlap(left, right, pathApi = path) {
  const a = normalizeComparePath(left, pathApi);
  const b = normalizeComparePath(right, pathApi);
  if (a === b) return true;
  const sep = pathApi.sep;
  return (a.endsWith(sep) ? a : `${a}${sep}`).startsWith(b.endsWith(sep) ? b : `${b}${sep}`)
    || (b.endsWith(sep) ? b : `${b}${sep}`).startsWith(a.endsWith(sep) ? a : `${a}${sep}`);
}

function detectImageMimeFromHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function shouldIgnoreFileName(fileName) {
  if (typeof fileName !== 'string' || !fileName) return true;
  if (fileName.startsWith('.') || fileName.startsWith('~')) return true;
  if (/\.(tmp|part|crdownload|partial|swp)$/i.test(fileName)) return true;
  return false;
}

async function assertSafeWatchDirectory(targetDir, { forbiddenRoots = [], fsApi = fs, pathApi = path } = {}) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    throw new TypeError('监听目录不能为空。');
  }
  const trimmed = targetDir.trim();
  if (/^\\\\/.test(trimmed) || !pathApi.isAbsolute(trimmed)) {
    throw new RangeError('监听目录必须是本地绝对路径，禁止使用 UNC 网络路径。');
  }
  const lstat = await fsApi.lstat(trimmed);
  if (lstat.isSymbolicLink()) {
    throw new RangeError('禁止将符号链接设为监听目录。');
  }
  if (!lstat.isDirectory()) {
    throw new RangeError('监听路径必须是目录。');
  }
  const resolved = await fsApi.realpath(trimmed);
  for (const root of Array.isArray(forbiddenRoots) ? forbiddenRoots : []) {
    if (typeof root !== 'string' || !root.trim()) continue;
    let resolvedForbidden;
    try {
      resolvedForbidden = await fsApi.realpath(root);
    } catch {
      resolvedForbidden = pathApi.resolve(root);
    }
    if (pathsOverlap(resolved, resolvedForbidden, pathApi)) {
      throw new RangeError('禁止监听程序安装目录、data 或下载目录，防止循环导入。');
    }
  }
  return resolved;
}

function createWatchFolderService({
  dialog,
  getOwner = () => undefined,
  getForbiddenRoots = () => [],
  onFileReady = async () => {},
  onStatus = () => {},
  fsApi = fs,
  fsSyncApi = fsSync,
  pathApi = path,
  stableWaitMs = DEFAULT_STABLE_WAIT_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS
} = {}) {
  let state = {
    enabled: false,
    directory: '',
    includeExisting: false,
    lastError: ''
  };
  let watcher = null;
  let pollTimer = null;
  const pendingStabilize = new Map();
  const seenHashes = new Set();
  const seenSnapshots = new Map();
  let closed = false;

  function publishStatus() {
    try {
      onStatus({ ...state });
    } catch {
      // Status listeners cannot break watcher.
    }
  }

  function clearWatchers() {
    if (watcher) {
      try { watcher.close(); } catch {}
      watcher = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const timer of pendingStabilize.values()) clearTimeout(timer);
    pendingStabilize.clear();
  }

  async function processCandidateFile(filePath) {
    if (closed || !state.enabled) return;
    const fileName = pathApi.basename(filePath);
    if (shouldIgnoreFileName(fileName)) return;

    let stat;
    try {
      const lstat = await fsApi.lstat(filePath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) return;
      stat = lstat;
    } catch {
      return;
    }
    if (stat.size < 12 || stat.size > MAX_WATCH_FILE_BYTES) return;

    const prevSig = seenSnapshots.get(filePath);
    const sig = `${stat.size}:${Math.round(stat.mtimeMs)}`;
    if (prevSig === sig) return;

    // Schedule stability re-check after stableWaitMs.
    if (pendingStabilize.has(filePath)) {
      clearTimeout(pendingStabilize.get(filePath));
    }
    const timer = setTimeout(() => {
      pendingStabilize.delete(filePath);
      void finalizeStableFile(filePath, sig);
    }, stableWaitMs);
    pendingStabilize.set(filePath, timer);
  }

  async function finalizeStableFile(filePath, expectedSig) {
    if (closed || !state.enabled) return;
    let stat;
    try {
      const lstat = await fsApi.lstat(filePath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) return;
      stat = lstat;
    } catch {
      return;
    }
    const currentSig = `${stat.size}:${Math.round(stat.mtimeMs)}`;
    if (currentSig !== expectedSig) {
      // Still changing; wait for next settle cycle.
      void processCandidateFile(filePath);
      return;
    }

    let bytes;
    try {
      bytes = await fsApi.readFile(filePath);
    } catch {
      return;
    }
    if (bytes.length !== stat.size || bytes.length < 12 || bytes.length > MAX_WATCH_FILE_BYTES) return;
    const mimeType = detectImageMimeFromHeader(bytes);
    if (!mimeType) return;

    const sha256 = createHash('sha256').update(bytes).digest('hex');
    seenSnapshots.set(filePath, currentSig);
    if (seenHashes.has(sha256)) return;
    seenHashes.add(sha256);
    if (seenHashes.size > 500) {
      const oldest = seenHashes.values().next().value;
      seenHashes.delete(oldest);
    }

    try {
      await onFileReady({
        filePath,
        fileName: pathApi.basename(filePath),
        mimeType,
        sizeBytes: bytes.length,
        sha256,
        bytes
      });
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error);
      publishStatus();
    }
  }

  async function scanDirectoryOnce() {
    if (closed || !state.enabled || !state.directory) return;
    const entries = await fsApi.readdir(state.directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      void processCandidateFile(pathApi.join(state.directory, entry.name));
    }
  }

  async function seedExistingFiles() {
    if (!state.directory) return;
    const entries = await fsApi.readdir(state.directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = pathApi.join(state.directory, entry.name);
      const stat = await fsApi.lstat(full).catch(() => null);
      if (stat?.isFile()) {
        seenSnapshots.set(full, `${stat.size}:${Math.round(stat.mtimeMs)}`);
      }
    }
  }

  async function selectDirectory() {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
      throw new TypeError('监听文件夹选择服务不可用。');
    }
    const result = await dialog.showOpenDialog(getOwner(), {
      title: '选择自动入画布监听目录',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result?.canceled || !result?.filePaths?.[0]) {
      return { canceled: true, directory: null };
    }
    const safeDir = await assertSafeWatchDirectory(result.filePaths[0], {
      forbiddenRoots: getForbiddenRoots(),
      fsApi,
      pathApi
    });
    return { canceled: false, directory: safeDir };
  }

  async function setConfig({ enabled, directory, includeExisting = false } = {}) {
    if (closed) throw new Error('监听服务已关闭。');
    clearWatchers();
    seenSnapshots.clear();

    const nextEnabled = Boolean(enabled);
    const nextDir = typeof directory === 'string' ? directory.trim() : state.directory;
    state = {
      enabled: nextEnabled,
      directory: nextDir,
      includeExisting: Boolean(includeExisting),
      lastError: ''
    };

    if (!nextEnabled || !nextDir) {
      state.enabled = false;
      publishStatus();
      return { ...state };
    }

    const safeDir = await assertSafeWatchDirectory(nextDir, {
      forbiddenRoots: getForbiddenRoots(),
      fsApi,
      pathApi
    });
    state.directory = safeDir;
    if (!state.includeExisting) {
      await seedExistingFiles();
    } else {
      await scanDirectoryOnce();
    }

    try {
      watcher = fsSyncApi.watch(safeDir, (_eventType, fileName) => {
        if (!fileName) {
          void scanDirectoryOnce();
          return;
        }
        void processCandidateFile(pathApi.join(safeDir, String(fileName)));
      });
      watcher.on?.('error', (err) => {
        state.lastError = err instanceof Error ? err.message : String(err);
        publishStatus();
      });
    } catch {
      // Poll fallback covers platforms/environments without native watch.
    }

    if (pollIntervalMs > 0) {
      pollTimer = setInterval(() => {
        void scanDirectoryOnce();
      }, pollIntervalMs);
    }

    publishStatus();
    return { ...state };
  }

  function getStatus() {
    return { ...state };
  }

  async function shutdown() {
    closed = true;
    state.enabled = false;
    clearWatchers();
  }

  return Object.freeze({
    selectDirectory,
    setConfig,
    getStatus,
    scanDirectoryOnce,
    shutdown
  });
}

module.exports = {
  MAX_WATCH_FILE_BYTES,
  detectImageMimeFromHeader,
  shouldIgnoreFileName,
  assertSafeWatchDirectory,
  createWatchFolderService
};
