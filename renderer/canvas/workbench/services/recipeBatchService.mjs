import {
  createBuiltinSampleRecipes,
  duplicateCreationRecipe,
  exportCreationRecipeJson,
  extractRecipeFromProject,
  importCreationRecipeJson,
  renderRecipePrompt,
  validateCreationRecipe
} from "../domain/creationRecipe.mjs";
import { canResumeRecipeItemStage, planRecipeBatch } from "../domain/recipeBatchPlanner.mjs";
import { createExportPlan } from "../domain/exportPlanner.mjs";

export function createRecipeBatchService({
  recipeStore,
  submitProductGeneration = async ({ item, recipe }) => ({
    status: "completed",
    projectId: `proj-${item.itemId}`,
    taskId: `task-${item.itemId}`,
    runId: `run-${item.itemId}`,
    outputAssetIds: [item.sourceAssetId || `out-${item.itemId}`]
  }),
  runProductRefinement = null,
  exportBatchAssets = null,
  newId = (prefix) => `${prefix}-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
  now = () => Date.now()
} = {}) {
  if (!recipeStore) throw new TypeError("配方存储服务无效。");
  const activeRuns = new Set();

  async function saveRecipe(recipeInput) {
    const validated = validateCreationRecipe({
      ...recipeInput,
      recipeId: recipeInput?.recipeId || newId("recipe"),
      createdAt: recipeInput?.createdAt || now(),
      updatedAt: now()
    });
    return recipeStore.saveCreationRecipe(validated);
  }

  async function extractAndSaveRecipe(options = {}) {
    const recipe = extractRecipeFromProject({
      ...options,
      recipeId: options.recipeId || newId("recipe"),
      now
    });
    return recipeStore.saveCreationRecipe(recipe);
  }

  async function listRecipes() {
    return recipeStore.listCreationRecipes();
  }

  async function deleteRecipe(recipeId) {
    return recipeStore.deleteCreationRecipe(recipeId);
  }

  function getBuiltinSampleRecipes() {
    return createBuiltinSampleRecipes();
  }

  async function findRecipeOrSample(recipeId) {
    const stored = await recipeStore.getCreationRecipe(recipeId);
    if (stored) return stored;
    return createBuiltinSampleRecipes().find((sample) => sample.recipeId === recipeId) || null;
  }

  async function updateRecipe(recipeId, patch = {}) {
    const existing = await recipeStore.getCreationRecipe(recipeId);
    if (!existing) throw new RangeError("找不到指定创作配方。");
    const ts = now();
    const merged = validateCreationRecipe({
      ...existing,
      ...patch,
      recipeId: existing.recipeId,
      isBuiltInSample: false,
      generation: { ...(existing.generation || {}), ...(patch?.generation || {}) },
      refinement: { ...(existing.refinement || {}), ...(patch?.refinement || {}) },
      composition: { ...(existing.composition || {}), ...(patch?.composition || {}) },
      exportPolicy: { ...(existing.exportPolicy || {}), ...(patch?.exportPolicy || {}) },
      revision: (Number(existing.revision) || 1) + 1,
      createdAt: existing.createdAt ?? ts,
      updatedAt: ts
    });
    return recipeStore.saveCreationRecipe(merged);
  }

  async function duplicateRecipe(recipeId, { name } = {}) {
    const source = await findRecipeOrSample(recipeId);
    if (!source) throw new RangeError("找不到指定创作配方。");
    const copy = duplicateCreationRecipe(source, { newId, now, name });
    return recipeStore.saveCreationRecipe(copy);
  }

  async function resolveRecipePrompt(recipeOrId, vars = {}) {
    const recipe = typeof recipeOrId === "string" ? await findRecipeOrSample(recipeOrId) : recipeOrId;
    if (!recipe) throw new RangeError("找不到指定创作配方。");
    return renderRecipePrompt(recipe.generation?.promptTemplate || "", vars);
  }

  async function exportRecipe(recipeId) {
    const recipe = await findRecipeOrSample(recipeId);
    if (!recipe) throw new RangeError("找不到指定创作配方。");
    return exportCreationRecipeJson(recipe);
  }

  async function importRecipe(rawText) {
    const recipe = importCreationRecipeJson(rawText, { newId, now });
    return recipeStore.saveCreationRecipe(recipe);
  }

  async function createBatch({ recipeId, items, batchRunId, variableValues } = {}) {
    const recipe = await findRecipeOrSample(recipeId);
    if (!recipe) throw new RangeError("找不到指定创作配方。");
    const runId = batchRunId || newId("rbatch");
    const planned = planRecipeBatch({
      batchRunId: runId,
      recipe,
      items,
      variableValues,
      now
    });
    return recipeStore.createRecipeBatchRun(planned.batchRun, planned.items);
  }

  async function listBatches() {
    const runs = await recipeStore.listRecipeBatchRuns();
    return Promise.all((Array.isArray(runs) ? runs : []).map(async (run) => ({
      ...run,
      items: await recipeStore.listRecipeBatchItems(run.batchRunId)
    })));
  }

  async function startOrResumeBatch(batchRunId, { retryFailedOnly = false } = {}) {
    if (activeRuns.has(batchRunId)) throw new Error("当前配方批次正在运行，不能并行启动。");
    const batchRun = await recipeStore.getRecipeBatchRun(batchRunId);
    if (!batchRun) throw new RangeError("找不到配方批量任务。");
    const recipe = validateCreationRecipe(batchRun.recipeSnapshot);
    const items = await recipeStore.listRecipeBatchItems(batchRunId);

    activeRuns.add(batchRunId);
    try {
      await recipeStore.updateRecipeBatchRun(batchRunId, { status: "running" });
      for (const item of items) {
        if (!canResumeRecipeItemStage(item.stage)) continue;
        if (retryFailedOnly && item.stage !== "failed") continue;

        let currentItem = item;
        if (currentItem.stage === "pending" || currentItem.stage === "paused" || currentItem.stage === "failed") {
          currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
            stage: "image-imported",
            error: null,
            errorCategory: null
          });
        }

        if (currentItem.stage === "image-imported") {
          currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
            stage: "generating"
          });
          let genResult;
          try {
            genResult = await submitProductGeneration({ batchRun, item: currentItem, recipe });
          } catch (error) {
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
              stage: "failed",
              error: error instanceof Error ? error.message : String(error),
              errorCategory: "manual_pause"
            });
            continue;
          }
          if (!genResult || genResult.status === "submission-unknown") {
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
              stage: "submission-unknown",
              projectId: genResult?.projectId ?? currentItem.projectId,
              taskId: genResult?.taskId ?? currentItem.taskId,
              runId: genResult?.runId ?? currentItem.runId,
              error: genResult?.error || "生图提交状态未知，请人工核对后再继续。"
            });
            continue;
          }
          if (genResult.status === "failed") {
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
              stage: "failed",
              projectId: genResult.projectId ?? currentItem.projectId,
              taskId: genResult.taskId ?? currentItem.taskId,
              runId: genResult.runId ?? currentItem.runId,
              error: genResult.error || "生图执行失败。",
              errorCategory: genResult.errorCategory || "auto_backoff"
            });
            continue;
          }
          currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
            stage: recipe.refinement.enabled ? "refining" : "completed",
            projectId: genResult.projectId ?? currentItem.projectId,
            taskId: genResult.taskId ?? currentItem.taskId,
            runId: genResult.runId ?? currentItem.runId,
            outputAssetIds: Array.isArray(genResult.outputAssetIds) ? genResult.outputAssetIds : currentItem.outputAssetIds
          });
        }

        if (currentItem.stage === "refining" && recipe.refinement.enabled) {
          if (typeof runProductRefinement === "function") {
            try {
              const refResult = await runProductRefinement({ batchRun, item: currentItem, recipe });
              currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                stage: "completed",
                refinementJobId: refResult?.jobId ?? currentItem.refinementJobId,
                outputAssetIds: Array.isArray(refResult?.outputAssetIds) ? refResult.outputAssetIds : currentItem.outputAssetIds
              });
            } catch (error) {
              await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                stage: "failed",
                error: error instanceof Error ? error.message : String(error),
                errorCategory: "auto_backoff"
              });
              continue;
            }
          } else {
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, { stage: "completed" });
          }
        }
      }

      const finalItems = await recipeStore.listRecipeBatchItems(batchRunId);
      const hasFailed = finalItems.some((item) => item.stage === "failed");
      const hasUnknown = finalItems.some((item) => item.stage === "submission-unknown");
      const allCompleted = finalItems.every((item) => item.stage === "completed");
      const finalStatus = hasUnknown ? "submission-unknown" : allCompleted ? "completed" : hasFailed ? "partial-failed" : "paused";
      const updatedRun = await recipeStore.updateRecipeBatchRun(batchRunId, { status: finalStatus });
      return { batchRun: updatedRun, items: finalItems };
    } finally {
      activeRuns.delete(batchRunId);
    }
  }

  async function retryFailedItems(batchRunId) {
    return startOrResumeBatch(batchRunId, { retryFailedOnly: true });
  }

  async function exportBatchByProduct(batchRunId, { outputName, mode } = {}) {
    const batchRun = await recipeStore.getRecipeBatchRun(batchRunId);
    if (!batchRun) throw new RangeError("找不到配方批量任务。");
    const recipe = validateCreationRecipe(batchRun.recipeSnapshot);
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const completed = items.filter((item) => item.stage === "completed" && Array.isArray(item.outputAssetIds) && item.outputAssetIds.length > 0);
    if (!completed.length) throw new RangeError("当前批次暂无已完成的可归档商品成品。");

    if (typeof exportBatchAssets === "function") {
      return exportBatchAssets({
        batchRun,
        recipe,
        items: completed,
        outputName: outputName || `${recipe.name}-${batchRunId.slice(-6)}`,
        mode: mode || recipe.exportPolicy.mode,
        grouping: recipe.exportPolicy.grouping
      });
    }

    const selectionIds = [];
    const assets = [];
    for (const item of completed) {
      for (const assetId of item.outputAssetIds) {
        selectionIds.push(assetId);
        assets.push({
          assetId,
          fileName: `${item.order}-${item.productDir}.png`,
          productDir: item.productDir,
          mimeType: "image/png",
          size: 0,
          sha256: "0".repeat(64),
          prompt: item.resolvedPrompt
        });
      }
    }
    return createExportPlan({
      exportId: `exp-${batchRunId}`,
      outputName: outputName || `${recipe.name}-${batchRunId.slice(-6)}`,
      selection: { scope: "recipe-batch", batchId: batchRunId, ids: selectionIds },
      assets,
      mode: mode || recipe.exportPolicy.mode,
      grouping: recipe.exportPolicy.grouping,
      includePrompts: recipe.exportPolicy.includePrompts
    });
  }

  async function restore() {
    const runs = await recipeStore.listRecipeBatchRuns();
    const restored = [];
    for (const run of Array.isArray(runs) ? runs : []) {
      const items = await recipeStore.listRecipeBatchItems(run.batchRunId);
      for (const item of items) {
        if (item.stage === "generating") {
          await recipeStore.updateRecipeBatchItem(run.batchRunId, item.itemId, {
            stage: "submission-unknown",
            error: "应用重启前正在提交生图，请人工核对后再决定是否重试。"
          });
        } else if (["image-imported", "refining", "composing", "archiving"].includes(item.stage)) {
          await recipeStore.updateRecipeBatchItem(run.batchRunId, item.itemId, { stage: "paused" });
        }
      }
      if (run.status === "running") {
        await recipeStore.updateRecipeBatchRun(run.batchRunId, { status: "paused" });
      }
      restored.push(run.batchRunId);
    }
    return restored;
  }

  return Object.freeze({
    saveRecipe,
    updateRecipe,
    duplicateRecipe,
    extractAndSaveRecipe,
    listRecipes,
    getBuiltinSampleRecipes,
    resolveRecipePrompt,
    deleteRecipe,
    exportRecipe,
    importRecipe,
    createBatch,
    listBatches,
    startOrResumeBatch,
    retryFailedItems,
    exportBatchByProduct,
    restore
  });
}
