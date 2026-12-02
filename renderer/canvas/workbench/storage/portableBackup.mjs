const FORMAT = "huajing-workbench-backup";
const FORMAT_VERSION = 4;
const CORE_STORES = Object.freeze(["projects", "assets", "runs", "libraryItems", "settings"]);
const LEGACY_WORKBENCH_STORES = Object.freeze([
  "batches", "batchItems", "commandJournal", "workflowTemplates", "workflowTemplateRevisions", "workflowRuns",
  "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites", "resultTags", "favoriteUses"
]);
const REFINEMENT_STORES = Object.freeze(["refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts"]);
const STUDIO_STORES = Object.freeze([
  "creativeProjects", "creativeVersions", "creativeAssets", "creativeAssetBlobs", "flowDefinitions",
  "creativeRuns", "creativeOperations", "reviewDecisions", "deliverySets"
]);
const RECIPE_STORES = Object.freeze(["creationRecipes", "recipeBatchRuns", "recipeBatchItems"]);
const TEXT_LAYER_STORES = Object.freeze(["textLayers"]);
const WORKBENCH_STORES = Object.freeze([...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES, ...STUDIO_STORES, ...RECIPE_STORES, ...TEXT_LAYER_STORES]);
const LEGACY_FEATURE_NAMES = Object.freeze(["workbench", "batchPlanner", "workflowRunner", "assetLibrary", "newExporter"]);
const FEATURE_NAMES = Object.freeze([...LEGACY_FEATURE_NAMES, "refinementRunner", "compositionEngine"]);
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const ASSET_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
const RESTORE_ORIGIN = "huajing-workbench-backup/v1";
const FORBIDDEN_FIELD = /(?:access|refresh)?token|cookie|authorization|credential|session(?:id)?/i;

function isPlainRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
}

function assertJsonValue(value, label, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label}只能包含有限数字。`);
    return;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) throw new TypeError(`${label}中的图片必须单独保存。`);
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new TypeError(`${label}不能包含循环引用。`);
    ancestors.add(value);
    for (const child of value) assertJsonValue(child, label, ancestors);
    ancestors.delete(value);
    return;
  }
  if (!isPlainRecord(value) || ancestors.has(value)) throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  ancestors.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_FIELD.test(key)) throw new TypeError(`${label}含有禁止导出的登录或会话字段。`);
    assertJsonValue(child, label, ancestors);
  }
  ancestors.delete(value);
}

function exactKeys(value, keys, label) {
  if (!isPlainRecord(value) || Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new TypeError(`${label}字段无效。`);
  }
}

function safeId(value, label) {
  if (typeof value !== "string" || !ASSET_ID_PATTERN.test(value)) throw new TypeError(`${label}编号无效。`);
  return value;
}

function coreFilePath(storeName) {
  return `core/records/${storeName}.json`;
}

function workbenchFilePath(storeName) {
  return `workbench/records/${storeName}.json`;
}

function exactRecordFiles(files, database, stores) {
  if (!Array.isArray(files) || files.length !== stores.length) throw new TypeError(`${database}记录文件清单不完整。`);
  return stores.map((storeName, index) => {
    const file = files[index];
    const expectedPath = database === "core" ? coreFilePath(storeName) : workbenchFilePath(storeName);
    if (!file || file.path !== expectedPath || !Array.isArray(file.records)) throw new TypeError(`${database}记录文件路径或内容无效。`);
    file.records.forEach((record) => assertJsonValue(record, `${database}/${storeName}`));
    return file;
  });
}

function featureSwitchSnapshot(value, names = FEATURE_NAMES) {
  exactKeys(value, names, "工作台功能设置");
  const snapshot = {};
  for (const name of names) {
    if (typeof value[name] !== "boolean") throw new TypeError(`工作台功能设置必须是 ${names.length} 个布尔值。`);
    snapshot[name] = value[name];
  }
  return snapshot;
}

async function sha256Blob(blob, digestBlob, details) {
  const hash = typeof digestBlob === "function"
    ? await digestBlob(blob, details)
    : await globalThis.crypto?.subtle?.digest("SHA-256", await blob.arrayBuffer());
  if (typeof hash === "string" && SHA256_PATTERN.test(hash)) return hash;
  if (hash instanceof ArrayBuffer || ArrayBuffer.isView(hash)) {
    const bytes = hash instanceof ArrayBuffer ? new Uint8Array(hash) : new Uint8Array(hash.buffer, hash.byteOffset, hash.byteLength);
    const result = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    if (SHA256_PATTERN.test(result)) return result;
  }
  throw new Error("当前环境无法计算 SHA-256，备份已停止。");
}

function assertUniqueRecords(records, field, label) {
  const seen = new Set();
  for (const record of records) {
    const id = record?.[field];
    if (typeof id !== "string" || !id || seen.has(id)) throw new TypeError(`${label}编号缺失或重复。`);
    seen.add(id);
  }
  return seen;
}

function assertPortableWorkbenchReferences(workbenchRecords, coreRecordFiles) {
  if (!workbenchRecords || !isPlainRecord(workbenchRecords)) throw new TypeError("工作台备份资料无效。");
  for (const storeName of WORKBENCH_STORES) {
    if ((RECIPE_STORES.includes(storeName) || TEXT_LAYER_STORES.includes(storeName)) && workbenchRecords[storeName] === undefined) continue;
    if (!Array.isArray(workbenchRecords[storeName])) throw new TypeError(`工作台 ${storeName} 数据缺失。`);
    workbenchRecords[storeName].forEach((record) => assertJsonValue(record, `workbench/${storeName}`));
  }
  const projectFile = coreRecordFiles.find((file) => file.path === coreFilePath("projects"));
  const coreAssetsFile = coreRecordFiles.find((file) => file.path === coreFilePath("assets"));
  if (!projectFile || !coreAssetsFile) throw new TypeError("核心项目或素材记录缺失。");
  const projects = assertUniqueRecords(projectFile.records, "id", "核心项目");
  const coreAssets = assertUniqueRecords(coreAssetsFile.records, "id", "核心素材");
  const batches = assertUniqueRecords(workbenchRecords.batches, "batchId", "批次");
  const templates = assertUniqueRecords(workbenchRecords.workflowTemplates, "templateId", "工作流模板");
  const favorites = assertUniqueRecords(workbenchRecords.savedFavorites, "id", "收藏素材");
  const collections = assertUniqueRecords(workbenchRecords.collections, "id", "素材集合");
  const runs = assertUniqueRecords(workbenchRecords.workflowRuns, "workflowId", "工作流运行");
  const refinementJobs = assertUniqueRecords(workbenchRecords.refinementJobs, "jobId", "精修作业");
  assertUniqueRecords(workbenchRecords.refinementTiles, "key", "精修切片");
  assertUniqueRecords(workbenchRecords.refinementAssets, "assetId", "精修素材");
  assertUniqueRecords(workbenchRecords.compositionAttempts, "compositionId", "合成尝试");
  for (const storeName of STUDIO_STORES.filter((name) => name !== "creativeAssetBlobs")) {
    assertUniqueRecords(workbenchRecords[storeName], "id", storeName);
  }
  const creativeBlobIds = new Set();
  for (const blob of workbenchRecords.creativeAssetBlobs) {
    const blobId = blob?.blobId;
    if (typeof blobId !== "string" || !blobId || creativeBlobIds.has(blobId)
      || typeof blob.sha256 !== "string" || !SHA256_PATTERN.test(blob.sha256)
      || !Number.isSafeInteger(blob.size) || blob.size <= 0) {
      throw new TypeError("创作素材 Blob 元数据缺失或重复。");
    }
    creativeBlobIds.add(blobId);
  }
  for (const asset of workbenchRecords.creativeAssets) {
    if (typeof asset.blobId !== "string" || !creativeBlobIds.has(asset.blobId)) {
      throw new TypeError("创作素材引用了不存在的 Blob。引用错误。");
    }
  }

  for (const item of workbenchRecords.batchItems) {
    if (!batches.has(item.batchId)) throw new TypeError("批次项目引用了不存在的批次。引用错误。");
    const batch = workbenchRecords.batches.find((record) => record.batchId === item.batchId);
    if (item.projectId !== undefined && item.projectId !== batch.projectId) throw new TypeError("批次项目与批次画布引用不一致。引用错误。");
  }
  for (const command of workbenchRecords.commandJournal) {
    if (!batches.has(command.batchId)) throw new TypeError("批次命令引用了不存在的批次。引用错误。");
  }
  for (const revision of workbenchRecords.workflowTemplateRevisions) {
    if (!templates.has(revision.templateId)) throw new TypeError("工作流修订版引用了不存在的模板。引用错误。");
  }
  for (const run of workbenchRecords.workflowRuns) {
    if (run.templateId !== undefined && !templates.has(run.templateId)) throw new TypeError("工作流运行引用了不存在的模板。引用错误。");
    if (run.upstreamBatchId !== undefined && !batches.has(run.upstreamBatchId)) throw new TypeError("工作流运行引用了不存在的批次。引用错误。");
  }
  for (const batch of workbenchRecords.batches) {
    if (typeof batch.projectId === "string" && !projects.has(batch.projectId)) throw new TypeError("批次引用了不存在的核心画布。引用错误。");
    if (typeof batch.sourceProjectId === "string" && !projects.has(batch.sourceProjectId)) throw new TypeError("批次来源引用了不存在的核心画布。引用错误。");
  }
  const favoriteBlobIds = new Set(workbenchRecords.savedFavoriteBlobs.map((blob) => blob?.id).filter((id) => typeof id === "string"));
  for (const favorite of workbenchRecords.savedFavorites) {
    const isStandaloneComposite = favorite.kind === "text-composite" && favorite.assetId === favorite.id && favoriteBlobIds.has(favorite.id);
    if (!isStandaloneComposite && typeof favorite.assetId === "string" && !coreAssets.has(favorite.assetId)) {
      throw new TypeError("收藏素材引用了不存在的核心图片。引用错误。");
    }
  }
  for (const blob of workbenchRecords.savedFavoriteBlobs) {
    if (!favorites.has(blob.id)) throw new TypeError("收藏原图引用了不存在的收藏资料。引用错误。");
  }
  for (const link of workbenchRecords.collectionFavorites) {
    if (!collections.has(link.collectionId) || !favorites.has(link.favoriteId)) throw new TypeError("素材集合引用了不存在的素材。引用错误。");
  }
  for (const use of workbenchRecords.favoriteUses) {
    if (!favorites.has(use.favoriteId)) throw new TypeError("收藏素材占用引用了不存在的收藏资料。引用错误。");
    const ownerSet = use.kind === "template" ? templates
      : use.kind === "batch" ? batches
        : use.kind === "run" ? runs : null;
    if (ownerSet && !ownerSet.has(use.ownerId)) throw new TypeError("收藏素材占用引用了不存在的对象。引用错误。");
  }
  for (const storeName of ["refinementTiles", "refinementAssets", "compositionAttempts"]) {
    for (const record of workbenchRecords[storeName]) {
      if (!refinementJobs.has(record.jobId)) throw new TypeError(`${storeName} 引用了不存在的精修作业。引用错误。`);
    }
  }
  const recipeBatchRuns = new Set((workbenchRecords.recipeBatchRuns || []).map((run) => run.batchRunId));
  for (const item of workbenchRecords.recipeBatchItems || []) {
    if (!recipeBatchRuns.has(item.batchRunId)) throw new TypeError("recipeBatchItems 引用了不存在的配方批量任务。引用错误。");
  }
  return true;
}

function makeRecordBlob(records, path) {
  const json = `${JSON.stringify(records)}\n`;
  return new Blob([new TextEncoder().encode(json)], { type: "application/json" });
}

async function buildPortableBackupPackage({
  coreSnapshot,
  workbenchRecords,
  workbenchAssets,
  workbenchRefinementAssets = [],
  workbenchCreativeAssetBlobs = [],
  featureSwitches,
  createdAt = new Date().toISOString(),
  digestBlob
} = {}) {
  if (!coreSnapshot || !Array.isArray(coreSnapshot.recordFiles) || !Array.isArray(coreSnapshot.assets)
    || !Array.isArray(coreSnapshot.omittedSettings)) throw new TypeError("核心数据库备份快照无效。");
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) throw new TypeError("备份时间无效。");
  const coreRecords = exactRecordFiles(coreSnapshot.recordFiles, "core", CORE_STORES);
  if (!workbenchRecords || LEGACY_WORKBENCH_STORES.some((name) => !Array.isArray(workbenchRecords[name]))
    || REFINEMENT_STORES.some((name) => workbenchRecords[name] !== undefined && !Array.isArray(workbenchRecords[name]))
    || STUDIO_STORES.some((name) => !Array.isArray(workbenchRecords[name]))
    || RECIPE_STORES.some((name) => workbenchRecords[name] !== undefined && !Array.isArray(workbenchRecords[name]))
    || TEXT_LAYER_STORES.some((name) => workbenchRecords[name] !== undefined && !Array.isArray(workbenchRecords[name]))) {
    throw new TypeError("工作台备份快照数据表无效。");
  }
  const normalizedWorkbench = Object.fromEntries(WORKBENCH_STORES.map((name) => [name, structuredClone(workbenchRecords[name] || [])]));
  const flags = featureSwitchSnapshot(featureSwitches);
  normalizedWorkbench.savedFavoriteBlobs.forEach((record) => {
    if (!isPlainRecord(record)) throw new TypeError("收藏原图索引无效。");
    safeId(record.id, "收藏原图");
  });
  const favorites = [...workbenchAssets].sort((left, right) => String(left.assetId).localeCompare(String(right.assetId), "en"));
  if (new Set(favorites.map(({ assetId }) => assetId)).size !== favorites.length) throw new TypeError("收藏原图编号重复。");
  const blobIds = normalizedWorkbench.savedFavoriteBlobs.map(({ id }) => id).sort();
  const assetIds = favorites.map(({ assetId }) => assetId).sort();
  if (JSON.stringify(blobIds) !== JSON.stringify(assetIds)) throw new TypeError("收藏原图记录与二进制素材数量不一致。");

  const coreAssetIds = new Set();
  const coreAssetHashes = new Map();
  for (const [index, asset] of coreSnapshot.assets.entries()) {
    if (!asset || typeof asset.assetId !== "string" || !asset.assetId || coreAssetIds.has(asset.assetId)
      || asset.path !== `core/assets/${String(index + 1).padStart(8, "0")}.blob`
      || typeof Blob === "undefined" || !(asset.blob instanceof Blob) || asset.blob.size !== asset.size || asset.blob.type !== asset.mimeType
      || !Number.isSafeInteger(asset.size) || asset.size <= 0 || typeof asset.mimeType !== "string" || !asset.mimeType) {
      throw new TypeError("核心素材二进制备份索引无效。");
    }
    coreAssetIds.add(asset.assetId);
    const actualHash = await sha256Blob(asset.blob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "export" });
    if (asset.sha256 && actualHash !== asset.sha256) throw new Error(`核心素材“${asset.assetId}”哈希不匹配。`);
    coreAssetHashes.set(asset.assetId, actualHash);
  }
  const workbenchAssetFiles = [];
  const assetMetadata = [];
  const savedBlobPath = new Map();
  for (const [index, asset] of favorites.entries()) {
    const path = `workbench/assets/${String(index + 1).padStart(8, "0")}.blob`;
    const mimeType = asset.mimeType || asset.blob?.type;
    if (!asset || !ASSET_ID_PATTERN.test(String(asset.assetId)) || typeof Blob === "undefined" || !(asset.blob instanceof Blob)
      || asset.blob.size <= 0 || asset.blob.size !== asset.size || asset.blob.type !== mimeType
      || !mimeType?.toLowerCase().startsWith("image/")) throw new TypeError("收藏原图二进制备份索引无效。");
    const sha256 = await sha256Blob(asset.blob, digestBlob, { assetId: asset.assetId, path, phase: "export" });
    savedBlobPath.set(asset.assetId, path);
    assetMetadata.push({ database: "workbench", store: "savedFavoriteBlobs", assetId: asset.assetId, path, mimeType, size: asset.size, sha256 });
    workbenchAssetFiles.push({ path, kind: "asset", database: "workbench", store: "savedFavoriteBlobs", assetId: asset.assetId, mimeType, size: asset.size, sha256, blob: asset.blob });
  }
  normalizedWorkbench.savedFavoriteBlobs = normalizedWorkbench.savedFavoriteBlobs.map(({ id }) => ({ id, blobRef: savedBlobPath.get(id) }));
  for (const record of normalizedWorkbench.savedFavoriteBlobs) {
    if (typeof record.blobRef !== "string") throw new TypeError("收藏原图路径引用缺失。");
  }

  if (!Array.isArray(workbenchRefinementAssets)) throw new TypeError("精修素材二进制备份索引无效。");
  const refinementAssets = [...workbenchRefinementAssets].sort((left, right) => String(left.assetId).localeCompare(String(right.assetId), "en"));
  const refinementRecords = normalizedWorkbench.refinementAssets;
  if (refinementAssets.length !== refinementRecords.length
    || new Set(refinementAssets.map(({ assetId }) => assetId)).size !== refinementAssets.length) {
    throw new TypeError("精修素材记录与二进制素材数量不一致。");
  }
  const refinementBlobPaths = new Map();
  const refinementAssetFiles = [];
  for (const [index, asset] of refinementAssets.entries()) {
    const path = `workbench/refinement-assets/${String(index + 1).padStart(8, "0")}.blob`;
    const record = refinementRecords.find((row) => row.assetId === asset.assetId);
    const mimeType = asset.mimeType || asset.blob?.type;
    if (!asset || !record || !ASSET_ID_PATTERN.test(String(asset.assetId))
      || typeof Blob === "undefined" || !(asset.blob instanceof Blob)
      || asset.blob.size <= 0 || asset.blob.size !== asset.size || asset.blob.type !== mimeType
      || !mimeType?.toLowerCase().startsWith("image/")
      || asset.jobId !== record.jobId || asset.role !== record.role || asset.sha256 !== record.sha256
      || asset.size !== record.size || mimeType !== record.mimeType) {
      throw new TypeError("精修素材二进制备份索引无效。");
    }
    const sha256 = await sha256Blob(asset.blob, digestBlob, { assetId: asset.assetId, path, phase: "export" });
    if (sha256 !== asset.sha256) throw new Error(`精修素材“${asset.assetId}”哈希不匹配。`);
    refinementBlobPaths.set(asset.assetId, path);
    assetMetadata.push({ database: "workbench", store: "refinementAssets", assetId: asset.assetId, path, mimeType, size: asset.size, sha256 });
    refinementAssetFiles.push({ path, kind: "asset", database: "workbench", store: "refinementAssets", assetId: asset.assetId, mimeType, size: asset.size, sha256, blob: asset.blob });
  }
  normalizedWorkbench.refinementAssets = normalizedWorkbench.refinementAssets.map((record) => {
    const blobRef = refinementBlobPaths.get(record.assetId);
    if (typeof blobRef !== "string") throw new TypeError("精修素材路径引用缺失。");
    return { ...record, blobRef };
  });

  if (!Array.isArray(workbenchCreativeAssetBlobs)) throw new TypeError("创作素材 Blob 二进制备份索引无效。");
  const creativeBlobs = [...workbenchCreativeAssetBlobs].sort((left, right) => String(left?.blobId).localeCompare(String(right?.blobId), "en"));
  const creativeBlobRecords = normalizedWorkbench.creativeAssetBlobs;
  if (creativeBlobs.length !== creativeBlobRecords.length
    || new Set(creativeBlobs.map((asset) => asset?.blobId)).size !== creativeBlobs.length) {
    throw new TypeError("创作素材 Blob 记录与二进制素材数量不一致。");
  }
  const creativeBlobPaths = new Map();
  const creativeAssetFiles = [];
  for (const [index, asset] of creativeBlobs.entries()) {
    const path = `workbench/creative-assets/${String(index + 1).padStart(8, "0")}.blob`;
    const record = asset && creativeBlobRecords.find((row) => row.blobId === asset.blobId);
    const mimeType = asset?.blob?.type;
    if (!asset || !record || !ASSET_ID_PATTERN.test(String(asset.blobId))
      || typeof Blob === "undefined" || !(asset.blob instanceof Blob)
      || asset.blob.size <= 0 || asset.blob.size !== asset.size || !mimeType || mimeType !== mimeType.toLowerCase()
      || !SHA256_PATTERN.test(String(asset.sha256)) || asset.size !== record.size) {
      throw new TypeError("创作素材 Blob 二进制索引无效。");
    }
    if (asset.sha256 !== record.sha256) throw new TypeError("创作素材 Blob 哈希元数据与记录不匹配。");
    const sha256 = await sha256Blob(asset.blob, digestBlob, { assetId: asset.blobId, path, phase: "export" });
    if (sha256 !== asset.sha256) throw new Error(`创作素材 Blob“${asset.blobId}”哈希不匹配。`);
    creativeBlobPaths.set(asset.blobId, path);
    assetMetadata.push({ database: "workbench", store: "creativeAssetBlobs", assetId: asset.blobId, path, mimeType, size: asset.size, sha256 });
    creativeAssetFiles.push({ path, kind: "asset", database: "workbench", store: "creativeAssetBlobs", assetId: asset.blobId, mimeType, size: asset.size, sha256, blob: asset.blob });
  }
  normalizedWorkbench.creativeAssetBlobs = normalizedWorkbench.creativeAssetBlobs.map((record) => {
    const blobRef = creativeBlobPaths.get(record.blobId);
    if (typeof blobRef !== "string") throw new TypeError("创作素材 Blob 路径引用缺失。");
    return { ...record, blobRef };
  });
  assertPortableWorkbenchReferences(normalizedWorkbench, coreRecords);

  const recordFiles = [];
  for (const file of coreRecords) recordFiles.push({ path: file.path, database: "core", store: file.path.slice("core/records/".length, -".json".length), records: file.records });
  for (const storeName of WORKBENCH_STORES) recordFiles.push({
    path: workbenchFilePath(storeName), database: "workbench", store: storeName, records: normalizedWorkbench[storeName]
  });

  const files = [];
  for (const file of recordFiles) {
    const blob = makeRecordBlob(file.records, file.path);
    const sha256 = await sha256Blob(blob, digestBlob, { path: file.path, phase: "export" });
    files.push({ path: file.path, kind: "records", database: file.database, store: file.store, recordCount: file.records.length, size: blob.size, sha256, blob });
  }
  const coreAssetFiles = [];
  for (const asset of coreSnapshot.assets) {
    const sha256 = coreAssetHashes.get(asset.assetId);
    assetMetadata.push({ database: "core", store: "assets", assetId: asset.assetId, path: asset.path, mimeType: asset.mimeType, size: asset.size, sha256 });
    coreAssetFiles.push({ path: asset.path, kind: "asset", database: "core", store: "assets", assetId: asset.assetId, mimeType: asset.mimeType, size: asset.size, sha256, blob: asset.blob });
  }
  files.push(...coreAssetFiles, ...workbenchAssetFiles, ...refinementAssetFiles, ...creativeAssetFiles);
  files.sort((left, right) => left.path.localeCompare(right.path, "en"));

  const coreCounts = Object.fromEntries(coreRecords.map((file) => [file.path.slice("core/records/".length, -".json".length), file.records.length]));
  const workbenchCounts = Object.fromEntries(WORKBENCH_STORES.map((storeName) => [storeName, normalizedWorkbench[storeName].length]));
  const manifest = {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    createdAt,
    databases: {
      core: { name: "gpt-node-canvas", nativeVersion: 20, stores: coreCounts },
      workbench: { name: "huajing-workbench", nativeVersion: 8, stores: workbenchCounts }
    },
    files: files.map(({ path, kind, database, store, recordCount, assetId, mimeType, size, sha256 }) => ({
      path, kind, database, store,
      ...(recordCount === undefined ? {} : { recordCount }),
      ...(assetId === undefined ? {} : { assetId }),
      ...(mimeType === undefined ? {} : { mimeType }),
      size,
      sha256
    })),
    assets: assetMetadata.sort((left, right) => left.path.localeCompare(right.path, "en")),
    omittedSettings: coreSnapshot.omittedSettings.map((item) => ({ key: String(item.key), reason: String(item.reason) })),
    portableSettings: { featureSwitches: flags },
    totalBytes: files.reduce((total, file) => total + file.size, 0)
  };
  validatePortableBackupManifest(manifest);
  return { manifest, files };
}

function validatePortableBackupManifest(manifest) {
  exactKeys(manifest, ["format", "formatVersion", "createdAt", "databases", "files", "assets", "omittedSettings", "portableSettings", "totalBytes"], "备份清单");
  if (!isPlainRecord(manifest) || manifest.format !== FORMAT || ![1, 2, 3, 4].includes(manifest.formatVersion) || typeof manifest.createdAt !== "string"
    || Number.isNaN(Date.parse(manifest.createdAt)) || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0) {
    throw new TypeError("备份格式版本或总大小无效。");
  }
  exactKeys(manifest.databases, ["core", "workbench"], "数据库清单");
  exactKeys(manifest.databases.core, ["name", "nativeVersion", "stores"], "核心数据库清单");
  exactKeys(manifest.databases.workbench, ["name", "nativeVersion", "stores"], "工作台数据库清单");
  const workbenchVersion = manifest.databases.workbench.nativeVersion;
  const stores = workbenchVersion === 3 ? LEGACY_WORKBENCH_STORES
    : workbenchVersion < 6 ? [...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES]
      : workbenchVersion === 6 ? [...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES, ...STUDIO_STORES]
        : workbenchVersion === 7 ? [...LEGACY_WORKBENCH_STORES, ...REFINEMENT_STORES, ...STUDIO_STORES, ...RECIPE_STORES]
          : WORKBENCH_STORES;
  const features = workbenchVersion === 3 ? LEGACY_FEATURE_NAMES : FEATURE_NAMES;
  if (manifest.databases.core.name !== "gpt-node-canvas" || manifest.databases.core.nativeVersion !== 20
    || manifest.databases.workbench.name !== "huajing-workbench"
    || !(manifest.formatVersion === 1 && [3, 4, 5].includes(workbenchVersion)
      || manifest.formatVersion === 2 && workbenchVersion === 6
      || manifest.formatVersion === 3 && workbenchVersion === 7
      || manifest.formatVersion === 4 && workbenchVersion === 8)) {
    throw new TypeError("备份数据库版本不受支持。");
  }
  exactKeys(manifest.databases.core.stores, CORE_STORES, "核心数据表计数");
  exactKeys(manifest.databases.workbench.stores, stores, "工作台数据表计数");
  for (const count of [...Object.values(manifest.databases.core.stores), ...Object.values(manifest.databases.workbench.stores)]) {
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError("备份数据表记录数无效。");
  }
  exactKeys(manifest.portableSettings, ["featureSwitches"], "可移植设置");
  featureSwitchSnapshot(manifest.portableSettings.featureSwitches, features);
  if (!Array.isArray(manifest.omittedSettings) || manifest.omittedSettings.some((item) => !isPlainRecord(item)
    || Object.keys(item).some((key) => !["key", "reason"].includes(key)) || typeof item.key !== "string" || typeof item.reason !== "string")) {
    throw new TypeError("被省略设置说明无效。");
  }
  if (!Array.isArray(manifest.assets) || !Array.isArray(manifest.files)) throw new TypeError("备份文件清单无效。");
  const expectedRecordPaths = [
    ...CORE_STORES.map(coreFilePath), ...stores.map(workbenchFilePath)
  ];
  const fileByPath = new Map();
  let totalBytes = 0;
  for (const file of manifest.files) {
    if (!isPlainRecord(file) || typeof file.path !== "string" || file.path.includes("..") || file.path.includes("\\")
      || file.path.startsWith("/") || file.path.includes("\0") || !Number.isSafeInteger(file.size) || file.size < 0
      || typeof file.sha256 !== "string" || !SHA256_PATTERN.test(file.sha256) || fileByPath.has(file.path)) {
      throw new TypeError("备份路径、大小或 SHA-256 哈希无效。");
    }
    fileByPath.set(file.path, file);
    totalBytes += file.size;
    if (file.kind === "records") {
      exactKeys(file, ["path", "kind", "database", "store", "recordCount", "size", "sha256"], "记录文件");
      const expectedPath = file.database === "core" ? coreFilePath(file.store) : workbenchFilePath(file.store);
      if (file.path !== expectedPath || !expectedRecordPaths.includes(file.path) || !Number.isSafeInteger(file.recordCount) || file.recordCount < 0
        || manifest.databases[file.database]?.stores?.[file.store] !== file.recordCount) throw new TypeError("记录文件路径或数量与清单不一致。");
    } else if (file.kind === "asset") {
      exactKeys(file, ["path", "kind", "database", "store", "assetId", "mimeType", "size", "sha256"], "素材文件");
      const expectedPrefix = file.database === "core" && file.store === "assets" ? "core/assets/"
        : file.database === "workbench" && file.store === "savedFavoriteBlobs" ? "workbench/assets/"
          : file.database === "workbench" && file.store === "refinementAssets" && [4, 5].includes(workbenchVersion) ? "workbench/refinement-assets/" : null;
      const assetPrefix = expectedPrefix || (file.database === "workbench" && file.store === "refinementAssets" && workbenchVersion >= 6
        ? "workbench/refinement-assets/"
        : file.database === "workbench" && file.store === "creativeAssetBlobs" && workbenchVersion >= 6
          ? "workbench/creative-assets/" : null);
      if (!assetPrefix || !new RegExp(`^${assetPrefix.replaceAll("/", "\\/")}\\d{8}\\.blob$`).test(file.path)
        || !ASSET_ID_PATTERN.test(file.assetId) || typeof file.mimeType !== "string" || !file.mimeType
        || !Number.isSafeInteger(file.size) || file.size <= 0) throw new TypeError("二进制素材路径或信息无效。");
    } else throw new TypeError("备份文件类型无效。");
  }
  if (expectedRecordPaths.some((path) => !fileByPath.has(path)) || expectedRecordPaths.length !== fileByPath.size - manifest.assets.length) {
    throw new TypeError("备份文件清单缺少记录文件或含有额外文件。");
  }
  if (totalBytes !== manifest.totalBytes) throw new TypeError("备份总大小与文件清单不一致。");
  const assetPaths = new Set();
  const assetIds = new Set();
  for (const asset of manifest.assets) {
    exactKeys(asset, ["database", "store", "assetId", "path", "mimeType", "size", "sha256"], "素材索引");
    const file = fileByPath.get(asset.path);
    const idKey = `${asset.database}:${asset.store}:${asset.assetId}`;
    if (!file || file.kind !== "asset" || assetPaths.has(asset.path) || assetIds.has(idKey)
      || file.database !== asset.database || file.store !== asset.store || file.assetId !== asset.assetId
      || file.mimeType !== asset.mimeType || file.size !== asset.size || file.sha256 !== asset.sha256) {
      throw new TypeError("素材索引与文件清单不匹配。");
    }
    assetPaths.add(asset.path);
    assetIds.add(idKey);
  }
  if (assetPaths.size !== manifest.assets.length || fileByPath.size !== expectedRecordPaths.length + assetPaths.size) {
    throw new TypeError("素材文件清单不完整或存在重复。");
  }
  const assetGroups = [
    ["core", "assets", "core/assets/"],
    ["workbench", "savedFavoriteBlobs", "workbench/assets/"],
    ...(workbenchVersion >= 4 ? [["workbench", "refinementAssets", "workbench/refinement-assets/"]] : []),
    ...(workbenchVersion >= 6 ? [["workbench", "creativeAssetBlobs", "workbench/creative-assets/"]] : [])
  ];
  for (const [database, store, prefix] of assetGroups) {
    const assets = manifest.files.filter((file) => file.kind === "asset" && file.database === database && file.store === store)
      .sort((left, right) => left.path.localeCompare(right.path, "en"));
    const storeCount = manifest.databases[database].stores[store];
    if (storeCount !== assets.length || assets.some((asset, index) => asset.path !== `${prefix}${String(index + 1).padStart(8, "0")}.blob`)) {
      throw new TypeError("素材文件数量或编号与数据表不一致。");
    }
  }
  return true;
}

function markPortableRestoreRecords(storeName, records) {
  if (!WORKBENCH_STORES.includes(storeName) || !Array.isArray(records)) throw new TypeError("待恢复工作台记录无效。");
  if (storeName === "batches") return records.map((record) => ({ ...record, restorePaused: true, restoreOrigin: RESTORE_ORIGIN }));
  if (storeName === "workflowRuns") return records.map((record) => ({ ...record, paused: true, restorePaused: true, restoreOrigin: RESTORE_ORIGIN }));
  if (storeName === "refinementJobs" || storeName === "refinementTiles") {
    return records.map((record) => ({ ...record, status: "paused", restorePaused: true, restoreOrigin: RESTORE_ORIGIN }));
  }
  if (storeName === "recipeBatchRuns") {
    return records.map((record) => ({
      ...record,
      status: ["completed", "failed"].includes(record.status) ? record.status : "paused",
      restorePaused: true,
      restoreOrigin: RESTORE_ORIGIN
    }));
  }
  if (storeName === "recipeBatchItems") {
    return records.map((record) => ({
      ...record,
      stage: ["completed", "failed", "submission-unknown", "cancelled"].includes(record.stage) ? record.stage : "paused",
      restorePaused: true,
      restoreOrigin: RESTORE_ORIGIN
    }));
  }
  return structuredClone(records);
}

export {
  CORE_STORES,
  FEATURE_NAMES,
  FORMAT,
  FORMAT_VERSION,
  LEGACY_FEATURE_NAMES,
  LEGACY_WORKBENCH_STORES,
  RESTORE_ORIGIN,
  WORKBENCH_STORES,
  assertPortableWorkbenchReferences,
  buildPortableBackupPackage,
  markPortableRestoreRecords,
  validatePortableBackupManifest
};
