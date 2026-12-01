const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "assetLifecyclePolicy.js");
const source = fs.readFileSync(sourcePath, "utf8");
const canvasHtml = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "index.html"), "utf8");
const canvasBundle = fs.readFileSync(path.join(__dirname, "..", "renderer", "canvas", "assets", "index-DW_kZ87Q.js"), "utf8");
const policyModule = { exports: {} };
const commonJsContext = { module: policyModule };
commonJsContext.globalThis = commonJsContext;
vm.runInNewContext(source, commonJsContext, { filename: sourcePath });
const policy = policyModule.exports;

test("collects asset IDs from multiple graphs and undoable deletion history", () => {
  const ids = policy.collectReferencedAssetIds(
    [
      { nodes: [
        { kind: "image", assetId: "asset-image" },
        { kind: "result", assetId: "asset-shared" },
        { kind: "text" }
      ] },
      { graph: { nodes: [{ kind: "file", assetId: "asset-file" }] } }
    ],
    [
      { projectId: "project-1", nodes: [{ kind: "image", assetId: "asset-undo" }] }
    ]
  );

  assert.deepEqual([...ids].sort(), ["asset-file", "asset-image", "asset-shared", "asset-undo"]);
});

test("remaps every imported asset ID to a fresh non-conflicting ID", () => {
  let next = 0;
  const mapping = policy.remapImportedAssetIds(
    ["asset-old-1", "asset-old-2"],
    new Set(["asset-generated-1"]),
    () => `asset-generated-${++next}`
  );

  assert.deepEqual([...mapping.keys()], ["asset-old-1", "asset-old-2"]);
  assert.deepEqual([...mapping.values()], ["asset-generated-2", "asset-generated-3"]);
  assert.equal(new Set(mapping.values()).size, 2);
});

test("accepts the exact byte limit and rejects oversized, negative, and non-finite values", () => {
  assert.equal(policy.isByteSizeWithinLimit(20, 20), true);
  assert.equal(policy.isByteSizeWithinLimit(21, 20), false);
  assert.equal(policy.isByteSizeWithinLimit(-1, 20), false);
  assert.equal(policy.isByteSizeWithinLimit(Number.NaN, 20), false);
  assert.equal(policy.isByteSizeWithinLimit(Number.POSITIVE_INFINITY, 20), false);
  assert.equal(policy.isByteSizeWithinLimit(20, Number.POSITIVE_INFINITY), false);
});

test("finds orphan assets only after shared project and undo references are excluded", () => {
  const orphanIds = policy.findOrphanAssetIds(
    [
      { graph: { nodes: [{ assetId: "shared" }, { assetId: "project-1" }] } },
      { graph: { nodes: [{ assetId: "shared" }, { assetId: "project-2" }] } }
    ],
    [{ nodes: [{ assetId: "undo-only" }] }],
    ["shared", "project-1", "project-2", "undo-only", "orphan"]
  );

  assert.deepEqual([...orphanIds], ["orphan"]);
});

test("finds replaced blob URLs while retaining URLs still used by the next UI", () => {
  const unused = policy.findUnusedObjectUrls(
    { old: "blob:old", shared: "blob:shared", remote: "https://example.test/image" },
    { current: "blob:new", shared: "blob:shared" }
  );

  assert.deepEqual([...unused], ["blob:old"]);
});

test("publishes the same API for browser globals and CommonJS", () => {
  const context = {};
  vm.runInNewContext(source, context, { filename: sourcePath });
  assert.equal(typeof context.__jsbAssetLifecyclePolicy.collectReferencedAssetIds, "function");
  assert.equal(typeof context.__jsbAssetLifecyclePolicy.remapImportedAssetIds, "function");
  assert.equal(typeof context.__jsbAssetLifecyclePolicy.isByteSizeWithinLimit, "function");
  assert.deepEqual(Object.keys(policy).sort(), Object.keys(context.__jsbAssetLifecyclePolicy).sort());
});

test("loads the asset lifecycle policy before the canvas bundle", () => {
  const policyScript = canvasHtml.indexOf('<script src="./assetLifecyclePolicy.js"></script>');
  const bundleScript = canvasHtml.indexOf('<script type="module" src="./workbench/coreWriteGateEntry.mjs"></script>');

  assert.ok(policyScript >= 0, "index.html must load assetLifecyclePolicy.js");
  assert.ok(bundleScript > policyScript, "asset lifecycle policy must load before the gated canvas entry");
});

test("imports assets and the project in one transaction after validation", () => {
  const start = canvasBundle.indexOf("importProject:async");
  const end = canvasBundle.indexOf(",backupProject:async", start);
  assert.ok(start >= 0 && end > start, "canvas bundle must contain importProject");
  const body = canvasBundle.slice(start, end);

  assert.match(body, /Array\.isArray\([^)]*nodes/);
  assert.match(body, /Array\.isArray\([^)]*edges/);
  assert.ok(body.includes("__jsbAssetLifecyclePolicy") && body.includes("isByteSizeWithinLimit"));
  assert.match(body, /__jsbAssetLifecyclePolicy\.remapImportedAssetIds/);
  assert.match(body, /Object\.entries\(assets\)/);
  assert.match(body, /database\.transaction\("rw",Nt\.database\.projects,Nt\.database\.assets/);
  assert.match(body, /database\.assets\.add\(/);
  assert.match(body, /database\.projects\.add\(/);
  assert.match(body, /assetIdMap\.get\(/);
  assert.equal(body.includes("newId("), false, "imports must use an ID helper defined in the bundle");
  assert.match(body, /Hr\("asset"\)/);
  assert.match(body, /Hr\("project"\)/);
  assert.equal(body.includes("database.assets.put("), false, "imports must not write assets outside the atomic transaction");
  assert.ok(body.indexOf("isByteSizeWithinLimit") < body.indexOf("atob("), "size checks must precede base64 decoding");
});

test("cleans orphan assets transactionally without deleting undoable node assets", () => {
  assert.match(canvasBundle, /async function cleanupOrphanAssets/);
  assert.match(canvasBundle, /__jsbAssetLifecyclePolicy\?\.findOrphanAssetIds/);
  assert.match(canvasBundle, /database\.assets\.toCollection\(\)\.primaryKeys\(\)/);
  assert.match(canvasBundle, /database\.assets\.bulkDelete\(/);
  assert.ok((canvasBundle.match(/cleanupOrphanAssets\(\[\]\)/g) || []).length >= 4);

  const deleteProjectStart = canvasBundle.indexOf("async deleteProject(s)");
  const deleteProjectEnd = canvasBundle.indexOf("async saveAsset", deleteProjectStart);
  assert.ok(deleteProjectStart >= 0 && deleteProjectEnd > deleteProjectStart);
  const deleteProjectBody = canvasBundle.slice(deleteProjectStart, deleteProjectEnd);
  assert.equal(deleteProjectBody.includes("database.assets.bulkDelete"), false);

  const deleteNodesStart = canvasBundle.indexOf("deleteSelectedNodes:async");
  const undoStart = canvasBundle.indexOf(",undoLastDelete:async", deleteNodesStart);
  assert.ok(deleteNodesStart >= 0 && undoStart > deleteNodesStart);
  assert.equal(canvasBundle.slice(deleteNodesStart, undoStart).includes("cleanupOrphanAssets"), false);
});

test("reuses and tracks canvas URLs, then releases only URLs replaced in UI state", () => {
  assert.match(canvasBundle, /function releaseReplacedObjectUrls/);
  assert.match(canvasBundle, /__jsbAssetLifecyclePolicy\?\.findUnusedObjectUrls/);
  assert.match(canvasBundle, /__jsbMediaPipeline\?\.trackObjectUrl/);
  assert.match(canvasBundle, /__jsbMediaPipeline\?\.releaseObjectUrl/);
  assert.match(canvasBundle, /Zu\(U,previousAssetUrls,newlyCreatedObjectUrls\)/);
  assert.match(canvasBundle, /pasteImage:async[\s\S]{0,500}__jsbMediaPipeline\?\.trackObjectUrl/);

  const zuStart = canvasBundle.indexOf("async function Zu");
  const zuEnd = canvasBundle.indexOf("const R0=", zuStart);
  assert.ok(zuStart >= 0 && zuEnd > zuStart);
  const zuBody = canvasBundle.slice(zuStart, zuEnd);
  assert.match(zuBody, /s\[y\.assetId\]/);
  assert.match(zuBody, /trackObjectUrl/);

  const storeStart = canvasBundle.indexOf("const R0=");
  const storeBody = canvasBundle.slice(storeStart);
  assert.ok((storeBody.match(/releaseReplacedObjectUrls\(/g) || []).length >= 3);
});

test("does not clean orphan assets for stale project loads", () => {
  const openStart = canvasBundle.indexOf("openProject:async");
  const renameStart = canvasBundle.indexOf(",renameProject:async", openStart);
  assert.ok(openStart >= 0 && renameStart > openStart);
  const openBody = canvasBundle.slice(openStart, renameStart);
  const guardedLoad = openBody.indexOf("runGuardedProjectLoad(");
  const staleGuard = openBody.indexOf("shouldApply:()=>p===o");
  const cleanup = openBody.indexOf("cleanupOrphanAssets([])");
  const stateApply = openBody.indexOf("f({project,assetUrls,selectedNodeIds:[],deletionHistory:[]})");
  assert.ok(guardedLoad >= 0 && staleGuard > guardedLoad, "openProject must use the stale-load guard");
  assert.ok(stateApply > staleGuard && cleanup > stateApply, "openProject must apply only fresh state before orphan cleanup");
});

test("defers URL revocation until after the UI state replacement and cleans stale refresh URLs", () => {
  const releaseStart = canvasBundle.indexOf("function releaseReplacedObjectUrls");
  const cleanupStart = canvasBundle.indexOf("async function cleanupOrphanAssets", releaseStart);
  assert.ok(releaseStart >= 0 && cleanupStart > releaseStart);
  const releaseBody = canvasBundle.slice(releaseStart, cleanupStart);
  assert.match(releaseBody, /queueMicrotask|Promise\.resolve\(\)\.then/);

  const refreshStart = canvasBundle.indexOf("const refresh=()=>");
  const refreshEnd = canvasBundle.indexOf("const enqueueRefresh=", refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart);
  const refreshBody = canvasBundle.slice(refreshStart, refreshEnd);
  assert.match(refreshBody, /newlyCreatedObjectUrls/);
  assert.match(refreshBody, /releaseCreatedObjectUrls/);
});
