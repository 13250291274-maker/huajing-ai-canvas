"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const fissionUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/sizeFissionPlanner.mjs")).href;
const serviceUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/services/recipeBatchService.mjs")).href;
const recipePanelUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/ui/recipePanel.mjs")).href;

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.style = {};
    this.text = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.files = [];
  }
  set className(value) { this.class = value; }
  set type(value) { this.inputType = value; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = [...children]; }
  trigger(name) { return this.listeners.get(name)?.({ target: this }); }
  get textContent() { return this.text + this.children.map((child) => child.textContent || "").join(""); }
  set textContent(value) { this.text = String(value); this.children = []; }
}

const fakeDocument = { createElement: (tagName) => new FakeElement(tagName) };

function descendants(element) {
  return [element, ...element.children.flatMap(descendants)];
}

function makeMemoryRecipeStore() {
  const recipes = new Map();
  const runs = new Map();
  const items = new Map();
  return {
    async saveCreationRecipe(recipe) { recipes.set(recipe.recipeId, structuredClone(recipe)); return recipe; },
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

test("sizeFissionPlanner requires explicit fillMode, supports presets + custom size, protects safeZone, and warns on overflow", async () => {
  const mod = await import(fissionUrl);

  // Explicit fillMode required (never silently chosen)
  assert.throws(() => mod.planSizeFission({
    source: { resultId: "res-1", assetId: "a-1", width: 1080, height: 1080 },
    specs: ["1:1"]
  }), /明确选择/);

  // 3 presets + 1 custom size, AI outpaint
  const plan = mod.planSizeFission({
    source: { resultId: "res-1", assetId: "a-1", title: "奶粉罐主图", width: 1000, height: 1000 },
    specs: ["1:1", "3:4", "16:9"],
    customSpec: { width: 750, height: 1000 },
    safeZone: { x: 0.2, y: 0.15, width: 0.6, height: 0.7 },
    fillMode: "ai-outpaint"
  });

  assert.equal(plan.specs.length, 4);
  assert.equal(plan.hasOverflow, false);
  assert.equal(plan.parentResultId, "res-1");
  assert.equal(plan.parentAssetId, "a-1");
  for (const spec of plan.specs) {
    assert.equal(spec.subjectCropped, false);
    assert.equal(spec.fits, true);
  }
  const wide = plan.specs.find((s) => s.id === "16:9");
  assert.equal(wide.needsExpansion, true);
  assert.ok(wide.margins.left > 0 || wide.margins.right > 0);

  // Safe zone overflow when allowScaleDown=false and subject exceeds target dimensions
  const overflowPlan = mod.planSizeFission({
    source: { resultId: "res-1", assetId: "a-1", width: 2000, height: 2000 },
    specs: [{ id: "small", label: "小图", width: 600, height: 600 }],
    safeZone: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    fillMode: "smart-pad",
    allowScaleDown: false
  });
  assert.equal(overflowPlan.hasOverflow, true);
  assert.equal(overflowPlan.specs[0].safeZoneOverflow, true);
  assert.equal(overflowPlan.specs[0].subjectCropped, false);
  assert.match(overflowPlan.warnings[0], /无法在不裁切主体/);
});

test("recipeBatchService.createSizeFissionBatch reuses batch queue, persists parentResultId & idempotencyKey, and tags gallery lineage", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const store = makeMemoryRecipeStore();
  const submitted = [];
  const completedTags = [];

  const service = createRecipeBatchService({
    recipeStore: store,
    submitProductGeneration: async ({ item, idempotencyKey }) => {
      submitted.push({ itemId: item.itemId, parentResultId: item.parentResultId, idempotencyKey });
      return {
        status: "completed",
        projectId: `proj-${item.itemId}`,
        taskId: `task-${item.itemId}`,
        runId: `run-${item.itemId}`,
        outputAssetIds: [`out-${item.itemId}`]
      };
    },
    onItemCompleted: async ({ item, batchTag, extraTags }) => {
      completedTags.push({ itemId: item.itemId, batchTag, extraTags });
    }
  });

  // Rejects overflow without creating broken batch
  await assert.rejects(service.createSizeFissionBatch({
    source: { resultId: "res-parent", assetId: "asset-parent", width: 2000, height: 2000 },
    specs: [{ id: "tiny", label: "小框", width: 500, height: 500 }],
    safeZone: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
    fillMode: "smart-pad",
    allowScaleDown: false
  }), /无法在不裁切主体/);

  const created = await service.createSizeFissionBatch({
    source: { resultId: "res-parent", assetId: "asset-parent", title: "玻璃奶瓶", width: 1080, height: 1080 },
    specs: ["1:1", "3:4", "16:9"],
    safeZone: { x: 0.2, y: 0.15, width: 0.6, height: 0.7 },
    fillMode: "smart-pad",
    batchRunId: "fission-run-1"
  });

  assert.equal(created.items.length, 3);
  assert.ok(created.items.every((i) => i.parentResultId === "res-parent"));
  assert.ok(created.items.every((i) => i.parentAssetId === "asset-parent"));
  assert.ok(created.items.every((i) => typeof i.idempotencyKey === "string" && i.idempotencyKey.startsWith("recipe-item:fission-run-1:")));

  const runOut = await service.startOrResumeBatch("fission-run-1");
  assert.equal(runOut.batchRun.status, "completed");
  assert.equal(submitted.length, 3);
  assert.equal(completedTags.length, 3);
  assert.ok(completedTags[0].extraTags.includes("来源:res-parent"));
  assert.ok(completedTags[1].extraTags.includes("裂变:3:4 竖版"));
});

test("recipePanel renders safe zone visualizer, enforces explicit fillMode choice, shows overflow warning, and supports toggle", async () => {
  const { createRecipePanel } = await import(recipePanelUrl);
  const actions = [];
  const storageMap = new Map();
  const panel = createRecipePanel({
    document: fakeDocument,
    storage: { getItem: (k) => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) },
    onAction: (action, payload) => actions.push({ action, payload })
  });

  const container = new FakeElement("div");
  const source = { resultId: "res-9", assetId: "a-9", title: "陶瓷水杯", width: 2000, height: 2000 };
  panel.render(container, { creationRecipes: [], recipeBatches: [], fissionSource: source });

  const safeBox = descendants(container).find((el) => el.getAttribute("data-safe-zone-box") !== null);
  assert.ok(safeBox);
  assert.equal(safeBox.style.left, "15%");

  // Fill mode starts unselected -> submit disabled and notice reminds user to choose explicitly
  const startBtn = descendants(container).find((el) => el.getAttribute("data-action") === "start-size-fission-batch");
  assert.equal(startBtn.disabled, true);
  const banner = descendants(container).find((el) => el.getAttribute("data-fission-status-banner") !== null);
  assert.match(banner.textContent, /不会静默替您决定/);

  // Select ai-outpaint -> enabled and submits
  const fillSelect = descendants(container).find((el) => el.getAttribute("data-fission-fill-mode") !== null);
  fillSelect.value = "ai-outpaint";
  fillSelect.trigger("change");

  const startBtnAfter = descendants(container).find((el) => el.getAttribute("data-action") === "start-size-fission-batch");
  assert.equal(startBtnAfter.disabled, false);
  startBtnAfter.trigger("click");
  assert.equal(actions[0].action, "start-size-fission-batch");
  assert.equal(actions[0].payload.fillMode, "ai-outpaint");
  assert.equal(actions[0].payload.source.resultId, "res-9");

  // Toggle off hides size fission panel
  const fissionToggle = descendants(container).find((el) => el.getAttribute("data-size-fission-toggle") !== null);
  fissionToggle.checked = false;
  fissionToggle.trigger("change");
  assert.equal(descendants(container).some((el) => el.getAttribute("data-size-fission-panel") !== null), false);
});
