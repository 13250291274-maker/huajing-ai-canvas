const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "desktop-chrome.js");
// desktop-chrome.js 现在从 desktopShared.js 取共用工具；vm 不支持 import，
// 这里把共享模块内联进去（顺带去掉 export 关键字）。
const desktopSharedSource = fs.readFileSync(
  path.join(__dirname, "..", "renderer", "canvas", "desktopShared.js"),
  "utf8"
).replace(/export function /g, "function ");
const source = fs.readFileSync(sourcePath, "utf8")
  .replace(/import \{[^}]*\} from "\.\/desktopShared\.js";/g, desktopSharedSource)
  .replace(
    "export function createDesktopChrome",
    "function createDesktopChrome"
  );
const preloadPath = path.join(__dirname, "..", "src", "preload-canvas.js");
const preloadSource = fs.readFileSync(preloadPath, "utf8");

function createDesktopChrome() {
  const preloadListeners = new Map();
  const responses = [];
  let desktopBridge;
  const ipcRenderer = {
    on(channel, listener) { preloadListeners.set(channel, listener); },
    send(channel, payload) { responses.push({ channel, payload }); },
    invoke: async () => undefined
  };
  const contextBridge = {
    exposeInMainWorld(_name, value) { desktopBridge = value; }
  };
  vm.runInNewContext(preloadSource, {
    require: (name) => {
      assert.equal(name, "electron");
      return { contextBridge, ipcRenderer };
    },
    console
  }, { filename: preloadPath });

  const moduleContext = { module: { exports: {} }, console };
  vm.runInNewContext(`${source}\nmodule.exports = { createDesktopChrome };`, moduleContext, { filename: sourcePath });
  const chrome = moduleContext.module.exports.createDesktopChrome(desktopBridge);
  return { chrome, preloadListeners, responses };
}

test("forwards the preload message arguments and waits for async RUN_TASK acknowledgement", async () => {
  const { chrome, preloadListeners, responses } = createDesktopChrome();
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "RUN_TASK") return false;
    setTimeout(() => sendResponse({ accepted: true }), 0);
    return true;
  });

  preloadListeners.get("jsb:runtime:incoming")({}, {
    requestId: "request-1",
    message: { type: "RUN_TASK" },
    sender: { id: "jsb-desktop" }
  });
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.deepEqual(JSON.parse(JSON.stringify(responses)), [{
    channel: "jsb:runtime:response",
    payload: { requestId: "request-1", response: { accepted: true } }
  }]);
});

test("recognizes the top-level desktop canvas as a workbench database caller", () => {
  const { chrome } = createDesktopChrome();
  const background = fs.readFileSync(path.join(path.dirname(sourcePath), "background.js"), "utf8");
  const predicate = background.match(/function isTrustedWorkbenchDbReader\(sender\) \{[\s\S]*?\n\}/)?.[0];
  const accepts = vm.runInNewContext(predicate + "\nisTrustedWorkbenchDbReader;", { chrome });
  const canvas = { id: chrome.runtime.id, frameId: 0, url: "jsb://canvas/index.html?project=sample" };
  assert.equal(accepts(canvas), true);
  assert.equal(accepts({ ...canvas, frameId: 1 }), false);
});
