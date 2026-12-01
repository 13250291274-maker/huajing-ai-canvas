import { bytesEqual, readBlobFingerprint } from "../domain/assetCatalog.mjs";

const DEFAULT_MAX_ASSET_BYTES = 64 * 1024 * 1024;
const IMAGE_MIME_PATTERN = /^image\/[a-z0-9][a-z0-9.+-]*$/i;

function makeId(prefix, uuid) {
  const value = uuid();
  if (typeof value !== "string" || !value.trim() || value.length > 128) throw new Error("素材编号服务不可用。");
  return `${prefix}-${value}`;
}

export function createCreativeAssetService({
  projects,
  assets,
  blobs,
  digest,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now(),
  maxBytes = DEFAULT_MAX_ASSET_BYTES
} = {}) {
  if (typeof projects?.getProject !== "function"
    || typeof assets?.createAsset !== "function" || typeof assets?.getAsset !== "function"
    || typeof assets?.listAssetsByProject !== "function"
    || typeof blobs?.findByHashAndSize !== "function" || typeof blobs?.createBlob !== "function"
    || typeof blobs?.getBlob !== "function" || typeof uuid !== "function" || typeof now !== "function") {
    throw new TypeError("创作素材存储服务无效。");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DEFAULT_MAX_ASSET_BYTES) {
    throw new RangeError("创作素材容量上限无效。");
  }

  const digestLocks = new Map();

  async function withDigestLock(key, work) {
    const previous = digestLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    digestLocks.set(key, current);
    await previous.catch(() => {});
    try {
      return await work();
    } finally {
      release();
      if (digestLocks.get(key) === current) digestLocks.delete(key);
    }
  }

  async function importAsset({ projectId, blob, name = "", origin = "import" } = {}) {
    if (typeof projectId !== "string" || !projectId.trim()) throw new TypeError("创作项目无效。");
    const project = await projects.getProject(projectId);
    if (!project || project.id !== projectId) throw new Error("创作项目不存在。");
    if (project.archived === true) throw new Error("已归档项目不能再添加素材。");
    if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size <= 0 || !IMAGE_MIME_PATTERN.test(blob.type)) {
      throw new TypeError("素材必须是有效图片。");
    }
    if (blob.size > maxBytes) throw new RangeError(`素材超过 ${Math.floor(maxBytes / (1024 * 1024))} MB 上限。`);
    if (typeof name !== "string" || name.length > 512 || typeof origin !== "string" || origin.length > 64) {
      throw new TypeError("素材来源信息无效。");
    }

    const fingerprint = await readBlobFingerprint(blob, { ...(digest ? { digest } : {}) });
    if (fingerprint.size > maxBytes) throw new RangeError("素材超过容量上限。");

    return withDigestLock(`${fingerprint.sha256}:${fingerprint.size}:${fingerprint.mimeType}`, async () => {
      const candidates = await blobs.findByHashAndSize(fingerprint.sha256, fingerprint.size);
      if (!Array.isArray(candidates)) throw new TypeError("素材摘要索引格式无效。");
      let blobId = null;
      for (const candidate of candidates) {
        if (candidate?.sha256 !== fingerprint.sha256 || candidate?.size !== fingerprint.size
          || typeof candidate?.blobId !== "string" || !candidate.blobId) continue;
        const stored = await blobs.getBlob(candidate.blobId);
        if (!(stored instanceof Blob) || stored.size !== fingerprint.size || stored.type !== fingerprint.mimeType) continue;
        const storedBytes = new Uint8Array(await stored.arrayBuffer());
        if (bytesEqual(fingerprint.bytes, storedBytes)) {
          blobId = candidate.blobId;
          break;
        }
      }
      if (!blobId) {
        blobId = makeId("creative-blob", uuid);
        const savedBlob = await blobs.createBlob({
          blobId,
          sha256: fingerprint.sha256,
          size: fingerprint.size,
          blob: blob.slice(0, blob.size, blob.type)
        });
        if (savedBlob?.blobId !== blobId || savedBlob.sha256 !== fingerprint.sha256 || savedBlob.size !== fingerprint.size) {
          throw new Error("素材 Blob 写入回执无效。");
        }
      }

      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError("素材时间记录无效。");
      const record = {
        id: makeId("creative-asset", uuid),
        projectId,
        blobId,
        sha256: fingerprint.sha256,
        size: fingerprint.size,
        mimeType: fingerprint.mimeType,
        name: name.trim(),
        origin,
        createdAt: timestamp
      };
      const saved = await assets.createAsset(record);
      if (!saved || saved.id !== record.id || saved.blobId !== blobId
        || saved.sha256 !== record.sha256 || saved.size !== record.size) {
        throw new Error("素材目录写入回执无效。");
      }
      return structuredClone(saved);
    });
  }

  async function getAsset(assetId) {
    if (typeof assetId !== "string" || !assetId.trim()) throw new TypeError("素材编号无效。");
    const asset = await assets.getAsset(assetId);
    return asset ? structuredClone(asset) : null;
  }

  async function listAssets(projectId) {
    if (typeof projectId !== "string" || !projectId.trim()) throw new TypeError("创作项目无效。");
    const records = await assets.listAssetsByProject(projectId);
    if (!Array.isArray(records)) throw new TypeError("项目素材目录格式无效。");
    return records.map((record) => structuredClone(record));
  }

  async function loadBlob(blobId) {
    if (typeof blobId !== "string" || !blobId.trim()) throw new TypeError("素材存储编号无效。");
    const blob = await blobs.getBlob(blobId);
    if (typeof Blob === "undefined" || !(blob instanceof Blob)) throw new Error("素材原图不存在。");
    return blob.slice(0, blob.size, blob.type);
  }

  return Object.freeze({ importAsset, getAsset, listAssets, loadBlob });
}

export { DEFAULT_MAX_ASSET_BYTES };
