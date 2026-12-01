'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_MIN_AGE_MS = 60 * 60 * 1000;
const DEFAULT_PROTECTED_NAMES = ['huajing-ai-canvas-agent-test'];

function isInsideRoot(rootPath, targetPath, pathApi = path) {
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const prefix = normRoot.endsWith(pathApi.sep) ? normRoot : `${normRoot}${pathApi.sep}`;
  return normTarget.startsWith(prefix);
}

function createTempCacheCleaner({
  getTempRoot,
  minAgeMs = DEFAULT_MIN_AGE_MS,
  protectedNames = DEFAULT_PROTECTED_NAMES,
  fsApi = fs,
  pathApi = path,
  now = () => Date.now()
} = {}) {
  if (typeof getTempRoot !== 'function') throw new TypeError('必须提供 getTempRoot 函数。');
  const protectedSet = new Set((Array.isArray(protectedNames) ? protectedNames : DEFAULT_PROTECTED_NAMES).map((n) => n.toLowerCase()));

  async function resolveTempRoot() {
    const raw = getTempRoot();
    if (typeof raw !== 'string' || !raw.trim()) throw new TypeError('临时目录路径无效。');
    return fsApi.realpath(raw);
  }

  async function scanTemp() {
    const root = await resolveTempRoot();
    const cutoffMs = now() - minAgeMs;
    const entries = [];
    let totalBytes = 0;

    async function walk(dirPath, isRoot = false) {
      const dirents = await fsApi.readdir(dirPath, { withFileTypes: true }).catch(() => []);
      for (const dirent of dirents) {
        if (isRoot && protectedSet.has(dirent.name.toLowerCase())) continue;
        const fullPath = pathApi.join(dirPath, dirent.name);
        let lstat;
        try {
          lstat = await fsApi.lstat(fullPath);
        } catch {
          continue;
        }
        if (lstat.isSymbolicLink()) continue;
        const resolved = await fsApi.realpath(fullPath).catch(() => null);
        if (!resolved || !isInsideRoot(root, resolved, pathApi)) continue;

        if (lstat.isDirectory()) {
          await walk(resolved, false);
          continue;
        }
        if (lstat.isFile() && lstat.mtimeMs <= cutoffMs) {
          const relPath = pathApi.relative(root, resolved).replace(/\\/g, '/');
          entries.push({ path: relPath, size: lstat.size, mtimeMs: lstat.mtimeMs });
          totalBytes += lstat.size;
        }
      }
    }

    await walk(root, true);
    return { tempRoot: root, itemCount: entries.length, totalBytes, entries };
  }

  async function cleanTemp({ paths = null } = {}) {
    const root = await resolveTempRoot();
    const scanned = await scanTemp();
    const allowSet = Array.isArray(paths) ? new Set(paths) : null;
    const cutoffMs = now() - minAgeMs;
    let deletedCount = 0;
    let freedBytes = 0;

    for (const entry of scanned.entries) {
      if (allowSet && !allowSet.has(entry.path)) continue;
      const topSegment = entry.path.split('/')[0] || '';
      if (protectedSet.has(topSegment.toLowerCase())) continue;
      const candidate = pathApi.join(root, ...entry.path.split('/'));
      let lstat;
      try {
        lstat = await fsApi.lstat(candidate);
      } catch {
        continue;
      }
      if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.mtimeMs > cutoffMs) continue;
      const resolved = await fsApi.realpath(candidate).catch(() => null);
      if (!resolved || !isInsideRoot(root, resolved, pathApi)) continue;
      try {
        await fsApi.unlink(resolved);
        deletedCount += 1;
        freedBytes += lstat.size;
      } catch {
        // Ignore locked active temp file.
      }
    }

    return { deletedCount, freedBytes };
  }

  return Object.freeze({ scanTemp, cleanTemp });
}

module.exports = {
  createTempCacheCleaner
};
