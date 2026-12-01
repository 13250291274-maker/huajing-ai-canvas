const THUMBNAIL_SIZES = Object.freeze([256, 512]);
const MAX_THUMBNAIL_CACHE_BYTES = 512 * 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

function timestamp(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function classifyMediaType(mimeType) {
  const type = typeof mimeType === "string" ? mimeType.toLowerCase() : "";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("text/") || type === "application/json") return "text";
  return "file";
}

export function normalizeTags(tags = []) {
  if (!Array.isArray(tags)) throw new TypeError("标签列表格式无效。");
  return [...new Set(tags.map((tag) => typeof tag === "string" ? tag.trim() : "").filter(Boolean))];
}

export function buildProjectResultIndex({ projects = [], batches = [], tagsByProjectResultId = {} } = {}) {
  const batchList = Array.isArray(batches) ? batches : [];
  const tagMap = tagsByProjectResultId && typeof tagsByProjectResultId === "object" && !Array.isArray(tagsByProjectResultId)
    ? tagsByProjectResultId
    : {};
  const entries = [];
  for (const project of Array.isArray(projects) ? projects : []) {
    if (typeof project?.id !== "string" || !project.id) continue;
    const nodes = Array.isArray(project.graph?.nodes) ? project.graph.nodes : [];
    const tasks = new Map(nodes.filter((node) => node?.kind === "task" && typeof node.id === "string").map((node) => [node.id, node]));
    for (const node of nodes) {
      if (!node || !["result", "text_result"].includes(node.kind) || typeof node.id !== "string" || !node.id) continue;
      const task = typeof node.taskId === "string" ? tasks.get(node.taskId) : undefined;
      const batchIds = batchList
        .filter((batch) => batch?.projectId === project.id && Array.isArray(batch.taskIds) && batch.taskIds.includes(node.taskId))
        .map(({ batchId }) => batchId)
        .filter((batchId, index, values) => typeof batchId === "string" && values.indexOf(batchId) === index);
      entries.push({
        id: JSON.stringify([project.id, node.id]),
        origin: "project-result",
        type: node.kind === "text_result" ? "text" : "image",
        projectId: project.id,
        projectName: String(project.name || "未命名画布"),
        resultId: node.id,
        nodeId: node.id,
        taskId: typeof node.taskId === "string" ? node.taskId : null,
        runId: typeof node.runId === "string" ? node.runId : null,
        deliveryId: typeof node.deliveryId === "string" ? node.deliveryId : null,
        assetId: node.kind === "result" && typeof node.assetId === "string" ? node.assetId : null,
        missing: node.kind === "result" && typeof node.assetId !== "string",
        date: timestamp(node.createdAt) ?? timestamp(task?.updatedAt) ?? timestamp(project.updatedAt),
        aspectRatio: typeof task?.aspectRatio === "string" ? task.aspectRatio : null,
        parameters: task ? {
          prompt: typeof task.prompt === "string" ? task.prompt : "",
          aspectRatio: task.aspectRatio ?? null,
          aspectRatioEnabled: task.aspectRatioEnabled === true,
          transparentBackground: task.transparentBackground === true
        } : null,
        batchIds,
        tags: normalizeTags(tagMap[JSON.stringify([project.id, node.id])] || [])
      });
    }
  }
  return entries;
}

export function filterAssetMetadata(entries, filters = {}) {
  const selectedTags = normalizeTags(filters.tags || []);
  const dateFrom = filters.dateFrom == null ? null : timestamp(filters.dateFrom);
  const dateTo = filters.dateTo == null ? null : timestamp(filters.dateTo);
  if (filters.dateFrom != null && dateFrom === null) throw new TypeError("起始日期无效。");
  if (filters.dateTo != null && dateTo === null) throw new TypeError("结束日期无效。");
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    if (filters.projectId && entry.projectId !== filters.projectId && !(entry.projectIds || []).includes(filters.projectId)) return false;
    if (filters.batchId && !(entry.batchIds || []).includes(filters.batchId)) return false;
    if (filters.type && entry.type !== filters.type) return false;
    if (filters.aspectRatio && entry.aspectRatio !== filters.aspectRatio && !(entry.aspectRatios || []).includes(filters.aspectRatio)) return false;
    if (dateFrom !== null && (entry.date === null || entry.date < dateFrom)) return false;
    if (dateTo !== null && (entry.date === null || entry.date > dateTo)) return false;
    const tags = new Set(Array.isArray(entry.tags) ? entry.tags : []);
    return selectedTags.every((tag) => tags.has(tag));
  });
}

export function paginateMetadata(entries, { offset = 0, limit = 50 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("分页起点无效。");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RangeError("分页数量无效。");
  const list = Array.isArray(entries) ? entries : [];
  const items = list.slice(offset, offset + limit);
  const nextOffset = offset + items.length < list.length ? offset + items.length : null;
  return { items, total: list.length, offset, limit, nextOffset };
}

export function assertThumbnailSize(size) {
  if (!THUMBNAIL_SIZES.includes(size)) throw new RangeError("缩略图尺寸只支持 256 或 512。");
  return size;
}

export function thumbnailCacheKey({ sha256, size, version } = {}) {
  if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) throw new TypeError("原图摘要无效。");
  assertThumbnailSize(size);
  if (typeof version !== "string" || !version.trim()) throw new TypeError("缩略图版本无效。");
  return `${sha256}:${size}:${version.trim()}`;
}

export function createThumbnailLruCache({ maxBytes = MAX_THUMBNAIL_CACHE_BYTES } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_THUMBNAIL_CACHE_BYTES) {
    throw new RangeError("缩略图缓存容量无效。");
  }
  const entries = new Map();
  let byteLength = 0;

  function remove(key) {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    byteLength -= entry.size;
    return true;
  }

  return {
    get maxBytes() { return maxBytes; },
    get byteLength() { return byteLength; },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      if (typeof key !== "string" || !key.trim() || !Number.isSafeInteger(value?.size) || value.size <= 0) {
        throw new TypeError("缩略图缓存项目无效。");
      }
      remove(key);
      if (value.size > maxBytes) return false;
      while (byteLength + value.size > maxBytes) remove(entries.keys().next().value);
      entries.set(key, { value, size: value.size });
      byteLength += value.size;
      return true;
    },
    delete: remove,
    clear() {
      entries.clear();
      byteLength = 0;
    }
  };
}

async function defaultDigest(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") throw new Error("当前环境不支持安全的摘要计算。");
  return subtle.digest("SHA-256", bytes);
}

export async function readBlobFingerprint(blob, { digest = defaultDigest } = {}) {
  if (!blob || !Number.isSafeInteger(blob.size) || blob.size <= 0
    || typeof blob.type !== "string" || !blob.type
    || typeof blob.arrayBuffer !== "function" || typeof blob.slice !== "function") {
    throw new Error("素材原图不可读取。");
  }
  let buffer;
  try {
    buffer = await blob.arrayBuffer();
  } catch {
    throw new Error("素材原图不可读取。");
  }
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== blob.size) throw new Error("素材原图不可读取。");
  const bytes = new Uint8Array(buffer);
  const result = await digest(bytes);
  const digestBytes = typeof result === "string"
    ? null
    : result instanceof ArrayBuffer
      ? new Uint8Array(result)
      : ArrayBuffer.isView(result)
        ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
        : null;
  const sha256 = typeof result === "string"
    ? result.toLowerCase()
    : digestBytes
      ? [...digestBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
      : "";
  if (!SHA256_PATTERN.test(sha256)) throw new TypeError("素材摘要计算失败。");
  return { bytes, size: blob.size, mimeType: blob.type, sha256 };
}

export function bytesEqual(left, right) {
  const leftBytes = left instanceof Uint8Array ? left : new Uint8Array(left);
  const rightBytes = right instanceof Uint8Array ? right : new Uint8Array(right);
  if (leftBytes.length !== rightBytes.length) return false;
  return leftBytes.every((byte, index) => byte === rightBytes[index]);
}

export { MAX_THUMBNAIL_CACHE_BYTES, THUMBNAIL_SIZES };
