const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/ui/galleryPanel.mjs");
const routerPath = path.resolve(__dirname, "../renderer/canvas/workbench/ui/router.mjs");

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, callback) {
    const callbacks = this.listeners.get(type) || [];
    callbacks.push(callback);
    this.listeners.set(type, callbacks);
  }

  removeEventListener(type, callback) {
    const callbacks = this.listeners.get(type) || [];
    this.listeners.set(type, callbacks.filter((registered) => registered !== callback));
  }

  dispatchEvent(event) {
    event.target ||= this;
    return (this.listeners.get(event.type) || []).map((callback) => callback(event));
  }

  listenerCount(type) {
    return (this.listeners.get(type) || []).length;
  }
}

class FakeElement extends FakeEventTarget {
  constructor(ownerDocument, tagName = "div") {
    super();
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.style = {};
    this.dataset = {};
    this.className = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.textContent = "";
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.naturalWidth = 0;
    this.naturalHeight = 0;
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
    if (name === "class") this.className = String(value);
    if (name.startsWith("data-")) {
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
    }
  }

  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }

  matches(selector) {
    const tag = selector.match(/^[a-z]+$/i);
    if (tag) return this.tagName === tag[0].toUpperCase();
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attr) return this.attributes.has(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
    if (selector.startsWith(".")) return this.className.split(/\s+/).includes(selector.slice(1));
    return false;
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

  contains(element) {
    return this === element || this.children.some((child) => child.contains(element));
  }

  focus() { this.ownerDocument.activeElement = this; }

  async click() {
    if (this.disabled) return;
    await Promise.all(this.dispatchEvent({ type: "click", target: this }).map((value) => Promise.resolve(value)));
  }
}

class FakeDocument extends FakeEventTarget {
  constructor() {
    super();
    this.activeElement = null;
  }

  createElement(tagName) { return new FakeElement(this, tagName); }
}

class FakeIntersectionObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.observed = [];
    this.disconnected = false;
    FakeIntersectionObserver.instances.push(this);
  }

  observe(element) { this.observed.push(element); }
  unobserve(element) { this.observed = this.observed.filter((observed) => observed !== element); }
  disconnect() { this.disconnected = true; this.observed = []; }
  trigger(element, isIntersecting = true) {
    return this.callback([{ target: element, isIntersecting, intersectionRatio: isIntersecting ? 1 : 0 }]);
  }
}

async function createPanel({ data = {}, onAction = () => {} } = {}) {
  const { createGalleryPanel } = await import(pathToFileURL(modulePath));
  const document = new FakeDocument();
  const container = document.createElement("main");
  const actions = [];
  const panel = createGalleryPanel({
    document,
    onAction: (action, payload) => {
      actions.push({ action, payload });
      return onAction(action, payload);
    }
  });
  panel.render(container, data);
  return { document, container, actions, panel };
}

function projectResult(resultId, overrides = {}) {
  const projectId = overrides.projectId || "project-1";
  return {
    origin: "project-result",
    id: JSON.stringify([projectId, resultId]),
    resultId,
    projectId,
    assetId: `asset-${resultId}`,
    title: `结果 ${resultId}`,
    type: "image",
    missing: false,
    parameters: { prompt: `提示词 ${resultId}` },
    date: "2026-11-03T10:00:00.000Z",
    ...overrides
  };
}

function favorite(id, overrides = {}) {
  return {
    origin: "favorite",
    id,
    assetId: `asset-${id}`,
    name: `收藏 ${id}`,
    type: "image",
    mimeType: "image/png",
    sourceRefs: [],
    ...overrides
  };
}

function galleryData({ results = [], favorites = [] } = {}) {
  return {
    galleryResults: results,
    galleryResultPage: { items: results, total: results.length, offset: 0, limit: 50, nextOffset: null },
    galleryFavorites: favorites,
    galleryFavoritePage: { items: favorites, total: favorites.length, offset: 0, limit: 50, nextOffset: null },
    thumbnailUrls: new Map(),
    currentProjectId: "project-1",
    exportPlan: null,
    exportProgress: null
  };
}

test("gallery route enters the namespaced gallery panel with image metadata below its frame", async () => {
  const { WORKBENCH_VIEWS } = await import(pathToFileURL(routerPath));
  assert.ok(WORKBENCH_VIEWS.some(({ id }) => id === "gallery"));

  const { container, panel } = await createPanel({ data: galleryData({ results: [projectResult("r1", { width: 1200, height: 900 })] }) });
  const root = container.querySelector("[data-hj-gallery]");
  assert.ok(root);
  assert.ok(root.className.split(/\s+/).includes("hj-gallery"));
  const card = container.querySelectorAll("[data-gallery-item]").find((item) => item.getAttribute("data-gallery-item") === projectResult("r1").id);
  assert.ok(card);
  const image = card.querySelector("[data-gallery-thumbnail]");
  const title = card.querySelector(".hj-gallery__title");
  assert.ok(image);
  assert.equal(image.getAttribute("data-fit"), "contain");
  assert.equal(image.parentElement.getAttribute("data-aspect-ratio"), "4:3");
  assert.ok(title);
  assert.ok(card.children.indexOf(title) > card.children.indexOf(image.parentElement));
  assert.equal(card.querySelector("[data-gallery-dimensions]").textContent, "1200 × 900 px");
  panel.dispose();
});

test("result and favorite filters are independent of the grid or list layout toggle", async () => {
  const { container, panel } = await createPanel({ data: galleryData({
    results: [projectResult("r1", { aspectRatio: "4:5" })],
    favorites: [favorite("f1")]
  }) });
  assert.equal(container.querySelector("[data-gallery-dimensions]").textContent, "比例 4:5");

  await container.querySelector('[data-gallery-filter="favorites"]').click();
  assert.equal(container.querySelectorAll("[data-gallery-item]").length, 1);
  assert.equal(container.querySelector("[data-gallery-item]").getAttribute("data-origin"), "favorite");
  await container.querySelector('[data-gallery-filter="results"]').click();
  assert.equal(container.querySelectorAll("[data-gallery-item]").length, 1);
  assert.equal(container.querySelector("[data-gallery-item]").getAttribute("data-origin"), "project-result");

  await container.querySelector('[data-gallery-layout="list"]').click();
  assert.equal(container.querySelector("[data-hj-gallery]").getAttribute("data-layout"), "list");
  panel.dispose();
});

test("unresolved legacy gallery favorites are disclosed and preserved", async () => {
  const { container, panel } = await createPanel({
    data: { ...galleryData(), legacyGalleryUnresolvedCount: 3 }
  });
  assert.equal(container.querySelector("[data-gallery-legacy-unresolved]").textContent, "有 3 条旧版收藏未能对应到当前结果，已保留");
  panel.dispose();
});

test("comparison is enabled only for exactly two selected items", async () => {
  const items = [projectResult("r1"), favorite("f1"), projectResult("r2")];
  const { container, actions, panel } = await createPanel({ data: galleryData({ results: [items[0], items[2]], favorites: [items[1]] }) });
  const compare = container.querySelector('[data-action="compare-gallery-selection"]');
  const selects = container.querySelectorAll("[data-gallery-select]");
  assert.equal(compare.disabled, true);

  selects[0].checked = true;
  selects[0].dispatchEvent({ type: "change" });
  assert.equal(compare.disabled, true);
  selects[2].checked = true;
  selects[2].dispatchEvent({ type: "change" });
  assert.equal(compare.disabled, false);
  selects[1].checked = true;
  selects[1].dispatchEvent({ type: "change" });
  assert.equal(compare.disabled, true);

  selects[1].checked = false;
  selects[1].dispatchEvent({ type: "change" });
  assert.equal(compare.disabled, false);
  await compare.click();
  assert.deepEqual(actions.filter(({ action }) => action === "load-gallery-original").map(({ payload }) => payload.item.id), [items[0].id, items[1].id]);
  assert.ok(container.querySelector("[data-gallery-viewer]"));
  panel.dispose();
});

test("missing, non-image, and asset-less items cannot be selected or exported", async () => {
  const valid = projectResult("valid");
  const items = [
    valid,
    projectResult("missing", { missing: true }),
    projectResult("video", { type: "video" }),
    projectResult("no-asset", { assetId: null })
  ];
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: items }),
    onAction: async (action) => action === "prepare-export" ? { valid: true, itemCount: 1 } : undefined
  });
  const checkboxes = container.querySelectorAll("[data-gallery-select]");
  assert.equal(checkboxes[0].disabled, false);
  assert.ok(checkboxes.slice(1).every((checkbox) => checkbox.disabled));
  for (const checkbox of checkboxes.slice(1)) {
    checkbox.checked = true;
    checkbox.dispatchEvent({ type: "change" });
  }
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 0 项");
  assert.equal(container.querySelector('[data-action="compare-gallery-selection"]').disabled, true);
  assert.equal(container.querySelector('[data-action="prepare-export"]').disabled, true);

  checkboxes[0].checked = true;
  checkboxes[0].dispatchEvent({ type: "change" });
  await container.querySelector('[data-action="prepare-export"]').click();
  const exportAction = actions.find(({ action }) => action === "prepare-export");
  assert.deepEqual(exportAction.payload.assetIds, [valid.assetId]);
  assert.deepEqual(exportAction.payload.assets, [valid]);
  panel.dispose();
});

test("originals load only when the viewer opens and viewer keys require viewer focus", async () => {
  const { document, container, actions, panel } = await createPanel({
    data: galleryData({ results: [projectResult("r1"), projectResult("r2")] }),
    onAction: async (action) => action === "load-gallery-original" ? new Blob(["original"], { type: "image/png" }) : undefined
  });
  assert.equal(actions.filter(({ action }) => action === "load-gallery-original").length, 0);

  await container.querySelectorAll("[data-gallery-open]").find((button) => button.getAttribute("data-gallery-open") === projectResult("r1").id).click();
  assert.equal(actions.filter(({ action }) => action === "load-gallery-original").length, 1);
  assert.equal(actions.at(-1).action, "load-gallery-original");
  assert.equal(container.querySelector("[data-gallery-prompt]").open, false);
  assert.equal(document.listenerCount("keydown"), 1);
  const original = container.querySelector("[data-gallery-original]");
  original.naturalWidth = 1600;
  original.naturalHeight = 1200;
  original.dispatchEvent({ type: "load" });
  assert.equal(original.getAttribute("width"), "1600");
  assert.equal(original.getAttribute("height"), "1200");
  assert.equal(container.querySelector("[data-gallery-natural-size]").textContent, "1600 × 1200 px");

  await container.querySelector("[data-gallery-actual]").click();
  assert.equal(original.getAttribute("data-scale"), "actual");
  const scroll = container.querySelector("[data-gallery-viewer-scroll]");
  scroll.dispatchEvent({ type: "pointerdown", button: 0, pointerId: 1, clientX: 50, clientY: 30 });
  scroll.dispatchEvent({ type: "pointermove", pointerId: 1, clientX: 35, clientY: 10 });
  assert.equal(scroll.scrollLeft, 15);
  assert.equal(scroll.scrollTop, 20);
  scroll.dispatchEvent({ type: "pointerup", pointerId: 1 });
  await container.querySelector("[data-gallery-fit]").click();
  assert.equal(original.getAttribute("data-scale"), "fit");
  await container.querySelector("[data-gallery-next]").click();
  assert.equal(actions.filter(({ action }) => action === "load-gallery-original").length, 2);

  const viewer = container.querySelector("[data-gallery-viewer]");
  document.createElement("input").focus();
  document.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.ok(container.querySelector("[data-gallery-viewer]"), "Escape outside the focused viewer is ignored");
  viewer.focus();
  document.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(container.querySelector("[data-gallery-viewer]"), null);
  assert.equal(document.listenerCount("keydown"), 0);
  panel.dispose();
});

test("thumbnail actions run only after an image intersects the viewport", async () => {
  const previousObserver = globalThis.IntersectionObserver;
  FakeIntersectionObserver.instances = [];
  globalThis.IntersectionObserver = FakeIntersectionObserver;
  try {
    const { container, actions, panel } = await createPanel({
      data: galleryData({ results: [projectResult("r1")] }),
      onAction: async (action) => action === "load-gallery-thumbnail"
        ? { blob: new Blob(["thumbnail"], { type: "image/png" }) }
        : undefined
    });
    const image = container.querySelector("[data-gallery-thumbnail]");
    assert.equal(actions.some(({ action }) => action === "load-gallery-thumbnail"), false);
    assert.equal(image.getAttribute("src"), null);
    const observer = FakeIntersectionObserver.instances.at(-1);
    assert.ok(observer.observed.includes(image));

    await observer.trigger(image);
    assert.deepEqual(actions.filter(({ action }) => action === "load-gallery-thumbnail").map(({ payload }) => payload.item.id), [projectResult("r1").id]);
    assert.match(image.getAttribute("src"), /^blob:/);
    panel.dispose();
  } finally {
    if (previousObserver === undefined) delete globalThis.IntersectionObserver;
    else globalThis.IntersectionObserver = previousObserver;
  }
});

test("selected export uses the requested frozen-plan payload and exposes run-export", async () => {
  const selected = [projectResult("r1"), favorite("f1")];
  const plan = { valid: true, itemCount: 2, mode: "directory", items: selected.map(({ assetId }) => ({ assetId })) };
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: [selected[0]], favorites: [selected[1]] }),
    onAction: async (action) => action === "prepare-export" ? plan : undefined
  });
  const checkboxes = container.querySelectorAll("[data-gallery-select]");
  checkboxes.forEach((checkbox) => { checkbox.checked = true; checkbox.dispatchEvent({ type: "change" }); });
  await container.querySelector('[data-action="prepare-export"]').click();

  assert.deepEqual(actions.find(({ action }) => action === "prepare-export"), {
    action: "prepare-export",
    payload: {
      assetIds: selected.map(({ assetId }) => assetId),
      assets: selected,
      outputName: "画境成品",
      mode: "directory",
      includePrompts: false,
      missingPolicy: "block"
    }
  });
  assert.ok(actions.some(({ action }) => action === "invalidate-export-plan"), "changing selection must invalidate any cached plan");
  assert.ok(container.querySelector('[data-gallery-export-plan]'));
  await container.querySelector('[data-action="run-export"]').click();
  assert.deepEqual(actions.find(({ action }) => action === "run-export"), { action: "run-export", payload: { plan } });
  checkboxes[0].checked = false;
  checkboxes[0].dispatchEvent({ type: "change" });
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null, "changing selection clears the stale plan");
  panel.dispose();
});

test("project refinement saves a favorite before handing it to the refinement source", async () => {
  const result = projectResult("r1");
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: [result], favorites: [favorite("f1")] }),
    onAction: async (action) => action === "favorite-result" ? { favorite: { id: "favorite-created" }, reused: true } : undefined
  });
  await container.querySelector('[data-action="refine-gallery-item"]').click();
  assert.deepEqual(actions.slice(0, 2), [
    { action: "favorite-result", payload: { projectId: result.projectId, resultId: result.resultId } },
    { action: "refinement-favorite-source", payload: { favoriteId: "favorite-created" } }
  ]);

  await container.querySelector('[data-action="refine-favorite-item"]').click();
  assert.deepEqual(actions[2], { action: "refinement-favorite-source", payload: { favoriteId: "f1" } });
  panel.dispose();
});

test("resolved action failures do not appear as successful favorite, refinement, or export actions", async () => {
  const result = projectResult("r1");
  const saved = favorite("f1");
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: [result], favorites: [saved] }),
    onAction: async (action) => {
      if (action === "favorite-result") return { status: "failed" };
      if (action === "refinement-favorite-source") return { status: "disabled" };
      if (action === "prepare-export") return { status: "rejected" };
      return undefined;
    }
  });
  const save = container.querySelector('[data-action="favorite-gallery-item"]');
  await save.click();
  assert.equal(save.getAttribute("data-state"), "error");
  await container.querySelector('[data-action="refine-gallery-item"]').click();
  assert.equal(actions.some(({ action }) => action === "refinement-favorite-source"), false);
  const refineFavorite = container.querySelector('[data-action="refine-favorite-item"]');
  await refineFavorite.click();
  assert.equal(refineFavorite.getAttribute("data-state"), "error");

  const checkbox = container.querySelector("[data-gallery-select]");
  checkbox.checked = true;
  checkbox.dispatchEvent({ type: "change" });
  const prepare = container.querySelector('[data-action="prepare-export"]');
  await prepare.click();
  assert.equal(prepare.getAttribute("data-state"), "error");
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null);
  panel.dispose();

  const plan = { valid: true, itemCount: 1, mode: "directory" };
  const second = await createPanel({
    data: galleryData({ results: [result] }),
    onAction: async (action) => action === "prepare-export" ? plan : { status: "failed" }
  });
  const select = second.container.querySelector("[data-gallery-select]");
  select.checked = true;
  select.dispatchEvent({ type: "change" });
  await second.container.querySelector('[data-action="prepare-export"]').click();
  const run = second.container.querySelector('[data-action="run-export"]');
  await run.click();
  assert.equal(run.getAttribute("data-state"), "error");
  assert.equal(run.disabled, false);
  second.panel.dispose();
});

test("dispose disconnects the observer, removes viewer keys, and revokes object URLs", async () => {
  const previousObserver = globalThis.IntersectionObserver;
  const previousCreate = URL.createObjectURL;
  const previousRevoke = URL.revokeObjectURL;
  const revoked = [];
  FakeIntersectionObserver.instances = [];
  let urlIndex = 0;
  globalThis.IntersectionObserver = FakeIntersectionObserver;
  URL.createObjectURL = () => `blob:gallery-${++urlIndex}`;
  URL.revokeObjectURL = (url) => revoked.push(url);
  try {
    const result = projectResult("r1");
    const { document, container, panel } = await createPanel({
      data: galleryData({ results: [result] }),
      onAction: async (action) => {
        if (action === "load-gallery-thumbnail") return { blob: new Blob(["thumbnail"], { type: "image/png" }) };
        if (action === "load-gallery-original") return new Blob(["original"], { type: "image/png" });
        return undefined;
      }
    });
    await FakeIntersectionObserver.instances.at(-1).trigger(container.querySelector("[data-gallery-thumbnail]"));
    await container.querySelectorAll("[data-gallery-open]").find((button) => button.getAttribute("data-gallery-open") === result.id).click();
    assert.equal(document.listenerCount("keydown"), 1);
    assert.equal(revoked.length, 0);

    panel.dispose();
    assert.equal(FakeIntersectionObserver.instances.at(-1).disconnected, true);
    assert.equal(document.listenerCount("keydown"), 0);
    assert.equal(revoked.length, 2);
  } finally {
    if (previousObserver === undefined) delete globalThis.IntersectionObserver;
    else globalThis.IntersectionObserver = previousObserver;
    if (previousCreate === undefined) delete URL.createObjectURL;
    else URL.createObjectURL = previousCreate;
    if (previousRevoke === undefined) delete URL.revokeObjectURL;
    else URL.revokeObjectURL = previousRevoke;
  }
});

test("gallery defaults to masonry layout, supports thumbnail sizing, direct frame click to open viewer, and backdrop switching", async () => {
  const result = projectResult("r1", { width: 1024, height: 1024 });
  const { container, panel } = await createPanel({
    data: galleryData({ results: [result] }),
    onAction: async (action) => (action === "load-gallery-original" ? { url: "data:image/png;base64,AA==" } : undefined)
  });

  const root = container.querySelector("[data-hj-gallery]");
  assert.equal(root.getAttribute("data-layout"), "masonry");
  assert.equal(root.getAttribute("data-thumb-size"), "md");

  await container.querySelector('[data-gallery-thumb-size="lg"]').click();
  assert.equal(container.querySelector("[data-hj-gallery]").getAttribute("data-thumb-size"), "lg");

  await container.querySelector('[data-gallery-layout="grid"]').click();
  assert.equal(container.querySelector("[data-hj-gallery]").getAttribute("data-layout"), "grid");

  // Clicking the image frame directly opens the lightbox viewer
  const frame = container.querySelector(".hj-gallery__image-frame");
  await frame.click();
  const viewer = container.querySelector("[data-gallery-viewer]");
  assert.ok(viewer, "clicking image frame must open viewer");
  assert.equal(viewer.getAttribute("data-backdrop"), "dark");

  // Switching viewer backdrop to checkerboard / light for transparent PNG inspection
  await container.querySelector('[data-gallery-backdrop="checker"]').click();
  assert.equal(viewer.getAttribute("data-backdrop"), "checker");
  await container.querySelector('[data-gallery-backdrop="light"]').click();
  assert.equal(viewer.getAttribute("data-backdrop"), "light");

  panel.dispose();
});

function choose(container, index) {
  const box = container.querySelectorAll("[data-gallery-select]")[index];
  box.checked = true;
  box.dispatchEvent({ type: "change" });
}

async function comparePair(onAction, second = projectResult("after")) {
  const context = await createPanel({
    data: galleryData({ results: [projectResult("before"), second] }),
    onAction
  });
  const { container } = context;
  choose(container, 0);
  choose(container, 1);
  const control = name => container.querySelector('[data-gallery-compare="' + name + '"]');
  await container.querySelector('[data-action="compare-gallery-selection"]').click();
  return { ...context, control };
}

function decode(image, width = 1600, height = 900) {
  image.naturalWidth = width;
  image.naturalHeight = height;
  image.dispatchEvent({ type: "load" });
}

test("comparison stays open on arrows, slider clamps and swapping preserves identities and reference order", async () => {
  const { container, actions, control, document, panel } = await comparePair(
    (action, { item }) => action === "load-gallery-original" ? "blob:" + item.assetId : undefined
  );
  const key = (key, shiftKey = false) => document.dispatchEvent({ type: "keydown", key, shiftKey });
  const images = container.querySelectorAll("[data-gallery-original]");
  const slider = container.querySelector('[role="slider"]');
  assert.equal(container.querySelector("[data-gallery-next]"), null);
  key("ArrowRight");
  assert.equal(control("wipe").disabled, true);
  decode(images[0]);
  assert.equal(control("wipe").disabled, true);
  decode(images[1]);
  await control("wipe").click();
  key("ArrowRight", true);
  assert.equal(slider.getAttribute("aria-valuenow"), "60");
  key("End");
  key("ArrowRight");
  assert.equal(slider.getAttribute("aria-valuenow"), "100");
  key("Home");
  key("ArrowLeft");
  assert.equal(slider.getAttribute("aria-valuenow"), "0");
  slider.dispatchEvent({ type: "dblclick" });
  assert.equal(slider.getAttribute("aria-valuenow"), "50");
  await control("swap").click();
  assert.equal(container.querySelector('[data-side="left"]').querySelector("[data-gallery-original]"), images[1]);
  assert.equal(actions.filter(x => x.action === "load-gallery-original").length, 2);
  await container.querySelector("[data-gallery-viewer]").querySelector('[data-action="send-gallery-to-canvas"]').click();
  assert.deepEqual(actions.at(-1).payload.items.map(x => x.resultId), ["after", "before"]);
  assert.equal(document.listenerCount("keydown"), 0);
  panel.dispose();
});

test("original read and decode failures retry only the affected slot without submitting a task", async () => {
  let attempts = 0;
  const { container, actions, control, panel } = await comparePair((action, { item }) => {
    if (action !== "load-gallery-original") return;
    if (item.resultId === "before" && ++attempts === 1) throw Error("unavailable");
    return new Blob(["png"]);
  });
  const retry = container.querySelector("[data-gallery-retry]");
  assert.equal(retry.hidden, false);
  decode(container.querySelector("[data-gallery-original]"));
  await retry.click();
  const image = container.querySelector("[data-gallery-original]");
  image.dispatchEvent({ type: "error" });
  assert.equal(control("wipe").disabled, true);
  assert.equal(retry.hidden, false);
  await retry.click();
  decode(image);
  assert.equal(control("wipe").disabled, false);
  assert.deepEqual(actions.filter(x => x.action !== "invalidate-export-plan").map(x => [x.action, x.payload.item.resultId]), [
    ["load-gallery-original", "before"], ["load-gallery-original", "after"],
    ["load-gallery-original", "before"], ["load-gallery-original", "before"]
  ]);
  panel.dispose();
});

test("pick after swap updates checkboxes and export, text composites stay out of reference actions", async () => {
  const { container, control, actions, panel } = await comparePair(action => {
    if (action === "load-gallery-original") return "blob:test";
    if (action === "prepare-export") return { valid: true, itemCount: 1 };
  }, projectResult("after", { isTextComposite: true }));
  for (const image of container.querySelectorAll("[data-gallery-original]")) decode(image);
  assert.equal(container.querySelector("[data-gallery-viewer]").querySelector('[data-action="send-gallery-to-canvas"]'), null);
  await control("swap").click();
  await control("pick-B").click();
  assert.equal(container.querySelector("[data-gallery-viewer]"), null);
  assert.deepEqual(container.querySelectorAll("[data-gallery-select]").map(box => box.checked), [false, true]);
  assert.equal(container.querySelector('[data-action="send-gallery-selection-to-canvas"]').disabled, true);
  await container.querySelector('[data-action="prepare-export"]').click();
  assert.deepEqual(actions.at(-1).payload.assetIds, ["asset-after"]);
  await container.querySelector('[data-action="clear-gallery-selection"]').click();
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null);
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 0 项");
  panel.dispose();
});

test("changing selection while an export preview is pending cannot restore a stale run button", async () => {
  const pending = Promise.withResolvers();
  const { container, panel } = await createPanel({
    data: galleryData({ results: [projectResult("initial"), projectResult("new")] }),
    onAction: action => action === "prepare-export" ? pending.promise : undefined
  });
  choose(container, 0);
  const preview = container.querySelector('[data-action="prepare-export"]').click();
  choose(container, 1);
  pending.resolve({ valid: true, items: [{ assetId: "asset-initial" }] });
  await preview;
  assert.equal(container.querySelector('[data-action="run-export"]'), null);
  assert.equal(container.querySelector('[data-action="prepare-export"]').disabled, false);
  panel.dispose();
});

test("comparison pick and clear work across pages even when the chosen item is not visible", async () => {
  const { container, panel, actions } = await createPanel({
    data: galleryData({ results: [projectResult("first")] }),
    onAction: action => action === "load-gallery-original" ? "blob:test" : undefined
  });
  choose(container, 0);
  panel.render(container, galleryData({ results: [projectResult("second")] }));
  choose(container, 0);
  await container.querySelector('[data-action="compare-gallery-selection"]').click();
  for (const image of container.querySelectorAll("[data-gallery-original]")) decode(image);
  await container.querySelector('[data-gallery-compare="pick-A"]').click();
  assert.equal(container.querySelector("[data-gallery-select]").checked, false);
  await container.querySelector('[data-action="send-gallery-selection-to-canvas"]').click();
  assert.equal(actions.at(-1).payload.items[0].resultId, "first");
  await container.querySelector('[data-action="clear-gallery-selection"]').click();
  panel.render(container, galleryData({ results: [projectResult("first")] }));
  assert.equal(container.querySelector("[data-gallery-select]").checked, false);
  panel.dispose();
});

test("page actions respect filters, exclude invalid images, preserve earlier picks and invalidate once", async () => {
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: [projectResult("1"), projectResult("bad", { missing: true }),
      projectResult("2"), projectResult("video", { type: "video" })], favorites: [favorite("saved")] }),
    onAction: action => action === "prepare-export" ? { valid: true, itemCount: 3 } : undefined
  });
  choose(container, 4);
  await container.querySelector('[data-gallery-filter="results"]').click();
  const before = actions.length;
  await container.querySelector('[data-action="select-gallery-page"]').click();
  assert.equal(actions.length, before + 1);
  assert.deepEqual(container.querySelectorAll("[data-gallery-select]").map(box => box.checked), [true, false, true, false]);
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 3 项");
  await container.querySelector('[data-action="prepare-export"]').click();
  assert.deepEqual(actions.at(-1).payload.assetIds, ["asset-saved", "asset-1", "asset-2"]);
  await container.querySelector('[data-action="invert-gallery-page"]').click();
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 1 项");
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null);
  await container.querySelector('[data-gallery-filter="favorites"]').click();
  assert.equal(container.querySelector("[data-gallery-select]").checked, true);
  panel.dispose();
});

test("gallery freezes export options, folds duplicate references and blocks empty exports", async () => {
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: [projectResult("a"), projectResult("b", { assetId: "asset-a" })] }),
    onAction: action => action === "prepare-export" ? { valid: true, itemCount: 0, missing: [{ assetId: "asset-a", reason: "no asset" }] } : undefined
  });
  const set = (key, value, type = "change") => {
    const input = container.querySelector('[data-export-field="' + key + '"]');
    input.value = value;
    input.dispatchEvent({ type });
  };
  await container.querySelector('[data-action="select-gallery-page"]').click();
  set("outputName", "海报", "input");
  set("mode", "zip");
  set("missingPolicy", "skip");
  set("naming", "serial");
  set("start", "0", "input");
  const prepare = container.querySelector('[data-action="prepare-export"]');
  await prepare.click();
  assert.equal(actions.some(e => e.action === "prepare-export"), false);
  set("start", "18", "input");
  await prepare.click();
  const payload = actions.at(-1).payload;
  assert.deepEqual(payload.assetIds, ["asset-a"]);
  assert.equal(payload.assets[0].resultId, "a");
  assert.equal(payload.outputName, "海报");
  assert.equal(payload.serialStart, 18);
  assert.equal(payload.mode, "zip");
  assert.equal(payload.includePrompts, false);
  assert.equal(payload.missingPolicy, "skip");
  assert.equal(container.querySelector('[data-action="run-export"]'), null);
  assert.ok(container.querySelector("[data-gallery-export-plan]"));
  set("mode", "directory");
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null);
  panel.dispose();
});

test("file preview grows in bounded pages and settings changes supersede pending previews", async () => {
  const pending = Promise.withResolvers();
  let attempts = 0;
  const { container, panel } = await createPanel({
    data: galleryData({ results: Array.from({ length: 53 }, (_, i) => projectResult(String(i))) }),
    onAction(action, payload) {
      if (action !== "prepare-export") return;
      if (++attempts === 1) return pending.promise;
      return { valid: true, itemCount: 53, items: payload.assetIds.map(assetId => ({ assetId, fileName: assetId + ".png" })) };
    }
  });
  await container.querySelector('[data-action="select-gallery-page"]').click();
  const preview = container.querySelector('[data-action="prepare-export"]');
  const old = preview.click();
  const prompts = container.querySelector('[data-export-field="includePrompts"]');
  prompts.checked = true;
  prompts.dispatchEvent({ type: "change" });
  await preview.click();
  pending.resolve({ valid: true, itemCount: 1 });
  await old;
  const list = container.querySelector(".wb-export-files");
  assert.equal(list.children.length, 50);
  await container.querySelector("[data-gallery-export-plan]").querySelector("button").click();
  assert.equal(list.children.length, 53);
  panel.dispose();
});

test("refreshing a selected result with a replacement asset drops its old selection and pending plan", async () => {
  const pending = Promise.withResolvers();
  const { container, actions, panel } = await createPanel({
    data: galleryData({ results: [projectResult("id")] }),
    onAction: action => action === "prepare-export" ? pending.promise : undefined
  });
  choose(container, 0);
  const preview = container.querySelector('[data-action="prepare-export"]').click();
  panel.render(container, galleryData({ results: [projectResult("id", { assetId: "replacement" })] }));
  pending.resolve({ valid: true, itemCount: 1 });
  await preview;
  assert.equal(actions.at(-1).action, "invalidate-export-plan");
  assert.equal(container.querySelector("[data-gallery-select]").checked, false);
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null);
  panel.dispose();
});

test("review moves across 24-item pages, removes one entry and preserves the order after returning", async () => {
  const results = Array.from({ length: 25 }, (_, i) => projectResult(String(i)));
  const { container, panel, actions } = await createPanel({
    data: galleryData({ results }),
    onAction: action => action === "prepare-export" ? { valid: true, itemCount: 24 } : undefined
  });
  const click = name => container.querySelector(`[data-action="${name}"]`).click();
  await click("select-gallery-page");
  await click("review-gallery-selection");
  assert.equal(container.querySelectorAll("[data-gallery-item]").length, 24);
  await container.querySelectorAll('[data-gallery-order="down"]').at(-1).click();
  assert.equal(container.querySelector("[data-gallery-item]").getAttribute("data-gallery-item"), results[23].id);
  await container.querySelector('[data-gallery-order="first"]').click();
  assert.equal(container.querySelector("[data-gallery-item]").getAttribute("data-gallery-item"), results[23].id);
  await container.querySelectorAll('[data-gallery-order="remove"]')[1].click();
  await click("review-gallery-selection");
  assert.equal(container.querySelector("[data-gallery-select]").checked, false);
  await click("prepare-export");
  assert.deepEqual(actions.at(-1).payload.assetIds, ["asset-23", ...results.slice(1, 23).map(r => r.assetId), "asset-24"]);
  panel.dispose();
});

test("switching projects clears previous picks and blocks reuse of their preview", async () => {
  const { container, panel } = await createPanel({
    data: galleryData({ results: [projectResult("a")] }),
    onAction: action => action === "prepare-export" ? { valid: true, itemCount: 1 } : undefined
  });
  choose(container, 0);
  await container.querySelector('[data-action="prepare-export"]').click();
  await container.querySelector('[data-action="review-gallery-selection"]').click();
  panel.render(container, { ...galleryData({ results: [projectResult("b", { projectId: "p2" })] }), currentProjectId: "p2" });
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 0 项");
  assert.equal(container.querySelector("[data-gallery-export-plan]"), null);
  assert.equal(container.querySelector("[data-gallery-select]").checked, false);
  panel.dispose();
});

test("late cross-page selections cannot undo a manual pick or leak to the next project", async () => {
  const data = { ...galleryData({ results: [projectResult("a")] }), galleryQuery: {}, galleryProjectId: "project-1" };
  data.galleryResultPage.total = 51;
  let finish;
  const { panel, container } = await createPanel({
    data, onAction: action => action === "collect-gallery-matches" ? new Promise(resolve => { finish = resolve; }) : undefined
  });
  const collect = () => container.querySelector('[data-action="select-gallery-matches"]').click();
  const pending = collect();
  choose(container, 0);
  finish({ items: [projectResult("b")] });
  await pending;
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 1 项");
  assert.match(container.querySelector(".hj-gallery__notice").textContent, /选择已更改/);
  const second = collect();
  panel.render(container, { ...galleryData(), currentProjectId: "p2", galleryProjectId: "p2", galleryQuery: {} });
  finish({ items: [projectResult("a")] });
  await second;
  assert.equal(container.querySelector("[data-gallery-selection-count]").textContent, "已选 0 项");
  panel.dispose();
});
