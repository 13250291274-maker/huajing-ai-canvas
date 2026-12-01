(function (global) {
  "use strict";

  function createRefreshQueue() {
    let tail = Promise.resolve();

    return function enqueue(work) {
      const queuedAt = Date.now();
      const next = tail.catch(() => {}).then(async () => {
        const startedAt = Date.now();
        if (work.canvasAckOnQueue === true) global.__jsbCanvasRefreshQueueContext = null;
        try {
          const result = await work();
          if (work.canvasAckOnQueue === true) {
            global.__jsbResultAssetRecoveryPolicy?.recordRefreshDiagnostic?.("refresh-completed", {
              ...(global.__jsbCanvasRefreshQueueContext || {}),
              queueWaitMs: Math.max(0, startedAt - queuedAt),
              refreshDurationMs: Math.max(0, Date.now() - startedAt)
            });
          }
          return result;
        } catch (error) {
          if (work.canvasAckOnQueue === true) global.__jsbResultAssetRecoveryPolicy?.recordRefreshDiagnostic?.("refresh-error", {
            ...(global.__jsbCanvasRefreshQueueContext || {}),
            queueWaitMs: Math.max(0, startedAt - queuedAt),
            refreshDurationMs: Math.max(0, Date.now() - startedAt),
            errorName: error?.name || "Error"
          });
          throw error;
        }
      });
      tail = next.then(() => {}, () => {});
      if (work.canvasAckOnQueue === true) {
        void next.catch((error) => {
          console.error("Canvas project refresh failed:", error);
        });
        return Promise.resolve(true);
      }
      return next;
    };
  }

  function mergeAssetUrls(previous, loaded) {
    return { ...(previous || {}), ...(loaded || {}) };
  }

  global.__jsbCanvasRefreshPolicy = { createRefreshQueue, mergeAssetUrls };
  if (typeof module === "object" && module.exports) {
    module.exports = global.__jsbCanvasRefreshPolicy;
  }
})(globalThis);
