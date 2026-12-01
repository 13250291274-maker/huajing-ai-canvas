const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/ui/refinementPanel.mjs");

class FakeElement {
  constructor(ownerDocument, tagName = "div") {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.dataset = {};
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.files = [];
    this.textContent = "";
  }

  append(...nodes) {
    for (const node of nodes) {
      node?.remove?.();
      if (!node || typeof node !== "object") continue;
      node.parentElement = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes) {
    this.children.forEach((child) => { child.parentElement = null; });
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name.startsWith("data-")) {
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
    }
  }

  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }

  addEventListener(type, callback) {
    const callbacks = this.listeners.get(type) || [];
    callbacks.push(callback);
    this.listeners.set(type, callbacks);
  }

  dispatchEvent(event) {
    event.target ||= this;
    return (this.listeners.get(event.type) || []).map((callback) => callback(event));
  }

  async click() {
    await Promise.all(this.dispatchEvent({ type: "click", target: this }).map((value) => Promise.resolve(value)));
  }

  matches(selector) {
    const tag = selector.match(/^[a-z]+$/i);
    if (tag) return this.tagName === tag[0].toUpperCase();
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (!attr) return false;
    return this.attributes.has(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(this, tagName); }
  createElementNS(_namespace, tagName) { return new FakeElement(this, tagName); }
}

async function createPanel(options = {}) {
  const { createRefinementPanel } = await import(pathToFileURL(modulePath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const actions = [];
  const statuses = [];
  const { onAction: actionHandler, ...panelOptions } = options;
  const panel = createRefinementPanel({
    document,
    onAction: (action, payload) => {
      actions.push({ action, payload });
      return actionHandler?.(action, payload);
    },
    onStatus: (message) => statuses.push(message),
    ...panelOptions
  });
  return { document, container, actions, statuses, panel };
}

function sourceAsset({ assetId = "asset-source", width = 4097, height = 3073, name = "source.png" } = {}) {
  return {
    assetId,
    projectId: "project-source",
    name,
    label: "来源素材",
    blob: new Blob(["source-image"], { type: "image/png" }),
    width,
    height
  };
}

test("create action carries a verbatim prompt and selected row-major grid IDs", async () => {
  const { container, actions, panel } = await createPanel();
  const prompt = "  keep spaces and\nline breaks  ";
  panel.render(container, { sourceAssets: [sourceAsset()] });
  container.querySelector('[data-refinement-prompt]').value = prompt;
  container.querySelector('[data-refinement-prompt]').dispatchEvent({ type: "input" });
  container.querySelector('[data-refinement-rows]').value = "2";
  container.querySelector('[data-refinement-cols]').value = "3";
  container.querySelector('[data-refinement-overlap]').value = "7";
  container.querySelector('[data-refinement-rows]').dispatchEvent({ type: "input" });
  container.querySelector('[data-refinement-cols]').dispatchEvent({ type: "input" });
  container.querySelector('[data-refinement-overlap]').dispatchEvent({ type: "input" });
  const centerTile = container.querySelector('[data-tile-select="r2c2"]');
  centerTile.checked = false;
  centerTile.dispatchEvent({ type: "change" });
  panel.render(container, { sourceAssets: [sourceAsset()], jobs: [] });
  assert.equal(container.querySelector('[data-refinement-prompt]').value, prompt, "form drafts survive data refresh");
  await container.querySelector('[data-action="create-refinement-job"]').click();

  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "create-refinement-job");
  assert.deepEqual(actions[0].payload, {
    sourceBlob: actions[0].payload.sourceBlob,
    sourceRef: { projectId: "project-source", assetId: "asset-source" },
    sourceName: "source.png",
    sourceWidth: 4097,
    sourceHeight: 3073,
    rows: 2,
    cols: 3,
    overlap: 7,
    prompt,
    selectedTileIds: ["r1c1", "r1c2", "r1c3", "r2c1", "r2c3"]
  });
  assert.equal(actions[0].payload.sourceBlob instanceof Blob, true);
});

test("tile preview uses exact core and expanded coordinates without per-tile prompts", async () => {
  const { container, panel } = await createPanel();
  panel.render(container, { sourceAssets: [sourceAsset()] });
  container.querySelector('[data-refinement-cols]').value = "3";
  container.querySelector('[data-refinement-cols]').dispatchEvent({ type: "input" });
  container.querySelector('[data-refinement-overlap]').value = "7";
  container.querySelector('[data-refinement-overlap]').dispatchEvent({ type: "input" });

  const grid = container.querySelector("[data-refinement-grid]");
  assert.equal(grid.getAttribute("viewBox"), "0 0 4097 3073");
  const core = container.querySelector('[data-tile-core="r2c2"]');
  assert.deepEqual(["x", "y", "width", "height"].map((key) => core.getAttribute(key)), ["1365", "1536", "1366", "1537"]);
  const expanded = container.querySelector('[data-tile-expanded="r2c2"]');
  assert.deepEqual(["x", "y", "width", "height"].map((key) => expanded.getAttribute(key)), ["1358", "1529", "1380", "1544"]);
  assert.equal(container.querySelector('[data-tile-prompt]'), null);
});

test("selection mode draws on source pixels and submits the exact mask with the raw prompt", async () => {
  const prompt = "  按原文发送\n不要增加预审  ";
  const { container, actions, panel } = await createPanel({
    encodeMask: async (alphaMask) => new Blob([alphaMask], { type: "image/png" }),
    getSelectionBoundingClientRect: () => ({ left: 0, top: 0, width: 4, height: 4 })
  });
  const source = sourceAsset({ width: 4, height: 4 });
  panel.render(container, { sourceAssets: [source] });
  const mode = container.querySelector("[data-refinement-mode]");
  mode.value = "selection";
  mode.dispatchEvent({ type: "change" });

  const rectangle = container.querySelector('[data-selection-tool="rectangle"]');
  rectangle.click();
  const surface = container.querySelector("[data-selection-surface]");
  surface.dispatchEvent({ type: "pointerdown", button: 0, clientX: 0.1, clientY: 0.1, pointerId: 1 });
  surface.dispatchEvent({ type: "pointerup", button: 0, clientX: 1.1, clientY: 1.1, pointerId: 1 });
  container.querySelector('[data-refinement-prompt]').value = prompt;
  container.querySelector('[data-refinement-prompt]').dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="create-selection-refinement-job"]').click();

  const payload = actions[0].payload;
  const expectedMask = new Uint8Array(16);
  expectedMask[0] = expectedMask[1] = expectedMask[4] = expectedMask[5] = 255;
  assert.equal(actions[0].action, "create-selection-refinement-job");
  assert.deepEqual([...payload.alphaMask], [...expectedMask]);
  assert.equal(payload.contextPixels, 128);
  assert.equal(payload.prompt, prompt);
  assert.equal(payload.sourceBlob, source.blob);
});

test("job actions, candidate/original selection, and composition controls use their exact payloads", async () => {
  const { container, actions, panel } = await createPanel();
  const job = {
    jobId: "job-a",
    status: "paused",
    sourceName: "source.png",
    rows: 1,
    cols: 1
  };
  const tile = {
    jobId: "job-a", tileId: "r1c1", status: "failed", selectedForRun: true,
    candidates: [{ assetId: "candidate-a", title: "版本 A", sha256: "a".repeat(64) }],
    selection: { candidateAssetId: null, keepOriginal: false }
  };
  const data = {
    refinementJobs: [job],
    currentRefinementJobId: "job-a",
    refinementJob: job,
    refinementTiles: [tile]
  };
  panel.render(container, data);
  await container.querySelector('[data-action="select-refinement-job"]').click();
  await container.querySelector('[data-action="resume-refinement-job"]').click();
  await container.querySelector('[data-action="restore-refinements"]').click();
  await container.querySelector('[data-action="retry-refinement-tile"]').click();
  const candidate = container.querySelector('[data-candidate-select="r1c1"]');
  candidate.value = "candidate-a";
  candidate.dispatchEvent({ type: "change" });
  assert.equal(actions.at(-1).action, "load-refinement-candidate-preview");
  assert.deepEqual(actions.at(-1).payload, { jobId: "job-a", tileId: "r1c1", assetId: "candidate-a" });
  assert.equal(container.querySelector('[data-action="select-refinement-candidate"]'), null, "candidate cannot be selected before its preview loads");
  panel.render(container, {
    ...data,
    candidatePreview: { jobId: "job-a", tileId: "r1c1", assetId: "candidate-a", blob: new Blob(["candidate-image"], { type: "image/png" }) }
  });
  assert.match(container.querySelector('[data-candidate-preview="r1c1"]').getAttribute("src"), /^blob:/);
  await container.querySelector('[data-action="select-refinement-candidate"]').click();
  const keepOriginal = container.querySelector('[data-keep-original="r1c1"]');
  keepOriginal.checked = true;
  keepOriginal.dispatchEvent({ type: "change" });
  const mode = container.querySelector('[data-composition-mode]');
  mode.value = "context";
  mode.dispatchEvent({ type: "change" });
  const feather = container.querySelector('[data-composition-feather]');
  feather.value = "18";
  feather.dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="preview-refinement-composition"]').click();

  const composed = {
    ...data,
    compositionPreview: {
      compositionId: "composition-a", blob: new Blob(["composition-image"], { type: "image/png" }), mode: "context", featherWidth: 18
    }
  };
  panel.render(container, composed);
  assert.match(container.querySelector('[data-composition-preview]').getAttribute("src"), /^blob:/);
  await container.querySelector('[data-action="save-refinement-composition"]').click();

  assert.deepEqual(actions, [
    { action: "select-refinement-job", payload: { jobId: "job-a" } },
    { action: "resume-refinement-job", payload: { jobId: "job-a" } },
    { action: "restore-refinements", payload: { jobId: "job-a" } },
    { action: "retry-refinement-tile", payload: { jobId: "job-a", tileId: "r1c1" } },
    { action: "load-refinement-candidate-preview", payload: { jobId: "job-a", tileId: "r1c1", assetId: "candidate-a" } },
    { action: "select-refinement-candidate", payload: { jobId: "job-a", tileId: "r1c1", assetId: "candidate-a" } },
    { action: "keep-refinement-original", payload: { jobId: "job-a", tileId: "r1c1", enabled: true } },
    { action: "preview-refinement-composition", payload: { jobId: "job-a", mode: "context", featherWidth: 18 } },
    { action: "save-refinement-composition", payload: { jobId: "job-a", compositionId: "composition-a" } }
  ]);
});

test("pause control is shown for a running job", async () => {
  const { container, actions, panel } = await createPanel();
  panel.render(container, { jobs: [{ jobId: "job-running", status: "running", tiles: [] }], selectedJobId: "job-running" });
  await container.querySelector('[data-action="pause-refinement-job"]').click();
  assert.deepEqual(actions, [{ action: "pause-refinement-job", payload: { jobId: "job-running" } }]);
});

test("selection jobs use the saved alpha mask and can resume an interrupted composition", async () => {
  const { container, actions, panel } = await createPanel();
  const job = { jobId: "job-selection", kind: "selection", status: "completed", rows: 1, cols: 1 };
  panel.render(container, {
    jobs: [job],
    currentRefinementJobId: job.jobId,
    refinementJob: job,
    refinementTiles: [],
    compositionRecovery: { compositionId: "composition-recover", status: "failed" }
  });
  assert.equal(container.querySelector("[data-composition-mode]"), null);
  assert.equal(container.querySelector("[data-composition-feather]"), null);
  assert.equal(container.querySelector('[data-action="resume-selection-refinement-composition"]').textContent, "恢复选区合成");
  await container.querySelector('[data-action="resume-selection-refinement-composition"]').click();
  assert.deepEqual(actions, [{
    action: "resume-selection-refinement-composition",
    payload: { jobId: job.jobId, compositionId: "composition-recover" }
  }]);
});

test("refinement jobs and favorite sources expose bounded page controls", async () => {
  const { container, actions, panel } = await createPanel();
  const job = { jobId: "job-page", status: "paused", sourceName: "source.png", rows: 1, cols: 1 };
  panel.render(container, {
    refinementJobs: [job],
    currentRefinementJobId: job.jobId,
    refinementJob: job,
    refinementJobPage: { items: [job], total: 51, offset: 50, limit: 50, nextOffset: null },
    sourceAssets: [{ id: "favorite-page", name: "source.png", mimeType: "image/png" }],
    refinementFavoritePage: { items: [], total: 51, offset: 0, limit: 50, nextOffset: 50 }
  });

  const jobPrevious = container.querySelectorAll('[data-action="load-refinement-job-page"]')
    .find((button) => button.getAttribute("data-offset") === "0");
  const favoriteNext = container.querySelectorAll('[data-action="load-refinement-favorite-page"]')
    .find((button) => button.getAttribute("data-offset") === "50");
  await jobPrevious.click();
  await favoriteNext.click();

  assert.deepEqual(actions, [
    { action: "load-refinement-job-page", payload: { offset: 0 } },
    { action: "load-refinement-favorite-page", payload: { offset: 50 } }
  ]);
});

test("file input reads image dimensions and closes its bitmap", async () => {
  const prior = globalThis.createImageBitmap;
  let closeCount = 0;
  globalThis.createImageBitmap = async () => ({ width: 640, height: 480, close() { closeCount += 1; } });
  try {
    const { container, actions, panel } = await createPanel();
    panel.render(container, {});
    const file = new Blob(["file-bytes"], { type: "image/png" });
    Object.defineProperty(file, "name", { value: "upload.png" });
    const input = container.querySelector("[data-refinement-file]");
    input.files = [file];
    await Promise.all(input.dispatchEvent({ type: "change" }));
    assert.equal(closeCount, 1);
    await container.querySelector('[data-action="create-refinement-job"]').click();
    assert.equal(actions[0].payload.sourceWidth, 640);
    assert.equal(actions[0].payload.sourceHeight, 480);
    assert.equal(actions[0].payload.sourceName, "upload.png");
  } finally {
    if (prior === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = prior;
  }
});

test("source dimension failures block creation and report a readable status", async () => {
  const { container, actions, statuses, panel } = await createPanel({ getImageSize: async () => { throw new Error("尺寸读取失败"); } });
  panel.render(container, {});
  const file = new Blob(["broken-file"], { type: "image/png" });
  Object.defineProperty(file, "name", { value: "broken.png" });
  const input = container.querySelector("[data-refinement-file]");
  input.files = [file];
  await Promise.all(input.dispatchEvent({ type: "change" }));
  assert.equal(container.querySelector('[data-action="create-refinement-job"]').disabled, true);
  await container.querySelector('[data-action="create-refinement-job"]').click();
  assert.equal(actions.length, 0);
  assert.match(statuses.at(-1), /尺寸读取失败/);
});

test("preparing and ready jobs expose preparation recovery and explicit start actions", async () => {
  const { container, actions, panel } = await createPanel();
  panel.render(container, { jobs: [{ jobId: "job-preparing", status: "preparing", tiles: [] }], selectedJobId: "job-preparing" });
  await container.querySelector('[data-action="resume-refinement-preparation"]').click();
  panel.render(container, { jobs: [{ jobId: "job-ready", status: "ready", tiles: [] }], selectedJobId: "job-ready" });
  await container.querySelector('[data-action="start-refinement-job"]').click();
  assert.deepEqual(actions, [
    { action: "resume-refinement-preparation", payload: { jobId: "job-preparing" } },
    { action: "start-refinement-job", payload: { jobId: "job-ready" } }
  ]);
});

test("saved favorite inputs load only when selected and retain their verified source reference", async () => {
  const blob = new Blob(["favorite-image"], { type: "image/png" });
  const { container, actions, panel } = await createPanel({
    getImageSize: async () => ({ width: 800, height: 600 }),
    onAction: async (action, payload) => action === "load-refinement-source"
      ? { favoriteId: payload.favoriteId, blob, name: "独立收藏.png", sourceRef: { favoriteId: payload.favoriteId, sha256: "b".repeat(64) } }
      : undefined
  });
  panel.render(container, { sourceAssets: [{
    id: "favorite-a", name: "独立收藏.png", mimeType: "image/png", size: blob.size, sha256: "b".repeat(64)
  }] });

  const source = container.querySelector("[data-refinement-source]");
  source.value = "favorite-a";
  await Promise.all(source.dispatchEvent({ type: "change" }));
  assert.deepEqual(actions[0], { action: "load-refinement-source", payload: { favoriteId: "favorite-a" } });
  assert.equal(container.querySelector('[data-action="create-refinement-job"]').disabled, false);
  await container.querySelector('[data-action="create-refinement-job"]').click();
  assert.equal(actions[1].action, "create-refinement-job");
  assert.equal(actions[1].payload.sourceBlob, blob);
  assert.deepEqual(actions[1].payload.sourceRef, { favoriteId: "favorite-a", sha256: "b".repeat(64) });
});

test("selected favorite source remains available when its metadata page changes", async () => {
  const { container, panel } = await createPanel();
  const first = { id: "favorite-first", name: "原图.png", mimeType: "image/png", width: 640, height: 480,
    blob: new Blob(["first"], { type: "image/png" }) };
  panel.render(container, { sourceAssets: [first] });
  const source = container.querySelector("[data-refinement-source]");
  source.value = first.id;
  source.dispatchEvent({ type: "change", target: source });

  panel.render(container, {
    sourceAssets: [{ id: "favorite-next", name: "下一页.png", mimeType: "image/png" }],
    refinementFavoritePage: { items: [], total: 51, offset: 50, limit: 50, nextOffset: null }
  });

  assert.ok(container.querySelectorAll("option").some((option) => option.value === first.id));
  assert.equal(container.querySelector("[data-refinement-source]").value, first.id);
});

test("favorite card handoff selects and loads the requested refinement source", async () => {
  const blob = new Blob(["favorite-image"], { type: "image/png" });
  const { container, actions, panel } = await createPanel({
    getImageSize: async () => ({ width: 800, height: 600 }),
    onAction: async (action, payload) => action === "load-refinement-source"
      ? { favoriteId: payload.favoriteId, blob, name: "指定收藏.png", sourceRef: { favoriteId: payload.favoriteId, sha256: "c".repeat(64) } }
      : undefined
  });
  panel.render(container, {
    sourceAssets: [{ id: "favorite-b", name: "指定收藏.png", mimeType: "image/png", size: blob.size }],
    preferredRefinementSource: { favoriteId: "favorite-b", requestId: 1 }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(container.querySelector("[data-refinement-source]").value, "favorite-b");
  assert.deepEqual(actions[0], { action: "load-refinement-source", payload: { favoriteId: "favorite-b" } });
  assert.equal(container.querySelector('[data-action="create-refinement-job"]').disabled, false);
});
