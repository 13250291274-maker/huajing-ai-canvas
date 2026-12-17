"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { webcrypto } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const paletteUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/brandPalette.mjs")).href;
const recipeUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/creationRecipe.mjs")).href;
const plannerUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/recipeBatchPlanner.mjs")).href;
const batchSvcUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/services/recipeBatchService.mjs")).href;
const recipePanelUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/ui/recipePanel.mjs")).href;
const galleryPanelUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/ui/galleryPanel.mjs")).href;
const backupUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/storage/portableBackup.mjs")).href;

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this._text = "";
    this.className = "";
    this.value = "";
    this.type = "";
    this.checked = false;
    this.selected = false;
    this.disabled = false;
    this.files = [];
    this.rows = 0;
    this.placeholder = "";
    this.title = "";
    this.open = false;
    this.parentNode = null;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(listener);
  }
  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === "string") {
        const span = new FakeElement("span");
        span.textContent = node;
        span.parentNode = this;
        this.children.push(span);
      } else if (node) {
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }
  prepend(...nodes) {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i];
      if (node) {
        node.parentNode = this;
        this.children.unshift(node);
      }
    }
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() {}
  focus() {}
  contains() { return false; }
  querySelectorAll(selector) {
    const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector || "");
    if (!m) return [];
    return descendants(this).filter((el) => {
      const val = el.getAttribute(m[1]);
      return m[2] !== undefined ? val === m[2] : val !== null;
    });
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  async trigger(name, event = {}) {
    for (const listener of this.listeners.get(name) || []) await listener({ target: this, ...event });
  }
  get textContent() { return `${this._text}${this.children.map((c) => c.textContent).join("")}`; }
  set textContent(value) { this._text = String(value ?? ""); this.children = []; }
}

function makeFakeDocument() {
  const doc = new FakeElement("document");
  doc.createElement = (tag) => new FakeElement(tag);
  return doc;
}

function descendants(el) {
  const out = [];
  for (const child of el.children || []) {
    out.push(child, ...descendants(child));
  }
  return out;
}

function makeSolidStripeRgba(width, height, hexColors) {
  const bytes = new Uint8Array(width * height * 4);
  const rgbList = hexColors.map((hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16)
  ]);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const stripe = Math.min(rgbList.length - 1, Math.floor((x / width) * rgbList.length));
      const [r, g, b] = rgbList[stripe];
      const off = (y * width + x) * 4;
      bytes[off] = r;
      bytes[off + 1] = g;
      bytes[off + 2] = b;
      bytes[off + 3] = 255;
    }
  }
  return bytes;
}

async function digestBlob(blob) {
  const hash = await webcrypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

test("brandPalette extracts 5-8 dominant HEX colors locally from RGBA/Blob without AI", async () => {
  const bp = await import(paletteUrl);
  const inputColors = ["#D94E28", "#1A3B5D", "#F2C94C", "#27AE60", "#8E44AD", "#F7F4EF"];
  const w = 120;
  const h = 60;
  const rgba = makeSolidStripeRgba(w, h, inputColors);

  const direct = bp.extractPaletteFromRgba(rgba, w, h, { colorCount: 6 });
  assert.equal(direct.colors.length, 6);
  for (const expected of inputColors) {
    assert.ok(direct.colors.includes(expected), `expected extracted palette to include ${expected}`);
  }

  const fakeBlob = new Blob([Uint8Array.from([1, 2, 3, 4])], { type: "image/png" });
  const fromBlob = await bp.extractPaletteFromBlob(fakeBlob, {
    colorCount: 6,
    decodeImage: async () => ({ image: { ok: true }, width: w, height: h, close() {} }),
    createCanvas: (cw, ch) => ({
      width: cw,
      height: ch,
      getContext() {
        return {
          drawImage() {},
          getImageData: () => ({ data: rgba })
        };
      }
    })
  });
  assert.deepEqual(fromBlob.colors, direct.colors);
});

test("brandPalette respects red lines: unchecked sends verbatim prompt; checked freezes in recipe, batch, tags, and portableBackup", async () => {
  const bp = await import(paletteUrl);
  const recipeMod = await import(recipeUrl);
  const { planRecipeBatch } = await import(plannerUrl);
  const { createRecipeBatchService } = await import(batchSvcUrl);
  const backup = await import(backupUrl);

  const customRawPrompt = "极简玻璃精华瓶，柔和自然窗光，不要任何改动";
  const paletteColors = ["#D94E28", "#1A3B5D", "#F2C94C", "#27AE60", "#F7F4EF"];

  assert.equal(bp.normalizeBrandPalette({ sourceName: "C:\\temp\\brand.png" }).sourceName, "brand.png");

  // Unchecked: custom prompt without variables passes through character-for-character verbatim
  const uncheckedRecipe = recipeMod.validateCreationRecipe({
    recipeId: "recipe-unchecked",
    name: "无约束配方",
    generation: { promptTemplate: customRawPrompt },
    brandPalette: { enabled: false, colors: paletteColors, sourceName: "brand.png" }
  });
  assert.equal(uncheckedRecipe.brandPalette.enabled, false);
  assert.equal(uncheckedRecipe.brandPalette.sourceName, "brand.png");
  assert.equal(recipeMod.renderFinalRecipePrompt(uncheckedRecipe), customRawPrompt);

  const uncheckedPlan = planRecipeBatch({
    batchRunId: "rb-unchecked",
    recipe: uncheckedRecipe,
    items: [{ itemId: "i1", sourceName: "a.png", sourceAssetId: "asset-a" }]
  });
  assert.equal(uncheckedPlan.items[0].resolvedPrompt, customRawPrompt);
  assert.equal(uncheckedPlan.items[0].brandPalette, null);

  // Checked: appends palette text, freezes snapshot, emits result tag, and survives JSON + backup round-trip
  const checkedRecipe = recipeMod.validateCreationRecipe({
    recipeId: "recipe-checked",
    name: "品牌色板锁定配方",
    generation: { promptTemplate: customRawPrompt },
    brandPalette: { enabled: true, colors: paletteColors, sourceName: "brand-ref.png" }
  });
  const finalPrompt = recipeMod.renderFinalRecipePrompt(checkedRecipe);
  assert.ok(finalPrompt.startsWith(customRawPrompt));
  assert.ok(finalPrompt.includes("配色约束："));
  assert.ok(finalPrompt.includes("#D94E28"));

  // JSON export & import preserves brandPalette
  const exportedJson = recipeMod.exportCreationRecipeJson(checkedRecipe);
  const reimported = recipeMod.importCreationRecipeJson(exportedJson);
  assert.deepEqual(reimported.brandPalette, { enabled: true, colors: paletteColors, sourceName: "brand-ref.png" });

  // Batch service completion passes palette tag for resultTags
  const savedRecipes = new Map([[checkedRecipe.recipeId, checkedRecipe]]);
  const runs = new Map();
  const batchItems = new Map();
  const completedNotifications = [];
  const svc = createRecipeBatchService({
    recipeStore: {
      async saveCreationRecipe(r) { savedRecipes.set(r.recipeId, r); return r; },
      async getCreationRecipe(id) { return savedRecipes.get(id); },
      async listCreationRecipes() { return [...savedRecipes.values()]; },
      async createRecipeBatchRun(run, items) {
        runs.set(run.batchRunId, run);
        batchItems.set(run.batchRunId, items);
        return { batchRun: run, items };
      },
      async getRecipeBatchRun(id) { return runs.get(id); },
      async listRecipeBatchRuns() { return [...runs.values()]; },
      async updateRecipeBatchRun(id, patch) {
        const next = { ...runs.get(id), ...patch };
        runs.set(id, next);
        return next;
      },
      async listRecipeBatchItems(id) { return batchItems.get(id) || []; },
      async updateRecipeBatchItem(id, itemId, patch) {
        const list = batchItems.get(id);
        const idx = list.findIndex((i) => i.itemId === itemId);
        list[idx] = { ...list[idx], ...patch };
        return list[idx];
      }
    },
    submitProductGeneration: async () => ({ status: "completed", outputAssetIds: ["asset-palette"] }),
    onItemCompleted: async (evt) => completedNotifications.push(evt)
  });

  const created = await svc.createBatch({
    recipeId: checkedRecipe.recipeId,
    batchRunId: "rb-pal-1",
    items: [{ itemId: "item-1", sourceName: "serum.png", sourceAssetId: "asset-1" }]
  });
  await svc.startOrResumeBatch(created.batchRun.batchRunId);
  assert.equal(completedNotifications.length, 1);
  assert.ok(completedNotifications[0].extraTags.includes(bp.paletteTagForColors(paletteColors)));

  // Portable backup round-trip retains recipe brandPalette and batch snapshot
  const coreBlob = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const pkg = await backup.buildPortableBackupPackage({
    coreSnapshot: {
      recordFiles: [
        { path: "core/records/projects.json", records: [{ id: "project-1", graph: { nodes: [] } }] },
        { path: "core/records/assets.json", records: [{ id: "asset-1", createdAt: 1, blobRef: "core/assets/00000001.blob" }] },
        { path: "core/records/runs.json", records: [] },
        { path: "core/records/libraryItems.json", records: [] },
        { path: "core/records/settings.json", records: [] }
      ],
      assets: [{ assetId: "asset-1", path: "core/assets/00000001.blob", mimeType: "image/png", size: 3, sha256: await digestBlob(coreBlob), blob: coreBlob }],
      omittedSettings: []
    },
    workbenchRecords: {
      batches: [], batchItems: [], commandJournal: [], workflowTemplates: [], workflowTemplateRevisions: [],
      workflowRuns: [], savedFavorites: [], savedFavoriteBlobs: [], collections: [], collectionFavorites: [],
      resultTags: [], favoriteUses: [], refinementJobs: [], refinementTiles: [], refinementAssets: [],
      compositionAttempts: [], creativeProjects: [], creativeVersions: [], creativeAssets: [], creativeAssetBlobs: [],
      flowDefinitions: [], creativeRuns: [], creativeOperations: [], reviewDecisions: [], deliverySets: [],
      creationRecipes: [checkedRecipe],
      recipeBatchRuns: [runs.get("rb-pal-1")],
      recipeBatchItems: batchItems.get("rb-pal-1"),
      textLayers: []
    },
    workbenchAssets: [],
    featureSwitches: {
      workbench: true, batchPlanner: false, workflowRunner: true, assetLibrary: true, newExporter: false,
      refinementRunner: true, compositionEngine: true
    },
    digestBlob
  });
  const recipesJson = JSON.parse(await pkg.files.find((f) => f.path === "workbench/records/creationRecipes.json").blob.text());
  assert.deepEqual(recipesJson[0].brandPalette.colors, paletteColors);
  assert.equal(recipesJson[0].brandPalette.enabled, true);
});

test("recipePanel extracts palette, shows final prompt preview only when checked, and supports toggle rollback", async () => {
  const { createRecipePanel } = await import(recipePanelUrl);
  const doc = makeFakeDocument();
  const root = doc.createElement("div");
  const actions = [];
  const extracted = ["#D94E28", "#1A3B5D", "#F2C94C", "#27AE60", "#8E44AD"];
  const panel = createRecipePanel({
    document: doc,
    storage: { getItem: () => null, setItem() {} },
    extractPalette: async () => ({ colors: extracted, entries: extracted.map((hex) => ({ hex, ratio: 0.2 })) }),
    onAction: (action, payload) => actions.push({ action, payload })
  });

  panel.render(root, { creationRecipes: [], recipeBatches: [] });
  let els = descendants(root);
  const promptBox = els.find((el) => el.getAttribute("data-recipe-prompt") !== null);
  promptBox.value = "高级乳霜海报，极简背景";
  await promptBox.trigger("input");

  // Unchecked preview leaves prompt verbatim
  let finalPreview = descendants(root).find((el) => el.getAttribute("data-recipe-final-prompt-preview") !== null);
  assert.ok(finalPreview.textContent.includes("未勾选色板约束"));
  assert.ok(finalPreview.textContent.endsWith("高级乳霜海报，极简背景"));

  // Extract local palette from file
  const fileInput = descendants(root).find((el) => el.getAttribute("data-palette-file") !== null);
  fileInput.files = [{ name: "kv-ref.png" }];
  await fileInput.trigger("change");
  const extractBtn = descendants(root).find((el) => el.getAttribute("data-action") === "extract-brand-palette");
  await extractBtn.trigger("click");

  els = descendants(root);
  assert.equal(els.filter((el) => el.getAttribute("data-palette-swatch") !== null).length, 5);
  const copyBtn = els.find((el) => el.getAttribute("data-palette-copy") === "#D94E28");
  assert.ok(copyBtn);

  // Check palette constraint -> final prompt preview includes palette clause
  const check = els.find((el) => el.getAttribute("data-recipe-palette-enabled") !== null);
  check.checked = true;
  await check.trigger("change");

  finalPreview = descendants(root).find((el) => el.getAttribute("data-recipe-final-prompt-preview") !== null);
  assert.ok(finalPreview.textContent.includes("最终发送完整提示词预览（含色板约束）"));
  assert.ok(finalPreview.textContent.includes("配色约束："));
  assert.ok(finalPreview.textContent.includes("#D94E28"));

  const saveBtn = descendants(root).find((el) => el.getAttribute("data-action") === "save-creation-recipe");
  await saveBtn.trigger("click");
  const savedCall = actions.find((a) => a.action === "save-creation-recipe");
  assert.equal(savedCall.payload.brandPalette.enabled, true);
  assert.deepEqual(savedCall.payload.brandPalette.colors, extracted);

  // Feature toggle hides brand palette section cleanly
  const toggle = descendants(root).find((el) => el.getAttribute("data-brand-palette-toggle") !== null);
  toggle.checked = false;
  await toggle.trigger("change");
  assert.equal(descendants(root).some((el) => el.getAttribute("data-brand-palette-section") !== null), false);
});

test("galleryPanel image detail viewer shows palette when present and shows 无 when absent", async () => {
  const { createGalleryPanel } = await import(galleryPanelUrl);
  const doc = makeFakeDocument();
  const root = doc.createElement("div");
  const panel = createGalleryPanel({
    document: doc,
    onAction: async (action) => (action === "load-gallery-original" ? { blob: new Blob(["x"], { type: "image/png" }) } : { status: "ok" })
  });

  const itemWithPalette = {
    origin: "project-result",
    projectId: "p1",
    resultId: "r-with-pal",
    assetId: "a1",
    title: "有色板结果",
    type: "image",
    tags: ["色板:#D94E28,#1A3B5D,#F2C94C,#27AE60,#8E44AD"]
  };
  const itemWithoutPalette = {
    origin: "project-result",
    projectId: "p1",
    resultId: "r-no-pal",
    assetId: "a2",
    title: "无色板结果",
    type: "image",
    tags: []
  };

  panel.render(root, { galleryResults: [itemWithPalette, itemWithoutPalette], galleryFavorites: [] });
  const openButtons = descendants(root).filter((el) => el.getAttribute("data-gallery-open") !== null);
  assert.equal(openButtons.length, 2);

  // Open detail viewer on item with palette
  await openButtons[0].trigger("click");
  let viewerEls = descendants(root);
  const paletteBox = viewerEls.find((el) => el.getAttribute("data-gallery-palette") !== null);
  assert.ok(paletteBox);
  assert.ok(paletteBox.textContent.includes("仅供人工比对"));
  assert.equal(viewerEls.filter((el) => el.getAttribute("data-gallery-palette-swatch") !== null).length, 5);

  // Close and open detail viewer on item without palette
  const closeBtn = viewerEls.find((el) => el.getAttribute("data-gallery-close") !== null);
  await closeBtn.trigger("click");
  await openButtons[1].trigger("click");
  viewerEls = descendants(root);
  const emptyNotice = viewerEls.find((el) => el.getAttribute("data-gallery-palette-empty") === "true");
  assert.ok(emptyNotice);
  assert.equal(emptyNotice.textContent, "生成色板：无");
});
