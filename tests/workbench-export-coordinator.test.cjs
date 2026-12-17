const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const coordinatorPath = path.join(__dirname, "..", "renderer", "canvas", "workbench", "services", "exportCoordinator.mjs");
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const digest = async (bytes) => sha256(Buffer.from(bytes));

async function fingerprintBlob(blob, digestImpl) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, size: blob.size, mimeType: blob.type, sha256: await digestImpl(bytes) };
}

async function loadCoordinator() {
  return (await import(pathToFileURL(coordinatorPath))).createExportCoordinator;
}

function page(items) {
  return { items, total: items.length, offset: 0, limit: 500, nextOffset: null };
}

function makeHarness({ changedProject = false, blobs = {}, digestImpl = digest } = {}) {
  const calls = [];
  let projectSourceSwitched = changedProject;
  let favoriteSourceSwitched = false;
  let favoriteBlob = new Blob(["favorite image"], { type: "image/png" });
  const projectNodes = [
    { id: "task-one", kind: "task", prompt: "山间的茶屋", aspectRatio: "4:3", updatedAt: 100 },
    {
      id: "result-one", kind: "result", taskId: "task-one", assetId: "asset-one",
      runId: "run-one", deliveryId: "delivery-one", title: "茶屋.png", createdAt: 101
    }
  ];
  const projectReader = {
    async queryProject(projectId) {
      calls.push(["queryProject", projectId]);
      if (projectId !== "project-one") return null;
      const nodes = projectNodes.map((node) => ({ ...node }));
      if (projectSourceSwitched) nodes.find((node) => node.id === "result-one").assetId = "asset-switched";
      return { id: "project-one", name: "山间茶屋", graph: { nodes } };
    }
  };
  const assetReader = {
    async loadAsset(assetId) {
      calls.push(["loadAsset", assetId]);
      return blobs[assetId] || (assetId === "asset-one" ? new Blob(["project image"], { type: "image/png" }) : null);
    }
  };
  const favorite = {
    id: "favorite-one", assetId: "favorite-one", name: "收藏茶壶.png", type: "image", mimeType: "image/png",
    size: favoriteBlob.size, sha256: sha256(Buffer.from("favorite image")), sourceRefs: [
      { projectId: "project-favorite", nodeId: "result-favorite", taskId: "task-favorite", runId: "run-favorite", deliveryId: "delivery-favorite" }
    ], tags: ["收藏"], savedAt: 200
  };
  const projectResult = {
    id: JSON.stringify(["project-one", "result-one"]), origin: "project-result", type: "image",
    projectId: "project-one", projectName: "山间茶屋", nodeId: "result-one", resultId: "result-one",
    taskId: "task-one", runId: "run-one", deliveryId: "delivery-one", assetId: "asset-one",
    date: 101, aspectRatio: "4:3", parameters: { prompt: "山间的茶屋" }, batchIds: ["batch-one"], tags: ["已选"]
  };
  const collectionService = {
    async listProjectResults(filters) { calls.push(["listProjectResults", filters]); return page([projectResult]); },
    async listFavorites(filters) {
      calls.push(["listFavorites", filters]);
      const entry = structuredClone(favorite);
      if (favoriteSourceSwitched) entry.sourceRefs[0].runId = "run-switched";
      return page([entry]);
    },
    async listCollections() { calls.push(["listCollections"]); return [{ id: "collection-one", name: "精选", tags: ["精选"] }]; },
    async loadOriginal(options) {
      calls.push(["loadOriginal", options]);
      const source = await fingerprintBlob(favoriteBlob, digestImpl);
      if (source.sha256 !== favorite.sha256 || source.size !== favorite.size || source.mimeType !== favorite.mimeType) {
        throw new Error("收藏原图校验失败。");
      }
      return favoriteBlob;
    },
    async loadOriginalWithFingerprint(options) {
      calls.push(["loadOriginalWithFingerprint", options]);
      const fingerprint = await fingerprintBlob(favoriteBlob, digestImpl);
      if (fingerprint.sha256 !== favorite.sha256 || fingerprint.size !== favorite.size || fingerprint.mimeType !== favorite.mimeType) {
        throw new Error("收藏原图校验失败。");
      }
      return { blob: favoriteBlob, fingerprint };
    }
  };
  const bridgeCalls = [];
  const bridge = {
    async beginWorkbenchExport(plan) { bridgeCalls.push(["begin", plan]); return { status: "started", jobId: "job-one" }; },
    async writeWorkbenchExportChunk(jobId, assetId, offset, chunk) {
      bridgeCalls.push(["chunk", jobId, assetId, offset, chunk.byteLength]);
      return { accepted: true, nextOffset: offset + chunk.byteLength };
    },
    async finishWorkbenchExportAsset(jobId, assetId) { bridgeCalls.push(["finish-asset", jobId, assetId]); return { accepted: true }; },
    async finishWorkbenchExport(jobId) { bridgeCalls.push(["finish", jobId]); return { status: "completed" }; },
    async cancelWorkbenchExport(jobId, reason) { bridgeCalls.push(["cancel", jobId, reason]); return { status: "cancelled" }; }
  };
  return {
    calls, projectReader, assetReader, collectionService, bridge, bridgeCalls, favorite, projectResult,
    switchProjectSource() { projectSourceSwitched = true; },
    switchFavoriteSource() { favoriteSourceSwitched = true; },
    replaceFavoriteBlob(blob) { favoriteBlob = blob; },
    replaceProjectBlob(assetId, blob) { blobs[assetId] = blob; }
  };
}

test("lists project results, favorite metadata, and collections without losing source details", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });

  const listed = await coordinator.listSelectableAssets();

  assert.equal(listed.results[0].assetId, "asset-one");
  assert.equal(listed.results[0].projectId, "project-one");
  assert.deepEqual(listed.results[0].tags, ["已选"]);
  assert.equal(listed.favorites[0].id, "favorite-one");
  assert.deepEqual(listed.favorites[0].sourceRefs[0], harness.favorite.sourceRefs[0]);
  assert.equal(listed.collections[0].name, "精选");
});

test("lists only the requested exportable result and favorite pages", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  const offsets = [];
  harness.collectionService.listProjectResults = async ({ offset = 0 } = {}) => {
    offsets.push(offset);
    const entries = [
      { ...harness.projectResult, assetId: "asset-one" },
      { ...harness.projectResult, assetId: "asset-two", resultId: "result-two", id: "result-two" }
    ];
    return { items: entries.slice(offset, offset + 1), total: entries.length, offset, limit: 1, nextOffset: offset + 1 < entries.length ? offset + 1 : null };
  };
  harness.collectionService.listFavorites = async ({ offset = 0 } = {}) => ({
    items: offset === 0 ? [{ ...harness.favorite }] : [], total: 1, offset, limit: 1, nextOffset: null
  });
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });

  const listed = await coordinator.listSelectableAssets({ projectId: "project-one", projectResultOffset: 1, favoriteOffset: 0, limit: 1 });

  assert.deepEqual(offsets, [1]);
  assert.deepEqual(listed.results.map(({ assetId }) => assetId), ["asset-two"]);
  assert.equal(listed.resultPage.nextOffset, null);
  assert.deepEqual(listed.favorites.map(({ id }) => id), ["favorite-one"]);
  assert.equal(listed.favoritePage.offset, 0);
});

test("project-scoped export choices still include independent favorites from other projects", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  let favoriteFilters;
  harness.collectionService.listFavorites = async (filters = {}) => {
    favoriteFilters = filters;
    return page(filters.projectId ? [] : [structuredClone(harness.favorite)]);
  };
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });

  const listed = await coordinator.listSelectableAssets({ projectId: "project-one" });

  assert.equal(listed.results.length, 1);
  assert.equal(listed.favorites[0].id, "favorite-one");
  assert.equal(Object.hasOwn(favoriteFilters, "projectId"), false);
});

test("export preflight rechecks only selected metadata by ID instead of scanning every page", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  harness.collectionService.getProjectResultMetadataByIds = async (references) => {
    harness.calls.push(["getProjectResultMetadataByIds", references]);
    return references.map(({ projectId, resultId }) => projectId === "project-one" && resultId === "result-one"
      ? structuredClone(harness.projectResult) : null);
  };
  harness.collectionService.getFavoriteMetadataByIds = async (ids) => {
    harness.calls.push(["getFavoriteMetadataByIds", ids]);
    return ids.map((id) => id === harness.favorite.id ? structuredClone(harness.favorite) : null);
  };
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });

  const plan = await coordinator.createPlan({
    selection: {
      scope: "selected", ids: ["asset-one", "favorite-one"],
      assets: [harness.projectResult, { ...harness.favorite, origin: "favorite" }]
    },
    outputName: "只读已选择项"
  });

  assert.equal(plan.valid, true);
  assert.ok(harness.calls.some(([name]) => name === "getProjectResultMetadataByIds"));
  assert.ok(harness.calls.some(([name]) => name === "getFavoriteMetadataByIds"));
  assert.equal(harness.calls.some(([name]) => name === "listProjectResults" || name === "listFavorites"), false);
});

test("freezes per-asset fingerprints and blocks missing items unless skip is explicit", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });

  const plan = await coordinator.createPlan({
    selection: { scope: "results", ids: ["asset-one", "favorite-one"] },
    outputName: "我的成品", mode: "directory", includePrompts: true
  });
  assert.equal(plan.valid, true);
  assert.equal(Object.isFrozen(plan), true);
  assert.deepEqual(plan.items.map(({ assetId }) => assetId), ["asset-one", "favorite-one"]);
  assert.equal(plan.items[0].size, Buffer.byteLength("project image"));
  assert.equal(plan.items[0].sha256, sha256(Buffer.from("project image")));
  assert.equal(plan.items[0].sourceProjectId, "project-one");
  assert.equal(plan.items[0].runId, "run-one");
  assert.equal(plan.items[1].sourceProjectId, "project-favorite");
  assert.ok(harness.calls.some(([kind, options]) => kind === "loadOriginalWithFingerprint" && options.id === "favorite-one"));

  const blocked = await coordinator.createPlan({
    selection: { scope: "results", ids: ["asset-one", "missing-one"] }, outputName: "缺项"
  });
  assert.equal(blocked.valid, false);
  assert.equal(blocked.missingPolicy, "block");
  assert.deepEqual(blocked.missing.map(({ assetId }) => assetId), ["missing-one"]);

  const skipped = await coordinator.createPlan({
    selection: { scope: "results", ids: ["asset-one", "missing-one"] }, outputName: "跳过缺项", missingPolicy: "skip"
  });
  assert.equal(skipped.valid, true);
  assert.equal(skipped.status, "partial");
  assert.deepEqual(skipped.items.map(({ assetId }) => assetId), ["asset-one"]);
});

test("fingerprints project results and favorites once per plan and runtime phase", async () => {
  const createExportCoordinator = await loadCoordinator();
  let digestCalls = 0;
  const countedDigest = async (bytes) => { digestCalls += 1; return digest(bytes); };
  const harness = makeHarness({ digestImpl: countedDigest });
  const coordinator = createExportCoordinator({ ...harness, digest: countedDigest, uuid: () => "export-test" });

  const plan = await coordinator.createPlan({
    selection: { scope: "results", ids: ["asset-one", "favorite-one"] }, outputName: "每阶段各算一次"
  });

  assert.equal(plan.valid, true);
  assert.equal(digestCalls, 2, "计划阶段的项目结果和收藏各计算一次摘要");
  assert.equal(harness.calls.filter(([kind]) => kind === "loadOriginalWithFingerprint").length, 1);
  assert.equal(harness.calls.filter(([kind]) => kind === "loadOriginal").length, 0);

  digestCalls = 0;
  const result = await coordinator.run(plan);

  assert.equal(result.status, "completed");
  assert.equal(digestCalls, 2, "运行阶段的项目结果和收藏各重新计算一次摘要");
  assert.equal(harness.calls.filter(([kind]) => kind === "loadOriginalWithFingerprint").length, 2);
  assert.equal(harness.calls.filter(([kind]) => kind === "loadOriginal").length, 0);
});

test("rejects a favorite whose bytes change after planning while rechecking once at runtime", async () => {
  const createExportCoordinator = await loadCoordinator();
  let digestCalls = 0;
  const countedDigest = async (bytes) => { digestCalls += 1; return digest(bytes); };
  const harness = makeHarness({ digestImpl: countedDigest });
  const coordinator = createExportCoordinator({ ...harness, digest: countedDigest, uuid: () => "export-test" });
  const plan = await coordinator.createPlan({
    selection: { scope: "favorites", ids: ["favorite-one"] }, outputName: "收藏原图变化"
  });
  assert.equal(plan.valid, true);
  assert.equal(digestCalls, 1, "计划阶段校验收藏原图一次");

  harness.replaceFavoriteBlob(new Blob(["changed favorite image"], { type: "image/png" }));
  digestCalls = 0;
  const result = await coordinator.run(plan);

  assert.equal(result.status, "failed");
  assert.equal(digestCalls, 1, "运行阶段重新读取并校验已变化的收藏原图一次");
  assert.equal(harness.bridgeCalls.some(([kind]) => kind === "chunk"), false);
});

test("rechecks the bound project node before runtime reads and refuses a changed source", async () => {
  const createExportCoordinator = await loadCoordinator();
  const buildHarness = makeHarness();
  const coordinator = createExportCoordinator({ ...buildHarness, digest, uuid: () => "export-test" });
  const plan = await coordinator.createPlan({
    selection: { scope: "results", projectId: "project-one", ids: ["asset-one"] }, outputName: "绑定来源"
  });

  const changedHarness = makeHarness({ changedProject: true });
  const changedCoordinator = createExportCoordinator({ ...changedHarness, digest, uuid: () => "export-test" });
  const changedPlan = await changedCoordinator.createPlan({
    selection: { scope: "results", projectId: "project-one", ids: ["asset-one"] }, outputName: "绑定来源"
  });
  assert.equal(changedPlan.valid, false);
  assert.equal(changedHarness.calls.some(([kind]) => kind === "loadAsset"), false);

  const runHarness = makeHarness();
  const runCoordinator = createExportCoordinator({ ...runHarness, digest, uuid: () => "export-test" });
  const runtimePlan = await runCoordinator.createPlan({
    selection: { scope: "results", projectId: "project-one", ids: ["asset-one"] }, outputName: "绑定来源"
  });
  const result = await runCoordinator.run(runtimePlan);
  assert.equal(result.status, "completed");
  assert.ok(runHarness.calls.filter(([kind]) => kind === "queryProject").length >= 2);
  assert.ok(runHarness.bridgeCalls.some(([kind, , assetId]) => kind === "chunk" && assetId === "asset-one"));
  assert.equal(plan.valid, true);

  const switchedHarness = makeHarness();
  const switchedCoordinator = createExportCoordinator({ ...switchedHarness, digest, uuid: () => "export-test" });
  const switchedPlan = await switchedCoordinator.createPlan({
    selection: { scope: "results", projectId: "project-one", ids: ["asset-one"] }, outputName: "运行时来源变化"
  });
  switchedHarness.switchProjectSource();
  const switchedResult = await switchedCoordinator.run(switchedPlan);
  assert.equal(switchedResult.status, "failed");
  assert.equal(switchedHarness.calls.filter(([kind]) => kind === "loadAsset").length, 1, "来源核对失败时不得读取新的素材 ID");
  assert.equal(switchedHarness.bridgeCalls.some(([kind]) => kind === "chunk"), false);

  const changedBytesHarness = makeHarness();
  const changedBytesCoordinator = createExportCoordinator({ ...changedBytesHarness, digest, uuid: () => "export-test" });
  const changedBytesPlan = await changedBytesCoordinator.createPlan({
    selection: { scope: "results", projectId: "project-one", ids: ["asset-one"] }, outputName: "原图摘要变化"
  });
  changedBytesHarness.replaceProjectBlob("asset-one", new Blob(["changed project image"], { type: "image/png" }));
  const changedBytesResult = await changedBytesCoordinator.run(changedBytesPlan);
  assert.equal(changedBytesResult.status, "failed");
  assert.equal(changedBytesHarness.bridgeCalls.some(([kind]) => kind === "chunk"), false);
});

test("rechecks a favorite's frozen source reference before runtime loading", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });
  const plan = await coordinator.createPlan({
    selection: { scope: "favorites", ids: ["favorite-one"] }, outputName: "收藏来源变化"
  });
  assert.equal(plan.valid, true);

  harness.switchFavoriteSource();
  const result = await coordinator.run(plan);
  assert.equal(result.status, "failed");
  assert.equal(harness.calls.filter(([kind]) => kind === "loadOriginalWithFingerprint").length, 1, "来源变化后不得读取另一个收藏来源");
  assert.equal(harness.bridgeCalls.some(([kind]) => kind === "chunk"), false);
});

test("passes abort and progress through the job service and does not retry cancellation", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  const controller = new AbortController();
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "export-test" });
  const plan = await coordinator.createPlan({
    selection: { scope: "results", ids: ["asset-one"] }, outputName: "取消测试"
  });
  const progress = [];
  harness.bridge.writeWorkbenchExportChunk = async (jobId, assetId, offset, chunk) => {
    harness.bridgeCalls.push(["chunk", jobId, assetId, offset, chunk.byteLength]);
    controller.abort();
    return { accepted: true, nextOffset: offset + chunk.byteLength };
  };

  const result = await coordinator.run(plan, { signal: controller.signal, onProgress: (event) => progress.push(event) });
  assert.equal(result.status, "cancelled");
  assert.equal(harness.bridgeCalls.filter(([kind]) => kind === "cancel").length, 1);
  assert.ok(progress.some(({ phase }) => phase === "reading"));
  assert.equal(harness.bridgeCalls.some(([kind]) => kind === "finish"), false);
});

test("export page items carry the same selectable metadata as the coordinator lists", async () => {
  const createExportCoordinator = await loadCoordinator();
  const harness = makeHarness();
  harness.collectionService.listProjectResults = async () => page([
    harness.projectResult, { ...harness.projectResult, missing: true, assetId: "gone" },
    { ...harness.projectResult, type: "text" }
  ]);
  const coordinator = createExportCoordinator({ ...harness, digest, uuid: () => "page" });
  const listed = await coordinator.listSelectableAssets();
  assert.deepEqual(listed.resultPage.items, listed.results);
  assert.deepEqual(listed.favoritePage.items, listed.favorites);
  assert.deepEqual(listed.resultPage.items.map(i => i.selectable), [true, false]);
  assert.equal(listed.favoritePage.items[0].origin, "favorite");
  assert.equal(listed.favoritePage.items[0].selectable, true);
  assert.equal(listed.resultPage.total, 3, "page offsets still refer to the source index");
});
