
export function createRecipeTextMaintenanceRepository({
  databasePromise,
  runTransaction,
  requestResult
}) {
  function saveCreationRecipe(recipe) {
    if (!recipe || typeof recipe.recipeId !== "string" || !recipe.recipeId.trim()) throw new TypeError("配方编号无效。");
    return runTransaction(databasePromise, ["creationRecipes"], "readwrite", (transaction, abort) => {
      const store = transaction.objectStore("creationRecipes");
      const getReq = store.get(recipe.recipeId);
      let saved;
      getReq.onsuccess = () => {
        const existing = getReq.result;
        const revision = existing ? (Number(existing.revision) || 1) + 1 : (Number(recipe.revision) || 1);
        saved = structuredClone({ ...recipe, revision, createdAt: existing?.createdAt ?? recipe.createdAt ?? Date.now(), updatedAt: Date.now() });
        store.put(saved);
      };
      getReq.onerror = () => abort(getReq.error);
      return () => saved;
    });
  }

  function getCreationRecipe(recipeId) {
    return runTransaction(databasePromise, ["creationRecipes"], "readonly", (transaction) => requestResult(transaction.objectStore("creationRecipes").get(recipeId)));
  }

  function listCreationRecipes() {
    return runTransaction(databasePromise, ["creationRecipes"], "readonly", (transaction) => new Promise((resolve, reject) => {
      const req = transaction.objectStore("creationRecipes").getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)));
      req.onerror = () => reject(req.error);
    }));
  }

  function deleteCreationRecipe(recipeId) {
    return runTransaction(databasePromise, ["creationRecipes"], "readwrite", (transaction) => {
      transaction.objectStore("creationRecipes").delete(recipeId);
      return () => ({ deleted: true, recipeId });
    });
  }

  function saveTextLayer(layer) {
    if (!layer || typeof layer.layerId !== "string" || !layer.layerId.trim()) throw new TypeError("文字层编号无效。");
    return runTransaction(databasePromise, ["textLayers"], "readwrite", (transaction, abort) => {
      const store = transaction.objectStore("textLayers");
      const getReq = store.get(layer.layerId);
      let saved;
      getReq.onsuccess = () => {
        const existing = getReq.result;
        saved = structuredClone({
          ...layer,
          createdAt: existing?.createdAt ?? layer.createdAt ?? Date.now(),
          updatedAt: Date.now()
        });
        store.put(saved);
      };
      getReq.onerror = () => abort(getReq.error);
      return () => saved;
    });
  }

  function getTextLayer(layerId) {
    return runTransaction(databasePromise, ["textLayers"], "readonly", (transaction) => requestResult(transaction.objectStore("textLayers").get(layerId)));
  }

  function listTextLayers() {
    return runTransaction(databasePromise, ["textLayers"], "readonly", (transaction) => new Promise((resolve, reject) => {
      const req = transaction.objectStore("textLayers").getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0) || Number(b.updatedAt || 0) - Number(a.updatedAt || 0)));
      req.onerror = () => reject(req.error);
    }));
  }

  function listTextLayersByProject(projectId) {
    return runTransaction(databasePromise, ["textLayers"], "readonly", (transaction) => new Promise((resolve, reject) => {
      const store = transaction.objectStore("textLayers");
      const req = store.index("byProjectId").getAll(projectId);
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => Number(a.zIndex || 0) - Number(b.zIndex || 0) || Number(b.updatedAt || 0) - Number(a.updatedAt || 0)));
      req.onerror = () => reject(req.error);
    }));
  }

  function deleteTextLayer(layerId) {
    return runTransaction(databasePromise, ["textLayers"], "readwrite", (transaction) => {
      transaction.objectStore("textLayers").delete(layerId);
      return () => ({ deleted: true, layerId });
    });
  }

  function createRecipeBatchRun(batchRun, items = []) {
    if (!batchRun || typeof batchRun.batchRunId !== "string" || !batchRun.batchRunId.trim()) throw new TypeError("配方批次编号无效。");
    return runTransaction(databasePromise, ["recipeBatchRuns", "recipeBatchItems"], "readwrite", (transaction) => {
      const runRecord = structuredClone(batchRun);
      transaction.objectStore("recipeBatchRuns").add(runRecord);
      const itemStore = transaction.objectStore("recipeBatchItems");
      const savedItems = [];
      for (const item of Array.isArray(items) ? items : []) {
        const cloned = structuredClone(item);
        itemStore.add(cloned);
        savedItems.push(cloned);
      }
      return () => ({ batchRun: runRecord, items: savedItems });
    });
  }

  function getRecipeBatchRun(batchRunId) {
    return runTransaction(databasePromise, ["recipeBatchRuns"], "readonly", (transaction) => requestResult(transaction.objectStore("recipeBatchRuns").get(batchRunId)));
  }

  function listRecipeBatchRuns() {
    return runTransaction(databasePromise, ["recipeBatchRuns"], "readonly", (transaction) => new Promise((resolve, reject) => {
      const req = transaction.objectStore("recipeBatchRuns").getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)));
      req.onerror = () => reject(req.error);
    }));
  }

  function updateRecipeBatchRun(batchRunId, patch) {
    return runTransaction(databasePromise, ["recipeBatchRuns"], "readwrite", (transaction, abort) => {
      const store = transaction.objectStore("recipeBatchRuns");
      const req = store.get(batchRunId);
      let updated = null;
      req.onsuccess = () => {
        const current = req.result;
        if (!current) {
          abort(new RangeError("找不到配方批量任务。"));
          return;
        }
        updated = { ...current, ...structuredClone(patch || {}), batchRunId: current.batchRunId, updatedAt: Date.now() };
        store.put(updated);
      };
      req.onerror = () => abort(req.error);
      return () => updated;
    });
  }

  function listRecipeBatchItems(batchRunId) {
    return runTransaction(databasePromise, ["recipeBatchItems"], "readonly", (transaction) => new Promise((resolve, reject) => {
      const req = transaction.objectStore("recipeBatchItems").index("byBatchRunId").getAll(batchRunId);
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => Number(a.order || 0) - Number(b.order || 0)));
      req.onerror = () => reject(req.error);
    }));
  }

  function updateRecipeBatchItem(batchRunId, itemId, patch) {
    const key = JSON.stringify([batchRunId, itemId]);
    return runTransaction(databasePromise, ["recipeBatchItems"], "readwrite", (transaction, abort) => {
      const store = transaction.objectStore("recipeBatchItems");
      const req = store.get(key);
      let updated = null;
      req.onsuccess = () => {
        const current = req.result;
        if (!current) {
          abort(new RangeError("找不到配方商品条目。"));
          return;
        }
        updated = { ...current, ...structuredClone(patch || {}), key: current.key, batchRunId: current.batchRunId, itemId: current.itemId, updatedAt: Date.now() };
        store.put(updated);
      };
      req.onerror = () => abort(req.error);
      return () => updated;
    });
  }

  function listCleanupInventory() {
    const stores = [
      "savedFavorites", "deliverySets", "creativeAssets",
      "refinementJobs", "refinementTiles", "refinementAssets",
      "compositionAttempts", "recipeBatchItems", "thumbnailCache"
    ];
    return runTransaction(databasePromise, stores, "readonly", (transaction) => {
      const out = {};
      for (const name of stores) {
        const req = transaction.objectStore(name).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          if (name === "refinementAssets" || name === "thumbnailCache") {
            out[name] = rows.map((row) => {
              const { blob: _ignored, ...rest } = row || {};
              return rest;
            });
          } else {
            out[name] = rows;
          }
        };
      }
      return () => out;
    });
  }

  function deleteUnselectedRefinementAssets(assetIds = []) {
    const ids = [...new Set((Array.isArray(assetIds) ? assetIds : []).filter((id) => typeof id === "string" && id.trim()))];
    if (!ids.length) return Promise.resolve({ deleted: 0 });
    return runTransaction(databasePromise, ["refinementAssets"], "readwrite", (transaction) => {
      const store = transaction.objectStore("refinementAssets");
      let deleted = 0;
      for (const id of ids) {
        const req = store.get(id);
        req.onsuccess = () => {
          const record = req.result;
          if (!record || record.role === "source" || record.role === "selection-mask") return;
          store.delete(id);
          deleted += 1;
        };
      }
      return () => ({ deleted });
    });
  }

  function clearThumbnailCache(cacheKeys = null) {
    const keys = Array.isArray(cacheKeys) ? cacheKeys.filter((k) => typeof k === "string" && k) : null;
    return runTransaction(databasePromise, ["thumbnailCache"], "readwrite", (transaction) => {
      const store = transaction.objectStore("thumbnailCache");
      let deleted = 0;
      if (!keys) {
        const countReq = store.count();
        countReq.onsuccess = () => { deleted = countReq.result || 0; };
        store.clear();
      } else {
        for (const key of keys) {
          store.delete(key);
          deleted += 1;
        }
      }
      return () => ({ deleted });
    });
  }


  return {
    saveCreationRecipe,
    getCreationRecipe,
    listCreationRecipes,
    deleteCreationRecipe,
    createRecipeBatchRun,
    getRecipeBatchRun,
    listRecipeBatchRuns,
    updateRecipeBatchRun,
    listRecipeBatchItems,
    updateRecipeBatchItem,
    saveTextLayer,
    getTextLayer,
    listTextLayers,
    listTextLayersByProject,
    deleteTextLayer,
    listCleanupInventory,
    deleteUnselectedRefinementAssets,
    clearThumbnailCache
  };
}
