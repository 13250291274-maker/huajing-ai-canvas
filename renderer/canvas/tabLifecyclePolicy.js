(function installTabLifecyclePolicy(global) {
  "use strict";

  function waitForTabReady({ tabId, timeoutMs = 30_000, tabsApi }) {
    return new Promise((resolve) => {
      let settled = false;
      let timer;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        global.clearTimeout(timer);
        tabsApi.onUpdated.removeListener(onUpdated);
        tabsApi.onRemoved.removeListener(onRemoved);
        resolve(result);
      };
      const onUpdated = (changedTabId, changeInfo) => {
        if (changedTabId !== tabId) return;
        if (changeInfo?.status === "complete") finish({ ready: true, reason: "ready" });
        else if (changeInfo?.status === "error") finish({ ready: false, reason: "injection_failed" });
      };
      const onRemoved = (removedTabId) => {
        if (removedTabId === tabId) finish({ ready: false, reason: "tab_closed" });
      };

      timer = global.setTimeout(() => finish({ ready: false, reason: "timeout" }), Math.max(1, Number(timeoutMs) || 30_000));
      tabsApi.onUpdated.addListener(onUpdated);
      tabsApi.onRemoved.addListener(onRemoved);
      Promise.resolve(tabsApi.get(tabId)).then((tab) => {
        if (tab?.status === "complete") finish({ ready: true, reason: "ready" });
        else if (tab?.status === "error") finish({ ready: false, reason: "injection_failed" });
      }).catch(() => finish({ ready: false, reason: "tab_closed" }));
    });
  }

  global.__jsbTabLifecyclePolicy = { waitForTabReady };
  if (typeof module === "object" && module.exports) module.exports = global.__jsbTabLifecyclePolicy;
})(typeof globalThis !== "undefined" ? globalThis : this);
