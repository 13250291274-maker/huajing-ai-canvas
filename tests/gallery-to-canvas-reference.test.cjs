const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
function loadScript(relPath, exportKey) {
  const code = fs.readFileSync(path.join(root, relPath), "utf8");
  const ctx = { structuredClone };
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInNewContext(code, ctx, { filename: relPath });
  return ctx[exportKey];
}

test("galleryPanel.mjs exposes send-gallery-to-canvas in card, viewer, and selection bar", () => {
  const gallerySource = fs.readFileSync(path.join(root, "renderer", "canvas", "workbench", "ui", "galleryPanel.mjs"), "utf8");
  const matches = gallerySource.match(/send-gallery-to-canvas/g) || [];
  assert.ok(matches.length >= 5, "send-gallery-to-canvas must be wired in card, lightbox viewer, and selection bar");
  assert.match(gallerySource, /send-gallery-selection-to-canvas/);
});

test("bootstrap.mjs handles send-gallery-to-canvas via __jsbCanvasReferenceBridge", () => {
  const bootstrap = fs.readFileSync(path.join(root, "renderer", "canvas", "workbench", "bootstrap.mjs"), "utf8");
  assert.match(bootstrap, /action === "send-gallery-to-canvas"/);
  assert.match(bootstrap, /__jsbCanvasReferenceBridge/);
  assert.match(bootstrap, /sendReferenceImagesToNewTask/);
  assert.match(bootstrap, /shell\.close\(\)/);
});

test("canvas bundle registers __jsbCanvasReferenceBridge without altering __jsbCanvasWorkbenchBridge", () => {
  const bundle = fs.readFileSync(path.join(root, "renderer", "canvas", "assets", "index-DW_kZ87Q.js"), "utf8");
  assert.match(bundle, /globalThis\.__jsbCanvasReferenceBridge=refBridge/);
  assert.match(bundle, /sendReferenceImagesToNewTask\(items\)/);
  assert.match(bundle, /cloneTaskForRerun\(taskId\)/);
  assert.match(bundle, /addConnectedTaskFromSelection/);

  const bridgePolicy = loadScript("renderer/canvas/canvasWorkbenchBridgePolicy.js", "__jsbCanvasWorkbenchBridgePolicy");
  const fakeBridge = bridgePolicy.createWorkbenchBridge({
    getState: () => ({ project: null }),
    readProject: async () => null,
    listProjects: async () => [],
    createProject: async () => {},
    openProject: async () => false,
    refreshCurrentProject: async () => false,
    canRefreshCurrentProject: () => false,
    writeTracker: bridgePolicy.createWriteTracker()
  });
  assert.equal(fakeBridge.capabilities().writeCurrentProject, false);
  assert.equal("writeCurrentProject" in fakeBridge, false);
});
