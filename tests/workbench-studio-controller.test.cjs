const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const controllerPath = path.join(process.cwd(), "renderer", "canvas", "workbench", "services", "studioController.mjs");

async function loadController() {
  return (await import(pathToFileURL(controllerPath))).createStudioController;
}

function harness(overrides = {}) {
  const calls = [];
  const data = [];
  const statuses = [];
  const templates = [{ templateId: "template-1", revision: 1, name: "两阶段" }];
  const runs = [{ workflowId: "workflow-1", status: "running" }];
  const workflowCoordinator = {
    templateService: {
      create: async (template) => { calls.push(["createTemplate", template]); return { ...template, templateId: "template-new", revision: 1 }; },
      revise: async (templateId, template) => { calls.push(["reviseTemplate", templateId, template]); return { ...template, templateId, revision: 2 }; },
      listRevisions: async (templateId) => { calls.push(["listRevisions", templateId]); return [{ templateId, revision: 2 }, { templateId, revision: 1 }]; }
    },
    workflowRunService: {
      listRuns: async () => runs,
      pause: async (workflowId) => { calls.push(["pause", workflowId]); return { workflowId, paused: true }; },
      resume: async (workflowId) => { calls.push(["resume", workflowId]); return { workflowId, paused: false }; },
      selectResults: async (...args) => { calls.push(["selectResults", ...args]); return { status: "created" }; },
      retryItem: async (...args) => { calls.push(["retryItem", ...args]); return { status: "retried" }; },
      continueFromResult: async (...args) => { calls.push(["continue", ...args]); return { status: "continued" }; }
    },
    startByTemplate: async (payload) => { calls.push(["start", payload]); return { status: "started", workflow: { workflowId: "workflow-new" } }; },
    previewByTemplate: async (payload) => { calls.push(["preview", payload]); return { status: "ready", plan: { count: 2 }, referenceSnapshot: { fixed: [], runtime: payload.runtimeReferenceInputs || [] } }; },
    recoverStartByTemplate: async (operationKey) => { calls.push(["recoverTemplateStart", operationKey]); return { status: "started" }; },
    recover: async (...args) => { calls.push(["recover", ...args]); return { status: "recovered" }; },
    handleTaskEvent: async (event) => { calls.push(["taskEvent", event]); return { status: "updated" }; },
    restore: async () => { calls.push(["restore"]); return runs; }
  };
  const collectionService = {
    listProjectResults: async (filters) => { calls.push(["listProjectResults", filters]); return { items: [{ resultId: "result-1", projectId: "project-1", type: "image" }] }; },
    listFavorites: async (filters) => { calls.push(["listFavorites", filters]); return { items: [{ id: "favorite-1", assetId: "favorite-1", type: "image" }] }; },
    listCollections: async () => [{ id: "collection-1", name: "参考" }],
    setResultTags: async (payload) => { calls.push(["setResultTags", payload]); return payload.tags; },
    favoriteResult: async (payload) => { calls.push(["favoriteResult", payload]); return { favorite: { id: "favorite-1" } }; },
    createCollection: async (payload) => { calls.push(["createCollection", payload]); return { id: "collection-new", ...payload }; },
    renameCollection: async (payload) => { calls.push(["renameCollection", payload]); return payload; },
    setCollectionTags: async (payload) => { calls.push(["setCollectionTags", payload]); return payload; },
    reorderCollections: async (payload) => { calls.push(["reorderCollections", payload]); return payload.collectionIds; },
    moveFavoritesToCollection: async (...args) => { calls.push(["moveFavorites", ...args]); return 1; },
    removeFavoritesFromCollection: async (...args) => { calls.push(["removeFavorites", ...args]); return 1; },
    setFavoriteTags: async (payload) => { calls.push(["setFavoriteTags", payload]); return payload; },
    deleteFavoriteIfUnused: async (favoriteId) => { calls.push(["deleteFavorite", favoriteId]); return { deleted: true }; },
    prepareApply: async (payload) => { calls.push(["prepareApply", payload]); return { projectId: payload.projectId, asset: { assetId: payload.favoriteId } }; }
  };
  const exportCoordinator = {
    listSelectableAssets: async (filters) => { calls.push(["listSelectableAssets", filters]); return { results: [{ assetId: "asset-1", selectable: true, type: "image" }], favorites: [{ assetId: "favorite-1", selectable: true, type: "image" }], collections: [] }; },
    createPlan: async (payload) => { calls.push(["createPlan", payload]); return { exportId: "export-1", valid: true, items: [{ assetId: "asset-1" }] }; },
    run: async (plan, options) => { calls.push(["run", plan, options]); options.onProgress?.({ phase: "writing", itemIndex: 0 }); return { status: "completed" }; }
  };
  const storage = {
    templateStore: { listCurrentTemplates: async () => templates },
    collectionStore: { listCollectionFavorites: async (collectionId) => { calls.push(["collectionFavorites", collectionId]); return ["favorite-1"]; } }
  };
  return {
    calls, data, statuses, templates, runs,
    options: {
      workflowCoordinator,
      collectionService,
      exportCoordinator,
      storage,
      setStudioData: (value) => data.push(value),
      onStatus: (message) => statuses.push(message),
      ...overrides
    }
  };
}

test("refresh loads workflow, asset, and export panel data through the existing service APIs", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const controller = createStudioController(setup.options);

  await controller.refresh({ view: "workflows" });
  assert.deepEqual(setup.data.at(-1), {
    templates: setup.templates, runs: setup.runs,
    workflowFavoritePage: {
      items: [{ id: "favorite-1", assetId: "favorite-1", type: "image" }],
      total: 1, offset: 0, limit: 50, nextOffset: null
    },
    thumbnailUrls: new Map()
  });
  await controller.refresh({ view: "assets", currentProjectId: "project-1" });
  assert.equal(setup.data.at(-1).projectResults[0].resultId, "result-1");
  assert.deepEqual(setup.data.at(-1).collections[0].favoriteIds, ["favorite-1"]);
  assert.equal(Object.hasOwn(setup.calls.find(([name]) => name === "listFavorites")[1], "projectId"), false, "independent favorites must not disappear when the selected project changes");
  await controller.refresh({ view: "exports" });
  assert.deepEqual(setup.data.at(-1).exportAssets.map(({ assetId }) => assetId), ["asset-1", "favorite-1"]);
});

test("asset refresh reads only the requested result and favorite pages", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const entries = Array.from({ length: 501 }, (_, index) => ({ resultId: `result-${index}`, assetId: `asset-${index}`, type: "image" }));
  const offsets = [];
  setup.options.collectionService.listProjectResults = async ({ offset = 0, limit = 500 } = {}) => {
    offsets.push(offset);
    return { items: entries.slice(offset, offset + limit), total: entries.length, offset, limit, nextOffset: offset + limit < entries.length ? offset + limit : null };
  };
  const controller = createStudioController(setup.options);

  await controller.refresh({ view: "assets", currentProjectId: "project-1" });

  assert.deepEqual(offsets, [0]);
  assert.equal(setup.data.at(-1).projectResults.length, 50);
  assert.deepEqual(setup.data.at(-1).projectResultPage, {
    items: entries.slice(0, 50), total: entries.length, offset: 0, limit: 50, nextOffset: 50
  });
});

test("asset refresh generates thumbnails only for a small preview subset of each page", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const resultItems = Array.from({ length: 15 }, (_, index) => ({
    id: `project-result-${index}`, resultId: `result-${index}`, assetId: `asset-${index}`, type: "image", origin: "project-result"
  }));
  const favoriteItems = Array.from({ length: 15 }, (_, index) => ({
    id: `favorite-${index}`, assetId: `favorite-${index}`, type: "image", origin: "favorite"
  }));
  setup.options.collectionService.listProjectResults = async () => ({ items: resultItems, total: resultItems.length, offset: 0, limit: 50, nextOffset: null });
  setup.options.collectionService.listFavorites = async () => ({ items: favoriteItems, total: favoriteItems.length, offset: 0, limit: 50, nextOffset: null });
  const thumbnailCalls = [];
  const thumbnailBlob = new Blob(["preview"], { type: "image/webp" });
  setup.options.thumbnailService = {
    async loadThumbnail({ item, size }) {
      thumbnailCalls.push([item.id, size]);
      return { blob: thumbnailBlob };
    }
  };
  const controller = createStudioController(setup.options);

  await controller.refresh({ view: "assets" });

  assert.equal(thumbnailCalls.length, 24);
  assert.ok(thumbnailCalls.every(([, size]) => size === 256));
  assert.equal(setup.data.at(-1).thumbnailUrls.get("project-result-0"), thumbnailBlob);
  assert.equal(setup.data.at(-1).thumbnailUrls.get("favorite-0"), thumbnailBlob);
  assert.equal(setup.data.at(-1).thumbnailUrls.has("project-result-14"), false, "off-screen later items stay unloaded");
});

test("gallery refresh reads stable result and favorite pages without eagerly decoding thumbnails", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const results = Array.from({ length: 52 }, (_, index) => ({
    id: JSON.stringify(["project-1", `result-${index}`]), resultId: `result-${index}`,
    projectId: "project-1", assetId: `asset-${index}`, type: "image", origin: "project-result"
  }));
  const favorites = Array.from({ length: 51 }, (_, index) => ({
    id: `favorite-${index}`, assetId: `favorite-${index}`, type: "image", origin: "favorite"
  }));
  setup.options.collectionService.listProjectResults = async (filters) => {
    setup.calls.push(["listProjectResults", filters]);
    return { items: results.slice(filters.offset, filters.offset + filters.limit), total: results.length, offset: filters.offset, limit: filters.limit, nextOffset: filters.offset + filters.limit < results.length ? filters.offset + filters.limit : null };
  };
  setup.options.collectionService.listFavorites = async (filters) => {
    setup.calls.push(["listFavorites", filters]);
    return { items: favorites.slice(filters.offset, filters.offset + filters.limit), total: favorites.length, offset: filters.offset, limit: filters.limit, nextOffset: filters.offset + filters.limit < favorites.length ? filters.offset + filters.limit : null };
  };
  const thumbnailCalls = [];
  setup.options.thumbnailService = { loadThumbnail: async ({ item }) => { thumbnailCalls.push(item.id); return { blob: new Blob(["thumb"], { type: "image/webp" }) }; } };
  const controller = createStudioController(setup.options);

  const data = await controller.refresh({ view: "gallery", currentProjectId: "project-1" });

  assert.equal(data.galleryResults.length, 50);
  assert.equal(data.galleryFavorites.length, 50);
  assert.equal(data.galleryResultPage.nextOffset, 50);
  assert.equal(data.galleryFavoritePage.nextOffset, 50);
  assert.equal(thumbnailCalls.length, 0, "gallery thumbnails must load only when visible");
  assert.deepEqual(setup.calls.find(([name]) => name === "listProjectResults")[1], { projectId: "project-1", includeBatchTags: true, offset: 0, limit: 50 });
  assert.equal(Object.hasOwn(setup.calls.find(([name]) => name === "listFavorites")[1], "projectId"), false);
});

test("gallery page and media actions keep original reads explicit and page context stable", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const thumbnail = new Blob(["thumbnail"], { type: "image/webp" });
  const original = new Blob(["original"], { type: "image/png" });
  const thumbnailCalls = [];
  const originalCalls = [];
  setup.options.thumbnailService = { loadThumbnail: async (request) => { thumbnailCalls.push(request); return { blob: thumbnail }; } };
  setup.options.collectionService.loadOriginal = async (item) => { originalCalls.push(item); return original; };
  const controller = createStudioController(setup.options);
  const item = { id: JSON.stringify(["project-1", "result-1"]), origin: "project-result", projectId: "project-1", resultId: "result-1", assetId: "asset-1", type: "image" };

  const thumbnailResult = await controller.handleAction("load-gallery-thumbnail", { item });
  assert.equal(thumbnailResult.blob, thumbnail);
  assert.deepEqual(thumbnailCalls, [{ item, size: 256 }]);
  assert.deepEqual(originalCalls, [], "opening the grid must not load original files");
  const originalResult = await controller.handleAction("load-gallery-original", { item });
  assert.equal(originalResult, original);
  assert.deepEqual(originalCalls, [item]);

  await controller.refresh({ view: "gallery", currentProjectId: "project-1", galleryResultOffset: 50, galleryFavoriteOffset: 0 });
  await controller.handleAction("load-gallery-page", { kind: "favorites", offset: 50 });
  const lastResults = setup.calls.filter(([name]) => name === "listProjectResults").at(-1)[1];
  const lastFavorites = setup.calls.filter(([name]) => name === "listFavorites").at(-1)[1];
  assert.equal(lastResults.offset, 50, "paging favorites must preserve the result page");
  assert.equal(lastFavorites.offset, 50);
});

test("legacy gallery marker migration delegates exact result identity without guessing or refreshing per item", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const controller = createStudioController(setup.options);
  await controller.refresh({ view: "gallery", currentProjectId: "project-1" });
  const dataCount = setup.data.length;

  const result = await controller.handleAction("import-legacy-gallery-star", { projectId: "project-1", resultId: "result-1" });

  assert.deepEqual(result, { favorite: { id: "favorite-1" } });
  assert.ok(setup.calls.some(([name, payload]) => name === "favoriteResult" && payload.projectId === "project-1" && payload.resultId === "result-1"));
  assert.equal(setup.data.length, dataCount, "the caller can batch exact URL matches before one gallery refresh");
});

test("changing a gallery selection invalidates the previously prepared export plan", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const controller = createStudioController(setup.options);
  await controller.handleAction("prepare-export", {
    assetIds: ["asset-1"], assets: [{ assetId: "asset-1", origin: "project-result" }],
    outputName: "旧选择", mode: "directory", includePrompts: false, missingPolicy: "block"
  });
  assert.equal(setup.data.at(-1).exportPlan.exportId, "export-1");

  const result = await controller.handleAction("invalidate-export-plan");

  assert.deepEqual(result, { status: "cleared" });
  assert.deepEqual(setup.data.at(-1), { exportPlan: null, exportProgress: null });
});

test("export asset refresh holds separate first pages and requests only the selected next page", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const requests = [];
  setup.options.exportCoordinator.listSelectableAssets = async (filters) => {
    requests.push(filters);
    const resultOffset = filters.projectResultOffset || 0;
    const favoriteOffset = filters.favoriteOffset || 0;
    const page = (kind, offset) => ({
      items: [{ assetId: `${kind}-${offset}`, type: "image", selectable: true }],
      total: 101, offset, limit: 50, nextOffset: offset + 50 < 101 ? offset + 50 : null
    });
    return { resultPage: page("result", resultOffset), favoritePage: page("favorite", favoriteOffset), collections: [] };
  };
  const controller = createStudioController(setup.options);

  await controller.refresh({ view: "exports" });
  assert.deepEqual(setup.data.at(-1).exportAssets.map(({ assetId }) => assetId), ["result-0", "favorite-0"]);
  assert.equal(setup.data.at(-1).exportResultPage.nextOffset, 50);
  await controller.handleAction("load-export-asset-page", { kind: "results", offset: 50 });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].projectResultOffset, 0);
  assert.equal(requests[0].favoriteOffset, 0);
  assert.equal(requests[1].projectResultOffset, 50);
  assert.equal(requests[1].favoriteOffset, 0, "paging project results must preserve the favorite page");
  assert.deepEqual(setup.data.at(-1).exportAssets.map(({ assetId }) => assetId), ["result-50", "favorite-0"]);
});

test("workflow actions delegate and persisted task events refresh the workflow snapshot", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  setup.options.uuid = () => "new-template-id";
  const controller = createStudioController(setup.options);
  await controller.refresh({ view: "workflows" });

  await controller.handleAction("save-template", { template: { name: "新模板" } });
  await controller.handleAction("save-template", { templateId: "template-1", template: { name: "修订" } });
  await controller.handleAction("template-history", { templateId: "template-1" });
  await controller.handleAction("preview-template", { templateId: "template-1", revision: 2, runtimeReferenceInputs: [{ favoriteId: "favorite-2", sha256: "b".repeat(64) }] });
  await controller.handleAction("load-workflow-favorite-page", { offset: 50 });
  await controller.handleAction("start-template", { templateId: "template-1", operationKey: "workflow-start:1" });
  await controller.handleAction("recover-template-start", { templateId: "template-1", operationKey: "workflow-start:1" });
  await controller.handleAction("pause-workflow", { workflowId: "workflow-1" });
  await controller.handleAction("resume-workflow", { workflowId: "workflow-1" });
  await controller.handleAction("select-workflow-results", { workflowId: "workflow-1", itemId: "item-1", assetIds: ["asset-1"] });
  await controller.handleAction("recover-workflow-item", { workflowId: "workflow-1", itemId: "item-1" });
  await controller.handleAction("continue-workflow-item", { workflowId: "workflow-1", itemId: "item-1", runId: "run-1" });
  await controller.handleAction("retry-workflow-item", { workflowId: "workflow-1", itemId: "item-1" });
  const event = { type: "TASK_STATUS", persisted: true, projectId: "project-1", taskId: "task-1", runId: "run-1" };
  await controller.handleTaskEvent(event);

  assert.ok(setup.calls.some(([name]) => name === "createTemplate"));
  assert.equal(setup.calls.find(([name]) => name === "createTemplate")[1].templateId, "template-new-template-id");
  assert.ok(setup.calls.some(([name]) => name === "reviseTemplate"));
  assert.ok(setup.calls.some(([name]) => name === "listRevisions"));
  assert.ok(setup.calls.some(([name, payload]) => name === "preview" && payload.revision === 2));
  assert.ok(setup.calls.some(([name, filters]) => name === "listFavorites" && filters.offset === 50));
  assert.ok(setup.data.some(({ workflowPreview } = {}) => workflowPreview?.status === "ready"));
  assert.ok(setup.calls.some(([name, payload]) => name === "start" && payload.operationKey === "workflow-start:1"));
  assert.ok(setup.calls.some(([name, operationKey]) => name === "recoverTemplateStart" && operationKey === "workflow-start:1"));
  assert.ok(setup.calls.some(([name, workflowId]) => name === "pause" && workflowId === "workflow-1"));
  assert.ok(setup.calls.some(([name, workflowId]) => name === "resume" && workflowId === "workflow-1"));
  assert.ok(setup.calls.some(([name, workflowId, itemId, assetIds]) => name === "selectResults" && workflowId === "workflow-1" && itemId === "item-1" && assetIds[0] === "asset-1"));
  assert.ok(setup.calls.some(([name, args]) => name === "taskEvent" && args === event));
  assert.ok(setup.data.some((value) => value.templateHistory?.templateId === "template-1"));
});

test("asset actions use real collection membership and prepare favorite application without writing to a project", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const controller = createStudioController(setup.options);
  await controller.refresh({ view: "assets", currentProjectId: "project-1" });
  await controller.handleAction("set-result-tags", { projectId: "project-1", resultId: "result-1", tags: ["hero"] });
  await controller.handleAction("favorite-result", { projectId: "project-1", resultId: "result-1", tags: ["hero"] });
  await controller.handleAction("create-collection", { name: "参考" });
  await controller.handleAction("rename-collection", { collectionId: "collection-1", name: "产品参考" });
  await controller.handleAction("set-collection-tags", { collectionId: "collection-1", tags: ["产品"] });
  await controller.handleAction("reorder-collections", { collectionIds: ["collection-1"] });
  await controller.handleAction("move-favorite", { favoriteId: "favorite-1", collectionId: "collection-1" });
  await controller.handleAction("remove-favorite-from-collection", { favoriteId: "favorite-1", collectionId: "collection-1" });
  await controller.handleAction("set-favorite-tags", { favoriteId: "favorite-1", tags: ["重要"] });
  await controller.handleAction("delete-favorite", { favoriteId: "favorite-1" });
  const payload = await controller.handleAction("apply-favorite", { favoriteId: "favorite-1", projectId: "project-1" });

  assert.deepEqual(payload, { projectId: "project-1", asset: { assetId: "favorite-1" } });
  assert.equal(setup.calls.some(([name]) => name === "writeCurrentProject"), false);
  assert.ok(setup.calls.some(([name, favoriteIds, collectionId]) => name === "moveFavorites" && favoriteIds[0] === "favorite-1" && collectionId === "collection-1"));
  assert.ok(setup.calls.some(([name, favoriteIds, collectionId]) => name === "removeFavorites" && favoriteIds[0] === "favorite-1" && collectionId === "collection-1"));
});

test("export actions create a frozen selection plan, report progress, and cancel via AbortSignal", async () => {
  let finishRun;
  const setup = harness({
    selectDirectory: async (plan) => { setup.calls.push(["selectDirectory", plan.exportId]); return "C:/exports"; },
    runExport: async (plan, options) => {
      setup.calls.push(["runExport", plan, options]);
      options.onProgress({ phase: "writing", itemIndex: 1 });
      await new Promise((resolve) => { finishRun = resolve; });
      return { status: options.signal.aborted ? "cancelled" : "completed" };
    }
  });
  const createStudioController = await loadController();
  const controller = createStudioController(setup.options);
  await controller.refresh({ view: "exports" });
  const selectedAssets = [{ assetId: "asset-1", origin: "project-result", projectId: "project-1", resultId: "result-1" }];
  const plan = await controller.handleAction("prepare-export", { assetIds: ["asset-1"], assets: selectedAssets, outputName: "作品", mode: "directory", includePrompts: true, missingPolicy: "block" });
  assert.equal(plan.exportId, "export-1");
  assert.deepEqual(setup.calls.find(([name]) => name === "createPlan")[1].selection, { scope: "selected", ids: ["asset-1"], assets: selectedAssets });

  const running = controller.handleAction("run-export", { plan });
  while (!finishRun) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(setup.data.at(-1).exportProgress.active, true);
  await controller.handleAction("cancel-export", {});
  finishRun();
  assert.equal((await running).status, "cancelled");
  assert.ok(setup.calls.some(([name, id]) => name === "selectDirectory" && id === "export-1"));
  assert.equal(setup.data.at(-1).exportProgress.active, false);
});

test("restore refreshes stored runs and action errors are reported through onStatus", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  setup.options.workflowCoordinator.workflowRunService.pause = async () => { throw new Error("暂停失败"); };
  const controller = createStudioController(setup.options);
  await controller.restore();
  const result = await controller.handleAction("pause-workflow", { workflowId: "workflow-1" });
  assert.equal(result.status, "failed");
  assert.ok(setup.statuses.some((message) => message.includes("暂停失败")));
});

test("failed export clears the active progress state and reports its error", async () => {
  const setup = harness({
    selectDirectory: async () => "C:/exports",
    runExport: async () => { throw new Error("写入失败"); }
  });
  const createStudioController = await loadController();
  const controller = createStudioController(setup.options);
  const result = await controller.handleAction("run-export", {
    plan: { exportId: "export-failed", valid: true, itemCount: 1, items: [{ assetId: "asset-1" }] }
  });

  assert.equal(result.status, "failed");
  assert.equal(setup.data.at(-1).exportProgress.active, false);
  assert.ok(setup.statuses.some((message) => message.includes("写入失败")));
});

test("invalidated or superseded export previews cannot overwrite the latest gallery selection", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  const pending = Promise.withResolvers();
  setup.options.exportCoordinator.createPlan = ({ outputName }) =>
    outputName === "new" ? { exportId: "new" } : pending.promise;
  const controller = createStudioController(setup.options);
  const first = controller.handleAction("prepare-export", { outputName: "old" });
  await controller.handleAction("invalidate-export-plan");
  assert.equal(setup.data.length, 0, "no thumbnail rebuild without an existing plan");
  const second = controller.handleAction("prepare-export", { outputName: "slow" });
  await controller.handleAction("prepare-export", { outputName: "new" });
  pending.resolve({ exportId: "stale" });
  for (const result of await Promise.all([first, second])) assert.equal(result.status, "rejected");
  assert.deepEqual(setup.data.map(d => d.exportPlan.exportId), ["new"]);
});

test("progress is monotonic across sparse events and concurrent runs cannot steal cancellation", async () => {
  const createStudioController = await loadController();
  const pending = Promise.withResolvers();
  let options;
  const setup = harness({ runExport: async (plan, value) => { options = value; return pending.promise; } });
  setup.options.exportCoordinator.createPlan = async () => ({ valid: true, exportId: "batch", itemCount: 3, totalBytes: 42 });
  const controller = createStudioController(setup.options);
  const plan = await controller.handleAction("prepare-export", { assetIds: ["a", "b", "c"] });
  const run = controller.handleAction("run-export", { plan });
  options.onProgress({ phase: "reading", completedItems: 2 });
  options.onProgress({ phase: "writing", completedBytes: 30 });
  options.onProgress({ phase: "writing", itemIndex: 0, completedBytes: 5 });
  options.onProgress({ phase: "completed", exportId: "other", completedBytes: 42 });
  assert.equal(setup.data.at(-1).exportProgress.completedItems, 2);
  assert.equal(setup.data.at(-1).exportProgress.completedBytes, 30);
  assert.equal((await controller.handleAction("run-export", { plan })).status, "rejected");
  assert.equal((await controller.handleAction("prepare-export", {})).status, "rejected");
  await controller.handleAction("invalidate-export-plan");
  assert.equal(setup.data.at(-1).exportProgress.active, true);
  await controller.handleAction("cancel-export");
  assert.equal(options.signal.aborted, true);
  pending.resolve({ status: "cancelled" });
  assert.equal((await run).status, "cancelled");
  assert.equal((await controller.handleAction("run-export", { plan })).status, "rejected");
});

test("partial completion shows exact totals and ignores progress after a run finishes", async () => {
  const createStudioController = await loadController();
  const setup = harness();
  let notify;
  setup.options.exportCoordinator.createPlan = async () => ({ valid: true, exportId: "test", itemCount: 2, totalBytes: 19 });
  setup.options.runExport = async (plan, options) => {
    notify = options.onProgress;
    notify({ phase: "writing", completedBytes: 10, itemIndex: 1 });
    notify({ phase: "verifying" });
    return { status: "completed-partial" };
  };
  const controller = createStudioController(setup.options);
  const plan = await controller.handleAction("prepare-export", { assetIds: ["a", "b", "c"] });
  await controller.handleAction("run-export", { plan });
  notify({ phase: "writing", completedBytes: 12 });
  const result = setup.data.at(-1).exportProgress;
  assert.equal(result.phase, "completed-partial");
  assert.equal(result.completedItems, 2);
  assert.equal(result.completedBytes, 19);
  assert.equal(result.active, false);
});

test("gallery search resets offsets without changing scope or leaking project limits into favorites", async () => {
  const createController = await loadController();
  const setup = harness();
  const controller = createController(setup.options);
  await controller.refresh({ view: "gallery", currentProjectId: "p", galleryResultOffset: 50, galleryFavoriteOffset: 100 });
  const query = { searchText: "海报", dateFrom: 0, dateTo: 86400000, batchTag: "批次:B" };
  const data = await controller.handleAction("search-gallery", { ...query, projectId: "other", offset: 500, limit: 100 });
  assert.deepEqual(data.galleryQuery, query);
  const latest = name => setup.calls.filter(call => call[0] === name).at(-1)[1];
  const expected = { ...query, includeBatchTags: true, offset: 0, limit: 50 };
  assert.deepEqual(latest("listProjectResults"), { ...expected, projectId: "p" });
  assert.deepEqual(latest("listFavorites"), expected);
  await controller.handleAction("load-gallery-page", { kind: "results", offset: 50 });
  assert.deepEqual(latest("listProjectResults"), { ...expected, projectId: "p", offset: 50 });
  assert.deepEqual(latest("listFavorites"), expected);
});

test("late or failed gallery searches never replace the last successful page context", async () => {
  const createController = await loadController();
  const setup = harness();
  let resolveOld;
  const pending = new Promise(resolve => { resolveOld = resolve; });
  setup.options.collectionService.listProjectResults = async filters => {
    if (filters.searchText === "old") return pending;
    if (filters.searchText === "broken") throw new Error("读取失败");
    return [{ id: filters.searchText || "first" }];
  };
  const controller = createController(setup.options);
  await controller.refresh({ view: "gallery", currentProjectId: "p" });
  const old = controller.handleAction("search-gallery", { searchText: "old" });
  await controller.handleAction("search-gallery", { searchText: "new" });
  resolveOld([{ id: "old" }]);
  assert.equal((await old).status, "superseded");
  assert.equal((await controller.handleAction("search-gallery", { searchText: "broken" })).status, "failed");
  assert.equal(setup.data.at(-1).galleryResults[0].id, "new");
  const page = await controller.handleAction("load-gallery-page", { kind: "favorites", offset: 50 });
  assert.deepEqual(page.galleryQuery, { searchText: "new" });
});

test("list resolution checks the active project before lookup and rejects results after a gallery refresh", async () => {
  const createController = await loadController();
  const setup = harness();
  let finish;
  setup.options.collectionService.getFavoriteMetadataByIds = () => new Promise(resolve => { finish = resolve; });
  const controller = createController(setup.options);
  await controller.refresh({ view: "gallery", currentProjectId: "p1" });
  const star = { origin: "favorite", id: "star", assetId: "a" };
  const restore = projectId => controller.handleAction("resolve-gallery-list", { projectId, refs: [star] });
  assert.equal((await restore("other")).status, "failed");
  assert.equal(finish, undefined);
  const stale = restore("p1");
  await controller.refresh({ view: "gallery", currentProjectId: "p2" });
  finish([{ ...star, type: "image" }]);
  assert.equal((await stale).status, "rejected");
});
