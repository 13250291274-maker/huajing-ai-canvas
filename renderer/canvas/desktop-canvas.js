import { createEvent, createDownloadBridge } from "./desktopShared.js";

function installRuntimeMessageReceiver(bridge, listeners) {
  bridge.onRuntimeMessage((message, sender, sendResponse) => {
    let expectsResponse = false;
    for (const listener of [...listeners]) {
      try {
        const result = listener(message, sender, sendResponse);
        if (result === true) expectsResponse = true;
        if (result && typeof result.then === "function") {
          expectsResponse = true;
          result.then(sendResponse, () => sendResponse(undefined));
        }
      } catch (error) {
        console.error("JSB desktop message listener failed:", error);
      }
    }
    return expectsResponse;
  });
}

export function installDesktopCanvas(bridge) {
  const messageListeners = new Set();
  const storageChanged = createEvent();
  installRuntimeMessageReceiver(bridge, messageListeners);
  bridge.onStorageChanged((changes, areaName) => storageChanged.emit(changes, areaName));
  const area = (name) => ({
    get: (keys) => bridge.storageGet(name, keys),
    set: (values) => bridge.storageSet(name, values),
    remove: (keys) => bridge.storageRemove(name, keys),
    clear: () => bridge.storageRemove(name, null)
  });
  // blob: URL 只有渲染进程能读，先转成字节再交给主进程落盘。
  const download = createDownloadBridge(bridge, "读取画布备份失败");

  globalThis.chrome = {
    runtime: {
      id: "jsb-desktop",
      onMessage: {
        addListener: (listener) => messageListeners.add(listener),
        removeListener: (listener) => messageListeners.delete(listener),
        hasListener: (listener) => messageListeners.has(listener)
      },
      sendMessage: (message, callback) => {
        const result = bridge.sendRuntimeMessage(message);
        if (typeof callback === "function") result.then(callback, () => callback(undefined));
        return result;
      },
      getURL: (resourcePath) => `jsb://canvas/${String(resourcePath || "").replace(/^\/+/, "")}`
    },
    storage: {
      local: area("local"),
      session: area("session"),
      onChanged: {
        addListener: (listener) => storageChanged.addListener(listener),
        removeListener: (listener) => storageChanged.removeListener(listener),
        hasListener: (listener) => storageChanged.hasListener(listener)
      }
    },
    downloads: { download }
  };
}
