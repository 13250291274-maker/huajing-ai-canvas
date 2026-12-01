"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const modulePath = pathToFileURL(path.join(__dirname, "..", "renderer", "canvas", "workbench", "domain", "batchProjectGraph.mjs"));

test("batch project graph uses legacy canvas node shapes and connects copied reference assets", async () => {
  const { buildBatchProject } = await import(modulePath);
  const blob = new Blob(["isolated image bytes"], { type: "image/png" });
  const project = buildBatchProject({
    projectId: "project-22222222-2222-4222-8222-222222222222",
    projectName: "批次项目",
    items: [
      { itemId: "item-0001", taskId: "task-11111111-1111-4111-8111-111111111111", prompt: "白色杯子，海边风格", aspectRatio: "16:9", transparentBackground: false, referenceAssetIds: ["asset-source"] },
      { itemId: "item-0002", taskId: "task-33333333-3333-4333-8333-333333333333", prompt: "黑色杯子，森林风格", aspectRatio: "1:1", transparentBackground: true, referenceAssetIds: ["asset-source"] }
    ],
    referenceAssets: [
      { sourceAssetId: "asset-source", assetId: "asset-copy", nodeId: "image-copy", title: "产品参考图.png", blob }
    ],
    now: 123
  });

  assert.equal(project.id, "project-22222222-2222-4222-8222-222222222222");
  assert.equal(project.name, "批次项目");
  assert.equal(project.createdAt, 123);
  assert.equal(project.updatedAt, 123);
  assert.deepEqual(project.graph.nodes[0], {
    id: "image-copy",
    kind: "image",
    assetId: "asset-copy",
    title: "产品参考图.png",
    position: { x: 80, y: 80 }
  });
  const tasks = project.graph.nodes.filter((node) => node.kind === "task");
  assert.deepEqual(tasks.map((task) => ({
    id: task.id,
    name: task.name,
    prompt: task.prompt,
    aspectRatio: task.aspectRatio,
    aspectRatioEnabled: task.aspectRatioEnabled,
    transparentBackground: task.transparentBackground,
    status: task.status,
    runCount: task.runCount
  })), [
    { id: "task-11111111-1111-4111-8111-111111111111", name: "生图任务 01", prompt: "白色杯子，海边风格", aspectRatio: "16:9", aspectRatioEnabled: true, transparentBackground: false, status: "idle", runCount: 0 },
    { id: "task-33333333-3333-4333-8333-333333333333", name: "生图任务 02", prompt: "黑色杯子，森林风格", aspectRatio: "1:1", aspectRatioEnabled: true, transparentBackground: true, status: "idle", runCount: 0 }
  ]);
  assert.equal(project.graph.edges.length, 2);
  assert.ok(project.graph.edges.every((edge) => edge.source === "image-copy" && edge.kind === "input"));
  assert.deepEqual(tasks.map((task) => task.inputEdgeOrder), project.graph.edges.map((edge) => [edge.id]));
});

test("batch project graph rejects missing, duplicate, and unreadable source references before writing", async () => {
  const { buildBatchProject } = await import(modulePath);
  const base = {
    projectId: "project-22222222-2222-4222-8222-222222222222",
    projectName: "批次项目",
    items: [{ itemId: "item-0001", taskId: "task-11111111-1111-4111-8111-111111111111", prompt: "提示词", aspectRatio: "auto", referenceAssetIds: ["asset-source"] }],
    referenceAssets: [{ sourceAssetId: "asset-source", assetId: "asset-copy", nodeId: "image-copy", title: "参考图.png", blob: new Blob(["x"], { type: "image/png" }) }]
  };
  assert.throws(() => buildBatchProject({ ...base, referenceAssets: [] }), /参考图/);
  assert.throws(() => buildBatchProject({ ...base, items: [base.items[0], { ...base.items[0] }] }), /重复/);
  assert.throws(() => buildBatchProject({ ...base, referenceAssets: [{ ...base.referenceAssets[0], blob: new Blob([], { type: "image/png" }) }] }), /无法读取/);
});
