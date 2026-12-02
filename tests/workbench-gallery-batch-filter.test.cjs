"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const galleryPanelPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "ui", "galleryPanel.mjs");
const collectionServicePath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "collectionService.mjs");

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.text = "";
    this.value = "";
    this.disabled = false;
    this.dataset = {};
  }
  set className(value) { this.class = value; }
  set type(value) { this.inputType = value; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  append(...children) {
    for (const c of children) {
      if (c && typeof c === "object") c.parentNode = this;
      this.children.push(c);
    }
  }
  prepend(...children) {
    for (const c of children) if (c && typeof c === "object") c.parentNode = this;
    this.children.unshift(...children);
  }
  replaceChildren(...children) {
    for (const c of children) if (c && typeof c === "object") c.parentNode = this;
    this.children = [...children];
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }
  querySelectorAll() { return []; }
  trigger(name) { return this.listeners.get(name)?.({ target: this }); }
  get textContent() { return this.text + this.children.map((child) => child.textContent || "").join(""); }
  set textContent(value) { this.text = String(value); this.children = []; }
}

const fakeDocument = { createElement: (tagName) => new FakeElement(tagName) };

function descendants(element) {
  return [element, ...element.children.flatMap(descendants)];
}

test("galleryPanel shows batch name (falling back to ID), parent lineage, and filters by batch key", async () => {
  const { createGalleryPanel } = await import(pathToFileURL(galleryPanelPath));
  const actions = [];
  const panel = createGalleryPanel({ document: fakeDocument, onAction: (action, payload) => actions.push({ action, payload }) });
  const container = new FakeElement("div");

  const data = {
    recipeBatches: [
      { batchRunId: "rbatch-A", name: "饼干主图批跑" },
      { batchRunId: "rbatch-B" }
    ],
    galleryResults: [
      { id: "res-1", resultId: "res-1", assetId: "a-1", projectId: "p-1", title: "饼干-1", type: "image", tags: ["批次:rbatch-A"], date: "2026-12-01" },
      { id: "res-2", resultId: "res-2", assetId: "a-2", projectId: "p-1", title: "奶瓶-1", type: "image", tags: ["批次:rbatch-B", "来源:res-1", "裂变:3:4 竖版"], date: "2026-12-01" }
    ],
    galleryFavorites: []
  };

  panel.render(container, data);
  assert.match(container.textContent, /饼干-1/);
  assert.match(container.textContent, /奶瓶-1/);
  // rbatch-A shows friendly batch name instead of ID; rbatch-B falls back to ID
  assert.match(container.textContent, /批次:饼干主图批跑/);
  assert.match(container.textContent, /批次:rbatch-B/);
  // Parent lineage shown on derived card
  assert.match(container.textContent, /裂变自 饼干-1 \(3:4 竖版\)/);

  const batchSelect = descendants(container).find((el) => el.getAttribute("data-gallery-batch-filter") !== null);
  assert.ok(batchSelect);
  assert.deepEqual(
    batchSelect.children.map((opt) => ({ value: opt.value, label: opt.textContent })),
    [
      { value: "all", label: "全部批次" },
      { value: "批次:rbatch-A", label: "批次:饼干主图批跑" },
      { value: "批次:rbatch-B", label: "批次:rbatch-B" }
    ]
  );

  batchSelect.value = "批次:rbatch-A";
  batchSelect.trigger("change");
  assert.match(container.textContent, /饼干-1/);
  assert.doesNotMatch(container.textContent, /奶瓶-1/);

  // Open size fission action from card
  const fissionBtn = descendants(container).find((el) => el.getAttribute("data-action") === "open-size-fission");
  assert.ok(fissionBtn);
  fissionBtn.trigger("click");
  assert.equal(actions[0].action, "open-size-fission");
  assert.equal(actions[0].payload.item.resultId, "res-1");
});

test("collectionService.setResultTags persists batch tags into existing resultTags store", async () => {
  const { createCollectionService } = await import(pathToFileURL(collectionServicePath));
  const storedTags = new Map();
  const store = {
    listBatchMetadata: async () => [],
    listResultTags: async (projectId) => storedTags.get(projectId) || [],
    setResultTags: async (projectId, resultId, tags) => {
      const list = storedTags.get(projectId) || [];
      const filtered = list.filter((e) => e.resultId !== resultId);
      filtered.push({ projectId, resultId, tags: [...tags] });
      storedTags.set(projectId, filtered);
      return tags;
    },
    listCollections: async () => [],
    listFavoriteMetadata: async () => [],
    findFavoritesByHash: async () => [],
    getFavorite: async () => null,
    loadFavoriteBlob: async () => null,
    createFavorite: async () => null,
    updateFavorite: async () => null,
    createCollection: async () => null,
    updateCollection: async () => null,
    reorderCollections: async () => null,
    moveFavoritesToCollection: async () => null,
    removeFavoritesFromCollection: async () => null,
    listFavoriteBlockers: async () => [],
    deleteFavorite: async () => null
  };
  const canvasReader = {
    listProjects: async () => [{ id: "proj-1" }],
    queryProject: async () => ({
      id: "proj-1",
      graph: { nodes: [{ id: "res-1", kind: "result", assetId: "a-1" }] }
    }),
    loadAsset: async () => null
  };

  const service = createCollectionService({ store, canvasReader });
  const saved = await service.setResultTags({ projectId: "proj-1", resultId: "res-1", tags: ["批次:rbatch-10"] });
  assert.deepEqual(saved, ["批次:rbatch-10"]);
  assert.deepEqual(storedTags.get("proj-1"), [{ projectId: "proj-1", resultId: "res-1", tags: ["批次:rbatch-10"] }]);
});
