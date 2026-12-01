"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const recipePanelPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "ui", "recipePanel.mjs");
const recipeDomainPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "creationRecipe.mjs");

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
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

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v))
  };
}

test("recipePanel renders categories, 4 builtin blank samples, variable preview vs raw passthrough notice, and supports rollback toggle", async () => {
  const [{ createRecipePanel }, { validateCreationRecipe }] = await Promise.all([
    import(pathToFileURL(recipePanelPath)),
    import(pathToFileURL(recipeDomainPath))
  ]);

  const actions = [];
  const storage = createMemoryStorage();
  const panel = createRecipePanel({
    document: fakeDocument,
    storage,
    onAction: (action, payload) => actions.push({ action, payload })
  });

  const userRecipeRaw = validateCreationRecipe({
    recipeId: "r-raw",
    name: "纯手写英文提示词",
    category: "通用",
    generation: { promptTemplate: "clean studio bottle, white background" }
  });
  const userRecipeSlots = validateCreationRecipe({
    recipeId: "r-slots",
    name: "燕麦饼干主图",
    category: "食品",
    generation: { promptTemplate: "{{产品名}} - {{卖点}} - {{背景}}" }
  });

  const data = { creationRecipes: [userRecipeRaw, userRecipeSlots], recipeBatches: [] };
  const container = new FakeElement("div");
  panel.render(container, data);

  // Built-in 4 blank samples + 2 user recipes = 6
  assert.match(container.textContent, /配方库 \(6\)/);
  assert.match(container.textContent, /食品空白示例配方/);
  assert.match(container.textContent, /母婴空白示例配方/);
  assert.match(container.textContent, /包装空白示例配方/);
  assert.match(container.textContent, /节日大促空白示例配方/);

  // First recipe selected has no slots -> passthrough notice must appear
  const passthroughNotice = descendants(container).find((el) => el.getAttribute("data-recipe-passthrough-notice") !== null);
  assert.ok(passthroughNotice);
  assert.match(passthroughNotice.textContent, /原样发送，不替换/);

  // Select recipe with variable slots -> slot inputs and live preview appear
  const selectSlotsBtn = descendants(container).find(
    (el) => el.getAttribute("data-action") === "select-creation-recipe" && el.getAttribute("data-recipe-id") === "r-slots"
  );
  selectSlotsBtn.trigger("click");

  const productInput = descendants(container).find((el) => el.getAttribute("data-recipe-var") === "产品名");
  const sellingInput = descendants(container).find((el) => el.getAttribute("data-recipe-var") === "卖点");
  const bgInput = descendants(container).find((el) => el.getAttribute("data-recipe-var") === "背景");
  assert.ok(productInput && sellingInput && bgInput);
  productInput.value = "手工曲奇";
  productInput.trigger("input");
  sellingInput.value = "黄油酥脆";
  sellingInput.trigger("input");
  bgInput.value = "暖色木桌";
  bgInput.trigger("input");

  const preview = descendants(container).find((el) => el.getAttribute("data-recipe-prompt-preview") !== null);
  assert.match(preview.textContent, /手工曲奇 - 黄油酥脆 - 暖色木桌/);

  // Category filter narrows recipe list to 包装 (only the 1 sample)
  const packagingFilter = descendants(container).find((el) => el.getAttribute("data-recipe-filter") === "包装");
  packagingFilter.trigger("click");
  const filteredButtons = descendants(container).filter((el) => el.getAttribute("data-action") === "select-creation-recipe");
  assert.deepEqual(filteredButtons.map((el) => el.getAttribute("data-recipe-id")), ["sample-packaging"]);

  // Duplicate & export actions fire cleanly
  const dupBtn = descendants(container).find((el) => el.getAttribute("data-action") === "duplicate-creation-recipe");
  const expBtn = descendants(container).find((el) => el.getAttribute("data-action") === "export-creation-recipe");
  dupBtn.trigger("click");
  expBtn.trigger("click");
  assert.equal(actions[0].action, "duplicate-creation-recipe");
  assert.equal(actions[1].action, "export-creation-recipe");

  // Turn OFF enhanced mode toggle -> falls back to legacy simple mode without samples or category filter
  const toggle = descendants(container).find((el) => el.getAttribute("data-recipe-enhanced-toggle") !== null);
  toggle.checked = false;
  toggle.trigger("change");
  assert.equal(descendants(container).some((el) => el.getAttribute("data-recipe-filter") !== null), false);
  assert.match(container.textContent, /配方库 \(2\)/);
});

test("recipePanel queue shows summary counts, thumbnails, submission-unknown controls, and in-flight cancel warning", async () => {
  const { createRecipePanel } = await import(pathToFileURL(recipePanelPath));
  const { validateCreationRecipe } = await import(pathToFileURL(recipeDomainPath));
  const actions = [];
  const panel = createRecipePanel({
    document: fakeDocument,
    storage: createMemoryStorage(),
    onAction: (action, payload) => actions.push({ action, payload })
  });

  const recipe = validateCreationRecipe({
    recipeId: "r-q",
    name: "队列配方",
    generation: { promptTemplate: "{{产品名}}" }
  });

  const batch = {
    batchRunId: "rb-ui-1",
    status: "running",
    recipeSnapshot: recipe,
    items: [
      { itemId: "i1", order: 1, sourceName: "1.png", stage: "completed", thumbnailUrl: "blob:thumb-1" },
      { itemId: "i2", order: 2, sourceName: "2.png", stage: "failed", error: "超时", thumbnailUrl: null },
      { itemId: "i3", order: 3, sourceName: "3.png", stage: "generating", thumbnailUrl: null },
      { itemId: "i4", order: 4, sourceName: "4.png", stage: "submission-unknown", error: "待确认", thumbnailUrl: null },
      { itemId: "i5", order: 5, sourceName: "5.png", stage: "cancelled", thumbnailUrl: null }
    ]
  };

  const container = new FakeElement("div");
  panel.render(container, {
    creationRecipes: [recipe],
    recipeBatches: [batch],
    canvasGroups: [{ id: "g1", name: "主图组", items: [{ itemId: "g-1", sourceName: "cup.png", sourceAssetId: "a-1" }] }]
  });

  // Summary counts
  const summaryEl = descendants(container).find((el) => el.getAttribute("data-recipe-batch-summary") === "rb-ui-1");
  assert.match(summaryEl.textContent, /总数 5.*已完成 1.*失败 1.*进行中 1.*待确认 1.*已取消 1/);

  // Thumbnail rendered for i1 and placeholder for i2
  const thumb1 = descendants(container).find((el) => el.getAttribute("data-item-thumb") === "i1");
  assert.equal(thumb1.tagName, "img");
  assert.equal(thumb1.src, "blob:thumb-1");

  // submission-unknown item i4 exposes manual confirm/mark-failed controls
  const confirmRetryBtn = descendants(container).find(
    (el) => el.getAttribute("data-action") === "confirm-unsubmitted-retry-recipe-item" && el.getAttribute("data-item-id") === "i4"
  );
  const markFailBtn = descendants(container).find(
    (el) => el.getAttribute("data-action") === "mark-failed-recipe-item" && el.getAttribute("data-item-id") === "i4"
  );
  assert.ok(confirmRetryBtn && markFailBtn);
  confirmRetryBtn.trigger("click");
  markFailBtn.trigger("click");
  assert.equal(actions[0].action, "confirm-unsubmitted-retry-recipe-item");
  assert.equal(actions[1].action, "mark-failed-recipe-item");

  // Single-item failed retry on i2
  const retryOneBtn = descendants(container).find(
    (el) => el.getAttribute("data-action") === "retry-recipe-batch-item" && el.getAttribute("data-item-id") === "i2"
  );
  retryOneBtn.trigger("click");
  assert.deepEqual(actions[2], { action: "retry-recipe-batch-item", payload: { batchRunId: "rb-ui-1", itemId: "i2" } });

  // Pause button while running
  const pauseBtn = descendants(container).find((el) => el.getAttribute("data-action") === "pause-recipe-batch");
  pauseBtn.trigger("click");
  assert.deepEqual(actions[3], { action: "pause-recipe-batch", payload: { batchRunId: "rb-ui-1" } });

  // In-flight cancel on i3 opens inline warning before sending confirmedMayHaveCharged=true
  const cancelGeneratingBtn = descendants(container).find(
    (el) => el.getAttribute("data-action") === "cancel-recipe-batch-item" && el.getAttribute("data-item-id") === "i3"
  );
  cancelGeneratingBtn.trigger("click");
  const confirmBox = descendants(container).find((el) => el.getAttribute("data-cancel-confirm-box") === "i3");
  assert.ok(confirmBox);
  assert.match(confirmBox.textContent, /上游可能已提交.*扣费/);

  const confirmCancelBtn = descendants(container).find(
    (el) => el.getAttribute("data-action") === "confirm-cancel-recipe-batch-item" && el.getAttribute("data-item-id") === "i3"
  );
  confirmCancelBtn.trigger("click");
  assert.deepEqual(actions[4], {
    action: "cancel-recipe-batch-item",
    payload: { batchRunId: "rb-ui-1", itemId: "i3", confirmedMayHaveCharged: true }
  });
});
