"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadLists() {
  const url = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/galleryLists.mjs")).href;
  return import(url);
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

function makeResult(projectId, n) {
  return { origin: "project-result", projectId, resultId: `res-${n}`, assetId: `asset-${n}`, title: `主图 ${n}` };
}

test("gallery lists support in-place update and stale-snapshot protection", async () => {
  const { createGalleryLists } = await loadLists();
  const storage = memoryStorage();
  const lists = createGalleryLists("p1", storage);

  const saved = lists.save("主图初选", [makeResult("p1", 1), makeResult("p1", 2)]);
  const firstRow = saved[0];
  const updated = lists.update(firstRow, [makeResult("p1", 3), makeResult("p1", 1)]);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].name, "主图初选");
  assert.deepEqual(updated[0].refs.map((r) => r.resultId), ["res-3", "res-1"]);

  // Stale snapshot must be rejected
  assert.throws(() => lists.update(firstRow, [makeResult("p1", 2)]), /清单已变更/);
});

test("gallery lists support in-place rename with duplicate and stale validation", async () => {
  const { createGalleryLists } = await loadLists();
  const storage = memoryStorage();
  const lists = createGalleryLists("p1", storage);

  lists.save("方案A", [makeResult("p1", 1)]);
  const rows = lists.save("方案B", [makeResult("p1", 2)]);
  const rowB = rows[0];

  assert.throws(() => lists.rename(rowB, "方案B"), /相同/);
  assert.throws(() => lists.rename(rowB, "方案A"), /已存在/);

  const renamed = lists.rename(rowB, "定稿候选");
  assert.equal(renamed[0].name, "定稿候选");
  assert.deepEqual(renamed[0].refs.map((r) => r.resultId), ["res-2"]);
  assert.throws(() => lists.rename(rowB, "另一个名字"), /清单已变更/);
});

test("gallery lists serialize, validate, and import portable JSON with project isolation and auto-rename", async () => {
  const {
    createGalleryLists,
    serializeGalleryList,
    parseGalleryListImport,
    LIST_EXPORT_FORMAT,
    LIST_EXPORT_VERSION,
  } = await loadLists();
  const storage = memoryStorage();
  const lists = createGalleryLists("p1", storage);

  const saved = lists.save("双十一主图", [makeResult("p1", 1), { origin: "favorite", id: "fav-9", assetId: "asset-9" }]);
  const json = serializeGalleryList("p1", saved[0]);
  const parsedRaw = JSON.parse(json);
  assert.equal(parsedRaw.format, LIST_EXPORT_FORMAT);
  assert.equal(parsedRaw.version, LIST_EXPORT_VERSION);
  assert.equal(parsedRaw.projectId, "p1");
  assert.equal(parsedRaw.name, "双十一主图");
  assert.equal(parsedRaw.refs.length, 2);
  assert.equal("title" in parsedRaw.refs[0], false);

  // Reject wrong projectId, malformed JSON, and bad format
  assert.throws(() => parseGalleryListImport(json, "p2"), /其他画布/);
  assert.throws(() => parseGalleryListImport("{bad", "p1"), /JSON/);
  assert.throws(() => parseGalleryListImport(JSON.stringify({ format: "other", version: 1 }), "p1"), /不支持/);

  // Auto-rename on collision without overwriting existing list
  const res1 = lists.importList(json);
  assert.equal(res1.renamed, true);
  assert.equal(res1.importedName, "双十一主图 (导入)");
  assert.equal(res1.rows.length, 2);

  // Second collision appends numeric suffix
  const res2 = lists.importList(json);
  assert.equal(res2.renamed, true);
  assert.equal(res2.importedName, "双十一主图 (2)");
  assert.equal(res2.rows.length, 3);

  // Explicit autoRename: false throws on collision
  assert.throws(() => lists.importList(json, { autoRename: false }), /已存在/);
});
