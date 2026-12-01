const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "sliceTool.js"), "utf8");

function sourceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected sliceTool to contain ${startMarker.trim()}`);
  return source.slice(start, end);
}

test("creates refinement task cards at the reserved flow position after the viewport changes", async () => {
  const waitForElementStart = source.indexOf("  function waitForElement(");
  const waitForElement = waitForElementStart >= 0
    ? sourceBetween("  function waitForElement(", "\n  function setNativeValue(")
    : "";
  const createTask = sourceBetween("  async function createRefinementTask(", "\n  function blobFromBase64(");
  const position = { x: 740, y: 520 };
  const flowPoint = { x: 70, y: 60 };
  let dispatched = null;
  let menuAvailable = false;
  let menuObserver = null;
  let menuClicked = false;
  let toolbarClicks = 0;
  const pane = {
    getBoundingClientRect() { return { left: 100, top: 200 }; },
    dispatchEvent(event) {
      dispatched = event;
      queueMicrotask(() => {
        menuAvailable = true;
        menuObserver?.callback();
      });
      return true;
    }
  };
  const addButton = { disabled: false, click() { toolbarClicks += 1; } };
  const menuItem = { click() { menuClicked = true; } };
  const prompt = { value: "" };
  const taskNode = { querySelector(selector) { return selector === "textarea.task-prompt" ? prompt : null; } };
  const global = {
    document: {
      querySelector(selector) {
        if (selector === ".react-flow__pane") return pane;
        if (selector.includes("aria-label=\"新增生图节点\"")) return addButton;
        if (selector.includes("aria-label=\"新建任务\"") && menuAvailable) return menuItem;
        return null;
      }
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; menuObserver = this; }
      observe() {}
      disconnect() { if (menuObserver === this) menuObserver = null; }
    },
    setTimeout,
    clearTimeout,
    MouseEvent: class {
      constructor(type, options) { this.type = type; Object.assign(this, options); }
    },
    __jsbSlicePolicy: { buildRefinementPrompt: () => "refine prompt" },
    __jsbSliceLayoutPolicy: {
      flowPointToClientPoint(point, paneRect, transform) {
        return {
          x: paneRect.left + transform.translateX + point.x * transform.scale,
          y: paneRect.top + transform.translateY + point.y * transform.scale
        };
      }
    }
  };
  const context = {
    global,
    viewportTransform: () => ({ scale: 2, translateX: 40, translateY: -20 }),
    TASK_WAIT_MS: 10000,
    taskNodes: () => [],
    nodeKey: () => "task-1",
    waitForNewTaskNode: async () => taskNode,
    setNativeValue(element, value) { element.value = value; },
    throwIfAborted() {},
    async sendRuntimeMessage() { return { accepted: true, promptPersisted: true }; }
  };
  vm.runInNewContext(`${waitForElement}\n${createTask}\nglobalThis.createTask = createRefinementTask`, context);

  await context.createTask({ row: 0, column: 0, sliceNodeId: "slice-1" }, {}, "project-1", null, {}, position, flowPoint);

  assert.ok(dispatched, "must dispatch a React Flow double-click at the reserved point");
  assert.equal(dispatched.type, "dblclick");
  assert.equal(dispatched.clientX, 280);
  assert.equal(dispatched.clientY, 300);
  assert.equal(dispatched.bubbles, true);
  assert.equal(menuClicked, true);
  assert.equal(toolbarClicks, 0);

  const planLayoutForSource = sourceBetween("  function planSliceLayoutForSource(", "\n  function focusSliceLayout(");
  assert.match(planLayoutForSource, /taskFlowPoint:\s*policy\.clientPointToFlowPoint/);
  const createBatch = sourceBetween("  async function createRefinementBatch(", "\n  async function cancelRefinementBatch(");
  assert.match(createBatch, /layout\.tiles\[index\]\.taskFlowPoint/);
});
