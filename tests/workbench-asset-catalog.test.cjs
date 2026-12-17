"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..", "renderer", "canvas", "workbench");
const catalogPath = pathToFileURL(path.join(root, "domain", "assetCatalog.mjs"));
const servicePath = pathToFileURL(path.join(root, "services", "collectionService.mjs"));

async function loadModule(modulePath) {
  try {
    return await import(modulePath);
  } catch (error) {
    assert.fail(`Expected implementation module to load; received ${error?.code || "import error"}.`);
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest();
}

function project({ id = "project-one", assetId = "asset-core-one", resultId = "result-one", prompt = "蓝色茶壶", ratio = "4:3" } = {}) {
  return {
    id,
    name: `项目 ${id}`,
    updatedAt: 200,
    graph: { nodes: [
      { id: "task-one", kind: "task", prompt, aspectRatio: ratio, aspectRatioEnabled: true, transparentBackground: false, updatedAt: 150 },
      { id: resultId, kind: "result", taskId: "task-one", runId: "run-one", deliveryId: "delivery-one", assetId, title: "生成图.png", createdAt: 100 },
      { id: "text-one", kind: "text_result", taskId: "task-one", runId: "run-one", deliveryId: "delivery-one", title: "结果说明", text: "完成" }
    ], edges: [] }
  };
}

function createHarness({ projects = [project()], assetBlobs, blockers = [], batches = [], initialResultTags } = {}) {
  const projectRows = new Map(projects.map((entry) => [entry.id, entry]));
  const coreAssets = assetBlobs || new Map([[
    "asset-core-one", new Blob(["original generated image"], { type: "image/png" })
  ]]);
  const favorites = new Map();
  const favoriteBlobs = new Map();
  const collections = new Map();
  const resultTags = new Map(initialResultTags || [[JSON.stringify(["project-one", "result-one"]), ["杯具", "已选"]]]);
  const projectResultIndexes = new Map();
  const calls = [];
  const canvasReader = {
    listProjects: async () => [...projectRows.values()].map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
    queryProject: async (id) => { calls.push(["queryProject", id]); return projectRows.get(id); },
    loadAsset: async (id) => { calls.push(["loadAsset", id]); return coreAssets.get(id); }
  };
  const store = {
    listBatchMetadata: async () => batches,
    listResultTags: async () => Object.fromEntries(resultTags),
    findStaleProjectIndexes: async (summaries) => {
      calls.push(["findStaleProjectIndexes", summaries.map(({ id }) => id)]);
      return summaries.filter((summary) => {
        const index = projectResultIndexes.get(summary.id);
        return summary.updatedAt == null || !index || index.updatedAt !== summary.updatedAt;
      });
    },
    replaceProjectResultIndex: async (summary, entries) => {
      calls.push(["replaceProjectResultIndex", summary.id]);
      projectResultIndexes.set(summary.id, { updatedAt: summary.updatedAt ?? null, entries: structuredClone(entries) });
    },
    listProjectResultIndexPage: async (filters, projectIds) => {
      calls.push(["listProjectResultIndexPage", [...projectIds]]);
      const { filterAssetMetadata, paginateMetadata } = await import(catalogPath);
      const entries = projectIds.flatMap((id) => projectResultIndexes.get(id)?.entries || []).map((entry) => ({
        ...entry,
        tags: resultTags.get(JSON.stringify([entry.projectId, entry.nodeId])) || [],
        batchIds: batches.filter((batch) => batch.projectId === entry.projectId
          && Array.isArray(batch.taskIds) && batch.taskIds.includes(entry.taskId)).map(({ batchId }) => batchId)
      }));
      return paginateMetadata(filterAssetMetadata(entries, filters), filters);
    },
    setResultTags: async (projectId, resultId, tags) => {
      calls.push(["setResultTags", projectId, resultId, tags]);
      resultTags.set(JSON.stringify([projectId, resultId]), [...tags]);
      return [...tags];
    },
    listCollections: async () => [...collections.values()],
    listFavoriteMetadata: async () => [...favorites.values()],
    listFavoriteMetadataPage: async (filters) => {
      calls.push(["listFavoriteMetadataPage", filters]);
      const { classifyMediaType, filterAssetMetadata, normalizeTags, paginateMetadata } = await import(catalogPath);
      const metadata = [...favorites.values()].map((record) => {
        const sourceRefs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
        const sourceRatios = [...new Set(sourceRefs.map((source) => source.parameters?.aspectRatio).filter((ratio) => typeof ratio === "string"))];
        const firstSource = sourceRefs[0] || {};
        return {
          ...record, origin: "favorite", type: record.type || classifyMediaType(record.mimeType),
          projectId: firstSource.projectId || null,
          projectIds: [...new Set(sourceRefs.map((source) => source.projectId).filter((id) => typeof id === "string"))],
          date: record.savedAt ?? null, aspectRatio: sourceRatios[0] ?? null, aspectRatios: sourceRatios,
          batchIds: [...new Set(sourceRefs.flatMap((source) => Array.isArray(source.batchIds) ? source.batchIds : []))],
          tags: normalizeTags(record.tags || [])
        };
      });
      const page = paginateMetadata(filterAssetMetadata(metadata, filters), filters);
      return { ...page, items: page.items.map(({ id }) => favorites.get(id)) };
    },
    getFavoriteMetadataByIds: async (ids) => {
      calls.push(["getFavoriteMetadataByIds", [...ids]]);
      return ids.map((id) => favorites.get(id) || null);
    },
    getProjectResultMetadataByIds: async (references) => {
      calls.push(["getProjectResultMetadataByIds", [...references]]);
      return references.map(({ projectId, resultId }) => {
        const entry = projectResultIndexes.get(projectId)?.entries.find((candidate) => candidate.resultId === resultId);
        return entry ? {
          ...entry,
          tags: resultTags.get(JSON.stringify([projectId, resultId])) || [],
          batchIds: batches.filter((batch) => batch.projectId === projectId && Array.isArray(batch.taskIds)
            && batch.taskIds.includes(entry.taskId)).map(({ batchId }) => batchId)
        } : null;
      });
    },
    findFavoritesByHash: async (hash) => {
      calls.push(["findFavoritesByHash", hash]);
      return [...favorites.values()].filter((favorite) => favorite.sha256 === hash);
    },
    getFavorite: async (id) => favorites.get(id),
    loadFavoriteBlob: async (id) => { calls.push(["loadFavoriteBlob", id]); return favoriteBlobs.get(id); },
    createFavorite: async (record, blob) => {
      calls.push(["createFavorite", record.id]);
      favorites.set(record.id, { ...record, sourceRefs: [...record.sourceRefs], tags: [...record.tags] });
      favoriteBlobs.set(record.id, blob);
      return favorites.get(record.id);
    },
    updateFavorite: async (id, patch) => {
      calls.push(["updateFavorite", id]);
      const current = favorites.get(id);
      if (!current) return undefined;
      const updated = { ...current, ...patch };
      favorites.set(id, updated);
      return updated;
    },
    createCollection: async (record) => { collections.set(record.id, record); return record; },
    updateCollection: async (id, patch) => {
      const current = collections.get(id);
      if (!current) return undefined;
      const updated = { ...current, ...patch };
      collections.set(id, updated);
      return updated;
    },
    reorderCollections: async (ids) => { calls.push(["reorderCollections", ids]); return ids; },
    moveFavoritesToCollection: async (ids, collectionId) => { calls.push(["moveFavoritesToCollection", ids, collectionId]); return ids.length; },
    removeFavoritesFromCollection: async (ids, collectionId) => { calls.push(["removeFavoritesFromCollection", ids, collectionId]); return ids.length; },
    listFavoriteBlockers: async (id) => { calls.push(["listFavoriteBlockers", id]); return blockers; },
    deleteFavorite: async (id) => {
      calls.push(["deleteFavorite", id]);
      favorites.delete(id);
      favoriteBlobs.delete(id);
      return { deleted: true, deletedObjects: [{ kind: "favorite-metadata", id }, { kind: "saved-blob", id }] };
    }
  };
  let uuidIndex = 0;
  const serviceOptions = {
    store,
    canvasReader,
    digest: async (bytes) => sha256(bytes),
    uuid: () => `id-${++uuidIndex}`,
    now: () => 9876
  };
  return { store, canvasReader, projectRows, coreAssets, favorites, favoriteBlobs, collections, resultTags, projectResultIndexes, calls, serviceOptions };
}

test("indexes project results as metadata without merging user favorite copies", async () => {
  const { buildProjectResultIndex } = await loadModule(catalogPath);
  const records = buildProjectResultIndex({
    projects: [project()],
    batches: [{ batchId: "batch-one", projectId: "project-one", taskIds: ["task-one"] }],
    tagsByProjectResultId: { [JSON.stringify(["project-one", "result-one"])]: ["杯具"] }
  });

  assert.equal(records.length, 2);
  const image = records.find((entry) => entry.resultId === "result-one");
  const text = records.find((entry) => entry.resultId === "text-one");
  assert.equal(image.origin, "project-result");
  assert.equal(image.projectId, "project-one");
  assert.equal(image.assetId, "asset-core-one");
  assert.equal(image.taskId, "task-one");
  assert.equal(image.runId, "run-one");
  assert.equal(image.deliveryId, "delivery-one");
  assert.deepEqual(image.batchIds, ["batch-one"]);
  assert.deepEqual(image.parameters, { prompt: "蓝色茶壶", aspectRatio: "4:3", aspectRatioEnabled: true, transparentBackground: false });
  assert.deepEqual(image.tags, ["杯具"]);
  assert.equal(image.blob, undefined);
  assert.equal(text.type, "text");
  assert.equal(text.assetId, null);
});

test("keeps result tags scoped by the composite project and result ID", async () => {
  const { buildProjectResultIndex } = await loadModule(catalogPath);
  const projects = [
    project({ id: "project-one", resultId: "shared-result" }),
    project({ id: "project-two", resultId: "shared-result" })
  ];
  const records = buildProjectResultIndex({
    projects,
    tagsByProjectResultId: {
      [JSON.stringify(["project-one", "shared-result"])]: ["first"],
      [JSON.stringify(["project-two", "shared-result"])]: ["second"]
    }
  });

  assert.deepEqual(records.filter((entry) => entry.resultId === "shared-result").map((entry) => entry.tags), [["first"], ["second"]]);
});

test("writes project result tags by composite key after readonly ownership validation", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const projects = [
    project({ id: "project-one", resultId: "shared-result" }),
    project({ id: "project-two", resultId: "shared-result" })
  ];
  const keyOne = JSON.stringify(["project-one", "shared-result"]);
  const keyTwo = JSON.stringify(["project-two", "shared-result"]);
  const harness = createHarness({ projects, initialResultTags: [[keyOne, ["first"]]] });
  const before = [...harness.projectRows.values()].map((entry) => structuredClone(entry));
  const service = createCollectionService(harness.serviceOptions);

  const tags = await service.setResultTags({ projectId: "project-two", resultId: "shared-result", tags: [" 后续 ", "后续", "灵感"] });

  assert.deepEqual(tags, ["后续", "灵感"]);
  assert.deepEqual(harness.resultTags.get(keyOne), ["first"]);
  assert.deepEqual(harness.resultTags.get(keyTwo), ["后续", "灵感"]);
  assert.deepEqual([...harness.projectRows.values()], before);
  assert.deepEqual(harness.calls.filter(([name]) => name === "setResultTags"), [["setResultTags", "project-two", "shared-result", ["后续", "灵感"]]]);
  await assert.rejects(service.setResultTags({ projectId: "project-two", resultId: "shared-result", tags: [null] }), /标签/);
  await assert.rejects(service.setResultTags({ projectId: "project-two", resultId: "missing-result", tags: ["new"] }), /结果/);
  assert.equal(harness.calls.filter(([name]) => name === "setResultTags").length, 1);
});

test("filters project result metadata and paginates without loading assets", async () => {
  const { filterAssetMetadata, paginateMetadata } = await loadModule(catalogPath);
  const records = [
    { id: "a", projectId: "p1", batchIds: ["b1"], date: 10, aspectRatio: "1:1", type: "image", tags: ["red", "cup"] },
    { id: "b", projectId: "p1", batchIds: ["b2"], date: 20, aspectRatio: "4:3", type: "image", tags: ["red"] },
    { id: "c", projectId: "p2", batchIds: [], date: 30, aspectRatio: "4:3", type: "text", tags: ["cup"] }
  ];

  const filtered = filterAssetMetadata(records, {
    projectId: "p1", batchId: "b1", dateFrom: 10, dateTo: 20, aspectRatio: "1:1", type: "image", tags: ["red", "cup"]
  });
  assert.deepEqual(filtered.map(({ id }) => id), ["a"]);
  assert.deepEqual(paginateMetadata(records, { offset: 1, limit: 1 }), {
    items: [records[1]], total: 3, offset: 1, limit: 1, nextOffset: 2
  });
});

test("classifies image, video, audio, text, and unknown media types", async () => {
  const { classifyMediaType } = await loadModule(catalogPath);

  assert.deepEqual([
    classifyMediaType("image/png"), classifyMediaType("video/mp4"), classifyMediaType("audio/wav"),
    classifyMediaType("text/plain"), classifyMediaType("application/octet-stream")
  ], ["image", "video", "audio", "text", "file"]);
});

test("catalog listing reads project metadata but defers original Blob reads", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);

  const page = await service.listProjectResults({ type: "image", limit: 1 });

  assert.equal(page.total, 1);
  assert.equal(page.items[0].resultId, "result-one");
  assert.equal(harness.calls.some(([name]) => name === "loadAsset"), false);
});

test("catalog result indexing only queries projects whose summary updatedAt changed", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness({ projects: [
    project(), project({ id: "project-two", resultId: "result-two", assetId: "asset-core-two" })
  ] });
  const service = createCollectionService(harness.serviceOptions);

  await service.listProjectResults();
  assert.deepEqual(harness.calls.filter(([name]) => name === "queryProject").map(([, id]) => id), ["project-one", "project-two"]);
  assert.deepEqual(harness.calls.filter(([name]) => name === "replaceProjectResultIndex").map(([, id]) => id), ["project-one", "project-two"]);

  harness.calls.length = 0;
  const unchanged = await service.listProjectResults();
  assert.equal(unchanged.total, 4);
  assert.deepEqual(harness.calls.filter(([name]) => name === "queryProject"), []);

  const changed = project({ prompt: "更新后的提示" });
  changed.updatedAt = 201;
  harness.projectRows.set("project-one", changed);
  harness.calls.length = 0;
  await service.listProjectResults();
  assert.deepEqual(harness.calls.filter(([name]) => name === "queryProject").map(([, id]) => id), ["project-one"]);
  assert.deepEqual(harness.calls.filter(([name]) => name === "replaceProjectResultIndex").map(([, id]) => id), ["project-one"]);
});

test("selected project result metadata is resolved by composite ID without reading original Blobs", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness({ projects: [
    project(), project({ id: "project-two", resultId: "result-one", assetId: "asset-core-two" })
  ] });
  const service = createCollectionService(harness.serviceOptions);
  await service.listProjectResults();
  harness.calls.length = 0;

  const selected = await service.getProjectResultMetadataByIds([
    { projectId: "project-two", resultId: "result-one" },
    { projectId: "project-one", resultId: "text-one" },
    { projectId: "project-one", resultId: "missing-result" }
  ]);

  assert.equal(selected.length, 3);
  assert.equal(selected[0].assetId, "asset-core-two");
  assert.equal(selected[0].taskId, "task-one");
  assert.equal(selected[0].runId, "run-one");
  assert.equal(selected[0].deliveryId, "delivery-one");
  assert.equal(selected[1].type, "text");
  assert.equal(selected[2], null);
  assert.deepEqual(harness.calls.filter(([name]) => name === "queryProject"), []);
  assert.equal(harness.calls.some(([name]) => name === "loadAsset"), false);
});

test("favorite pages filter metadata in storage and selected favorites resolve by ID", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const addFavorite = (id, savedAt, projectId, tags) => harness.favorites.set(id, {
    id, assetId: id, name: id, type: "image", mimeType: "image/png", size: 1,
    sha256: id === "favorite-one" ? "a".repeat(64) : "b".repeat(64), savedAt, updatedAt: savedAt, tags,
    sourceRefs: [{ projectId, nodeId: `result-${id}`, taskId: "task-one", runId: "run-one", deliveryId: "delivery-one",
      parameters: { prompt: "产品", aspectRatio: "4:3", aspectRatioEnabled: true, transparentBackground: false },
      batchIds: ["batch-one"], savedAt }]
  });
  addFavorite("favorite-one", 100, "project-one", ["茶壶"]);
  addFavorite("favorite-two", 150, "project-one", ["茶壶", "收藏"]);
  addFavorite("favorite-three", 120, "project-two", ["茶壶"]);
  const service = createCollectionService(harness.serviceOptions);
  const filters = { type: "image", projectId: "project-one", dateFrom: 100, dateTo: 150, tags: ["茶壶"], limit: 1 };

  const firstPage = await service.listFavorites(filters);
  const nextPage = await service.listFavorites({ ...filters, offset: 1 });
  const [selected, missing] = await service.getFavoriteMetadataByIds(["favorite-two", "missing-favorite"]);

  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.items[0].id, "favorite-one");
  assert.equal(firstPage.nextOffset, 1);
  assert.equal(nextPage.total, 2);
  assert.equal(nextPage.items[0].id, "favorite-two");
  assert.equal(nextPage.nextOffset, null);
  assert.equal(selected.id, "favorite-two");
  assert.equal(missing, null);
  assert.equal(harness.calls.filter(([name]) => name === "listFavoriteMetadata").length, 0,
    "filtered favorite pages must avoid loading the full metadata table");
  assert.equal(harness.calls.filter(([name]) => name === "listFavoriteMetadataPage").length, 2);
});

test("catalog falls back to the legacy read-only project query for stores without a result index", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  delete harness.store.findStaleProjectIndexes;
  delete harness.store.replaceProjectResultIndex;
  delete harness.store.listProjectResultIndexPage;
  const service = createCollectionService(harness.serviceOptions);

  const page = await service.listProjectResults({ type: "image" });

  assert.equal(page.total, 1);
  assert.equal(page.items[0].resultId, "result-one");
  assert.deepEqual(harness.calls.filter(([name]) => name === "queryProject").map(([, id]) => id), ["project-one"]);
  assert.equal(harness.calls.some(([name]) => name === "loadAsset"), false);
});

test("favorite listing stays separate and does not load favorite Blobs", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const created = await service.favoriteResult({ projectId: "project-one", resultId: "result-one", tags: ["  收藏  "] });
  harness.calls.length = 0;

  const page = await service.listFavorites({ tags: ["收藏"] });

  assert.equal(page.total, 1);
  assert.equal(page.items[0].origin, "favorite");
  assert.notEqual(page.items[0].id, "result-one");
  assert.equal(page.items[0].id, created.favorite.id);
  assert.equal(harness.calls.some(([name]) => name === "loadFavoriteBlob"), false);
});

test("favorite copies Blob and source project, node, task, run, parameters, and hash metadata", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const sourceBlob = harness.coreAssets.get("asset-core-one");
  const service = createCollectionService(harness.serviceOptions);

  const { favorite, reused } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one", tags: ["  杯具 ", "常用", "杯具"] });

  assert.equal(reused, false);
  assert.equal(favorite.size, sourceBlob.size);
  assert.equal(favorite.mimeType, "image/png");
  assert.equal(favorite.sha256, createHash("sha256").update(Buffer.from("original generated image")).digest("hex"));
  assert.equal(favorite.savedAt, 9876);
  assert.deepEqual(favorite.tags, ["杯具", "常用"]);
  assert.deepEqual(favorite.sourceRefs[0], {
    projectId: "project-one", nodeId: "result-one", taskId: "task-one", runId: "run-one", deliveryId: "delivery-one",
    parameters: { prompt: "蓝色茶壶", aspectRatio: "4:3", aspectRatioEnabled: true, transparentBackground: false }, batchIds: [], savedAt: 9876
  });
  assert.notEqual(harness.favoriteBlobs.get(favorite.id), sourceBlob);
  assert.deepEqual(new Uint8Array(await harness.favoriteBlobs.get(favorite.id).arrayBuffer()), new Uint8Array(await sourceBlob.arrayBuffer()));
});

test("favorite filters match any preserved source project, batch, and ratio after cross-project dedupe", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness({
    projects: [project(), project({ id: "project-two", resultId: "result-two", assetId: "asset-core-two" })],
    assetBlobs: new Map([
      ["asset-core-one", new Blob(["same bytes"], { type: "image/png" })],
      ["asset-core-two", new Blob(["same bytes"], { type: "image/png" })]
    ]),
    batches: [
      { batchId: "batch-one", projectId: "project-one", taskIds: ["task-one"] },
      { batchId: "batch-two", projectId: "project-two", taskIds: ["task-one"] }
    ]
  });
  const service = createCollectionService(harness.serviceOptions);
  await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  await service.favoriteResult({ projectId: "project-two", resultId: "result-two" });

  const page = await service.listFavorites({ projectId: "project-two", batchId: "batch-two", aspectRatio: "4:3" });

  assert.equal(page.total, 1);
  assert.deepEqual(page.items[0].projectIds, ["project-one", "project-two"]);
  assert.deepEqual(page.items[0].batchIds, ["batch-one", "batch-two"]);
});

test("reuses a same-hash favorite only after matching size and bytes, retaining the second source", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const first = project();
  const second = project({ id: "project-two", resultId: "result-two", assetId: "asset-core-two" });
  const sharedBlob = new Blob(["same original bytes"], { type: "image/png" });
  const harness = createHarness({ projects: [first, second], assetBlobs: new Map([["asset-core-one", sharedBlob], ["asset-core-two", sharedBlob]]) });
  const service = createCollectionService(harness.serviceOptions);
  const original = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });

  const duplicate = await service.favoriteResult({ projectId: "project-two", resultId: "result-two" });

  assert.equal(duplicate.reused, true);
  assert.equal(duplicate.favorite.id, original.favorite.id);
  assert.equal(harness.favorites.size, 1);
  assert.equal(harness.favoriteBlobs.size, 1);
  assert.equal(duplicate.favorite.sourceRefs.length, 2);
});

test("does not treat a SHA-256 hit with different bytes as the same favorite", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness({ projects: [project(), project({ id: "project-two", resultId: "result-two", assetId: "asset-core-two" })], assetBlobs: new Map([
    ["asset-core-one", new Blob(["1111"], { type: "image/png" })],
    ["asset-core-two", new Blob(["2222"], { type: "image/png" })]
  ]) });
  const service = createCollectionService({ ...harness.serviceOptions, digest: async () => new Uint8Array(32) });
  await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });

  const second = await service.favoriteResult({ projectId: "project-two", resultId: "result-two" });

  assert.equal(second.reused, false);
  assert.equal(harness.favorites.size, 2);
  assert.notEqual(second.favorite.id, [...harness.favorites.keys()][0]);
});

test("rejects missing, unreadable, empty, and non-image project results without writing favorites", async (t) => {
  const { createCollectionService } = await loadModule(servicePath);
  const cases = [
    ["missing asset", new Map()],
    ["empty image", new Map([["asset-core-one", new Blob([], { type: "image/png" })]])],
    ["wrong MIME", new Map([["asset-core-one", new Blob(["bytes"], { type: "text/plain" })]])],
    ["unreadable", new Map([["asset-core-one", { size: 3, type: "image/png", slice() {}, arrayBuffer: async () => { throw new Error("private read error"); } }]])]
  ];
  for (const [name, assetBlobs] of cases) await t.test(name, async () => {
    const harness = createHarness({ assetBlobs });
    const service = createCollectionService(harness.serviceOptions);

    await assert.rejects(service.favoriteResult({ projectId: "project-one", resultId: "result-one" }));

    assert.equal(harness.favorites.size, 0);
    assert.equal(harness.favoriteBlobs.size, 0);
  });
});

test("favorites remain readable without their original project", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  harness.projectRows.delete("project-one");

  const page = await service.listFavorites();
  const blob = await service.loadOriginal({ origin: "favorite", id: favorite.id });

  assert.equal(page.items[0].id, favorite.id);
  assert.equal(blob.size, favorite.size);
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array(await harness.coreAssets.get("asset-core-one").arrayBuffer()));
});

test("loadOriginalWithFingerprint returns its verified bytes and preserves the legacy Blob API", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  let digestCalls = 0;
  const service = createCollectionService({
    ...harness.serviceOptions,
    digest: async (bytes) => { digestCalls += 1; return sha256(bytes); }
  });
  const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  const originalBlob = harness.favoriteBlobs.get(favorite.id);
  digestCalls = 0;

  const loaded = await service.loadOriginalWithFingerprint({ origin: "favorite", id: favorite.id });

  assert.equal(loaded.blob, originalBlob);
  assert.equal(loaded.fingerprint.size, favorite.size);
  assert.equal(loaded.fingerprint.mimeType, favorite.mimeType);
  assert.equal(loaded.fingerprint.sha256, favorite.sha256);
  assert.deepEqual(loaded.fingerprint.bytes, new Uint8Array(await originalBlob.arrayBuffer()));
  assert.equal(digestCalls, 1);

  digestCalls = 0;
  const legacyBlob = await service.loadOriginal({ origin: "favorite", id: favorite.id });
  assert.equal(legacyBlob, originalBlob);
  assert.equal(digestCalls, 1, "旧 API 仍验证原图摘要");
});

test("thumbnail requests accept only 256 or 512 and defer Blob reads until explicitly requested", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const { MAX_THUMBNAIL_CACHE_BYTES } = await loadModule(catalogPath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const [item] = await service.listProjectResults({ type: "image" }).then(({ items }) => items);
  assert.equal(harness.calls.some(([name]) => name === "loadAsset"), false);

  const request = await service.createThumbnailRequest({ item, size: 256, version: "thumb-v1" });

  assert.equal(request.width, 256);
  assert.equal(request.height, 256);
  assert.match(request.cacheKey, /^[a-f0-9]{64}:256:thumb-v1$/);
  assert.equal(harness.calls.filter(([name]) => name === "loadAsset").length, 1);
  assert.equal(MAX_THUMBNAIL_CACHE_BYTES, 512 * 1024 * 1024);
  await assert.rejects(service.createThumbnailRequest({ item, size: 128, version: "thumb-v1" }), /尺寸|size/i);
});

test("favorite thumbnail request fingerprints its copied original once", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  let digestCalls = 0;
  const service = createCollectionService({
    ...harness.serviceOptions,
    digest: async (bytes) => { digestCalls += 1; return sha256(bytes); }
  });
  await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  digestCalls = 0;
  const [item] = await service.listFavorites().then(({ items }) => items);

  await service.createThumbnailRequest({ item, size: 256, version: "thumb-v1" });

  assert.equal(digestCalls, 1);
});

test("thumbnail LRU stays within its byte cap and evicts the least recently used entry", async () => {
  const { createThumbnailLruCache, MAX_THUMBNAIL_CACHE_BYTES } = await loadModule(catalogPath);
  const cache = createThumbnailLruCache({ maxBytes: 5 });
  const first = { size: 3 };
  const second = { size: 2 };
  const third = { size: 2 };

  assert.equal(createThumbnailLruCache().maxBytes, MAX_THUMBNAIL_CACHE_BYTES);
  assert.equal(cache.set("first", first), true);
  assert.equal(cache.set("second", second), true);
  assert.equal(cache.get("first"), first);
  assert.equal(cache.set("third", third), true);
  assert.equal(cache.get("second"), undefined);
  assert.equal(cache.get("first"), first);
  assert.equal(cache.get("third"), third);
  assert.equal(cache.byteLength, 5);
  assert.equal(cache.set("oversized", { size: 6 }), false);
  assert.equal(cache.byteLength, 5);
  assert.equal(cache.get("first"), first);
});

test("prepares application as a copied core asset and source mapping through the read-only canvas entry", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  harness.projectRows.set("project-two", project({ id: "project-two" }));
  const service = createCollectionService(harness.serviceOptions);
  const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  harness.calls.length = 0;

  const prepared = await service.prepareApply({ favoriteId: favorite.id, projectId: "project-one" });

  assert.equal(prepared.projectId, "project-one");
  assert.match(prepared.asset.id, /^asset-/);
  assert.match(prepared.node.id, /^image-/);
  assert.equal(prepared.node.assetId, prepared.asset.id);
  assert.equal(prepared.node.kind, "image");
  assert.equal(prepared.asset.sha256, favorite.sha256);
  assert.equal(prepared.sourceMapping.savedAssetId, favorite.id);
  assert.equal(prepared.sourceMapping.sourceRefs[0].projectId, "project-one");
  assert.deepEqual(harness.calls.map(([name]) => name), ["queryProject", "loadFavoriteBlob"]);
  assert.equal(harness.favorites.size, 1);

  const anotherProject = await service.prepareApply({ favoriteId: favorite.id, projectId: "project-two" });
  assert.notEqual(anotherProject.asset.id, prepared.asset.id);
  assert.notEqual(anotherProject.node.id, prepared.node.id);
});

test("collection operations rename, order, tag, and bulk-move through the narrow store", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  const collection = await service.createCollection({ name: "  新图  ", tags: [" 收藏 "] });

  assert.equal(collection.name, "新图");
  assert.deepEqual(collection.tags, ["收藏"]);
  await service.renameCollection({ collectionId: collection.id, name: "精选" });
  await service.setCollectionTags({ collectionId: collection.id, tags: [" 人像 ", "人像", "海报"] });
  await service.setFavoriteTags({ favoriteId: favorite.id, tags: [" 新品 ", "常用", "新品"] });
  await service.reorderCollections({ collectionIds: [collection.id] });
  await service.moveFavoritesToCollection({ favoriteIds: [favorite.id], collectionId: collection.id });

  assert.equal(harness.collections.get(collection.id).name, "精选");
  assert.deepEqual(harness.collections.get(collection.id).tags, ["人像", "海报"]);
  assert.deepEqual(harness.favorites.get(favorite.id).tags, ["新品", "常用"]);
  assert.ok(harness.calls.some(([name]) => name === "reorderCollections"));
  assert.ok(harness.calls.some(([name]) => name === "moveFavoritesToCollection"));
});

test("lists collections through the narrow store without loading favorite Blobs", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const collection = await service.createCollection({ name: "项目灵感", tags: ["灵感"] });
  harness.calls.length = 0;

  const collections = await service.listCollections();

  assert.deepEqual(collections, [collection]);
  assert.equal(harness.calls.some(([name]) => name === "loadFavoriteBlob"), false);
});

test("removing a favorite from a collection only detaches its relationship", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });
  const collection = await service.createCollection({ name: "待整理" });

  const removed = await service.removeFavoritesFromCollection({ favoriteIds: [favorite.id], collectionId: collection.id });

  assert.equal(removed, 1);
  assert.equal(harness.favorites.has(favorite.id), true);
  assert.equal(harness.favoriteBlobs.has(favorite.id), true);
  assert.equal(harness.calls.some(([name]) => name === "deleteFavorite"), false);
});

test("blocks favorite cleanup while collections, templates, batches, or exports reference it", async (t) => {
  const { createCollectionService } = await loadModule(servicePath);
  for (const kind of ["collection", "template", "batch", "export"]) await t.test(kind, async () => {
    const harness = createHarness({ blockers: [{ kind, id: `${kind}-one` }] });
    const service = createCollectionService(harness.serviceOptions);
    const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });

    const result = await service.deleteFavoriteIfUnused(favorite.id);

    assert.equal(result.deleted, false);
    assert.deepEqual(result.blockedBy, [{ kind, id: `${kind}-one` }]);
    assert.equal(harness.favorites.has(favorite.id), true);
    assert.equal(harness.favoriteBlobs.has(favorite.id), true);
    assert.equal(harness.calls.some(([name]) => name === "deleteFavorite"), false);
  });
});

test("reports the actual metadata and Blob objects removed after an unblocked cleanup", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness();
  const service = createCollectionService(harness.serviceOptions);
  const { favorite } = await service.favoriteResult({ projectId: "project-one", resultId: "result-one" });

  const result = await service.deleteFavoriteIfUnused(favorite.id);

  assert.equal(result.deleted, true);
  assert.deepEqual(result.deletedObjects, [
    { kind: "favorite-metadata", id: favorite.id }, { kind: "saved-blob", id: favorite.id }
  ]);
  assert.equal(harness.favorites.has(favorite.id), false);
  assert.equal(harness.favoriteBlobs.has(favorite.id), false);
});

test("search combines full-width words, project titles, prompt fragments and tags before slicing", async () => {
  const { createAssetPage, buildProjectResultIndex } = await loadModule(catalogPath);
  const index = buildProjectResultIndex({
    projects: [{ id: "p", name: "饮品", graph: { nodes: [
      { kind: "task", id: "t", prompt: "Ice Tea", aspectRatio: "3:4" },
      { kind: "result", id: "r", title: "冬季 海报", taskId: "t", assetId: "a" }
    ] } }],
    batches: [{ projectId: "p", batchId: "A", taskIds: ["t", "t"] }],
    tagsByProjectResultId: { [JSON.stringify(["p", "r"])]: ["精选", "批次:主图"] }
  });
  const page = createAssetPage({
    projectId: "p", includeBatchTags: true, batchTag: "批次:A", aspectRatio: "3:4",
    searchText: "ＴＥＡ   饮品   精选 海报", offset: 1, limit: 1
  });
  page.add({ projectId: "other", batchIds: ["unrelated"] });
  page.add({ projectId: "p", batchIds: ["B"] });
  for (let i = 0; i < 3; i++) page.add(index[0], i);
  assert.deepEqual(page.finish(), {
    items: [1], total: 3, offset: 1, limit: 1, nextOffset: 2, batchTags: ["批次:B", "批次:主图", "批次:A"]
  });
  assert.deepEqual(index[0].batchIds, ["A"]);
});

test("search includes secondary favorite prompts and filters dates inclusively without matching unknown dates", async () => {
  const { filterAssetMetadata } = await loadModule(catalogPath);
  const item = { assetId: "asset-77", name: "展台", sourceRefs: [{}, { parameters: { prompt: "蓝色 玻璃" } }] };
  const rows = [undefined, 1, 2, 3, 4].map(date => ({ ...item, date }));
  const filters = { searchText: "蓝色 asset-77 展台", dateFrom: 2, dateTo: 3 };
  assert.deepEqual(filterAssetMetadata(rows, filters).map(row => row.date), [2, 3]);
  assert.deepEqual(filterAssetMetadata(rows, { searchText: "玻璃 红色" }), []);
  assert.throws(() => filterAssetMetadata([], { searchText: "a".repeat(201) }), /200/);
  assert.throws(() => filterAssetMetadata([], { dateFrom: 3, dateTo: 1 }), /结束日期/);
});

test("search and selected export only rebuild the requested project's index", async () => {
  const { createCollectionService } = await loadModule(servicePath);
  const harness = createHarness({ projects: [project(), project({ id: "other" })] });
  const service = createCollectionService(harness.serviceOptions);
  const page = await service.listProjectResults({ projectId: "project-one", searchText: "生成图" });
  assert.equal(page.total, 1);
  const [entry] = await service.getProjectResultMetadataByIds([{ projectId: "project-one", resultId: "result-one" }]);
  assert.equal(entry.title, "生成图.png");
  assert.deepEqual(harness.calls.filter(([method]) => method === "queryProject"), [["queryProject", "project-one"]]);
  assert.equal(harness.calls.some(([method]) => method === "loadAsset"), false);
});
