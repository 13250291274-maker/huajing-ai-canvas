
export function createPortableTransferRepository({
  databasePromise,
  runTransaction,
  PORTABLE_DATA_STORES,
  SHA256_PATTERN,
  assertStoredId,
  assertPlainRecord,
  assertJsonValue,
  assertPortableTransfer,
  assertPortableStoreName,
  assertActivePortableRestore,
  assertRefinementAssetMetadata,
  refinementAssetMetadataOnly,
  portableStoredRecord,
  portableComparableRows,
  stablePortableJson,
  portableExpectedStores,
  namedStoreError
}) {
  function beginPortableTransfer(record, { requireEmptyTarget = false } = {}) {
    assertPortableTransfer(record);
    if (!["in_progress", "blocked"].includes(record.status)) throw new TypeError("新备份恢复记录必须处于进行中或阻断状态。");
    if (typeof requireEmptyTarget !== "boolean") throw new TypeError("空白恢复目标选项无效。");
    const names = requireEmptyTarget ? [...PORTABLE_DATA_STORES, "transferJournal"] : "transferJournal";
    return runTransaction(databasePromise, names, "readwrite", (transaction, abort) => {
      let result;
      const journal = transaction.objectStore("transferJournal");
      const activeRequest = journal.getAll();
      activeRequest.onsuccess = () => {
        const rows = activeRequest.result;
        if (rows.some((row) => ["in_progress", "blocked"].includes(row?.status))) {
          abort(new Error("已有备份恢复尚未结束，请先继续或明确放弃。"));
          return;
        }
        if (rows.some((row) => row?.transferId === record.transferId)) {
          abort(new Error("备份恢复编号已存在。"));
          return;
        }
        const addRecord = () => {
          try {
            journal.add(structuredClone(record));
            result = structuredClone(record);
          } catch (error) {
            abort(error);
          }
        };
        if (!requireEmptyTarget) {
          addRecord();
          return;
        }
        let remaining = PORTABLE_DATA_STORES.length;
        let hasData = false;
        for (const storeName of PORTABLE_DATA_STORES) {
          const request = transaction.objectStore(storeName).getAll();
          request.onsuccess = () => {
            hasData ||= request.result.length > 0;
            remaining -= 1;
            if (remaining === 0) {
              if (hasData) abort(new Error("恢复目标不是空白工作台副本，拒绝覆盖已有资料。"));
              else addRecord();
            }
          };
          request.onerror = () => abort(request.error || new Error("恢复目标检查失败。"));
        }
      };
      activeRequest.onerror = () => abort(activeRequest.error || new Error("备份恢复记录读取失败。"));
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }

  function getActivePortableTransfer() {
    return runTransaction(databasePromise, "transferJournal", "readonly", (transaction, abort) => {
      let result = null;
      const request = transaction.objectStore("transferJournal").getAll();
      request.onsuccess = () => {
        const active = request.result.filter((record) => ["in_progress", "blocked"].includes(record?.status));
        if (active.length > 1) {
          abort(new Error("备份恢复记录冲突，工作台写入保持暂停。"));
          return;
        }
        result = active[0] ? structuredClone(active[0]) : null;
      };
      request.onerror = () => abort(request.error || new Error("备份恢复记录读取失败。"));
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getPortableTransfer(transferId) {
    assertStoredId(transferId, "备份恢复");
    return runTransaction(databasePromise, "transferJournal", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("transferJournal").get(transferId);
      request.onsuccess = () => { result = request.result ? structuredClone(request.result) : undefined; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updatePortableTransfer(transferId, patch) {
    assertStoredId(transferId, "备份恢复");
    assertPlainRecord(patch, "备份恢复更新");
    const allowed = new Set(["phase", "storeCursor", "assetCursor", "manifestSha256", "status", "error", "settingsMayHaveApplied"]);
    if (Object.keys(patch).some((key) => !allowed.has(key))) throw new TypeError("备份恢复更新字段无效。");
    assertJsonValue(patch, "备份恢复更新");
    return runTransaction(databasePromise, "transferJournal", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("transferJournal");
      const request = store.get(transferId);
      request.onsuccess = () => {
        const current = request.result;
        if (!current) {
          abort(new Error("找不到备份恢复记录。"));
          return;
        }
        if (["complete", "abandoned"].includes(current.status)) {
          abort(new Error("备份恢复已经结束，不能继续更新。"));
          return;
        }
        const next = { ...current, ...structuredClone(patch), transferId, updatedAt: new Date().toISOString() };
        try {
          assertPortableTransfer(next);
          store.put(next);
          result = next;
        } catch (error) {
          abort(error);
        }
      };
      request.onerror = () => abort(request.error || new Error("备份恢复记录读取失败。"));
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }

  function readPortableStorePage(storeName, offset = 0, limit = 100) {
    assertPortableStoreName(storeName);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("备份工作台数据分页参数无效。");
    }
    return runTransaction(databasePromise, storeName, "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore(storeName).getAll();
      request.onsuccess = () => {
        const all = request.result;
        const records = all.slice(offset, offset + limit).map((record) => {
          if (storeName === "savedFavoriteBlobs") return { id: record.id };
          if (storeName === "refinementAssets" || storeName === "creativeAssetBlobs") return portableStoredRecord(storeName, record);
          assertJsonValue(record, `备份工作台 ${storeName}`);
          return record;
        });
        result = { storeName, offset, totalCount: all.length, records, nextOffset: offset + records.length, done: offset + records.length >= all.length };
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function writePortableStore(transferId, storeName, records) {
    assertStoredId(transferId, "备份恢复");
    assertPortableStoreName(storeName);
    if (storeName === "savedFavoriteBlobs") throw new TypeError("收藏原图必须通过独立二进制恢复通道写入。");
    if (!Array.isArray(records)) throw new TypeError("备份工作台记录必须为列表。");
    records.forEach((record) => assertJsonValue(record, `备份工作台 ${storeName}`));
    return runTransaction(databasePromise, [storeName, "transferJournal"], "readwrite", (transaction, abort) => {
      let result;
      assertActivePortableRestore(transaction, transferId, abort, () => {
        const store = transaction.objectStore(storeName);
        try {
          for (const source of records) store.add(portableStoredRecord(storeName, source));
          result = { storeName, count: records.length };
        } catch (error) {
          abort(error);
        }
      });
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }

  function restoreFavoriteBlob(transferId, favoriteId, blob) {
    assertStoredId(transferId, "备份恢复");
    assertStoredId(favoriteId, "收藏素材");
    if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size <= 0
      || typeof blob.type !== "string" || !blob.type.toLowerCase().startsWith("image/") || blob.type !== blob.type.toLowerCase()) {
      throw new TypeError("收藏原图格式或大小无效。");
    }
    return runTransaction(databasePromise, ["savedFavorites", "savedFavoriteBlobs", "transferJournal"], "readwrite", (transaction, abort) => {
      let result;
      assertActivePortableRestore(transaction, transferId, abort, () => {
        const favorites = transaction.objectStore("savedFavorites");
        const blobs = transaction.objectStore("savedFavoriteBlobs");
        const request = favorites.get(favoriteId);
        request.onsuccess = () => {
          const favorite = request.result;
          if (!favorite || favorite.size !== blob.size || favorite.mimeType !== blob.type) {
            abort(new Error("收藏原图与收藏资料不匹配。"));
            return;
          }
          try {
            blobs.add({ id: favoriteId, blob });
            result = { favoriteId, size: blob.size, mimeType: blob.type };
          } catch (error) {
            abort(error);
          }
        };
      });
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }

  function restoreRefinementAssetBlob(transferId, source, blob) {
    assertStoredId(transferId, "备份恢复");
    const metadata = portableStoredRecord("refinementAssets", source);
    assertRefinementAssetMetadata(metadata);
    if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== metadata.size || blob.type !== metadata.mimeType) {
      throw new TypeError("精修素材 Blob 与元数据不匹配。");
    }
    return runTransaction(databasePromise, ["refinementAssets", "transferJournal"], "readwrite", (transaction, abort) => {
      let result;
      assertActivePortableRestore(transaction, transferId, abort, () => {
        const store = transaction.objectStore("refinementAssets");
        const request = store.get(metadata.assetId);
        request.onsuccess = () => {
          const current = request.result;
          if (!current || stablePortableJson(portableComparableRows("refinementAssets", [current]))
            !== stablePortableJson(portableComparableRows("refinementAssets", [metadata]))) {
            abort(new Error("精修素材元数据与本次备份不匹配。"));
            return;
          }
          if (current.blob) {
            abort(namedStoreError("ConstraintError", "精修素材 Blob 已存在，拒绝覆盖。"));
            return;
          }
          const record = { ...current, blob };
          store.put(record);
          result = refinementAssetMetadataOnly(record);
        };
        request.onerror = () => abort(request.error || new Error("精修素材元数据读取失败。"));
      });
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }

  function getCreativeAssetBlobForTransfer(blobId) {
    assertStoredId(blobId, "创作素材 Blob");
    return runTransaction(databasePromise, "creativeAssetBlobs", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("creativeAssetBlobs").get(blobId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function restoreCreativeAssetBlob(transferId, source, blob) {
    assertStoredId(transferId, "备份恢复");
    assertPlainRecord(source, "创作素材 Blob 元数据");
    assertJsonValue(source, "创作素材 Blob 元数据");
    assertStoredId(source.blobId, "创作素材 Blob");
    if (typeof source.sha256 !== "string" || !SHA256_PATTERN.test(source.sha256)
      || !Number.isSafeInteger(source.size) || source.size <= 0
      || typeof source.mimeType !== "string" || !source.mimeType || source.mimeType !== source.mimeType.toLowerCase()
      || typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== source.size || blob.type !== source.mimeType) {
      throw new TypeError("创作素材 Blob 与元数据不匹配。");
    }
    return runTransaction(databasePromise, ["creativeAssetBlobs", "transferJournal"], "readwrite", (transaction, abort) => {
      let result;
      assertActivePortableRestore(transaction, transferId, abort, () => {
        const store = transaction.objectStore("creativeAssetBlobs");
        const request = store.get(source.blobId);
        request.onsuccess = () => {
          const current = request.result;
          if (!current || current.sha256 !== source.sha256 || current.size !== source.size) {
            abort(new Error("创作素材 Blob 元数据与本次备份不匹配。"));
            return;
          }
          if (current.blob !== undefined) {
            abort(namedStoreError("ConstraintError", "创作素材 Blob 已存在，拒绝覆盖。"));
            return;
          }
          const record = { ...current, blob };
          store.put(record);
          result = { blobId: source.blobId, size: blob.size, mimeType: blob.type };
        };
        request.onerror = () => abort(request.error || new Error("创作素材 Blob 元数据读取失败。"));
      });
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }

  function inspectPortableRestoreProgress(transferId, expectedStores) {
    assertStoredId(transferId, "备份恢复");
    const expected = portableExpectedStores(expectedStores);
    const names = [...PORTABLE_DATA_STORES, "transferJournal"];
    return runTransaction(databasePromise, names, "readonly", (transaction, abort) => {
      let result;
      assertActivePortableRestore(transaction, transferId, abort, () => {
        const actual = {};
        let remaining = PORTABLE_DATA_STORES.length;
        for (const storeName of PORTABLE_DATA_STORES) {
          const request = transaction.objectStore(storeName).getAll();
          request.onsuccess = () => {
            actual[storeName] = request.result;
            remaining -= 1;
            if (remaining !== 0) return;
            try {
              const completedStores = [];
              let missingStore = null;
              for (const storeName of PORTABLE_DATA_STORES.filter((name) => name !== "savedFavoriteBlobs")) {
                const currentRows = portableComparableRows(storeName, actual[storeName]);
                const expectedRows = portableComparableRows(storeName, expected[storeName]);
                const exact = stablePortableJson(currentRows) === stablePortableJson(expectedRows);
                if (exact) {
                  if (missingStore && expectedRows.length) throw new Error("恢复工作台数据越过了未写入数据表，无法安全续传。");
                  completedStores.push(storeName);
                } else if (actual[storeName].length === 0 && expectedRows.length > 0) {
                  if (!missingStore) missingStore = storeName;
                } else {
                  throw new Error(`恢复目标 ${storeName} 数据与备份不匹配，无法证明资料属于本次恢复。`);
                }
              }
              const actualBlobIds = actual.savedFavoriteBlobs.map(({ id }) => id);
              const expectedBlobIds = expected.savedFavoriteBlobs.map(({ id }) => id);
              if (actualBlobIds.some((id, index) => id !== expectedBlobIds[index]) || actualBlobIds.length > expectedBlobIds.length) {
                throw new Error("恢复目标收藏原图索引与备份不匹配，无法安全续传。");
              }
              const actualRefinementAssetIds = [];
              for (const asset of actual.refinementAssets) {
                if (asset.blob === undefined) continue;
                if (!(asset.blob instanceof Blob) || asset.blob.size !== asset.size || asset.blob.type !== asset.mimeType) {
                  throw new Error("恢复目标精修素材 Blob 与元数据不匹配，无法安全续传。");
                }
                actualRefinementAssetIds.push(asset.assetId);
              }
              const expectedRefinementAssetIds = expected.refinementAssets.map(({ assetId }) => assetId);
              const sortedActualRefinementIds = actualRefinementAssetIds.slice().sort();
              const sortedExpectedRefinementIds = expectedRefinementAssetIds.slice().sort();
              const expectedCreativeBlobById = new Map(expected.creativeAssetBlobs.map((record) => [record.blobId, record]));
              const actualCreativeBlobIds = [];
              for (const record of actual.creativeAssetBlobs) {
                if (record.blob === undefined) continue;
                const expectedRecord = expectedCreativeBlobById.get(record.blobId);
                if (!expectedRecord || record.sha256 !== expectedRecord.sha256 || record.size !== expectedRecord.size
                  || !(record.blob instanceof Blob) || record.blob.size !== record.size || !record.blob.type) {
                  throw new Error("恢复目标创作素材 Blob 与元数据不匹配，无法安全续传。");
                }
                actualCreativeBlobIds.push(record.blobId);
              }
              const expectedCreativeBlobIds = expected.creativeAssetBlobs.map(({ blobId }) => blobId);
              const sortedActualCreativeBlobIds = actualCreativeBlobIds.slice().sort();
              const sortedExpectedCreativeBlobIds = expectedCreativeBlobIds.slice().sort();
              result = {
                completedStores,
                nextStore: missingStore,
                savedFavoriteBlobIds: actualBlobIds,
                refinementAssetIds: sortedActualRefinementIds,
                creativeAssetBlobIds: sortedActualCreativeBlobIds,
                complete: missingStore === null && actualBlobIds.length === expectedBlobIds.length
                  && JSON.stringify(sortedActualRefinementIds) === JSON.stringify(sortedExpectedRefinementIds)
                  && JSON.stringify(sortedActualCreativeBlobIds) === JSON.stringify(sortedExpectedCreativeBlobIds)
              };
            } catch (error) {
              abort(error);
            }
          };
          request.onerror = () => abort(request.error || new Error("恢复目标检查失败。"));
        }
      });
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function clearPortableRestoreTarget(transferId, expectedStores) {
    assertStoredId(transferId, "备份恢复");
    const expected = portableExpectedStores(expectedStores);
    return runTransaction(databasePromise, [...PORTABLE_DATA_STORES, "transferJournal"], "readwrite", (transaction, abort) => {
      let result;
      assertActivePortableRestore(transaction, transferId, abort, () => {
        const actual = {};
        let remaining = PORTABLE_DATA_STORES.length;
        const clearIfOwned = () => {
          if (remaining !== 0) return;
          try {
            for (const storeName of PORTABLE_DATA_STORES) {
              const currentRows = portableComparableRows(storeName, actual[storeName]);
              const expectedRows = portableComparableRows(storeName, expected[storeName]);
              const empty = actual[storeName].length === 0;
              const exact = stablePortableJson(currentRows) === stablePortableJson(expectedRows);
              if (!empty && !exact) throw new Error(`无法证明 ${storeName} 中的数据属于本次恢复，拒绝清理。`);
            }
            for (const storeName of PORTABLE_DATA_STORES) transaction.objectStore(storeName).clear();
            result = { cleared: true, storeCount: PORTABLE_DATA_STORES.length };
          } catch (error) {
            abort(error);
          }
        };
        for (const storeName of PORTABLE_DATA_STORES) {
          const request = transaction.objectStore(storeName).getAll();
          request.onsuccess = () => {
            actual[storeName] = request.result;
            remaining -= 1;
            clearIfOwned();
          };
          request.onerror = () => abort(request.error || new Error("恢复目标清理前检查失败。"));
        }
      });
      return { get result() { return result; } };
    }, { allowDuringTransfer: true }).then((value) => value.result);
  }


  return {
    beginPortableTransfer,
    getActivePortableTransfer,
    getPortableTransfer,
    updatePortableTransfer,
    readPortableStorePage,
    writePortableStore,
    restoreFavoriteBlob,
    restoreRefinementAssetBlob,
    getCreativeAssetBlobForTransfer,
    restoreCreativeAssetBlob,
    inspectPortableRestoreProgress,
    clearPortableRestoreTarget
  };
}
