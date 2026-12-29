
export function createCreativeRepository({
  databasePromise,
  runTransaction,
  MAX_ASSET_RPC_BYTES,
  SHA256_PATTERN,
  assertStoredId,
  assertCreativeJsonRecord,
  assertCreativeMutableRecord,
  assertCreativeExpectedRevision,
  assertCreativePatch,
  assertCreativeAssetBlobRecord,
  sortCreativeRecords,
  namedStoreError
}) {
  function getCreativeRecord(storeName, id, label) {
    assertStoredId(id, label);
    return runTransaction(databasePromise, storeName, "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore(storeName).get(id);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listCreativeRecords(storeName, field, value, label) {
    if (field) assertStoredId(value, label);
    return runTransaction(databasePromise, storeName, "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore(storeName).getAll();
      request.onsuccess = () => {
        result = sortCreativeRecords(request.result.filter((record) => !field || record[field] === value));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createCreativeRecord(storeName, record, label, { mutable = false } = {}) {
    const normalized = mutable
      ? assertCreativeMutableRecord(record, label)
      : structuredClone(assertCreativeJsonRecord(record, label));
    return runTransaction(databasePromise, storeName, "readwrite", (transaction) => {
      transaction.objectStore(storeName).add(normalized);
      return structuredClone(normalized);
    });
  }

  function updateCreativeRecord(storeName, id, expectedRevision, patch, label, { protectFrozenSnapshot = false } = {}) {
    assertStoredId(id, label);
    assertCreativeExpectedRevision(expectedRevision, label);
    assertCreativePatch(patch, `${label}更新`);
    return runTransaction(databasePromise, storeName, "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore(storeName);
      const request = store.get(id);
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
        if (protectFrozenSnapshot && current.frozen === true
          && (Object.hasOwn(patch, "snapshot") || Object.hasOwn(patch, "frozen"))) {
          abort(namedStoreError("InvalidStateError", "交付快照已冻结，不能替换或解除冻结。"));
          return;
        }
        result = { ...current, ...structuredClone(patch), revision: expectedRevision + 1 };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getCreativeProject(id) { return getCreativeRecord("creativeProjects", id, "创作项目"); }
  function createCreativeProject(project) { return createCreativeRecord("creativeProjects", project, "创作项目", { mutable: true }); }
  function updateCreativeProject(id, expectedRevision, patch) {
    return updateCreativeRecord("creativeProjects", id, expectedRevision, patch, "创作项目");
  }
  function listCreativeProjects() { return listCreativeRecords("creativeProjects"); }

  function createCreativeVersion(version) {
    assertStoredId(version?.projectId, "创作项目");
    assertStoredId(version?.assetId, "创作素材");
    if (version?.parentVersionId !== undefined && version.parentVersionId !== null) assertStoredId(version.parentVersionId, "创作父版本");
    return createCreativeRecord("creativeVersions", version, "创作版本");
  }
  function getCreativeVersion(id) { return getCreativeRecord("creativeVersions", id, "创作版本"); }
  function listCreativeVersionsByProject(projectId) {
    return listCreativeRecords("creativeVersions", "projectId", projectId, "创作项目");
  }

  function createCreativeAsset(asset) {
    assertCreativeJsonRecord(asset, "创作素材");
    assertStoredId(asset.projectId, "创作项目");
    assertStoredId(asset.blobId, "创作素材 Blob");
    if (typeof asset.sha256 !== "string" || !SHA256_PATTERN.test(asset.sha256)
      || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_ASSET_RPC_BYTES
      || typeof asset.mimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(asset.mimeType)) {
      throw new TypeError("创作素材摘要或大小无效。");
    }
    return runTransaction(databasePromise, ["creativeAssets", "creativeAssetBlobs"], "readwrite", (transaction, abort) => {
      let result;
      const blobs = transaction.objectStore("creativeAssetBlobs");
      const request = blobs.get(asset.blobId);
      request.onsuccess = () => {
        const blob = request.result;
        if (!blob || blob.sha256 !== asset.sha256 || blob.size !== asset.size || blob.blob?.type !== asset.mimeType) {
          abort(namedStoreError("NotFoundError", "创作素材引用的 Blob 不存在或摘要不匹配。"));
          return;
        }
        result = structuredClone(asset);
        transaction.objectStore("creativeAssets").add(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }
  function getCreativeAsset(id) { return getCreativeRecord("creativeAssets", id, "创作素材"); }
  function listCreativeAssetsByProject(projectId) {
    return listCreativeRecords("creativeAssets", "projectId", projectId, "创作项目");
  }

  function findCreativeAssetBlobsByHashAndSize(sha256, size) {
    if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256) || !Number.isSafeInteger(size) || size <= 0) {
      throw new TypeError("创作素材摘要或大小无效。");
    }
    return runTransaction(databasePromise, "creativeAssetBlobs", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("creativeAssetBlobs").index("sha256").getAll(sha256);
      request.onsuccess = () => {
        result = request.result.filter((record) => record.size === size)
          .map(({ blobId, sha256: recordSha256, size: recordSize }) => ({ blobId, sha256: recordSha256, size: recordSize }));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getCreativeAssetBlob(blobId) {
    assertStoredId(blobId, "创作素材 Blob");
    return runTransaction(databasePromise, "creativeAssetBlobs", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("creativeAssetBlobs").get(blobId);
      request.onsuccess = () => { result = request.result?.blob; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createCreativeAssetBlob(record) {
    assertCreativeAssetBlobRecord(record);
    const stored = { blobId: record.blobId, sha256: record.sha256, size: record.size, blob: record.blob };
    return runTransaction(databasePromise, "creativeAssetBlobs", "readwrite", (transaction) => {
      transaction.objectStore("creativeAssetBlobs").add(stored);
      return { blobId: stored.blobId, sha256: stored.sha256, size: stored.size };
    });
  }

  function getFlowDefinition(id) { return getCreativeRecord("flowDefinitions", id, "创作流程"); }
  function createFlowDefinition(flow) {
    assertStoredId(flow?.projectId, "创作项目");
    return createCreativeRecord("flowDefinitions", flow, "创作流程", { mutable: true });
  }
  function updateFlowDefinition(id, expectedRevision, patch) {
    return updateCreativeRecord("flowDefinitions", id, expectedRevision, patch, "创作流程");
  }
  function listFlowDefinitionsByProject(projectId) {
    return listCreativeRecords("flowDefinitions", "projectId", projectId, "创作项目");
  }

  function getCreativeRun(id) { return getCreativeRecord("creativeRuns", id, "创作运行"); }
  function createCreativeRun(run) {
    assertStoredId(run?.projectId, "创作项目");
    return createCreativeRecord("creativeRuns", run, "创作运行", { mutable: true });
  }
  function updateCreativeRun(id, expectedRevision, patch) {
    return updateCreativeRecord("creativeRuns", id, expectedRevision, patch, "创作运行");
  }
  function listCreativeRunsByProject(projectId) {
    return listCreativeRecords("creativeRuns", "projectId", projectId, "创作项目");
  }

  function getCreativeOperation(id) { return getCreativeRecord("creativeOperations", id, "创作操作"); }
  function createCreativeOperation(operation) {
    assertStoredId(operation?.runId, "创作运行");
    return createCreativeRecord("creativeOperations", operation, "创作操作", { mutable: true });
  }
  function updateCreativeOperation(id, expectedRevision, patch) {
    return updateCreativeRecord("creativeOperations", id, expectedRevision, patch, "创作操作");
  }
  function listCreativeOperationsByRun(runId) {
    return listCreativeRecords("creativeOperations", "runId", runId, "创作运行");
  }

  function appendReviewDecision(decision) {
    assertStoredId(decision?.projectId, "创作项目");
    return createCreativeRecord("reviewDecisions", decision, "评审决策");
  }
  function listReviewDecisionsByProject(projectId) {
    return listCreativeRecords("reviewDecisions", "projectId", projectId, "创作项目");
  }

  function getDeliverySet(id) { return getCreativeRecord("deliverySets", id, "交付集"); }
  function createDeliverySet(deliverySet) {
    assertStoredId(deliverySet?.projectId, "创作项目");
    return createCreativeRecord("deliverySets", deliverySet, "交付集", { mutable: true });
  }
  function updateDeliverySet(id, expectedRevision, patch) {
    return updateCreativeRecord("deliverySets", id, expectedRevision, patch, "交付集", { protectFrozenSnapshot: true });
  }
  function listDeliverySetsByProject(projectId) {
    return listCreativeRecords("deliverySets", "projectId", projectId, "创作项目");
  }


  return {
    getCreativeProject,
    createCreativeProject,
    updateCreativeProject,
    listCreativeProjects,
    createCreativeVersion,
    getCreativeVersion,
    listCreativeVersionsByProject,
    createCreativeAsset,
    getCreativeAsset,
    listCreativeAssetsByProject,
    findCreativeAssetBlobsByHashAndSize,
    getCreativeAssetBlob,
    createCreativeAssetBlob,
    getFlowDefinition,
    createFlowDefinition,
    updateFlowDefinition,
    listFlowDefinitionsByProject,
    getCreativeRun,
    createCreativeRun,
    updateCreativeRun,
    listCreativeRunsByProject,
    getCreativeOperation,
    createCreativeOperation,
    updateCreativeOperation,
    listCreativeOperationsByRun,
    appendReviewDecision,
    listReviewDecisionsByProject,
    getDeliverySet,
    createDeliverySet,
    updateDeliverySet,
    listDeliverySetsByProject
  };
}
