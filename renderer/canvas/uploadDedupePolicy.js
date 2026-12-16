(() => {
  "use strict";
  // One ledger per run. Identical bytes may serve two different input roles.
  // A retry is identified by its position, never by a filename or partial digest.
  function uniquePending(items) {
    const seen = new Set();
    const instances = new Set();
    const out = [];
    for (const item of Array.isArray(items) ? items : []) {
      if (item?.slotId && seen.has(item.slotId)) continue;
      if (item?.slotId) seen.add(item.slotId);
      out.push(instances.has(item) ? { ...item } : item);
      instances.add(item);
    }
    return out;
  }
  function createDeliveryLedger(items) {
    const all = uniquePending(items);
    const pending = new Map(all.map(item => [item.slotId || item, item]));
    return {
      next: () => [...pending.values()],
      markDelivered(delivered) {
        for (const item of delivered || []) pending.delete(item.slotId || item);
      },
      deliveredCount: () => all.length - pending.size
    };
  }
  globalThis.__jsbUploadDedupePolicy = { uniquePending, createDeliveryLedger };
})();
