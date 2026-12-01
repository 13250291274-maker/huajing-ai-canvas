(function installAssetLifecyclePolicy(global) {
  "use strict";

  function appendNodes(value, output) {
    if (Array.isArray(value)) {
      for (const item of value) appendNodes(item, output);
      return;
    }
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value.nodes)) {
      output.push(...value.nodes);
      return;
    }
    if (Array.isArray(value.graph?.nodes)) {
      output.push(...value.graph.nodes);
      return;
    }
    if ("kind" in value || "assetId" in value) output.push(value);
  }

  function collectReferencedAssetIds(graphs, deletionHistory = []) {
    const nodes = [];
    appendNodes(graphs, nodes);
    appendNodes(deletionHistory, nodes);
    return new Set(nodes
      .map((node) => node?.assetId)
      .filter((assetId) => typeof assetId === "string" && assetId.length > 0));
  }

  function toIds(value) {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value;
    if (value instanceof Set) return [...value];
    if (value && typeof value.keys === "function") return [...value.keys()];
    return value && typeof value === "object" ? Object.keys(value) : [];
  }

  function remapImportedAssetIds(importedIds, existingIds, makeId) {
    if (typeof makeId !== "function") throw new TypeError("makeId must be a function");
    const imported = [...new Set(toIds(importedIds).filter((id) => typeof id === "string" && id.length > 0))];
    const used = new Set(toIds(existingIds).filter((id) => typeof id === "string" && id.length > 0));
    for (const id of imported) used.add(id);

    const mapping = new Map();
    for (const id of imported) {
      let nextId;
      do {
        nextId = makeId();
        if (typeof nextId !== "string" || nextId.length === 0) throw new TypeError("makeId must return a non-empty string");
      } while (used.has(nextId));
      used.add(nextId);
      mapping.set(id, nextId);
    }
    return mapping;
  }

  function isByteSizeWithinLimit(bytes, maxBytes) {
    return Number.isFinite(bytes)
      && bytes >= 0
      && Number.isFinite(maxBytes)
      && maxBytes >= 0
      && bytes <= maxBytes;
  }

  function findOrphanAssetIds(projects, deletionHistory, existingAssetIds) {
    const referenced = collectReferencedAssetIds(projects, deletionHistory);
    return new Set(toIds(existingAssetIds)
      .filter((assetId) => typeof assetId === "string" && assetId.length > 0)
      .filter((assetId) => !referenced.has(assetId)));
  }

  function findUnusedObjectUrls(previousAssetUrls, nextAssetUrls) {
    const nextUrls = new Set(Object.values(nextAssetUrls && typeof nextAssetUrls === "object" ? nextAssetUrls : {})
      .filter((url) => typeof url === "string" && url.startsWith("blob:")));
    return new Set(Object.values(previousAssetUrls && typeof previousAssetUrls === "object" ? previousAssetUrls : {})
      .filter((url) => typeof url === "string" && url.startsWith("blob:"))
      .filter((url) => !nextUrls.has(url)));
  }

  const api = {
    collectReferencedAssetIds,
    findOrphanAssetIds,
    findUnusedObjectUrls,
    remapImportedAssetIds,
    isByteSizeWithinLimit
  };
  global.__jsbAssetLifecyclePolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
