const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const preloadPath = path.join(__dirname, "..", "src", "preload-canvas.js");
const preloadSource = fs.readFileSync(preloadPath, "utf8");
const canvasBridgePath = path.join(__dirname, "..", "renderer", "canvas", "desktop-canvas.js");
// desktop-canvas.js 现在从 desktopShared.js 取共用工具；vm 不支持 import，
// 这里把共享模块内联进去（顺带去掉 export 关键字）。
const desktopSharedSource = fs.readFileSync(
  path.join(__dirname, "..", "renderer", "canvas", "desktopShared.js"),
  "utf8"
).replace(/export function /g, "function ");
const canvasBridgeSource = fs.readFileSync(canvasBridgePath, "utf8")
  .replace(/import \{[^}]*\} from "\.\/desktopShared\.js";/g, desktopSharedSource)
  .replace(
    "export function installDesktopCanvas",
    "function installDesktopCanvas"
  );

test("waits for the canvas task-result listener before replying through preload", async () => {
  const preloadListeners = new Map();
  const responses = [];
  let exposedBridge;
  const ipcRenderer = {
    on(channel, listener) { preloadListeners.set(channel, listener); },
    send(channel, payload) { responses.push({ channel, payload }); },
    invoke: async () => undefined
  };
  const contextBridge = {
    exposeInMainWorld(_name, bridge) { exposedBridge = bridge; }
  };
  vm.runInNewContext(preloadSource, {
    require: (name) => {
      assert.equal(name, "electron");
      return { contextBridge, ipcRenderer };
    },
    console
  }, { filename: preloadPath });

  const canvasContext = { module: { exports: {} }, setTimeout, console };
  vm.runInNewContext(`${canvasBridgeSource}\nmodule.exports = { installDesktopCanvas };`, canvasContext, { filename: canvasBridgePath });
  canvasContext.module.exports.installDesktopCanvas(exposedBridge);
  canvasContext.chrome.runtime.onMessage.addListener((message) => message?.type === "TASK_RESULT"
    ? Promise.resolve({ canvasQueued: true })
    : false);

  preloadListeners.get("jsb:runtime:canvas-message")({}, {
    requestId: "canvas-result-1",
    message: { type: "TASK_RESULT" },
    sender: { id: "jsb-desktop" }
  });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.deepEqual(JSON.parse(JSON.stringify(responses)), [{
    channel: "jsb:runtime:response",
    payload: { requestId: "canvas-result-1", response: { canvasQueued: true } }
  }]);
});
