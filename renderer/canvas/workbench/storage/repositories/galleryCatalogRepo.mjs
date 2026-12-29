import { classifyMediaType, createAssetPage, MAX_THUMBNAIL_CACHE_BYTES, normalizeTags } from "../../domain/assetCatalog.mjs";

export function createGalleryCatalogRepository({
  databasePromise,
  idbKeyRange,
  runTransaction,
  RESULT_INDEX_VERSION,
  SHA256_PATTERN,
  SAFE_STORED_ID,
  resultIndexProjectKey,
  loadProjectBatches,
  assertProjectIndexSummaries,
  assertProjectResultIndexEntries,
  assertThumbnailCacheKey,
  assertThumbnailCacheMetadata,
  assertStoredId,
  assertPlainRecord,
  assertFavoriteRecord,
  assertCollectionRecord,
  validatePatch,
  namedStoreError,
  collectionFavoriteKey,
  favoriteUseKey,
  favoriteBlockers,
  readFavoriteBlockerData
}) {
  function listBatchMetadata() {
    return runTransaction(databasePromise, "batches", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("batches").getAll();
      request.onsuccess = () => {
        result = request.result
          .filter((batch) => typeof batch.batchId === "string" && typeof batch.projectId === "string")
          .map((batch) => ({
            batchId: batch.batchId,
            projectId: batch.projectId,
            taskIds: Array.isArray(batch.taskIds) ? batch.taskIds.filter((id) => typeof id === "string") : []
          }));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listResultTags() {
    return runTransaction(databasePromise, "resultTags", "readonly", (transaction) => {
      let result = {};
      const request = transaction.objectStore("resultTags").getAll();
      request.onsuccess = () => {
        result = Object.fromEntries(request.result.map((entry) => [entry.key, entry.tags]));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function setResultTags(projectId, resultId, tags) {
    assertStoredId(projectId, "来源画布");
    assertStoredId(resultId, "结果");
    if (!Array.isArray(tags) || tags.length > 100 || tags.some((tag) => typeof tag !== "string" || tag.length > 128)) {
      throw new TypeError("结果标签列表无效。");
    }
    const normalizedTags = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
    const key = JSON.stringify([projectId, resultId]);
    return runTransaction(databasePromise, "resultTags", "readwrite", (transaction) => {
      const store = transaction.objectStore("resultTags");
      if (!normalizedTags.length) store.delete(key);
      else store.put({ key, projectId, resultId, tags: normalizedTags });
      return normalizedTags;
    });
  }

  function findStaleProjectIndexes(summaries) {
    const normalized = assertProjectIndexSummaries(summaries);
    return runTransaction(databasePromise, "resultIndex", "readonly", (transaction, abort) => {
      const store = transaction.objectStore("resultIndex");
      const stale = [];
      let remaining = normalized.length;
      let result = stale;
      if (!remaining) return { get result() { return result; } };
      for (const summary of normalized) {
        const request = store.get(resultIndexProjectKey(summary.id));
        request.onsuccess = () => {
          const current = request.result;
          if (summary.updatedAt === null || current?.recordType !== "project-summary"
            || current.indexVersion !== RESULT_INDEX_VERSION || current.projectUpdatedAt !== summary.updatedAt) stale.push(summary);
          remaining -= 1;
          if (!remaining) result = stale;
        };
        request.onerror = () => abort(request.error || new Error("画布结果索引版本读取失败。"));
      }
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function replaceProjectResultIndex(summary, entries) {
    const [normalizedSummary] = assertProjectIndexSummaries([summary]);
    const rows = assertProjectResultIndexEntries(normalizedSummary.id, entries);
    return runTransaction(databasePromise, "resultIndex", "readwrite", (transaction, abort) => {
      const store = transaction.objectStore("resultIndex");
      const range = typeof idbKeyRange?.only === "function" ? idbKeyRange.only(normalizedSummary.id) : undefined;
      const request = store.index("byProjectId").openCursor(range);
      request.onsuccess = (event) => {
        const cursor = event.target?.result;
        if (cursor) {
          if (cursor.value.projectId === normalizedSummary.id) cursor.delete();
          cursor.continue();
          return;
        }
        try {
          store.put({
            resultId: resultIndexProjectKey(normalizedSummary.id),
            projectId: normalizedSummary.id,
            recordType: "project-summary",
            indexVersion: RESULT_INDEX_VERSION,
            projectUpdatedAt: normalizedSummary.updatedAt,
            updatedAt: typeof normalizedSummary.updatedAt === "number" ? normalizedSummary.updatedAt : 0
          });
          for (const row of rows) store.put(row);
        } catch (error) {
          abort(error);
        }
      };
      request.onerror = () => abort(request.error || new Error("画布结果索引重建失败。"));
      return true;
    });
  }

  function listProjectResultIndexPage(filters = {}, projectIds) {
    if (!Array.isArray(projectIds) || projectIds.length > 10000) throw new TypeError("画布结果索引范围无效。");
    const scopedProjectIds = projectIds.map((id) => assertStoredId(id, "来源画布"));
    if (new Set(scopedProjectIds).size !== scopedProjectIds.length) throw new TypeError("画布结果索引范围不能重复。");
    assertPlainRecord(filters, "画布结果筛选条件");
    const page = createAssetPage(filters);
    const selectedProjectIds = filters.projectId
      ? scopedProjectIds.filter((id) => id === filters.projectId)
      : scopedProjectIds;

    return runTransaction(databasePromise, ["resultIndex", "resultTags", "batches"], "readonly", (transaction, abort) => {
      const resultStore = transaction.objectStore("resultIndex");
      const tagStore = transaction.objectStore("resultTags");
      const batchCache = new Map();
      let projectOffset = 0;
      let result;

      const readProject = () => {
        if (projectOffset >= selectedProjectIds.length) {
          result = page.finish();
          return;
        }
        const projectId = selectedProjectIds[projectOffset++];
        const range = typeof idbKeyRange?.only === "function" ? idbKeyRange.only(projectId) : undefined;
        const cursorRequest = resultStore.index("byProjectId").openCursor(range);
        cursorRequest.onsuccess = (event) => {
          const cursor = event.target?.result;
          if (!cursor) {
            readProject();
            return;
          }
          const record = cursor.value;
          if (record?.projectId !== projectId || record.recordType !== "result") {
            cursor.continue();
            return;
          }

          const consumeWithBatches = (batches) => {
            const tagRequest = tagStore.get(JSON.stringify([record.projectId, record.nodeId]));
            tagRequest.onsuccess = () => {
              try {
                const batchIds = [...(batches.get(record.taskId) || [])];
                const { recordType, projectUpdatedAt, updatedAt, ordinal, ...metadata } = record;
                const entry = {
                  ...metadata,
                  resultId: record.nodeId,
                  tags: normalizeTags(Array.isArray(tagRequest.result?.tags) ? tagRequest.result.tags : []),
                  batchIds
                };
                page.add(entry);
                cursor.continue();
              } catch (error) {
                abort(error);
              }
            };
            tagRequest.onerror = () => abort(tagRequest.error || new Error("画布结果标签读取失败。"));
          };

          loadProjectBatches(transaction, projectId, batchCache, consumeWithBatches, abort);
        };
        cursorRequest.onerror = () => abort(cursorRequest.error || new Error("画布结果索引分页失败。"));
      };

      readProject();
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getProjectResultMetadataByIds(references) {
    if (!Array.isArray(references) || references.length > 10000) throw new TypeError("画布结果编号列表无效。");
    const normalized = references.map((reference) => {
      assertPlainRecord(reference, "画布结果编号");
      if (Object.keys(reference).some((key) => !["projectId", "resultId"].includes(key))) throw new TypeError("画布结果编号字段无效。");
      return {
        projectId: assertStoredId(reference.projectId, "来源画布"),
        resultId: assertStoredId(reference.resultId, "结果")
      };
    });
    return runTransaction(databasePromise, ["resultIndex", "resultTags", "batches"], "readonly", (transaction, abort) => {
      const store = transaction.objectStore("resultIndex");
      const tagStore = transaction.objectStore("resultTags");
      const batchCache = new Map();
      const result = Array(normalized.length).fill(null);
      if (!normalized.length) return { get result() { return result; } };
      normalized.forEach((reference, index) => {
        const request = store.get(JSON.stringify([reference.projectId, reference.resultId]));
        request.onsuccess = () => {
          const row = request.result;
          if (row?.recordType === "result") {
            const { recordType, projectUpdatedAt, updatedAt, ordinal, ...metadata } = row;
            let batchRows;
            let tags;
            let completedParts = 0;
            const completePart = () => {
              completedParts += 1;
              if (completedParts !== 2) return;
              const batchIds = [...(batchRows.get(row.taskId) || [])];
              result[index] = { ...metadata, resultId: row.nodeId, tags, batchIds };
            };
            const tagRequest = tagStore.get(JSON.stringify([reference.projectId, reference.resultId]));
            tagRequest.onsuccess = () => {
              tags = normalizeTags(Array.isArray(tagRequest.result?.tags) ? tagRequest.result.tags : []);
              completePart();
            };
            tagRequest.onerror = () => abort(tagRequest.error || new Error("画布结果标签读取失败。"));
            loadProjectBatches(transaction, reference.projectId, batchCache, (batches) => { batchRows = batches; completePart(); }, abort);
          }
        };
        request.onerror = () => abort(request.error || new Error("画布结果编号读取失败。"));
      });
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listFavoriteMetadataPage(filters = {}) {
    assertPlainRecord(filters, "收藏素材筛选条件");
    const page = createAssetPage(filters);
    return runTransaction(databasePromise, "savedFavorites", "readonly", (transaction, abort) => {
      const store = transaction.objectStore("savedFavorites");
      const cursorRequest = store.openCursor();
      let result;
      cursorRequest.onsuccess = (event) => {
        const cursor = event.target?.result;
        if (!cursor) {
          result = page.finish();
          return;
        }
        try {
          const record = cursor.value;
          const sourceRefs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
          const sourceRatios = [...new Set(sourceRefs.map((source) => source.parameters?.aspectRatio).filter((ratio) => typeof ratio === "string"))];
          const firstSource = sourceRefs[0] || {};
          const metadata = {
            ...record,
            origin: "favorite",
            type: record.type || classifyMediaType(record.mimeType),
            projectId: firstSource.projectId || null,
            projectIds: [...new Set(sourceRefs.map((source) => source.projectId).filter((id) => typeof id === "string"))],
            date: record.savedAt ?? null,
            aspectRatio: sourceRatios[0] ?? null,
            aspectRatios: sourceRatios,
            batchIds: [...new Set(sourceRefs.flatMap((source) => Array.isArray(source.batchIds) ? source.batchIds : []))],
            tags: normalizeTags(record.tags || [])
          };
          page.add(metadata, record);
          cursor.continue();
        } catch (error) {
          abort(error);
        }
      };
      cursorRequest.onerror = () => abort(cursorRequest.error || new Error("收藏素材分页读取失败。"));
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getFavoriteMetadataByIds(ids) {
    if (!Array.isArray(ids) || ids.length > 10000) throw new TypeError("收藏素材编号列表无效。");
    const normalized = ids.map((id) => assertStoredId(id, "收藏素材"));
    return runTransaction(databasePromise, "savedFavorites", "readonly", (transaction, abort) => {
      const store = transaction.objectStore("savedFavorites");
      const result = Array(normalized.length).fill(null);
      if (!normalized.length) return { get result() { return result; } };
      normalized.forEach((id, index) => {
        const request = store.get(id);
        request.onsuccess = () => { result[index] = request.result || null; };
        request.onerror = () => abort(request.error || new Error("收藏素材编号读取失败。"));
      });
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listFavoriteMetadata() {
    return runTransaction(databasePromise, "savedFavorites", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("savedFavorites").getAll();
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function findFavoritesByHash(sha256) {
    if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) throw new TypeError("收藏素材摘要无效。");
    return runTransaction(databasePromise, "savedFavorites", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("savedFavorites").index("sha256").getAll(sha256);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getFavorite(id) {
    assertStoredId(id, "收藏素材");
    return runTransaction(databasePromise, "savedFavorites", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("savedFavorites").get(id);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function loadFavoriteBlob(id) {
    assertStoredId(id, "收藏素材");
    return runTransaction(databasePromise, "savedFavoriteBlobs", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("savedFavoriteBlobs").get(id);
      request.onsuccess = () => { result = request.result?.blob; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getThumbnailCache(cacheKey) {
    assertThumbnailCacheKey(cacheKey);
    return runTransaction(databasePromise, "thumbnailCache", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("thumbnailCache");
      const request = store.get(cacheKey);
      request.onsuccess = () => {
        if (!request.result) return;
        result = { ...request.result, lastUsedAt: Date.now() };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function saveThumbnailCache(record, blob) {
    assertThumbnailCacheMetadata(record, blob);
    const saved = { ...record, blob: blob.slice(0, blob.size, blob.type) };
    return runTransaction(databasePromise, "thumbnailCache", "readwrite", (transaction) => {
      transaction.objectStore("thumbnailCache").put(saved);
      return saved;
    });
  }

  function pruneThumbnailCache(maxBytes = MAX_THUMBNAIL_CACHE_BYTES) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_THUMBNAIL_CACHE_BYTES) {
      throw new RangeError("缩略图缓存容量无效。");
    }
    return runTransaction(databasePromise, "thumbnailCache", "readwrite", (transaction, abort) => {
      let result = { deletedCount: 0, deletedBytes: 0, totalBytes: 0 };
      const store = transaction.objectStore("thumbnailCache");
      const index = store.index("lastUsedAt");
      let totalBytes = 0;
      const scan = index.openCursor();
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (cursor) {
          const entry = cursor.value;
          totalBytes += Number.isSafeInteger(entry?.blobSize) ? entry.blobSize : entry?.blob?.size || 0;
          cursor.continue();
          return;
        }
        if (totalBytes <= maxBytes) {
          result = { deletedCount: 0, deletedBytes: 0, totalBytes };
          return;
        }
        let deletedCount = 0;
        let deletedBytes = 0;
        const evict = index.openCursor();
        evict.onerror = () => abort(evict.error || new Error("缩略图缓存修剪失败。"));
        evict.onsuccess = () => {
          const oldest = evict.result;
          if (!oldest || totalBytes <= maxBytes) {
            result = { deletedCount, deletedBytes, totalBytes };
            return;
          }
          const entry = oldest.value;
          const size = Number.isSafeInteger(entry?.blobSize) ? entry.blobSize : entry?.blob?.size || 0;
          oldest.delete();
          totalBytes -= size;
          deletedBytes += size;
          deletedCount += 1;
          oldest.continue();
        };
      };
      scan.onerror = () => abort(scan.error || new Error("缩略图缓存容量读取失败。"));
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  async function createFavorite(record, blob) {
    assertFavoriteRecord(record);
    if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== record.size || blob.type !== record.mimeType) {
      throw new TypeError("收藏原图必须是与元数据匹配的独立图片 Blob。");
    }
    try {
      const firstByte = await blob.slice(0, 1).arrayBuffer();
      if (!(firstByte instanceof ArrayBuffer) || firstByte.byteLength !== 1) throw new Error("unreadable");
    } catch {
      throw new TypeError("收藏原图不可读取。");
    }
    const metadata = structuredClone(record);
    const savedBlob = blob.slice(0, blob.size, blob.type);
    return runTransaction(databasePromise, ["savedFavorites", "savedFavoriteBlobs"], "readwrite", (transaction) => {
      transaction.objectStore("savedFavorites").add(metadata);
      transaction.objectStore("savedFavoriteBlobs").add({ id: record.id, blob: savedBlob });
      return metadata;
    });
  }

  function updateFavorite(id, patch) {
    assertStoredId(id, "收藏素材");
    validatePatch(patch, new Set(["name", "tags", "sourceRefs", "updatedAt"]), "收藏素材更新");
    return runTransaction(databasePromise, "savedFavorites", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("savedFavorites");
      const request = store.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        const updated = { ...request.result, ...structuredClone(patch), id };
        try {
          assertFavoriteRecord(updated);
          store.put(updated);
          result = updated;
        } catch (error) {
          abort(error);
        }
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createCollection(record) {
    assertCollectionRecord(record);
    const stored = structuredClone(record);
    return runTransaction(databasePromise, "collections", "readwrite", (transaction) => {
      transaction.objectStore("collections").add(stored);
      return stored;
    });
  }

  function listCollections() {
    return runTransaction(databasePromise, "collections", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("collections").getAll();
      request.onsuccess = () => { result = request.result.sort((left, right) => left.sortOrder - right.sortOrder); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listCollectionFavorites(collectionId) {
    assertStoredId(collectionId, "素材集合");
    return runTransaction(databasePromise, "collectionFavorites", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("collectionFavorites").index("byCollectionId").getAll(collectionId);
      request.onsuccess = () => { result = request.result.map((entry) => entry.favoriteId).sort(); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updateCollection(id, patch) {
    assertStoredId(id, "素材集合");
    validatePatch(patch, new Set(["name", "tags", "sortOrder", "updatedAt"]), "素材集合更新");
    return runTransaction(databasePromise, "collections", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("collections");
      const request = store.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        const updated = { ...request.result, ...structuredClone(patch), id };
        try {
          assertCollectionRecord(updated);
          store.put(updated);
          result = updated;
        } catch (error) {
          abort(error);
        }
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function reorderCollections(ids) {
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => typeof id !== "string" || !SAFE_STORED_ID.test(id)) || new Set(ids).size !== ids.length) {
      throw new TypeError("素材集合顺序无效。");
    }
    return runTransaction(databasePromise, "collections", "readwrite", (transaction, abort) => {
      let result = [];
      const store = transaction.objectStore("collections");
      const request = store.getAll();
      request.onsuccess = () => {
        const records = request.result;
        const byId = new Map(records.map((entry) => [entry.id, entry]));
        if (ids.some((id) => !byId.has(id))) {
          abort(namedStoreError("NotFoundError", "素材集合顺序包含不存在的集合。"));
          return;
        }
        ids.forEach((id, index) => {
          const updated = { ...byId.get(id), sortOrder: index, updatedAt: Date.now() };
          store.put(updated);
          result.push(updated);
        });
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function moveFavoritesToCollection(favoriteIds, collectionId) {
    if (!Array.isArray(favoriteIds) || favoriteIds.length > 1000
      || favoriteIds.some((id) => typeof id !== "string" || !SAFE_STORED_ID.test(id)) || new Set(favoriteIds).size !== favoriteIds.length) {
      throw new TypeError("收藏素材编号列表无效。");
    }
    assertStoredId(collectionId, "素材集合");
    return runTransaction(databasePromise, ["savedFavorites", "collections", "collectionFavorites"], "readwrite", (transaction, abort) => {
      let pending = 3;
      let favorites;
      let collection;
      let relations;
      let result = 0;
      const apply = () => {
        if (--pending !== 0) return;
        if (!collection) {
          abort(namedStoreError("NotFoundError", "找不到素材集合。"));
          return;
        }
        const favoritesById = new Map(favorites.map((favorite) => [favorite.id, favorite]));
        if (favoriteIds.some((id) => !favoritesById.has(id))) {
          abort(namedStoreError("NotFoundError", "找不到要加入集合的收藏素材。"));
          return;
        }
        const relationStore = transaction.objectStore("collectionFavorites");
        for (const relation of relations) if (favoriteIds.includes(relation.favoriteId)) relationStore.delete(relation.key);
        for (const favoriteId of favoriteIds) relationStore.put({
          key: collectionFavoriteKey(collectionId, favoriteId), collectionId, favoriteId, addedAt: Date.now()
        });
        result = favoriteIds.length;
      };
      const favoriteRequest = transaction.objectStore("savedFavorites").getAll();
      favoriteRequest.onsuccess = () => { favorites = favoriteRequest.result; apply(); };
      const collectionRequest = transaction.objectStore("collections").get(collectionId);
      collectionRequest.onsuccess = () => { collection = collectionRequest.result; apply(); };
      const relationRequest = transaction.objectStore("collectionFavorites").getAll();
      relationRequest.onsuccess = () => { relations = relationRequest.result; apply(); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function removeFavoritesFromCollection(favoriteIds, collectionId) {
    if (!Array.isArray(favoriteIds) || favoriteIds.length > 1000
      || favoriteIds.some((id) => typeof id !== "string" || !SAFE_STORED_ID.test(id))) throw new TypeError("收藏素材编号列表无效。");
    assertStoredId(collectionId, "素材集合");
    return runTransaction(databasePromise, "collectionFavorites", "readwrite", (transaction) => {
      let result = 0;
      const store = transaction.objectStore("collectionFavorites");
      const request = store.index("byCollectionId").getAll(collectionId);
      request.onsuccess = () => {
        const selected = request.result.filter((entry) => favoriteIds.includes(entry.favoriteId));
        for (const entry of selected) store.delete(entry.key);
        result = selected.length;
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function registerFavoriteUse({ favoriteId, kind, ownerId, label } = {}) {
    assertStoredId(favoriteId, "收藏素材");
    if (!new Set(["template", "batch", "export", "run"]).has(kind)) throw new TypeError("收藏素材占用类型无效。");
    assertStoredId(ownerId, "占用对象");
    if (label !== undefined && (typeof label !== "string" || label.length > 256)) throw new TypeError("占用对象名称无效。");
    const record = { key: favoriteUseKey(favoriteId, kind, ownerId), favoriteId, kind, ownerId, ...(label ? { label } : {}) };
    return runTransaction(databasePromise, "favoriteUses", "readwrite", (transaction) => {
      transaction.objectStore("favoriteUses").put(record);
      return record;
    });
  }

  function removeFavoriteUse({ favoriteId, kind, ownerId } = {}) {
    assertStoredId(favoriteId, "收藏素材");
    if (!new Set(["template", "batch", "export", "run"]).has(kind)) throw new TypeError("收藏素材占用类型无效。");
    assertStoredId(ownerId, "占用对象");
    return runTransaction(databasePromise, "favoriteUses", "readwrite", (transaction) => {
      transaction.objectStore("favoriteUses").delete(favoriteUseKey(favoriteId, kind, ownerId));
      return true;
    });
  }

  function listFavoriteBlockers(id) {
    assertStoredId(id, "收藏素材");
    return runTransaction(databasePromise, ["collectionFavorites", "favoriteUses", "workflowTemplateRevisions", "batches", "batchItems", "workflowRuns"], "readonly", (transaction) => {
      let result = [];
      readFavoriteBlockerData(transaction, (data) => {
        result = favoriteBlockers(id, {
          collectionLinks: data.collectionFavorites,
          uses: data.favoriteUses,
          revisions: data.workflowTemplateRevisions,
          batches: data.batches,
          batchItems: data.batchItems,
          runs: data.workflowRuns
        });
      });
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function deleteFavorite(id) {
    assertStoredId(id, "收藏素材");
    const storeNames = ["savedFavorites", "savedFavoriteBlobs", "collectionFavorites", "favoriteUses", "workflowTemplateRevisions", "batches", "batchItems", "workflowRuns"];
    return runTransaction(databasePromise, storeNames, "readwrite", (transaction, abort) => {
      let result;
      readFavoriteBlockerData(transaction, (data) => {
        const blockers = favoriteBlockers(id, {
          collectionLinks: data.collectionFavorites,
          uses: data.favoriteUses,
          revisions: data.workflowTemplateRevisions,
          batches: data.batches,
          batchItems: data.batchItems,
          runs: data.workflowRuns
        });
        if (blockers.length) {
          result = { deleted: false, blockedBy: blockers, deletedObjects: [] };
          return;
        }
        const favorites = transaction.objectStore("savedFavorites");
        const blobs = transaction.objectStore("savedFavoriteBlobs");
        let pending = 2;
        let favorite;
        let blob;
        const complete = () => {
          if (--pending !== 0) return;
          if (!favorite) {
            result = { deleted: false, blockedBy: [], deletedObjects: [] };
            return;
          }
          favorites.delete(id);
          blobs.delete(id);
          result = {
            deleted: true,
            blockedBy: [],
            deletedObjects: [
              { kind: "favorite-metadata", id },
              ...(blob ? [{ kind: "saved-blob", id }] : [])
            ]
          };
        };
        const favoriteRequest = favorites.get(id);
        favoriteRequest.onsuccess = () => { favorite = favoriteRequest.result; complete(); };
        const blobRequest = blobs.get(id);
        blobRequest.onsuccess = () => { blob = blobRequest.result; complete(); };
      }, abort);
      return { get result() { return result; } };
    }).then((value) => value.result);
  }


  return {
    listBatchMetadata,
    listResultTags,
    setResultTags,
    findStaleProjectIndexes,
    replaceProjectResultIndex,
    listProjectResultIndexPage,
    getProjectResultMetadataByIds,
    listFavoriteMetadataPage,
    getFavoriteMetadataByIds,
    listFavoriteMetadata,
    findFavoritesByHash,
    getFavorite,
    loadFavoriteBlob,
    getThumbnailCache,
    saveThumbnailCache,
    pruneThumbnailCache,
    createFavorite,
    updateFavorite,
    createCollection,
    listCollections,
    listCollectionFavorites,
    updateCollection,
    reorderCollections,
    moveFavoritesToCollection,
    removeFavoritesFromCollection,
    registerFavoriteUse,
    removeFavoriteUse,
    listFavoriteBlockers,
    deleteFavorite
  };
}
