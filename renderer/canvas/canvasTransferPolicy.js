(() => {
  "use strict";

  function selectTransferFiles(transfer) {
    const direct = [...(transfer?.files || [])];
    const candidates = direct.length
      ? direct
      : [...(transfer?.items || [])]
        .filter((item) => item?.kind === "file")
        .map((item) => {
          try {
            return item.getAsFile?.() || null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    const seen = new WeakSet();
    return candidates.filter((file) => {
      if (seen.has(file)) return false;
      seen.add(file);
      return true;
    });
  }

  const api = { selectTransferFiles };
  globalThis.__jsbCanvasTransferPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
