(() => {
  "use strict";

  const bridge = globalThis.jsbDesktop;
  if (!bridge || typeof document === "undefined") return;

  function notify(message, type = "info") {
    globalThis.__jsbToast?.(message, { type, duration: 3000 });
  }

  async function importStableFileToCanvas(payload) {
    if (!payload || !payload.bytes) return;
    const canvas = document.querySelector(".canvas-app");
    if (!canvas) {
      bridge.ackWatchFolderFile?.({ filePath: payload.filePath, ok: false, error: "画布尚未就绪" });
      return;
    }
    try {
      const uint8 = payload.bytes instanceof Uint8Array ? payload.bytes : Uint8Array.from(payload.bytes);
      const file = new File([uint8], payload.fileName || "watch-image.png", {
        type: payload.mimeType || "image/png"
      });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
      canvas.dispatchEvent(paste);
      notify(`监听目录已自动导入：${file.name}`, "success");
      bridge.ackWatchFolderFile?.({ filePath: payload.filePath, ok: true });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      notify(`监听导入失败：${msg}`, "warning");
      bridge.ackWatchFolderFile?.({ filePath: payload.filePath, ok: false, error: msg });
    }
  }

  if (typeof bridge.onWatchFolderFile === "function") {
    bridge.onWatchFolderFile((payload) => {
      void importStableFileToCanvas(payload);
    });
  }

  globalThis.__jsbWatchFolderIngest = {
    importStableFileToCanvas,
    selectDirectory: () => bridge.selectWatchFolderDirectory?.(),
    getStatus: () => bridge.getWatchFolderStatus?.(),
    setConfig: (cfg) => bridge.setWatchFolderConfig?.(cfg)
  };
})();
