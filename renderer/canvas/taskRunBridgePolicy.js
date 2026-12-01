(function installTaskRunBridgePolicy(global) {
  async function sendRunTask(message) {
    let send;
    if (global.chrome?.runtime?.id && typeof global.chrome.runtime.sendMessage === "function") {
      send = () => global.chrome.runtime.sendMessage(message);
    } else if (typeof global.jsbDesktop?.sendRuntimeMessage === "function") {
      send = () => global.jsbDesktop.sendRuntimeMessage(message);
    } else {
      return { accepted: false, error: "桌面后台通信未连接，请关闭并重新打开软件后重试" };
    }

    try {
      const response = await send();
      if (response?.accepted === true) return response;
      return { accepted: false, error: response?.error || "桌面后台未确认接收任务" };
    } catch (error) {
      return { accepted: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  const api = { sendRunTask };
  global.__jsbTaskRunBridgePolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
