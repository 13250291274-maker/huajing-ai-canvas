import { createEvent, createDownloadBridge } from "./desktopShared.js";

function createMessageEvent(bridge, channel) {
  const event = createEvent();
  bridge.onMessage(channel, (message, sender, sendResponse) => {
    let expectsResponse = false;
    for (const listener of [...event.listeners || []]) {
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
  return event;
}

export function createDesktopChrome(bridge) {
  const runtimeOnMessage = createMessageEvent(bridge, "background");
  const storageOnChanged = createEvent();
  const alarmsOnAlarm = createEvent();
  const tabsOnRemoved = createEvent();
  const tabsOnUpdated = createEvent();
  const notificationsOnClicked = createEvent();
  const contextMenusOnClicked = createEvent();
  const actionOnClicked = createEvent();
  bridge.onMessage("alarm", (alarm) => alarmsOnAlarm.emit(alarm));
  bridge.onMessage("tab-removed", (tabId, info) => tabsOnRemoved.emit(tabId, info));
  bridge.onMessage("tab-updated", (tabId, changeInfo, tab) => tabsOnUpdated.emit(tabId, changeInfo, tab));
  bridge.onMessage("notification-clicked", (id) => notificationsOnClicked.emit(id));
  bridge.onMessage("context-menu-clicked", (info) => contextMenusOnClicked.emit(info));
  bridge.onMessage("storage-changed", (changes, areaName) => storageOnChanged.emit(changes, areaName));
  // blob: URL 只有渲染进程能读，先转成字节再交给主进程落盘。
  const download = createDownloadBridge(bridge, "读取后台导出文件失败");

  return {
    runtime: {
      id: "jsb-desktop",
      onMessage: runtimeOnMessage,
      onStartup: createEvent(),
      onInstalled: createEvent(),
      sendMessage: (message) => bridge.sendRuntimeMessage(message),
      getURL: (resourcePath) => `jsb://canvas/${String(resourcePath || "").replace(/^\/+/, "")}`
    },
    storage: {
      local: {
        get: (keys) => bridge.storageGet("local", keys),
        set: (values) => bridge.storageSet("local", values),
        remove: (keys) => bridge.storageRemove("local", keys),
        clear: () => bridge.storageRemove("local", null)
      },
      session: {
        get: (keys) => bridge.storageGet("session", keys),
        set: (values) => bridge.storageSet("session", values),
        remove: (keys) => bridge.storageRemove("session", keys),
        clear: () => bridge.storageRemove("session", null)
      },
      onChanged: storageOnChanged
    },
    tabs: {
      create: (properties) => bridge.tabCall("create", properties),
      get: (id) => bridge.tabCall("get", id),
      query: (query) => bridge.tabCall("query", query),
      update: (id, properties) => bridge.tabCall("update", id, properties),
      reload: (id) => bridge.tabCall("reload", id),
      remove: (ids) => bridge.tabCall("remove", ids),
      sendMessage: (id, message) => bridge.tabCall("sendMessage", id, message),
      group: (properties) => bridge.tabCall("group", properties),
      onRemoved: tabsOnRemoved,
      onUpdated: tabsOnUpdated
    },
    tabGroups: {
      query: (query) => bridge.tabCall("groupQuery", query),
      update: (id, properties) => bridge.tabCall("groupUpdate", id, properties)
    },
    scripting: {
      executeScript: (details) => bridge.tabCall("executeScript", details)
    },
    alarms: {
      create: (name, info) => bridge.alarmCall("create", name, info),
      clear: (name) => bridge.alarmCall("clear", name),
      onAlarm: alarmsOnAlarm
    },
    downloads: {
      download
    },
    notifications: {
      create: (id, options) => bridge.notify("create", id, options),
      clear: (id) => bridge.notify("clear", id),
      onClicked: notificationsOnClicked
    },
    contextMenus: {
      create: (options, callback) => bridge.contextMenu("create", options).then((value) => callback?.(value)),
      removeAll: (callback) => bridge.contextMenu("removeAll").then(() => callback?.()),
      onClicked: contextMenusOnClicked
    },
    action: { onClicked: actionOnClicked }
  };
}
