import {
  createBuiltinSampleRecipes,
  duplicateCreationRecipe,
  exportCreationRecipeJson,
  extractRecipeFromProject,
  importCreationRecipeJson,
  renderFinalRecipePrompt,
  validateCreationRecipe
} from "../domain/creationRecipe.mjs";
import { paletteTagForColors } from "../domain/brandPalette.mjs";
import { batchTagForRun, canResumeRecipeItemStage, planRecipeBatch } from "../domain/recipeBatchPlanner.mjs";
import { buildFissionBatchItems, fissionSpecTag, parentTagForResult, planSizeFission } from "../domain/sizeFissionPlanner.mjs";
import { assertNotTextCompositeForAI, stripTextLayersFromAiPayload } from "../domain/textLayer.mjs";
import { createExportPlan } from "../domain/exportPlanner.mjs";

export const IN_FLIGHT_CANCEL_WARNING = "上游可能已提交、可能已产生扣费。取消仅表示不再续跑、不再纳入本次结果，不会删除已有记录。";

export function summarizeRecipeBatch(items = []) {
  const list = Array.isArray(items) ? items : [];
  let completed = 0;
  let failed = 0;
  let running = 0;
  let pending = 0;
  let paused = 0;
  let submissionUnknown = 0;
  let cancelled = 0;
  for (const item of list) {
    const stage = item?.stage;
    if (stage === "completed") completed += 1;
    else if (stage === "failed") failed += 1;
    else if (stage === "submission-unknown") submissionUnknown += 1;
    else if (stage === "cancelled") cancelled += 1;
    else if (stage === "paused") paused += 1;
    else if (["image-imported", "generating", "refining", "composing", "archiving"].includes(stage)) running += 1;
    else pending += 1;
  }
  return { total: list.length, completed, failed, running, pending, paused, submissionUnknown, cancelled };
}

function computeBatchRunStatus(items = [], { pausedEarly = false } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (pausedEarly) return "paused";
  if (list.some((item) => item.stage === "submission-unknown")) return "submission-unknown";
  if (list.length > 0 && list.every((item) => item.stage === "cancelled")) return "cancelled";
  if (list.length > 0 && list.every((item) => item.stage === "completed" || item.stage === "cancelled")) return "completed";
  if (list.some(item => item.stage === "generating")) return "running";
  if (list.some((item) => item.stage === "failed")) return "partial-failed";
  if (list.some((item) => item.stage === "paused" || item.stage === "pending")) return "paused";
  return "completed";
}

export function createRecipeBatchService({
  recipeStore,
  submitProductGeneration = async () => { throw new Error("生图服务尚未启动。"); },
  inspectGeneration = null,
  resolveReference = null,
  runProductRefinement = null,
  exportBatchAssets = null,
  onItemCompleted = null,
  newId = (prefix) => `${prefix}-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
  now = () => Date.now()
} = {}) {
  if (!recipeStore) throw new TypeError("配方存储服务无效。");
  const activeRuns = new Set();
  const pauseRequests = new Set();
  const inFlightCancels = new Set();
  const itemKeyFor = (batchRunId, itemId) => `${batchRunId}::${itemId}`;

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
      brandPalette: patch?.brandPalette !== undefined ? patch.brandPalette : existing.brandPalette,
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
    return renderFinalRecipePrompt(recipe, vars);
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
    for (const item of Array.isArray(items) ? items : []) {
      assertNotTextCompositeForAI(item);
    }
    const recipe = await findRecipeOrSample(recipeId);
    if (!recipe) throw new RangeError("找不到指定创作配方。");
    if (resolveReference && recipe.generation.outputsPerItem!==1) throw Error("请使用每项一张的配方，或用创作助手分别规划多个镜头。");
    const sanitizedItems = stripTextLayersFromAiPayload(items);
    if (resolveReference && Array.isArray(items)) {
      if (items.length > 200) throw new Error("请分批导入，每次最多 200 张。");
      for (const [index,input] of items.entries()) {
        const ref = await resolveReference(input);
        Object.assign(sanitizedItems[index],{reference:ref,sourceAssetId:ref.assetId,thumbnailUrl:null});
      }
    }
    const runId = batchRunId || newId("rbatch");
    const planned = planRecipeBatch({
      batchRunId: runId,
      recipe,
      items: sanitizedItems,
      variableValues: stripTextLayersFromAiPayload(variableValues),
      now
    });
    return recipeStore.createRecipeBatchRun(planned.batchRun, planned.items);
  }

  async function listBatches() {
    const runs = await recipeStore.listRecipeBatchRuns();
    return Promise.all((Array.isArray(runs) ? runs : []).filter(run => run.origin !== "assistant-v3").map(async (run) => ({
      ...run,
      items: await recipeStore.listRecipeBatchItems(run.batchRunId)
    })));
  }

  async function notifyCompletedItem(batchRun, item, recipe) {
    if (typeof onItemCompleted !== "function" || item?.excludeFromResults) return;
    const extraTags = [];
    const parentId = item?.parentResultId || item?.parentAssetId;
    if (parentId) extraTags.push(parentTagForResult(parentId));
    if (item?.fissionSpec?.label) extraTags.push(fissionSpecTag(item.fissionSpec.label));
    if (recipe?.brandPalette?.enabled && Array.isArray(recipe.brandPalette.colors) && recipe.brandPalette.colors.length) {
      const paletteTag = paletteTagForColors(recipe.brandPalette.colors);
      if (paletteTag) extraTags.push(paletteTag);
    }
    try {
      await onItemCompleted({
        batchRun,
        item,
        recipe,
        batchTag: batchTagForRun(batchRun.batchRunId),
        extraTags
      });
    } catch {}
  }

  async function startOrResumeBatch(batchRunId, { retryFailedOnly = false, targetItemId = null } = {}) {
    if (activeRuns.has(batchRunId)) throw new Error("当前配方批次正在运行，不能并行启动。");
    const batchRun = await recipeStore.getRecipeBatchRun(batchRunId);
    if (!batchRun || batchRun.origin==="assistant-v3") throw new RangeError("找不到配方批量任务。");
    const recipe = validateCreationRecipe(batchRun.recipeSnapshot);
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    if (activeRuns.has(batchRunId)) throw new Error("批次正在运行。");
    pauseRequests.delete(batchRunId);
    activeRuns.add(batchRunId);
    let pausedEarly = false;
    try {
      await recipeStore.updateRecipeBatchRun(batchRunId, { status: "running" });
      for (const item of items) {
        if (pauseRequests.has(batchRunId)) {
          pausedEarly = true;
          break;
        }
        if (targetItemId && item.itemId !== targetItemId) continue;
        if (item.stage==="generating" || (item.stage==="failed" && !targetItemId && !retryFailedOnly)) continue;
        if (!canResumeRecipeItemStage(item.stage)) continue;
        if (retryFailedOnly && item.stage !== "failed") continue;

        const latest=(await recipeStore.listRecipeBatchItems(batchRunId)).find(x=>x.itemId===item.itemId);
        if (!latest || latest.stage !== item.stage) continue;
        if (pauseRequests.has(batchRunId)) { pausedEarly=true; break; }
        const cancelKey = itemKeyFor(batchRunId, item.itemId);
        const idempotencyKey = item.idempotencyKey || `recipe-item:${batchRunId}:${item.itemId}`;
        let currentItem = item;
        if (currentItem.stage === "pending" || currentItem.stage === "paused" || currentItem.stage === "failed") {
          currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
            idempotencyKey,
            stage: "image-imported",
            error: null,
            errorCategory: null
          });
        }

        if (currentItem.stage === "image-imported") {
          currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
            idempotencyKey,
            stage: "generating"
          });
          let genResult;
          try {
            genResult = await submitProductGeneration({ batchRun, item: currentItem, recipe, idempotencyKey });
          } catch (error) {
            if (inFlightCancels.delete(cancelKey)) {
              await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                stage: "cancelled",
                cancelledWhileInFlight: true,
                excludeFromResults: true
              });
              continue;
            }
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
              stage: "failed",
              error: error instanceof Error ? error.message : String(error),
              errorCategory: "manual_pause"
            });
            continue;
          }
          if (inFlightCancels.delete(cancelKey)) {
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
              stage: "cancelled",
              cancelledWhileInFlight: true,
              excludeFromResults: true,
              projectId: genResult?.projectId ?? currentItem.projectId,
              taskId: genResult?.taskId ?? currentItem.taskId,
              runId: genResult?.runId ?? currentItem.runId
            });
            continue;
          }
          if (["queued","running"].includes(genResult?.status)) {
            await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
              stage:"generating",projectId:genResult.projectId,taskId:genResult.taskId,runId:genResult.runId
            });
            continue;
          }
          if (!genResult || genResult.status === "submission-unknown" ||
            (genResult.status !== "failed" && (genResult.status !== "completed" || !genResult.outputAssetIds?.length))) {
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
            localFavorite:genResult.localFavorite===true,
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
              if (inFlightCancels.delete(cancelKey)) {
                await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                  stage: "cancelled",
                  cancelledWhileInFlight: true,
                  excludeFromResults: true
                });
                continue;
              }
              currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                stage: "completed",
                refinementJobId: refResult?.jobId ?? currentItem.refinementJobId,
                outputAssetIds: Array.isArray(refResult?.outputAssetIds) ? refResult.outputAssetIds : currentItem.outputAssetIds
              });
            } catch (error) {
              if (inFlightCancels.delete(cancelKey)) {
                await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                  stage: "cancelled",
                  cancelledWhileInFlight: true,
                  excludeFromResults: true
                });
                continue;
              }
              await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, {
                stage: "failed",
                error: error instanceof Error ? error.message : String(error),
                errorCategory: "auto_backoff"
              });
              continue;
            }
          } else {
            currentItem = await recipeStore.updateRecipeBatchItem(batchRunId, currentItem.itemId, { stage: "completed" });
          }
        }

        if (currentItem.stage === "completed") {
          await notifyCompletedItem(batchRun, currentItem, recipe);
        }
      }

      const finalItems = await recipeStore.listRecipeBatchItems(batchRunId);
      const finalStatus = computeBatchRunStatus(finalItems, { pausedEarly });
      const updatedRun = await recipeStore.updateRecipeBatchRun(batchRunId, { status: finalStatus });
      return { batchRun: updatedRun, items: finalItems };
    } finally {
      activeRuns.delete(batchRunId);
      pauseRequests.delete(batchRunId);
    }
  }

  async function pauseBatch(batchRunId) {
    const batchRun = await recipeStore.getRecipeBatchRun(batchRunId);
    if (!batchRun) throw new RangeError("找不到配方批量任务。");
    if (activeRuns.has(batchRunId)) {
      pauseRequests.add(batchRunId);
      return { status: "pausing", batchRunId };
    }
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const hasPending = items.some((item) => ["pending", "paused", "image-imported", "refining"].includes(item.stage));
    const nextStatus = hasPending ? "paused" : computeBatchRunStatus(items);
    const updatedRun = await recipeStore.updateRecipeBatchRun(batchRunId, { status: nextStatus });
    return { status: updatedRun.status, batchRun: updatedRun, items };
  }

  async function retryBatchItem(batchRunId, itemId) {
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const item = items.find((entry) => entry.itemId === itemId);
    if (!item) throw new RangeError("找不到指定批量任务项。");
    if (item.stage === "submission-unknown") {
      throw new RangeError("该条目处于待确认状态，请先核对后选择“确认未提交，重试”或“标记失败”。");
    }
    if (item.stage !== "failed") {
      throw new RangeError("仅失败状态的条目支持单项重试。");
    }
    return startOrResumeBatch(batchRunId, { targetItemId: itemId });
  }

  async function confirmUnsubmittedAndRetryItem(batchRunId, itemId) {
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const item = items.find((entry) => entry.itemId === itemId);
    if (!item) throw new RangeError("找不到指定批量任务项。");
    if (item.stage !== "submission-unknown") {
      throw new RangeError("仅待确认状态的条目可执行“确认未提交，重试”。");
    }
    await recipeStore.updateRecipeBatchItem(batchRunId, itemId, {
      stage: "pending",
      error: null,
      errorCategory: null
    });
    return startOrResumeBatch(batchRunId, { targetItemId: itemId });
  }

  async function markItemFailed(batchRunId, itemId, reason = "已由人工确认标记为失败") {
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const item = items.find((entry) => entry.itemId === itemId);
    if (!item) throw new RangeError("找不到指定批量任务项。");
    if (item.stage !== "submission-unknown") {
      throw new RangeError("仅待确认状态的条目可执行“标记失败”。");
    }
    const updatedItem = await recipeStore.updateRecipeBatchItem(batchRunId, itemId, {
      stage: "failed",
      error: typeof reason === "string" && reason.trim() ? reason.trim() : "已由人工确认标记为失败",
      errorCategory: "manual_confirmed"
    });
    const nextItems = await recipeStore.listRecipeBatchItems(batchRunId);
    const updatedRun = await recipeStore.updateRecipeBatchRun(batchRunId, { status: computeBatchRunStatus(nextItems) });
    return { batchRun: updatedRun, item: updatedItem, items: nextItems };
  }

  async function cancelBatchItem(batchRunId, itemId, { confirmedMayHaveCharged = false } = {}) {
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const item = items.find((entry) => entry.itemId === itemId);
    if (!item) throw new RangeError("找不到指定批量任务项。");
    if (item.stage === "completed") {
      throw new RangeError("已完成的条目不能取消。");
    }
    if (item.stage === "cancelled") {
      return { status: "cancelled", item };
    }
    const inFlight = ["generating", "submission-unknown"].includes(item.stage);
    if (inFlight && !confirmedMayHaveCharged) {
      return { status: "needs-confirmation", warning: IN_FLIGHT_CANCEL_WARNING, item };
    }
    if (item.stage === "generating" && activeRuns.has(batchRunId)) {
      inFlightCancels.add(itemKeyFor(batchRunId, itemId));
    }
    const updatedItem = await recipeStore.updateRecipeBatchItem(batchRunId, itemId, {
      stage: "cancelled",
      cancelledWhileInFlight: inFlight,
      excludeFromResults: true,
      error: inFlight ? "已确认取消（上游可能已提交，不再续跑、不纳入结果）" : "已取消（不再续跑、不纳入结果）"
    });
    const nextItems = await recipeStore.listRecipeBatchItems(batchRunId);
    const updatedRun = activeRuns.has(batchRunId)
      ? await recipeStore.getRecipeBatchRun(batchRunId)
      : await recipeStore.updateRecipeBatchRun(batchRunId, { status: computeBatchRunStatus(nextItems) });
    return { status: "cancelled", batchRun: updatedRun, item: updatedItem, items: nextItems };
  }

  async function retryFailedItems(batchRunId) {
    return startOrResumeBatch(batchRunId, { retryFailedOnly: true });
  }

  async function exportBatchByProduct(batchRunId, { outputName, mode } = {}) {
    const batchRun = await recipeStore.getRecipeBatchRun(batchRunId);
    if (!batchRun) throw new RangeError("找不到配方批量任务。");
    const recipe = validateCreationRecipe(batchRun.recipeSnapshot);
    const items = await recipeStore.listRecipeBatchItems(batchRunId);
    const completed = items.filter((item) => item.stage === "completed" && !item.excludeFromResults
      && Array.isArray(item.outputAssetIds) && item.outputAssetIds.length > 0);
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

  const syncing = new Map();
  async function reconcile(run) {
    if (!inspectGeneration || activeRuns.has(run.batchRunId)) return;
    const items = await recipeStore.listRecipeBatchItems(run.batchRunId);
    let changed = false;
    for (const item of items) {
      if (!["generating","submission-unknown"].includes(item.stage) || !item.runId || !item.projectId || !item.taskId) continue;
      const state = await inspectGeneration(item);
      const stage = ["queued","running"].includes(state.status) ? "generating" : state.status;
      if (stage === item.stage || (stage==="completed" && !state.outputAssetIds?.length)) continue;
      const latest=(await recipeStore.listRecipeBatchItems(run.batchRunId)).find(i=>i.itemId===item.itemId);
      if (latest?.stage!==item.stage || latest?.runId!==item.runId) continue;
      const saved=await recipeStore.updateRecipeBatchItem(run.batchRunId,item.itemId,{
        stage,error:state.error || null,outputAssetIds:state.outputAssetIds || []
      });
      if (stage==="completed") await notifyCompletedItem(run,saved,run.recipeSnapshot);
      changed=true;
    }
    if (changed) {
      const rows=await recipeStore.listRecipeBatchItems(run.batchRunId);
      await recipeStore.updateRecipeBatchRun(run.batchRunId,{status:computeBatchRunStatus(rows)});
    }
  }
  async function refreshPending(projectId) {
    if (!inspectGeneration) return;
    for (const run of (await recipeStore.listRecipeBatchRuns()) || []) {
      if (run.origin==="assistant-v3" || !["running","paused","submission-unknown","partial-failed"].includes(run.status)) continue;
      if (projectId && !(await recipeStore.listRecipeBatchItems(run.batchRunId)).some(item=>item.projectId===projectId)) continue;
      if (!syncing.has(run.batchRunId)) syncing.set(run.batchRunId,reconcile(run).finally(()=>syncing.delete(run.batchRunId)));
      await syncing.get(run.batchRunId);
    }
  }

  async function restore() {
    const runs = await recipeStore.listRecipeBatchRuns();
    const restored = [];
    for (const run of Array.isArray(runs) ? runs : []) {
      if (run.origin==="assistant-v3") continue;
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
    await refreshPending();
    return restored;
  }

  async function createSizeFissionBatch({
    source,
    specs = [],
    safeZone,
    fillMode,
    allowScaleDown = true,
    customSpec = null,
    batchRunId
  } = {}) {
    assertNotTextCompositeForAI(source);
    const cleanSource = stripTextLayersFromAiPayload(source);
    const plan = planSizeFission({ source: cleanSource, specs, safeZone, fillMode, allowScaleDown, customSpec });
    if (plan.hasOverflow) {
      throw new RangeError(plan.warnings[0] || "主体安全区无法完整放入目标尺寸，请调整安全区或增大目标宽高。");
    }
    const ts = now();
    const runId = batchRunId || newId("fission");
    const recipe = validateCreationRecipe({
      recipeId: `recipe-fission-${ts}`,
      name: `尺寸裂变·${plan.parentName}`.slice(0, 80),
      category: "通用",
      generation: {
        promptTemplate: "尺寸裂变 {{产品名}} {{卖点}} {{背景}}",
        aspectRatio: "auto",
        aspectRatioEnabled: false,
        referenceStrength: 0.85
      },
      createdAt: ts,
      updatedAt: ts
    });
    const reference = resolveReference ? await resolveReference(cleanSource) : null;
    const planned = planRecipeBatch({
      batchRunId: runId,
      recipe,
      items: buildFissionBatchItems(plan).map(item=>({...item,reference})),
      now
    });
    return recipeStore.createRecipeBatchRun(planned.batchRun, planned.items);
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
    createSizeFissionBatch,
    listBatches,
    startOrResumeBatch,
    pauseBatch,
    retryBatchItem,
    confirmUnsubmittedAndRetryItem,
    markItemFailed,
    cancelBatchItem,
    retryFailedItems,
    exportBatchByProduct,
    refreshPending,
    restore
  });
}
