const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "canvasRefreshPolicy.js");
const source = fs.existsSync(sourcePath) ? fs.readFileSync(sourcePath, "utf8") : "";

function loadPolicy() {
  const context = {};
  vm.runInNewContext(source, context, { filename: "canvasRefreshPolicy.js" });
  assert.ok(context.__jsbCanvasRefreshPolicy, "canvas refresh policy must be loaded");
  return context.__jsbCanvasRefreshPolicy;
}

test("serializes canvas refreshes in the order persisted messages arrive", async () => {
  const policy = loadPolicy();
  const enqueue = policy.createRefreshQueue();
  const calls = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

  const first = enqueue(async () => {
    calls.push("first-start");
    await firstGate;
    calls.push("first-end");
  });
  const second = enqueue(async () => { calls.push("second"); });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, ["first-start"]);
  releaseFirst();
  await Promise.all([first, second]);

  assert.deepEqual(calls, ["first-start", "first-end", "second"]);
});

test("a failed refresh does not block later messages", async () => {
  const policy = loadPolicy();
  const enqueue = policy.createRefreshQueue();
  const calls = [];

  await assert.rejects(enqueue(async () => { throw new Error("refresh failed"); }));
  await enqueue(async () => { calls.push("second"); });

  assert.deepEqual(calls, ["second"]);
});

test("merges freshly loaded asset URLs without dropping earlier valid URLs", () => {
  const policy = loadPolicy();
  const merged = policy.mergeAssetUrls(
    { "asset-old": "blob:old", "asset-new": "blob:recovered" },
    { "asset-old": "blob:refreshed" }
  );

  assert.equal(merged["asset-old"], "blob:refreshed");
  assert.equal(merged["asset-new"], "blob:recovered");
});
