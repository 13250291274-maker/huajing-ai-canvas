'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_CHUNK_BYTES = 1024 * 1024;
const COLD_ROOT_NAME = 'huajing-cold-backup';

function normalizeComparePath(value, pathApi = path) {
  const resolved = pathApi.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function pathsOverlap(left, right, pathApi = path) {
  const a = normalizeComparePath(left, pathApi);
  const b = normalizeComparePath(right, pathApi);
  if (a === b) return true;
  const sep = pathApi.sep;
  const aWithSep = a.endsWith(sep) ? a : `${a}${sep}`;
  const bWithSep = b.endsWith(sep) ? b : `${b}${sep}`;
  return aWithSep.startsWith(bWithSep) || bWithSep.startsWith(aWithSep);
}

async function assertSafeColdBackupDirectory(targetDir, { forbiddenRoots = [], fsApi = fs, pathApi = path } = {}) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    throw new TypeError('冷备份目标目录不能为空。');
  }
  const trimmed = targetDir.trim();
  if (/^\\\\/.test(trimmed) || !pathApi.isAbsolute(trimmed)) {
    throw new RangeError('冷备份目录必须是本地绝对路径，禁止使用 UNC 网络路径。');
  }
  const lstat = await fsApi.lstat(trimmed);
  if (lstat.isSymbolicLink()) {
    throw new RangeError('禁止使用符号链接作为冷备份目标目录。');
  }
  if (!lstat.isDirectory()) {
    throw new RangeError('冷备份目标路径必须是目录。');
  }
  const resolvedTarget = await fsApi.realpath(trimmed);
  for (const root of Array.isArray(forbiddenRoots) ? forbiddenRoots : []) {
    if (typeof root !== 'string' || !root.trim()) continue;
    let resolvedForbidden;
    try {
      resolvedForbidden = await fsApi.realpath(root);
    } catch {
      resolvedForbidden = pathApi.resolve(root);
    }
    if (pathsOverlap(resolvedTarget, resolvedForbidden, pathApi)) {
      throw new RangeError('冷备份目录不能与安装目录或 data 数据目录重叠。');
    }
  }
  return resolvedTarget;
}

function assertSha256(value) {
  const normalized = String(value || '').toLowerCase();
  if (!SHA256_PATTERN.test(normalized)) throw new TypeError('对象 SHA-256 格式无效。');
  return normalized;
}

function bytesFrom(input) {
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (Array.isArray(input)) return Buffer.from(input);
  return null;
}

function objectPathParts(sha256) {
  return [sha256.slice(0, 2), `${sha256}.blob`];
}

function createAutoBackupSink({
  dialog,
  getOwner = () => undefined,
  getForbiddenRoots = () => [],
  fsApi = fs,
  pathApi = path,
  uuid = randomUUID,
  now = () => Date.now()
} = {}) {
  const jobs = new Map();
  let shuttingDown = false;

  async function resolveSafeBase(targetDir) {
    const resolved = await assertSafeColdBackupDirectory(targetDir, {
      forbiddenRoots: getForbiddenRoots(),
      fsApi,
      pathApi
    });
    return {
      targetDir: resolved,
      coldRoot: pathApi.join(resolved, COLD_ROOT_NAME),
      objectsDir: pathApi.join(resolved, COLD_ROOT_NAME, 'objects'),
      snapshotsDir: pathApi.join(resolved, COLD_ROOT_NAME, 'snapshots')
    };
  }

  async function selectDirectory() {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') {
      throw new TypeError('冷备份目录选择服务不可用。');
    }
    const result = await dialog.showOpenDialog(getOwner(), {
      title: '选择自动增量冷备份目录（需在安装目录外）',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result?.canceled || !result?.filePaths?.[0]) {
      return { canceled: true, directory: null };
    }
    const safeDir = await assertSafeColdBackupDirectory(result.filePaths[0], {
      forbiddenRoots: getForbiddenRoots(),
      fsApi,
      pathApi
    });
    return { canceled: false, directory: safeDir };
  }

  async function checkObjects(sender, { targetDir, digests = [] } = {}) {
    const base = await resolveSafeBase(targetDir);
    const missingSha256 = [];
    for (const item of Array.isArray(digests) ? digests : []) {
      const sha256 = assertSha256(item?.sha256);
      const expectedSize = Number(item?.size);
      const filePath = pathApi.join(base.objectsDir, ...objectPathParts(sha256));
      try {
        const stat = await fsApi.stat(filePath);
        if (!stat.isFile() || (Number.isSafeInteger(expectedSize) && stat.size !== expectedSize)) {
          missingSha256.push(sha256);
        }
      } catch {
        missingSha256.push(sha256);
      }
    }
    return { missingSha256 };
  }

  async function begin(sender, { targetDir, snapshotId, keepN = 5 } = {}) {
    if (shuttingDown) throw new Error('冷备份服务正在关闭。');
    const base = await resolveSafeBase(targetDir);
    const id = typeof snapshotId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(snapshotId)
      ? snapshotId
      : `snap-${now()}-${uuid().slice(0, 8)}`;
    const boundedKeepN = Math.max(1, Math.min(30, Number.isSafeInteger(keepN) ? keepN : 5));

    await fsApi.mkdir(base.objectsDir, { recursive: true });
    await fsApi.mkdir(base.snapshotsDir, { recursive: true });

    const finalDir = pathApi.join(base.snapshotsDir, id);
    const partialDir = pathApi.join(base.snapshotsDir, `${id}.partial`);
    await fsApi.rm(partialDir, { recursive: true, force: true });
    await fsApi.mkdir(partialDir, { recursive: true });

    const jobId = uuid();
    jobs.set(jobId, {
      jobId,
      sender,
      snapshotId: id,
      keepN: boundedKeepN,
      base,
      partialDir,
      finalDir,
      activeObject: null,
      writtenObjects: [],
      cancelled: false
    });
    return { jobId, snapshotId: id };
  }

  function assertJob(sender, jobId) {
    const job = jobs.get(jobId);
    if (!job || job.sender !== sender) throw new Error('冷备份任务不存在或来源无效。');
    if (job.cancelled || shuttingDown) throw new Error('冷备份任务已中止。');
    return job;
  }

  async function writeObjectChunk(sender, { jobId, sha256, offset, totalBytes, bytes } = {}) {
    const job = assertJob(sender, jobId);
    const normalizedSha = assertSha256(sha256);
    if (!Number.isSafeInteger(totalBytes) || totalBytes < 0 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new RangeError('冷备份分块偏移或大小无效。');
    }
    const buf = bytesFrom(bytes);
    if (!buf || buf.length > MAX_CHUNK_BYTES) throw new RangeError('冷备份分块数据无效。');

    if (!job.activeObject || job.activeObject.sha256 !== normalizedSha) {
      if (job.activeObject) throw new Error('必须先完成当前对象的写入。');
      const [prefix, fileName] = objectPathParts(normalizedSha);
      const bucketDir = pathApi.join(job.base.objectsDir, prefix);
      await fsApi.mkdir(bucketDir, { recursive: true });
      const tempPath = pathApi.join(bucketDir, `${fileName}.${job.jobId}.part`);
      const handle = await fsApi.open(tempPath, 'w');
      job.activeObject = {
        sha256: normalizedSha,
        totalBytes,
        offset: 0,
        hash: createHash('sha256'),
        tempPath,
        finalPath: pathApi.join(bucketDir, fileName),
        handle
      };
    }
    const obj = job.activeObject;
    if (offset !== obj.offset || offset + buf.length > obj.totalBytes) {
      throw new RangeError('冷备份对象分块偏移不连续。');
    }
    if (buf.length > 0) {
      await obj.handle.write(buf, 0, buf.length, offset);
      obj.hash.update(buf);
      obj.offset += buf.length;
    }
    return { accepted: true, nextOffset: obj.offset };
  }

  async function finishObject(sender, { jobId, sha256 } = {}) {
    const job = assertJob(sender, jobId);
    const normalizedSha = assertSha256(sha256);
    const obj = job.activeObject;
    if (!obj || obj.sha256 !== normalizedSha) throw new Error('没有匹配的活动对象。');
    try {
      if (obj.offset !== obj.totalBytes) throw new Error('对象写入尚未完整。');
      const actualSha = obj.hash.digest('hex');
      if (actualSha !== normalizedSha) throw new Error('冷备份对象 SHA-256 校验失败。');
      await obj.handle.sync();
      await obj.handle.close();
      obj.handle = null;
      try {
        await fsApi.stat(obj.finalPath);
        await fsApi.unlink(obj.tempPath).catch(() => {});
      } catch {
        await fsApi.rename(obj.tempPath, obj.finalPath);
      }
      job.writtenObjects.push(normalizedSha);
      job.activeObject = null;
      return { accepted: true, sha256: normalizedSha };
    } catch (error) {
      if (obj.handle) await obj.handle.close().catch(() => {});
      await fsApi.unlink(obj.tempPath).catch(() => {});
      job.activeObject = null;
      throw error;
    }
  }

  async function writeSnapshotJson(sender, { jobId, name, content } = {}) {
    const job = assertJob(sender, jobId);
    if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,100}\.json$/.test(name)) {
      throw new TypeError('快照 JSON 文件名无效。');
    }
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    await fsApi.writeFile(pathApi.join(job.partialDir, name), text, 'utf8');
    return { accepted: true };
  }

  async function pruneSnapshotsAndGcObjects(base, keepN) {
    const entries = await fsApi.readdir(base.snapshotsDir, { withFileTypes: true });
    const completed = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.endsWith('.partial')) continue;
      const manifestPath = pathApi.join(base.snapshotsDir, entry.name, 'manifest.json');
      try {
        const raw = await fsApi.readFile(manifestPath, 'utf8');
        const manifest = JSON.parse(raw);
        completed.push({ name: entry.name, createdAtMs: Date.parse(manifest.createdAt) || 0, manifest });
      } catch {
        // Ignore unreadable directories during pruning.
      }
    }
    completed.sort((a, b) => b.createdAtMs - a.createdAtMs || b.name.localeCompare(a.name));
    const kept = completed.slice(0, keepN);
    const evicted = completed.slice(keepN);

    for (const old of evicted) {
      await fsApi.rm(pathApi.join(base.snapshotsDir, old.name), { recursive: true, force: true });
    }

    const referencedSha = new Set();
    for (const snap of kept) {
      for (const ref of Array.isArray(snap.manifest?.objectRefs) ? snap.manifest.objectRefs : []) {
        if (typeof ref?.sha256 === 'string') referencedSha.add(ref.sha256.toLowerCase());
      }
    }

    let gcDeletedObjects = 0;
    const buckets = await fsApi.readdir(base.objectsDir, { withFileTypes: true }).catch(() => []);
    for (const bucket of buckets) {
      if (!bucket.isDirectory()) continue;
      const bucketPath = pathApi.join(base.objectsDir, bucket.name);
      const files = await fsApi.readdir(bucketPath, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.blob')) continue;
        const sha = file.name.slice(0, -'.blob'.length).toLowerCase();
        if (!referencedSha.has(sha)) {
          await fsApi.unlink(pathApi.join(bucketPath, file.name)).catch(() => {});
          gcDeletedObjects += 1;
        }
      }
    }
    return { keptCount: kept.length, evictedCount: evicted.length, gcDeletedObjects };
  }

  async function finish(sender, { jobId, manifest } = {}) {
    const job = assertJob(sender, jobId);
    if (job.activeObject) throw new Error('尚有未完成的对象写入。');
    const serialized = JSON.stringify({
      format: 'huajing-auto-cold-backup',
      formatVersion: 1,
      snapshotId: job.snapshotId,
      createdAt: manifest?.createdAt || new Date(now()).toISOString(),
      objectRefs: Array.isArray(manifest?.objectRefs) ? manifest.objectRefs : [],
      summary: manifest?.summary || {}
    }, null, 2);
    await fsApi.writeFile(pathApi.join(job.partialDir, 'manifest.json'), serialized, 'utf8');
    await fsApi.rename(job.partialDir, job.finalDir);
    const gcStats = await pruneSnapshotsAndGcObjects(job.base, job.keepN);
    jobs.delete(jobId);
    return {
      status: 'completed',
      snapshotId: job.snapshotId,
      snapshotDir: job.finalDir,
      ...gcStats
    };
  }

  async function cleanupJob(job) {
    job.cancelled = true;
    if (job.activeObject?.handle) await job.activeObject.handle.close().catch(() => {});
    if (job.activeObject?.tempPath) await fsApi.unlink(job.activeObject.tempPath).catch(() => {});
    job.activeObject = null;
    await fsApi.rm(job.partialDir, { recursive: true, force: true }).catch(() => {});
    jobs.delete(job.jobId);
  }

  async function cancel(sender, { jobId } = {}) {
    const job = jobs.get(jobId);
    if (!job || job.sender !== sender) return { status: 'ignored' };
    await cleanupJob(job);
    return { status: 'cancelled' };
  }

  async function listSnapshots(sender, { targetDir } = {}) {
    const base = await resolveSafeBase(targetDir);
    const entries = await fsApi.readdir(base.snapshotsDir, { withFileTypes: true }).catch(() => []);
    const snapshots = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.endsWith('.partial')) continue;
      try {
        const raw = await fsApi.readFile(pathApi.join(base.snapshotsDir, entry.name, 'manifest.json'), 'utf8');
        snapshots.push(JSON.parse(raw));
      } catch {
        // Skip corrupt snapshot directory.
      }
    }
    snapshots.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
    return { snapshots };
  }

  async function shutdown() {
    shuttingDown = true;
    for (const job of [...jobs.values()]) {
      await cleanupJob(job).catch(() => {});
    }
  }

  return Object.freeze({
    selectDirectory,
    checkObjects,
    begin,
    writeObjectChunk,
    finishObject,
    writeSnapshotJson,
    finish,
    cancel,
    listSnapshots,
    shutdown
  });
}

module.exports = {
  assertSafeColdBackupDirectory,
  createAutoBackupSink
};
