const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const policyPath = path.join(__dirname, "..", "renderer", "canvas", "canvasWorkbenchBridgePolicy.js");
const policySource = fs.existsSync(policyPath) ? fs.readFileSync(policyPath, "utf8") : "";

function loadPolicy() {
  const context = { structuredClone };
  vm.runInNewContext(policySource, context, { filename: "canvasWorkbenchBridgePolicy.js" });
  assert.ok(context.__jsbCanvasWorkbenchBridgePolicy, "workbench bridge policy must be loaded");
  return context.__jsbCanvasWorkbenchBridgePolicy;
}

test("workbench write tracker reports pending writes and advances its revision", () => {
  const policy = loadPolicy();
  const tracker = policy.createWriteTracker();
  const initialRevision = tracker.getRevision();
  const finish = tracker.begin();

  assert.equal(tracker.hasPendingWrites(), true);
  assert.equal(tracker.getPendingCount(), 1);
  assert.ok(tracker.getRevision() > initialRevision);

  finish();
  assert.equal(tracker.hasPendingWrites(), false);
  assert.equal(tracker.getPendingCount(), 0);
});

test("guarded project load discards a snapshot if a write starts during loading", async () => {
  const policy = loadPolicy();
  const tracker = policy.createWriteTracker();
  let finishLoad;
  let applied = 0;
  let discarded = 0;
  const loaded = new Promise((resolve) => { finishLoad = resolve; });
  const request = policy.runGuardedProjectLoad({
    writeTracker: tracker,
    load: () => loaded,
    shouldApply: () => true,
    apply: () => { applied += 1; },
    discard: () => { discarded += 1; }
  });

  await new Promise((resolve) => setImmediate(resolve));
  const finishWrite = tracker.begin();
  finishLoad({ project: { id: "project-1" } });

  assert.equal(await request, false);
  assert.equal(applied, 0);
  assert.equal(discarded, 1);
  finishWrite();
});

test("workbench bridge exposes read and lifecycle calls but never current-project writes", async () => {
  const policy = loadPolicy();
  const tracker = policy.createWriteTracker();
  const storedProject = { id: "project-1", graph: { nodes: [], edges: [] } };
  const calls = [];
  const state = { project: storedProject };
  const bridge = policy.createWorkbenchBridge({
    getState: () => state,
    listProjects: async () => [],
    readProject: async (id) => { calls.push(["read", id]); return storedProject; },
    createProject: async (name) => {
      calls.push(["create", name]);
      state.project = { id: "project-2", name, graph: { nodes: [], edges: [] } };
    },
    openProject: async (id) => {
      calls.push(["open", id]);
      state.project = { ...storedProject, id };
      return true;
    },
    refreshCurrentProject: async () => { calls.push(["refresh", state.project.id]); return true; },
    canRefreshCurrentProject: () => true,
    writeTracker: tracker
  });

  assert.deepEqual(JSON.parse(JSON.stringify(bridge.capabilities())), {
    queryProject: true,
    listProjects: true,
    createProject: true,
    openProject: true,
    requestRefresh: true,
    writeCurrentProject: false
  });
  assert.equal("writeCurrentProject" in bridge, false);

  const queried = await bridge.queryProject("project-1");
  queried.graph.nodes.push({ id: "local-only" });
  assert.equal(storedProject.graph.nodes.length, 0);
  await bridge.createProject("Probe");
  await bridge.openProject("project-1");
  assert.deepEqual(calls, [["read", "project-1"], ["create", "Probe"], ["open", "project-1"]]);
});

test("requestRefresh is restricted to the current project and rejects pending writes", async () => {
  const policy = loadPolicy();
  const tracker = policy.createWriteTracker();
  const state = { project: { id: "project-current" } };
  const refreshes = [];
  const bridge = policy.createWorkbenchBridge({
    getState: () => state,
    listProjects: async () => [],
    readProject: async () => null,
    createProject: async () => null,
    openProject: async () => true,
    refreshCurrentProject: async () => { refreshes.push(state.project.id); return true; },
    canRefreshCurrentProject: () => true,
    writeTracker: tracker
  });

  await assert.rejects(bridge.requestRefresh("project-other"), /current project/i);
  const finish = tracker.begin();
  await assert.rejects(bridge.requestRefresh(), /pending project write/i);
  finish();
  assert.deepEqual(refreshes, []);

  const result = await bridge.requestRefresh();
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { refreshed: true, projectId: "project-current" });
  assert.deepEqual(refreshes, ["project-current"]);
});

test("requestRefresh refuses a project with an active task", async () => {
  const policy = loadPolicy();
  const state = { project: { id: "project-current" } };
  let refreshCalled = false;
  const bridge = policy.createWorkbenchBridge({
    getState: () => state,
    listProjects: async () => [],
    readProject: async () => null,
    createProject: async () => null,
    openProject: async () => true,
    refreshCurrentProject: async () => { refreshCalled = true; return true; },
    canRefreshCurrentProject: () => false,
    writeTracker: policy.createWriteTracker()
  });

  await assert.rejects(bridge.requestRefresh(), /task is active/i);
  assert.equal(refreshCalled, false);
});


test("workbench bridge lists project navigation summaries", async () => {
  const policy = loadPolicy();
  const summaries = [
    { id: "project-1", name: "One", updatedAt: 10 },
    { id: "project-2", name: "Two", updatedAt: 20 }
  ];
  const bridge = policy.createWorkbenchBridge({
    getState: () => ({ project: null }),
    listProjects: async () => summaries,
    readProject: async () => null,
    createProject: async () => null,
    openProject: async () => true,
    refreshCurrentProject: async () => true,
    canRefreshCurrentProject: () => true,
    writeTracker: policy.createWriteTracker()
  });

  const projects = await bridge.listProjects();
  assert.deepEqual(JSON.parse(JSON.stringify(projects)), summaries);
  assert.ok(projects.every((project) => Object.keys(project).sort().join(",") === "id,name,updatedAt"));
});

test("queryProject without an ID reads and clones the current project", async () => {
  const policy = loadPolicy();
  const currentProject = { id: "project-current", name: "Current", graph: { nodes: [], edges: [] } };
  const state = { project: currentProject };
  const repositoryReads = [];
  const bridge = policy.createWorkbenchBridge({
    getState: () => state,
    listProjects: async () => [],
    readProject: async (id) => { repositoryReads.push(id); return null; },
    createProject: async () => null,
    openProject: async () => true,
    refreshCurrentProject: async () => true,
    canRefreshCurrentProject: () => true,
    writeTracker: policy.createWriteTracker()
  });

  const queried = await bridge.queryProject();
  assert.deepEqual(JSON.parse(JSON.stringify(queried)), currentProject);
  queried.graph.nodes.push({ id: "local-only" });
  assert.equal(currentProject.graph.nodes.length, 0);
  assert.deepEqual(repositoryReads, []);
});
test("workbench capabilities advertise project navigation", () => {
  const policy = loadPolicy();
  const bridge = policy.createWorkbenchBridge({
    getState: () => ({ project: null }),
    listProjects: async () => [],
    readProject: async () => null,
    createProject: async () => null,
    openProject: async () => true,
    refreshCurrentProject: async () => true,
    canRefreshCurrentProject: () => true,
    writeTracker: policy.createWriteTracker()
  });

  assert.equal(bridge.capabilities().listProjects, true);
});