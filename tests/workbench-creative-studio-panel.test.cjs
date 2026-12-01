const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/ui/creativeStudioPanel.mjs");

class FakeElement {
  constructor(ownerDocument, tagName = "div") {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = {};
    this.value = "";
    this.checked = false;
    this.disabled = false;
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
    if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, callback) { this.listeners.set(type, [...(this.listeners.get(type) || []), callback]); }
  dispatchEvent(event) {
    event.target ||= this;
    return (this.listeners.get(event.type) || []).map((callback) => callback(event));
  }
  async click() { await Promise.all(this.dispatchEvent({ type: "click", target: this }).map((value) => Promise.resolve(value))); }
  querySelectorAll(selector) {
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (!attr) return [];
    const found = [];
    const visit = (node) => {
      if (node.attributes.has(attr[1]) && (attr[2] === undefined || node.getAttribute(attr[1]) === attr[2])) found.push(node);
      node.children.forEach(visit);
    };
    this.children.forEach(visit);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

class FakeDocument { createElement(tagName) { return new FakeElement(this, tagName); } }

async function createPanel() {
  const { createCreativeStudioPanel } = await import(pathToFileURL(modulePath));
  const document = new FakeDocument();
  const container = document.createElement("div");
  const actions = [];
  const panel = createCreativeStudioPanel({ document, onAction: (action, payload) => actions.push({ action, payload }) });
  return { document, container, actions, panel };
}

function version(id, assetId = `asset-${id}`, parentVersionId = null) {
  return { id: `version-${id}`, projectId: "creative-project-a", assetId, assetSha256: "a".repeat(64),
    assetSize: 12, assetMimeType: "image/png", parentVersionId, title: id, createdAt: 1 };
}

test("project home creates a named studio project and imports an image without changing the source Blob", async () => {
  const { container, actions, panel } = await createPanel();
  panel.render(container, {});
  const name = container.querySelector("[data-creative-project-name]");
  name.value = "海报项目";
  name.dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="creative:create-project"]').click();
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "海报项目" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [],
    creativeVersions: []
  });
  const image = new Blob(["source"], { type: "image/png" });
  Object.defineProperty(image, "name", { value: "原图.png" });
  const file = container.querySelector("[data-creative-asset-file]");
  file.files = [image];
  await Promise.all(file.dispatchEvent({ type: "change" }));
  await container.querySelector('[data-action="creative:import-asset"]').click();
  assert.equal(actions[0].action, "creative:create-project");
  assert.deepEqual(actions[0].payload, { name: "海报项目" });
  assert.equal(actions[1].action, "creative:import-asset");
  assert.equal(actions[1].payload.blob, image);
  assert.equal(actions[1].payload.name, "原图.png");
});

test("project home can create an associated project from selected legacy canvases", async () => {
  const { container, actions, panel } = await createPanel();
  panel.render(container, { sourceCanvasProjects: [
    { id: "core-canvas-a", name: "旧画布 A" },
    { id: "core-canvas-b", name: "旧画布 B" }
  ] });
  const source = container.querySelector('[data-source-canvas-id="core-canvas-b"]');
  assert.ok(source);
  source.checked = true;
  source.dispatchEvent({ type: "change" });
  const name = container.querySelector("[data-creative-project-name]");
  name.value = "整理后的工程";
  name.dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="creative:create-project"]').click();
  assert.deepEqual(actions[0], { action: "creative:create-project", payload: {
    name: "整理后的工程", sourceCanvasIds: ["core-canvas-b"]
  } });
});

test("project home exposes archive, restore, and copy-settings actions without deleting projects", async () => {
  const { container, actions, panel } = await createPanel();
  panel.render(container, {
    creativeProjects: [
      { id: "creative-project-a", name: "工作室", archived: false },
      { id: "creative-project-old", name: "旧工程", archived: true }
    ],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [],
    creativeVersions: []
  });
  const projectActions = container.querySelectorAll('[data-project-card="creative-project-a"]')[0];
  await projectActions.querySelector('[data-action="creative:archive-project"]').click();
  await projectActions.querySelector('[data-action="creative:copy-project-settings"]').click();
  await container.querySelector('[data-project-card="creative-project-old"]')
    .querySelector('[data-action="creative:restore-project"]').click();
  assert.deepEqual(actions.map(({ action, payload }) => [action, payload.projectId]), [
    ["creative:archive-project", "creative-project-a"],
    ["creative:copy-project-settings", "creative-project-a"],
    ["creative:restore-project", "creative-project-old"]
  ]);
});

test("project home shows the real project summary and current-version cover when present", async () => {
  const { container, panel } = await createPanel();
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室", currentVersionId: "version-one", updatedAt: 20 }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [{ id: "asset-one", projectId: "creative-project-a", name: "封面.png" }],
    creativeVersions: [version("one")],
    currentVersionPreview: "data:image/png;base64,AA==",
    creativeFlows: [{ id: "flow-a", projectId: "creative-project-a", name: "春季视觉流程", updatedAt: 25 }],
    creativeFlowRuns: [{ runId: "run-a", flowId: "flow-a", status: "paused" }],
    creativeReviewBoard: [{ versionId: "version-one", status: "pending", score: 4, createdAt: 1 }]
  });
  assert.ok(container.querySelector('[data-project-summary="creative-project-a"]'));
  assert.ok(container.querySelector('[data-project-cover="creative-project-a"]'));
  assert.ok(container.querySelector('[data-project-flow="flow-a"]'));
  assert.ok(container.querySelector('[data-project-pending-count="1"]'));
  assert.ok(container.querySelector('[data-project-open-run-count="1"]'));
});

test("project versions display their tree, compare two to four previews, and save a review", async () => {
  const { container, actions, panel } = await createPanel();
  const versions = [version("one"), version("two", "asset-two", "version-one"), version("three", "asset-three")];
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: versions.map((entry) => ({ id: entry.assetId, projectId: entry.projectId, name: `${entry.title}.png`, mimeType: "image/png" })),
    creativeVersions: versions,
    comparisonPreviews: new Map(versions.map((entry) => [entry.id, "data:image/png;base64,AA=="]))
  });
  const checks = container.querySelectorAll("[data-comparison-version]");
  checks[0].checked = true;
  checks[0].dispatchEvent({ type: "change" });
  await container.querySelector('[data-action="creative:compare-versions"]').click();
  assert.equal(actions.length, 0, "a single image cannot start comparison");
  checks[1].checked = true;
  checks[1].dispatchEvent({ type: "change" });
  await container.querySelector('[data-action="creative:compare-versions"]').click();
  assert.deepEqual(actions[0], { action: "creative:compare-versions", payload: { projectId: "creative-project-a", versionIds: ["version-one", "version-two"] } });
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: versions.map((entry) => ({ id: entry.assetId, projectId: entry.projectId, name: `${entry.title}.png`, mimeType: "image/png" })),
    creativeVersions: versions,
    comparisonPreviews: new Map(versions.map((entry) => [entry.id, "data:image/png;base64,AA=="]))
  });
  assert.equal(container.querySelectorAll("[data-comparison-preview]").length, 2);
  container.querySelector("[data-review-decision]").value = "approved";
  container.querySelector("[data-review-decision]").dispatchEvent({ type: "change" });
  container.querySelector("[data-review-score]").value = "5";
  container.querySelector("[data-review-score]").dispatchEvent({ type: "input" });
  container.querySelector("[data-review-tags]").value = "封面, 定稿";
  container.querySelector("[data-review-tags]").dispatchEvent({ type: "input" });
  container.querySelector("[data-review-notes]").value = "保留留白";
  container.querySelector("[data-review-notes]").dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="creative:save-review"]').click();
  assert.deepEqual(actions[1], { action: "creative:save-review", payload: {
    projectId: "creative-project-a", versionId: "version-one", decision: "approved",
    candidateVersionIds: ["version-one", "version-two"], score: 5, tags: ["封面", "定稿"], notes: "保留留白"
  } });
});

test("versions can be named, branched from an exact parent, and made current", async () => {
  const { container, actions, panel } = await createPanel();
  const versions = [version("one"), version("two", "asset-two", "version-one")];
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室", currentVersionId: "version-one" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [],
    creativeVersions: versions
  });
  const branchVersion = container.querySelector("[data-branch-version]");
  branchVersion.value = "version-two";
  branchVersion.dispatchEvent({ type: "change" });
  const branchTitle = container.querySelector("[data-branch-title]");
  branchTitle.value = "再尝试一个方向";
  branchTitle.dispatchEvent({ type: "input" });
  const branchNotes = container.querySelector("[data-branch-notes]");
  branchNotes.value = "从第二版继续";
  branchNotes.dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="creative:branch-version"]').click();
  await container.querySelector('[data-version-current="version-two"]').click();
  assert.deepEqual(actions, [
    { action: "creative:branch-version", payload: {
      projectId: "creative-project-a", versionId: "version-two", title: "再尝试一个方向", notes: "从第二版继续"
    } },
    { action: "creative:set-current-version", payload: { projectId: "creative-project-a", versionId: "version-two" } }
  ]);
});

test("selection board stores one candidate with a zero score and supports persistent status filters", async () => {
  const { container, actions, panel } = await createPanel();
  const versions = [version("one"), version("two", "asset-two", "version-one")];
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [],
    creativeVersions: versions,
    creativeReviewBoard: [
      { versionId: "version-one", status: "pending", score: 0, tags: ["再看"], note: "先留着", createdAt: 1 },
      { versionId: "version-two", status: "selected", score: 5, tags: ["定稿"], note: "已确认", createdAt: 2 }
    ]
  });
  container.querySelector("[data-review-score]").value = "0";
  container.querySelector("[data-review-score]").dispatchEvent({ type: "input" });
  container.querySelector("[data-board-status]").value = "rejected";
  container.querySelector("[data-board-status]").dispatchEvent({ type: "change" });
  container.querySelector("[data-review-notes]").value = "不采用";
  container.querySelector("[data-review-notes]").dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="creative:save-board-record"]').click();
  assert.deepEqual(actions[0], { action: "creative:save-board-record", payload: {
    projectId: "creative-project-a", versionId: "version-one", status: "rejected", score: 0, tags: [], notes: "不采用"
  } });
  container.querySelector("[data-board-filter]").value = "selected";
  container.querySelector("[data-board-filter]").dispatchEvent({ type: "change" });
  assert.equal(container.querySelectorAll('[data-board-entry="version-two"]').length, 1);
  assert.equal(container.querySelectorAll('[data-board-entry="version-one"]').length, 0);
});

test("delivery selection freezes the chosen version order with prompts excluded by default", async () => {
  const { container, actions, panel } = await createPanel();
  const versions = [version("one"), version("two", "asset-two", "version-one")];
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [],
    creativeVersions: versions,
    deliverySets: []
  });
  const checks = container.querySelectorAll("[data-delivery-version]");
  checks[1].checked = true;
  checks[1].dispatchEvent({ type: "change" });
  checks[0].checked = true;
  checks[0].dispatchEvent({ type: "change" });
  const name = container.querySelector("[data-delivery-name]");
  name.value = "客户交付";
  name.dispatchEvent({ type: "input" });
  await container.querySelector('[data-action="creative:create-delivery"]').click();
  assert.deepEqual(actions, [{ action: "creative:create-delivery", payload: {
    projectId: "creative-project-a", name: "客户交付", versionIds: ["version-two", "version-one"], includePrompts: false
  } }]);
  const includePrompts = container.querySelector("[data-delivery-include-prompts]");
  assert.equal(includePrompts.checked, false);
  includePrompts.checked = true;
  includePrompts.dispatchEvent({ type: "change" });
  await container.querySelector('[data-action="creative:create-delivery"]').click();
  assert.equal(actions[1].payload.includePrompts, true);
});

test("delivery UI offers a split ZIP export and passes the selected format", async () => {
  const { container, actions, panel } = await createPanel();
  panel.render(container, {
    creativeProjects: [{ id: "creative-project-a", name: "工作室" }],
    activeCreativeProjectId: "creative-project-a",
    creativeAssets: [],
    creativeVersions: [version("one")],
    deliverySets: [{ id: "delivery-one", projectId: "creative-project-a", name: "定稿", frozen: true }]
  });
  const mode = container.querySelector("[data-delivery-export-mode]");
  mode.value = "zip";
  mode.dispatchEvent({ type: "change" });
  await container.querySelector('[data-action="creative:export-delivery"]').click();
  assert.deepEqual(actions[0], { action: "creative:export-delivery", payload: {
    projectId: "creative-project-a", deliveryId: "delivery-one", mode: "zip"
  } });
});
