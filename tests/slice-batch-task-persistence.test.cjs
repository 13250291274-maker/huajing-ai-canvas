const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const background = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "background.js"), "utf8");
const start = background.indexOf('  if (raw && raw.type === "LINK_BATCH_IMAGES") {');
const end = background.indexOf("\n  if (!isExtensionMessage(raw))", start);
assert.ok(start >= 0 && end > start, "background must contain the batch image link handler");
const linkBatchImagesHandler = background.slice(start, end);

function runLinkBatchImages(initialProject, schedulePersist, prompt = null) {
  let project = structuredClone(initialProject);
  const timers = [];
  schedulePersist((update, delay) => {
    timers.push(setTimeout(() => {
      project = update(project);
    }, delay));
  });
  let edgeId = 0;
  const context = {
    schedulerReady: Promise.resolve(),
    projectWrites: { run(_projectId, callback) { return callback(); } },
    projectRepository: {
      async loadProject() { return structuredClone(project); },
      async mutateProject(_projectId, update) {
        project = await update(structuredClone(project));
        return structuredClone(project);
      }
    },
    crypto: { randomUUID: () => `new-edge-${++edgeId}` },
    broadcast: async () => {},
    setTimeout
  };
  const handler = vm.runInNewContext(`(function(raw, sender, sendResponse) { ${linkBatchImagesHandler}\n return false; })`, context);
  let sendResponse;
  const responsePromise = new Promise((resolve) => { sendResponse = resolve; });
  const handled = handler({
    type: "LINK_BATCH_IMAGES",
    projectId: "project-1",
    taskId: "task-new",
    imageNodeIds: ["slice-1", "source-1"],
    preserveInputOrder: true,
    ...(typeof prompt === "string" ? { prompt } : {})
  }, {}, sendResponse);
  return {
    handled,
    responsePromise,
    project: () => project,
    cleanup: () => timers.forEach(clearTimeout)
  };
}

function projectWith(nodes) {
  return { id: "project-1", graph: { nodes, edges: [] } };
}

test("waits for a new task and slice image to reach the project graph before linking", async () => {
  const task = { id: "task-new", kind: "task", prompt: "stale prompt", inputEdgeOrder: [] };
  const invocation = runLinkBatchImages(projectWith([{ id: "source-1", kind: "image" }]), (persist) => {
    persist((project) => ({ ...project, graph: { ...project.graph, nodes: [...project.graph.nodes, { id: "slice-1", kind: "image" }] } }), 15);
    persist((project) => ({ ...project, graph: { ...project.graph, nodes: [...project.graph.nodes, task] } }), 35);
  }, "exact refinement prompt");

  try {
    const response = await invocation.responsePromise;
    assert.equal(invocation.handled, true);
    assert.equal(response?.accepted, true, response?.error);
    assert.equal(response?.promptPersisted, true);
    assert.equal(invocation.project().graph.nodes.find((node) => node.id === task.id)?.prompt, "exact refinement prompt");
    const edges = Array.from(invocation.project().graph.edges);
    assert.equal(edges.length, 2);
    assert.ok(edges.some((edge) => edge.source === "slice-1" && edge.target === task.id));
    assert.ok(edges.some((edge) => edge.source === "source-1" && edge.target === task.id));
  } finally {
    invocation.cleanup();
  }
});

test("waits for a delayed slice image even when the task is already persisted", async () => {
  const task = { id: "task-new", kind: "task", prompt: "keep existing prompt", inputEdgeOrder: [] };
  const invocation = runLinkBatchImages(projectWith([
    task,
    { id: "source-1", kind: "image" }
  ]), (persist) => {
    persist((project) => ({ ...project, graph: { ...project.graph, nodes: [...project.graph.nodes, { id: "slice-1", kind: "image" }] } }), 35);
  });

  try {
    const response = await invocation.responsePromise;
    assert.equal(invocation.handled, true);
    assert.equal(response?.accepted, true, response?.error);
    assert.equal(response?.promptPersisted, false);
    assert.equal(invocation.project().graph.nodes.find((node) => node.id === task.id)?.prompt, "keep existing prompt");
    const edges = Array.from(invocation.project().graph.edges);
    assert.equal(edges.length, 2);
    assert.ok(edges.some((edge) => edge.source === "slice-1" && edge.target === task.id));
    assert.ok(edges.some((edge) => edge.source === "source-1" && edge.target === task.id));
  } finally {
    invocation.cleanup();
  }
});
