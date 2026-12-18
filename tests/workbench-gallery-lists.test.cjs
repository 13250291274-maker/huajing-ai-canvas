const test = require("node:test");
const assert = require("node:assert/strict");
const { createGalleryLists, selectionReferences } = require("../renderer/canvas/workbench/domain/galleryLists.mjs");
const { resolveGalleryList, collectGalleryMatches } = require("../renderer/canvas/workbench/services/gallerySelection.mjs");

function memory() {
  const data = new Map();
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key)
  };
}
const project = id => ({ origin: "project-result", projectId: "p", resultId: id, assetId: "a-" + id });
const star = { origin: "favorite", id: "f1", assetId: "f1" };

test("named lists preserve order across sessions without storing prompts, blobs or display metadata", () => {
  const storage = memory();
  const a = createGalleryLists("p", storage);
  a.save("  第一组 ", [{ ...star, sourceRefs: [{ prompt: "private" }] }, { ...project("1"), title: "private", blob: new Blob() }]);
  a.save("第二组", [project("2")]);
  assert.deepEqual(createGalleryLists("p", storage).read(), [
    { name: "第二组", refs: [project("2")] },
    { name: "第一组", refs: [star, project("1")] }
  ]);
  assert.deepEqual(createGalleryLists("other", storage).read(), []);
  assert.throws(() => a.save("第一组", [star]), /已存在/);
  a.remove(a.read()[0]);
  a.remove(a.read()[0]);
  assert.equal(storage.data.size, 0);
});

test("list writes are bounded and reject foreign or duplicate identities", () => {
  const a = createGalleryLists("p", memory());
  for (const name of ["  ", "x".repeat(41)]) assert.throws(() => a.save(name, [star]), /名称/);
  for (const refs of [[], [star, star], [{ ...project("1"), projectId: "b" }], [null],
    [{ ...star, assetId: "" }], Array(1001).fill(star)]) assert.throws(() => a.save("bad", refs));
  for (let n = 0; n < 20; n++) a.save(String(n), [star]);
  assert.throws(() => a.save("full", [star]), /20/);
});

test("failed writes and unreadable data do not overwrite previous lists", () => {
  const storage = memory();
  const a = createGalleryLists("p", storage);
  const old = a.save("一", [star]);
  storage.setItem = () => { throw new Error("quota"); };
  assert.throws(() => a.save("二", [star]), /写入失败/);
  assert.deepEqual(a.read(), old);
  const key = [...storage.data.keys()][0];
  storage.data.set(key, "{");
  assert.throws(() => a.save("二", [star]), /暂停写入/);
  assert.equal(storage.data.get(key), "{");
  storage.getItem = () => { throw new Error("blocked"); };
  assert.throws(() => a.read(), /无法读取/);
});

test("deleting a stale snapshot cannot delete a newer list of the same name", () => {
  const a = createGalleryLists("p", memory());
  const [old] = a.save("一", [star]);
  a.remove(old);
  a.save("一", [project("2")]);
  assert.throws(() => a.remove(old), /变更/);
  assert.deepEqual(a.read()[0].refs, [project("2")]);
});

test("restore uses fresh metadata and skips removed, replaced, text and mismatched records", async () => {
  const refs = [project("1"), star, ...["2", "3", "4", "5", "6"].map(project)];
  const service = {
    getProjectResultMetadataByIds: async ids => {
      assert.deepEqual(ids, ["1", "2", "3", "4", "5", "6"].map(resultId => ({ projectId: "p", resultId })));
      return [{ ...project("1"), type: "image", title: "new" }, null,
        { ...project("3"), type: "image", assetId: "changed" }, { ...project("4"), type: "text" },
        { ...project("5"), type: "image", resultId: "wrong" }, { ...project("6"), type: "image", missing: true }];
    },
    getFavoriteMetadataByIds: async ids => {
      assert.deepEqual(ids, ["f1"]);
      return [{ ...star, mimeType: "image/png", savedAt: 100, sourceRefs: [{ projectId: "another" }] }];
    }
  };
  const { items, skipped } = await resolveGalleryList(service, "p", refs);
  assert.equal(skipped, 5);
  assert.equal(items[0].title, "new");
  assert.equal(items[1].date, 100);
  assert.equal(items[1].projectId, "another");
  assert.deepEqual(selectionReferences("p", items), refs.slice(0, 2));
  await assert.rejects(resolveGalleryList(service, "other", refs), /其他画布/);
  await assert.rejects(resolveGalleryList({ getFavoriteMetadataByIds: async () => [] }, "p", [star]), /索引/);
});

test("cross-page selection uses the applied filters, scopes only results and preserves catalog order", async () => {
  const calls = [];
  const query = { searchText: "晨光", batchTag: "批次:春季", dateFrom: 12 };
  const context = { currentProjectId: "p", galleryQuery: query, galleryResultOffset: 50 };
  const service = {
    listProjectResults: async args => { calls.push(args); return { items: [project("2"), project("1")], total: 2 }; },
    listFavorites: async args => { calls.push(args); return { items: [star], total: 1 }; }
  };
  const payload = { filter: "all", resultCount: 2, favoriteCount: 1 };
  assert.deepEqual((await collectGalleryMatches(service, context, payload)).items, [project("2"), project("1"), star]);
  const base = { ...query, offset: 0, limit: 500 };
  assert.deepEqual(calls, [{ ...base, projectId: "p" }, base]);
  assert.deepEqual((await collectGalleryMatches(service, context, { ...payload, filter: "favorites" })).items, [star]);
  assert.equal(calls.length, 3);
  await assert.rejects(collectGalleryMatches(service, context, { ...payload, resultCount: 500 }), /500/);
  assert.equal(calls.length, 3);
  await assert.rejects(collectGalleryMatches(service, context, { ...payload, resultCount: 1 }), /变化/);
});
