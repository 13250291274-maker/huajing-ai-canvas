const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/creativeStudioController.mjs");

function makeState() {
  const projects = new Map();
  const assets = new Map();
  const versions = [];
  const reviews = [];
  const deliveries = [];
  const flows = new Map();
  const sourceCanvases = new Map([
    ["core-canvas-a", { id: "core-canvas-a", name: "旧画布 A" }],
    ["core-canvas-b", { id: "core-canvas-b", name: "旧画布 B" }]
  ]);
  const previews = new Map();
  const statuses = [];
  const storage = new Map();
  const saved = [];
  let id = 0;
  const creative = {
    projects: {
      async getProject(key) { return projects.get(key) || null; },
      async createProject(record) { const created = { ...record, revision: 1 }; projects.set(record.id, created); return created; },
      async updateProject(key, revision, patch) {
        const current = projects.get(key);
        if (!current || current.revision !== revision) throw new Error("stale");
        const updated = { ...current, ...patch, revision: revision + 1 };
        projects.set(key, updated);
        return updated;
      },
      async listProjects() { return [...projects.values()]; }
    },
    assets: {
      async getAsset(key) { return assets.get(key) || null; },
      async listAssetsByProject(projectId) { return [...assets.values()].filter((asset) => asset.projectId === projectId); }
    },
    versions: {
      async createVersion(record) { const created = { id: `version-${versions.length + 1}`, ...record }; versions.push(created); return created; },
      async getVersion(key) { return versions.find((version) => version.id === key) || null; },
      async listVersionsByProject(projectId) { return versions.filter((version) => version.projectId === projectId); }
    },
    reviewDecisions: { async listDecisionsByProject(projectId) { return reviews.filter((decision) => decision.projectId === projectId); } },
    deliverySets: { async listDeliverySetsByProject(projectId) { return deliveries.filter((delivery) => delivery.projectId === projectId); } },
    flows: {
      async listFlowsByProject(projectId) { return [...flows.values()].filter((flow) => flow.projectId === projectId); },
      async createFlow(flow) { flows.set(flow.id, structuredClone(flow)); return structuredClone(flow); }
    }
  };
  const importedBlob = new Blob(["asset"], { type: "image/png" });
  const assetService = {
    async importAsset({ projectId, blob, name }) {
      const record = { id: `asset-${++id}`, projectId, blobId: `blob-${id}`, sha256: "a".repeat(64), size: blob.size, mimeType: blob.type, name };
      assets.set(record.id, record);
      return record;
    },
    async getAsset(assetId) { return assets.get(assetId) || null; },
    async listAssets(projectId) { return [...assets.values()].filter((asset) => asset.projectId === projectId); },
    async loadBlob() { return importedBlob; }
  };
  const versionService = {
    async createVersion(input) {
      const record = { id: `version-${++id}`, ...input, assetSha256: "a".repeat(64), assetSize: 5, assetMimeType: "image/png", createdAt: id };
      versions.push(record);
      return record;
    },
    async listVersionTree(projectId) {
      return versions.filter((version) => version.projectId === projectId).map((version) => ({ version, children: [] }));
    }
  };
  const reviewService = {
    async appendDecision(input) { reviews.push(input); return input; },
    async appendBoardRecord(input) {
      const record = { ...input, type: "candidate-board", note: input.notes || "", createdAt: reviews.length + 1 };
      reviews.push(record);
      return record;
    },
    async listBoard({ projectId, status } = {}) {
      const latest = new Map();
      for (const record of [...reviews].filter((entry) => entry.type === "candidate-board" && entry.projectId === projectId)
        .sort((left, right) => right.createdAt - left.createdAt)) {
        if (!latest.has(record.versionId)) latest.set(record.versionId, record);
      }
      return [...latest.values()].filter((entry) => !status || entry.status === status);
    }
  };
  const deliveryService = { async freezeDeliverySet(input) {
    const record = { id: `delivery-${++id}`, projectId: input.projectId, name: input.deliveryNote, frozen: true, snapshot: input };
    deliveries.push(record);
    return record;
  } };
  return { projects, assets, versions, reviews, deliveries, previews, statuses, storage, saved, creative, assetService,
    versionService, reviewService, deliveryService, importedBlob, flows, sourceCanvases,
    canvasReader: {
      async listProjects() { return [...sourceCanvases.values()]; },
      async queryProject(key) { return sourceCanvases.get(key) || null; }
    },
    nextId: () => `id-${++id}` };
}

test("project controller persists projects, imports content-addressed assets, and creates immutable versions", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: state.assetService,
    versionService: state.versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    storage: { getItem: (key) => state.storage.get(key) || null, setItem: (key, value) => state.storage.set(key, value) },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });
  await controller.handleAction("creative:create-project", { name: "  海报项目  " });
  const project = [...state.projects.values()][0];
  assert.equal(project.name, "海报项目");
  await controller.handleAction("creative:import-asset", { projectId: project.id, blob: state.importedBlob, name: "原图.png" });
  const asset = [...state.assets.values()][0];
  await controller.handleAction("creative:create-version", { projectId: project.id, assetId: asset.id, title: "主图 A" });
  const version = state.versions[0];
  assert.equal(version.assetId, asset.id);
  assert.equal(version.parentVersionId, null);
  assert.deepEqual(version.recipeSnapshot, { schemaVersion: 1, kind: "creative-asset", assetId: asset.id,
    sha256: asset.sha256, size: asset.size, mimeType: asset.mimeType });
  assert.ok(state.saved.at(-1).creativeVersionTree);
});

test("comparison, append-only review, and frozen delivery use checked version IDs and default private prompts", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const project = { id: "creative-project-existing", name: "工作室", archived: false, revision: 1 };
  const assetA = { id: "asset-a", projectId: project.id, blobId: "blob-a", sha256: createHash("sha256").update("blob-a").digest("hex"), size: 6, mimeType: "image/png", name: "A.png" };
  const assetB = { id: "asset-b", projectId: project.id, blobId: "blob-b", sha256: createHash("sha256").update("blob-b").digest("hex"), size: 6, mimeType: "image/png", name: "B.png" };
  state.projects.set(project.id, project);
  state.assets.set(assetA.id, assetA);
  state.assets.set(assetB.id, assetB);
  state.versions.push(
    { id: "version-a", projectId: project.id, assetId: assetA.id, assetSha256: assetA.sha256, assetSize: assetA.size, assetMimeType: assetA.mimeType, parentVersionId: null, title: "A", createdAt: 1 },
    { id: "version-b", projectId: project.id, assetId: assetB.id, assetSha256: assetB.sha256, assetSize: assetB.size, assetMimeType: assetB.mimeType, parentVersionId: "version-a", title: "B", createdAt: 2 }
  );
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: { ...state.assetService, async getAsset(id) { return state.assets.get(id); }, async listAssets() { return [...state.assets.values()]; }, async loadBlob(blobId) { return new Blob([blobId], { type: "image/png" }); } },
    versionService: { ...state.versionService, async listVersionTree() { return state.versions.map((version) => ({ version, children: [] })); } },
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    storage: { getItem: () => project.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });
  await controller.refresh();
  await controller.handleAction("creative:compare-versions", { projectId: project.id, versionIds: ["version-a", "version-b"] });
  assert.equal(state.saved.at(-1).comparisonPreviews.size, 2);
  await controller.handleAction("creative:save-review", { projectId: project.id, versionId: "version-b",
    candidateVersionIds: ["version-a", "version-b"], decision: "approved", score: 4.5, tags: ["定稿"], notes: "保留留白" });
  assert.equal(state.reviews[0].versionId, "version-b");
  await controller.handleAction("creative:create-delivery", {
    projectId: project.id, name: "客户交付", versionIds: ["version-b", "version-a"], includePrompts: false
  });
  assert.deepEqual(state.deliveries[0].snapshot.privacy, { includePrompts: false });
  assert.deepEqual(state.deliveries[0].snapshot.outputOrder, ["version-b", "version-a"]);
});

test("branches from an exact prior version and changes the active version without mutating history", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const project = { id: "creative-project-branches", name: "工作室", archived: false, revision: 1 };
  const sourceBlob = new Blob(["blob-branch"], { type: "image/png" });
  const asset = { id: "asset-branch", projectId: project.id, blobId: "blob-branch",
    sha256: createHash("sha256").update("blob-branch").digest("hex"), size: sourceBlob.size, mimeType: "image/png", name: "主图.png" };
  const parent = { id: "version-parent", projectId: project.id, assetId: asset.id, assetSha256: asset.sha256,
    assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: null, title: "原始版本",
    recipeSnapshot: { kind: "import", prompt: "保留这段文字", settings: { seed: 17 } }, createdAt: 1 };
  state.projects.set(project.id, project);
  state.assets.set(asset.id, asset);
  state.versions.push(parent);
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: { ...state.assetService, async loadBlob() { return sourceBlob; } },
    versionService: {
      ...state.versionService,
      async createVersion(input) {
        const version = { id: "version-branch", ...input, assetSha256: asset.sha256, assetSize: asset.size,
          assetMimeType: asset.mimeType, createdAt: 2 };
        state.versions.push(version);
        return version;
      }
    },
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    storage: { getItem: () => project.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });
  await controller.refresh();

  const branch = await controller.handleAction("creative:branch-version", {
    projectId: project.id, versionId: parent.id, title: "新背景方案", notes: "先保留原图"
  });
  assert.equal(branch.parentVersionId, parent.id);
  assert.equal(branch.assetId, parent.assetId);
  assert.equal(branch.assetSha256, parent.assetSha256);
  assert.deepEqual(branch.recipeSnapshot, parent.recipeSnapshot);
  assert.equal(branch.title, "新背景方案");
  assert.equal(branch.notes, "先保留原图");
  assert.equal(state.projects.get(project.id).currentVersionId, branch.id);
  await controller.handleAction("creative:set-current-version", { projectId: project.id, versionId: parent.id });
  assert.equal(state.projects.get(project.id).currentVersionId, parent.id);
  assert.equal(state.versions[0].title, "原始版本");
  assert.equal(state.versions[0].parentVersionId, null);
});

test("rejects setting current version when the version belongs to another project", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const project = { id: "creative-project-current", name: "当前项目", archived: false, revision: 1 };
  const otherProject = { id: "creative-project-other", name: "其他项目", archived: false, revision: 1 };
  state.projects.set(project.id, project);
  state.projects.set(otherProject.id, otherProject);
  state.versions.push({ id: "version-other-project", projectId: otherProject.id, assetId: "asset-other",
    assetSha256: "a".repeat(64), assetSize: 1, assetMimeType: "image/png", parentVersionId: null,
    recipeSnapshot: {}, createdAt: 1 });
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: state.assetService,
    versionService: state.versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    storage: { getItem: () => project.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });

  const result = await controller.handleAction("creative:set-current-version", {
    projectId: project.id, versionId: "version-other-project"
  });

  assert.equal(result.status, "rejected");
  assert.match(result.error, /当前项目|不属于该项目/);
  assert.equal(state.projects.get(project.id).currentVersionId, undefined);
});

test("does not branch from a prior version when its stored asset bytes fail verification", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const project = { id: "creative-project-unverified", name: "工作室", archived: false, revision: 1 };
  const recordedBlob = new Blob(["recorded image"], { type: "image/png" });
  const changedBlob = new Blob(["changed image"], { type: "image/png" });
  const asset = { id: "asset-unverified", projectId: project.id, blobId: "blob-unverified",
    sha256: createHash("sha256").update("recorded image").digest("hex"), size: recordedBlob.size,
    mimeType: recordedBlob.type, name: "主图.png" };
  state.projects.set(project.id, project);
  state.assets.set(asset.id, asset);
  state.versions.push({ id: "version-unverified", projectId: project.id, assetId: asset.id,
    assetSha256: asset.sha256, assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: null,
    recipeSnapshot: { kind: "import" }, createdAt: 1 });
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: { ...state.assetService, async loadBlob() { return changedBlob; } },
    versionService: state.versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    storage: { getItem: () => project.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });

  const result = await controller.handleAction("creative:branch-version", {
    projectId: project.id, versionId: "version-unverified", title: "新方案"
  });

  assert.equal(result.status, "rejected");
  assert.match(result.error, /校验失败/);
  assert.equal(state.versions.length, 1);
  assert.equal(state.projects.get(project.id).currentVersionId, undefined);
});

test("creates and updates legacy canvas links without changing the Core canvas records", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const before = structuredClone([...state.sourceCanvases.values()]);
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: state.assetService,
    versionService: state.versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    canvasReader: state.canvasReader,
    storage: { getItem: () => null, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });

  const created = await controller.handleAction("creative:create-project", {
    name: "新创作工程", sourceCanvasIds: ["core-canvas-a"]
  });
  assert.deepEqual(created.sourceCanvasIds, ["core-canvas-a"]);
  assert.deepEqual(state.saved.at(-1).sourceCanvasProjects.map(({ id }) => id), ["core-canvas-a", "core-canvas-b"]);
  await controller.handleAction("creative:update-source-canvases", {
    projectId: created.id, sourceCanvasIds: ["core-canvas-b"]
  });
  assert.deepEqual(state.projects.get(created.id).sourceCanvasIds, ["core-canvas-b"]);
  await controller.handleAction("creative:archive-project", { projectId: created.id });
  assert.equal(state.projects.get(created.id).archived, true);
  await controller.handleAction("creative:restore-project", { projectId: created.id });
  assert.equal(state.projects.get(created.id).archived, false);
  assert.deepEqual([...state.sourceCanvases.values()], before);
});

test("saves a single candidate board decision independently of a 2–4 image comparison", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const project = { id: "creative-project-board", name: "选片工程", archived: false, revision: 1 };
  const asset = { id: "asset-board", projectId: project.id, blobId: "blob-board", sha256: "a".repeat(64), size: 5,
    mimeType: "image/png", name: "候选.png" };
  const version = { id: "version-board", projectId: project.id, assetId: asset.id, assetSha256: asset.sha256,
    assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: null, recipeSnapshot: {}, createdAt: 1 };
  state.projects.set(project.id, project);
  state.assets.set(asset.id, asset);
  state.versions.push(version);
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: state.assetService,
    versionService: state.versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    storage: { getItem: () => project.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });

  const saved = await controller.handleAction("creative:save-board-record", {
    projectId: project.id, versionId: version.id, status: "selected", score: 0, tags: ["重点复核"], notes: "当前先保留"
  });

  assert.equal(saved.type, "candidate-board");
  assert.equal(saved.score, 0);
  assert.equal(state.saved.at(-1).creativeReviewBoard[0].versionId, version.id);
});

test("copies project flow settings with new identities and does not copy running records", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const sourceProject = { id: "creative-project-source", name: "原工程", archived: false, revision: 1,
    sourceCanvasIds: ["core-canvas-a"] };
  state.projects.set(sourceProject.id, sourceProject);
  state.flows.set("flow-source", {
    id: "flow-source", projectId: sourceProject.id, name: "春季产品图", revision: 4,
    graph: { nodes: [
      { nodeId: "node-parameters", type: "parameter-input", position: { x: 1, y: 2 }, config: { name: "风格", values: ["自然", "棚拍"] } },
      { nodeId: "node-output", type: "delivery-output", position: { x: 3, y: 4 }, config: { name: "成品" } }
    ], edges: [] }, createdAt: 1, updatedAt: 5
  });
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService: state.assetService,
    versionService: state.versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    canvasReader: state.canvasReader,
    storage: { getItem: () => sourceProject.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });

  const copied = await controller.handleAction("creative:copy-project-settings", { projectId: sourceProject.id });
  assert.equal(copied.status, undefined);
  assert.equal(copied.id.startsWith("creative-project-"), true);
  assert.notEqual(copied.id, sourceProject.id);
  assert.deepEqual(copied.sourceCanvasIds, ["core-canvas-a"]);
  assert.equal(copied.currentVersionId, undefined);
  const [copiedFlow] = await state.creative.flows.listFlowsByProject(copied.id);
  assert.ok(copiedFlow);
  assert.notEqual(copiedFlow.id, "flow-source");
  assert.notEqual(copiedFlow.graph.nodes[0].nodeId, "node-parameters");
  assert.deepEqual(copiedFlow.graph.nodes[0].config, { name: "风格", values: ["自然", "棚拍"] });
  assert.equal(state.saved.at(-1).activeCreativeProjectId, copied.id);
  assert.deepEqual(sourceProject, { id: "creative-project-source", name: "原工程", archived: false, revision: 1,
    sourceCanvasIds: ["core-canvas-a"] });
});

test("copies version references into workbench-owned assets before remapping the copied flow", async () => {
  const { createCreativeStudioController } = await import(pathToFileURL(modulePath));
  const state = makeState();
  const sourceProject = { id: "creative-project-copy-source", name: "原图工程", archived: false, revision: 1 };
  const sourceBlob = new Blob(["frozen reference image"], { type: "image/png" });
  const sourceAsset = { id: "asset-copy-source", projectId: sourceProject.id, blobId: "blob-copy-source",
    sha256: createHash("sha256").update("frozen reference image").digest("hex"), size: sourceBlob.size,
    mimeType: sourceBlob.type, name: "参考图.png" };
  const sourceVersion = { id: "version-copy-source", projectId: sourceProject.id, assetId: sourceAsset.id,
    assetSha256: sourceAsset.sha256, assetSize: sourceAsset.size, assetMimeType: sourceAsset.mimeType,
    parentVersionId: null, title: "基准图", notes: "冻结的参考", recipeSnapshot: { prompt: "保持图案" }, createdAt: 1 };
  state.projects.set(sourceProject.id, sourceProject);
  state.assets.set(sourceAsset.id, sourceAsset);
  state.versions.push(sourceVersion);
  state.flows.set("flow-version-source", {
    id: "flow-version-source", projectId: sourceProject.id, name: "沿用基准图", revision: 1,
    graph: { nodes: [{ nodeId: "reference-source", type: "reference-input", position: { x: 0, y: 0 },
      config: { sourceType: "version", sourceId: sourceVersion.id, sha256: sourceAsset.sha256 } }], edges: [] }
  });
  let copyAssetIndex = 0;
  const assetService = {
    ...state.assetService,
    async importAsset({ projectId, blob, name }) {
      const bytes = Buffer.from(await blob.arrayBuffer());
      const asset = { id: `asset-copy-${++copyAssetIndex}`, projectId, blobId: `blob-copy-${copyAssetIndex}`,
        sha256: createHash("sha256").update(bytes).digest("hex"), size: blob.size, mimeType: blob.type, name };
      state.assets.set(asset.id, asset);
      return asset;
    },
    async loadBlob(blobId) { return blobId === sourceAsset.blobId ? sourceBlob
      : new Blob(["frozen reference image"], { type: "image/png" }); }
  };
  const versionService = {
    ...state.versionService,
    async createVersion(input) {
      const asset = state.assets.get(input.assetId);
      const version = { id: `version-copy-${state.versions.length + 1}`, ...input,
        assetSha256: asset.sha256, assetSize: asset.size, assetMimeType: asset.mimeType, createdAt: 2 };
      state.versions.push(version);
      return version;
    }
  };
  const controller = createCreativeStudioController({
    creative: state.creative,
    assetService,
    versionService,
    reviewService: state.reviewService,
    deliveryService: state.deliveryService,
    canvasReader: state.canvasReader,
    storage: { getItem: () => sourceProject.id, setItem() {} },
    setStudioData: (data) => state.saved.push(data),
    onStatus: (message) => state.statuses.push(message),
    uuid: state.nextId,
    now: () => 10
  });

  const copied = await controller.handleAction("creative:copy-project-settings", { projectId: sourceProject.id });

  assert.notEqual(copied.status, "rejected");
  const [copiedFlow] = await state.creative.flows.listFlowsByProject(copied.id);
  const copiedReference = copiedFlow.graph.nodes[0];
  assert.notEqual(copiedReference.config.sourceId, sourceVersion.id);
  assert.equal(copiedReference.config.sha256, sourceAsset.sha256);
  const copiedVersion = state.versions.find((version) => version.id === copiedReference.config.sourceId);
  assert.equal(copiedVersion.projectId, copied.id);
  assert.notEqual(copiedVersion.assetId, sourceAsset.id);
  assert.deepEqual(copiedVersion.recipeSnapshot, {
    schemaVersion: 1,
    kind: "project-copy",
    sourceProjectId: sourceProject.id,
    sourceVersionId: sourceVersion.id,
    sourceRecipeSnapshot: sourceVersion.recipeSnapshot
  });
});
