const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const routerPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "ui", "router.mjs");

test("router preserves project context, filters, and selection across view navigation", async () => {
  assert.ok(fs.existsSync(routerPath), "the workbench router module must exist");
  const { createWorkbenchRouter, WORKBENCH_VIEWS } = await import(pathToFileURL(routerPath));
  const router = createWorkbenchRouter();
  assert.equal(typeof router.selectTask, "function", "task selection must have its own project-scoped state");

  router.setProject("project-1");
  router.setFilter("tasks", "queued");
  router.select("task-7");
  router.selectTask('["project-1","task-7"]');
  router.navigate("tasks");
  router.navigate("workflows");

  assert.deepEqual(WORKBENCH_VIEWS.map((view) => view.id), ["canvas", "assistant", "gallery", "tasks", "batches", "workflows", "creative", "assets", "exports", "backup", "refinement"]);
  assert.deepEqual(router.getState(), {
    view: "workflows",
    projectId: "project-1",
    filters: { tasks: "queued" },
    selectedId: "task-7",
    taskSelectedKey: '["project-1","task-7"]'
  });
});

test("router accepts the persistent results gallery as a workbench view", async () => {
  const { createWorkbenchRouter, WORKBENCH_VIEWS } = await import(pathToFileURL(routerPath));
  const router = createWorkbenchRouter({ view: "gallery", projectId: "project-1", filters: { galleryScope: "favorites" } });

  assert.equal(router.getState().view, "gallery");
  router.navigate("assets");
  router.navigate("gallery");

  assert.ok(WORKBENCH_VIEWS.some(({ id }) => id === "gallery"));
  assert.equal(router.getState().view, "gallery");
  assert.deepEqual(router.getState().filters, { galleryScope: "favorites" });
});
