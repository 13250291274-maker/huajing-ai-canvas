"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadModule(rel) {
  return import(pathToFileURL(path.resolve(__dirname, rel)).href);
}

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.disabled = false;
    this.hidden = false;
    this.checked = false;
    this.draggable = false;
    this.parentNode = null;
    this.classList = {
      add: (...names) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        names.forEach((n) => set.add(n));
        this.className = [...set].join(" ");
      },
      remove: (...names) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        names.forEach((n) => set.delete(n));
        this.className = [...set].join(" ");
      },
      toggle: (name) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const had = set.has(name);
        if (had) set.delete(name); else set.add(name);
        this.className = [...set].join(" ");
        return !had;
      },
      contains: (name) => this.className.split(/\s+/).includes(name),
    };
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node == null) continue;
      if (typeof node === "string") { this.textContent += node; continue; }
      node.parentNode = this;
      this.children.push(node);
    }
  }
  prepend(...nodes) {
    for (const node of nodes.reverse()) {
      if (node && typeof node !== "string") {
        node.parentNode = this;
        this.children.unshift(node);
      }
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) { this.attributes.set(k, String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) { this.attributes.delete(k); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatch(type, event = {}) {
    event.preventDefault ||= () => {};
    for (const fn of this.listeners.get(type) || []) fn(event);
    if (type === "click" && typeof this.onclick === "function") return this.onclick(event);
    if (type === "input" && typeof this.oninput === "function") return this.oninput(event);
  }
  click() { return this.dispatch("click", {}); }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  contains(node) {
    if (node === this) return true;
    return this.children.some((c) => c.contains?.(node));
  }
  walk(fn) {
    fn(this);
    for (const c of this.children) c.walk?.(fn);
  }
  querySelectorAll(selector) {
    const out = [];
    const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    const classMatch = /^\.([a-zA-Z0-9_-]+)$/.exec(selector);
    this.walk((el) => {
      if (attrMatch) {
        const [, k, v] = attrMatch;
        if (v === undefined ? el.attributes.has(k) : el.getAttribute(k) === v) out.push(el);
      } else if (classMatch) {
        if (el.classList.contains(classMatch[1])) out.push(el);
      } else if (/^[a-zA-Z0-9]+$/.test(selector)) {
        if (el.tagName === selector.toUpperCase()) out.push(el);
      }
    });
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function createFakeDocument() {
  const body = new FakeElement("body");
  return {
    body,
    createElement(tag) { return new FakeElement(tag); },
    addEventListener() {},
    removeEventListener() {},
  };
}

test("gallery review view supports move-to-bottom, batch sort modes, and drag-and-drop reorder", async () => {
  const { createGalleryPanel } = await loadModule("../renderer/canvas/workbench/ui/galleryPanel.mjs");
  const document = createFakeDocument();
  const host = document.createElement("div");
  const panel = createGalleryPanel({
    document,
    onAction: () => ({ status: "ok" }),
  });

  panel.render(host, {
    currentProjectId: "p1",
    galleryProjectId: "p1",
    galleryResults: [
      { id: "1", resultId: "r1", projectId: "p1", type: "image", title: "海报 10", assetId: "a1", date: "2026-03-02T10:00:00Z" },
      { id: "2", resultId: "r2", projectId: "p1", type: "image", title: "海报 2", assetId: "a2", date: "2026-03-05T10:00:00Z" },
      { id: "3", resultId: "r3", projectId: "p1", type: "image", title: "海报 1", assetId: "a3", date: "2026-03-01T10:00:00Z" },
    ],
  });

  // Select all 3 items then enter review mode
  host.querySelector('[data-action="select-gallery-page"]').click();
  host.querySelector('[data-action="review-gallery-selection"]').click();

  const titles = () => host.querySelectorAll(".hj-gallery__title").map((el) => el.textContent);
  assert.deepEqual(titles(), ["海报 10", "海报 2", "海报 1"]);

  // Move first item to bottom using "last"
  const lastButtons = host.querySelectorAll('[data-gallery-order="last"]');
  assert.equal(lastButtons.length, 3);
  assert.equal(lastButtons[0].disabled, false);
  assert.equal(lastButtons[2].disabled, true);
  lastButtons[0].click();
  assert.deepEqual(titles(), ["海报 2", "海报 1", "海报 10"]);

  // Sort by name (numeric natural order: 海报 1, 海报 2, 海报 10)
  host.querySelector('[data-review-sort="name"]').click();
  assert.deepEqual(titles(), ["海报 1", "海报 2", "海报 10"]);

  // Sort by newest date
  host.querySelector('[data-review-sort="newest"]').click();
  assert.deepEqual(titles(), ["海报 2", "海报 10", "海报 1"]);

  // Sort by oldest date
  host.querySelector('[data-review-sort="oldest"]').click();
  assert.deepEqual(titles(), ["海报 1", "海报 10", "海报 2"]);

  // Reverse order
  host.querySelector('[data-review-sort="reverse"]').click();
  assert.deepEqual(titles(), ["海报 2", "海报 10", "海报 1"]);

  // Drag-and-drop card 0 onto card 2
  const cards = host.querySelectorAll(".hj-gallery__card");
  assert.equal(cards[0].draggable, true);
  cards[0].dispatch("dragstart", { dataTransfer: { setData() {} } });
  cards[2].dispatch("dragover", {});
  assert.equal(cards[2].classList.contains("is-drag-over"), true);
  cards[2].dispatch("drop", {});
  cards[0].dispatch("dragend", {});
  assert.deepEqual(titles(), ["海报 10", "海报 1", "海报 2"]);

  panel.dispose();
});

test("proofBook supports copy-summary message, auto-fill code, and duplicate pick notice", async () => {
  const { openProofBook, buildProofShareMessage } = await loadModule("../renderer/canvas/workbench/ui/proofBook.mjs");
  const { proofCode } = await loadModule("../renderer/canvas/workbench/domain/proofBook.mjs");
  const document = createFakeDocument();
  const host = document.createElement("div");

  const refs = [
    { origin: "project-result", projectId: "p1", resultId: "r1", assetId: "a1" },
    { origin: "project-result", projectId: "p1", resultId: "r2", assetId: "a2" },
    { origin: "project-result", projectId: "p1", resultId: "r3", assetId: "a3" },
  ];
  const expectedCode = await proofCode("p1", refs);

  // Mock navigator.clipboard
  let copiedText = "";
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { async writeText(text) { copiedText = text; } } },
  });

  try {
    const close = openProofBook({
      document,
      host,
      projectId: "p1",
      row: { name: "秋装主图", refs },
      send: async () => ({ status: "ok" }),
      savePicks() {},
      onClose() {},
    });

    const titleInput = host.querySelector('[data-proof="title"]');
    titleInput.value = "秋装上新选片";
    await host.querySelector('[data-proof="copy-summary"]').click();
    assert.equal(copiedText, buildProofShareMessage("秋装上新选片", expectedCode, 3));
    assert.match(copiedText, new RegExp(expectedCode));

    // Switch to feedback tab and auto-fill code
    host.querySelector('[data-proof="feedback"]').click();
    await host.querySelector('[data-proof="fill-code"]').click();
    assert.equal(host.querySelector('[data-proof="code"]').value, expectedCode);

    // Duplicate pick notice
    const picks = host.querySelector('[data-proof="picks"]');
    picks.value = "2、1、2-3";
    picks.dispatch("input");
    const statusTexts = host.querySelectorAll("p").map((p) => p.textContent);
    assert.ok(statusTexts.some((t) => t.includes("已选 3 张（已自动去重 1 项） · 2、1、3")));

    picks.value = "1、3";
    picks.dispatch("input");
    const uniqueTexts = host.querySelectorAll("p").map((p) => p.textContent);
    assert.ok(uniqueTexts.some((t) => t === "已选 2 张 · 1、3"));

    close();
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, "navigator", originalNavigator);
    else delete globalThis.navigator;
  }
});
