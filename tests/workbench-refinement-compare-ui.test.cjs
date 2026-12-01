const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const moduleUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/ui/refinementCompareView.mjs")).href;

class MockElement {
  constructor(ownerDocument, tagName) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.firstChild = null;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      this.children.push(node);
      if (!this.firstChild) this.firstChild = node;
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.firstChild = null;
    this.append(...nodes);
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event) {
    event.target ||= this;
    for (const fn of this.listeners.get(event.type) || []) fn(event);
  }
  click() { this.dispatchEvent({ type: "click", target: this }); }
  matches(selector) {
    const m = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (!m) return false;
    return this.attributes.has(m[1]) && (m[2] === undefined || this.getAttribute(m[1]) === m[2]);
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeMockEnv() {
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    activeElement: null,
    visibilityState: "visible",
    createElement(tag) { return new MockElement(doc, tag); },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      docListeners.set(type, (docListeners.get(type) || []).filter((f) => f !== fn));
    },
    emit(type, event) {
      for (const fn of docListeners.get(type) || []) fn(event);
    }
  };
  const win = {
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      winListeners.set(type, (winListeners.get(type) || []).filter((f) => f !== fn));
    },
    emit(type, event = {}) {
      for (const fn of winListeners.get(type) || []) fn(event);
    }
  };
  return { doc, win };
}

test("compare view supports slider, hold-space peek with textarea bypass and blur reset, and tile rerun", async () => {
  const { createRefinementCompareView } = await import(moduleUrl);
  const { doc, win } = makeMockEnv();
  const rerunCalls = [];
  const heatmapCalls = [];
  const view = createRefinementCompareView({
    document: doc,
    window: win,
    job: { jobId: "job-1", kind: "grid", sourceWidth: 1000, sourceHeight: 1000 },
    tiles: [
      { tileId: "r1c1", status: "completed", selectedForRun: true, coreRect: { x: 0, y: 0, width: 500, height: 1000 } }
    ],
    sourceUrl: "blob:source",
    composedUrl: "blob:composed",
    diffHeatmap: { tileDiffStats: [{ tileId: "r1c1", maxDiff: 42 }], hotPixelRatio: 0.1 },
    onRequestHeatmap: (payload) => heatmapCalls.push(payload),
    onRerunTile: (tileId) => rerunCalls.push(tileId)
  });

  const slider = view.element.querySelector("[data-compare-slider]");
  slider.value = "72";
  slider.dispatchEvent({ type: "input" });
  assert.equal(view.getState().splitPercent, 72);
  assert.equal(view.element.querySelector("[data-compare-after-wrap]").style.clipPath, "inset(0 0 0 72%)");

  // Space ignored inside textarea
  doc.emit("keydown", { code: "Space", target: { tagName: "TEXTAREA" } });
  assert.equal(view.getState().peekingOriginal, false);

  // Hold space switches to before image, blur restores
  let prevented = false;
  doc.emit("keydown", { code: "Space", target: { tagName: "DIV" }, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(view.getState().peekingOriginal, true);
  assert.equal(view.element.querySelector("[data-compare-after-wrap]").style.clipPath, "inset(0 0 0 0%)");
  win.emit("blur");
  assert.equal(view.getState().peekingOriginal, false);

  // Toggle heatmap requests calculation
  view.element.querySelector("[data-compare-heatmap-toggle]").click();
  assert.equal(heatmapCalls.length, 1);

  // Toggle seams and click tile to rerun
  view.element.querySelector("[data-compare-seams-toggle]").click();
  view.element.querySelector('[data-compare-tile-box="r1c1"]').click();
  view.element.querySelector('[data-action="rerun-refinement-tile"]').click();
  assert.deepEqual(rerunCalls, ["r1c1"]);

  view.destroy();
});
