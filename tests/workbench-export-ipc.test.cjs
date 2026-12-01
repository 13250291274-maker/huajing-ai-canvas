const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const preloadSource = fs.readFileSync(path.join(root, "src", "preload-canvas.js"), "utf8");
const mainSource = fs.readFileSync(path.join(root, "src", "main.js"), "utf8");

function loadPreload() {
  const calls = [];
  const listeners = new Map();
  let bridge;
  const ipcRenderer = {
    invoke(channel, ...args) { calls.push({ channel, args }); return Promise.resolve({}); },
    on(channel, listener) { listeners.set(channel, listener); },
    removeListener(channel, listener) { if (listeners.get(channel) === listener) listeners.delete(channel); },
    send() {}
  };
  const context = {
    console,
    Map,
    Object,
    Promise,
    require(name) { assert.equal(name, "electron"); return { contextBridge: { exposeInMainWorld(_name, value) { bridge = value; } }, ipcRenderer }; }
  };
  vm.runInNewContext(preloadSource, context, { filename: "preload-canvas.js" });
  return { bridge, calls, listeners, ipcRenderer };
}

test("preload exposes only named export operations and a removable progress listener", async () => {
  const { bridge, calls, listeners } = loadPreload();
  const plan = { exportId: "export-1", valid: true };
  const chunk = new Uint8Array([1, 2, 3]);
  await bridge.beginWorkbenchExport(plan);
  await bridge.writeWorkbenchExportChunk("job-1", "asset-1", 0, chunk);
  await bridge.finishWorkbenchExportAsset("job-1", "asset-1");
  await bridge.finishWorkbenchExport("job-1");
  await bridge.cancelWorkbenchExport("job-1");

  assert.deepEqual(calls.map(({ channel }) => channel), [
    "jsb:workbench-export:begin",
    "jsb:workbench-export:chunk",
    "jsb:workbench-export:finish-asset",
    "jsb:workbench-export:finish",
    "jsb:workbench-export:cancel"
  ]);
  const onProgress = bridge.onWorkbenchExportProgress(() => {});
  assert.equal(typeof onProgress, "number");
  assert.equal(typeof bridge.removeWorkbenchExportProgress(onProgress), "boolean");
  assert.equal(listeners.has("jsb:workbench-export:progress"), true);
  assert.equal("writeFile" in bridge, false);
  assert.equal("readFile" in bridge, false);
});

test("main export IPC handlers are canvas-only and do not accept renderer paths", () => {
  const channels = ["begin", "chunk", "finish-asset", "finish", "cancel"];
  for (const suffix of channels) {
    const escaped = `jsb:workbench-export:${suffix}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const handler = mainSource.match(new RegExp(`handleChannel\\('${escaped}', \\(event[\\s\\S]*?\\n  \\}\\);`))?.[0];
    assert.ok(handler, `main registers ${suffix}`);
    assert.match(handler, /assertCanvasSender\(event\)/, `${suffix} checks the canvas sender`);
    assert.match(handler, /workbenchExportSink\./, `${suffix} uses the restricted export sink`);
    assert.doesNotMatch(handler, /options\.path|filePath|sourcePath/, `${suffix} does not accept renderer paths`);
  }
  assert.match(mainSource, /workbenchExportSink\.cancelForSender\(createdWebContents\)/, "window close cancels that window's exports");
});
