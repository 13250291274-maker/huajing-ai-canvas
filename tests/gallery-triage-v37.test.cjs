"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/ui/galleryPanel.mjs");

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((entry) => entry !== fn));
  }
  dispatchEvent(event) {
    event.target ||= this;
    for (const fn of (this.listeners.get(event.type) || []).slice()) fn(event);
  }
}

class FakeElement extends FakeEventTarget {
  constructor(doc, tagName) {
    super();
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.style = {};
    this.className = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.textContent = "";
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.scrollWidth = 1000;
    this.scrollHeight = 1000;
    this.clientWidth = 400;
    this.clientHeight = 400;
    this.naturalWidth = 1200;
    this.naturalHeight = 900;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (!n || typeof n === "string") continue;
      n.remove();
      n.parentElement = this;
      this.children.push(n);
    }
  }
  prepend(...nodes) {
    for (const n of nodes.reverse()) {
      if (!n || typeof n === "string") continue;
      n.remove();
      n.parentElement = this;
      this.children.unshift(n);
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "class") this.className = String(value);
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  click() {
    if (this.disabled) return;
    this.dispatchEvent({ type: "click", preventDefault() {} });
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  getClientRects() {
    return this.hidden ? [] : [{ width: 100, height: 30 }];
  }
  matches(selector) {
    if (selector.startsWith("[")) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
      if (!m) return false;
      return m[2] === undefined ? this.attributes.has(m[1]) : this.getAttribute(m[1]) === m[2];
    }
    if (selector.startsWith(".")) {
      return this.className.split(/\s+/).includes(selector.slice(1));
    }
    return this.tagName === selector.toUpperCase();
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeDocument extends FakeEventTarget {
  constructor() {
    super();
    this.activeElement = null;
  }
  createElement(tag) {
    return new FakeElement(this, tag);
  }
}

function makeItems() {
  return [
    { id: "r1", resultId: "r1", projectId: "p1", type: "image", title: "主图A", assetId: "a1", width: 1200, height: 1200 },
    { id: "r2", resultId: "r2", projectId: "p1", type: "image", title: "主图B", assetId: "a2", width: 1200, height: 1200 },
    { id: "r3", resultId: "r3", projectId: "p1", type: "image", title: "主图C", assetId: "a3", width: 1200, height: 1200 },
    { id: "r4", resultId: "r4", projectId: "p1", type: "image", title: "主图D", assetId: "a4", width: 1200, height: 1200 },
  ];
}

test("gallery lightbox triage supports counter, Space/X selection, 1/0/Z zoom, B backdrop, Home/End and F favorite", async () => {
  const { createGalleryPanel } = await import(pathToFileURL(modulePath).href);
  const document = new FakeDocument();
  const root = document.createElement("main");
  const favorited = [];
  const panel = createGalleryPanel({
    document,
    async onAction(action, payload) {
      if (action === "load-gallery-original" || action === "load-gallery-thumbnail") {
        return { url: "blob:fake-" + payload.item.id };
      }
      if (action === "favorite-result") {
        favorited.push(payload.resultId);
        return { status: "ok", favorite: { id: "fav-" + payload.resultId } };
      }
      return { status: "ok" };
    },
  });

  panel.render(root, { currentProjectId: "p1", galleryProjectId: "p1", galleryResults: makeItems() });

  // Open first item in lightbox
  root.querySelector('[data-gallery-open="r1"]').click();
  await new Promise((r) => setTimeout(r, 0));

  const viewer = () => root.querySelector("[data-gallery-viewer]");
  assert.equal(viewer().querySelector("[data-gallery-viewer-counter]").textContent, "1 / 4");
  assert.equal(viewer().querySelector("[data-gallery-viewer-select]").textContent, "勾选");

  // Press Space to select r1
  document.dispatchEvent({ type: "keydown", key: " ", preventDefault() {} });
  assert.equal(viewer().querySelector("[data-gallery-viewer-select]").textContent, "已选 #1");
  assert.equal(root.querySelector('[data-gallery-select="r1"]').checked, true);
  assert.equal(root.querySelector("[data-gallery-selection-count]").textContent, "已选 1 项");

  // Press End to jump to r4
  document.dispatchEvent({ type: "keydown", key: "End", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(viewer().querySelector("[data-gallery-viewer-counter]").textContent, "4 / 4");

  // Press X to select r4
  document.dispatchEvent({ type: "keydown", key: "x", preventDefault() {} });
  assert.equal(viewer().querySelector("[data-gallery-viewer-select]").textContent, "已选 #2");
  assert.equal(root.querySelector("[data-gallery-selection-count]").textContent, "已选 2 项");

  // Press 1 -> actual, 0 -> fit, Z -> toggle actual
  document.dispatchEvent({ type: "keydown", key: "1", preventDefault() {} });
  assert.equal(viewer().getAttribute("data-scale"), "actual");
  document.dispatchEvent({ type: "keydown", key: "0", preventDefault() {} });
  assert.equal(viewer().getAttribute("data-scale"), "fit");
  document.dispatchEvent({ type: "keydown", key: "z", preventDefault() {} });
  assert.equal(viewer().getAttribute("data-scale"), "actual");

  // Press B twice: dark -> checker -> light
  document.dispatchEvent({ type: "keydown", key: "b", preventDefault() {} });
  assert.equal(viewer().getAttribute("data-backdrop"), "checker");
  document.dispatchEvent({ type: "keydown", key: "B", preventDefault() {} });
  assert.equal(viewer().getAttribute("data-backdrop"), "light");

  // Press F to favorite r4
  document.dispatchEvent({ type: "keydown", key: "f", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(favorited, ["r4"]);
  assert.equal(viewer().querySelector("[data-gallery-viewer-favorite]").textContent, "已收藏");

  // Press Home to return to r1
  document.dispatchEvent({ type: "keydown", key: "Home", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(viewer().querySelector("[data-gallery-viewer-counter]").textContent, "1 / 4");
  assert.equal(viewer().querySelector("[data-gallery-viewer-select]").textContent, "已选 #1");
});

test("gallery grid Shift+Click selects and deselects contiguous ranges", async () => {
  const { createGalleryPanel } = await import(pathToFileURL(modulePath).href);
  const document = new FakeDocument();
  const root = document.createElement("main");
  const panel = createGalleryPanel({ document, onAction: () => ({ status: "ok" }) });

  panel.render(root, { currentProjectId: "p1", galleryProjectId: "p1", galleryResults: makeItems() });

  const box = (id) => root.querySelector(`[data-gallery-select="${id}"]`);
  const toggle = (id, checked, shiftKey = false) => {
    const el = box(id);
    el.dispatchEvent({ type: "click", shiftKey });
    el.checked = checked;
    el.dispatchEvent({ type: "change" });
  };

  // Click r1 then Shift+Click r3 -> r1, r2, r3 selected
  toggle("r1", true, false);
  toggle("r3", true, true);
  assert.deepEqual(
    ["r1", "r2", "r3", "r4"].map((id) => box(id).checked),
    [true, true, true, false]
  );

  // Reverse Shift+Click: click r4 (checked) then Shift+Click r2 (unchecked) -> r2, r3, r4 unchecked
  toggle("r4", true, false);
  toggle("r2", false, true);
  assert.deepEqual(
    ["r1", "r2", "r3", "r4"].map((id) => box(id).checked),
    [true, false, false, false]
  );
});
