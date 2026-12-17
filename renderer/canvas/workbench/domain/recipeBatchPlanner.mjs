import { renderFinalRecipePrompt, validateCreationRecipe } from "./creationRecipe.mjs";

export const DEFAULT_RECIPE_BATCH_LIMIT = 100;
export const HARD_RECIPE_BATCH_LIMIT = 200;

export const RECIPE_ITEM_STAGES = Object.freeze([
  "pending",
  "image-imported",
  "generating",
  "refining",
  "composing",
  "archiving",
  "completed",
  "failed",
  "paused",
  "submission-unknown",
  "cancelled"
]);

export function batchTagForRun(batchRunId) {
  return `批次:${String(batchRunId || "").trim()}`;
}

export function safeProductSlug(rawName, fallback = "商品") {
  let clean = String(rawName ?? "")
    .replace(/\.[^./\\]{1,10}$/, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
  if (!clean || clean === "." || clean === "..") clean = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean)) clean = `_${clean}`;
  return clean.slice(0, 64);
}

export function planRecipeBatch({
  batchRunId,
  recipe,
  items,
  variableValues = {},
  softLimit = DEFAULT_RECIPE_BATCH_LIMIT,
  hardLimit = HARD_RECIPE_BATCH_LIMIT,
  now = () => Date.now()
} = {}) {
  if (typeof batchRunId !== "string" || !batchRunId.trim()) throw new TypeError("批量批次编号无效。");
  const snapshot = validateCreationRecipe(recipe);
  if (!Array.isArray(items) || items.length < 1) throw new RangeError("至少需要提供 1 张商品图。");

  const plannedTotalTasks = items.length * snapshot.generation.outputsPerItem;
  if (plannedTotalTasks > hardLimit) {
    throw new RangeError(`预计总生图数 ${plannedTotalTasks} 超过硬上限 ${hardLimit}，请分批运行。`);
  }

  const ts = now();
  const usedDirs = new Set();
  const plannedItems = items.map((item, idx) => {
    const itemId = typeof item?.itemId === "string" && item.itemId.trim() ? item.itemId.trim() : `item-${idx + 1}`;
    const sourceName = String(item?.sourceName || item?.fileName || item?.name || `商品-${idx + 1}`);
    const baseSlug = safeProductSlug(item?.productName || sourceName, `商品-${idx + 1}`);
    let productDir = baseSlug;
    let serial = 2;
    while (usedDirs.has(productDir.toLocaleLowerCase("en-US"))) {
      productDir = `${baseSlug.slice(0, 56)}-${serial++}`;
    }
    usedDirs.add(productDir.toLocaleLowerCase("en-US"));

    const resolvedPrompt = renderFinalRecipePrompt(snapshot, {
      productName: productDir,
      index: idx + 1,
      sourceName,
      ...(variableValues && typeof variableValues === "object" ? variableValues : {}),
      ...(item?.variables && typeof item.variables === "object" ? item.variables : {})
    });

    const idempotencyKey = typeof item?.idempotencyKey === "string" && item.idempotencyKey.trim()
      ? item.idempotencyKey.trim()
      : `recipe-item:${batchRunId}:${itemId}`;

    return {
      key: JSON.stringify([batchRunId, itemId]),
      batchRunId,
      itemId,
      idempotencyKey,
      order: idx + 1,
      sourceName,
      reference: item.reference || null,
      productDir,
      thumbnailUrl: typeof item?.thumbnailUrl === "string" ? item.thumbnailUrl : null,
      sourceAssetId: typeof item?.sourceAssetId === "string" ? item.sourceAssetId : null,
      sourceBlobId: typeof item?.sourceBlobId === "string" ? item.sourceBlobId : null,
      sourceSha256: typeof item?.sourceSha256 === "string" ? item.sourceSha256 : null,
      parentResultId: typeof item?.parentResultId === "string" ? item.parentResultId : null,
      parentAssetId: typeof item?.parentAssetId === "string" ? item.parentAssetId : null,
      parentName: typeof item?.parentName === "string" ? item.parentName : null,
      fissionSpec: item?.fissionSpec && typeof item.fissionSpec === "object" ? structuredClone(item.fissionSpec) : null,
      fillMode: typeof item?.fillMode === "string" ? item.fillMode : null,
      safeZone: item?.safeZone && typeof item.safeZone === "object" ? structuredClone(item.safeZone) : null,
      brandPalette: snapshot.brandPalette?.enabled && snapshot.brandPalette.colors?.length
        ? structuredClone(snapshot.brandPalette)
        : null,
      resolvedPrompt,
      stage: "pending",
      projectId: null,
      taskId: null,
      runId: null,
      refinementJobId: null,
      outputAssetIds: [],
      error: null,
      errorCategory: null,
      cancelledWhileInFlight: false,
      excludeFromResults: false,
      archived: false,
      updatedAt: ts
    };
  });

  return {
    batchRun: {
      batchRunId,
      recipeId: snapshot.recipeId,
      recipeRevision: snapshot.revision,
      recipeSnapshot: snapshot,
      status: "ready",
      totalItems: plannedItems.length,
      plannedTotalTasks,
      exceedsSoftLimit: plannedTotalTasks > softLimit,
      exportDirectory: null,
      createdAt: ts,
      updatedAt: ts
    },
    items: plannedItems
  };
}

export function canResumeRecipeItemStage(stage) {
  return !["completed", "submission-unknown", "cancelled"].includes(stage);
}
