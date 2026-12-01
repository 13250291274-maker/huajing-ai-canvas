'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const MAX_CHUNK_BYTES = 1024 * 1024;
const CORE_STORES = ['projects', 'assets', 'runs', 'libraryItems', 'settings'];
const LEGACY_WORKBENCH_STORES = ['batches', 'batchItems', 'commandJournal', 'workflowTemplates', 'workflowTemplateRevisions', 'workflowRuns',
  'savedFavorites', 'savedFavoriteBlobs', 'collections', 'collectionFavorites', 'resultTags', 'favoriteUses'];
const REFINEMENT_STORES = ['refinementJobs', 'refinementTiles', 'refinementAssets', 'compositionAttempts'];
const STUDIO_STORES = ['creativeProjects', 'creativeVersions', 'creativeAssets', 'creativeAssetBlobs', 'flowDefinitions', 'creativeRuns',
  'creativeOperations', 'reviewDecisions', 'deliverySets'];
const RECIPE_STORES = ['creationRecipes', 'recipeBatchRuns', 'recipeBatchItems'];
const FEATURE_NAMES = ['workbench', 'batchPlanner', 'workflowRunner', 'assetLibrary', 'newExporter', 'refinementRunner', 'compositionEngine'];
const LEGACY_FEATURE_NAMES = FEATURE_NAMES.slice(0, 5);
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function workbenchStoresFor(nativeVersion) {
  return nativeVersion === 3 ? LEGACY_WORKBENCH_STORES
    : nativeVersion < 6 ? [...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES]
      : nativeVersion === 6 ? [...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES, ...STUDIO_STORES]
        : [...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES, ...STUDIO_STORES, ...RECIPE_STORES];
}

function isPlainRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
}

function exactKeys(value, expected, label) {
  if (!isPlainRecord(value) || Object.keys(value).length !== expected.length || Object.keys(value).some((key) => !expected.includes(key))) {
    throw new TypeError(`${label}字段无效。`);
  }
}

function validateManifest(manifest) {
  exactKeys(manifest, ['format', 'formatVersion', 'createdAt', 'databases', 'files', 'assets', 'omittedSettings', 'portableSettings', 'totalBytes'], '备份清单');
  if (manifest.format !== 'huajing-workbench-backup' || ![1, 2, 3].includes(manifest.formatVersion)
    || typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))
    || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0
    || !Array.isArray(manifest.files) || !Array.isArray(manifest.assets) || !Array.isArray(manifest.omittedSettings)) {
    throw new TypeError('备份清单格式无效。');
  }
  exactKeys(manifest.databases, ['core', 'workbench'], '数据库清单');
  exactKeys(manifest.databases.core, ['name', 'nativeVersion', 'stores'], '核心数据库清单');
  exactKeys(manifest.databases.workbench, ['name', 'nativeVersion', 'stores'], '工作台数据库清单');
  const workbenchVersion = manifest.databases.workbench.nativeVersion;
  const workbenchStores = workbenchStoresFor(workbenchVersion);
  const features = workbenchVersion === 3 ? LEGACY_FEATURE_NAMES : FEATURE_NAMES;
  if (manifest.databases.core.name !== 'gpt-node-canvas' || manifest.databases.core.nativeVersion !== 20
    || manifest.databases.workbench.name !== 'huajing-workbench'
    || !(manifest.formatVersion === 1 && [3, 4, 5].includes(workbenchVersion)
      || manifest.formatVersion === 2 && workbenchVersion === 6
      || manifest.formatVersion === 3 && workbenchVersion === 7)) {
    throw new TypeError('备份数据库版本不受支持。');
  }
  for (const database of ['core', 'workbench']) {
    const stores = database === 'core' ? CORE_STORES : workbenchStores;
    exactKeys(manifest.databases[database].stores, stores, '数据表数量');
    for (const count of Object.values(manifest.databases[database].stores)) {
      if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('数据表记录数无效。');
    }
  }
  exactKeys(manifest.portableSettings, ['featureSwitches'], '可移植设置');
  exactKeys(manifest.portableSettings.featureSwitches, features, '工作台功能设置');
  if (features.some((name) => typeof manifest.portableSettings.featureSwitches[name] !== 'boolean')) {
    throw new TypeError('工作台功能设置无效。');
  }
  if (manifest.omittedSettings.some((item) => !isPlainRecord(item) || Object.keys(item).length !== 2
    || typeof item.key !== 'string' || typeof item.reason !== 'string')) throw new TypeError('省略设置清单无效。');

  const paths = new Set();
  const fileByPath = new Map();
  const recordPaths = new Set();
  let totalBytes = 0;
  for (const file of manifest.files) {
    if (!isPlainRecord(file) || typeof file.path !== 'string' || paths.has(file.path)
      || !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.sha256 !== 'string' || !SHA256_PATTERN.test(file.sha256)) {
      throw new TypeError('备份文件信息无效或路径重复。');
    }
    paths.add(file.path);
    fileByPath.set(file.path, file);
    totalBytes += file.size;
    if (!Number.isSafeInteger(totalBytes)) throw new TypeError('备份总大小超出安全范围。');
    if (file.kind === 'records') {
      exactKeys(file, ['path', 'kind', 'database', 'store', 'recordCount', 'size', 'sha256'], '记录文件');
      const stores = file.database === 'core' ? CORE_STORES : file.database === 'workbench' ? workbenchStores : [];
      if (!stores.includes(file.store)
        || file.path !== `${file.database}/records/${file.store}.json`
        || !Number.isSafeInteger(file.recordCount) || file.recordCount < 0
        || manifest.databases[file.database].stores[file.store] !== file.recordCount) throw new TypeError('记录文件路径或数量无效。');
      recordPaths.add(file.path);
    } else if (file.kind === 'asset') {
      exactKeys(file, ['path', 'kind', 'database', 'store', 'assetId', 'mimeType', 'size', 'sha256'], '素材文件');
      const coreAsset = file.database === 'core' && file.store === 'assets' && /^core\/assets\/\d{8}\.blob$/.test(file.path);
      const favoriteAsset = file.database === 'workbench' && file.store === 'savedFavoriteBlobs'
        && /^workbench\/assets\/\d{8}\.blob$/.test(file.path);
      const refinementAsset = file.database === 'workbench' && file.store === 'refinementAssets' && workbenchVersion >= 4
        && /^workbench\/refinement-assets\/\d{8}\.blob$/.test(file.path);
      const creativeAsset = file.database === 'workbench' && file.store === 'creativeAssetBlobs' && workbenchVersion >= 6
        && /^workbench\/creative-assets\/\d{8}\.blob$/.test(file.path);
      if ((!coreAsset && !favoriteAsset && !refinementAsset && !creativeAsset)
        || typeof file.assetId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(file.assetId)
        || typeof file.mimeType !== 'string' || !file.mimeType || !Number.isSafeInteger(file.size) || file.size <= 0) {
        throw new TypeError('素材文件路径或信息无效。');
      }
    } else throw new TypeError('备份文件类型无效。');
  }
  const expectedRecordPaths = [
    ...CORE_STORES.map((store) => `core/records/${store}.json`),
    ...workbenchStores.map((store) => `workbench/records/${store}.json`)
  ];
  if (expectedRecordPaths.some((value) => !recordPaths.has(value)) || recordPaths.size !== expectedRecordPaths.length) {
    throw new TypeError('备份记录文件清单不完整。');
  }
  if (totalBytes !== manifest.totalBytes) throw new TypeError('备份总大小与清单不一致。');
  const assetPaths = new Set();
  const assetIds = new Set();
  for (const asset of manifest.assets) {
    exactKeys(asset, ['database', 'store', 'assetId', 'path', 'mimeType', 'size', 'sha256'], '素材索引');
    const file = fileByPath.get(asset.path);
    const key = `${asset.database}:${asset.store}:${asset.assetId}`;
    if (!file || file.kind !== 'asset' || assetPaths.has(asset.path) || assetIds.has(key)
      || ['database', 'store', 'assetId', 'path', 'mimeType', 'size', 'sha256'].some((name) => file[name] !== asset[name])) {
      throw new TypeError('素材索引与文件清单不匹配。');
    }
    assetPaths.add(asset.path);
    assetIds.add(key);
  }
  if (assetPaths.size !== manifest.files.length - expectedRecordPaths.length) throw new TypeError('素材文件清单不完整。');
  const assetGroups = [
    ['core', 'assets', 'core/assets/'],
    ['workbench', 'savedFavoriteBlobs', 'workbench/assets/'],
    ...(workbenchVersion >= 4 ? [['workbench', 'refinementAssets', 'workbench/refinement-assets/']] : []),
    ...(workbenchVersion >= 6 ? [['workbench', 'creativeAssetBlobs', 'workbench/creative-assets/']] : [])
  ];
  for (const [database, store, prefix] of assetGroups) {
    const assets = manifest.files.filter((file) => file.kind === 'asset' && file.database === database && file.store === store)
      .sort((left, right) => left.path.localeCompare(right.path, 'en'));
    if (manifest.databases[database].stores[store] !== assets.length
      || assets.some((asset, index) => asset.path !== `${prefix}${String(index + 1).padStart(8, '0')}.blob`)) {
      throw new TypeError('素材文件数量或编号与数据表不一致。');
    }
  }
  return true;
}

function safeTransferId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new TypeError('备份编号无效。');
  return value;
}

function bytesFrom(input) {
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

function createWorkbenchBackupSink({ dialog, getOwner = () => undefined, emitProgress = () => {}, fsApi = fs, pathApi = path,
  uuid = randomUUID, now = () => new Date().toISOString() } = {}) {
  if (!dialog || typeof dialog.showOpenDialog !== 'function') throw new TypeError('备份文件夹选择服务尚未准备好。');
  const jobs = new Map();
  const restores = new Map();
  const hashes = new Map();
  let shuttingDown = false;

  function report(sender, event) {
    try { emitProgress(sender, { ...event }); } catch {}
  }

  function assertJob(sender, jobId) {
    const job = jobs.get(jobId);
    if (!job || job.sender !== sender) throw new Error('备份任务编号或调用来源无效。');
    if (job.cancelled || shuttingDown) throw new Error('备份任务已结束。');
    return job;
  }

  function assertRestore(sender, restoreId) {
    const restore = restores.get(restoreId);
    if (!restore || restore.sender !== sender) throw new Error('备份读取编号或调用来源无效。');
    if (shuttingDown) throw new Error('备份读取服务已关闭。');
    return restore;
  }

  async function assertNoSymlink(root, relativePath, finalType) {
    const parts = relativePath.split('/');
    let current = root;
    for (let index = 0; index < parts.length; index += 1) {
      current = pathApi.join(current, parts[index]);
      const stat = await fsApi.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('备份文件夹不能包含符号链接。');
      const last = index === parts.length - 1;
      if (last ? (finalType === 'file' ? !stat.isFile() : !stat.isDirectory()) : !stat.isDirectory()) {
        throw new Error('备份文件夹中的路径类型无效。');
      }
      const resolved = await fsApi.realpath(current);
      const relative = pathApi.relative(root, resolved);
      if (relative.startsWith('..') || pathApi.isAbsolute(relative)) throw new Error('备份文件超出了所选文件夹。');
    }
    return current;
  }

  async function assertOwnedPartial(job) {
    const stat = await fsApi.lstat(job.partialDirectory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('无法确认临时备份目录所有权。');
    const markerPath = pathApi.join(job.partialDirectory, 'owner.json');
    const markerStat = await fsApi.lstat(markerPath);
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) throw new Error('无法确认临时备份目录所有权。');
    const marker = JSON.parse(await fsApi.readFile(markerPath, 'utf8'));
    if (marker.transferId !== job.transferId || marker.jobId !== job.id) throw new Error('临时备份目录所有权不匹配，拒绝清理。');
  }

  async function beginExport(sender, request) {
    if (shuttingDown) return { status: 'cancelled' };
    if (!isPlainRecord(request) || Object.keys(request).some((key) => !['transferId', 'manifest'].includes(key))) throw new TypeError('备份导出请求无效。');
    const transferId = safeTransferId(request.transferId);
    validateManifest(request.manifest);
    const selection = await dialog.showOpenDialog(getOwner(), { title: '选择备份保存位置', properties: ['openDirectory', 'createDirectory'] });
    if (selection?.canceled || !Array.isArray(selection?.filePaths) || !selection.filePaths[0]) return { status: 'cancelled' };
    if (shuttingDown || sender?.isDestroyed?.()) return { status: 'cancelled' };
    const parentDirectory = await fsApi.realpath(selection.filePaths[0]);
    const parentStat = await fsApi.stat(parentDirectory);
    if (!parentStat.isDirectory()) throw new Error('所选备份位置不是文件夹。');
    const outputName = `画境AI画布备份-${transferId}`;
    const outputDirectory = pathApi.join(parentDirectory, outputName);
    const partialDirectory = pathApi.join(parentDirectory, `.${outputName}.partial`);
    const filesDirectory = pathApi.join(partialDirectory, 'files');
    const id = uuid();
    const job = { id, sender, transferId, manifest: structuredClone(request.manifest), parentDirectory, outputDirectory,
      partialDirectory, filesDirectory, fileIndex: 0, current: null, completedFiles: new Set(), cancelled: false };
    try { await fsApi.lstat(outputDirectory); throw new Error('同名备份文件夹已存在，请更换位置后重试。'); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; }
    let partialCreated = false;
    let markerCreated = false;
    let filesDirectoryCreated = false;
    try {
      await fsApi.mkdir(partialDirectory, { recursive: false });
      partialCreated = true;
      const marker = await fsApi.open(pathApi.join(partialDirectory, 'owner.json'), 'wx');
      markerCreated = true;
      try { await marker.writeFile(JSON.stringify({ transferId, jobId: id, createdAt: now() })); await marker.sync(); }
      finally { await marker.close(); }
      await fsApi.mkdir(filesDirectory, { recursive: false });
      filesDirectoryCreated = true;
    } catch (error) {
      if (partialCreated) {
        if (filesDirectoryCreated) await fsApi.rmdir(filesDirectory).catch(() => {});
        if (markerCreated) await fsApi.unlink(pathApi.join(partialDirectory, 'owner.json')).catch(() => {});
        await fsApi.rmdir(partialDirectory).catch(() => {});
      }
      if (error?.code === 'EEXIST') throw new Error('同名备份或临时目录已存在，请清理或更换位置后重试。');
      throw error;
    }
    jobs.set(id, job);
    report(sender, { jobId: id, phase: 'started', completedFiles: 0, totalFiles: job.manifest.files.length });
    return { status: 'started', jobId: id };
  }

  async function openCurrentFile(job, file) {
    const relativeDirectory = file.path.split('/').slice(0, -1).join('/');
    const directory = pathApi.join(job.filesDirectory, ...relativeDirectory.split('/'));
    await fsApi.mkdir(directory, { recursive: true });
    const root = await fsApi.realpath(job.filesDirectory);
    const resolvedDirectory = await fsApi.realpath(directory);
    const relative = pathApi.relative(root, resolvedDirectory);
    if (relative.startsWith('..') || pathApi.isAbsolute(relative)) throw new Error('备份文件超出了临时目录。');
    const targetPath = pathApi.join(directory, file.path.split('/').at(-1));
    const handle = await fsApi.open(targetPath, 'wx');
    job.current = { file, targetPath, handle, offset: 0, hash: createHash('sha256') };
    return job.current;
  }

  async function writeChunk(sender, jobId, relativePath, offset, input) {
    const job = assertJob(sender, jobId);
    const file = job.manifest.files[job.fileIndex];
    if (!file || file.path !== relativePath || job.completedFiles.has(relativePath)) throw new Error('备份文件不在清单允许的写入顺序中。');
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError('备份分块偏移无效。');
    const bytes = bytesFrom(input);
    if (!bytes || bytes.length < 1 || bytes.length > MAX_CHUNK_BYTES) throw new RangeError('备份分块必须为 1 MiB 或更小。');
    const state = job.current || await openCurrentFile(job, file);
    if (offset !== state.offset || offset + bytes.length > file.size) throw new RangeError('备份分块偏移或长度无效。');
    const { bytesWritten } = await state.handle.write(bytes, 0, bytes.length, offset);
    if (bytesWritten !== bytes.length) throw new Error('备份分块写入不完整。');
    state.hash.update(bytes);
    state.offset += bytes.length;
    report(sender, { jobId, phase: 'writing', path: file.path, completedBytes: state.offset, totalBytes: file.size });
    return { accepted: true, nextOffset: state.offset };
  }

  async function finishFile(sender, jobId, relativePath) {
    const job = assertJob(sender, jobId);
    const file = job.manifest.files[job.fileIndex];
    if (!file || file.path !== relativePath) throw new Error('备份文件不在清单允许的写入顺序中。');
    const state = job.current || await openCurrentFile(job, file);
    if (state.offset !== file.size) throw new Error(`备份文件“${file.path}”尚未完整写入。`);
    const hash = state.hash.digest('hex');
    if (hash !== file.sha256) throw new Error(`备份文件“${file.path}”SHA-256 校验失败。`);
    await state.handle.sync();
    await state.handle.close();
    const saved = await fsApi.stat(state.targetPath);
    if (!saved.isFile() || saved.size !== file.size) throw new Error(`备份文件“${file.path}”写入后大小校验失败。`);
    job.completedFiles.add(file.path);
    job.fileIndex += 1;
    job.current = null;
    report(sender, { jobId, phase: 'file-complete', path: file.path, completedFiles: job.fileIndex, totalFiles: job.manifest.files.length });
    return { accepted: true, path: file.path, sha256: hash };
  }

  async function finishExport(sender, jobId) {
    const job = assertJob(sender, jobId);
    if (job.fileIndex !== job.manifest.files.length || job.completedFiles.size !== job.manifest.files.length) {
      throw new Error('备份文件尚未全部写入并校验。');
    }
    await assertOwnedPartial(job);
    const manifestPath = pathApi.join(job.filesDirectory, 'manifest.json');
    const handle = await fsApi.open(manifestPath, 'wx');
    try { await handle.writeFile(`${JSON.stringify(job.manifest)}\n`); await handle.sync(); }
    finally { await handle.close(); }
    try {
      try { await fsApi.lstat(job.outputDirectory); throw new Error('同名备份文件夹已存在，拒绝覆盖。'); }
      catch (error) { if (error?.code !== 'ENOENT') throw error; }
      await fsApi.rename(job.filesDirectory, job.outputDirectory);
    } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY') throw new Error('备份目标目录已存在，拒绝覆盖。');
      throw error;
    }
    await fsApi.rm(job.partialDirectory, { recursive: true, force: false });
    jobs.delete(jobId);
    report(sender, { jobId, phase: 'completed', outputName: pathApi.basename(job.outputDirectory) });
    return { status: 'completed' };
  }

  async function cleanupExportJob(job) {
    job.cancelled = true;
    if (job.current?.handle) await job.current.handle.close().catch(() => {});
    await assertOwnedPartial(job);
    await fsApi.rm(job.partialDirectory, { recursive: true, force: false });
    jobs.delete(job.id);
    report(job.sender, { jobId: job.id, phase: 'cancelled' });
    return { status: 'cancelled' };
  }

  async function cancelExport(sender, jobId) {
    const job = assertJob(sender, jobId);
    return cleanupExportJob(job);
  }

  async function beginRestore(sender) {
    if (shuttingDown) return { status: 'cancelled' };
    const selection = await dialog.showOpenDialog(getOwner(), { title: '选择画境便携备份文件夹', properties: ['openDirectory'] });
    if (selection?.canceled || !Array.isArray(selection?.filePaths) || !selection.filePaths[0]) return { status: 'cancelled' };
    const root = await fsApi.realpath(selection.filePaths[0]);
    const rootStat = await fsApi.stat(root);
    if (!rootStat.isDirectory()) throw new Error('所选备份位置不是文件夹。');
    const manifestPath = await assertNoSymlink(root, 'manifest.json', 'file');
    let manifest;
    try { manifest = JSON.parse(await fsApi.readFile(manifestPath, 'utf8')); } catch { throw new Error('备份清单无法读取或不是有效 JSON。'); }
    validateManifest(manifest);
    const restoreId = uuid();
    const files = [];
    const byId = new Map();
    for (const [index, file] of manifest.files.entries()) {
      const fullPath = await assertNoSymlink(root, file.path, 'file');
      const stat = await fsApi.stat(fullPath);
      if (stat.size !== file.size) throw new Error(`备份文件“${file.path}”大小与清单不一致。`);
      const fileId = `${index + 1}-${uuid()}`;
      files.push({ fileId, path: file.path, size: file.size, sha256: file.sha256 });
      byId.set(fileId, { path: file.path, size: file.size, sha256: file.sha256, fullPath });
    }
    restores.set(restoreId, { sender, root, manifest, files, byId });
    return { status: 'ready', restoreId, manifest, files };
  }

  async function readChunk(sender, restoreId, fileId, offset) {
    const restore = assertRestore(sender, restoreId);
    const file = restore.byId.get(fileId);
    if (!file || !Number.isSafeInteger(offset) || offset < 0 || offset >= file.size || offset % MAX_CHUNK_BYTES !== 0) {
      throw new RangeError('备份文件分块编号或偏移无效。');
    }
    const currentPath = await assertNoSymlink(restore.root, file.path, 'file');
    if (currentPath !== file.fullPath) throw new Error('备份文件路径发生变化，已停止读取。');
    const handle = await fsApi.open(file.fullPath, 'r');
    try {
      const length = Math.min(MAX_CHUNK_BYTES, file.size - offset);
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error(`备份文件“${file.path}”读取不完整。`);
      return { fileId, offset, totalBytes: file.size, bytes: new Uint8Array(buffer) };
    } finally { await handle.close(); }
  }

  async function finishRestore(sender, restoreId) {
    assertRestore(sender, restoreId);
    restores.delete(restoreId);
    return { status: 'completed' };
  }

  async function cancelRestore(sender, restoreId) {
    assertRestore(sender, restoreId);
    restores.delete(restoreId);
    return { status: 'cancelled' };
  }

  function beginHash(sender, totalBytes) {
    if (shuttingDown) throw new Error('备份摘要服务已关闭。');
    if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) throw new RangeError('待校验素材大小无效。');
    const hashId = uuid();
    hashes.set(hashId, { sender, totalBytes, offset: 0, hash: createHash('sha256') });
    return { hashId };
  }

  function writeHashChunk(sender, hashId, offset, input) {
    const transfer = hashes.get(hashId);
    if (!transfer || transfer.sender !== sender) throw new Error('素材摘要编号或调用来源无效。');
    const bytes = bytesFrom(input);
    if (!bytes || bytes.length < 1 || bytes.length > MAX_CHUNK_BYTES || !Number.isSafeInteger(offset)
      || offset !== transfer.offset || offset + bytes.length > transfer.totalBytes) throw new RangeError('素材摘要分块偏移或长度无效。');
    transfer.hash.update(bytes);
    transfer.offset += bytes.length;
    return { accepted: true, nextOffset: transfer.offset };
  }

  function finishHash(sender, hashId) {
    const transfer = hashes.get(hashId);
    if (!transfer || transfer.sender !== sender) throw new Error('素材摘要编号或调用来源无效。');
    if (transfer.offset !== transfer.totalBytes) throw new Error('素材摘要分块尚未完整发送。');
    hashes.delete(hashId);
    return { sha256: transfer.hash.digest('hex') };
  }

  function cancelHash(sender, hashId) {
    const transfer = hashes.get(hashId);
    if (!transfer || transfer.sender !== sender) throw new Error('素材摘要编号或调用来源无效。');
    hashes.delete(hashId);
    return { cancelled: true };
  }

  async function cancelForSender(sender) {
    for (const [jobId, job] of jobs) if (job.sender === sender) await cancelExport(sender, jobId).catch(() => {});
    for (const [restoreId, restore] of restores) if (restore.sender === sender) restores.delete(restoreId);
    for (const [hashId, transfer] of hashes) if (transfer.sender === sender) hashes.delete(hashId);
  }

  async function shutdown() {
    shuttingDown = true;
    for (const job of [...jobs.values()]) await cleanupExportJob(job).catch(() => {});
    restores.clear();
    hashes.clear();
  }

  return Object.freeze({ beginExport, writeChunk, finishFile, finishExport, cancelExport, beginRestore, readChunk, finishRestore,
    cancelRestore, beginHash, writeHashChunk, finishHash, cancelHash, cancelForSender, shutdown });
}

module.exports = { createWorkbenchBackupSink, validateWorkbenchBackupManifest: validateManifest };
