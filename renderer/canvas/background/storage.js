/** Minimal storage boundary for the MV3 worker. */
function area(name) {
  const value = chrome?.storage?.[name];
  if (!value) throw new Error(`chrome.storage.${name} unavailable`);
  return value;
}
export function storageGet(areaName, keys) { return area(areaName).get(keys); }
export function storageSet(areaName, values) { return area(areaName).set(values); }
export function storageRemove(areaName, keys) { return area(areaName).remove(keys); }
export function storageSessionGet(keys) { return storageGet("session", keys); }
export function storageSessionSet(values) { return storageSet("session", values); }
