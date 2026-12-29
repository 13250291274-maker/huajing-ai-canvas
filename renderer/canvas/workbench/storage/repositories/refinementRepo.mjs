
export function createRefinementRepository({
  databasePromise,
  runTransaction,
  refinementJobTimestamp,
  refinementTileKey,
  refinementAssetMetadataOnly,
  sameRefinementAssetIdentity,
  assertStoredId,
  assertRefinementRecord,
  assertRefinementJobPageFilters,
  assertRefinementPatch,
  assertRefinementAssetMetadata,
  namedStoreError
}) {
  function updateRefinementRecord(storeName, recordId, expectedRevision, patch, label, reservedFields) {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new TypeError(`${label}更新 CAS 参数无效。`);
    assertRefinementPatch(patch, reservedFields, `${label}更新`);
    return runTransaction(databasePromise, storeName, "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore(storeName);
      const request = store.get(recordId);
      request.onsuccess = () => {
        const current = request.result;
        if (!current) {
          abort(namedStoreError("NotFoundError", `找不到${label}记录。`));
          return;
        }
        if (current.revision !== expectedRevision) {
          abort(namedStoreError("ConflictError", `${label}记录已被其他操作更新。`));
          return;
        }
        result = { ...current, ...structuredClone(patch), revision: expectedRevision + 1 };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createRefinementJob(job, tiles) {
    assertRefinementRecord(job, "jobId", "精修作业");
    if (!Array.isArray(tiles)) throw new TypeError("精修切片列表无效。");
    const jobId = job.jobId;
    const normalizedJob = { ...structuredClone(job), updatedAt: refinementJobTimestamp(job), revision: 1 };
    const normalizedTiles = tiles.map((tile) => {
      assertRefinementRecord(tile, "tileId", "精修切片");
      if (tile.jobId !== jobId) throw new TypeError("精修切片必须属于新建作业。");
      return { ...structuredClone(tile), key: refinementTileKey(jobId, tile.tileId), revision: 1 };
    });
    return runTransaction(databasePromise, ["refinementJobs", "refinementTiles"], "readwrite", (transaction) => {
      transaction.objectStore("refinementJobs").add(normalizedJob);
      const tileStore = transaction.objectStore("refinementTiles");
      for (const tile of normalizedTiles) tileStore.add(tile);
      return structuredClone(normalizedJob);
    });
  }

  function getRefinementJob(jobId) {
    assertStoredId(jobId, "精修作业");
    return runTransaction(databasePromise, "refinementJobs", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("refinementJobs").get(jobId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listRefinementJobs() {
    return runTransaction(databasePromise, "refinementJobs", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("refinementJobs").getAll();
      request.onsuccess = () => {
        result = request.result.sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listRefinementJobsPage(filters = {}) {
    const normalizedFilters = assertRefinementJobPageFilters(filters);
    const { offset, limit, status, projectId } = normalizedFilters;
    return runTransaction(databasePromise, "refinementJobs", "readonly", (transaction, abort) => {
      let total = 0;
      let items = [];
      let result = { items, total, offset, limit, nextOffset: null };
      const request = transaction.objectStore("refinementJobs").index("updatedAt").openCursor(null, "prev");
      request.onsuccess = (event) => {
        const cursor = event.target?.result;
        if (!cursor) {
          result = { items, total, offset, limit, nextOffset: offset + items.length < total ? offset + items.length : null };
          return;
        }
        const job = cursor.value;
        if ((status === undefined || job.status === status) && (projectId === undefined || job.projectId === projectId)) {
          if (total >= offset && items.length < limit) items.push(job);
          total += 1;
        }
        cursor.continue();
      };
      request.onerror = () => abort(request.error || new Error("精修作业分页读取失败。"));
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updateRefinementJob(jobId, expectedRevision, patch) {
    assertStoredId(jobId, "精修作业");
    return updateRefinementRecord("refinementJobs", jobId, expectedRevision, patch, "精修作业", new Set(["jobId", "revision"]));
  }

  function getRefinementTile(jobId, tileId) {
    assertStoredId(jobId, "精修作业");
    assertStoredId(tileId, "精修切片");
    return runTransaction(databasePromise, "refinementTiles", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("refinementTiles").get(refinementTileKey(jobId, tileId));
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listRefinementTiles(jobId) {
    assertStoredId(jobId, "精修作业");
    return runTransaction(databasePromise, "refinementTiles", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("refinementTiles").index("byJobId").getAll(jobId);
      request.onsuccess = () => {
        result = request.result.sort((left, right) => Number(left.ordinal) - Number(right.ordinal));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updateRefinementTile(jobId, tileId, expectedRevision, patch) {
    assertStoredId(jobId, "精修作业");
    assertStoredId(tileId, "精修切片");
    return updateRefinementRecord("refinementTiles", refinementTileKey(jobId, tileId), expectedRevision, patch,
      "精修切片", new Set(["jobId", "tileId", "key", "revision"]));
  }

  function createCompositionAttempt(attempt) {
    assertRefinementRecord(attempt, "compositionId", "合成尝试");
    assertStoredId(attempt.jobId, "精修作业");
    const record = { ...structuredClone(attempt), revision: 1 };
    return runTransaction(databasePromise, "compositionAttempts", "readwrite", (transaction) => {
      transaction.objectStore("compositionAttempts").add(record);
      return structuredClone(record);
    });
  }

  function getCompositionAttempt(compositionId) {
    assertStoredId(compositionId, "合成尝试");
    return runTransaction(databasePromise, "compositionAttempts", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("compositionAttempts").get(compositionId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listCompositionAttempts(jobId) {
    assertStoredId(jobId, "精修作业");
    return runTransaction(databasePromise, "compositionAttempts", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("compositionAttempts").index("byJobId").getAll(jobId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updateCompositionAttempt(compositionId, expectedRevision, patch) {
    assertStoredId(compositionId, "合成尝试");
    return updateRefinementRecord("compositionAttempts", compositionId, expectedRevision, patch, "合成尝试",
      new Set(["compositionId", "jobId", "revision"]));
  }

  function saveRefinementAssetMetadata(asset) {
    assertRefinementAssetMetadata(asset);
    return runTransaction(databasePromise, "refinementAssets", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("refinementAssets");
      const request = store.get(asset.assetId);
      request.onsuccess = () => {
        const current = request.result;
        if (current && !sameRefinementAssetIdentity(current, asset)) {
          abort(namedStoreError("ConflictError", "精修素材编号已用于其他素材。"));
          return;
        }
        const record = { ...(current || {}), ...structuredClone(asset) };
        if (current?.blob) record.blob = current.blob;
        store.put(record);
        result = refinementAssetMetadataOnly(record);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getRefinementAssetMetadata(assetId) {
    assertStoredId(assetId, "精修素材");
    return runTransaction(databasePromise, "refinementAssets", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("refinementAssets").get(assetId);
      request.onsuccess = () => { result = refinementAssetMetadataOnly(request.result); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listRefinementAssetMetadata(jobId) {
    assertStoredId(jobId, "精修作业");
    return runTransaction(databasePromise, "refinementAssets", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("refinementAssets").index("byJobId").getAll(jobId);
      request.onsuccess = () => { result = request.result.map(refinementAssetMetadataOnly); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function saveRefinementAssetBlob(asset, blob) {
    assertRefinementAssetMetadata(asset);
    if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== asset.size || blob.type !== asset.mimeType) {
      throw new TypeError("精修素材 Blob 与元数据不匹配。");
    }
    return runTransaction(databasePromise, "refinementAssets", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("refinementAssets");
      const request = store.get(asset.assetId);
      request.onsuccess = () => {
        const current = request.result;
        if (current && !sameRefinementAssetIdentity(current, asset)) {
          abort(namedStoreError("ConflictError", "精修素材编号已用于其他素材。"));
          return;
        }
        const record = { ...(current || {}), ...structuredClone(asset), blob };
        store.put(record);
        result = refinementAssetMetadataOnly(record);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getRefinementAssetForTransfer(assetId) {
    assertStoredId(assetId, "精修素材");
    return runTransaction(databasePromise, "refinementAssets", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("refinementAssets").get(assetId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function loadRefinementAssetBlob(assetId) {
    return getRefinementAssetForTransfer(assetId).then((asset) => asset?.blob);
  }


  return {
    createRefinementJob,
    getRefinementJob,
    listRefinementJobs,
    listRefinementJobsPage,
    updateRefinementJob,
    getRefinementTile,
    listRefinementTiles,
    updateRefinementTile,
    createCompositionAttempt,
    getCompositionAttempt,
    listCompositionAttempts,
    updateCompositionAttempt,
    saveRefinementAssetMetadata,
    getRefinementAssetMetadata,
    listRefinementAssetMetadata,
    saveRefinementAssetBlob,
    getRefinementAssetForTransfer,
    loadRefinementAssetBlob
  };
}
