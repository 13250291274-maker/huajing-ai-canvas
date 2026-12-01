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
