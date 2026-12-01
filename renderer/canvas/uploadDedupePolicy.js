(() => {
  "use strict";

  function fingerprint(file) {
    const name = file?.name || "";
    const size = Number(file?.size) || (typeof file?.base64 === "string" ? file.base64.length : 0);
    const type = file?.type || file?.mimeType || "";
    const lastModified = Number(file?.lastModified) || 0;
    const payload = typeof file?.base64 === "string"
      ? `${file.base64.length}:${file.base64.slice(0, 48)}:${file.base64.slice(-48)}`
      : "";
    return [name, size, lastModified, type, payload].join("|");
  }

  function uniquePending(items) {
    const seen = new Set();
    return (Array.isArray(items) ? items : []).filter((item) => {
      const key = fingerprint(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function createDeliveryLedger(items) {
    const all = uniquePending(items);
    const delivered = new Set();
    return {
      next() {
        return all.filter((item) => !delivered.has(fingerprint(item)));
      },
      markDelivered(itemsToMark) {
        for (const item of Array.isArray(itemsToMark) ? itemsToMark : []) delivered.add(fingerprint(item));
      },
      deliveredCount() {
        return delivered.size;
      }
    };
  }

  globalThis.__jsbUploadDedupePolicy = {
    fingerprint,
    uniquePending,
    createDeliveryLedger
  };
})();
