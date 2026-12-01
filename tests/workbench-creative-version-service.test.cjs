const assert = require("node:assert/strict");
const test = require("node:test");

let createCreativeVersionService;
test.before(async () => {
  ({ createCreativeVersionService } = await import("../renderer/canvas/workbench/services/creativeVersionService.mjs"));
  assert.equal(typeof createCreativeVersionService, "function");
});

function makeFixture({ projects = [], assets = [], versions = [] } = {}) {
  const projectRecords = new Map(projects.map((record) => [record.id, structuredClone(record)]));
  const assetRecords = new Map(assets.map((record) => [record.id, structuredClone(record)]));
  const versionRecords = new Map(versions.map((record) => [record.id, structuredClone(record)]));
  let nextId = 0;
  const service = createCreativeVersionService({
    projects: { getProject: async (id) => projectRecords.get(id) || null },
    assets: { getAsset: async (id) => assetRecords.get(id) || null },
    versions: {
      createVersion: async (record) => {
        if (versionRecords.has(record.id)) throw new Error("duplicate version");
        versionRecords.set(record.id, structuredClone(record));
        return structuredClone(record);
      },
      getVersion: async (id) => versionRecords.get(id) || null,
      listVersionsByProject: async (projectId) => [...versionRecords.values()].filter((record) => record.projectId === projectId).map((record) => structuredClone(record))
    },
    uuid: () => `id-${++nextId}`,
    now: () => 100 + nextId
  });
  return { service, projectRecords, assetRecords, versionRecords };
}

const project = { id: "creative-project-1", archived: false };
const asset = { id: "creative-asset-1", projectId: project.id, sha256: "a".repeat(64), size: 12, mimeType: "image/png" };

test("creates append-only versions with frozen asset identity and raw recipe text", async () => {
  const { service, versionRecords } = makeFixture({ projects: [project], assets: [asset] });
  const recipe = { prompt: "  keep exact text  ", steps: [{ type: "generation", taskId: "task-1" }] };
  const saved = await service.createVersion({ projectId: project.id, assetId: asset.id, recipeSnapshot: recipe, title: "初稿" });
  recipe.prompt = "changed";

  assert.equal(saved.id, "version-id-1");
  assert.equal(saved.projectId, project.id);
  assert.equal(saved.assetId, asset.id);
  assert.equal(saved.assetSha256, asset.sha256);
  assert.equal(saved.recipeSnapshot.prompt, "  keep exact text  ");
  assert.equal(Object.isFrozen(saved.recipeSnapshot), true);
  assert.equal(versionRecords.size, 1);
  assert.equal(typeof service.updateVersion, "undefined", "version service must not expose mutation");
});

test("creates two immutable branches from a prior version", async () => {
  const { service } = makeFixture({ projects: [project], assets: [asset] });
  const root = await service.createVersion({ projectId: project.id, assetId: asset.id, recipeSnapshot: { source: "import" } });
  const left = await service.createVersion({ projectId: project.id, assetId: asset.id, parentVersionId: root.id, recipeSnapshot: { prompt: "left" } });
  const right = await service.createVersion({ projectId: project.id, assetId: asset.id, parentVersionId: root.id, recipeSnapshot: { prompt: "right" } });
  const tree = await service.listVersionTree(project.id);

  assert.equal(tree.length, 1);
  assert.equal(tree[0].version.id, root.id);
  assert.deepEqual(tree[0].children.map(({ version }) => version.id), [left.id, right.id]);
});

test("stores version notes as immutable metadata", async () => {
  const { service } = makeFixture({ projects: [project], assets: [asset] });
  const saved = await service.createVersion({ projectId: project.id, assetId: asset.id,
    recipeSnapshot: { source: "branch" }, title: "方案 B", notes: "保留原始文字" });
  assert.equal(saved.notes, "保留原始文字");
  await assert.rejects(service.createVersion({ projectId: project.id, assetId: asset.id,
    recipeSnapshot: {}, notes: "x".repeat(4001) }), /备注/);
});

test("rejects missing or cross-project sources and parents", async () => {
  const otherProject = { id: "creative-project-2", archived: false };
  const otherAsset = { ...asset, id: "creative-asset-2", projectId: otherProject.id };
  const { service } = makeFixture({ projects: [project, otherProject], assets: [asset, otherAsset] });
  const root = await service.createVersion({ projectId: project.id, assetId: asset.id, recipeSnapshot: { source: "import" } });

  await assert.rejects(service.createVersion({ projectId: "creative-project-missing", assetId: asset.id, recipeSnapshot: {} }), /项目/);
  await assert.rejects(service.createVersion({ projectId: project.id, assetId: "creative-asset-missing", recipeSnapshot: {} }), /素材/);
  await assert.rejects(service.createVersion({ projectId: project.id, assetId: otherAsset.id, recipeSnapshot: {} }), /项目/);
  await assert.rejects(service.createVersion({ projectId: project.id, assetId: asset.id, parentVersionId: "version-missing", recipeSnapshot: {} }), /父版本/);
  await assert.rejects(service.createVersion({ projectId: project.id, assetId: asset.id, parentVersionId: root.id, recipeSnapshot: {}, sourceTask: { taskId: "" } }), /任务/);
});

test("rejects dangling parents and cycles when reading a version tree", async () => {
  const broken = [
    { id: "version-a", projectId: project.id, assetId: asset.id, assetSha256: asset.sha256, assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: "version-missing", recipeSnapshot: {}, createdAt: 1 },
    { id: "version-b", projectId: project.id, assetId: asset.id, assetSha256: asset.sha256, assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: "version-c", recipeSnapshot: {}, createdAt: 2 },
    { id: "version-c", projectId: project.id, assetId: asset.id, assetSha256: asset.sha256, assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: "version-b", recipeSnapshot: {}, createdAt: 3 }
  ];
  for (const record of broken) {
    const { service } = makeFixture({ projects: [project], assets: [asset], versions: [record] });
    await assert.rejects(service.listVersionTree(project.id), /父版本|循环/);
  }
});

test("rejects a version tree when current asset metadata no longer matches its frozen checksum", async () => {
  const version = {
    id: "version-frozen", projectId: project.id, assetId: asset.id, assetSha256: asset.sha256,
    assetSize: asset.size, assetMimeType: asset.mimeType, parentVersionId: null, recipeSnapshot: {}, createdAt: 1
  };
  const { service, assetRecords } = makeFixture({ projects: [project], assets: [asset], versions: [version] });
  assetRecords.set(asset.id, { ...asset, sha256: "b".repeat(64) });
  await assert.rejects(service.listVersionTree(project.id), /摘要|版本素材/);
});
