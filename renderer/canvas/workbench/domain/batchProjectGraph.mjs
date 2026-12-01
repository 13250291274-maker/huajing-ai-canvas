const MAX_BATCH_ITEMS = 1000;

function requireId(value, prefix, label) {
  if (typeof value !== "string" || !new RegExp(`^${prefix}-[A-Za-z0-9-]+$`).test(value)) {
    throw new TypeError(`${label}编号无效。`);
  }
  return value;
}

function requireUniqueIds(values, label) {
  const unique = new Set(values);
  if (unique.size !== values.length) throw new RangeError(`${label}编号重复。`);
}

function isReadableImageBlob(blob) {
  return blob
    && Number.isFinite(blob.size)
    && blob.size > 0
    && typeof blob.slice === "function"
    && typeof blob.type === "string"
    && blob.type.toLowerCase().startsWith("image/");
}

function taskPosition(index) {
  return { x: 620 + Math.floor(index / 2) * 520, y: 160 + (index % 2) * 400 };
}

export function buildBatchProject({ projectId, projectName, items, referenceAssets = [], now = Date.now() } = {}) {
  requireId(projectId, "project", "画布");
  if (typeof projectName !== "string" || !projectName.trim() || projectName.trim().length > 100) {
    throw new TypeError("批次画布名称无效。");
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_BATCH_ITEMS) {
    throw new RangeError(`批次任务数量必须是 1 到 ${MAX_BATCH_ITEMS} 项。`);
  }
  if (!Array.isArray(referenceAssets)) throw new TypeError("批次参考图列表无效。");

  const normalizedItems = items.map((item, index) => {
    requireId(item?.itemId, "item", "批次项");
    requireId(item?.taskId, "task", "任务");
    if (typeof item.prompt !== "string" || !item.prompt.trim()) throw new TypeError("批次提示词不能为空。");
    const referenceAssetIds = Array.isArray(item.referenceAssetIds) ? item.referenceAssetIds : [];
    if (referenceAssetIds.some((assetId) => typeof assetId !== "string" || !assetId.trim())) {
      throw new TypeError("批次参考图编号无效。");
    }
    requireUniqueIds(referenceAssetIds, "任务参考图");
    return {
      itemId: item.itemId,
      taskId: item.taskId,
      ordinal: Number.isInteger(item.ordinal) && item.ordinal > 0 ? item.ordinal : index + 1,
      prompt: item.prompt.trim(),
      aspectRatio: typeof item.aspectRatio === "string" && item.aspectRatio ? item.aspectRatio : "auto",
      transparentBackground: item.transparentBackground === true,
      referenceAssetIds
    };
  });
  requireUniqueIds(normalizedItems.map(({ itemId }) => itemId), "批次项");
  requireUniqueIds(normalizedItems.map(({ taskId }) => taskId), "任务");
  requireUniqueIds(normalizedItems.map(({ ordinal }) => String(ordinal)), "批次顺序");

  const referencedIds = new Set(normalizedItems.flatMap(({ referenceAssetIds }) => referenceAssetIds));
  const sourceAssets = new Map();
  for (const asset of referenceAssets) {
    if (!asset || typeof asset.sourceAssetId !== "string" || !asset.sourceAssetId.trim()) {
      throw new TypeError("批次参考图编号无效。");
    }
    requireId(asset.assetId, "asset", "副本素材");
    requireId(asset.nodeId, "image", "参考图节点");
    if (sourceAssets.has(asset.sourceAssetId)) throw new RangeError("参考图编号重复。");
    if (!isReadableImageBlob(asset.blob)) throw new Error("参考图无法读取，请重新选择原图。");
    sourceAssets.set(asset.sourceAssetId, asset);
  }
  for (const assetId of referencedIds) {
    if (!sourceAssets.has(assetId)) throw new Error(`找不到参考图：${assetId}`);
  }
  const activeAssets = [...referencedIds].map((assetId) => sourceAssets.get(assetId));
  requireUniqueIds(activeAssets.map(({ assetId }) => assetId), "副本素材");
  requireUniqueIds(activeAssets.map(({ nodeId }) => nodeId), "参考图节点");

  const imageNodes = activeAssets.map((asset, index) => ({
    id: asset.nodeId,
    kind: "image",
    assetId: asset.assetId,
    title: String(asset.title || "批次参考图"),
    position: { x: 80, y: 80 + index * 120 }
  }));
  const edges = [];
  const tasks = normalizedItems.map((item, index) => {
    const inputEdges = item.referenceAssetIds.map((sourceAssetId) => {
      const source = sourceAssets.get(sourceAssetId);
      const edge = {
        id: `edge-${item.itemId}-${source.nodeId}`,
        source: source.nodeId,
        target: item.taskId,
        kind: "input"
      };
      edges.push(edge);
      return edge.id;
    });
    return {
      id: item.taskId,
      kind: "task",
      name: `生图任务 ${String(item.ordinal).padStart(2, "0")}`,
      prompt: item.prompt,
      aspectRatio: item.aspectRatio,
      aspectRatioEnabled: item.aspectRatio !== "auto",
      transparentBackground: item.transparentBackground,
      position: taskPosition(index),
      inputEdgeOrder: inputEdges,
      runCount: 0,
      status: "idle"
    };
  });
  const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();

  return {
    id: projectId,
    name: projectName.trim(),
    graph: { nodes: [...imageNodes, ...tasks], edges },
    createdAt: timestamp,
    updatedAt: timestamp
  };
}
