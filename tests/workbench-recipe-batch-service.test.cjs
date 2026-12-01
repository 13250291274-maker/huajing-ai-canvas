const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const serviceUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/services/recipeBatchService.mjs")).href;

function makeMemoryRecipeStore() {
  const recipes = new Map();
  const runs = new Map();
  const items = new Map();
  return {
    async saveCreationRecipe(recipe) {
      const prev = recipes.get(recipe.recipeId);
      const saved = structuredClone({ ...recipe, revision: prev ? prev.revision + 1 : (recipe.revision || 1) });
      recipes.set(saved.recipeId, saved);
      return saved;
    },
    async getCreationRecipe(id) { return recipes.get(id) || null; },
    async listCreationRecipes() { return [...recipes.values()]; },
    async deleteCreationRecipe(id) { recipes.delete(id); return { deleted: true, recipeId: id }; },
    async createRecipeBatchRun(run, list) {
      runs.set(run.batchRunId, structuredClone(run));
      for (const item of list) items.set(item.key, structuredClone(item));
      return { batchRun: structuredClone(run), items: structuredClone(list) };
    },
    async getRecipeBatchRun(id) { return runs.get(id) || null; },
    async listRecipeBatchRuns() { return [...runs.values()]; },
    async updateRecipeBatchRun(id, patch) {
      const next = { ...runs.get(id), ...structuredClone(patch) };
      runs.set(id, next);
      return next;
    },
    async listRecipeBatchItems(batchRunId) {
      return [...items.values()].filter((i) => i.batchRunId === batchRunId).sort((a, b) => a.order - b.order);
    },
    async updateRecipeBatchItem(batchRunId, itemId, patch) {
      const key = JSON.stringify([batchRunId, itemId]);
      const next = { ...items.get(key), ...structuredClone(patch) };
      items.set(key, next);
      return next;
    }
  };
}

test("recipeBatchService freezes snapshot, supports crash restore resume without duplicating completed items, and exports by product", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  const submitted = [];
  let failSecondOnce = true;

  const service = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item, recipe }) => {
      submitted.push({ itemId: item.itemId, prompt: item.resolvedPrompt, rev: recipe.revision });
      if (item.itemId === "p2" && failSecondOnce) {
        failSecondOnce = false;
        return { status: "failed", error: "network timeout", errorCategory: "auto_backoff" };
      }
      return {
        status: "completed",
        projectId: `proj-${item.itemId}`,
        taskId: `task-${item.itemId}`,
        runId: `run-${item.itemId}`,
        outputAssetIds: [`out-${item.itemId}`]
      };
    }
  });

  const recipe = await service.saveRecipe({
    recipeId: "r-1",
    name: "电商白底主图",
    generation: { promptTemplate: "主体={{商品名}} 序号={{序号}}" },
    exportPolicy: { mode: "directory", grouping: "by-product", includePrompts: true }
  });

  const created = await service.createBatch({
    recipeId: recipe.recipeId,
    batchRunId: "rbatch-1",
    items: [
      { itemId: "p1", sourceName: "CON.png" },
      { itemId: "p2", sourceName: "杯子.png" },
      { itemId: "p3", sourceName: "杯子.png" }
    ]
  });

  // Update original recipe after batch creation; frozen snapshot must stay revision 1
  await service.saveRecipe({ ...recipe, generation: { promptTemplate: "CHANGED {{商品名}}" } });

  const firstRun = await service.startOrResumeBatch("rbatch-1");
  assert.equal(firstRun.batchRun.status, "partial-failed");
  assert.equal(firstRun.items[0].stage, "completed");
  assert.equal(firstRun.items[0].productDir, "_CON");
  assert.equal(firstRun.items[1].stage, "failed");
  assert.equal(firstRun.items[2].stage, "completed");
  assert.equal(firstRun.items[2].productDir, "杯子-2");
  assert.equal(submitted.length, 3);
  assert.ok(submitted.every((s) => s.rev === 1));

  // Retry only failed item: p1 and p3 must NOT be resubmitted
  const retried = await service.retryFailedItems("rbatch-1");
  assert.equal(retried.batchRun.status, "completed");
  assert.equal(submitted.length, 4);
  assert.equal(submitted[3].itemId, "p2");

  // Export plan groups outputs by product directory
  const exportPlan = await service.exportBatchByProduct("rbatch-1");
  assert.equal(exportPlan.grouping, "by-product");
  assert.deepEqual(exportPlan.items.map((i) => i.relativePath), [
    "images/_CON/1-_CON.png",
    "images/杯子/2-杯子.png",
    "images/杯子-2/3-杯子-2.png"
  ]);
});

test("restore marks in-flight generating items as submission-unknown so resume never resends blindly", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  let calls = 0;
  const service = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async () => { calls += 1; return { status: "completed", outputAssetIds: ["a"] }; }
  });
  const recipe = await service.saveRecipe({
    recipeId: "r-2",
    name: "测试崩溃恢复",
    generation: { promptTemplate: "{{商品名}}" }
  });
  await service.createBatch({
    recipeId: recipe.recipeId,
    batchRunId: "rbatch-2",
    items: [{ itemId: "p1", sourceName: "a.png" }]
  });
  await store.updateRecipeBatchRun("rbatch-2", { status: "running" });
  await store.updateRecipeBatchItem("rbatch-2", "p1", { stage: "generating" });

  await service.restore();
  const items = await store.listRecipeBatchItems("rbatch-2");
  assert.equal(items[0].stage, "submission-unknown");

  await service.startOrResumeBatch("rbatch-2");
  assert.equal(calls, 0);
});

test("10-item crash recovery: mid-kill on item 5 marks submission-unknown, never auto-resubmits, keeps idempotency keys, and supports manual confirm/fail", async () => {
  const { createRecipeBatchService, summarizeRecipeBatch } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  const submittedCalls = [];
  let killed = false;

  // Phase 1: run 10 items, simulate hard process kill right after item 5 starts generating
  const serviceBeforeCrash = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item, idempotencyKey }) => {
      submittedCalls.push({ phase: 1, itemId: item.itemId, idempotencyKey });
      if (item.itemId === "p5" && !killed) {
        killed = true;
        // Simulate abrupt process crash before submitProductGeneration can return
        throw new Error("SIMULATED_PROCESS_EXIT");
      }
      return {
        status: "completed",
        projectId: `proj-${item.itemId}`,
        taskId: `task-${item.itemId}`,
        runId: `run-${item.itemId}`,
        outputAssetIds: [`out-${item.itemId}`]
      };
    }
  });

  const recipe = await serviceBeforeCrash.saveRecipe({
    recipeId: "r-crash-10",
    name: "十图批跑配方",
    generation: { promptTemplate: "{{产品名}} {{卖点}} {{背景}}" }
  });

  const itemsInput = Array.from({ length: 10 }, (_, idx) => ({
    itemId: `p${idx + 1}`,
    sourceName: `item-${idx + 1}.png`
  }));
  const planned = await serviceBeforeCrash.createBatch({
    recipeId: recipe.recipeId,
    batchRunId: "rbatch-10",
    items: itemsInput
  });

  const originalKeys = new Map(planned.items.map((i) => [i.itemId, i.idempotencyKey]));
  assert.equal(originalKeys.size, 10);

  // Run items 1..4 to completion, manually force item 5 to remain 'generating' and items 6..10 'pending' as if killed mid-flight
  await serviceBeforeCrash.pauseBatch("rbatch-10").catch(() => {});
  // Simulate partial execution persisted on disk at the instant of crash:
  for (let i = 1; i <= 4; i += 1) {
    await store.updateRecipeBatchItem("rbatch-10", `p${i}`, {
      stage: "completed",
      projectId: `proj-p${i}`,
      taskId: `task-p${i}`,
      runId: `run-p${i}`,
      outputAssetIds: [`out-p${i}`]
    });
  }
  await store.updateRecipeBatchItem("rbatch-10", "p5", { stage: "generating" });
  await store.updateRecipeBatchRun("rbatch-10", { status: "running" });

  // Phase 2: fresh service instance after restart
  const phase2Submitted = [];
  const completedCallbacks = [];
  const serviceAfterRestart = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item, idempotencyKey }) => {
      phase2Submitted.push({ itemId: item.itemId, idempotencyKey });
      return {
        status: "completed",
        projectId: `proj-${item.itemId}`,
        taskId: `task-${item.itemId}`,
        runId: `run-${item.itemId}`,
        outputAssetIds: [`out-${item.itemId}`]
      };
    },
    onItemCompleted: async ({ item, batchTag }) => {
      completedCallbacks.push({ itemId: item.itemId, batchTag });
    }
  });

  await serviceAfterRestart.restore();
  const afterRestoreItems = await store.listRecipeBatchItems("rbatch-10");
  assert.equal(afterRestoreItems.find((i) => i.itemId === "p5").stage, "submission-unknown");
  assert.equal(afterRestoreItems.filter((i) => i.stage === "completed").length, 4);

  // Resume batch: items 1..4 MUST NOT resubmit, item 5 (submission-unknown) MUST NOT auto-resubmit, items 6..10 MUST complete with same idempotencyKeys
  const resumed = await serviceAfterRestart.startOrResumeBatch("rbatch-10");
  assert.equal(resumed.batchRun.status, "submission-unknown");
  assert.deepEqual(phase2Submitted.map((s) => s.itemId), ["p6", "p7", "p8", "p9", "p10"]);
  for (const call of phase2Submitted) {
    assert.equal(call.idempotencyKey, originalKeys.get(call.itemId));
  }
  assert.deepEqual(completedCallbacks.map((c) => c.itemId), ["p6", "p7", "p8", "p9", "p10"]);
  assert.ok(completedCallbacks.every((c) => c.batchTag === "批次:rbatch-10"));

  // retryFailedItems and retryBatchItem must NOT touch submission-unknown item 5
  await serviceAfterRestart.retryFailedItems("rbatch-10");
  await assert.rejects(serviceAfterRestart.retryBatchItem("rbatch-10", "p5"), /待确认/);
  assert.equal(phase2Submitted.length, 5);

  // Manual action: confirm unsubmitted & retry item 5 -> reuses EXACT original idempotencyKey
  const manualRetried = await serviceAfterRestart.confirmUnsubmittedAndRetryItem("rbatch-10", "p5");
  assert.equal(manualRetried.batchRun.status, "completed");
  assert.equal(phase2Submitted.length, 6);
  assert.equal(phase2Submitted[5].itemId, "p5");
  assert.equal(phase2Submitted[5].idempotencyKey, originalKeys.get("p5"));

  const summary = summarizeRecipeBatch(manualRetried.items);
  assert.deepEqual(summary, {
    total: 10, completed: 10, failed: 0, running: 0, pending: 0, paused: 0, submissionUnknown: 0, cancelled: 0
  });
});

test("markItemFailed transitions submission-unknown to failed, and retryBatchItem retries only one failed item", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  const calls = [];
  const service = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item, idempotencyKey }) => {
      calls.push({ itemId: item.itemId, idempotencyKey });
      if (item.itemId === "p1") return { status: "submission-unknown" };
      if (item.itemId === "p2" && calls.filter((c) => c.itemId === "p2").length === 1) return { status: "failed", error: "err2" };
      if (item.itemId === "p3") return { status: "failed", error: "err3" };
      return { status: "completed", outputAssetIds: [`out-${item.itemId}`] };
    }
  });

  const recipe = await service.saveRecipe({ recipeId: "r-manual", name: "手动判定", generation: { promptTemplate: "{{产品名}}" } });
  const planned = await service.createBatch({
    recipeId: recipe.recipeId,
    batchRunId: "rbatch-manual",
    items: [{ itemId: "p1", sourceName: "1.png" }, { itemId: "p2", sourceName: "2.png" }, { itemId: "p3", sourceName: "3.png" }]
  });
  const p2Key = planned.items[1].idempotencyKey;

  await service.startOrResumeBatch("rbatch-manual");
  await service.markItemFailed("rbatch-manual", "p1", "核对后台已确认未生成，标为失败");
  const afterMark = await store.listRecipeBatchItems("rbatch-manual");
  assert.equal(afterMark[0].stage, "failed");
  assert.match(afterMark[0].error, /标为失败/);

  // Retry ONLY p2 (p1 and p3 must remain failed)
  const retryP2 = await service.retryBatchItem("rbatch-manual", "p2");
  assert.equal(retryP2.items.find((i) => i.itemId === "p1").stage, "failed");
  assert.equal(retryP2.items.find((i) => i.itemId === "p2").stage, "completed");
  assert.equal(retryP2.items.find((i) => i.itemId === "p3").stage, "failed");
  assert.equal(calls[calls.length - 1].itemId, "p2");
  assert.equal(calls[calls.length - 1].idempotencyKey, p2Key);
});

test("graceful pause lets in-flight generating item finish and stops before next item", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  let releaseFirst;
  const firstInFlight = new Promise((resolve) => { releaseFirst = resolve; });
  let firstStartedResolve;
  const firstStarted = new Promise((resolve) => { firstStartedResolve = resolve; });
  const submitted = [];

  const service = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item }) => {
      submitted.push(item.itemId);
      if (item.itemId === "p1") {
        firstStartedResolve();
        await firstInFlight;
      }
      return { status: "completed", outputAssetIds: [`out-${item.itemId}`] };
    }
  });

  const recipe = await service.saveRecipe({ recipeId: "r-pause", name: "优雅暂停", generation: { promptTemplate: "{{产品名}}" } });
  await service.createBatch({
    recipeId: recipe.recipeId,
    batchRunId: "rbatch-pause",
    items: [{ itemId: "p1", sourceName: "1.png" }, { itemId: "p2", sourceName: "2.png" }]
  });

  const runPromise = service.startOrResumeBatch("rbatch-pause");
  await firstStarted;

  const pauseAck = await service.pauseBatch("rbatch-pause");
  assert.equal(pauseAck.status, "pausing");

  // Finish p1 normally; p2 must NOT start
  releaseFirst();
  const pausedResult = await runPromise;
  assert.equal(pausedResult.batchRun.status, "paused");
  assert.deepEqual(submitted, ["p1"]);
  assert.equal(pausedResult.items[0].stage, "completed");
  assert.equal(pausedResult.items[1].stage, "pending");

  // Resume finishes p2 without re-running p1
  const resumed = await service.startOrResumeBatch("rbatch-pause");
  assert.equal(resumed.batchRun.status, "completed");
  assert.deepEqual(submitted, ["p1", "p2"]);
});

test("state-aware cancel handles unsubmitted vs in-flight confirmation and excludes cancelled items without deleting records", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  let releaseInFlight;
  const gate = new Promise((resolve) => { releaseInFlight = resolve; });
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const completedNotifications = [];

  const service = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item }) => {
      if (item.itemId === "p1") {
        startedResolve();
        await gate;
      }
      return { status: "completed", projectId: "proj-1", taskId: "task-1", outputAssetIds: [`out-${item.itemId}`] };
    },
    onItemCompleted: async ({ item }) => {
      completedNotifications.push(item.itemId);
    }
  });

  const recipe = await service.saveRecipe({ recipeId: "r-cancel", name: "取消测试", generation: { promptTemplate: "{{产品名}}" } });
  await service.createBatch({
    recipeId: recipe.recipeId,
    batchRunId: "rbatch-cancel",
    items: [
      { itemId: "p1", sourceName: "1.png" },
      { itemId: "p2", sourceName: "2.png" },
      { itemId: "p3", sourceName: "3.png" }
    ]
  });

  // Unsubmitted item p2 cancels immediately without warning and keeps record
  const cancelP2 = await service.cancelBatchItem("rbatch-cancel", "p2");
  assert.equal(cancelP2.status, "cancelled");
  assert.equal(cancelP2.item.stage, "cancelled");
  assert.equal(cancelP2.item.excludeFromResults, true);

  const runPromise = service.startOrResumeBatch("rbatch-cancel");
  await started;

  // In-flight p1 requires confirmation with charge warning
  const warnP1 = await service.cancelBatchItem("rbatch-cancel", "p1");
  assert.equal(warnP1.status, "needs-confirmation");
  assert.match(warnP1.warning, /上游可能已提交.*扣费/);

  const confirmP1 = await service.cancelBatchItem("rbatch-cancel", "p1", { confirmedMayHaveCharged: true });
  assert.equal(confirmP1.status, "cancelled");
  assert.equal(confirmP1.item.cancelledWhileInFlight, true);
  assert.equal(confirmP1.item.excludeFromResults, true);

  releaseInFlight();
  const finalRun = await runPromise;

  // p1 and p2 stay cancelled & preserved in store; only p3 completes and triggers gallery notification/export
  assert.equal(finalRun.items.length, 3);
  assert.equal(finalRun.items.find((i) => i.itemId === "p1").stage, "cancelled");
  assert.equal(finalRun.items.find((i) => i.itemId === "p2").stage, "cancelled");
  assert.equal(finalRun.items.find((i) => i.itemId === "p3").stage, "completed");
  assert.deepEqual(completedNotifications, ["p3"]);

  const exportPlan = await service.exportBatchByProduct("rbatch-cancel");
  assert.equal(exportPlan.items.length, 1);
  assert.equal(exportPlan.items[0].assetId, "out-p3");
});
