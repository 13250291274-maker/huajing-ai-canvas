import { readBlobFingerprint } from "../domain/assetCatalog.mjs";
import { createExportPlan } from "../domain/exportPlanner.mjs";
import { createExportJobService } from "./exportJobService.mjs";

const EXTENSIONS = Object.freeze({
  "image/avif": "avif", "image/bmp": "bmp", "image/gif": "gif", "image/jpeg": "jpg",
  "image/png": "png", "image/svg+xml": "svg", "image/webp": "webp"
});

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}无效。`);
  return value.trim();
}

function safePrefix(value) {
  const normalized = String(value || "交付").replace(/[^A-Za-z0-9_-]/g, "-").replace(/-+/g, "-").slice(0, 80);
  return normalized || "delivery";
}

function orderedDeliveryEntries(delivery) {
  const snapshot = delivery.snapshot;
  const versionIds = snapshot?.versionIds;
  const outputOrder = snapshot?.outputOrder;
  const summary = snapshot?.summary;
  if (!Array.isArray(versionIds) || !versionIds.length || !Array.isArray(outputOrder) || !Array.isArray(summary)
    || versionIds.some((id) => typeof id !== "string" || !id.trim())
    || new Set(versionIds).size !== versionIds.length
    || outputOrder.length !== versionIds.length || new Set(outputOrder).size !== outputOrder.length
    || outputOrder.some((id) => !versionIds.includes(id)) || summary.length !== outputOrder.length) {
    throw new TypeError("冻结交付快照的版本顺序或素材摘要无效。");
  }
  return outputOrder.map((versionId, index) => {
    const entry = summary[index];
    if (!entry || entry.versionId !== versionId || typeof entry.assetId !== "string" || !entry.assetId.trim()
      || typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(entry.sha256)
      || !Number.isSafeInteger(entry.size) || entry.size < 1
      || typeof entry.mimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(entry.mimeType)) {
      throw new TypeError("冻结交付快照中的素材摘要无效。");
    }
    return entry;
  });
}

export function createCreativeDeliveryExporter({
  creative,
  assetService,
  bridge = globalThis.jsbDesktop,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  digest,
  createContactSheets
} = {}) {
  if (typeof creative?.deliverySets?.getDeliverySet !== "function"
    || typeof creative?.versions?.getVersion !== "function"
    || typeof creative?.assets?.getAsset !== "function"
    || typeof assetService?.loadBlob !== "function"
    || !bridge || typeof uuid !== "function" || typeof createContactSheets !== "function") {
    throw new TypeError("创作交付导出依赖无效。");
  }

  async function exportDelivery({ projectId, deliveryId } = {}, { mode = "directory", ...runOptions } = {}) {
    projectId = requiredText(projectId, "创作项目编号");
    deliveryId = requiredText(deliveryId, "交付编号");
    if (!new Set(["directory", "zip"]).has(mode)) throw new RangeError("导出格式无效。");
    const delivery = await creative.deliverySets.getDeliverySet(deliveryId);
    if (!delivery || delivery.id !== deliveryId || delivery.projectId !== projectId || delivery.frozen !== true
      || delivery.status !== "frozen") throw new Error("找不到此项目中已冻结的交付清单。");
    const entries = orderedDeliveryEntries(delivery);
    const includePrompts = delivery.snapshot.privacy?.includePrompts === true;
    const prompts = new Map();
    if (includePrompts) {
      if (!Array.isArray(delivery.snapshot.prompts)) throw new Error("已开启提示词导出，但冻结快照缺少提示词清单。");
      for (const entry of delivery.snapshot.prompts) {
        if (!entry || typeof entry.versionId !== "string" || typeof entry.prompt !== "string" || prompts.has(entry.versionId)) {
          throw new TypeError("冻结提示词清单无效。");
        }
        prompts.set(entry.versionId, entry.prompt);
      }
    }

    const exportId = `creative-export-${requiredText(uuid(), "导出编号")}`;
    const outputName = delivery.snapshot.deliveryNote || `画境交付-${deliveryId}`;
    const blobs = new Map();
    const sourceItems = [];
    for (const [index, summary] of entries.entries()) {
      const version = await creative.versions.getVersion(summary.versionId);
      if (!version || version.projectId !== projectId || version.assetId !== summary.assetId
        || version.assetSha256 !== summary.sha256 || version.assetSize !== summary.size || version.assetMimeType !== summary.mimeType) {
        throw new Error("版本记录与冻结交付摘要不一致。");
      }
      const asset = await creative.assets.getAsset(summary.assetId);
      if (!asset || asset.projectId !== projectId || asset.sha256 !== summary.sha256
        || asset.size !== summary.size || asset.mimeType !== summary.mimeType || typeof asset.blobId !== "string") {
        throw new Error("素材记录与冻结交付摘要不一致。");
      }
      const blob = await assetService.loadBlob(asset.blobId);
      if (!(blob instanceof Blob) || blob.size !== summary.size || blob.type !== summary.mimeType) {
        throw new Error("交付原图缺失或格式变化。");
      }
      const fingerprint = await readBlobFingerprint(blob, digest ? { digest } : {});
      if (fingerprint.sha256 !== summary.sha256 || fingerprint.size !== summary.size || fingerprint.mimeType !== summary.mimeType) {
        throw new Error("交付原图 SHA-256 校验失败。");
      }
      const assetId = `${safePrefix(deliveryId)}-${index + 1}-${safePrefix(summary.versionId)}`;
      const title = typeof version.title === "string" && version.title.trim() ? version.title.trim() : summary.versionId;
      const extension = EXTENSIONS[summary.mimeType.toLowerCase()] || "img";
      sourceItems.push({
        assetId,
        sourceAssetId: summary.assetId,
        versionId: summary.versionId,
        fileName: `${String(index + 1).padStart(2, "0")}-${title}.${extension}`,
        title,
        size: summary.size,
        sha256: summary.sha256,
        mimeType: summary.mimeType,
        sourceProjectId: projectId,
        ...(includePrompts ? { prompt: prompts.get(summary.versionId) || "" } : {})
      });
      blobs.set(assetId, blob);
    }

    const selectionIds = sourceItems.map((item) => item.assetId);
    const imagePlan = createExportPlan({
      exportId,
      outputName,
      selection: { scope: `creative-delivery:${deliveryId}`, ids: selectionIds },
      assets: sourceItems,
      mode,
      includePrompts,
      missingPolicy: "block"
    });
    if (!imagePlan.valid) throw new Error("交付内容无法生成安全导出计划。");
    const imageFileNames = new Map(imagePlan.items.map((item, index) => [sourceItems[index].assetId, item.fileName]));
    const sheetPages = await createContactSheets({
      title: outputName,
      items: sourceItems.map((item) => ({
        ...item,
        fileName: imageFileNames.get(item.assetId),
        blob: blobs.get(item.assetId)
      }))
    });
    if (!Array.isArray(sheetPages) || sheetPages.length < 1 || sheetPages.length > 100) {
      throw new Error("交付接触表页数无效。");
    }
    const contactSheetAssets = [];
    const contactSheetIds = new Set();
    for (const [index, page] of sheetPages.entries()) {
      if (!page || typeof page.fileName !== "string" || !/^contact-sheet-\d+\.png$/.test(page.fileName)
        || contactSheetIds.has(page.fileName) || !(page.blob instanceof Blob)
        || page.blob.size <= 0 || page.blob.type !== "image/png") throw new Error("交付接触表必须是命名唯一的 PNG 图片。");
      contactSheetIds.add(page.fileName);
      const assetId = `${safePrefix(deliveryId)}-contact-sheet-${index + 1}`;
      const fingerprint = await readBlobFingerprint(page.blob, digest ? { digest } : {});
      blobs.set(assetId, page.blob);
      contactSheetAssets.push({ assetId, fileName: page.fileName, size: fingerprint.size,
        sha256: fingerprint.sha256, mimeType: fingerprint.mimeType, sourceProjectId: projectId });
    }
    const sourceManifestId = `${safePrefix(deliveryId)}-source-manifest`;
    const sourceManifest = new Blob([JSON.stringify({
      schemaVersion: 1,
      deliveryId,
      projectId,
      name: outputName,
      includePrompts,
      items: sourceItems.map((item, index) => ({
        order: index + 1,
        versionId: item.versionId,
        sourceAssetId: item.sourceAssetId,
        fileName: imageFileNames.get(item.assetId),
        title: item.title,
        sha256: item.sha256,
        size: item.size,
        mimeType: item.mimeType,
        ...(includePrompts ? { prompt: item.prompt || "" } : {})
      }))
    }, null, 2)], { type: "application/json" });
    const sourceManifestFingerprint = await readBlobFingerprint(sourceManifest, digest ? { digest } : {});
    blobs.set(sourceManifestId, sourceManifest);
    const assets = [...sourceItems, ...contactSheetAssets, {
      assetId: sourceManifestId,
      fileName: "source-manifest.json",
      size: sourceManifestFingerprint.size,
      sha256: sourceManifestFingerprint.sha256,
      mimeType: sourceManifestFingerprint.mimeType,
      sourceProjectId: projectId
    }];
    const plan = createExportPlan({
      exportId,
      outputName,
      selection: { scope: `creative-delivery:${deliveryId}`, ids: assets.map((item) => item.assetId) },
      assets,
      mode,
      includePrompts,
      missingPolicy: "block"
    });
    if (!plan.valid || plan.items.at(-1)?.assetId !== sourceManifestId) throw new Error("交付包清单校验失败。");
    const service = createExportJobService({
      bridge,
      readAsset: async (assetId, item) => {
        const blob = blobs.get(assetId);
        if (!blob || blob.size !== item.size || blob.type !== item.mimeType) throw new Error("冻结交付素材已变化。");
        return blob;
      }
    });
    return service.run(plan, runOptions);
  }

  return Object.freeze({ exportDelivery });
}
