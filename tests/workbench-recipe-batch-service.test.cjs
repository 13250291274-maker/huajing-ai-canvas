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
