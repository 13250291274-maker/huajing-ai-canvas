const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const policySource = fs.readFileSync(path.join(canvasRoot, "imageControlPolicy.js"), "utf8");
const panelPath = path.join(canvasRoot, "imageControlPanel.js");
const panelSource = fs.readFileSync(panelPath, "utf8");
const panelCss = fs.readFileSync(path.join(canvasRoot, "image-control-panel.css"), "utf8");

function selectorMatches(element, selector) {
  return selector.split(",").some((part) => {
    const value = part.trim();
    const tag = value.match(/^[a-z][a-z0-9-]*/i)?.[0];
    if (tag && element.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    const classes = [...value.matchAll(/\.([\w-]+)/g)].map((match) => match[1]);
    if (classes.some((name) => !element.className.split(/\s+/).includes(name))) return false;
    const id = value.match(/#([\w-]+)/)?.[1];
    if (id && element.getAttribute("id") !== id) return false;
    const attrs = [...value.matchAll(/\[([\w-]+)(?:=["']?([^\]"']+)["']?)?\]/g)];
    return attrs.every(([, name, expected]) => expected === undefined
      ? element.getAttribute(name) !== null
      : element.getAttribute(name) === expected);
  });
}

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this.textContent = "";
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.classList = {
      add: (...names) => {
        this.className = [...new Set([...this.className.split(/\s+/).filter(Boolean), ...names])].join(" ");
      },
      toggle: (name, force) => {
        const has = this.className.split(/\s+/).includes(name);
        const next = force === undefined ? !has : Boolean(force);
        if (next && !has) this.className = `${this.className} ${name}`.trim();
        if (!next && has) this.className = this.className.split(/\s+/).filter((item) => item && item !== name).join(" ");
        return next;
      },
    };
  }

  append(...children) {
    for (const child of children) {
      if (!child) continue;
      child.parentElement = this;
      this.children.push(child);
    }
  }

  appendChild(child) { this.append(child); return child; }

  replaceChildren(...children) {
    this.children.forEach((child) => { child.parentElement = null; });
    this.children = [];
    this.append(...children);
  }

  prepend(...children) {
    children.forEach((child) => { child.parentElement = this; });
    this.children.unshift(...children);
  }

  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }

  matches(selector) { return selectorMatches(this, selector); }

  closest(selector) {
    for (let element = this; element; element = element.parentElement) {
      if (element.matches?.(selector)) return element;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = (parent) => {
      for (const child of parent.children) {
        if (child.matches?.(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

  addEventListener(type, callback) {
    const list = this.listeners.get(type) || [];
    list.push(callback);
    this.listeners.set(type, list);
  }

  dispatchEvent(event) {
    event.target ||= this;
    for (const listener of this.listeners.get(event.type) || []) listener.call(this, event);
    if (event.bubbles && this.parentElement) this.parentElement.dispatchEvent(event);
    return true;
  }

  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", bubbles: true, preventDefault() {}, stopPropagation() {} });
  }

  get isConnected() {
    for (let element = this; element; element = element.parentElement) {
      if (element === this.ownerDocument?.body) return true;
    }
    return false;
  }
}

class FakeTextarea extends FakeElement {
  constructor() {
    super("textarea");
    this._value = "";
    this.setterCalls = 0;
    this.dispatched = [];
  }
  get value() { return this._value; }
  set value(value) { this._value = value; this.setterCalls += 1; }
  dispatchEvent(event) { this.dispatched.push(event); return super.dispatchEvent(event); }
}

function makeTask(document, id, promptText) {
  const node = new FakeElement("div");
  node.className = "react-flow__node";
  node.setAttribute("data-id", id);
  const card = new FakeElement("article");
  card.className = "task-card";
  const actions = new FakeElement("div");
  actions.className = "task-card__actions";
  const prompt = new FakeTextarea();
  prompt.className = "task-prompt";
  prompt.value = promptText;
  card.append(actions, prompt);
  node.append(card);
  node.ownerDocument = document;
  card.ownerDocument = document;
  actions.ownerDocument = document;
  prompt.ownerDocument = document;
  document.body.append(node);
  return {
    node,
    card,
    prompt,
    actions,
    replaceActions() {
      actions.remove();
      this.actions = new FakeElement("div");
      this.actions.className = "task-card__actions";
      this.actions.ownerDocument = document;
      card.append(this.actions);
    },
  };
}

function createEnvironment(setupDocument = () => {}) {
  const document = {
    readyState: "complete",
    listeners: new Map(),
    createElement(tag) {
      const element = tag.toLowerCase() === "textarea" ? new FakeTextarea() : new FakeElement(tag);
      element.ownerDocument = document;
      return element;
    },
    createTextNode(text) { const element = new FakeElement("#text"); element.textContent = text; return element; },
    querySelectorAll(selector) { return this.body.querySelectorAll(selector); },
    querySelector(selector) { return this.body.querySelector(selector); },
    getElementById(id) { return this.body.querySelector(`#${id}`); },
    addEventListener(type, callback) { this.listeners.set(type, callback); },
    removeEventListener(type) { this.listeners.delete(type); },
  };
  document.body = new FakeElement("body");
  document.body.ownerDocument = document;
  const storage = {};
  const storageCalls = { get: [], set: [] };
  let schedulerScan = null;
  let schedulerOptions = null;
  let syncPanelsCalls = 0;
  const context = {
    document,
    window: null,
    HTMLTextAreaElement: FakeTextarea,
    Event: class FakeEvent { constructor(type, options = {}) { this.type = type; this.bubbles = options.bubbles === true; } },
    chrome: {
      storage: {
        local: {
          async get(keys) {
            storageCalls.get.push(keys);
            return Object.fromEntries(keys.map((key) => [key, storage[key]]));
          },
          async set(values) { storageCalls.set.push(values); Object.assign(storage, values); },
        },
      },
    },
    __jsbDomScheduler: {
      register(id, scan, options) {
        assert.equal(id, "imageControlPanel");
        schedulerScan = scan;
        schedulerOptions = options;
      },
    },
    __jsbUiSyncPanels() { syncPanelsCalls += 1; },
    crypto: { randomUUID: () => "generated-id" },
    setTimeout,
    clearTimeout,
  };
  context.window = context;
  setupDocument(document);
  vm.runInNewContext(policySource, context, { filename: "imageControlPolicy.js" });
  vm.runInNewContext(panelSource, context, { filename: "imageControlPanel.js" });
  return {
    context,
    document,
    storage,
    storageCalls,
    get panel() { return context.__jsbImageControlPanel; },
    get schedulerScan() { return schedulerScan; },
    get schedulerOptions() { return schedulerOptions; },
    get syncPanelsCalls() { return syncPanelsCalls; },
  };
}

test("registers task-card scanning and injects one node-bound button per view after repeat or child-only scans", () => {
  let task;
  const env = createEnvironment((document) => { task = makeTask(document, "task-a", "original"); });
  const expectedEntries = Array.from(env.panel.NAVIGATION.main, (entry) => entry.id);
  const readButtons = () => task.actions.querySelectorAll("[data-jsb-image-control-button]");

  assert.deepEqual(Array.from(env.schedulerOptions.selectors), [".task-card"]);
  assert.deepEqual(Array.from(readButtons(), (button) => button.getAttribute("data-image-control-entry")), expectedEntries);
  assert.ok(Array.from(readButtons()).every((button) => button.getAttribute("data-node-id") === "task-a"));

  env.schedulerScan({ roots: [task.card], full: false });
  assert.deepEqual(Array.from(readButtons(), (button) => button.getAttribute("data-image-control-entry")), expectedEntries);

  task.replaceActions();
  const changedChild = new FakeElement("span");
  task.actions.append(changedChild);
  env.schedulerScan({ roots: [changedChild], full: false });
  assert.deepEqual(Array.from(readButtons(), (button) => button.getAttribute("data-image-control-entry")), expectedEntries);
  assert.ok(Array.from(readButtons()).every((button) => button.getAttribute("data-node-id") === "task-a"));
});

test("exposes the main tabs, preset subtabs, style subtabs, and style category filters", () => {
  const env = createEnvironment();
  const nav = env.panel.NAVIGATION;

  assert.deepEqual(Array.from(nav.main, (tab) => tab.label), ["角色设计", "风格库", "预设", "摄像机控制"]);
  assert.deepEqual(Array.from(nav.presets, (tab) => tab.label), ["滤镜", "功能", "自定义"]);
  assert.deepEqual(Array.from(nav.styles, (tab) => tab.label), ["风格广场", "我的风格", "我的收藏", "最近使用"]);
  assert.deepEqual(Array.from(nav.styleCategories, (tab) => tab.label), ["全部", "真人风格", "2D风格", "3D风格"]);
});

test("loads only independent image-control storage keys and validates restored arrays", async () => {
  const env = createEnvironment();
  const expectedKeys = [
    "jsbImageControlCustomPresets",
    "jsbImageControlCustomStyles",
    "jsbImageControlFavorites",
    "jsbImageControlRecent",
    "jsbImageControlCameraSets",
  ];
  assert.deepEqual(Array.from(Object.values(env.panel.STORAGE_KEYS)), expectedKeys);
  assert.equal(Object.values(env.panel.STORAGE_KEYS).some((key) => /prompt.?library/i.test(key)), false);
  Object.assign(env.storage, Object.fromEntries(expectedKeys.map((key) => [key, { corrupted: true }])));

  const stored = await env.panel.loadStoredData();

  assert.deepEqual(Array.from(env.storageCalls.get[0]), expectedKeys);
  assert.deepEqual(JSON.parse(JSON.stringify(stored)), {
    customPresets: [], customStyles: [], favorites: [], recents: [], cameraSets: [],
  });
});

test("clears the reading status after successfully opening a task panel", async () => {
  const env = createEnvironment();
  const panel = await env.panel.openForNode("task-status");

  assert.equal(panel.querySelector(".image-control-panel__status").textContent, "");
});

test("loading and resaving a camera set creates a fresh stable id and name", async () => {
  const env = createEnvironment();
  const cameraKey = env.panel.STORAGE_KEYS.cameraSets;
  const original = {
    id: "camera-existing",
    name: "已有组合",
    ...env.context.__jsbImageControlPolicy.CAMERA_CATALOG.initial,
  };
  env.storage[cameraKey] = [original];

  const panel = await env.panel.openForNode("task-camera");
  panel.querySelector('[data-main-tab="camera"]').click();
  panel.querySelectorAll("button").find((button) => button.textContent === "载入").click();
  const nameInput = panel.querySelector('[aria-label="摄影组合名称"]');
  assert.ok(nameInput);
  nameInput.value = "新组合";
  panel.querySelectorAll("button").find((button) => button.textContent === "保存组合").click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(env.storage[cameraKey].length, 2);
  assert.equal(env.storage[cameraKey][1].id, "camera-generated-id");
  assert.equal(env.storage[cameraKey][1].name, "新组合");
});

test("applies a prompt only to the bound task through the native setter and bubbling events", () => {
  const env = createEnvironment();
  const first = makeTask(env.document, "task-a", "first prompt");
  const second = makeTask(env.document, "task-b", "second prompt");
  first.prompt.setterCalls = 0;
  second.prompt.setterCalls = 0;

  assert.equal(env.panel.applyPromptToNode("task-b", "added prompt"), true);
  assert.equal(first.prompt.value, "first prompt");
  assert.equal(second.prompt.value, "second prompt\n\nadded prompt");
  assert.equal(first.prompt.setterCalls, 0);
  assert.equal(second.prompt.setterCalls, 1);
  assert.deepEqual(second.prompt.dispatched.map((event) => [event.type, event.bubbles]), [["input", true], ["change", true]]);
  assert.equal(env.panel.applyPromptToNode("missing-task", "ignored"), false);
});

test("preset galleries render local preview assets without remote URLs", async () => {
  const env = createEnvironment();
  const panel = await env.panel.openForNode("task-preview", "presets");
  const filterPreviews = panel.querySelectorAll(".image-control-panel__thumbnail");
  assert.ok(filterPreviews.length > 0);
  assert.ok(filterPreviews.every((image) => image.getAttribute("src") === "assets/image-controls/filter-gallery-reference.webp"));
  assert.ok(filterPreviews.every((image) => image.loading === "lazy" && image.decoding === "async"));
  assert.ok(filterPreviews.every((image) => !/^https?:/i.test(image.getAttribute("src"))));

  panel.querySelector('[data-preset-tab="function"]').click();
  const functionPreview = panel.querySelector('[data-preview-tile="1"]');
  assert.ok(functionPreview);
  assert.match(functionPreview.style.backgroundImage, /function-gallery-atlas\.webp/);
  assert.doesNotMatch(functionPreview.style.backgroundImage, /https?:/i);

  const stylePanel = await env.panel.openForNode("task-style", "styles");
  const stylePreviews = stylePanel.querySelectorAll(".image-control-panel__sprite-preview");
  assert.ok(stylePreviews.some((preview) => /style-gallery-landscape\.webp/.test(preview.style.backgroundImage)));
  assert.ok(Array.from(stylePreviews).every((preview) => /assets\/image-controls\/.*\.webp/.test(preview.style.backgroundImage)));
});

test("filter cards share the comparison scene and product presets use representative imagery", async () => {
  const env = createEnvironment();
  const panel = await env.panel.openForNode("task-preview", "presets");
  const filterPreviews = panel.querySelectorAll(".image-control-panel__thumbnail");
  assert.ok(filterPreviews.length > 1);
  assert.ok(filterPreviews.every((image) => image.getAttribute("src") === "assets/image-controls/filter-gallery-reference.webp"));

  panel.querySelector('[data-preset-tab="function"]').click();
  const productPreview = panel.querySelector('[data-preview-tile="1"]');
  assert.ok(productPreview);
  assert.match(productPreview.style.backgroundImage, /function-gallery-atlas\.webp/);
});

test("panel styles keep content scrollable, previews proportional, and keyboard focus visible", () => {
  assert.match(panelCss, /overflow-y:\s*auto\s*;/);
  assert.match(panelCss, /object-fit:\s*cover\s*;/);
  assert.match(panelCss, /:focus-visible/);
  assert.match(panelCss, /var\(--accent|#[0-9a-f]{3,8}\b/i);
});

test("camera catalogs expose a broad set of uniquely identified models and preview look keys", () => {
  const env = createEnvironment();
  const catalog = env.context.__jsbImageControlPolicy.CAMERA_CATALOG;
  assert.equal(catalog.cameras.length, 40);
  assert.ok(catalog.lenses.length >= 36);
  assert.ok(catalog.focalLengths.length >= 40);
  assert.ok(catalog.apertures.length >= 24);
  assert.ok(catalog.focalLengths.some((item) => item.id === "14mm"));
  assert.ok(catalog.focalLengths.some((item) => item.id === "300mm"));
  for (const group of [catalog.cameras, catalog.lenses, catalog.focalLengths, catalog.apertures]) {
    assert.equal(new Set(group.map((item) => item.id)).size, group.length);
    assert.ok(group.every((item) => item.id && item.name && item.previewKey));
  }
  assert.deepEqual(
    [catalog.cameras[0].id, catalog.cameras[1].id, catalog.cameras[2].id],
    ["camera-standard", "camera-medium", "camera-film"],
  );
  assert.deepEqual(
    [catalog.lenses[0].id, catalog.lenses[1].id, catalog.lenses[2].id],
    ["lens-prime", "lens-portrait", "lens-macro"],
  );
  const prompt = env.context.__jsbImageControlPolicy.cameraPrompt({
    ...catalog.initial,
    enabled: true,
    camera: catalog.cameras[25].id,
    lens: catalog.lenses[25].id,
    focalLength: "280mm",
    aperture: "f1.2",
  });
  assert.ok(prompt.includes(catalog.cameras[25].name));
  assert.ok(prompt.includes(catalog.lenses[25].name));
  assert.ok(prompt.includes("280mm"));
  assert.ok(prompt.includes("f/1.2"));
});

test("camera and lens catalogs filter by brand or model and report empty matches", async () => {
  const env = createEnvironment();
  const policy = env.context.__jsbImageControlPolicy;
  const panel = await env.panel.openForNode("task-camera", "camera");
  const cameraSearch = panel.querySelector(".image-control-panel__camera-search");
  assert.ok(cameraSearch);
  const cameraBrand = policy.CAMERA_CATALOG.cameras.find((item) => item.brand).brand;
  cameraSearch.value = cameraBrand;
  cameraSearch.dispatchEvent({ type: "input" });
  const cameraOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="camera"]');
  const cameraMatches = cameraOptions.querySelectorAll("[data-camera-option]");
  assert.ok(cameraMatches.length > 0 && cameraMatches.length < policy.CAMERA_CATALOG.cameras.length);
  assert.match(panel.querySelector(".image-control-panel__camera-match-count").textContent, new RegExp(`${cameraMatches.length}`));

  panel.querySelector('[data-camera-category-tab="lens"]').click();
  const lensSearch = panel.querySelector(".image-control-panel__camera-search");
  const lensBrand = policy.CAMERA_CATALOG.lenses.find((item) => item.brand).brand;
  lensSearch.value = lensBrand;
  lensSearch.dispatchEvent({ type: "input" });
  const lensOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="lens"]');
  const lensMatches = lensOptions.querySelectorAll("[data-camera-option]");
  assert.ok(lensMatches.length > 0 && lensMatches.length < policy.CAMERA_CATALOG.lenses.length);

  lensSearch.value = "不存在的镜头";
  lensSearch.dispatchEvent({ type: "input" });
  const emptyLensOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="lens"]');
  assert.equal(emptyLensOptions.querySelectorAll("[data-camera-option]").length, 0);
  assert.match(emptyLensOptions.querySelector(".image-control-panel__empty").textContent, /没有匹配/);

  panel.querySelector('[data-camera-category-tab="focalLength"]').click();
  const focalSearch = panel.querySelector(".image-control-panel__camera-search");
  focalSearch.value = "135mm";
  focalSearch.dispatchEvent({ type: "input" });
  const focalOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="focalLength"]');
  assert.equal(focalOptions.querySelectorAll("[data-camera-option]").length, 1);

  panel.querySelector('[data-camera-category-tab="aperture"]').click();
  const apertureSearch = panel.querySelector(".image-control-panel__camera-search");
  apertureSearch.value = "f/22";
  apertureSearch.dispatchEvent({ type: "input" });
  const apertureOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="aperture"]');
  assert.equal(apertureOptions.querySelectorAll("[data-camera-option]").length, 1);
  apertureSearch.value = "不存在的光圈";
  apertureSearch.dispatchEvent({ type: "input" });
  const emptyApertureOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="aperture"]');
  assert.equal(emptyApertureOptions.querySelectorAll("[data-camera-option]").length, 0);
  assert.match(emptyApertureOptions.querySelector(".image-control-panel__empty").textContent, /没有匹配/);
});

test("camera and lens selections expose distinct look keys on thumbnails and the main preview", async () => {
  const env = createEnvironment();
  const policy = env.context.__jsbImageControlPolicy;
  const panel = await env.panel.openForNode("task-camera", "camera");
  const cameraOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="camera"]');
  const cameraLookKeys = cameraOptions.querySelectorAll(".image-control-panel__camera-option-thumb")
    .map((thumb) => thumb.getAttribute("data-preview-key"));
  assert.ok(new Set(cameraLookKeys).size >= 4);

  const preview = panel.querySelector(".image-control-panel__scene-preview--camera");
  assert.equal(preview.getAttribute("data-camera-look"), policy.CAMERA_CATALOG.cameras[0].previewKey);
  const secondCamera = cameraOptions.querySelectorAll("[data-camera-option]")[1];
  secondCamera.click();
  assert.notEqual(
    panel.querySelector(".image-control-panel__scene-preview--camera").getAttribute("data-camera-look"),
    policy.CAMERA_CATALOG.cameras[0].previewKey,
  );

  panel.querySelector('[data-camera-category-tab="lens"]').click();
  const lensOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="lens"]');
  const lensLookKeys = lensOptions.querySelectorAll(".image-control-panel__camera-option-thumb")
    .map((thumb) => thumb.getAttribute("data-preview-key"));
  assert.ok(new Set(lensLookKeys).size >= 4);
  assert.equal(
    panel.querySelector(".image-control-panel__scene-preview--camera").getAttribute("data-lens-look"),
    policy.CAMERA_CATALOG.lenses[0].previewKey,
  );

  panel.querySelector('[data-camera-category-tab="focalLength"]').click();
  const focalOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="focalLength"]');
  const focalInitial = panel.querySelector(".image-control-panel__scene-preview--camera").getAttribute("data-focal-length");
  focalOptions.querySelectorAll("[data-camera-option]").at(-1).click();
  assert.notEqual(
    panel.querySelector(".image-control-panel__scene-preview--camera").getAttribute("data-focal-length"),
    focalInitial,
  );

  panel.querySelector('[data-camera-category-tab="aperture"]').click();
  const apertureOptions = panel.querySelector('.image-control-panel__camera-options[data-camera-category="aperture"]');
  const apertureInitial = panel.querySelector(".image-control-panel__scene-preview--camera").getAttribute("data-aperture");
  apertureOptions.querySelectorAll("[data-camera-option]").at(-1).click();
  assert.notEqual(
    panel.querySelector(".image-control-panel__scene-preview--camera").getAttribute("data-aperture"),
    apertureInitial,
  );
});

test("camera layout keeps a wide 2:1 preview and scrollable model lists at narrow heights", () => {
  assert.match(panelCss, /is-camera-view\s*\{[^}]*width:\s*min\(520px/s);
  assert.match(panelCss, /scene-preview--camera[^}]*width:\s*min\(490px/s);
  assert.match(panelCss, /camera-options[^}]*max-height:\s*\d+px/s);
  assert.match(panelCss, /camera-options[^}]*overflow-y:\s*auto/s);
  assert.match(panelCss, /camera-option-thumb[^}]*width:\s*6\d+px/s);
  assert.match(panelCss, /scene-image[^}]*aspect-ratio:\s*2\s*\/\s*1/s);
  assert.match(panelCss, /is-camera-view\s*\{[^}]*--accent:\s*#d8d8d8/s);
  assert.doesNotMatch(panelCss, /\bgreen\b/i);
});

test("focal length preview uses a safe stepped crop from wide scene to long portrait", () => {
  const scaleOf = (focalLength) => {
    const match = panelCss.match(new RegExp(
      `data-focal-length="${focalLength}"[^}]*--camera-scale:\\s*([0-9.]+)`,
      "s",
    ));
    assert.ok(match, `missing crop scale for ${focalLength}`);
    return Number(match[1]);
  };
  const wide = scaleOf("8mm");
  const normal = scaleOf("50mm");
  const portrait = scaleOf("135mm");
  const tele = scaleOf("200mm");
  const superTele = scaleOf("280mm");
  const extremeTele = scaleOf("300mm");
  assert.ok(wide < normal);
  assert.ok(normal < portrait);
  assert.ok(portrait < tele);
  assert.ok(tele < superTele);
  assert.ok(superTele < extremeTele);
  assert.ok(extremeTele - wide >= 0.8);
  for (const focalLength of ["135mm", "200mm", "280mm", "300mm"]) {
    const rule = new RegExp(
      `data-focal-length="${focalLength}"[^}]*--camera-position-x:\\s*50%[^}]*--camera-position-y:\\s*2[5-9]%`,
      "s",
    );
    assert.match(panelCss, rule, `portrait subject position missing for ${focalLength}`);
  }
});
