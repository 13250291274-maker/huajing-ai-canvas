/**
 * 画布页与后台页的桌面桥接共用工具（ES module）。
 *
 * 背景：desktop-chrome.js 与 desktop-canvas.js 各自定义了一份逐字相同的
 * createEvent，以及一份只在报错文案上有差异的下载桥接逻辑。
 * 这里收敛成唯一实现，两处按需取用。
 */

/**
 * 轻量事件总线，语义与 Chrome 扩展的 Event 对象保持一致。
 * 单个监听器抛错不会影响其余监听器。
 * @returns {{addListener: Function, removeListener: Function, hasListener: Function, emit: Function, listeners: Set}}
 */
export function createEvent() {
  const listeners = new Set();
  const event = {
    addListener(listener) { if (typeof listener === "function") listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
    hasListener(listener) { return listeners.has(listener); },
    emit(...args) {
      for (const listener of [...listeners]) {
        try { listener(...args); } catch (error) { console.error("JSB desktop event failed:", error); }
      }
    }
  };
  Object.defineProperty(event, "listeners", { value: listeners });
  return event;
}

/**
 * 创建下载桥接。
 * 画布/后台导出的都是 blob: URL，渲染进程里先把 Blob 转成字节再交给主进程落盘
 * （主进程无法读取渲染进程的 blob URL）。
 * @param {object} bridge 预加载暴露的桥接对象
 * @param {string} readErrorMessage blob 读取失败时的提示
 */
export function createDownloadBridge(bridge, readErrorMessage) {
  return async (options) => {
    if (typeof options?.url === "string" && options.url.startsWith("blob:")) {
      const response = await fetch(options.url);
      if (!response.ok) throw new Error(readErrorMessage);
      const blob = await response.blob();
      return bridge.download({ ...options, url: "", bytes: await blob.arrayBuffer() });
    }
    return bridge.download(options);
  };
}
