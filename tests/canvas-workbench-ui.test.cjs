const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const canvasDir = path.join(__dirname, "..", "renderer", "canvas");
const shellPath = path.join(canvasDir, "workbench", "ui", "shell.mjs");
const bootstrapPath = path.join(canvasDir, "workbench", "bootstrap.mjs");
const coreWriteGateEntryPath = path.join(canvasDir, "workbench", "coreWriteGateEntry.mjs");
const entryCompatSource = fs.readFileSync(path.join(canvasDir, "entryCompat.js"), "utf8");
const commandDeckSource = fs.readFileSync(path.join(canvasDir, "commandDeck.js"), "utf8");
const htmlSource = fs.readFileSync(path.join(canvasDir, "index.html"), "utf8");
const coreWriteGateEntrySource = fs.readFileSync(coreWriteGateEntryPath, "utf8");

async function createBatchUi({ onCreateBatch = () => {}, onRecoverBatch = () => {}, onOpenProject = () => {}, onStudioAction = () => {} } = {}) {
  const { createWorkbenchShell } = await import(pathToFileURL(shellPath));
  const { createWorkbenchRouter } = await import(pathToFileURL(path.join(canvasDir, "workbench", "ui", "router.mjs")));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  document.body.append(canvasRoot);
  const router = createWorkbenchRouter();
  router.navigate("batches");
  const shell = createWorkbenchShell({
    document, host: document.body, canvasRoot, router, onCreateBatch, onRecoverBatch, onOpenProject, onStudioAction
  });
  shell.setCurrentProject({
    id: "project-a",
    name: "画布 A",
    graph: {
      nodes: [
        { id: "image-node-1", kind: "image", assetId: "asset-1", title: "参考图一" },
        { id: "image-node-2", kind: "image", assetId: "asset-2", title: "参考图二" },
        { id: "result-node-3", kind: "result", assetId: "asset-3", title: "上一张生成图" },
        { id: "file-node-4", kind: "file", assetId: "asset-4", name: "品牌文件" },
        { id: "duplicate-image-node-3", kind: "image", assetId: "asset-3", title: "重复引用" }
      ],
      edges: []
    }
  });
  shell.setWorkbenchBatches([]);
  shell.open();
  return { document, shell, router, mounted: document.getElementById("jsb-workbench") };
}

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
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.textContent = "";
    this.hidden = false;
    this.inert = false;
    this.disabled = false;
    this.id = "";
    this.className = "";
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      node.remove?.();
      node.parentElement = this;
      this.children.push(node);
    }
  }

  prepend(node) {
    node.remove?.();
    node.parentElement = this;
    this.children.unshift(node);
  }

  replaceChildren(...nodes) {
    for (const child of this.children) child.parentElement = null;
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
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "id") this.id = "";
    if (name === "class") this.className = "";
    if (name.startsWith("data-")) delete this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())];
  }

  addEventListener(type, callback) {
    const callbacks = this.listeners.get(type) || [];
    callbacks.push(callback);
    this.listeners.set(type, callbacks);
  }

  dispatchEvent(event) {
    event.target ||= this;
    event.defaultPrevented ||= false;
    event.preventDefault ||= () => { event.defaultPrevented = true; };
    return (this.listeners.get(event.type) || []).map((callback) => callback(event));
  }

  async click() {
    await Promise.all(this.dispatchEvent({ type: "click", target: this }).map((value) => Promise.resolve(value)));
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  contains(node) {
    return node === this || this.children.some((child) => child.contains(node));
  }

  matches(selector) {
    if (selector.startsWith("#")) return this.id === selector.slice(1);
    if (selector === "button") return this.tagName === "BUTTON";
    if (selector === "input") return this.tagName === "INPUT";
    if (selector === "select") return this.tagName === "SELECT";
    if (selector === ".topbar-actions") return this.className.split(/\s+/).includes("topbar-actions");
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attr) return this.attributes.has(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
    const dataAttr = selector.match(/^\[data-([\w-]+)="([^"]*)"\]$/);
    if (dataAttr) return this.getAttribute("data-" + dataAttr[1]) === dataAttr[2];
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

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
}

class FakeDocument {
  constructor() {
    this.listeners = new Map();
    this.body = new FakeElement(this, "body");
    this.documentElement = new FakeElement(this, "html");
    this.activeElement = this.body;
  }

  createElement(tagName) {
    return new FakeElement(this, tagName);
  }

  getElementById(id) {
    return this.body.querySelector("#" + id);
  }

  querySelector(selector) {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector) {
    return this.body.querySelectorAll(selector);
  }

  addEventListener(type, callback) {
    const callbacks = this.listeners.get(type) || [];
    callbacks.push(callback);
    this.listeners.set(type, callbacks);
  }

  dispatchEvent(event) {
    event.target ||= this.activeElement;
    event.defaultPrevented ||= false;
    event.preventDefault ||= () => { event.defaultPrevented = true; };
    return (this.listeners.get(event.type) || []).map((callback) => callback(event));
  }

  contains(node) {
    return this.body.contains(node);
  }
}

test("workbench shell keeps navigation state and restores the canvas exactly", async () => {
  assert.ok(fs.existsSync(shellPath), "the workbench shell module must exist");
  const { createWorkbenchShell } = await import(pathToFileURL(shellPath));
  const { createWorkbenchRouter } = await import(pathToFileURL(path.join(canvasDir, "workbench", "ui", "router.mjs")));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  canvasRoot.inert = true;
  canvasRoot.setAttribute("aria-hidden", "false");
  canvasRoot.style.display = "grid";
  const previousFocus = document.createElement("button");
  document.body.append(canvasRoot, previousFocus);
  previousFocus.focus();
  const router = createWorkbenchRouter();
  const shell = createWorkbenchShell({ document, host: document.body, canvasRoot, router });

  assert.equal(shell.element.hidden, true);
  shell.element.querySelector('[data-view="tasks"]').click();
  router.setProject("project-1");
  router.setFilter("projects", "海报");
  router.select("task-7");
  shell.open();

  assert.equal(canvasRoot.hidden, true);
  assert.equal(canvasRoot.inert, true);
  assert.equal(canvasRoot.getAttribute("aria-hidden"), "true");
  document.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(shell.isOpen(), true, "Escape must not return to the canvas when no overlay is open");
  shell.close();
  assert.equal(shell.isOpen(), false);
  assert.equal(canvasRoot.hidden, false);
  assert.equal(canvasRoot.inert, true);
  assert.equal(canvasRoot.getAttribute("aria-hidden"), "false");
  assert.equal(canvasRoot.style.display, "grid");
  assert.equal(document.activeElement, previousFocus);

  shell.open();
  assert.deepEqual(router.getState(), {
    view: "tasks",
    projectId: "project-1",
    filters: { projects: "海报" },
    selectedId: "task-7",
    taskSelectedKey: null
  });
  shell.close();
});

test("workbench shell applies and edits versioned gallery workspace preferences", async () => {
  const { createWorkbenchShell } = await import(pathToFileURL(shellPath));
  const { createWorkbenchRouter } = await import(pathToFileURL(path.join(canvasDir, "workbench", "ui", "router.mjs")));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  document.body.append(canvasRoot);
  const saved = [];
  const shell = createWorkbenchShell({
    document, host: document.body, canvasRoot, router: createWorkbenchRouter(),
    uiPreferences: { version: 1, newGalleryEnabled: true, theme: "dark", density: "comfortable", sidebarCollapsed: false, detailsVisible: true },
    onUiPreferenceChange: async (name, value) => { saved.push([name, value]); return { version: 1, newGalleryEnabled: name === "newGalleryEnabled" ? value : true, theme: "dark", density: "comfortable", sidebarCollapsed: false, detailsVisible: true }; }
  });

  assert.equal(shell.element.dataset.uiVersion, "2");
  assert.equal(shell.element.dataset.theme, "dark");
  assert.equal(shell.element.dataset.density, "comfortable");
  shell.openSettings();
  const galleryToggle = shell.element.ownerDocument.querySelector('[data-ui-preference="newGalleryEnabled"]');
  assert.ok(galleryToggle);
  galleryToggle.checked = false;
  await Promise.all(galleryToggle.dispatchEvent({ type: "change" }));

  assert.deepEqual(saved, [["newGalleryEnabled", false]]);
  assert.equal(shell.element.dataset.uiVersion, "legacy");
});

test("workbench shell does not retain an unused topmost callback", () => {
  const source = fs.readFileSync(shellPath, "utf8");
  assert.equal(/hasModalAbove|isTopmost/.test(source), false);
});

test("bootstrap installs once, starts closed, and routes project actions through the canvas bridge", async () => {
  assert.ok(fs.existsSync(bootstrapPath), "the workbench bootstrap module must exist");
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  let currentProject = { id: "project-1", name: "旧项目", updatedAt: 10, graph: { nodes: [], edges: [] } };
  const calls = [];
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true, createProject: true, openProject: true }),
    listProjects: async () => [
      { id: "project-1", name: "旧项目", updatedAt: 10 },
      { id: "project-2", name: "海报", updatedAt: 20 }
    ],
    queryProject: async () => currentProject,
    openProject: async (id) => { calls.push(["open", id]); currentProject = { id, name: "海报", updatedAt: 20, graph: { nodes: [], edges: [] } }; },
    createProject: async (name) => { calls.push(["create", name]); currentProject = { id: "project-3", name, updatedAt: 30, graph: { nodes: [], edges: [] } }; return currentProject; },
  };
  const windowObject = { document, __jsbCanvasWorkbenchBridge: bridge };

  const api = installWorkbench(windowObject);
  assert.strictEqual(installWorkbench(windowObject), api);
  const mounted = document.body.children.filter((child) => child.id === "jsb-workbench");
  assert.equal(mounted.length, 1);
  assert.equal(mounted[0].hidden, true);

  await api.open();
  assert.equal(canvasRoot.hidden, true);
  assert.equal(mounted[0].querySelector('[data-project-id="project-1"]') !== null, true);
  mounted[0].querySelector('[data-project-id="project-2"]').click();
  await mounted[0].querySelector('[data-action="open-project"]').click();
  assert.deepEqual(calls, [["open", "project-2"]]);

  mounted[0].querySelector("[data-project-name]").value = "新画布";
  await mounted[0].querySelector('[data-action="create-project"]').click();
  assert.deepEqual(calls, [["open", "project-2"], ["create", "新画布"]]);
  assert.equal(api.getState().projectId, "project-3");

  api.close();
  assert.equal(canvasRoot.hidden, false);
});

test("disabling the workbench restores the canvas and leaves settings available to turn it back on", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const stored = new Map();
  const localStorage = {
    getItem(key) { return stored.get(key) ?? null; },
    setItem(key, value) { stored.set(key, value); }
  };
  const project = { id: "project-a", name: "原画布", updatedAt: 1, graph: { nodes: [], edges: [] } };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true }),
    listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
    queryProject: async () => project
  };
  const api = installWorkbench({ document, localStorage, __jsbCanvasWorkbenchBridge: bridge });
  await api.open();
  assert.equal(canvasRoot.hidden, true);

  api.openSettings();
  const settings = document.getElementById("jsb-workbench-settings");
  const workbenchSwitch = settings.querySelector('[data-feature-switch="workbench"]');
  workbenchSwitch.checked = false;
  await Promise.all(workbenchSwitch.dispatchEvent({ type: "change", target: workbenchSwitch }));
  assert.equal(api.isFeatureEnabled("workbench"), false);
  assert.equal(canvasRoot.hidden, false, "turning off the workbench must restore the existing canvas");
  assert.ok(stored.size > 0, "the switch must persist locally");

  const opened = await api.open();
  assert.equal(opened, false, "a disabled workbench must not reopen itself");
  assert.equal(document.getElementById("jsb-workbench-settings").hidden, false, "settings remain reachable for re-enabling");
  workbenchSwitch.checked = true;
  await Promise.all(workbenchSwitch.dispatchEvent({ type: "change", target: workbenchSwitch }));
  assert.equal(api.isFeatureEnabled("workbench"), true);
  await api.open();
  assert.equal(canvasRoot.hidden, true);
  api.close();
});

test("bootstrap surfaces a prepared journal even if the batch summary was already marked created", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const batch = { batchId: "batch-recovery", projectId: "project-a", projectName: "恢复测试", commandId: "command-recovery", planHash: "a".repeat(64), status: "created", updatedAt: 10 };
  const runtime = {
    async sendMessage(message) {
      if (message.type === "WORKBENCH_DB_READ" && message.operation === "listBatches") return { accepted: true, result: [batch] };
      if (message.type === "WORKBENCH_DB_READ" && message.operation === "listBatchItems") return { accepted: true, result: [{ batchId: batch.batchId, itemId: "item-a", taskId: "task-a", ordinal: 1, status: "created" }] };
      if (message.type === "WORKBENCH_DB_READ" && message.operation === "getCommand") return { accepted: true, result: { commandId: batch.commandId, batchId: batch.batchId, stage: "prepared", requestState: "unknown", planHash: batch.planHash } };
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 0, failedCount: 0, paused: false, sequence: 1, sequencePersisted: true } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, batches: [], sequence: 1, sequencePersisted: true };
      return { accepted: false, error: "unsupported" };
    },
    onMessage: { addListener() {}, removeListener() {} }
  };
  const project = { id: batch.projectId, name: "恢复测试", updatedAt: 10, graph: { nodes: [{ id: "task-a", kind: "task", name: "任务", status: "idle" }], edges: [] } };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true, createProject: true, openProject: true }),
    listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
    queryProject: async () => project,
    openProject: async () => project,
    createProject: async () => project
  };
  const api = installWorkbench({ document, chrome: { runtime }, __jsbCanvasWorkbenchBridge: bridge });
  await api.open();
  api.navigate("batches");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const mounted = document.getElementById("jsb-workbench");
  assert.ok(mounted.querySelectorAll('[data-action="recover-batch"]').some((button) => button.getAttribute("data-batch-id") === "batch-recovery"));
  api.close();
});

test("recovering a created batch restores its linked workflow", () => {
  const source = fs.readFileSync(bootstrapPath, "utf8");
  const start = source.indexOf("async function recoverBatch(");
  const end = source.indexOf("\n  function hasCapability", start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  assert.match(source.slice(start, end), /if \(result\?\.status === "created"\) \{[\s\S]*?await studioController\?\.restore\(\);/);
});

test("bootstrap connects workflow studio actions to persisted storage and task events", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const templates = [];
  const runtimeCalls = [];
  const runtimeListeners = new Set();
  const runtime = {
    async sendMessage(message) {
      runtimeCalls.push(message);
      if (message.type === "WORKBENCH_DB_READ") return { accepted: true, result: [] };
      if (message.type === "WORKBENCH_STUDIO_DB") {
        if (message.operation === "listCurrentTemplates") return { accepted: true, result: templates };
        if (message.operation === "listRuns") return { accepted: true, result: [] };
        if (message.operation === "createTemplate") {
          templates.push(message.template);
          return { accepted: true, result: message.template };
        }
        if (["listBatchMetadata", "listResultTags", "listFavoriteMetadata", "listCollections", "creativeListProjects"].includes(message.operation)) {
          return { accepted: true, result: [] };
        }
        return { accepted: true, result: message.template || null };
      }
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 0, failedCount: 0, paused: false, sequence: 1, sequencePersisted: true } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, batches: [], sequence: 1, sequencePersisted: true };
      return { accepted: true, result: {} };
    },
    onMessage: {
      addListener(listener) { runtimeListeners.add(listener); },
      removeListener(listener) { runtimeListeners.delete(listener); }
    }
  };
  const project = { id: "project-1", name: "旧项目", updatedAt: 1, graph: { nodes: [], edges: [] } };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true, createProject: true, openProject: true }),
    listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
    queryProject: async () => project,
    openProject: async () => project,
    createProject: async () => project
  };
  const jsbDesktop = {
    beginWorkbenchExport: async () => ({ status: "started", jobId: "job-1" }),
    writeWorkbenchExportChunk: async () => ({ accepted: true, nextOffset: 1 }),
    finishWorkbenchExportAsset: async () => ({ accepted: true }),
    finishWorkbenchExport: async () => ({ status: "completed" }),
    cancelWorkbenchExport: async () => ({ status: "cancelled" })
  };
  const api = installWorkbench({ document, chrome: { runtime }, jsbDesktop, __jsbCanvasWorkbenchBridge: bridge });
  await api.open();
  const mounted = document.getElementById("jsb-workbench");
  await mounted.querySelector('[data-view="workflows"]').click();
  mounted.querySelector('[data-workflow-name]').value = "背景到产品图";
  mounted.querySelector('[data-workflow-step-1-prompt]').value = "{{产品}} 背景";
  await mounted.querySelector('[data-action="save-template"]').click();

  assert.equal(templates.length, 1);
  assert.match(templates[0].templateId, /^template-/);
  assert.ok(runtimeCalls.some((message) => message.type === "WORKBENCH_STUDIO_DB" && message.operation === "createTemplate"));
  for (const listener of runtimeListeners) listener({ type: "TASK_STATUS", persisted: true, projectId: project.id, taskId: "task-1", runId: "run-1", status: "completed" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(runtimeCalls.some((message) => message.type === "WORKBENCH_STUDIO_DB" && message.operation === "listRuns"));
  api.close();
});

test("create-and-run waits for a confirmed batch and submits its task through the workflow coordinator", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const messages = [];
  const batches = new Map();
  const itemsByBatch = new Map();
  const commands = new Map();
  const runs = new Map();
  const runtime = {
    async sendMessage(message) {
      messages.push(message);
      if (message.type === "WORKBENCH_DB_READ") {
        if (message.operation === "listBatches") return { accepted: true, result: [...batches.values()] };
        if (message.operation === "listBatchItems") return { accepted: true, result: itemsByBatch.get(message.batchId) || [] };
        if (message.operation === "getBatch") return { accepted: true, result: batches.get(message.batchId) || null };
        if (message.operation === "getCommand") return { accepted: true, result: commands.get(message.commandId) || null };
      }
      if (message.type === "WORKBENCH_CREATE_BATCH_PROJECT") {
        const payload = message.payload;
        const batch = {
          batchId: payload.batchId, projectId: payload.projectId, projectName: payload.projectName,
          commandId: message.commandId, planHash: message.planHash, status: "created", itemCount: payload.items.length
        };
        batches.set(batch.batchId, batch);
        itemsByBatch.set(batch.batchId, payload.items.map((item) => ({
          ...item, batchId: batch.batchId, projectId: batch.projectId, status: "created", runState: "not_started"
        })));
        commands.set(message.commandId, { commandId: message.commandId, batchId: batch.batchId, planHash: message.planHash, stage: "coreApplied", requestState: "accepted" });
        return { accepted: true };
      }
      if (message.type === "WORKBENCH_STUDIO_DB") {
        if (message.operation === "listCurrentTemplates") return { accepted: true, result: [] };
        if (message.operation === "listRuns") return { accepted: true, result: [...runs.values()].map((entry) => entry.run) };
        if (message.operation === "createRun") {
          runs.set(message.run.workflowId, { revision: 1, run: message.run });
          return { accepted: true, result: message.run };
        }
        if (message.operation === "getRun") return { accepted: true, result: runs.get(message.workflowId)?.run || null };
        if (message.operation === "getRunSnapshot") {
          const entry = runs.get(message.workflowId);
          return { accepted: true, result: entry ? { revision: entry.revision, run: entry.run } : null };
        }
        if (message.operation === "replaceRun") {
          const entry = runs.get(message.workflowId);
          if (!entry || entry.revision !== message.expectedRevision) return { accepted: false, error: "revision conflict" };
          runs.set(message.workflowId, { revision: entry.revision + 1, run: message.run });
          return { accepted: true, result: message.run };
        }
        return { accepted: true, result: [] };
      }
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], sequence: 1, sequencePersisted: true } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, batches: [], sequence: 1, sequencePersisted: true };
      if (message.type === "RUN_TASK") return { accepted: true, duplicate: false };
      return { accepted: true, result: [] };
    },
    onMessage: { addListener() {}, removeListener() {} }
  };
  const project = { id: "source-project", name: "原画布", updatedAt: 1, graph: { nodes: [], edges: [] } };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true, createProject: true, openProject: true }),
    listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
    queryProject: async () => project,
    createProject: async () => project,
    openProject: async () => project
  };
  const jsbDesktop = {
    beginWorkbenchExport: async () => ({ status: "started", jobId: "job-1" }),
    writeWorkbenchExportChunk: async () => ({ accepted: true, nextOffset: 1 }),
    finishWorkbenchExportAsset: async () => ({ accepted: true }),
    finishWorkbenchExport: async () => ({ status: "completed" }),
    cancelWorkbenchExport: async () => ({ status: "cancelled" })
  };
  const api = installWorkbench({ document, chrome: { runtime }, jsbDesktop, __jsbCanvasWorkbenchBridge: bridge });
  await api.open();
  const mounted = document.getElementById("jsb-workbench");
  await mounted.querySelector('[data-view="batches"]').click();
  mounted.querySelector("[data-batch-template]").value = "{{产品}} 海报";
  mounted.querySelector("[data-batch-template]").dispatchEvent({ type: "input" });
  mounted.querySelector("[data-batch-variables]").value = "产品=茶杯";
  mounted.querySelector("[data-batch-variables]").dispatchEvent({ type: "input" });
  await mounted.querySelector('[data-action="preview-batch"]').click();
  const runMode = mounted.querySelector("[data-batch-run-mode]");
  runMode.value = "create-and-run";
  await Promise.all(runMode.dispatchEvent({ type: "change", target: runMode }));
  await mounted.querySelector('[data-action="create-batch"]').click();

  const createIndex = messages.findIndex((message) => message.type === "WORKBENCH_CREATE_BATCH_PROJECT");
  const runIndex = messages.findIndex((message) => message.type === "RUN_TASK");
  assert.notEqual(createIndex, -1);
  assert.ok(runIndex > createIndex, "RUN_TASK must follow the confirmed local batch creation");
  assert.equal(messages[runIndex].projectId, [...batches.values()][0].projectId);
  assert.equal(messages[runIndex].taskId, itemsByBatch.get([...batches.keys()][0])[0].taskId);
  assert.equal(runs.size, 1, "the batch must have a durable workflow record before task submission");
  assert.match(mounted.querySelector('[role="status"]').textContent, /已创建并提交/);
  api.close();
});

test("entryCompat adds one keyboard-reachable workbench launcher through the DOM scheduler", async () => {
  const document = new FakeDocument();
  const actions = document.createElement("div");
  actions.className = "topbar-actions";
  document.body.append(actions);
  const registrations = [];
  let opens = 0;
  let settingsOpens = 0;
  let workbenchEnabled = true;
  const context = {
    document,
    __jsbDomScheduler: {
      register(id, scan, options) { registrations.push({ id, scan, options }); }
    },
    __jsbCanvasWorkbenchUI: {
      open() { opens += 1; },
      openSettings() { settingsOpens += 1; },
      isFeatureEnabled() { return workbenchEnabled; }
    }
  };
  context.globalThis = context;
  vm.runInNewContext(entryCompatSource, context, { filename: "entryCompat.js" });

  const entry = registrations.find(({ id }) => id === "entryCompat");
  assert.ok(entry);
  assert.ok(entry.options.selectors.includes(".topbar-actions"));
  entry.scan();
  entry.scan();

  assert.equal(actions.children.filter((child) => child.id === "jsb-workbench-open").length, 1);
  const button = actions.querySelector("#jsb-workbench-open");
  assert.equal(button.getAttribute("aria-label"), "打开个人创作工作台");
  await button.click();
  assert.equal(opens, 1);
  workbenchEnabled = false;
  await button.click();
  assert.equal(settingsOpens, 1, "the launcher must offer settings when the workbench is disabled");
});

test("command deck keeps its single Ctrl+K handler and adds open and return actions", () => {
  assert.equal((commandDeckSource.match(/function onGlobalKeydown/g) || []).length, 1);
  assert.equal((commandDeckSource.match(/event\.key\.toLowerCase\(\) === "k"/g) || []).length, 1);
  assert.ok(/id: "open-workbench"[\s\S]*?__jsbCanvasWorkbenchUI\?\.open(?:\?\.)?\(\)/.test(commandDeckSource), "open workbench must be a command");
  assert.ok(/id: "workbench-settings"[\s\S]*?__jsbCanvasWorkbenchUI\?\.openSettings(?:\?\.)?\(\)/.test(commandDeckSource), "workbench settings must remain reachable from the command deck");
  assert.ok(/id: "return-canvas"[\s\S]*?__jsbCanvasWorkbenchUI\?\.close(?:\?\.)?\(\)/.test(commandDeckSource), "return canvas must be a command");
});

test("canvas entry loads the scoped W01 styles and guarded module bootstrap", () => {
  assert.ok(/href=["']\.\/workbench\/workbench\.css["']/.test(htmlSource), "workbench styles must load");
  assert.ok(/type=["']module["'][^>]*src=["']\.\/workbench\/coreWriteGateEntry\.mjs["']/.test(htmlSource), "Core write gate entry must load first");
  assert.match(coreWriteGateEntrySource, /await import\("\.\/bootstrap\.mjs"\)/, "workbench bootstrap must load after the Core write gate is ready");
});

test("command deck shows only the workbench action that matches its open state", () => {
  const source = commandDeckSource.match(/function commandAvailable\(command\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(source, "command availability must stay in the existing command deck");
  function available(commandId, open, enabled = true) {
    const context = {
      module: { exports: {} },
      document: {},
      globalThis: { __jsbCanvasWorkbenchUI: { isOpen: () => open, isFeatureEnabled: () => enabled, openSettings() {} } }
    };
    vm.runInNewContext(source + "\nmodule.exports = commandAvailable;", context);
    return context.module.exports({ id: commandId });
  }

  assert.equal(available("open-workbench", false), true);
  assert.equal(available("return-canvas", false), false);
  assert.equal(available("open-workbench", true), false);
  assert.equal(available("return-canvas", true), true);
  assert.equal(available("open-workbench", false, false), false);
  assert.equal(available("workbench-settings", false, false), true);
});

test("tasks view reads exact project data, keeps same-name tasks distinct, and pauses only the whole queue", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const projects = [
    { id: "project-a", name: "画布 A", updatedAt: 11, graph: { nodes: [{ id: "same-task", kind: "task", name: "同名任务", status: "completed", lastRunId: "run-a", prompt: "海报", aspectRatio: "16:9", aspectRatioEnabled: false, transparentBackground: false }, { id: "result-a", kind: "result", taskId: "same-task", runId: "run-a", deliveryId: "delivery-a", assetId: "asset-a" }], edges: [] } },
    { id: "project-b", name: "画布 B", updatedAt: 22, graph: { nodes: [{ id: "same-task", kind: "task", name: "同名任务", status: "failed", lastRunId: "run-b", statusDetail: "network_error", conversationUrl: "https://chatgpt.com/c/example" }], edges: [] } }
  ];
  const runtimeListeners = new Set();
  const backgroundCalls = [];
  let paused = false;
  const runtime = {
    sendMessage: async (message) => {
      backgroundCalls.push(message);
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [JSON.stringify(["project-b", "same-task"])], running: [], failed: [], retrying: [], completedCount: 1, failedCount: 1, paused, sequence: 4, sequencePersisted: true, fleet: { cooldownUntil: Date.now() + 60000 } } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, sequence: 4, sequencePersisted: true, batches: [{ batch: { batchId: "batch-a", projectId: "project-a", taskIds: ["same-task", "other-task"], status: "running", completedTaskIds: ["same-task"], failedTaskIds: [], updatedAt: 33 }, progress: { completed: 1, failed: 0, total: 2, status: "running" } }] };
      if (message.type === "WORKBENCH_DB_READ" && message.operation === "listBatches") return { accepted: true, result: [] };
      if (message.type === "CANCEL_TASK") return { accepted: true, cancelled: true };
      if (message.type === "SET_QUEUE_PAUSED") { paused = message.paused; return { accepted: true, paused }; }
      return { accepted: false, error: "unsupported" };
    },
    onMessage: {
      addListener(listener) { runtimeListeners.add(listener); },
      removeListener(listener) { runtimeListeners.delete(listener); }
    }
  };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true, createProject: true, openProject: true }),
    listProjects: async () => projects.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
    queryProject: async (id) => id ? projects.find((entry) => entry.id === id) : projects[0],
    openProject: async (id) => projects.find((entry) => entry.id === id),
    createProject: async () => null
  };
  const windowObject = { document, chrome: { runtime }, __jsbCanvasWorkbenchBridge: bridge };
  const api = installWorkbench(windowObject);

  await api.open();
  const mounted = document.getElementById("jsb-workbench");
  await mounted.querySelector('[data-view="tasks"]').click();
  assert.equal(mounted.querySelectorAll('[data-task-key]').length, 1, "current project scope must not merge a same-ID task from another canvas");
  assert.equal(mounted.querySelector('[data-task-key]').getAttribute("data-task-key"), '["project-a","same-task"]');
  await mounted.querySelector('[data-task-key]').click();
  for (const listener of runtimeListeners) listener({
    type: "TASK_RESULT", projectId: "project-a", taskId: "same-task", runId: "run-a", deliveryId: "delivery-new",
    persisted: true, sequence: 5, sequencePersisted: true,
    resultMetadata: [{ resultId: "result-new", kind: "result", title: "新结果", runId: "run-a", deliveryId: "delivery-new", assetId: "asset-new", base64: "private bytes" }]
  });
  const taskDetailText = mounted.querySelector("[data-task-detail]")?.children.map((child) => child.textContent).join(" ");
  assert.ok(taskDetailText?.includes("海报"));
  assert.ok(taskDetailText?.includes("不是历史运行参数"));
  assert.ok(taskDetailText?.includes("画面比例：未启用"));
  assert.ok(taskDetailText?.includes("透明背景：关闭"));
  assert.ok(taskDetailText?.includes("result-new"), "a persisted result event must immediately add the new result source to task details");
  assert.equal(taskDetailText?.includes("private bytes"), false, "image bytes must not enter the task projection or detail panel");
  const updatedAtLine = mounted.querySelector("[data-task-detail]")?.children.find((child) => child.textContent.startsWith("画布最近更新："))?.textContent;
  assert.equal(updatedAtLine, "画布最近更新：" + new Date(11).toLocaleString());

  const scopeSelect = mounted.querySelector("[data-task-scope]");
  scopeSelect.value = "all-projects";
  await Promise.all(scopeSelect.dispatchEvent({ type: "change", target: scopeSelect }));
  assert.equal(mounted.querySelectorAll('[data-task-key]').length, 2);
  const otherTaskCard = mounted.querySelectorAll("[data-task-key]").find((entry) => entry.getAttribute("data-task-key") === '["project-b","same-task"]');
  assert.ok(otherTaskCard?.textContent.includes("等待中"), "a queue-derived waiting task must use the visible waiting label");
  assert.ok(otherTaskCard?.textContent.includes("network_error"));
  assert.ok(otherTaskCard?.textContent.includes("chatgpt.com"));
  assert.ok(otherTaskCard?.textContent.includes("冷却"));
  assert.ok(otherTaskCard?.textContent.includes("恢复提示"));
  const filterInput = mounted.querySelector("[data-task-filter]");
  filterInput.focus();
  filterInput.value = "同";
  filterInput.setSelectionRange(1, 1);
  await Promise.all(filterInput.dispatchEvent({ type: "input", target: filterInput }));
  const replacementFilter = mounted.querySelector("[data-task-filter]");
  assert.equal(document.activeElement === replacementFilter, true, "typing a filter must keep keyboard focus in the replacement input");
  assert.equal(replacementFilter.selectionStart, 1, "typing a filter must retain the text cursor");
  assert.equal(mounted.querySelectorAll("[data-task-key]").length, 2);
  await mounted.querySelectorAll("[data-task-key]").find((entry) => entry.getAttribute("data-task-key") === '["project-b","same-task"]')?.click();
  const cancelTaskButton = mounted.querySelector('[data-action="cancel-task"]');
  assert.ok(cancelTaskButton, "the selected task detail must connect cancellation to the background service");
  await cancelTaskButton.click();
  assert.ok(backgroundCalls.some((message) => message.type === "CANCEL_TASK"
    && message.projectId === "project-b" && message.taskId === "same-task"));
  assert.match(mounted.querySelector('[role="status"]').textContent, /已请求取消/);
  const pauseButton = mounted.querySelector('[data-action="pause-all"]');
  assert.ok(pauseButton.textContent.includes("全部项目"));
  await pauseButton.click();
  assert.ok(backgroundCalls.some((message) => message.type === "SET_QUEUE_PAUSED" && message.paused === true));
  assert.equal(runtimeListeners.size, 1);

  await mounted.querySelector('[data-view="batches"]').click();
  const batchButton = mounted.querySelector('[data-batch-id="batch-a"]');
  assert.ok(batchButton);
  assert.ok(batchButton.textContent.includes("成功 1 · 失败 0 / 共 2"));
  await mounted.querySelector('[data-batch-id="batch-a"]').click();
  assert.ok(backgroundCalls.some((message) => message.type === "GET_SEQUENTIAL_BATCH" && message.batchId === "batch-a"));
  assert.equal(mounted.querySelectorAll("[data-task-key]").length, 1);

  api.close();
  assert.equal(runtimeListeners.size, 0, "closing the workbench must release its event subscription");
  await api.open();
  assert.equal(runtimeListeners.size, 1, "reopening the workbench must restore the task subscription");
  api.close();
  assert.equal(runtimeListeners.size, 0);
});

test("selected task details expose scoped actions and honest retry outcomes", async () => {
  const { createWorkbenchShell } = await import(pathToFileURL(shellPath));
  const { createWorkbenchRouter } = await import(pathToFileURL(path.join(canvasDir, "workbench", "ui", "router.mjs")));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  document.body.append(canvasRoot);
  const router = createWorkbenchRouter({ view: "tasks", projectId: "project-a" });
  const retryCalls = [];
  const cancelCalls = [];
  let retryResult = { status: "retry-queued", retried: 1 };
  const shell = createWorkbenchShell({
    document, host: document.body, canvasRoot, router,
    onCancelTask: async (payload) => { cancelCalls.push(payload); return { status: "cancel-requested" }; },
    onRetryTask: async (payload) => { retryCalls.push(payload); return retryResult; }
  });
  shell.setCurrentProject({ id: "project-a", name: "画布 A", graph: { nodes: [], edges: [] } });
  shell.open();
  const task = {
    key: JSON.stringify(["project-a", "failed-task"]), projectId: "project-a", projectName: "画布 A", taskId: "failed-task",
    name: "失败任务", rawStatus: "failed", displayStatus: "failed", queueState: "failed", statusDetail: "network_error",
    runId: "run-1", source: "saved-project", updatedAt: 10, waitReason: "network_error", recoveryHint: "network_error",
    cooldownRemainingMs: 0, site: null, parameters: { prompt: "海报", aspectRatio: null, aspectRatioEnabled: false, transparentBackground: false },
    resultSource: [], batchIds: []
  };
  const snapshot = {
    actualScope: { scope: "current-project", projectId: "project-a" }, projectIds: ["project-a"],
    sequence: 4, sequenceAvailable: true, paused: false, stats: { total: 1, waiting: 0, running: 0, completed: 0, failed: 1, other: 0 },
    tasks: [task], batches: [], operations: { pauseAll: { enabled: true, scope: "all-projects" } }
  };
  shell.setTaskSnapshot(snapshot);
  const mounted = document.getElementById("jsb-workbench");
  await mounted.querySelector("[data-task-key]").click();

  const retry = mounted.querySelector('[data-action="retry-task"]');
  assert.ok(retry, "the selected persisted failed task should expose retry in its details");
  assert.equal(retry.disabled, false);
  assert.equal(retry.getAttribute("data-project-id"), "project-a");
  assert.equal(retry.getAttribute("data-task-id"), "failed-task");
  assert.equal(retry.getAttribute("data-action-scope"), JSON.stringify({ scope: "current-project", projectId: "project-a" }));
  const details = mounted.querySelector("[data-task-detail]").children.map((child) => child.textContent).join(" ");
  assert.ok(details.includes("范围：当前画布"));
  assert.ok(details.includes("状态：失败"));
  await retry.click();
  assert.deepEqual(retryCalls, [{
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "failed-task"
  }]);
  assert.match(mounted.querySelector('[role="status"]').textContent, /重新排队.*尚未确认/);
  assert.doesNotMatch(mounted.querySelector('[role="status"]').textContent, /生成成功|已生成/);

  retryResult = { status: "result-recovery-requested", retried: 0, resultRecovery: { resultOnlyStarted: 1 } };
  await mounted.querySelector('[data-action="retry-task"]').click();
  assert.match(mounted.querySelector('[role="status"]').textContent, /原运行结果.*尚未确认/);
  assert.doesNotMatch(mounted.querySelector('[role="status"]').textContent, /重新生成成功|生成成功/);

  retryResult = { status: "original-result-recovered", retried: 0, resultRecovery: { resultOnlyStarted: 1 } };
  await mounted.querySelector('[data-action="retry-task"]').click();
  assert.match(mounted.querySelector('[role="status"]').textContent, /原运行结果.*没有重新提交生成/);

  const runningTask = { ...task, rawStatus: "generating", displayStatus: "running", queueState: "running", recoveryHint: null, waitReason: null };
  const runningSnapshot = { ...snapshot, stats: { ...snapshot.stats, failed: 0, running: 1 }, tasks: [runningTask] };
  shell.setTaskSnapshot(runningSnapshot);
  const cancel = mounted.querySelector('[data-action="cancel-task"]');
  assert.ok(cancel, "a selected running task should expose cancellation in its details");
  assert.equal(cancel.disabled, false);
  await cancel.click();
  assert.deepEqual(cancelCalls, [{
    scope: { scope: "current-project", projectId: "project-a" }, projectId: "project-a", taskId: "failed-task"
  }]);
  assert.match(mounted.querySelector('[role="status"]').textContent, /已请求取消.*等待/);

  router.setFilter("taskScope", "all-projects");
  shell.setTaskSnapshot(runningSnapshot);
  assert.equal(mounted.querySelector('[data-action="cancel-task"]').disabled, true, "a snapshot from the previous scope must disable its actions");
  await cancel.click();
  assert.equal(cancelCalls.length, 1, "a stale button reference must not submit an out-of-scope action");
  shell.setTaskSnapshot(snapshot);
  assert.equal(mounted.querySelector('[data-action="retry-task"]').disabled, true, "a snapshot from the previous scope must disable its actions");
  await retry.click();
  assert.equal(retryCalls.length, 3, "a stale button reference must not submit an out-of-scope retry");
  shell.setTaskSnapshot({ ...snapshot, sequenceAvailable: false });
  assert.equal(mounted.querySelector('[data-action="retry-task"]').disabled, true, "an unverified snapshot must disable its actions");
});

test("batch preview invalidates on edits and only creates the current valid plan", async () => {
  const created = [];
  const { shell, mounted } = await createBatchUi({ onCreateBatch: (payload) => created.push(payload) });
  const template = mounted.querySelector("[data-batch-template]");
  const variables = mounted.querySelector("[data-batch-variables]");
  const repeatCount = mounted.querySelector("[data-batch-repeat-count]");
  const projectName = mounted.querySelector("[data-batch-project-name]");
  assert.ok(template, "the batch page must provide a prompt template input");
  assert.ok(variables, "the batch page must provide a line-based variable editor");
  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, true, "creation must start disabled until a valid preview exists");
  assert.equal(mounted.querySelector('[data-batch-max-items]').value, "200");
  assert.equal(projectName.value, "画布 A 批次", "new canvas name should start with the suggested value");

  template.value = "{{产品}} 海报";
  template.dispatchEvent({ type: "input", target: template });
  variables.value = "产品=茶杯|茶壶";
  variables.dispatchEvent({ type: "input", target: variables });
  repeatCount.value = "2";
  repeatCount.dispatchEvent({ type: "input", target: repeatCount });
  const reference = mounted.querySelector('[data-reference-id="asset-1"]');
  assert.ok(reference, "reference choices must come from the current project's image nodes");
  reference.checked = true;
  reference.dispatchEvent({ type: "change", target: reference });
  await mounted.querySelector('[data-action="preview-batch"]').click();

  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, false);
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 4);
  const previewedPrompt = mounted.querySelector("[data-preview-item]").textContent;
  assert.ok(previewedPrompt.includes("比例：自动"), previewedPrompt);
  assert.ok(previewedPrompt.includes("参考图：1 张"));
  assert.ok(previewedPrompt.includes("变量：产品=茶杯"));
  const updatedTemplate = mounted.querySelector("[data-batch-template]");
  updatedTemplate.value = "{{产品}} 封面";
  updatedTemplate.dispatchEvent({ type: "input", target: updatedTemplate });
  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, true, "any input edit must invalidate the previous plan");
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 0);
  await mounted.querySelector('[data-action="create-batch"]').click();
  assert.equal(created.length, 0, "a stale preview must never call the creation callback");

  await mounted.querySelector('[data-action="preview-batch"]').click();
  await mounted.querySelector('[data-action="create-batch"]').click();
  assert.equal(created.length, 1);
  assert.equal(created[0].plan.valid, true);
  assert.equal(created[0].plan.mode, "pair");
  assert.equal(created[0].plan.repeatCount, 2);
  assert.deepEqual(created[0].plan.items[0].referenceAssetIds, ["asset-1"]);
  assert.ok(created[0].plan.items[0].prompt.includes("封面"));
  assert.equal(created[0].projectName, "画布 A 批次");
  assert.equal(previewedPrompt.includes("海报"), true);
  assert.equal(mounted.querySelector("[data-batch-run-mode]").value, "create-only", "creating a batch must remain the default");
  shell.close();
});

test("batch planner lets the user choose create-only or create-and-run", async () => {
  const created = [];
  const { shell, mounted } = await createBatchUi({ onCreateBatch: async (request) => { created.push(request); return { status: "created" }; } });
  const template = mounted.querySelector("[data-batch-template]");
  const variables = mounted.querySelector("[data-batch-variables]");
  template.value = "{{产品}} 海报";
  template.dispatchEvent({ type: "input", target: template });
  variables.value = "产品=茶杯|茶壶";
  variables.dispatchEvent({ type: "input", target: variables });
  await mounted.querySelector('[data-action="preview-batch"]').click();

  const runMode = mounted.querySelector("[data-batch-run-mode]");
  assert.ok(runMode, "the user must choose whether to run the created batch");
  assert.equal(runMode.value, "create-only");
  runMode.value = "create-and-run";
  runMode.dispatchEvent({ type: "change", target: runMode });
  assert.equal(mounted.querySelector('[data-action="create-batch"]').textContent, "创建并运行");
  await mounted.querySelector('[data-action="create-batch"]').click();
  assert.equal(created.length, 1);
  assert.equal(created[0].runMode, "create-and-run");
  shell.close();
});

test("feature settings can be opened over the original canvas and change one switch", async () => {
  const { createWorkbenchFeatureSwitches } = await import(pathToFileURL(path.join(canvasDir, "workbench", "services", "featureSwitches.mjs")));
  const storage = new Map();
  const switches = createWorkbenchFeatureSwitches({
    storage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, value); }
    }
  });
  const { createWorkbenchShell } = await import(pathToFileURL(shellPath));
  const { createWorkbenchRouter } = await import(pathToFileURL(path.join(canvasDir, "workbench", "ui", "router.mjs")));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  document.body.append(canvasRoot);
  const shell = createWorkbenchShell({
    document, host: document.body, canvasRoot, router: createWorkbenchRouter(), featureSwitches: switches,
    onFeatureSwitchChange: (feature, enabled) => switches.setEnabled(feature, enabled)
  });

  shell.openSettings();
  const settings = document.getElementById("jsb-workbench-settings");
  assert.ok(settings);
  assert.equal(settings.hidden, false);
  assert.equal(shell.isOpen(), false, "settings remain available without hiding the original canvas");
  const assetLibrary = settings.querySelector('[data-feature-switch="assetLibrary"]');
  assert.ok(assetLibrary);
  assetLibrary.checked = false;
  await Promise.all(assetLibrary.dispatchEvent({ type: "change", target: assetLibrary }));
  assert.equal(switches.isEnabled("assetLibrary"), false);
  assert.equal(switches.isEnabled("newExporter"), true, "a feature switch must not disable unrelated features");
  shell.closeSettings();
  assert.equal(settings.hidden, true);
  shell.close();
});

test("refinement is a navigable workbench view with the real refinement panel", async () => {
  const { document, shell, router, mounted } = await createBatchUi();
  router.navigate("refinement");
  shell.setStudioData({ sourceAssets: [{
    id: "favorite-refine-source",
    name: "favorite.png",
    mimeType: "image/png",
    size: 10,
    blob: new Blob(["image-bytes"], { type: "image/png" }),
    width: 640,
    height: 480
  }] });
  shell.render();

  assert.equal(mounted.querySelector('[data-refinement-grid]')?.getAttribute("viewBox"), "0 0 640 480");
  assert.equal(mounted.querySelector('[data-refinement-prompt]')?.value, "");
});

test("refinement source loads a saved favorite through the verified local database path", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const favoriteBytes = Buffer.from("saved-favorite-image");
  const favoriteBlob = new Blob([favoriteBytes], { type: "image/png" });
  const favorite = {
    id: "favorite-source-1", name: "独立收藏.png", mimeType: favoriteBlob.type,
    size: favoriteBlob.size, sha256: createHash("sha256").update(favoriteBytes).digest("hex"), sourceRefs: []
  };
  const runtimeCalls = [];
  const runtime = {
    async sendMessage(message) {
      runtimeCalls.push(message);
      if (message.type === "WORKBENCH_STUDIO_DB") {
        if (message.operation === "listFavoriteMetadataPage") return { accepted: true, result: {
          items: message.filters.offset === 0 ? [favorite] : [], total: 51,
          offset: message.filters.offset, limit: message.filters.limit,
          nextOffset: message.filters.offset === 0 ? 50 : null
        } };
        if (message.operation === "listRefinementJobsPage") return { accepted: true, result: {
          items: [], total: 0, offset: message.filters.offset, limit: message.filters.limit, nextOffset: null
        } };
        if (message.operation === "getFavoriteMetadataByIds") return { accepted: true, result: [favorite] };
        if (message.operation === "getFavorite") return { accepted: true, result: favorite };
        return { accepted: true, result: [] };
      }
      if (message.type === "WORKBENCH_FAVORITE_BLOB_READ") {
        return { accepted: true, result: {
          favoriteId: message.favoriteId, offset: message.offset, totalBytes: favoriteBytes.length,
          mimeType: favoriteBlob.type, bytes: [...favoriteBytes]
        } };
      }
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 0, failedCount: 0, paused: false, sequence: 1, sequencePersisted: true } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, batches: [], sequence: 1, sequencePersisted: true };
      return { accepted: true, result: [] };
    }
  };
  const priorBitmap = globalThis.createImageBitmap;
  let api = null;
  globalThis.createImageBitmap = async () => ({ width: 640, height: 480, close() {} });
  try {
    const project = { id: "project-source", name: "原画布", updatedAt: 1, graph: { nodes: [], edges: [] } };
    const bridge = {
      capabilities: () => ({ listProjects: true, queryProject: true }),
      listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
      queryProject: async () => project
    };
    api = installWorkbench({ document, chrome: { runtime }, createImageBitmap: globalThis.createImageBitmap, __jsbCanvasWorkbenchBridge: bridge });
    await api.open();
    runtimeCalls.length = 0;
    api.navigate("refinement");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const mounted = document.getElementById("jsb-workbench");
    assert.ok(runtimeCalls.some((message) => message.operation === "listRefinementJobsPage" && message.filters.limit === 50));
    assert.ok(runtimeCalls.some((message) => message.operation === "listFavoriteMetadataPage" && message.filters.limit === 50));
    assert.equal(runtimeCalls.some((message) => ["listRefinementJobs", "listFavoriteMetadata"].includes(message.operation)), false,
      "refinement refresh reads bounded pages instead of full lists");
    const source = mounted.querySelector("[data-refinement-source]");
    source.value = favorite.id;
    await Promise.all(source.dispatchEvent({ type: "change", target: source }));

    assert.equal(mounted.querySelector('[data-action="create-refinement-job"]').disabled, false);
    assert.ok(runtimeCalls.some((message) => message.type === "WORKBENCH_STUDIO_DB" && message.operation === "getFavorite"));
    assert.ok(runtimeCalls.some((message) => message.type === "WORKBENCH_FAVORITE_BLOB_READ" && message.favoriteId === favorite.id));
    await mounted.querySelector('[data-action="load-refinement-favorite-page"]').click();
    assert.ok(runtimeCalls.some((message) => message.operation === "listFavoriteMetadataPage" && message.filters.offset === 50));
    assert.equal(mounted.querySelector("[data-refinement-source]").value, favorite.id,
      "moving favorite pages preserves the selected source image");
  } finally {
    api?.close();
    if (priorBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = priorBitmap;
  }
});

test("app shutdown freezes workbench producers and waits for the background database drain", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const messages = [];
  const runtime = {
    async sendMessage(message) {
      messages.push(message);
      if (message.type === "WORKBENCH_DB_CLOSE") return { accepted: true };
      if (message.type === "WORKBENCH_DB_READ") return { accepted: true, result: [] };
      if (message.type === "WORKBENCH_STUDIO_DB") return { accepted: true, result: [] };
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 0, failedCount: 0, paused: false, sequence: 1, sequencePersisted: true } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, batches: [], sequence: 1, sequencePersisted: true };
      return { accepted: true, result: [] };
    }
  };
  const project = { id: "project-shutdown", name: "退出保存测试", updatedAt: 1, graph: { nodes: [], edges: [] } };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true }),
    listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
    queryProject: async () => project
  };
  const api = installWorkbench({ document, chrome: { runtime }, __jsbCanvasWorkbenchBridge: bridge });
  await api.open();
  assert.equal((await api.prepareForShutdown()).status, "drained");
  assert.equal(api.isFeatureEnabled("workbench"), false);
  assert.ok(messages.some((message) => message.type === "WORKBENCH_DB_CLOSE"));
});

test("app shutdown waits for an accepted favorite-source read before closing its database", async () => {
  const { installWorkbench } = await import(pathToFileURL(bootstrapPath));
  const document = new FakeDocument();
  const canvasRoot = document.createElement("div");
  canvasRoot.id = "root";
  document.body.append(canvasRoot);
  const bytes = Buffer.from("favorite-source");
  const blob = new Blob([bytes], { type: "image/png" });
  const favorite = {
    id: "favorite-shutdown-source", name: "收藏原图.png", mimeType: blob.type, size: blob.size,
    sha256: createHash("sha256").update(bytes).digest("hex"), sourceRefs: []
  };
  const messages = [];
  let releaseRead;
  let announceRead;
  const readStarted = new Promise((resolve) => { announceRead = resolve; });
  const blockedRead = new Promise((resolve) => { releaseRead = resolve; });
  const runtime = {
    async sendMessage(message) {
      messages.push(message);
      if (message.type === "WORKBENCH_DB_CLOSE") return { accepted: true };
      if (message.type === "WORKBENCH_STUDIO_DB") {
        if (message.operation === "listFavoriteMetadataPage") return { accepted: true, result: {
          items: [favorite], total: 1, offset: message.filters.offset, limit: message.filters.limit, nextOffset: null
        } };
        if (message.operation === "listRefinementJobsPage") return { accepted: true, result: {
          items: [], total: 0, offset: message.filters.offset, limit: message.filters.limit, nextOffset: null
        } };
        if (message.operation === "getFavorite") return { accepted: true, result: favorite };
        return { accepted: true, result: [] };
      }
      if (message.type === "WORKBENCH_FAVORITE_BLOB_READ") {
        announceRead();
        return blockedRead;
      }
      if (message.type === "GET_QUEUE_SNAPSHOT") return { accepted: true, snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 0, failedCount: 0, paused: false, sequence: 1, sequencePersisted: true } };
      if (message.type === "GET_SEQUENTIAL_BATCH") return { accepted: true, batches: [], sequence: 1, sequencePersisted: true };
      return { accepted: true, result: [] };
    }
  };
  const project = { id: "project-shutdown-read", name: "退出读写测试", updatedAt: 1, graph: { nodes: [], edges: [] } };
  const bridge = {
    capabilities: () => ({ listProjects: true, queryProject: true }),
    listProjects: async () => [{ id: project.id, name: project.name, updatedAt: project.updatedAt }],
    queryProject: async () => project
  };
  const priorBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 640, height: 480, close() {} });
  try {
    const api = installWorkbench({ document, chrome: { runtime }, createImageBitmap: globalThis.createImageBitmap, __jsbCanvasWorkbenchBridge: bridge });
    await api.open();
    api.navigate("refinement");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const mounted = document.getElementById("jsb-workbench");
    const source = mounted.querySelector("[data-refinement-source]");
    source.value = favorite.id;
    const selecting = Promise.all(source.dispatchEvent({ type: "change", target: source }));
    await readStarted;

    const shutdown = api.prepareForShutdown();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(messages.some((message) => message.type === "WORKBENCH_DB_CLOSE"), false);

    releaseRead({ accepted: true, result: {
      favoriteId: favorite.id, offset: 0, totalBytes: bytes.length, mimeType: blob.type, bytes: [...bytes]
    } });
    await Promise.all([selecting, shutdown]);
    assert.ok(messages.some((message) => message.type === "WORKBENCH_DB_CLOSE"));
  } finally {
    if (priorBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = priorBitmap;
  }
});

test("batch references include project image results and files once by asset ID", async () => {
  const { shell, mounted } = await createBatchUi();
  assert.ok(mounted.querySelector('[data-reference-id="asset-1"]'));
  assert.ok(mounted.querySelector('[data-reference-id="asset-3"]'));
  assert.ok(mounted.querySelector('[data-reference-id="asset-4"]'));
  assert.equal(mounted.querySelectorAll('[data-reference-id="asset-3"]').length, 1);
  assert.equal(mounted.querySelector('[data-reference-id="asset-3"]').getAttribute("aria-label"), "选择参考图：上一张生成图 · 结果");
  assert.equal(mounted.querySelector('[data-reference-id="asset-4"]').getAttribute("aria-label"), "选择参考图：品牌文件 · 文件");
  shell.close();
});

test("batch preview reports item limits and paginates the complete plan", async () => {
  const { shell, mounted } = await createBatchUi();
  const template = mounted.querySelector("[data-batch-template]");
  const variables = mounted.querySelector("[data-batch-variables]");
  const maxItems = mounted.querySelector("[data-batch-max-items]");
  assert.equal(maxItems.min, 1);
  assert.equal(maxItems.max, 1000);

  template.value = "{{项目}}";
  template.dispatchEvent({ type: "input", target: template });
  variables.value = "项目=" + Array.from({ length: 41 }, (_, index) => `商品${index + 1}`).join("|");
  variables.dispatchEvent({ type: "input", target: variables });
  await mounted.querySelector('[data-action="preview-batch"]').click();

  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, false);
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 20);
  assert.equal(mounted.querySelector("[data-preview-page]").textContent, "1 / 3");
  await mounted.querySelector('[data-action="next-preview-page"]').click();
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 20);
  assert.equal(mounted.querySelector("[data-preview-page]").textContent, "2 / 3");
  await mounted.querySelector('[data-action="next-preview-page"]').click();
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 1);
  assert.equal(mounted.querySelector('[data-preview-item="41"]').textContent.includes("商品41"), true);

  maxItems.value = "40";
  maxItems.dispatchEvent({ type: "input", target: maxItems });
  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, true);
  await mounted.querySelector('[data-action="preview-batch"]').click();
  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, true, "an over-limit plan must remain uncreatable");
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 0);
  assert.ok(mounted.querySelector("[data-batch-errors]").textContent.includes("超过上限"));
  shell.close();
});

test("creating a batch disables fast repeat clicks and invalidates an uncertain preview", async () => {
  let finishCreate;
  const calls = [];
  const { shell, mounted } = await createBatchUi({
    onCreateBatch: (payload) => {
      calls.push(payload);
      return calls.length === 1
        ? new Promise((resolve) => { finishCreate = resolve; })
        : Promise.resolve({ batchId: "batch-duplicate", status: "created" });
    }
  });
  const template = mounted.querySelector("[data-batch-template]");
  template.value = "茶杯海报";
  template.dispatchEvent({ type: "input", target: template });
  await mounted.querySelector('[data-action="preview-batch"]').click();

  const create = mounted.querySelector('[data-action="create-batch"]');
  const pendingClick = create.click();
  await create.click();
  const callCountWhilePending = calls.length;
  const disabledWhilePending = create.disabled;

  finishCreate({ batchId: "batch-unknown", status: "creation-unknown" });
  await pendingClick;
  assert.equal(callCountWhilePending, 1, "rapid repeat clicks must invoke creation only once");
  assert.equal(disabledWhilePending, true, "creation must become pending synchronously");
  const replacementCreate = mounted.querySelector('[data-action="create-batch"]');
  assert.equal(replacementCreate.disabled, true, "the uncertain preview must not remain creatable");
  assert.equal(mounted.querySelectorAll("[data-preview-item]").length, 0, "an uncertain result must clear the old preview");
  assert.ok(mounted.querySelector("[data-batch-creation-notice]").textContent.includes("先从“我的创作批次”恢复原项"));
  await mounted.querySelector('[data-action="preview-batch"]').click();
  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, true, "re-previewing must not bypass unresolved creation recovery");
  shell.setWorkbenchBatches([{ batchId: "batch-unknown", projectId: "project-a", status: "created", items: [] }]);
  await mounted.querySelector('[data-action="preview-batch"]').click();
  assert.equal(mounted.querySelector('[data-action="create-batch"]').disabled, false, "a resolved stored batch must release the creation guard");
  shell.close();
});

test("my workbench batches translate states and expose batch-level recovery for unresolved creation", async () => {
  const recovered = [];
  const opened = [];
  const { shell, mounted } = await createBatchUi({
    onRecoverBatch: (batchId) => recovered.push(batchId),
    onOpenProject: (projectId) => opened.push(projectId)
  });
  shell.setWorkbenchBatches([{
    batchId: "workbench-batch-created", projectId: "project-a", status: "created", updatedAt: 30,
    items: [{ itemId: "item-created", taskId: "task-created", ordinal: 1, status: "created", runState: "not_started" }]
  }, {
    batchId: "workbench-batch-uncertain", projectId: "project-a", status: "creation-unknown", updatedAt: 20,
    items: [
      { itemId: "item-not-started", taskId: "task-not-started", ordinal: 1, status: "not_started", runState: "not_started" },
      { itemId: "item-unknown", taskId: "task-unknown", ordinal: 2, status: "creation-unknown", runState: "creation-unknown" }
    ]
  }, {
    batchId: "workbench-batch-command", projectId: "project-a", status: "created", updatedAt: 10,
    command: { stage: "prepared" },
    items: [{ itemId: "item-command", taskId: "task-command", ordinal: 1, status: "not_started", runState: "not_started" }]
  }, {
    batchId: "workbench-batch-pending", projectId: "project-a", status: "creating", updatedAt: 8,
    command: { stage: "coreApplied" },
    items: [{ itemId: "item-pending", taskId: "task-pending", ordinal: 1, status: "not_started", runState: "not_started" }]
  }, {
    batchId: "workbench-batch-rejected", projectId: "project-a", status: "rejected", updatedAt: 5,
    items: []
  }]);

  const recoveryButtons = mounted.querySelectorAll('[data-action="recover-batch"]');
  assert.equal(recoveryButtons.length, 3, "creation-unknown, prepared commands, and creating batches each expose one batch-level recovery action");
  assert.deepEqual(recoveryButtons.map((button) => button.getAttribute("data-batch-id")), [
    "workbench-batch-uncertain", "workbench-batch-command", "workbench-batch-pending"
  ]);
  await recoveryButtons[0].click();
  assert.deepEqual(recovered, ["workbench-batch-uncertain"]);
  const openButtons = mounted.querySelectorAll('[data-action="open-batch-project"]');
  await openButtons[0].click();
  assert.deepEqual(opened, ["project-a"]);
  const batchText = mounted.querySelector('[aria-label="我的创作批次"]').children.map((card) => card.children.map((child) => child.textContent).join(" ")).join(" ");
  assert.ok(batchText.includes("已创建"));
  assert.ok(batchText.includes("创建中"));
  assert.ok(batchText.includes("创建状态待核实"));
  assert.ok(batchText.includes("创建失败"));
  assert.ok(batchText.includes("未开始"));
  assert.equal(batchText.includes("状态未知"), false);
  assert.equal(batchText.includes("creation-unknown"), false);
  assert.equal(batchText.includes("not_started"), false);
  assert.equal(batchText.includes(" · created"), false);
  assert.equal(mounted.querySelector('[data-action="run-batch"]'), null);
  shell.close();
});

test("workflow studio form sends a plain one-stage template draft", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const panels = createStudioPanels({ document, onAction: (action, payload) => calls.push({ action, payload }) });

  panels.render("workflows", container, { templates: [], runs: [] });
  container.querySelector('[data-workflow-name]').value = "商品主图流程";
  container.querySelector('[data-workflow-variables]').value = "产品=杯子|水壶";
  container.querySelector('[data-workflow-step-1-prompt]').value = "为 {{产品}} 生成商品主图";
  container.querySelector('[data-workflow-step-1-repeat]').value = "2";
  container.querySelector('[data-workflow-step-1-limit]').value = "20";
  await container.querySelector('[data-action="save-template"]').click();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "save-template");
  assert.deepEqual(calls[0].payload, {
    templateId: null,
    template: {
      name: "商品主图流程",
      variables: [{ name: "产品", values: ["杯子", "水壶"] }],
      referenceInputs: [],
      steps: [{
        stepId: "stage-1",
        name: "阶段 1",
        promptTemplate: "为 {{产品}} 生成商品主图",
        mode: "pair",
        repeatCount: 2,
        maxItems: 20,
        aspectRatio: "auto",
        transparentBackground: false
      }],
      bindings: [],
      resultRule: null
    }
  });
});

test("workbench shell renders studio assets and routes a result save action", async () => {
  const calls = [];
  const { shell, router, mounted } = await createBatchUi({ onStudioAction: (action, payload) => calls.push({ action, payload }) });
  router.navigate("assets");
  shell.setStudioData({
    projectResults: [{
      id: JSON.stringify(["project-a", "result-1"]), projectId: "project-a", projectName: "画布 A",
      resultId: "result-1", assetId: "asset-result-1", title: "白底主图", type: "image", missing: false, tags: ["主图"]
    }],
    favorites: [],
    collections: []
  });

  const saveTags = mounted.querySelector('[data-action="set-result-tags"]');
  const favorite = mounted.querySelector('[data-action="favorite-result"]');
  assert.ok(saveTags);
  assert.ok(favorite);
  const tags = mounted.querySelector('[data-result-tags]');
  tags.value = "主图, 夏季";
  await favorite.click();
  assert.deepEqual(calls[0], {
    action: "favorite-result",
    payload: { projectId: "project-a", resultId: "result-1", tags: ["主图", "夏季"] }
  });
  shell.close();
});

test("workbench shell freezes export selection before requesting the plan", async () => {
  const calls = [];
  const { shell, router, mounted } = await createBatchUi({ onStudioAction: (action, payload) => calls.push({ action, payload }) });
  router.navigate("exports");
  const asset = { assetId: "asset-result-1", title: "主图", type: "image" };
  shell.setStudioData({ exportAssets: [asset] });

  const selected = mounted.querySelector('[data-export-asset="asset-result-1"]');
  selected.checked = true;
  selected.dispatchEvent({ type: "change" });
  mounted.querySelector("[data-export-name]").value = "夏季主图";
  await mounted.querySelector('[data-action="prepare-export"]').click();
  assert.deepEqual(calls[0], {
    action: "prepare-export",
    payload: {
      assetIds: ["asset-result-1"], assets: [asset], outputName: "夏季主图", mode: "directory", includePrompts: false, missingPolicy: "block"
    }
  });
  shell.close();
});

test("export pages load independently and keep selected asset metadata across page changes", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const panels = createStudioPanels({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  const resultA = { assetId: "result-a", title: "结果 A", type: "image", projectId: "project-a" };
  const favoriteA = { assetId: "favorite-a", title: "收藏 A", type: "image", favoriteId: "favorite-a" };
  const resultB = { assetId: "result-b", title: "结果 B", type: "image", projectId: "project-a" };
  const favoriteB = { assetId: "favorite-b", title: "收藏 B", type: "image", favoriteId: "favorite-b" };
  panels.render("exports", container, {
    exportAssets: [resultA, favoriteA],
    exportResultPage: { offset: 0, limit: 10, total: 20, nextOffset: 10 },
    exportFavoritePage: { offset: 0, limit: 10, total: 20, nextOffset: 10 }
  });
  assert.equal(container.querySelector('[aria-label="导出结果分页"]').querySelector('[data-page-direction="previous"]'), null);
  assert.equal(container.querySelector('[aria-label="导出收藏分页"]').querySelector('[data-page-direction="previous"]'), null);
  for (const assetId of [resultA.assetId, favoriteA.assetId]) {
    const checkbox = container.querySelector(`[data-export-asset="${assetId}"]`);
    checkbox.checked = true;
    checkbox.dispatchEvent({ type: "change" });
  }
  await container.querySelector('[aria-label="导出结果分页"]').querySelector('[data-page-direction="next"]').click();
  await container.querySelector('[aria-label="导出收藏分页"]').querySelector('[data-page-direction="next"]').click();

  panels.render("exports", container, {
    exportAssets: [resultB, favoriteB],
    exportResultPage: { offset: 10, limit: 10, total: 20, nextOffset: 20 },
    exportFavoritePage: { offset: 10, limit: 10, total: 20, nextOffset: 20 }
  });
  const resultCheckbox = container.querySelector('[data-export-asset="result-b"]');
  assert.equal(container.querySelector('[data-export-asset="result-a"]'), null);
  resultCheckbox.checked = true;
  resultCheckbox.dispatchEvent({ type: "change" });
  await container.querySelector('[aria-label="导出结果分页"]').querySelector('[data-page-direction="previous"]').click();
  await container.querySelector('[aria-label="导出收藏分页"]').querySelector('[data-page-direction="previous"]').click();
  assert.equal(container.querySelector('[aria-label="导出结果分页"]').querySelector('[data-page-direction="next"]'), null);
  assert.equal(container.querySelector('[aria-label="导出收藏分页"]').querySelector('[data-page-direction="next"]'), null);
  await container.querySelector('[data-action="prepare-export"]').click();

  assert.deepEqual(calls, [
    { action: "load-export-asset-page", payload: { kind: "results", offset: 10 } },
    { action: "load-export-asset-page", payload: { kind: "favorites", offset: 10 } },
    { action: "load-export-asset-page", payload: { kind: "results", offset: 0 } },
    { action: "load-export-asset-page", payload: { kind: "favorites", offset: 0 } },
    {
      action: "prepare-export",
      payload: {
        assetIds: ["result-a", "favorite-a", "result-b"],
        assets: [resultA, favoriteA, resultB],
        outputName: "画境成品", mode: "directory", includePrompts: false, missingPolicy: "block"
      }
    }
  ]);
});

test("workflow studio switches to two stages and captures the explicit result rule", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const panels = createStudioPanels({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  panels.render("workflows", container, { templates: [], runs: [] });
  container.querySelector('[data-workflow-name]').value = "商品图与细节图";
  container.querySelector('[data-workflow-variables]').value = "产品=杯子";
  container.querySelector('[data-workflow-step-1-prompt]').value = "{{产品}} 主图";
  const stageCount = container.querySelector('[data-workflow-stage-count]');
  stageCount.value = "2";
  stageCount.dispatchEvent({ type: "change" });
  container.querySelector('[data-workflow-step-2-prompt]').value = "{{产品}} 细节图";
  container.querySelector('[data-workflow-step-2-ratio]').value = "16:9";
  container.querySelector('[data-workflow-step-2-transparent]').checked = true;
  container.querySelector('[data-workflow-result-mode]').value = "all";
  container.querySelector('[data-workflow-max-results]').value = "5";
  await container.querySelector('[data-action="save-template"]').click();

  const { template } = calls[0].payload;
  assert.equal(template.steps.length, 2);
  assert.equal(template.steps[1].aspectRatio, "16:9");
  assert.equal(template.steps[1].transparentBackground, true);
  assert.deepEqual(template.bindings, [{ fromStepId: "stage-1", toStepId: "stage-2", type: "image" }]);
  assert.deepEqual(template.resultRule, { mode: "all", maxResultsPerItem: 5 });
});

test("workflow template editor adds and removes fixed favorite references when saving a revision", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const first = { id: "favorite-fixed", sha256: "a".repeat(64), name: "固定白底", mimeType: "image/png" };
  const second = { id: "favorite-added", sha256: "b".repeat(64), name: "品牌参考", mimeType: "image/png" };
  const template = {
    templateId: "template-1", name: "主图", revision: 1, variables: [],
    steps: [{ stepId: "stage-1", name: "阶段 1", promptTemplate: "主图", mode: "pair", repeatCount: 1, maxItems: 20 }],
    bindings: [], resultRule: null, referenceInputs: [{ favoriteId: first.id, sha256: first.sha256, name: first.name }]
  };
  const panels = createStudioPanels({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  panels.render("workflows", container, { templates: [template], favorites: [first, second], runs: [] });
  await container.querySelector('[data-action="edit-template"]').click();
  const existing = container.querySelector('[data-workflow-fixed-favorite="favorite-fixed"]');
  const added = container.querySelector('[data-workflow-fixed-favorite="favorite-added"]');
  assert.equal(existing.checked, true);
  existing.checked = false;
  added.checked = true;
  await container.querySelector('[data-action="save-template"]').click();

  assert.deepEqual(calls.at(-1), {
    action: "save-template",
    payload: {
      templateId: "template-1",
      template: {
        name: "主图", variables: [],
        steps: [{ stepId: "stage-1", name: "阶段 1", promptTemplate: "主图", mode: "pair", repeatCount: 1, maxItems: 20, aspectRatio: "auto", transparentBackground: false }],
        bindings: [], resultRule: null,
        referenceInputs: [{ favoriteId: second.id, sha256: second.sha256, name: second.name }]
      }
    }
  });
});

test("workflow editor loads favorite pages with the stable offset action", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const first = { id: "favorite-page-1", sha256: "a".repeat(64), name: "第一页" };
  const second = { id: "favorite-page-2", sha256: "b".repeat(64), name: "第二页" };
  const panels = createStudioPanels({
    document,
    onAction: async (action, payload) => {
      calls.push({ action, payload });
      return action === "load-workflow-favorite-page" ? { items: [second], nextOffset: 2, total: 2 } : undefined;
    }
  });
  panels.render("workflows", container, {
    templates: [], runs: [],
    workflowFavoritePage: { items: [first], nextOffset: 1, total: 2 }
  });

  assert.ok(container.querySelector('[data-workflow-fixed-favorite="favorite-page-1"]'));
  assert.equal(container.querySelector('[data-workflow-fixed-favorite="favorite-page-2"]'), null);
  await container.querySelector('[data-action="load-workflow-favorite-page"]').click();

  assert.deepEqual(calls[0], { action: "load-workflow-favorite-page", payload: { offset: 1 } });
  assert.ok(container.querySelector('[data-workflow-fixed-favorite="favorite-page-1"]'));
  assert.ok(container.querySelector('[data-workflow-fixed-favorite="favorite-page-2"]'));
});

test("workflow preview sends runtime favorite references and shows both sources without listing prompts", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const fixed = { favoriteId: "favorite-fixed", sha256: "a".repeat(64), name: "固定白底" };
  const runtimeFavorite = { id: "favorite-runtime", sha256: "b".repeat(64), name: "本次参考", mimeType: "image/png" };
  const template = {
    templateId: "template-1", name: "主图", revision: 3, variables: [],
    steps: [{ stepId: "stage-1", name: "阶段 1", promptTemplate: "内部提示词不展示", mode: "pair", repeatCount: 1, maxItems: 20 }],
    bindings: [], resultRule: null, referenceInputs: [fixed]
  };
  const panels = createStudioPanels({
    document,
    uuid: () => "intent-1",
    onAction: async (action, payload) => {
      calls.push({ action, payload });
      if (action === "preview-template") {
        return {
          status: "ready",
          plan: { plannedCount: 2, items: [{ prompt: "内部提示词不展示" }] },
          referenceSnapshot: { fixed: [fixed], runtime: [{ favoriteId: runtimeFavorite.id, sha256: runtimeFavorite.sha256, name: runtimeFavorite.name }] }
        };
      }
      return { status: "started" };
    }
  });
  panels.render("workflows", container, { templates: [template], favorites: [{ ...runtimeFavorite }], runs: [] });
  const runtimeChoice = container.querySelector('[data-workflow-runtime-favorite="favorite-runtime"]');
  runtimeChoice.checked = true;
  runtimeChoice.dispatchEvent({ type: "change" });
  await container.querySelector('[data-action="preview-template"]').click();

  assert.deepEqual(calls[0], {
    action: "preview-template",
    payload: { templateId: "template-1", revision: 3, runtimeReferenceInputs: [{ favoriteId: runtimeFavorite.id, sha256: runtimeFavorite.sha256, name: runtimeFavorite.name }] }
  });
  const preview = container.querySelector('[aria-label="工作流预演"]');
  const text = (node) => [node.textContent, ...node.children.map(text)].filter(Boolean).join(" ");
  assert.ok(text(preview).includes("固定白底"));
  assert.ok(text(preview).includes("本次参考"));
  assert.ok(text(preview).includes("2 项"));
  assert.equal(text(preview).includes("内部提示词不展示"), false);
  assert.equal(container.querySelector('[data-action="confirm-template-start"]'), null);

  await container.querySelector('[data-action="start-template"]').click();
  assert.equal(calls[1].action, "start-template");
  assert.deepEqual(calls[1].payload.runtimeReferenceInputs, [{ favoriteId: runtimeFavorite.id, sha256: runtimeFavorite.sha256, name: runtimeFavorite.name }]);
});

test("workflow start switches to explicit recovery for an unknown operation and rotates its key after success", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  let uuidIndex = 0;
  let response = { status: "creation-unknown" };
  const panels = createStudioPanels({
    document,
    uuid: () => `intent-${++uuidIndex}`,
    onAction: async (action, payload) => { calls.push({ action, payload }); return response; }
  });
  const template = { templateId: "template-1", name: "主图", revision: 1, steps: [{}], variables: [] };
  panels.render("workflows", container, { templates: [template], runs: [] });
  await container.querySelector('[data-action="start-template"]').click();
  panels.render("workflows", container, { templates: [template], runs: [] });
  await container.querySelector('[data-action="recover-template-start"]').click();
  assert.equal(calls[0].payload.operationKey, calls[1].payload.operationKey);

  response = { status: "started" };
  panels.render("workflows", container, { templates: [template], runs: [] });
  await container.querySelector('[data-action="recover-template-start"]').click();
  assert.equal(calls[1].payload.operationKey, calls[2].payload.operationKey);
  panels.render("workflows", container, { templates: [template], runs: [] });
  await container.querySelector('[data-action="start-template"]').click();
  assert.notEqual(calls[2].payload.operationKey, calls[3].payload.operationKey);
  assert.deepEqual(calls.map(({ action }) => action), ["start-template", "recover-template-start", "recover-template-start", "start-template"]);
});

test("workflow history renders saved revisions with immutable revision numbers", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const panels = createStudioPanels({ document });
  panels.render("workflows", container, {
    templates: [], runs: [],
    templateHistory: {
      templateId: "template-1",
      revisions: [
        { templateId: "template-1", revision: 2, name: "背景流程", steps: [{}, {}] },
        { templateId: "template-1", revision: 1, name: "背景流程", steps: [{}] }
      ]
    }
  });

  const history = container.querySelector('[aria-label="模板历史版本"]');
  assert.ok(history);
  const text = history.children.map((child) => child.textContent).join(" ");
  assert.ok(text.includes("修订 2"));
  assert.ok(text.includes("修订 1"));
});

test("asset studio exposes collection rename, tags, reorder, and actual membership", async () => {
  const calls = [];
  const { shell, router, mounted } = await createBatchUi({ onStudioAction: (action, payload) => calls.push({ action, payload }) });
  router.navigate("assets");
  shell.setStudioData({
    projectResults: [], favorites: [{ id: "favorite-1", name: "杯子", mimeType: "image/png", size: 10, tags: [] }],
    collections: [
      { id: "collection-1", name: "参考", tags: ["商品"], favoriteIds: ["favorite-1"] },
      { id: "collection-2", name: "背景", tags: [], favoriteIds: [] }
    ]
  });

  const name = mounted.querySelector('[data-collection-name="collection-1"]');
  const tags = mounted.querySelector('[data-collection-tags="collection-1"]');
  name.value = "产品参考";
  tags.value = "商品, 近景";
  await mounted.querySelector('[data-action="save-collection"]').click();
  await mounted.querySelectorAll('[data-action="move-collection-up"]')[0].click();

  assert.deepEqual(calls, [
    { action: "rename-collection", payload: { collectionId: "collection-1", name: "产品参考" } },
    { action: "set-collection-tags", payload: { collectionId: "collection-1", tags: ["商品", "近景"] } },
    { action: "reorder-collections", payload: { collectionIds: ["collection-2", "collection-1"] } }
  ]);
  assert.ok(mounted.querySelector('[data-collection-count="collection-1"]')?.textContent.includes("1 个素材"));
  await mounted.querySelector('[data-action="refinement-favorite-source"]').click();
  assert.deepEqual(calls.at(-1), { action: "refinement-favorite-source", payload: { favoriteId: "favorite-1" } });
  shell.close();
});

test("asset results and favorites page independently with their own offsets", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const panels = createStudioPanels({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  panels.render("assets", container, {
    projectResults: [{ id: "result-row", projectId: "project-a", resultId: "result-1", type: "image", title: "结果" }],
    favorites: [{ id: "favorite-1", name: "收藏" }],
    collections: [],
    projectResultPage: { offset: 20, limit: 10, total: 45, nextOffset: 31 },
    favoritePage: { offset: 15, limit: 5, total: 17, nextOffset: 17 }
  });

  const resultPager = container.querySelector('[aria-label="项目结果分页"]');
  const favoritePager = container.querySelector('[aria-label="独立收藏分页"]');
  assert.ok(resultPager);
  assert.ok(favoritePager);
  await resultPager.querySelector('[data-page-direction="previous"]').click();
  await resultPager.querySelector('[data-page-direction="next"]').click();
  await favoritePager.querySelector('[data-page-direction="previous"]').click();
  assert.equal(favoritePager.querySelector('[data-page-direction="next"]'), null);

  assert.deepEqual(calls, [
    { action: "load-asset-page", payload: { kind: "results", offset: 10 } },
    { action: "load-asset-page", payload: { kind: "results", offset: 31 } },
    { action: "load-asset-page", payload: { kind: "favorites", offset: 10 } }
  ]);
});

test("asset page controls honor empty and first-page boundaries", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const calls = [];
  const panels = createStudioPanels({ document, onAction: (action, payload) => calls.push({ action, payload }) });
  panels.render("assets", container, {
    projectResults: [], favorites: [], collections: [],
    projectResultPage: { offset: 0, limit: 10, total: 0, nextOffset: 0 },
    favoritePage: { offset: 0, limit: 10, total: 12, nextOffset: 10 }
  });

  const resultPager = container.querySelector('[aria-label="项目结果分页"]');
  const favoritePager = container.querySelector('[aria-label="独立收藏分页"]');
  assert.equal(resultPager.querySelector('[data-page-direction="previous"]'), null);
  assert.equal(resultPager.querySelector('[data-page-direction="next"]'), null);
  assert.equal(favoritePager.querySelector('[data-page-direction="previous"]'), null);
  await favoritePager.querySelector('[data-page-direction="next"]').click();

  assert.deepEqual(calls, [{ action: "load-asset-page", payload: { kind: "favorites", offset: 10 } }]);

  panels.render("assets", container, {
    projectResults: [], favorites: [], collections: [],
    projectResultPage: { offset: 10, limit: 10, total: 12, nextOffset: null },
    favoritePage: { offset: 0, limit: 10, total: 0, nextOffset: null }
  });
  const finalResultPager = container.querySelector('[aria-label="项目结果分页"]');
  assert.ok(finalResultPager.querySelector('[data-page-direction="previous"]'));
  assert.equal(finalResultPager.querySelector('[data-page-direction="next"]'), null);
});

test("asset cards render lazy thumbnail Blobs and release URLs only after they leave the view", async () => {
  const panelsPath = path.join(canvasDir, "workbench", "ui", "studioPanels.mjs");
  const { createStudioPanels } = await import(pathToFileURL(panelsPath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const panels = createStudioPanels({ document });
  const revoked = [];
  const originalRevoke = globalThis.URL.revokeObjectURL;
  globalThis.URL.revokeObjectURL = (url) => {
    revoked.push(url);
    return originalRevoke.call(globalThis.URL, url);
  };
  const resultBlob = new Blob(["result-thumb"], { type: "image/webp" });
  const favoriteBlob = new Blob(["favorite-thumb"], { type: "image/webp" });
  const result = {
    id: JSON.stringify(["project-a", "result-1"]), projectId: "project-a", resultId: "result-1",
    assetId: "asset-result-1", title: "主图", type: "image", missing: false
  };
  try {
    panels.render("assets", container, {
      projectResults: [result],
      thumbnailUrls: new Map([["asset-result-1", resultBlob]]),
      favorites: [{ id: "favorite-1", name: "收藏", mimeType: "image/png", thumbnailBlob: favoriteBlob }],
      collections: []
    });
    const previews = container.querySelectorAll("[data-asset-thumbnail]");
    assert.equal(previews.length, 2);
    assert.ok(previews.every((image) => image.getAttribute("loading") === "lazy"));
    const resultUrl = previews.find((image) => image.getAttribute("data-asset-thumbnail") === "asset-result-1").getAttribute("src");
    const favoriteUrl = previews.find((image) => image.getAttribute("data-asset-thumbnail") === "favorite-1").getAttribute("src");
    assert.match(resultUrl, /^blob:/);
    assert.match(favoriteUrl, /^blob:/);

    panels.render("assets", container, {
      projectResults: [result], thumbnailUrls: new Map([["asset-result-1", resultBlob]]), favorites: [], collections: []
    });
    assert.deepEqual(revoked, [favoriteUrl]);
    assert.equal(container.querySelector('[data-asset-thumbnail="asset-result-1"]').getAttribute("src"), resultUrl);

    panels.render("assets", container, { projectResults: [], favorites: [], collections: [] });
    assert.deepEqual(revoked, [favoriteUrl, resultUrl]);
  } finally {
    globalThis.URL.revokeObjectURL = originalRevoke;
  }
});
