const MAX_ZIP_VOLUME_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ZIP_VOLUME_FILES = 5000;
const MAX_PATH_LENGTH = 240;
const MIME_EXTENSIONS = Object.freeze({
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/webp": "webp"
});

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function safePart(raw, fallback = "结果") {
  let value = String(raw ?? "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "").trim();
  if (!value || value === "." || value === "..") value = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) value = `_${value}`;
  return value;
}

function truncateUnits(value, maxLength) {
  let result = "";
  for (const character of value) {
    if (result.length + character.length > maxLength) break;
    result += character;
  }
  return result;
}

function splitExtension(fileName) {
  const match = /^(.*?)(\.[a-zA-Z0-9]{1,10})$/.exec(fileName);
  return match ? { base: match[1] || "结果", extension: match[2] } : { base: fileName, extension: "" };
}

function filenameFor(asset, usedNames, prefix = "images/") {
  const mime = String(asset.mimeType || "").toLowerCase();
  let candidate = safePart(asset.fileName || asset.title || "结果.png", "结果");
  if (!/\.[a-zA-Z0-9]{1,10}$/.test(candidate)) {
    candidate += `.${MIME_EXTENSIONS[mime] || "bin"}`;
  }
  let { base, extension } = splitExtension(candidate);
  base = safePart(base, "结果");
  const maxBaseLength = Math.max(1, MAX_PATH_LENGTH - prefix.length - extension.length);
  base = truncateUnits(base, maxBaseLength).replace(/[. ]+$/g, "") || "结果";
  let name = `${base}${extension}`;
  let serial = 2;
  while (usedNames.has(name.toLocaleLowerCase("en-US"))) {
    const suffix = `-${serial++}`;
    const truncated = truncateUnits(base, Math.max(1, maxBaseLength - suffix.length)).replace(/[. ]+$/g, "") || "结果";
    name = `${truncated}${suffix}${extension}`;
  }
  usedNames.add(name.toLocaleLowerCase("en-US"));
  return name;
}

function normalizedSelection(selection) {
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) throw new TypeError("必须明确选择要导出的结果。");
  if (typeof selection.scope !== "string" || !selection.scope.trim()) throw new TypeError("导出选择缺少范围。");
  if (!Array.isArray(selection.ids) || selection.ids.some((id) => typeof id !== "string" || !id.trim())) {
    throw new TypeError("导出选择编号无效。");
  }
  const ids = [...selection.ids];
  if (new Set(ids).size !== ids.length) throw new RangeError("导出选择中有重复的结果编号。");
  const result = { scope: selection.scope.trim(), ids };
  for (const key of ["projectId", "batchId", "collectionId"]) {
    if (selection[key] !== undefined) {
      if (typeof selection[key] !== "string" || !selection[key].trim()) throw new TypeError(`导出选择中的 ${key} 无效。`);
      result[key] = selection[key];
    }
  }
  return result;
}

function zipEntryBytes(item) {
  const nameBytes = new TextEncoder().encode(item.relativePath).byteLength;
  return item.size + 30 + nameBytes + 16 + 46 + nameBytes;
}

function partition(items, maxVolumeBytes, maxVolumeFiles) {
  if (!items.length) return [];
  const volumes = [];
  let current = { index: 0, assetIds: [], itemCount: 0, byteLength: 22 };
  for (const item of items) {
    const cost = zipEntryBytes(item);
    if (22 + cost > maxVolumeBytes) return null;
    if (current.itemCount && (current.itemCount >= maxVolumeFiles || current.byteLength + cost > maxVolumeBytes)) {
      volumes.push(current);
      current = { index: volumes.length, assetIds: [], itemCount: 0, byteLength: 22 };
    }
    current.assetIds.push(item.assetId);
    current.itemCount += 1;
    current.byteLength += cost;
  }
  volumes.push(current);
  return volumes.map((volume) => ({ ...volume, fileName: `images-${String(volume.index + 1).padStart(3, "0")}.zip` }));
}

function safeOutputName(value, exportId) {
  const name = safePart(value || `画境成品-${exportId}`, `画境成品-${exportId}`);
  const clipped = truncateUnits(name, 96).replace(/[. ]+$/g, "");
  if (!clipped || clipped === "." || clipped === ".." || clipped.includes("/") || clipped.includes("\\")) {
    throw new RangeError("导出文件夹名称无效。");
  }
  return clipped;
}

export function createExportPlan({
  exportId,
  outputName,
  selection,
  assets,
  mode = "directory",
  grouping = "flat",
  serialStart = null,
  includePrompts = false,
  missingPolicy = "block",
  maxVolumeBytes = MAX_ZIP_VOLUME_BYTES,
  maxVolumeFiles = MAX_ZIP_VOLUME_FILES
} = {}) {
  if (typeof exportId !== "string" || !exportId.trim()) throw new TypeError("导出编号无效。");
  if (!new Set(["directory", "zip"]).has(mode)) throw new RangeError("导出格式无效。");
  if (!new Set(["flat", "by-product"]).has(grouping)) throw new RangeError("导出分组模式无效。");
  if (!new Set(["block", "skip"]).has(missingPolicy)) throw new RangeError("缺失结果处理方式无效。");
  if (typeof includePrompts !== "boolean") throw new TypeError("提示词选项无效。");
  if (!Number.isSafeInteger(maxVolumeBytes) || maxVolumeBytes < 22 || maxVolumeBytes > MAX_ZIP_VOLUME_BYTES) {
    throw new RangeError("ZIP 分卷容量必须在安全范围内。");
  }
  if (!Number.isSafeInteger(maxVolumeFiles) || maxVolumeFiles < 1 || maxVolumeFiles > MAX_ZIP_VOLUME_FILES) {
    throw new RangeError("ZIP 分卷文件数必须在安全范围内。");
  }

  const frozenSelection = normalizedSelection(selection);
  const folder = safeOutputName(outputName, exportId.trim());
  if (serialStart !== null && (!Number.isSafeInteger(serialStart) || serialStart < 1 || serialStart > 999999)) {
    throw new RangeError("起始编号必须是 1 至 999999 的整数。");
  }
  const digits = Math.max(3, String(serialStart + frozenSelection.ids.length - 1).length);
  const selectedAssetIds = new Set(frozenSelection.ids);
  const assetById = new Map();
  const errors = [];
  for (const asset of Array.isArray(assets) ? assets : []) {
    if (!asset || typeof asset.assetId !== "string" || !selectedAssetIds.has(asset.assetId)) continue;
    if (assetById.has(asset.assetId)) {
      errors.push({ code: "DUPLICATE_ASSET_ID", message: "结果编号重复。", assetId: asset.assetId });
      continue;
    }
    assetById.set(asset.assetId, asset);
  }

  const missing = [];
  const items = [];
  const usedNames = new Set();
  const usedNamesByGroup = new Map();
  for (const assetId of frozenSelection.ids) {
    const asset = assetById.get(assetId);
    if (!asset || asset.available === false || asset.missing === true) {
      missing.push({ assetId, reason: String(asset?.missingReason || "找不到或无法读取此结果。").slice(0, 500) });
      continue;
    }
    const size = asset.size;
    const sha256 = String(asset.sha256 || "").toLowerCase();
    if (!Number.isSafeInteger(size) || size < 0 || !/^[a-f0-9]{64}$/.test(sha256)) {
      errors.push({ code: "INVALID_ASSET_METADATA", message: "结果文件大小或校验信息无效。", assetId });
      continue;
    }
    // Rename before collision handling and ZIP sizing, without modifying source metadata.
    let file = asset;
    if (serialStart !== null) {
      const number = String(serialStart + items.length).padStart(digits, "0");
      const mime = String(asset.mimeType || "").split(";")[0].trim().toLowerCase();
      const extension = MIME_EXTENSIONS[mime] || splitExtension(String(asset.fileName || "")).extension.slice(1) || "bin";
      file = { ...asset, fileName: folder + "-" + number + "." + extension };
    }
    let relativePath;
    let fileName;
    if (grouping === "by-product") {
      const productDir = truncateUnits(safePart(asset.productDir || asset.productName || "默认商品", "默认商品"), 64).replace(/[. ]+$/g, "") || "默认商品";
      const prefix = `images/${productDir}/`;
      let groupUsed = usedNamesByGroup.get(productDir.toLocaleLowerCase("en-US"));
      if (!groupUsed) {
        groupUsed = new Set();
        usedNamesByGroup.set(productDir.toLocaleLowerCase("en-US"), groupUsed);
      }
      fileName = filenameFor(file, groupUsed, prefix);
      relativePath = `${prefix}${fileName}`;
    } else {
      fileName = filenameFor(file, usedNames, "images/");
      relativePath = `images/${fileName}`;
    }
    const item = {
      assetId,
      fileName,
      relativePath,
      mimeType: String(asset.mimeType || "application/octet-stream").slice(0, 128),
      size,
      sha256,
      sourceProjectId: typeof asset.sourceProjectId === "string" ? asset.sourceProjectId : null,
      batchId: typeof asset.batchId === "string" ? asset.batchId : null,
      batchItemId: typeof asset.batchItemId === "string" ? asset.batchItemId : null,
      taskId: typeof asset.taskId === "string" ? asset.taskId : null,
      runId: typeof asset.runId === "string" ? asset.runId : null,
      deliveryId: typeof asset.deliveryId === "string" ? asset.deliveryId : null
    };
    if (includePrompts) item.prompt = String(asset.prompt || "");
    items.push(item);
  }

  let finalMode = mode;
  let volumes = [];
  let fallbackReason = null;
  if (mode === "zip") {
    volumes = partition(items, maxVolumeBytes, maxVolumeFiles);
    if (!volumes) {
      finalMode = "directory";
      fallbackReason = "单个文件超出 ZIP 分卷上限，已改用成品目录。";
    } else {
      const volumeForAsset = new Map();
      for (const volume of volumes) for (const assetId of volume.assetIds) volumeForAsset.set(assetId, volume.index);
      for (const item of items) item.volumeIndex = volumeForAsset.get(item.assetId);
    }
  }

  const blockedByMissing = missing.length > 0 && missingPolicy === "block";
  const totalBytes = items.reduce((total, item) => total + item.size, 0);
  if (!Number.isSafeInteger(totalBytes)) errors.push({ code: "TOTAL_SIZE_OVERFLOW", message: "所选结果总大小超出可校验范围。" });
  const blockedByValidation = errors.length > 0;
  const plan = {
    schemaVersion: 1,
    exportId: exportId.trim(),
    outputName: folder,
    ...(serialStart !== null ? { serialStart } : {}),
    selection: frozenSelection,
    mode: finalMode,
    requestedMode: mode,
    grouping,
    includePrompts,
    missingPolicy,
    status: blockedByMissing || blockedByValidation ? "blocked" : missing.length ? "partial" : "ready",
    valid: !blockedByMissing && !blockedByValidation,
    itemCount: items.length,
    totalBytes: Number.isSafeInteger(totalBytes) ? totalBytes : null,
    missingCount: missing.length,
    items,
    missing,
    errors,
    volumes,
    fallbackReason
  };
  return deepFreeze(plan);
}
