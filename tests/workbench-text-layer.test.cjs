"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { webcrypto } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const textLayerDomainUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/textLayer.mjs")).href;
const compositeServiceUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/services/textLayerCompositeService.mjs")).href;
const recipeBatchServiceUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/services/recipeBatchService.mjs")).href;
const galleryPanelUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/ui/galleryPanel.mjs")).href;
const textLayerPanelUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/ui/textLayerPanel.mjs")).href;
const portableBackupUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/storage/portableBackup.mjs")).href;
const workbenchDbUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/storage/workbenchDb.mjs")).href;

function makePngWithDimensions(width, height) {
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0, 0, 0, 0, 0, 0, 0, 0,
    8, 6, 0, 0, 0, 0, 0, 0, 0,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
  ]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function readPngIhdrDimensions(bytes) {
  assert.equal(bytes[0], 0x89);
  assert.equal(bytes[1], 0x50);
  assert.equal(bytes[2], 0x4e);
  assert.equal(bytes[3], 0x47);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

async function digestBlob(blob) {
  const hash = await webcrypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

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
    this.rows = 0;
    this.placeholder = "";
    this.title = "";
    this.parentNode = null;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(listener);
  }
  removeEventListener(name, listener) {
    const list = this.listeners.get(name);
    if (!list) return;
    const idx = list.indexOf(listener);
    if (idx >= 0) list.splice(idx, 1);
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
  querySelectorAll() { return []; }
  trigger(name, event = {}) {
    for (const listener of this.listeners.get(name) || []) listener({ target: this, ...event });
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

test("textLayer domain normalizes typography/position/stroke/shadow and scales metrics accurately", async () => {
  const domain = await import(textLayerDomainUrl);
  const layer = domain.createTextLayer({
    projectId: "proj-1",
    baseOrigin: "project-result",
    baseResultId: "res-1",
    baseAssetId: "asset-1",
    text: "春季新品\n限时特惠",
    fontFamily: "PingFang SC",
    fontSize: 120,
    fontWeight: "bold",
    color: "#FFE100",
    align: "right",
    stroke: { enabled: true, color: "#222222", width: 8 },
    shadow: { enabled: true, color: "rgba(0,0,0,0.6)", blur: 16, offsetX: 4, offsetY: 8 },
    x: 0.2,
    y: 0.25,
    width: 0.6,
    height: 0.3
  });

  assert.equal(layer.targetKey, "project:proj-1:result:res-1");
  assert.equal(layer.fontFamily, "PingFang SC");
  assert.equal(layer.stroke.width, 8);
  assert.equal(layer.shadow.blur, 16);

  // Preview 480x320 (0.2x scale of 2400x1600) vs full export 2400x1600 (1.0x scale)
  const preview = domain.computeTextRenderMetrics(layer, {
    baseWidth: 2400, baseHeight: 1600, renderWidth: 480, renderHeight: 320
  });
  const exportMetrics = domain.computeTextRenderMetrics(layer, {
    baseWidth: 2400, baseHeight: 1600, renderWidth: 2400, renderHeight: 1600
  });
  assert.equal(preview.scale, 0.2);
  assert.equal(preview.fontSizePx, 24);
  assert.equal(preview.boxX, 96);
  assert.equal(preview.boxY, 80);
  assert.equal(exportMetrics.scale, 1);
  assert.equal(exportMetrics.fontSizePx, 120);
  assert.equal(exportMetrics.boxX, 480);
  assert.equal(exportMetrics.boxY, 400);
  assert.equal(exportMetrics.boxWidth, 1440);
  assert.equal(exportMetrics.strokeWidthPx, 8);
});

test("textLayerCompositeService exports at original base PNG resolution (verified via PNG IHDR) and keeps old versions when copy changes", async () => {
  const domain = await import(textLayerDomainUrl);
  const { createTextLayerCompositeService } = await import(compositeServiceUrl);
  const { createGalleryPanel } = await import(galleryPanelUrl);

  const originalBytes = makePngWithDimensions(2400, 1600);
  const originalBlob = new Blob([originalBytes], { type: "image/png" });
  const favorites = [];
  const favoriteBlobs = new Map();
  const canvasSizes = [];
  const drawCommands = [];
  let seq = 0;

  const store = {
    async createFavorite(record, blob) {
      favorites.push(structuredClone(record));
      favoriteBlobs.set(record.id, blob);
      return record;
    },
    async loadFavoriteBlob(id) {
      return favoriteBlobs.get(id);
    }
  };

  const service = createTextLayerCompositeService({
    store,
    readOriginal: async () => originalBlob,
    decodeImage: async (blob) => {
      const dims = readPngIhdrDimensions(new Uint8Array(await blob.arrayBuffer()));
      return { image: { kind: "decoded" }, width: dims.width, height: dims.height, close() {} };
    },
    createCanvas: (width, height) => {
      canvasSizes.push({ width, height });
      return {
        width,
        height,
        getContext() {
          return {
            font: "",
            textBaseline: "top",
            textAlign: "left",
            fillStyle: "#000",
            strokeStyle: "#000",
            lineWidth: 1,
            lineJoin: "round",
            shadowColor: "transparent",
            shadowBlur: 0,
            shadowOffsetX: 0,
            shadowOffsetY: 0,
            save() {},
            restore() {},
            measureText(str) { return { width: str.length * 40 }; },
            drawImage(img, x, y, w, h) { drawCommands.push({ op: "drawImage", w, h }); },
            strokeText(text, x, y, maxW) { drawCommands.push({ op: "strokeText", text, x, y, maxW, font: this.font, lineWidth: this.lineWidth }); },
            fillText(text, x, y, maxW) { drawCommands.push({ op: "fillText", text, x, y, maxW, font: this.font }); }
          };
        }
      };
    },
    canvasToBlob: async (canvas) => new Blob([makePngWithDimensions(canvas.width, canvas.height)], { type: "image/png" }),
    uuid: () => `u${++seq}`,
    now: () => 1700000000000 + seq,
    digest: digestBlob
  });

  const baseItem = {
    origin: "project-result",
    projectId: "proj-main",
    resultId: "res-hero-1",
    assetId: "asset-hero-1",
    title: "精华液主图底图"
  };

  const dims = await service.readBaseDimensions(baseItem);
  assert.deepEqual(dims, { width: 2400, height: 1600 });

  const baseLayer = domain.createTextLayer({
    projectId: "proj-main",
    baseOrigin: "project-result",
    baseResultId: "res-hero-1",
    baseAssetId: "asset-hero-1",
    baseName: "精华液主图底图",
    text: "首发预售 立减50",
    fontFamily: "Microsoft YaHei",
    fontSize: 96,
    color: "#FFFFFF",
    align: "center",
    stroke: { enabled: true, color: "#000000", width: 6 },
    shadow: { enabled: true, color: "rgba(0,0,0,0.5)", blur: 10, offsetX: 0, offsetY: 4 },
    x: 0.1,
    y: 0.1,
    width: 0.8,
    height: 0.25
  });

  const firstExport = await service.exportCompositeToGallery({
    projectId: "proj-main",
    baseItem,
    layers: [baseLayer]
  });
  const secondLayer = { ...baseLayer, text: "周年盛典 买一送一" };
  const secondExport = await service.exportCompositeToGallery({
    projectId: "proj-main",
    baseItem,
    layers: [secondLayer]
  });

  // Verify canvas and PNG IHDR binary dimensions strictly match 2400x1600 (NOT screen preview size)
  assert.deepEqual(canvasSizes, [{ width: 2400, height: 1600 }, { width: 2400, height: 1600 }]);
  const firstIhdr = readPngIhdrDimensions(new Uint8Array(await favoriteBlobs.get(firstExport.favorite.id).arrayBuffer()));
  const secondIhdr = readPngIhdrDimensions(new Uint8Array(await favoriteBlobs.get(secondExport.favorite.id).arrayBuffer()));
  assert.deepEqual(firstIhdr, { width: 2400, height: 1600 });
  assert.deepEqual(secondIhdr, { width: 2400, height: 1600 });
  assert.ok(drawCommands.some((c) => c.op === "fillText" && c.text === "首发预售 立减50" && c.font.includes("96px")));
  assert.ok(drawCommands.some((c) => c.op === "fillText" && c.text === "周年盛典 买一送一" && c.font.includes("96px")));

  // Both versions kept in gallery, distinct copyGroupIds, shared parentResultId & 来源 tag
  assert.equal(favorites.length, 2);
  assert.notEqual(firstExport.favorite.id, secondExport.favorite.id);
  assert.notEqual(firstExport.copyGroupId, secondExport.copyGroupId);
  assert.equal(favorites[0].parentResultId, "res-hero-1");
  assert.equal(favorites[1].parentResultId, "res-hero-1");
  assert.ok(favorites[0].tags.includes("来源:res-hero-1"));
  assert.ok(favorites[1].tags.includes("来源:res-hero-1"));
  assert.ok(favorites[0].tags.includes("文字合成"));
  assert.ok(favorites[1].tags.includes(`文案组:${secondExport.copyGroupId}`));

  // Render in galleryPanel: verify shared lineage display & hidden AI feed buttons
  const doc = makeFakeDocument();
  const root = doc.createElement("div");
  const panel = createGalleryPanel({ document: doc });
  panel.render(root, {
    galleryResults: [{
      origin: "project-result",
      projectId: "proj-main",
      resultId: "res-hero-1",
      assetId: "asset-hero-1",
      title: "精华液主图底图",
      type: "image",
      width: 2400,
      height: 1600
    }],
    galleryFavorites: favorites.map((fav) => ({ ...fav, origin: "favorite", thumbUrl: "blob:ok" }))
  });
  const els = descendants(root);
  const lineageNodes = els.filter((el) => el.getAttribute("data-gallery-parent-lineage"));
  assert.equal(lineageNodes.length, 2);
  assert.ok(lineageNodes.every((n) => n.textContent.includes("文案合成自 精华液主图底图")));
  assert.ok(lineageNodes.every((n) => n.textContent.includes("2400 × 1600 px")));
  assert.equal(els.filter((el) => el.getAttribute("data-text-composite-badge") === "true").length, 2);
  // Base item gets "添加文字层" + AI buttons, composites get 0 AI buttons ("作为参考图" / "作为精修原图" / "尺寸裂变")
  assert.equal(els.filter((el) => el.getAttribute("data-action") === "open-text-layer-editor").length, 1);
  assert.equal(els.filter((el) => el.getAttribute("data-action") === "send-gallery-to-canvas").length, 1);
  assert.equal(els.filter((el) => el.getAttribute("data-action") === "refine-favorite-item").length, 0);
  assert.equal(els.filter((el) => el.getAttribute("data-action") === "open-size-fission").length, 1);
});

test("hard boundary: AI services reject text composite inputs and strip textLayers from AI payloads", async () => {
  const domain = await import(textLayerDomainUrl);
  const { createRecipeBatchService } = await import(recipeBatchServiceUrl);

  const compositeItem = {
    id: "textcomp_1",
    assetId: "textcomp_1",
    kind: "text-composite",
    isTextComposite: true,
    tags: ["来源:res-1", "文字合成", "文案组:copy_1"]
  };
  assert.throws(() => domain.assertNotTextCompositeForAI(compositeItem), /不能作为 AI/);

  const sanitized = domain.stripTextLayersFromAiPayload({
    prompt: "干净提示词",
    textLayers: [{ text: "禁止拼进提示词的促销文案" }],
    nested: { textLayerIds: ["l1"], keep: 1 }
  });
  assert.equal(sanitized.prompt, "干净提示词");
  assert.equal(sanitized.textLayers, undefined);
  assert.equal(sanitized.nested.textLayerIds, undefined);
  assert.equal(sanitized.nested.keep, 1);

  const recipeStore = {
    async saveCreationRecipe(r) { return r; },
    async getCreationRecipe(id) {
      return {
        recipeId: id,
        name: "测试配方",
        category: "通用",
        generation: { promptTemplate: "主图 {{产品名}}", aspectRatio: "1:1", aspectRatioEnabled: false, referenceStrength: 0.7 },
        refinement: { enabled: false },
        composition: {},
        exportPolicy: {}
      };
    },
    async listCreationRecipes() { return []; },
    async createRecipeBatchRun(run, items) { return { batchRun: run, items }; },
    async listRecipeBatchRuns() { return []; }
  };
  const batchSvc = createRecipeBatchService({ recipeStore });
  await assert.rejects(
    batchSvc.createBatch({ recipeId: "r-1", items: [compositeItem] }),
    /不能作为 AI/
  );
  await assert.rejects(
    batchSvc.createSizeFissionBatch({ source: compositeItem, specs: ["1:1"], fillMode: "ai-outpaint" }),
    /不能作为 AI/
  );
});

test("textLayer persists in workbenchDb v8, round-trips in portableBackup v4, and feature toggle disables editor", async () => {
  const domain = await import(textLayerDomainUrl);
  const backup = await import(portableBackupUrl);
  const { createTextLayerPanel } = await import(textLayerPanelUrl);
  const { createGalleryPanel } = await import(galleryPanelUrl);
  await import(workbenchDbUrl);

  // Portable backup v4 round-trips textLayers & standalone text-composite savedFavorites
  const textLayer = domain.createTextLayer({
    layerId: "tlayer-persist-1",
    projectId: "project-1",
    baseOrigin: "project-result",
    baseResultId: "res-1",
    baseAssetId: "asset-1",
    text: "备份保留文案",
    x: 0.15,
    y: 0.2,
    width: 0.7,
    height: 0.2
  });
  const compositeBlob = new Blob([makePngWithDimensions(2400, 1600)], { type: "image/png" });
  const compositeSha = await digestBlob(compositeBlob);
  const coreBlob = new Blob([Uint8Array.from([1, 2, 3])], { type: "image/png" });
  const coreSha = await digestBlob(coreBlob);

  const pkg = await backup.buildPortableBackupPackage({
    coreSnapshot: {
      recordFiles: [
        { path: "core/records/projects.json", records: [{ id: "project-1", graph: { nodes: [] } }] },
        { path: "core/records/assets.json", records: [{ id: "asset-1", createdAt: 1, blobRef: "core/assets/00000001.blob" }] },
        { path: "core/records/runs.json", records: [] },
        { path: "core/records/libraryItems.json", records: [] },
        { path: "core/records/settings.json", records: [] }
      ],
      assets: [{ assetId: "asset-1", path: "core/assets/00000001.blob", mimeType: "image/png", size: coreBlob.size, sha256: coreSha, blob: coreBlob }],
      omittedSettings: []
    },
    workbenchRecords: {
      batches: [], batchItems: [], commandJournal: [], workflowTemplates: [], workflowTemplateRevisions: [],
      workflowRuns: [],
      savedFavorites: [{
        id: "textcomp_1",
        assetId: "textcomp_1",
        name: "合成版1",
        type: "image",
        kind: "text-composite",
        isTextComposite: true,
        mimeType: "image/png",
        size: compositeBlob.size,
        sha256: compositeSha,
        parentResultId: "res-1",
        parentAssetId: "asset-1",
        copyGroupId: "copy_1",
        sourceRefs: [{ kind: "text-composite", projectId: "project-1", copyGroupId: "copy_1", savedAt: 10 }],
        tags: ["来源:res-1", "文字合成", "文案组:copy_1"],
        savedAt: 10,
        updatedAt: 10
      }],
      savedFavoriteBlobs: [{ id: "textcomp_1" }],
      collections: [], collectionFavorites: [], resultTags: [], favoriteUses: [],
      refinementJobs: [], refinementTiles: [], refinementAssets: [], compositionAttempts: [],
      creativeProjects: [], creativeVersions: [], creativeAssets: [], creativeAssetBlobs: [],
      flowDefinitions: [], creativeRuns: [], creativeOperations: [], reviewDecisions: [], deliverySets: [],
      creationRecipes: [], recipeBatchRuns: [], recipeBatchItems: [],
      textLayers: [textLayer]
    },
    workbenchAssets: [{ assetId: "textcomp_1", mimeType: "image/png", size: compositeBlob.size, blob: compositeBlob }],
    featureSwitches: {
      workbench: true, batchPlanner: false, workflowRunner: true, assetLibrary: true, newExporter: false,
      refinementRunner: true, compositionEngine: true
    },
    digestBlob
  });

  assert.equal(pkg.manifest.formatVersion, 4);
  assert.equal(pkg.manifest.databases.workbench.nativeVersion, 8);
  assert.equal(pkg.manifest.databases.workbench.stores.textLayers, 1);
  const layersFile = pkg.files.find((f) => f.path === "workbench/records/textLayers.json");
  assert.equal(JSON.parse(await layersFile.blob.text())[0].text, "备份保留文案");

  // Backward compatibility: v3 (nativeVersion 7) manifest without textLayers still validates cleanly
  const v3Manifest = structuredClone(pkg.manifest);
  v3Manifest.formatVersion = 3;
  v3Manifest.databases.workbench.nativeVersion = 7;
  delete v3Manifest.databases.workbench.stores.textLayers;
  v3Manifest.files = v3Manifest.files.filter((f) => f.store !== "textLayers");
  v3Manifest.totalBytes = v3Manifest.files.reduce((sum, f) => sum + f.size, 0);
  assert.equal(backup.validatePortableBackupManifest(v3Manifest), true);

  // Feature toggle disables editor cleanly
  const doc = makeFakeDocument();
  const storageMap = new Map();
  const storage = { getItem: (k) => storageMap.get(k) ?? null, setItem: (k, v) => storageMap.set(k, v) };
  const actions = [];
  const editor = createTextLayerPanel({ document: doc, storage, onAction: (a, p) => actions.push({ a, p }) });
  const container = doc.createElement("div");
  editor.render(container, {
    currentProjectId: "project-1",
    galleryResults: [{ origin: "project-result", projectId: "project-1", resultId: "res-1", assetId: "asset-1", title: "底图", width: 1080, height: 1080 }],
    textLayers: [textLayer]
  });
  const toggle = descendants(container).find((el) => el.getAttribute("data-text-layer-toggle") === "true");
  assert.ok(toggle);
  assert.ok(descendants(container).some((el) => el.getAttribute("data-text-stage") === "true"));

  toggle.checked = false;
  toggle.trigger("change");
  assert.equal(actions.some((entry) => entry.a === "toggle-text-layers" && entry.p.enabled === false), true);
  assert.equal(descendants(container).some((el) => el.getAttribute("data-text-stage") === "true"), false);

  const gRoot = doc.createElement("div");
  const gPanel = createGalleryPanel({ document: doc });
  gPanel.render(gRoot, {
    textLayersEnabled: false,
    galleryResults: [{ origin: "project-result", projectId: "project-1", resultId: "res-1", assetId: "asset-1", title: "底图" }],
    galleryFavorites: []
  });
  assert.equal(descendants(gRoot).some((el) => el.getAttribute("data-action") === "open-text-layer-editor"), false);
});
