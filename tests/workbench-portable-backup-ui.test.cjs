"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const routerPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "ui", "router.mjs");
const panelsPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "ui", "studioPanels.mjs");

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.text = "";
    this.disabled = false;
  }
  set className(value) { this.class = value; }
  set type(value) { this.inputType = value; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = [...children]; }
  addEventListenerCall(name) { return this.listeners.get(name)?.({ target: this }); }
  get textContent() { return this.text + this.children.map((child) => child.textContent || "").join(""); }
  set textContent(value) { this.text = String(value); this.children = []; }
}

const fakeDocument = { createElement: (tagName) => new FakeElement(tagName) };

function descendants(element) {
  return [element, ...element.children.flatMap(descendants)];
}

test("backup view is navigable and presents export, restore, queue, and isolation guidance", async () => {
  const [{ createWorkbenchRouter, WORKBENCH_VIEWS }, { createStudioPanels }] = await Promise.all([
    import(pathToFileURL(routerPath)),
    import(pathToFileURL(panelsPath))
  ]);
  assert.ok(WORKBENCH_VIEWS.some(({ id }) => id === "backup"));
  const router = createWorkbenchRouter();
  assert.equal(router.navigate("backup").view, "backup");
  const actions = [];
  const panels = createStudioPanels({ document: fakeDocument, onAction: (action, payload) => actions.push({ action, payload }) });
  const container = new FakeElement("main");

  panels.render("backup", container, { backupBusy: false, backupTransfer: null });

  assert.match(container.textContent, /备份与恢复/);
  assert.match(container.textContent, /等待任务队列全部结束/);
  assert.match(container.textContent, /登录状态/);
  const buttons = descendants(container).filter((element) => element.getAttribute("data-action"));
  const exportButton = buttons.find((element) => element.getAttribute("data-action") === "export-portable-backup");
  const restoreButton = buttons.find((element) => element.getAttribute("data-action") === "restore-portable-backup");
  assert.ok(exportButton);
  assert.ok(restoreButton);
  exportButton.addEventListenerCall("click");
  restoreButton.addEventListenerCall("click");
  assert.deepEqual(actions.map(({ action }) => action), ["export-portable-backup", "restore-portable-backup"]);
});

test("backup view stays recovery-only when the persistent transfer journal cannot be verified", async () => {
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const panels = createStudioPanels({ document: fakeDocument, onAction() { assert.fail("must not offer a new transfer while locked"); } });
  const container = new FakeElement("main");
  panels.render("backup", container, { backupBusy: false, backupTransfer: null, backupGateError: "转移日志读取失败，画布写入保持暂停。" });

  assert.match(container.textContent, /画布资料锁仍开启/);
  assert.match(container.textContent, /转移日志读取失败/);
  assert.doesNotMatch(container.textContent, /导出便携备份/);
  assert.doesNotMatch(container.textContent, /选择备份并恢复/);
  assert.equal(descendants(container).filter((element) => element.getAttribute("data-action")).length, 0);
});

