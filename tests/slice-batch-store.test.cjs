const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");

function loadModule(file, extras = {}) {
  const source = fs.readFileSync(path.join(canvasRoot, file), "utf8");
  const module = { exports: {} };
  const context = { module, ...extras };
  vm.runInNewContext(source, context, { filename: file });
  return module.exports;
}

function batch() {
  return {
    id: "batch-1", projectId: "project-1", sourceNodeId: "image-source", sourceWidth: 100, sourceHeight: 80, rows: 1, cols: 1,
    tiles: [{ taskId: "task-1", sliceNodeId: "slice-1", row: 0, column: 0, rect: { x: 0, y: 0, width: 100, height: 80 } }]
  };
}

function tileResultIdentity() {
  return [{ taskId: "task-1", runId: "run-1", deliveryId: "delivery-1", assetId: "asset-1" }];
}

function setup() {
  const policy = loadModule("sliceBatchPolicy.js");
  const project = { id: "project-1", graph: { nodes: [{ id: "task-1", kind: "task", status: "completed", lastRunId: "run-1", lastDeliveryId: "delivery-1" }, { id: "result-1", kind: "result", taskId: "task-1", assetId: "asset-1", runId: "run-1", deliveryId: "delivery-1", position: { x: 560, y: 0 } }, { id: "result-2", kind: "result", taskId: "task-1", assetId: "asset-2", runId: "run-1", deliveryId: "delivery-1", position: { x: 560, y: 260 } }] } };
  const projects = new Map([[project.id, project]]);
  const assets = new Map([["asset-1", { type: "image/png", size: 6 }], ["asset-2", { type: "image/jpeg", size: 9 }]]);
  const writes = [];
  const repository = {
    async loadProject(id) { return projects.get(id); },
    async mutateProject(id, update) {
      const previousProject = projects.get(id);
      const previousAssets = new Map(assets);
      try {
        const updated = await update(previousProject);
        projects.set(id, updated);
        return updated;
      } catch (error) {
        assets.clear();
        for (const [assetId, blob] of previousAssets) assets.set(assetId, blob);
        throw error;
      }
    },
    async loadAsset(id) { return assets.get(id); },
    async saveAsset(blob) {
      const id = `asset-${assets.size + 1}`;
      assets.set(id, blob);
      return id;
    }
  };
  const projectWrites = {
    async run(id, operation) { writes.push(id); return operation(); }
  };
  const sliceBatchStore = loadModule("sliceBatchStore.js", { globalThis: {
    __jsbSliceBatchPolicy: policy,
    __jsbSliceLayoutPolicy: loadModule("sliceLayoutPolicy.js")
  } });
  const storeFactory = {
    createSliceBatchStore(options) {
      return sliceBatchStore.createSliceBatchStore({ decodeImage: async () => ({ close() {} }), ...options });
    }
  };
  return { policy, project, projects, assets, writes, repository, projectWrites, storeFactory };
}

test("persists a validated batch through the project write queue", async () => {
  const state = setup();
  assert.equal(typeof state.storeFactory.createSliceBatchStore, "function");
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "encoded"
  });

  const result = await store.save("project-1", batch());

  assert.equal(result.accepted, true);
  assert.deepEqual(state.writes, ["project-1"]);
  assert.equal(state.projects.get("project-1").sliceRefinementBatches[0].id, "batch-1");
});

test("falls through a missing exact-task asset to the first available image", async () => {
  const state = setup();
  state.assets.delete("asset-1");
  state.assets.set("asset-2", { type: "image/jpeg", size: 9 });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    async encodeImage(blob) { return `encoded-${blob.type}`; }
  });

  const snapshot = await store.readTile("project-1", "batch-1", "task-1");

  assert.equal(snapshot.assetId, "asset-2");
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.image)), { base64: "encoded-image/jpeg", mimeType: "image/jpeg" });
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.images)), [{ assetId: "asset-2", base64: "encoded-image/jpeg", mimeType: "image/jpeg" }]);
  assert.equal(await store.readTile("project-1", "batch-1", "other-task"), null);
});

test("returns every current usable image in candidate order without choosing one implicitly", async () => {
  const state = setup();
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    async encodeImage(blob) { return `encoded-${blob.type}`; }
  });

  const snapshot = await store.readTile("project-1", "batch-1", "task-1");

  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.images)), [
    { assetId: "asset-1", base64: "encoded-image/png", mimeType: "image/png" },
    { assetId: "asset-2", base64: "encoded-image/jpeg", mimeType: "image/jpeg" }
  ]);
  assert.equal(snapshot.assetId, undefined);
  assert.equal(snapshot.image, undefined);
});

test("skips a corrupt exact-task image and returns the next decodable result", async () => {
  const state = setup();
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const decoded = [];
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    async decodeImage(blob) {
      decoded.push(blob.type);
      if (blob.type === "image/png") throw new Error("corrupt first image");
      return { close() {} };
    },
    async encodeImage(blob) { return `encoded-${blob.type}`; }
  });

  const snapshot = await store.readTile("project-1", "batch-1", "task-1");

  assert.equal(snapshot.assetId, "asset-2");
  assert.deepEqual(decoded, ["image/png", "image/jpeg"]);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.image)), { base64: "encoded-image/jpeg", mimeType: "image/jpeg" });
});

test("reports the tile position when every saved exact-task image is corrupt", async () => {
  const state = setup();
  state.assets.delete("asset-2");
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    async decodeImage() { throw new Error("corrupt image"); },
    encodeImage: async () => "unused"
  });

  await assert.rejects(store.readTile("project-1", "batch-1", "task-1"), /第 1 行第 1 列.*corrupt image/);
});

test("returns an empty image list when the task has no saved picture", async () => {
  const state = setup();
  state.project.graph.nodes = [{ id: "task-1", kind: "task", status: "failed" }];
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  const snapshot = await store.readTile("project-1", "batch-1", "task-1");

  assert.equal(snapshot.status, "failed");
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.images)), []);
  assert.equal(snapshot.assetId, undefined);
  assert.equal(snapshot.image, undefined);
});

test("removes one batch through the serialized project write queue", async () => {
  const state = setup();
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  assert.deepEqual(JSON.parse(JSON.stringify(await store.remove("project-1", "batch-1"))), {
    cancelled: true,
    completed: false
  });
  assert.deepEqual(JSON.parse(JSON.stringify(state.projects.get("project-1").sliceRefinementBatches)), []);
  assert.deepEqual(state.writes, ["project-1"]);
});

test("reports completed instead of cancelled when removing after stitched output is persisted", async () => {
  const state = setup();
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", title: "source", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  await store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity());
  const removal = await store.remove("project-1", "batch-1");

  assert.deepEqual(JSON.parse(JSON.stringify(removal)), { cancelled: false, completed: true });
  assert.equal(state.projects.get("project-1").graph.nodes.some((node) => node.sliceRefinementBatchId === "batch-1"), true);
});

test("reports image encoding failures with the tile row and column", async () => {
  const state = setup();
  state.projects.set("project-1", state.policy.upsertBatch(state.project, batch()));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    async encodeImage() { throw new Error("cannot encode"); }
  });

  await assert.rejects(store.readTile("project-1", "batch-1", "task-1"), /第 1 行第 1 列.*cannot encode/);
});

test("atomically stores one stitched output by batch identity and removes its pending metadata", async () => {
  const state = setup();
  const savedBatch = { ...batch(), sourceNodeId: "image-source" };
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", title: "source", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, savedBatch));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  const first = await store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity());
  const second = await store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity());
  const project = state.projects.get("project-1");
  const outputs = project.graph.nodes.filter((node) => node.sliceRefinementBatchId === "batch-1");

  assert.equal(first.accepted, true);
  assert.equal(second.accepted, true);
  assert.equal(outputs.length, 1);
  assert.equal(outputs[0].kind, "image");
  assert.equal(outputs[0].title, "stitched.png");
  assert.equal(project.sliceRefinementBatches.length, 0);
  assert.deepEqual(state.writes.slice(-2), ["project-1", "project-1"]);
});

test("stores a manual composite from current result identities even when a tile task is marked failed", async () => {
  const state = setup();
  state.project.graph.nodes[0].status = "failed";
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", title: "source", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  await store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "manual.png", tileResultIdentity());

  const project = state.projects.get("project-1");
  assert.equal(project.graph.nodes.filter((node) => node.sliceRefinementBatchId === "batch-1").length, 1);
  assert.equal(project.graph.nodes.some((node) => node.id === "task-1" && node.status === "failed"), true);
  assert.equal(project.sliceRefinementBatches.length, 0);
});

test("serializes automatic and manual completion races to one batch composite", async () => {
  const state = setup();
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", title: "source", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  let tail = Promise.resolve();
  state.projectWrites.run = (_id, operation) => {
    const current = tail.catch(() => void 0).then(operation);
    tail = current.catch(() => void 0);
    return current;
  };
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  await Promise.all([
    store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "automatic.png", tileResultIdentity()),
    store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "manual.png", tileResultIdentity())
  ]);

  const project = state.projects.get("project-1");
  assert.equal(project.graph.nodes.filter((node) => node.sliceRefinementBatchId === "batch-1").length, 1);
  assert.equal(state.assets.size, 3, "only one composite asset should be saved");
  assert.equal(project.sliceRefinementBatches.length, 0);
});

for (const source of [
  { kind: "result", assetId: "result-source-asset" },
  { kind: "file", assetId: "file-source-asset", mimeType: "image/webp" }
]) {
  test(`accepts ${source.kind} image nodes as stitched-output sources`, async () => {
    const state = setup();
    state.project.graph.nodes.push({ id: "image-source", ...source, title: "source", position: { x: 10, y: 20 } });
    state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
    const store = state.storeFactory.createSliceBatchStore({
      projectRepository: state.repository,
      projectWrites: state.projectWrites,
      policy: state.policy,
      encodeImage: async () => "unused"
    });

    const result = await store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity());

    assert.equal(result.accepted, true);
    assert.equal(state.projects.get("project-1").graph.nodes.find((node) => node.sliceRefinementBatchId === "batch-1").kind, "image");
  });
}

test("rejects a file source whose model MIME type is not an image", async () => {
  const state = setup();
  state.project.graph.nodes.push({ id: "image-source", kind: "file", assetId: "file-source-asset", mimeType: "application/pdf", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  await assert.rejects(store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity()), /找不到原图节点/);
});

test("publishes a persisted project refresh after atomic completion", async () => {
  const state = setup();
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  const updates = [];
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    notifyProjectUpdated: async (...args) => {
      updates.push(args);
      assert.equal(state.projects.get("project-1").graph.nodes.some((node) => node.sliceRefinementBatchId === "batch-1"), true);
      assert.equal(state.projects.get("project-1").sliceRefinementBatches.length, 0);
    },
    encodeImage: async () => "unused"
  });

  await store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity());

  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [["project-1", "batch-1"]]);
});

test("rejects stitched output if a tile starts a new run before completion", async () => {
  const state = setup();
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  const originalRun = tileResultIdentity();
  state.projectWrites.run = async (id, operation) => {
    state.writes.push(id);
    const project = state.projects.get(id);
    state.projects.set(id, {
      ...project,
      graph: {
        ...project.graph,
        nodes: project.graph.nodes.map((node) => node.id === "task-1"
          ? { ...node, status: "queued", lastRunId: "run-2", lastDeliveryId: undefined }
          : node)
      }
    });
    return operation();
  };
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });

  await assert.rejects(
    store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", originalRun),
    /第 1 行第 1 列.*任务结果已变化/
  );

  const project = state.projects.get("project-1");
  assert.equal(project.graph.nodes.some((node) => node.sliceRefinementBatchId === "batch-1"), false);
  assert.equal(project.sliceRefinementBatches.length, 1);
});

test("does not lose batch metadata when stitched output persistence fails", async () => {
  const state = setup();
  state.project.graph.nodes.push({ id: "image-source", kind: "image", assetId: "source-asset", title: "source", position: { x: 10, y: 20 } });
  state.projects.set("project-1", state.policy.upsertBatch(state.project, { ...batch(), sourceNodeId: "image-source" }));
  const store = state.storeFactory.createSliceBatchStore({
    projectRepository: state.repository,
    projectWrites: state.projectWrites,
    policy: state.policy,
    encodeImage: async () => "unused"
  });
  state.repository.saveAsset = async () => { throw new Error("disk full"); };

  await assert.rejects(store.complete("project-1", "batch-1", { type: "image/png", size: 12 }, "stitched.png", tileResultIdentity()), /disk full/);
  assert.equal(state.projects.get("project-1").sliceRefinementBatches.length, 1);
});
