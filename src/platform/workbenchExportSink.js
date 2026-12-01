'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const MAX_CHUNK_BYTES = 1024 * 1024;
const MAX_VOLUME_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_VOLUME_FILES = 5000;
const PARTIAL_MARKER_BYTES = 4096;
const MAX_WINDOWS_PATH_LENGTH = 240;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value >>> 0;
});

function crc32Update(crc, bytes) {
  let value = crc;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

function crc32Hex(value) {
  return (value >>> 0).toString(16).padStart(8, '0');
}

function safeFolderName(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 96
    && value === value.trim()
    && !/[<>:"/\\|?*\x00-\x1f]/.test(value)
    && !/[. ]$/.test(value)
    && value !== '.'
    && value !== '..'
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

function safePathSegment(segment) {
  return typeof segment === 'string'
    && segment.length > 0
    && segment !== '.'
    && segment !== '..'
    && !/[<>:"/\\|?*\x00-\x1f]/.test(segment)
    && !/[. ]$/.test(segment)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment);
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || value.length > 240 || value.includes('\\') || value.includes('\0')) return false;
  const parts = value.split('/');
  if (parts[0] !== 'images') return false;
  if (parts.length === 2) return safePathSegment(parts[1]);
  if (parts.length === 3) return safePathSegment(parts[1]) && safePathSegment(parts[2]);
  return false;
}

function validatePlan(plan) {
  if (!plan || plan.valid !== true || !['directory', 'zip'].includes(plan.mode)) throw new TypeError('导出计划无效。');
  if (typeof plan.exportId !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(plan.exportId)) throw new TypeError('导出编号无效。');
  if (!safeFolderName(plan.outputName)) throw new TypeError('导出文件夹名称无效。');
  if (!plan.selection || typeof plan.selection.scope !== 'string' || !plan.selection.scope.trim() || !Array.isArray(plan.selection.ids)
    || plan.selection.ids.some((id) => typeof id !== 'string' || !id.trim() || id.length > 256)
    || new Set(plan.selection.ids).size !== plan.selection.ids.length) throw new TypeError('导出选择无效。');
  if (!Array.isArray(plan.items) || !Array.isArray(plan.missing) || !Array.isArray(plan.errors)) throw new TypeError('导出文件清单无效。');
  if (plan.errors.length || !['block', 'skip'].includes(plan.missingPolicy)
    || (plan.missing.length && plan.missingPolicy !== 'skip')
    || typeof plan.includePrompts !== 'boolean') throw new TypeError('导出计划的缺失项或提示词选项无效。');

  const assets = new Set();
  const paths = new Set();
  const itemById = new Map();
  for (const item of plan.items) {
    if (!item || typeof item.assetId !== 'string' || !item.assetId.trim() || assets.has(item.assetId)) throw new TypeError('导出结果编号无效或重复。');
    const parts = typeof item.relativePath === 'string' ? item.relativePath.split('/') : [];
    const allowThreeSegments = plan.grouping === 'by-product';
    const validParts = parts.length === 2 || (allowThreeSegments && parts.length === 3);
    if (item.assetId.length > 256 || typeof item.fileName !== 'string' || !safeRelativePath(item.relativePath)
      || !validParts || parts[parts.length - 1] !== item.fileName) throw new TypeError('导出文件路径无效。');
    if (typeof item.mimeType !== 'string' || item.mimeType.length > 128
      || (plan.includePrompts && typeof item.prompt !== 'string')) throw new TypeError('导出结果信息无效。');
    const pathKey = item.relativePath.toLocaleLowerCase('en-US');
    if (paths.has(pathKey)) throw new TypeError('导出文件名重复。');
    if (!Number.isSafeInteger(item.size) || item.size < 0 || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ''))) {
      throw new TypeError('导出文件大小或哈希无效。');
    }
    assets.add(item.assetId);
    itemById.set(item.assetId, item);
    paths.add(pathKey);
  }
  const missingIds = [];
  const missingSet = new Set();
  for (const item of plan.missing) {
    if (!item || typeof item.assetId !== 'string' || !item.assetId.trim() || item.assetId.length > 256
      || typeof item.reason !== 'string' || item.reason.length > 500 || assets.has(item.assetId) || missingSet.has(item.assetId)) {
      throw new TypeError('缺失结果编号无效或重复。');
    }
    missingIds.push(item.assetId);
    missingSet.add(item.assetId);
  }
  const represented = new Set([...assets, ...missingIds]);
  if (represented.size !== plan.selection.ids.length || plan.selection.ids.some((assetId) => !represented.has(assetId))) {
    throw new TypeError('冻结选择与导出清单不一致。');
  }
  const orderedItems = plan.selection.ids.filter((assetId) => assets.has(assetId));
  if (orderedItems.some((assetId, index) => assetId !== plan.items[index]?.assetId)) throw new TypeError('导出结果顺序与冻结选择不一致。');
  const orderedMissing = plan.selection.ids.filter((assetId) => missingSet.has(assetId));
  if (orderedMissing.some((assetId, index) => assetId !== missingIds[index])) throw new TypeError('缺失结果顺序与冻结选择不一致。');
  const totalBytes = plan.items.reduce((sum, item) => sum + item.size, 0);
  if (!Number.isSafeInteger(totalBytes) || plan.itemCount !== plan.items.length || plan.totalBytes !== totalBytes
    || plan.missingCount !== plan.missing.length) throw new TypeError('导出计划的数量或总大小不一致。');

  if (plan.mode === 'directory') return { assets, items: plan.items.map((item) => ({ ...item })) };
  if (!Array.isArray(plan.volumes)) throw new TypeError('ZIP 分卷清单无效。');
  if ((!plan.items.length && plan.volumes.length) || (plan.items.length && !plan.volumes.length)) throw new TypeError('ZIP 分卷与结果清单不匹配。');
  const assigned = [];
  const assignedSet = new Set();
  const fileNames = new Set();
  for (const [index, volume] of plan.volumes.entries()) {
    if (!volume || volume.index !== index || !Array.isArray(volume.assetIds) || !volume.assetIds.length || volume.assetIds.length > MAX_VOLUME_FILES
      || !Number.isSafeInteger(volume.itemCount) || volume.itemCount !== volume.assetIds.length
      || !Number.isSafeInteger(volume.byteLength) || volume.byteLength < 22 || volume.byteLength > MAX_VOLUME_BYTES
      || typeof volume.fileName !== 'string' || volume.fileName !== `images-${String(index + 1).padStart(3, '0')}.zip`) {
      throw new TypeError('ZIP 分卷信息无效。');
    }
    if (fileNames.has(volume.fileName.toLowerCase())) throw new TypeError('ZIP 分卷文件名重复。');
    fileNames.add(volume.fileName.toLowerCase());
    let expectedBytes = 22;
    for (const assetId of volume.assetIds) {
      if (!assets.has(assetId) || assignedSet.has(assetId)) throw new TypeError('ZIP 分卷中的结果编号无效。');
      const item = itemById.get(assetId);
      const nameLength = Buffer.byteLength(item.relativePath, 'utf8');
      expectedBytes += item.size + 30 + nameLength + 16 + 46 + nameLength;
      if (item.volumeIndex !== index) throw new TypeError('ZIP 分卷顺序与导出计划不匹配。');
      assigned.push(assetId);
      assignedSet.add(assetId);
    }
    if (volume.byteLength !== expectedBytes) throw new TypeError('ZIP 分卷容量与导出计划不匹配。');
  }
  if (assigned.length !== plan.items.length || assigned.some((assetId, index) => assetId !== plan.items[index].assetId)) {
    throw new TypeError('ZIP 分卷没有按计划覆盖所有结果。');
  }
  return { assets, items: plan.items.map((item) => ({ ...item })) };
}

function assertOutputPathLengths(parentDirectory, outputName, plan) {
  if (process.platform !== 'win32') return;
  const outputDirectory = path.join(parentDirectory, outputName);
  const candidates = [path.join(outputDirectory, '.partial'), path.join(outputDirectory, '.staging'),
    path.join(outputDirectory, '.staging', 'manifest.json')];
  if (plan.mode === 'directory') {
    candidates.push(path.join(outputDirectory, '.staging', 'images'));
    for (const item of plan.items) candidates.push(path.join(outputDirectory, '.staging', ...item.relativePath.split('/')));
  } else {
    for (const volume of plan.volumes) candidates.push(path.join(outputDirectory, '.staging', volume.fileName));
    if (!plan.items.length) candidates.push(path.join(outputDirectory, '.staging', 'images-001.zip'));
  }
  if (plan.includePrompts) candidates.push(path.join(outputDirectory, '.staging', 'prompts.csv'));
  if (candidates.some((candidate) => candidate.length > MAX_WINDOWS_PATH_LENGTH)) {
    throw new RangeError('导出路径过长，请选择较短的位置或文件名。');
  }
}

function makeHeader(size) {
  const header = Buffer.alloc(size);
  return header;
}

function localHeader(nameBytes) {
  const header = makeHeader(30 + nameBytes.length);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0808, 6);
  header.writeUInt16LE(0, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0x21, 12);
  header.writeUInt16LE(nameBytes.length, 26);
  nameBytes.copy(header, 30);
  return header;
}

function dataDescriptor(crc, size) {
  const descriptor = makeHeader(16);
  descriptor.writeUInt32LE(0x08074b50, 0);
  descriptor.writeUInt32LE(crc, 4);
  descriptor.writeUInt32LE(size, 8);
  descriptor.writeUInt32LE(size, 12);
  return descriptor;
}

function centralHeader(entry) {
  const header = makeHeader(46 + entry.nameBytes.length);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(0x0808, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(0, 12);
  header.writeUInt16LE(0x21, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.size, 20);
  header.writeUInt32LE(entry.size, 24);
  header.writeUInt16LE(entry.nameBytes.length, 28);
  header.writeUInt32LE(entry.localOffset, 42);
  entry.nameBytes.copy(header, 46);
  return header;
}

function endOfCentralDirectory(count, centralSize, centralOffset) {
  const record = makeHeader(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(count, 8);
  record.writeUInt16LE(count, 10);
  record.writeUInt32LE(centralSize, 12);
  record.writeUInt32LE(centralOffset, 16);
  return record;
}

async function writeAll(handle, bytes) {
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, null);
    if (!bytesWritten) throw new Error('文件写入没有推进。');
    offset += bytesWritten;
  }
}

async function readExactly(handle, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('导出文件校验时遇到意外结束。');
    offset += bytesRead;
  }
  return buffer;
}

async function hashFile(filePath) {
  const handle = await fs.open(filePath, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(MAX_CHUNK_BYTES);
  let position = 0;
  try {
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
  } finally {
    await handle.close();
  }
  return { size: position, sha256: hash.digest('hex') };
}

async function verifyDirectoryFile(filePath, item) {
  const result = await hashFile(filePath);
  if (result.size !== item.size || result.sha256 !== item.sha256) throw new Error(`结果“${item.assetId}”写入后校验失败。`);
  return result;
}

async function verifyZipFile(filePath, volume, expectedEntries) {
  const handle = await fs.open(filePath, 'r');
  const info = await handle.stat();
  if (info.size !== volume.byteLength || info.size > MAX_VOLUME_BYTES) {
    await handle.close();
    throw new Error('ZIP 分卷大小与计划不一致。');
  }
  let offset = 0;
  const verified = [];
  try {
    for (const expected of expectedEntries) {
      const header = await readExactly(handle, 30, offset);
      if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(8) !== 0 || header.readUInt16LE(6) !== 0x0808) {
        throw new Error('ZIP 本地文件头校验失败。');
      }
      const nameLength = header.readUInt16LE(26);
      const extraLength = header.readUInt16LE(28);
      const nameBytes = await readExactly(handle, nameLength, offset + 30);
      if (!nameBytes.equals(expected.nameBytes) || extraLength !== 0) throw new Error('ZIP 文件名校验失败。');
      const dataOffset = offset + 30 + nameLength + extraLength;
      const hash = createHash('sha256');
      let crc = 0xffffffff;
      let remaining = expected.size;
      let dataPosition = dataOffset;
      const buffer = Buffer.allocUnsafe(MAX_CHUNK_BYTES);
      while (remaining > 0) {
        const length = Math.min(buffer.length, remaining);
        const { bytesRead } = await handle.read(buffer, 0, length, dataPosition);
        if (!bytesRead) throw new Error('ZIP 结果内容读取不完整。');
        const chunk = buffer.subarray(0, bytesRead);
        hash.update(chunk);
        crc = crc32Update(crc, chunk);
        remaining -= bytesRead;
        dataPosition += bytesRead;
      }
      const actualSha256 = hash.digest('hex');
      const actualCrc = (crc ^ 0xffffffff) >>> 0;
      if (actualSha256 !== expected.sha256 || actualCrc !== expected.crc) throw new Error(`ZIP 结果“${expected.item.assetId}”校验失败。`);
      const descriptor = await readExactly(handle, 16, dataOffset + expected.size);
      if (descriptor.readUInt32LE(0) !== 0x08074b50 || descriptor.readUInt32LE(4) !== expected.crc
        || descriptor.readUInt32LE(8) !== expected.size || descriptor.readUInt32LE(12) !== expected.size) {
        throw new Error('ZIP 数据描述校验失败。');
      }
      verified.push({ item: expected.item, crc32: crc32Hex(expected.crc), sha256: actualSha256 });
      offset = dataOffset + expected.size + 16;
    }

    const centralOffset = offset;
    for (const expected of expectedEntries) {
      const header = await readExactly(handle, 46, offset);
      if (header.readUInt32LE(0) !== 0x02014b50 || header.readUInt16LE(8) !== 0x0808
        || header.readUInt32LE(16) !== expected.crc || header.readUInt32LE(20) !== expected.size
        || header.readUInt32LE(24) !== expected.size || header.readUInt32LE(42) !== expected.localOffset) {
        throw new Error('ZIP 中央目录校验失败。');
      }
      const nameLength = header.readUInt16LE(28);
      const extraLength = header.readUInt16LE(30);
      const commentLength = header.readUInt16LE(32);
      const nameBytes = await readExactly(handle, nameLength, offset + 46);
      if (!nameBytes.equals(expected.nameBytes) || extraLength !== 0 || commentLength !== 0) throw new Error('ZIP 中央目录文件名校验失败。');
      offset += 46 + nameLength + extraLength + commentLength;
    }
    const centralSize = offset - centralOffset;
    const eocd = await readExactly(handle, 22, offset);
    if (eocd.readUInt32LE(0) !== 0x06054b50 || eocd.readUInt16LE(8) !== expectedEntries.length
      || eocd.readUInt16LE(10) !== expectedEntries.length || eocd.readUInt32LE(12) !== centralSize
      || eocd.readUInt32LE(16) !== centralOffset || eocd.readUInt16LE(20) !== 0 || offset + 22 !== info.size) {
      throw new Error('ZIP 结束记录校验失败。');
    }

    const zipHash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(MAX_CHUNK_BYTES);
    let position = 0;
    while (position < info.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, info.size - position), position);
      if (!bytesRead) throw new Error('ZIP 文件校验时遇到意外结束。');
      zipHash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return { items: verified, size: info.size, sha256: zipHash.digest('hex') };
  } finally {
    await handle.close();
  }
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function writeTextFile(filePath, contents) {
  const handle = await fs.open(filePath, 'wx');
  try {
    await writeAll(handle, Buffer.from(contents, 'utf8'));
    await handle.sync();
  } finally {
    await handle.close();
  }
  return hashFile(filePath);
}

function partialMarkerBytes(value) {
  const json = Buffer.from(JSON.stringify(value), 'utf8');
  if (json.length > PARTIAL_MARKER_BYTES) throw new RangeError('导出状态说明过长。');
  const buffer = Buffer.alloc(PARTIAL_MARKER_BYTES, 0x20);
  json.copy(buffer);
  return buffer;
}

async function writePromptsCsv(filePath, items) {
  const handle = await fs.open(filePath, 'wx');
  try {
    await writeAll(handle, Buffer.from('assetId,fileName,prompt\r\n', 'utf8'));
    for (const item of items) {
      const row = [item.assetId, item.fileName, item.prompt || ''].map(csvCell).join(',');
      await writeAll(handle, Buffer.from(`${row}\r\n`, 'utf8'));
    }
    await handle.sync();
  } finally {
    await handle.close();
  }
  return hashFile(filePath);
}

function createWorkbenchExportSink({ dialog, getOwner = () => undefined, emitProgress = () => {}, fsApi = fs, uuid = randomUUID, now = () => new Date().toISOString() } = {}) {
  if (!dialog || typeof dialog.showOpenDialog !== 'function') throw new TypeError('必须提供原生文件夹选择器。');
  const jobs = new Map();
  const progressListeners = new Set();
  const startingSenders = new Set();
  const beginTasks = new Set();
  let shuttingDown = false;
  let shutdownPromise = null;

  function report(job, phase, extra = {}) {
    const event = { jobId: job.id, exportId: job.plan.exportId, phase, ...extra };
    try {
      emitProgress(job.sender, event);
    } catch { /* Progress listeners cannot alter the file operation. */ }
    for (const listener of progressListeners) {
      try { listener(event); } catch { /* Progress listeners cannot alter the file operation. */ }
    }
  }

  function assertJob(sender, jobId) {
    const job = jobs.get(jobId);
    if (!job || job.sender !== sender) throw new Error('导出任务无效或不属于当前画布。');
    return job;
  }

  function enqueue(job, operation) {
    const queued = job.queue.then(operation, operation);
    job.queue = queued.catch(() => {});
    return queued;
  }

  async function closeHandle(handle) {
    if (!handle) return;
    try { await handle.close(); } catch { /* A partially closed file is still marked by .partial. */ }
  }

  async function markFailed(job, error) {
    job.failed = error instanceof Error ? error : new Error(String(error));
    await closeHandle(job.currentAsset?.handle);
    await closeHandle(job.zipWriter?.handle);
    job.currentAsset = null;
    job.zipWriter = null;
    const failedItem = job.plan.items[job.itemIndex];
    await writePartialState(job, {
      status: 'failed',
      error: job.failed.message.slice(0, 1000),
      assetId: failedItem?.assetId || null
    }).catch(() => {});
    report(job, 'failed', { error: job.failed.message });
    jobs.delete(job.id);
    return { status: 'failed', exportId: job.plan.exportId, partial: true, error: job.failed.message };
  }

  async function writePartialState(job, details) {
    const bytes = partialMarkerBytes({
      exportId: job.plan.exportId,
      jobId: job.id,
      updatedAt: now(),
      ...details
    });
    const handle = await fsApi.open(job.partialMarker, 'r+');
    try {
      await writeAll(handle, bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async function begin(sender, plan) {
    if (shuttingDown) throw new Error('导出服务已关闭，不能开始新任务。');
    if (startingSenders.has(sender) || [...jobs.values()].some((job) => job.sender === sender)) throw new Error('当前画布已有导出正在进行。');
    startingSenders.add(sender);
    const task = beginOnce(sender, plan);
    let trackedTask;
    trackedTask = task.finally(() => {
      beginTasks.delete(trackedTask);
      startingSenders.delete(sender);
    });
    beginTasks.add(trackedTask);
    return trackedTask;
  }

  async function beginOnce(sender, plan) {
    validatePlan(plan);
    if (shuttingDown) return { status: 'cancelled' };
    const result = await dialog.showOpenDialog(getOwner(), {
      title: '选择成品导出位置',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result?.canceled || !Array.isArray(result?.filePaths) || !result.filePaths[0]) return { status: 'cancelled' };
    if (shuttingDown || sender?.isDestroyed?.()) return { status: 'cancelled' };
    const parentDirectory = await fsApi.realpath(result.filePaths[0]);
    const parentStat = await fsApi.stat(parentDirectory);
    if (!parentStat.isDirectory()) throw new Error('所选位置不是文件夹。');
    if (shuttingDown || sender?.isDestroyed?.()) return { status: 'cancelled' };

    assertOutputPathLengths(parentDirectory, plan.outputName, plan);
    const outputDirectory = path.join(parentDirectory, plan.outputName);
    const jobId = uuid();
    try {
      await fsApi.mkdir(outputDirectory, { recursive: false });
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error('同名导出文件夹已存在，请更换名称后重试。');
      throw error;
    }
    if (shuttingDown || sender?.isDestroyed?.()) {
      await fsApi.rmdir(outputDirectory).catch(() => {});
      return { status: 'cancelled' };
    }
    const partialMarker = path.join(outputDirectory, '.partial');
    const stagingDirectory = path.join(outputDirectory, '.staging');
    try {
      const marker = await fsApi.open(partialMarker, 'wx');
      try {
        await writeAll(marker, partialMarkerBytes({ exportId: plan.exportId, jobId, status: 'in-progress', createdAt: now() }));
        await marker.sync();
      }
      finally { await marker.close(); }
      await fsApi.mkdir(stagingDirectory, { recursive: false });
      if (plan.mode === 'directory') await fsApi.mkdir(path.join(stagingDirectory, 'images'), { recursive: false });
    } catch (error) {
      await fsApi.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
      await fsApi.unlink(partialMarker).catch(() => {});
      await fsApi.rmdir(outputDirectory).catch(() => {});
      throw error;
    }
    if (shuttingDown || sender?.isDestroyed?.()) {
      await fsApi.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
      await fsApi.unlink(partialMarker).catch(() => {});
      await fsApi.rmdir(outputDirectory).catch(() => {});
      return { status: 'cancelled' };
    }

    const job = {
      id: jobId,
      sender,
      plan: structuredClone(plan),
      outputDirectory,
      stagingDirectory,
      partialMarker,
      queue: Promise.resolve(),
      itemIndex: 0,
      currentAsset: null,
      zipWriter: null,
      resultItems: new Map(),
      volumeResults: [],
      completedBytes: 0,
      cancelled: false
    };
    jobs.set(jobId, job);
    report(job, 'reading', { completedItems: 0, totalItems: plan.items.length, completedBytes: 0, totalBytes: plan.items.reduce((sum, item) => sum + item.size, 0) });
    return { status: 'started', jobId, exportId: plan.exportId };
  }

  function validateNextItem(job, assetId) {
    if (job.cancelled || job.cancelRequested || job.failed) throw new Error('导出任务已结束。');
    const item = job.plan.items[job.itemIndex];
    if (!item || item.assetId !== assetId) throw new Error('结果编号与冻结的导出顺序不一致。');
    if (job.currentAsset && job.currentAsset.item.assetId !== assetId) throw new Error('必须先完成当前结果。');
    return item;
  }

  async function startZipVolume(job, volumeIndex) {
    if (job.zipWriter?.volumeIndex === volumeIndex) return job.zipWriter;
    if (job.zipWriter) await finishZipVolume(job);
    const volume = job.plan.volumes[volumeIndex];
    if (!volume || volume.index !== volumeIndex) throw new Error('ZIP 分卷顺序无效。');
    const filePath = path.join(job.stagingDirectory, volume.fileName);
    const handle = await fsApi.open(filePath, 'wx');
    job.zipWriter = { volumeIndex, volume, filePath, handle, offset: 0, entries: [] };
    return job.zipWriter;
  }

  async function startAsset(job, item) {
    if (job.currentAsset) return job.currentAsset;
    const state = {
      item,
      offset: 0,
      hash: createHash('sha256'),
      crc: 0xffffffff,
      handle: null,
      zipEntry: null
    };
    if (job.plan.mode === 'directory') {
      const filePath = path.join(job.stagingDirectory, ...item.relativePath.split('/'));
      await fsApi.mkdir(path.dirname(filePath), { recursive: true });
      state.handle = await fsApi.open(filePath, 'wx');
    } else {
      const writer = await startZipVolume(job, item.volumeIndex);
      const nameBytes = Buffer.from(item.relativePath, 'utf8');
      const localOffset = writer.offset;
      const header = localHeader(nameBytes);
      await writeAll(writer.handle, header);
      writer.offset += header.length;
      state.handle = writer.handle;
      state.zipEntry = { item, nameBytes, localOffset, size: 0, crc: 0, sha256: '' };
    }
    job.currentAsset = state;
    return state;
  }

  async function writeChunk(sender, jobId, assetId, offset, input) {
    if (shuttingDown) throw new Error('导出服务已关闭。');
    const job = assertJob(sender, jobId);
    return enqueue(job, async () => {
      const item = validateNextItem(job, assetId);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('结果分块偏移无效。');
      const bytes = input instanceof ArrayBuffer
        ? Buffer.from(input)
        : ArrayBuffer.isView(input)
          ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
          : null;
      if (!bytes || bytes.length < 1 || bytes.length > MAX_CHUNK_BYTES) throw new RangeError('单个结果分块必须不超过 1 MiB。');
      const state = await startAsset(job, item);
      if (offset !== state.offset) throw new RangeError('结果分块偏移不连续。');
      if (state.offset + bytes.length > item.size) throw new RangeError('结果分块超过计划大小。');
      try {
        await writeAll(state.handle, bytes);
        if (job.plan.mode === 'zip') job.zipWriter.offset += bytes.length;
      } catch (error) {
        const failed = await markFailed(job, error);
        return { accepted: false, status: 'failed', partial: true, error: `导出写入失败：${failed.error}` };
      }
      state.hash.update(bytes);
      state.crc = crc32Update(state.crc, bytes);
      state.offset += bytes.length;
      job.completedBytes += bytes.length;
      if (state.zipEntry) {
        state.zipEntry.size = state.offset;
        state.zipEntry.crc = (state.crc ^ 0xffffffff) >>> 0;
      }
      report(job, 'writing', { assetId, completedBytes: job.completedBytes, totalBytes: job.plan.totalBytes });
      return { accepted: true, nextOffset: state.offset };
    });
  }

  async function finishAsset(sender, jobId, assetId) {
    if (shuttingDown) throw new Error('导出服务已关闭。');
    const job = assertJob(sender, jobId);
    return enqueue(job, async () => {
      const item = validateNextItem(job, assetId);
      const state = await startAsset(job, item);
      if (state.offset !== item.size) throw new Error(`结果“${assetId}”尚未完整写入。`);
      try {
        const sha256 = state.hash.digest('hex');
        const crc = (state.crc ^ 0xffffffff) >>> 0;
        if (sha256 !== item.sha256.toLowerCase()) throw new Error(`结果“${assetId}”与冻结计划中的哈希不一致。`);
        if (job.plan.mode === 'directory') {
          await state.handle.sync();
          await closeHandle(state.handle);
          const diskHash = await verifyDirectoryFile(path.join(job.stagingDirectory, ...item.relativePath.split('/')), item);
          job.resultItems.set(assetId, { ...item, crc32: crc32Hex(crc), sha256: diskHash.sha256 });
        } else {
          const writer = job.zipWriter;
          state.zipEntry.crc = crc;
          state.zipEntry.sha256 = sha256;
          const descriptor = dataDescriptor(crc, item.size);
          await writeAll(writer.handle, descriptor);
          writer.offset += descriptor.length;
          writer.entries.push(state.zipEntry);
          job.resultItems.set(assetId, { ...item, crc32: crc32Hex(crc), sha256 });
          const volume = job.plan.volumes[item.volumeIndex];
          if (writer.entries.length === volume.itemCount) await finishZipVolume(job);
        }
        job.itemIndex += 1;
        job.currentAsset = null;
        report(job, 'reading', { completedItems: job.itemIndex, totalItems: job.plan.items.length, assetId });
        return { accepted: true, assetId, sha256 };
      } catch (error) {
        const failed = await markFailed(job, error);
        return { accepted: false, status: 'failed', partial: true, error: failed.error };
      }
    });
  }

  async function finishZipVolume(job) {
    const writer = job.zipWriter;
    if (!writer) return;
    const { volume, handle, filePath, entries } = writer;
    if (entries.length !== volume.itemCount || entries.length > MAX_VOLUME_FILES) throw new Error('ZIP 分卷文件数与计划不一致。');
    const centralOffset = writer.offset;
    for (const entry of entries) {
      await writeAll(handle, centralHeader(entry));
      writer.offset += 46 + entry.nameBytes.length;
    }
    const centralSize = writer.offset - centralOffset;
    await writeAll(handle, endOfCentralDirectory(entries.length, centralSize, centralOffset));
    writer.offset += 22;
    if (writer.offset !== volume.byteLength || writer.offset > MAX_VOLUME_BYTES) throw new Error('ZIP 分卷容量与计划不一致。');
    await handle.sync();
    await closeHandle(handle);
    const verified = await verifyZipFile(filePath, volume, entries);
    job.volumeResults.push({ index: volume.index, fileName: volume.fileName, size: verified.size, sha256: verified.sha256 });
    job.zipWriter = null;
  }

  async function createEmptyZip(job) {
    const fileName = 'images-001.zip';
    const filePath = path.join(job.stagingDirectory, fileName);
    const handle = await fsApi.open(filePath, 'wx');
    try {
      await writeAll(handle, endOfCentralDirectory(0, 0, 0));
      await handle.sync();
    } finally {
      await closeHandle(handle);
    }
    const verified = await hashFile(filePath);
    if (verified.size !== 22) throw new Error('空 ZIP 校验失败。');
    const emptyRecord = await fsApi.readFile(filePath);
    if (emptyRecord.readUInt32LE(0) !== 0x06054b50 || emptyRecord.readUInt16LE(8) !== 0
      || emptyRecord.readUInt16LE(10) !== 0 || emptyRecord.readUInt32LE(12) !== 0
      || emptyRecord.readUInt32LE(16) !== 0) throw new Error('空 ZIP 结束记录校验失败。');
    job.volumeResults.push({ index: 0, fileName, size: verified.size, sha256: verified.sha256 });
  }

  async function writeManifest(job) {
    const manifest = {
      schemaVersion: 1,
      exportId: job.plan.exportId,
      createdAt: now(),
      selection: job.plan.selection,
      mode: job.plan.mode,
      requestedMode: job.plan.requestedMode,
      status: job.plan.missing.length ? 'partial' : 'completed',
      includePrompts: job.plan.includePrompts,
      fallbackReason: job.plan.fallbackReason || null,
      missing: job.plan.missing.map((item) => ({ assetId: item.assetId, reason: item.reason })),
      items: job.plan.items.map((item) => {
        const result = job.resultItems.get(item.assetId);
        if (!result) throw new Error(`结果“${item.assetId}”缺少写入校验记录。`);
        return {
          assetId: item.assetId,
          sourceProjectId: item.sourceProjectId || null,
          batchId: item.batchId || null,
          batchItemId: item.batchItemId || null,
          taskId: item.taskId || null,
          runId: item.runId || null,
          deliveryId: item.deliveryId || null,
          fileName: item.fileName,
          relativePath: item.relativePath,
          archiveFileName: job.plan.mode === 'zip' ? job.plan.volumes[item.volumeIndex]?.fileName || 'images-001.zip' : null,
          size: result.size,
          sha256: result.sha256,
          crc32: result.crc32,
          volumeIndex: job.plan.mode === 'zip' ? (item.volumeIndex ?? 0) : null
        };
      }),
      volumes: job.volumeResults.map((volume) => ({ ...volume }))
    };
    const content = `${JSON.stringify(manifest, null, 2)}\n`;
    await writeTextFile(path.join(job.stagingDirectory, 'manifest.json'), content);
    const saved = JSON.parse(await fsApi.readFile(path.join(job.stagingDirectory, 'manifest.json'), 'utf8'));
    if (saved.exportId !== job.plan.exportId || saved.items.length !== job.plan.items.length) throw new Error('导出清单校验失败。');
    if (job.plan.includePrompts) {
      await writePromptsCsv(path.join(job.stagingDirectory, 'prompts.csv'), job.plan.items);
    }
    return manifest;
  }

  async function commit(job) {
    const entries = await fsApi.readdir(job.stagingDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (job.cancelRequested) throw Object.assign(new Error('导出已取消。'), { name: 'AbortError' });
      const source = path.join(job.stagingDirectory, entry.name);
      const destination = path.join(job.outputDirectory, entry.name);
      try { await fsApi.lstat(destination); throw new Error('导出目标中已有同名文件，未覆盖现有内容。'); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      await fsApi.rename(source, destination);
    }
    await fsApi.rmdir(job.stagingDirectory);
    if (job.cancelRequested) throw Object.assign(new Error('导出已取消。'), { name: 'AbortError' });
    await fsApi.unlink(job.partialMarker);
  }

  async function finish(sender, jobId) {
    if (shuttingDown) throw new Error('导出服务已关闭。');
    const job = assertJob(sender, jobId);
    return enqueue(job, async () => {
      try {
        if (job.cancelRequested) return { status: 'cancelled', exportId: job.plan.exportId, partial: true };
        if (job.cancelled || job.currentAsset || job.itemIndex !== job.plan.items.length) throw new Error('导出结果尚未全部收到。');
        if (job.plan.mode === 'zip' && job.plan.items.length === 0 && job.volumeResults.length === 0) await createEmptyZip(job);
        if (job.zipWriter) await finishZipVolume(job);
        report(job, 'verifying', { completedItems: job.itemIndex, totalItems: job.plan.items.length });
        const manifest = await writeManifest(job);
        if (job.cancelRequested) return { status: 'cancelled', exportId: job.plan.exportId, partial: true };
        await commit(job);
        report(job, 'completed', { itemCount: manifest.items.length, totalBytes: manifest.items.reduce((sum, item) => sum + item.size, 0) });
        jobs.delete(jobId);
        return {
          status: manifest.status === 'partial' ? 'completed-partial' : 'completed',
          exportId: job.plan.exportId,
          outputName: job.plan.outputName,
          itemCount: manifest.items.length,
          totalBytes: manifest.items.reduce((sum, item) => sum + item.size, 0),
          volumes: manifest.volumes
        };
      } catch (error) {
        if (error?.name === 'AbortError' || job.cancelRequested) {
          report(job, 'cancelled-partial', { reason: 'user-cancelled' });
          jobs.delete(jobId);
          return { status: 'cancelled', exportId: job.plan.exportId, partial: true };
        }
        return markFailed(job, error);
      }
    });
  }

  async function cancel(sender, jobId, reason = 'cancelled') {
    const job = assertJob(sender, jobId);
    job.cancelRequested = true;
    return enqueue(job, async () => {
      job.cancelled = true;
      await closeHandle(job.currentAsset?.handle);
      if (job.zipWriter?.handle !== job.currentAsset?.handle) await closeHandle(job.zipWriter?.handle);
      job.currentAsset = null;
      job.zipWriter = null;
      await writePartialState(job, { status: 'cancelled', reason: String(reason).slice(0, 128) }).catch(() => {});
      report(job, 'cancelled-partial', { reason });
      jobs.delete(jobId);
      return { status: 'cancelled', exportId: job.plan.exportId, partial: true };
    });
  }

  async function cancelForSender(sender) {
    const active = [...jobs.values()].filter((job) => job.sender === sender);
    return Promise.all(active.map(async (job) => {
      if (!jobs.has(job.id)) return { status: 'cancelled', exportId: job.plan.exportId, partial: true };
      try { return await cancel(sender, job.id, 'window-closed'); }
      catch (error) {
        if (!jobs.has(job.id)) return { status: 'cancelled', exportId: job.plan.exportId, partial: true };
        throw error;
      }
    }));
  }

  function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      while (beginTasks.size) await Promise.allSettled([...beginTasks]);
      while (jobs.size) {
        const active = [...jobs.values()];
        await Promise.allSettled(active.map((job) => cancel(job.sender, job.id, 'app-shutdown')));
      }
    })();
    return shutdownPromise;
  }

  function onProgress(listener) {
    if (typeof listener !== 'function') throw new TypeError('导出进度接收器无效。');
    progressListeners.add(listener);
    return Object.freeze({ unsubscribe: () => progressListeners.delete(listener) });
  }

  return Object.freeze({ begin, writeChunk, finishAsset, finish, cancel, cancelForSender, shutdown, onProgress });
}

module.exports = { createWorkbenchExportSink, MAX_CHUNK_BYTES, MAX_VOLUME_BYTES, MAX_VOLUME_FILES };
