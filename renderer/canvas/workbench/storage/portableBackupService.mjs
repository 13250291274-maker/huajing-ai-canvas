import {
  CORE_STORES,
  FEATURE_NAMES,
  FORMAT_VERSION,
  LEGACY_WORKBENCH_STORES,
  WORKBENCH_STORES,
  assertPortableWorkbenchReferences,
  buildPortableBackupPackage,
  validatePortableBackupManifest
} from "./portableBackup.mjs";

const FEATURE_STORAGE_KEY = "jsb.workbench.feature-switches.v1";
const CHUNK_BYTES = 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function makeError(message) {
  return new Error(message);
}

function queueIsIdle(response) {
  if (response?.accepted === false) throw makeError(response.error || "任务队列状态读取失败，备份已停止。");
  const snapshot = response?.snapshot || response;
  if (!snapshot || !Array.isArray(snapshot.waiting) || !Array.isArray(snapshot.running)) {
    throw makeError("任务队列状态不完整，备份已停止。");
  }
  if (snapshot.waiting.length || snapshot.running.length) throw makeError("请先让所有任务完成或停止，再进行备份恢复。");
}

async function sha256Blob(blob, digestBlob, context = {}) {
  const result = typeof digestBlob === "function"
    ? await digestBlob(blob, context)
    : await globalThis.crypto?.subtle?.digest("SHA-256", await blob.arrayBuffer());
  if (typeof result === "string" && SHA256_PATTERN.test(result)) return result;
  if (result instanceof ArrayBuffer || ArrayBuffer.isView(result)) {
    const bytes = result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
    const hash = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    if (SHA256_PATTERN.test(hash)) return hash;
  }
  throw makeError("当前环境无法计算 SHA-256，备份恢复已停止。");
}

export function createPortableBlobDigest(bridge) {
  if (!bridge || typeof bridge.beginWorkbenchBackupHash !== "function"
    || typeof bridge.writeWorkbenchBackupHashChunk !== "function"
    || typeof bridge.finishWorkbenchBackupHash !== "function"
    || typeof bridge.cancelWorkbenchBackupHash !== "function") {
    throw new TypeError("流式 SHA-256 服务尚未准备好。");
  }
  return async function digestPortableBlob(blob) {
    if (!(blob instanceof Blob)) throw new TypeError("待校验内容不是 Blob。");
    const started = await bridge.beginWorkbenchBackupHash(blob.size);
    if (typeof started?.hashId !== "string") throw makeError("无法开始素材 SHA-256 校验。");
    let offset = 0;
    try {
      while (offset < blob.size) {
        const bytes = new Uint8Array(await blob.slice(offset, Math.min(blob.size, offset + CHUNK_BYTES)).arrayBuffer());
        const result = await bridge.writeWorkbenchBackupHashChunk(started.hashId, offset, bytes);
        if (result?.accepted === false || result?.nextOffset !== offset + bytes.length) throw makeError("素材 SHA-256 分块未完整确认。");
        offset += bytes.length;
      }
      const result = await bridge.finishWorkbenchBackupHash(started.hashId);
      if (typeof result?.sha256 !== "string" || !SHA256_PATTERN.test(result.sha256)) throw makeError("素材 SHA-256 结果无效。");
      return result.sha256;
    } catch (error) {
      await bridge.cancelWorkbenchBackupHash(started.hashId).catch(() => {});
      throw error;
    }
  };
}

function normalizeFeatureSwitches(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !FEATURE_NAMES.includes(key))
    || Object.values(value).some((setting) => typeof setting !== "boolean")) {
    throw makeError("工作台功能设置格式无效，备份已停止。");
  }
  const settings = Object.fromEntries(FEATURE_NAMES.map((name) => [name, true]));
  Object.assign(settings, value);
  return settings;
}

function featureSwitchesFromStorage(storage) {
  const raw = storage?.getItem?.(FEATURE_STORAGE_KEY);
  if (raw === null || raw === undefined) return normalizeFeatureSwitches({});
  let stored;
  try { stored = JSON.parse(raw); } catch { throw makeError("工作台功能设置格式无效，备份已停止。"); }
  try {
    return normalizeFeatureSwitches(stored);
  } catch {
    throw makeError("工作台功能设置格式无效，备份已停止。");
  }
}

function manifestBlob(manifest) {
  return new Blob([`${JSON.stringify(manifest)}\n`], { type: "application/json" });
}

function validateRestoreFileList(manifest, fileEntries) {
  if (!Array.isArray(fileEntries) || fileEntries.length !== manifest.files.length) throw makeError("备份文件清单不完整。");
  const manifestByPath = new Map(manifest.files.map((file) => [file.path, file]));
  const fileByPath = new Map();
  const fileIds = new Set();
  for (const entry of fileEntries) {
    const expected = manifestByPath.get(entry?.path);
    if (!expected || typeof entry.fileId !== "string" || !entry.fileId || fileIds.has(entry.fileId)
      || entry.size !== expected.size || entry.sha256 !== expected.sha256 || fileByPath.has(entry.path)) {
      throw makeError("备份来源返回了不匹配的文件清单。");
    }
    fileIds.add(entry.fileId);
    fileByPath.set(entry.path, { ...entry, metadata: expected });
  }
  if (fileByPath.size !== manifest.files.length) throw makeError("备份文件清单缺少必要文件。");
  return fileByPath;
}

async function readRestoreFile(bridge, restoreId, entry, digestBlob) {
  const chunks = [];
  let offset = 0;
  while (offset < entry.size) {
    const result = await bridge.readWorkbenchBackupChunk(restoreId, entry.fileId, offset);
    const bytes = result?.bytes instanceof Uint8Array ? result.bytes
      : Array.isArray(result?.bytes) ? Uint8Array.from(result.bytes)
        : result?.bytes instanceof ArrayBuffer ? new Uint8Array(result.bytes) : null;
    if (!bytes || bytes.length < 1 || bytes.length > CHUNK_BYTES || result.totalBytes !== entry.size
      || offset + bytes.length > entry.size) throw makeError(`备份文件“${entry.path}”读取不完整。`);
    chunks.push(bytes);
    offset += bytes.length;
  }
  const fileBlob = new Blob(chunks, { type: entry.metadata.kind === "records" ? "application/json" : entry.metadata.mimeType });
  if (fileBlob.size !== entry.size) throw makeError(`备份文件“${entry.path}”大小不匹配。`);
  const hash = await sha256Blob(fileBlob, digestBlob, { path: entry.path, phase: "restore" });
  if (hash !== entry.sha256) throw makeError(`备份文件“${entry.path}”SHA-256 哈希不匹配。`);
  return fileBlob;
}

async function decodeRestorePackage(manifest, recordBlobs) {
  const parsedRecords = new Map();
  for (const file of manifest.files) {
    if (file.kind !== "records") continue;
    let records;
    try { records = JSON.parse(await recordBlobs.get(file.path).text()); } catch { throw makeError(`备份记录“${file.path}”不是有效 JSON。`); }
    if (!Array.isArray(records) || records.length !== file.recordCount) throw makeError(`备份记录“${file.path}”数量与清单不一致。`);
    parsedRecords.set(file.path, records);
  }
  const coreRecordFiles = CORE_STORES.map((store) => {
    const path = `core/records/${store}.json`;
    const records = parsedRecords.get(path);
    if (!records) throw makeError(`备份缺少核心数据表 ${store}。`);
    return { path, records };
  });
  const workbenchVersion = manifest.databases.workbench.nativeVersion;
  const sourceWorkbenchStores = workbenchVersion === 3 ? LEGACY_WORKBENCH_STORES
    : workbenchVersion < 6 ? [...LEGACY_WORKBENCH_STORES, ...WORKBENCH_STORES.filter((store) => [
      "refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts"
    ].includes(store))]
      : workbenchVersion === 6 ? WORKBENCH_STORES.filter((store) => !["creationRecipes", "recipeBatchRuns", "recipeBatchItems", "textLayers"].includes(store))
        : workbenchVersion === 7 ? WORKBENCH_STORES.filter((store) => store !== "textLayers")
          : WORKBENCH_STORES;
  const workbenchRecords = Object.fromEntries(WORKBENCH_STORES.map((store) => {
    const records = parsedRecords.get(`workbench/records/${store}.json`);
    if (!records && !sourceWorkbenchStores.includes(store)) return [store, []];
    if (!records) throw makeError(`备份缺少工作台数据表 ${store}。`);
    return [store, records];
  }));
  assertPortableWorkbenchReferences(workbenchRecords, coreRecordFiles);

  const assetsByPath = new Map(manifest.assets.map((asset) => [asset.path, asset]));
  const coreAssets = assetsByPath.size ? manifest.assets.filter((asset) => asset.database === "core") : [];
  const coreAssetRecords = parsedRecords.get("core/records/assets.json");
  if (coreAssetRecords.length !== coreAssets.length) throw makeError("核心素材元数据与二进制文件数量不一致。");
  for (const record of coreAssetRecords) {
    const asset = coreAssets.find((candidate) => candidate.assetId === record.id);
    if (!asset || record.blobRef !== asset.path) throw makeError("核心素材元数据引用了错误的二进制文件。");
  }
  const coreSnapshot = {
    recordFiles: coreRecordFiles,
    assets: coreAssets.map(({ assetId, path, mimeType, size, sha256 }) => ({ assetId, path, mimeType, size, sha256 })),
    omittedSettings: manifest.omittedSettings
  };

  const favoriteBlobRecords = workbenchRecords.savedFavoriteBlobs;
  const favoriteAssets = manifest.assets.filter((asset) => asset.database === "workbench" && asset.store === "savedFavoriteBlobs");
  if (favoriteBlobRecords.length !== favoriteAssets.length) throw makeError("收藏原图记录与二进制文件数量不一致。");
  for (const record of favoriteBlobRecords) {
    const asset = favoriteAssets.find((candidate) => candidate.assetId === record.id);
    if (!asset || record.blobRef !== asset.path) throw makeError("收藏原图记录引用了错误的二进制文件。");
  }
  const workbenchAssets = favoriteAssets.map(({ assetId, path, mimeType, size, sha256 }) => ({ assetId, path, mimeType, size, sha256 }));
  const refinementAssets = manifest.assets.filter((asset) => asset.database === "workbench" && asset.store === "refinementAssets");
  if (workbenchRecords.refinementAssets.length !== refinementAssets.length) throw makeError("精修素材记录与二进制文件数量不一致。");
  const workbenchRefinementAssets = workbenchRecords.refinementAssets.map((record) => {
    const asset = refinementAssets.find((candidate) => candidate.assetId === record.assetId);
    if (!asset || record.blobRef !== asset.path || record.mimeType !== asset.mimeType
      || record.size !== asset.size || record.sha256 !== asset.sha256) {
      throw makeError("精修素材记录引用了错误的二进制文件。");
    }
    return { ...record, path: asset.path };
  });
  const creativeAssetBlobs = manifest.assets.filter((asset) => asset.database === "workbench" && asset.store === "creativeAssetBlobs");
  if (workbenchRecords.creativeAssetBlobs.length !== creativeAssetBlobs.length) throw makeError("创作素材 Blob 记录与二进制文件数量不一致。");
  const workbenchCreativeAssetBlobs = workbenchRecords.creativeAssetBlobs.map((record) => {
    const asset = creativeAssetBlobs.find((candidate) => candidate.assetId === record.blobId);
    if (!asset || record.blobRef !== asset.path || record.sha256 !== asset.sha256 || record.size !== asset.size) {
      throw makeError("创作素材 Blob 记录引用了错误的二进制文件。");
    }
    return { ...record, path: asset.path, mimeType: asset.mimeType };
  });
  return { coreSnapshot, workbenchRecords, workbenchAssets, workbenchRefinementAssets, workbenchCreativeAssetBlobs };
}

function verifyAssetBlob(asset, blob) {
  return blob instanceof Blob && blob.size === asset.size && blob.type === asset.mimeType;
}

function sameRefinementAssetMetadata(expected, actual) {
  return Boolean(expected && actual && actual.assetId === expected.assetId && actual.jobId === expected.jobId
    && actual.role === expected.role && actual.sha256 === expected.sha256 && actual.size === expected.size
    && actual.mimeType === expected.mimeType);
}

function sameCreativeAssetBlobMetadata(expected, actual) {
  return Boolean(expected && actual && actual.blobId === expected.blobId && actual.sha256 === expected.sha256
    && actual.size === expected.size);
}

export function createPortableBackupService({
  coreStorage,
  workbenchDb,
  coreWriteGate,
  beginTransfer,
  bridge,
  indexedDB = globalThis.indexedDB,
  settingsStorage,
  getQueueSnapshot,
  digestBlob,
  uuid = () => globalThis.crypto.randomUUID(),
  now = () => new Date().toISOString(),
  onProgress = () => {}
} = {}) {
  if (!coreStorage || !workbenchDb || !coreWriteGate || typeof coreWriteGate.begin !== "function"
    || typeof coreWriteGate.adopt !== "function" || typeof coreWriteGate.releaseRejectedBegin !== "function"
    || typeof coreWriteGate.confirmStarted !== "function"
    || typeof coreWriteGate.releaseTerminal !== "function" || typeof coreWriteGate.withPortableWritePermit !== "function"
    || typeof coreWriteGate.failClosed !== "function"
    || !bridge || !settingsStorage || typeof getQueueSnapshot !== "function" || typeof beginTransfer !== "function") {
    throw new TypeError("便携备份服务依赖尚未准备好。");
  }
  const report = (progress) => { try { onProgress({ ...progress }); } catch {} };

  async function update(transferId, patch) {
    return workbenchDb.updatePortableTransfer(transferId, patch);
  }

  async function startTransfer(record, options, beforeBegin) {
    await coreWriteGate.begin(record.transferId);
    if (beforeBegin) {
      try {
        await beforeBegin();
      } catch (error) {
        await coreWriteGate.releaseRejectedBegin(record.transferId);
        throw error;
      }
    }
    let started;
    let startError;
    try {
      started = await beginTransfer(record, options);
    } catch (error) {
      startError = error;
    }
    if (started?.accepted === true) {
      await coreWriteGate.confirmStarted(record.transferId);
      return started;
    }
    if (started?.accepted === false) {
      await coreWriteGate.releaseRejectedBegin(record.transferId);
      throw makeError(started.error || "无法锁定备份期间的画布和任务队列。");
    }
    let active;
    try {
      active = await workbenchDb.getActivePortableTransfer();
    } catch (error) {
      coreWriteGate.failClosed(error);
      throw makeError("转移开始结果无法确认；资料锁已保留，请重新打开工作台核对记录。");
    }
    if (active?.transferId === record.transferId && ["in_progress", "blocked"].includes(active.status)) {
      await coreWriteGate.confirmStarted(record.transferId);
      return { accepted: true, result: active };
    }
    if (!active) {
      await coreWriteGate.releaseRejectedBegin(record.transferId);
      throw makeError(startError?.message || "转移没有开始；画布和工作台资料未更改。");
    }
    const error = new Error("转移开始结果与现有日志冲突；资料锁已保留。");
    coreWriteGate.failClosed(error);
    throw makeError(error.message);
  }

  async function ensureTransferLocked(transferId) {
    await coreWriteGate.adopt(transferId);
  }

  async function releaseTerminalTransfer(transferId, status) {
    await coreWriteGate.releaseTerminal(transferId, status);
  }

  async function assertQueueIdle() {
    queueIsIdle(await getQueueSnapshot());
  }

  async function readWorkbenchSnapshot(transferId) {
    const records = {};
    for (const storeName of WORKBENCH_STORES) {
      const rows = [];
      let offset = 0;
      while (true) {
        const page = await workbenchDb.readPortableStorePage(storeName, offset, 100);
        if (!page || page.storeName !== storeName || page.offset !== offset || !Array.isArray(page.records)
          || !Number.isSafeInteger(page.nextOffset) || page.nextOffset !== offset + page.records.length) {
          throw makeError(`工作台 ${storeName} 备份读取不完整。`);
        }
        rows.push(...page.records);
        if (page.done) break;
        offset = page.nextOffset;
      }
      records[storeName] = rows;
      await update(transferId, { phase: `snapshot-workbench-${storeName}`, storeCursor: { database: "workbench", storeName, offset: rows.length } });
      report({ phase: "snapshot-workbench", storeName, completedRecords: rows.length });
    }
    const assets = [];
    for (const [index, record] of records.savedFavoriteBlobs.entries()) {
      const [favorite, blob] = await Promise.all([workbenchDb.getFavorite(record.id), workbenchDb.loadFavoriteBlob(record.id)]);
      if (!favorite || !verifyAssetBlob({ size: favorite.size, mimeType: favorite.mimeType }, blob)) {
        throw makeError(`收藏素材“${record.id}”原图缺失或与资料不匹配，备份已停止。`);
      }
      assets.push({ assetId: record.id, blob, mimeType: favorite.mimeType, size: favorite.size });
      await update(transferId, { phase: "snapshot-workbench-assets", assetCursor: { database: "workbench", index: index + 1 } });
    }
    const refinementAssets = [];
    for (const [index, record] of records.refinementAssets.entries()) {
      const stored = await workbenchDb.getRefinementAssetForTransfer(record.assetId);
      if (!stored || stored.jobId !== record.jobId || stored.role !== record.role || stored.sha256 !== record.sha256
        || stored.size !== record.size || stored.mimeType !== record.mimeType || !verifyAssetBlob(record, stored.blob)) {
        throw makeError(`精修素材“${record.assetId}”原图缺失或与资料不匹配，备份已停止。`);
      }
      refinementAssets.push({ ...record, blob: stored.blob });
      await update(transferId, { phase: "snapshot-workbench-refinement-assets", assetCursor: { database: "workbench", index: index + 1 } });
    }
    const creativeAssetBlobs = [];
    for (const [index, record] of records.creativeAssetBlobs.entries()) {
      const stored = await workbenchDb.getCreativeAssetBlobForTransfer(record.blobId);
      if (!stored || stored.sha256 !== record.sha256 || stored.size !== record.size
        || !(stored.blob instanceof Blob) || stored.blob.size !== record.size || !stored.blob.type) {
        throw makeError(`创作素材 Blob“${record.blobId}”缺失或与资料不匹配，备份已停止。`);
      }
      creativeAssetBlobs.push({ ...record, blob: stored.blob });
      await update(transferId, { phase: "snapshot-workbench-creative-assets", assetCursor: { database: "workbench", index: index + 1 } });
    }
    return { records, assets, refinementAssets, creativeAssetBlobs };
  }

  async function writeExportFiles(transferId, jobId, files) {
    for (const file of files) {
      let offset = 0;
      while (offset < file.size) {
        const bytes = new Uint8Array(await file.blob.slice(offset, Math.min(file.size, offset + CHUNK_BYTES)).arrayBuffer());
        const result = await bridge.writeWorkbenchBackupChunk(jobId, file.path, offset, bytes);
        if (result?.accepted === false || result?.nextOffset !== offset + bytes.byteLength) {
          throw makeError(result?.error || `备份文件“${file.path}”写入未确认。`);
        }
        offset += bytes.byteLength;
      }
      await bridge.finishWorkbenchBackupFile(jobId, file.path);
      await update(transferId, {
        phase: "export-writing",
        storeCursor: file.kind === "records" ? { path: file.path, completed: true } : null,
        assetCursor: file.kind === "asset" ? { path: file.path, completed: true } : null
      });
      report({ phase: "export-writing", path: file.path, completedBytes: offset, totalBytes: file.size });
    }
  }

  async function exportBackup() {
    const existing = await workbenchDb.getActivePortableTransfer();
    if (existing) throw makeError("已有备份恢复或导出尚未结束，请先继续或放弃。");
    await assertQueueIdle();
    const transferId = uuid();
    const startedAt = now();
    const record = {
      transferId,
      formatVersion: FORMAT_VERSION,
      direction: "export",
      phase: "snapshot-core",
      storeCursor: null,
      assetCursor: null,
      owner: "local-canvas-profile",
      restoreTarget: "portable-package-export",
      manifestSha256: null,
      status: "in_progress",
      startedAt,
      updatedAt: startedAt
    };
    const started = await startTransfer(record, { requireEmptyTarget: false });
    let jobId;
    try {
      await assertQueueIdle();
      const coreSnapshot = await coreStorage.readCorePortableRecords({
        indexedDB,
        digestBlob,
        onProgress: async ({ completedRecords, totalRecords }) => {
          await update(transferId, { phase: "snapshot-core-assets", assetCursor: { completed: completedRecords, total: totalRecords } });
          report({ phase: "snapshot-core-assets", completedRecords, totalRecords });
        }
      });
      const {
        records: workbenchRecords,
        assets: workbenchAssets,
        refinementAssets: workbenchRefinementAssets,
        creativeAssetBlobs: workbenchCreativeAssetBlobs
      } = await readWorkbenchSnapshot(transferId);
      const packageData = await buildPortableBackupPackage({
        coreSnapshot,
        workbenchRecords,
        workbenchAssets,
        workbenchRefinementAssets,
        workbenchCreativeAssetBlobs,
        featureSwitches: featureSwitchesFromStorage(settingsStorage),
        createdAt: now(),
        digestBlob
      });
      const manifestHash = await sha256Blob(manifestBlob(packageData.manifest), digestBlob, { phase: "manifest", direction: "export" });
      await update(transferId, { phase: "export-opening", manifestSha256: manifestHash });
      const started = await bridge.beginWorkbenchBackupExport({ transferId, manifest: packageData.manifest });
      if (started?.status === "cancelled") {
        await update(transferId, { status: "abandoned", phase: "cancelled" });
        await releaseTerminalTransfer(transferId, "abandoned");
        return { status: "cancelled" };
      }
      if (started?.status !== "started" || typeof started.jobId !== "string") throw makeError(started?.error || "无法创建备份文件夹。");
      jobId = started.jobId;
      await writeExportFiles(transferId, jobId, packageData.files);
      const result = await bridge.finishWorkbenchBackupExport(jobId);
      if (result?.status !== "completed") throw makeError(result?.error || "备份文件尚未通过完整性校验。");
      await update(transferId, { status: "complete", phase: "complete" });
      await releaseTerminalTransfer(transferId, "complete");
      report({ phase: "complete", direction: "export" });
      return { status: "complete", manifest: packageData.manifest };
    } catch (error) {
      if (jobId) await bridge.cancelWorkbenchBackupExport(jobId).catch(() => {});
      try { await update(transferId, { status: "blocked", phase: "blocked", error: String(error?.message || "备份导出失败。").slice(0, 500) }); } catch {}
      report({ phase: "blocked", direction: "export", error: error?.message || "备份导出失败。" });
      throw error;
    }
  }

  async function openRestorePackage() {
    const source = await bridge.beginWorkbenchBackupRestore();
    if (source?.status === "cancelled") return null;
    if (!source || typeof source.restoreId !== "string") throw makeError(source?.error || "没有选择有效备份文件夹。");
    try {
      validatePortableBackupManifest(source.manifest);
      const filesByPath = validateRestoreFileList(source.manifest, source.files);
      const recordBlobs = new Map();
      let completedFiles = 0;
      for (const [path, entry] of filesByPath) {
        const blob = await readRestoreFile(bridge, source.restoreId, entry, digestBlob);
        if (entry.metadata.kind === "records") recordBlobs.set(path, blob);
        completedFiles += 1;
        report({ phase: "verifying", path, completedFiles, totalFiles: filesByPath.size });
      }
      const decoded = await decodeRestorePackage(source.manifest, recordBlobs);
      const manifestHash = await sha256Blob(manifestBlob(source.manifest), digestBlob, { phase: "manifest", direction: "restore" });
      return { ...decoded, recordBlobs, filesByPath, manifest: source.manifest, manifestHash, restoreId: source.restoreId };
    } catch (error) {
      await bridge.cancelWorkbenchBackupRestore(source.restoreId).catch(() => {});
      throw error;
    }
  }

  async function restoreBackup() {
    await assertQueueIdle();
    const source = await openRestorePackage();
    if (!source) return { status: "cancelled" };
    let transferId;
    try {
      await assertQueueIdle();
      let active = await workbenchDb.getActivePortableTransfer();
      if (active && (active.direction !== "restore" || active.manifestSha256 !== source.manifestHash)) {
        throw makeError("当前未完成的转移与所选备份不一致，请先处理原转移。");
      }
      if (!active) {
        const target = await coreStorage.assertCorePortableTargetEmpty({ indexedDB, snapshot: source.coreSnapshot });
        transferId = uuid();
        const startedAt = now();
        const existingFeatureSwitches = featureSwitchesFromStorage(settingsStorage);
        const record = {
          transferId,
          formatVersion: FORMAT_VERSION,
          direction: "restore",
          phase: "restore-preflight",
          storeCursor: null,
          assetCursor: null,
          owner: "local-canvas-profile",
          restoreTarget: "gpt-node-canvas@20+huajing-workbench@8",
          preservedStarterProject: target.preservedStarterProject,
          manifestSha256: source.manifestHash,
          featureSwitchesBefore: existingFeatureSwitches,
          settingsMayHaveApplied: false,
          status: "in_progress",
          startedAt,
          updatedAt: startedAt
        };
        const started = await startTransfer(record, { requireEmptyTarget: true }, async () => {
          await coreStorage.assertCorePortableTargetEmpty({
            indexedDB,
            snapshot: source.coreSnapshot,
            expectedPreservedStarterProject: target.preservedStarterProject
          });
        });
        active = started.result;
      } else {
        transferId = active.transferId;
        await ensureTransferLocked(transferId);
        if (active.status === "blocked") await update(transferId, { status: "in_progress", phase: "restore-resuming", error: "" });
      }
      await assertQueueIdle();
      const preservedStarterProject = active?.preservedStarterProject ?? null;
      const coreProgress = await coreStorage.inspectCorePortableRestoreProgress(source.coreSnapshot, {
        indexedDB, digestBlob, preservedStarterProject
      });
      await update(transferId, { phase: "restore-core", storeCursor: coreProgress.cursor?.storePath ? { path: coreProgress.cursor.storePath } : null,
        assetCursor: coreProgress.cursor ? { index: coreProgress.cursor.assetIndex } : null });
      if (!coreProgress.complete) {
        await coreStorage.restoreCorePortableRecords(source.coreSnapshot, {
          indexedDB,
          preservedStarterProject,
          readAsset: async (path, context) => {
            const entry = source.filesByPath.get(path);
            if (!entry || entry.metadata.kind !== "asset") throw makeError("核心素材文件不在备份清单中。");
            const blob = await readRestoreFile(bridge, source.restoreId, entry, digestBlob);
            if (!verifyAssetBlob({ size: context?.size, mimeType: context?.mimeType }, blob)) throw makeError(`核心素材“${context?.assetId || ""}”大小或格式不匹配。`);
            return blob;
          },
          digestBlob,
          resumeCursor: coreProgress.cursor,
          writePermit: (work) => coreWriteGate.withPortableWritePermit(transferId, work),
          onProgress: async (progress) => {
            await update(transferId, {
              phase: "restore-core",
              storeCursor: progress.cursor?.storePath ? { path: progress.cursor.storePath, lastKey: progress.cursor.lastKey } : null,
              assetCursor: progress.cursor ? { index: progress.cursor.assetIndex } : null
            });
            report({ phase: "restore-core", path: progress.cursor?.storePath || progress.storePath,
              completedRecords: progress.completedRecords, totalRecords: progress.totalRecords });
          }
        });
      }

      const expectedStores = { ...source.workbenchRecords };
      const workbenchProgress = await workbenchDb.inspectPortableRestoreProgress(transferId, expectedStores);
      const completeStores = new Set(workbenchProgress.completedStores || []);
      for (const storeName of WORKBENCH_STORES.filter((name) => name !== "savedFavoriteBlobs")) {
        if (completeStores.has(storeName)) continue;
        const records = source.workbenchRecords[storeName];
        await workbenchDb.writePortableStore(transferId, storeName, records);
        await update(transferId, { phase: `restore-workbench-${storeName}`, storeCursor: { database: "workbench", storeName, count: records.length } });
        report({ phase: "restore-workbench", storeName, completedRecords: records.length });
      }

      const currentIds = new Set(workbenchProgress.savedFavoriteBlobIds || []);
      const favoriteFiles = source.workbenchAssets.slice().sort((left, right) => left.path.localeCompare(right.path, "en"));
      for (const [index, asset] of favoriteFiles.entries()) {
        if (currentIds.has(asset.assetId)) {
          const existingBlob = await workbenchDb.loadFavoriteBlob(asset.assetId);
          const existingHash = await sha256Blob(existingBlob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "resume" });
          if (!verifyAssetBlob(asset, existingBlob) || existingHash !== asset.sha256) throw makeError("已恢复的收藏原图与备份不匹配，已停止续传。");
        } else {
          const entry = source.filesByPath.get(asset.path);
          if (!entry || entry.metadata.kind !== "asset") throw makeError("收藏原图文件不在备份清单中。");
          const blob = await readRestoreFile(bridge, source.restoreId, entry, digestBlob);
          const assetHash = await sha256Blob(blob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "restore" });
          if (!verifyAssetBlob(asset, blob) || assetHash !== asset.sha256) throw makeError("收藏原图与备份清单不匹配。");
          await workbenchDb.restoreFavoriteBlob(transferId, asset.assetId, blob);
        }
        await update(transferId, { phase: "restore-workbench-assets", assetCursor: { database: "workbench", path: asset.path, index: index + 1 } });
        report({ phase: "restore-workbench-assets", assetId: asset.assetId, completedRecords: index + 1, totalRecords: favoriteFiles.length });
      }

      const refinementAssetIds = new Set(workbenchProgress.refinementAssetIds || []);
      for (const [index, asset] of source.workbenchRefinementAssets.entries()) {
        const metadata = source.workbenchRecords.refinementAssets.find((record) => record.assetId === asset.assetId);
        if (!metadata) throw makeError("精修素材元数据缺失。");
        if (refinementAssetIds.has(asset.assetId)) {
          const existing = await workbenchDb.getRefinementAssetForTransfer(asset.assetId);
          const existingBlob = existing?.blob;
          const existingHash = await sha256Blob(existingBlob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "resume" });
          if (!sameRefinementAssetMetadata(metadata, existing) || !verifyAssetBlob(asset, existingBlob) || existingHash !== asset.sha256) {
            throw makeError("已恢复的精修素材与备份不匹配，已停止续传。");
          }
        } else {
          const entry = source.filesByPath.get(asset.path);
          if (!entry || entry.metadata.kind !== "asset") throw makeError("精修素材文件不在备份清单中。");
          const blob = await readRestoreFile(bridge, source.restoreId, entry, digestBlob);
          const assetHash = await sha256Blob(blob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "restore" });
          if (!verifyAssetBlob(asset, blob) || assetHash !== asset.sha256) throw makeError("精修素材与备份清单不匹配。");
          await workbenchDb.restoreRefinementAssetBlob(transferId, metadata, blob);
        }
        await update(transferId, { phase: "restore-workbench-refinement-assets", assetCursor: { database: "workbench", path: asset.path, index: index + 1 } });
        report({ phase: "restore-workbench-refinement-assets", assetId: asset.assetId, completedRecords: index + 1, totalRecords: source.workbenchRefinementAssets.length });
      }
      const creativeAssetBlobIds = new Set(workbenchProgress.creativeAssetBlobIds || []);
      for (const [index, asset] of source.workbenchCreativeAssetBlobs.entries()) {
        const metadata = source.workbenchRecords.creativeAssetBlobs.find((record) => record.blobId === asset.blobId);
        if (!metadata) throw makeError("创作素材 Blob 元数据缺失。");
        if (creativeAssetBlobIds.has(asset.blobId)) {
          const existing = await workbenchDb.getCreativeAssetBlobForTransfer(asset.blobId);
          const existingBlob = existing?.blob;
          const existingHash = await sha256Blob(existingBlob, digestBlob, { assetId: asset.blobId, path: asset.path, phase: "resume" });
          if (!sameCreativeAssetBlobMetadata(metadata, existing) || !verifyAssetBlob(asset, existingBlob) || existingHash !== asset.sha256) {
            throw makeError("已恢复的创作素材 Blob 与备份不匹配，已停止续传。");
          }
        } else {
          const entry = source.filesByPath.get(asset.path);
          if (!entry || entry.metadata.kind !== "asset") throw makeError("创作素材 Blob 文件不在备份清单中。");
          const blob = await readRestoreFile(bridge, source.restoreId, entry, digestBlob);
          const assetHash = await sha256Blob(blob, digestBlob, { assetId: asset.blobId, path: asset.path, phase: "restore" });
          if (!verifyAssetBlob(asset, blob) || assetHash !== asset.sha256) throw makeError("创作素材 Blob 与备份清单不匹配。");
          await workbenchDb.restoreCreativeAssetBlob(transferId, asset, blob);
        }
        await update(transferId, { phase: "restore-workbench-creative-assets", assetCursor: { database: "workbench", path: asset.path, index: index + 1 } });
        report({ phase: "restore-workbench-creative-assets", assetId: asset.blobId, completedRecords: index + 1, totalRecords: source.workbenchCreativeAssetBlobs.length });
      }
      const finalProgress = await workbenchDb.inspectPortableRestoreProgress(transferId, expectedStores);
      if (!finalProgress.complete) throw makeError("工作台资料恢复尚未完整完成。");

      const activeRecord = await workbenchDb.getPortableTransfer(transferId);
      if (activeRecord?.featureSwitchesBefore) {
        await update(transferId, { phase: "restore-settings", settingsMayHaveApplied: true });
        settingsStorage.setItem(FEATURE_STORAGE_KEY, JSON.stringify(normalizeFeatureSwitches(source.manifest.portableSettings.featureSwitches)));
      }
      await bridge.finishWorkbenchBackupRestore(source.restoreId);
      await update(transferId, { status: "complete", phase: "complete" });
      await releaseTerminalTransfer(transferId, "complete");
      report({ phase: "complete", direction: "restore" });
      return { status: "complete", manifest: source.manifest };
    } catch (error) {
      if (transferId) {
        try { await update(transferId, { status: "blocked", phase: "blocked", error: String(error?.message || "备份恢复失败。").slice(0, 500) }); } catch {}
      }
      await bridge.cancelWorkbenchBackupRestore(source.restoreId).catch(() => {});
      report({ phase: "blocked", direction: "restore", error: error?.message || "备份恢复失败。" });
      throw error;
    }
  }

  async function abandonBackup() {
    const active = await workbenchDb.getActivePortableTransfer();
    if (!active) return { status: "idle" };
    await ensureTransferLocked(active.transferId);
    if (active.direction === "export") {
      await update(active.transferId, { status: "abandoned", phase: "abandoned" });
      await releaseTerminalTransfer(active.transferId, "abandoned");
      return { status: "abandoned" };
    }
    const source = await openRestorePackage();
    if (!source) return { status: "cancelled" };
    try {
      if (source.manifestHash !== active.manifestSha256) throw makeError("所选备份不是本次恢复使用的原始备份。");
      await update(active.transferId, { status: "in_progress", phase: "restore-abandoning" });
      const preservedStarterProject = active.preservedStarterProject ?? null;
      const coreProgress = await coreStorage.inspectCorePortableRestoreProgress(source.coreSnapshot, { indexedDB, digestBlob, preservedStarterProject });
      await workbenchDb.inspectPortableRestoreProgress(active.transferId, source.workbenchRecords);
      for (const asset of source.workbenchRefinementAssets) {
        const current = await workbenchDb.getRefinementAssetForTransfer(asset.assetId);
        if (!current) continue;
        const metadata = source.workbenchRecords.refinementAssets.find((record) => record.assetId === asset.assetId);
        if (!sameRefinementAssetMetadata(metadata, current)) throw makeError("无法证明精修素材属于本次恢复，拒绝清理。");
        if (current.blob !== undefined) {
          const hash = await sha256Blob(current.blob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "abandon" });
          if (!verifyAssetBlob(asset, current.blob) || hash !== asset.sha256) {
            throw makeError("精修素材 Blob 与本次备份不匹配，拒绝清理。");
          }
        }
      }
      for (const asset of source.workbenchCreativeAssetBlobs) {
        const current = await workbenchDb.getCreativeAssetBlobForTransfer(asset.blobId);
        if (!current) continue;
        if (!sameCreativeAssetBlobMetadata(asset, current)) throw makeError("无法证明创作素材 Blob 属于本次恢复，拒绝清理。");
        if (current.blob !== undefined) {
          const hash = await sha256Blob(current.blob, digestBlob, { assetId: asset.blobId, path: asset.path, phase: "abandon" });
          if (!verifyAssetBlob(asset, current.blob) || hash !== asset.sha256) {
            throw makeError("创作素材 Blob 与本次备份不匹配，拒绝清理。");
          }
        }
      }
      await coreStorage.clearCorePortableTarget({ snapshot: source.coreSnapshot, resumeCursor: coreProgress.cursor, indexedDB, digestBlob,
        preservedStarterProject,
        writePermit: (work) => coreWriteGate.withPortableWritePermit(active.transferId, work) });
      await workbenchDb.clearPortableRestoreTarget(active.transferId, source.workbenchRecords);
      if (active.settingsMayHaveApplied === true && active.featureSwitchesBefore) {
        settingsStorage.setItem(FEATURE_STORAGE_KEY, JSON.stringify(active.featureSwitchesBefore));
      }
      await bridge.finishWorkbenchBackupRestore(source.restoreId);
      await update(active.transferId, { status: "abandoned", phase: "abandoned" });
      await releaseTerminalTransfer(active.transferId, "abandoned");
      return { status: "abandoned" };
    } catch (error) {
      try { await update(active.transferId, { status: "blocked", phase: "blocked", error: String(error?.message || "无法安全放弃恢复。").slice(0, 500) }); } catch {}
      await bridge.cancelWorkbenchBackupRestore(source.restoreId).catch(() => {});
      throw error;
    }
  }

  return Object.freeze({ exportBackup, restoreBackup, abandonBackup });
}
