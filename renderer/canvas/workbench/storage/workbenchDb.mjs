import { createWorkflowTemplate } from "../domain/workflowTemplate.mjs";
import { assertThumbnailSize, classifyMediaType, filterAssetMetadata, MAX_THUMBNAIL_CACHE_BYTES, normalizeTags, readBlobFingerprint, thumbnailCacheKey } from "../domain/assetCatalog.mjs";

const DATABASE_NAME = "huajing-workbench";
const DATABASE_VERSION = 8;
const PORTABLE_DATA_STORES = Object.freeze([
  "batches", "batchItems", "commandJournal", "workflowTemplates", "workflowTemplateRevisions", "workflowRuns",
  "savedFavorites", "savedFavoriteBlobs", "collections", "collectionFavorites", "resultTags", "favoriteUses",
  "refinementJobs", "refinementTiles", "refinementAssets", "compositionAttempts", "creativeProjects", "creativeVersions",
  "creativeAssets", "creativeAssetBlobs", "flowDefinitions", "creativeRuns", "creativeOperations", "reviewDecisions", "deliverySets",
  "creationRecipes", "recipeBatchRuns", "recipeBatchItems", "textLayers"
]);
const PORTABLE_RESTORE_ORIGIN = "huajing-workbench-backup/v1";
const MAX_ASSET_RPC_BYTES = 64 * 1024 * 1024;
const ASSET_RPC_CHUNK_BYTES = 1024 * 1024;
const MAX_CREATIVE_ASSET_STAGING_BYTES = MAX_ASSET_RPC_BYTES;
const MAX_FAVORITE_BLOB_RPC_BYTES = 32 * 1024 * 1024;
const FAVORITE_BLOB_RPC_CHUNK_BYTES = 256 * 1024;
const MAX_REFINEMENT_ASSET_BYTES = 64 * 1024 * 1024;
const REFINEMENT_ASSET_RPC_CHUNK_BYTES = 256 * 1024;
const MAX_REFINEMENT_ASSET_STAGING_BYTES = 64 * 1024 * 1024;
const CREATIVE_ASSET_RPC_CHUNK_BYTES = 1024 * 1024;
const MAX_CREATIVE_RECORD_BYTES = 1024 * 1024;
const MAX_CREATIVE_JSON_DEPTH = 32;
const MAX_CREATIVE_JSON_NODES = 20000;
const MAX_THUMBNAIL_BLOB_RPC_BYTES = 16 * 1024 * 1024;
const favoriteBlobWriteTransfers = new Map();
const refinementAssetWriteTransfers = new Map();
const creativeAssetBlobWriteTransfers = new Map();
const databaseLifecycles = new WeakMap();

function ensureObjectStore(database, name, options, indexes = []) {
  if (database.objectStoreNames.contains(name)) return;
  const store = database.createObjectStore(name, options);
  for (const [indexName, keyPath, indexOptions] of indexes) store.createIndex(indexName, keyPath, indexOptions || { unique: false });
}

function refinementJobTimestamp(job) {
  if (typeof job?.updatedAt === "number" && Number.isFinite(job.updatedAt)) return job.updatedAt;
  if (typeof job?.createdAt === "number" && Number.isFinite(job.createdAt)) return job.createdAt;
  return 0;
}

function openDatabase(indexedDB, lifecycle) {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    try {
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      lifecycle.openFailed(error);
      reject(error);
      return;
    }

    request.onupgradeneeded = (event) => {
      const database = request.result;
      const hadRefinementJobs = database.objectStoreNames.contains("refinementJobs");
      ensureObjectStore(database, "batches", { keyPath: "batchId" }, [
        ["updatedAt", "updatedAt"], ["projectId", "projectId"]
      ]);
      ensureObjectStore(database, "batchItems", { keyPath: "key" }, [
        ["byBatchId", "batchId"], ["projectId", "projectId"], ["taskId", "taskId"]
      ]);
      ensureObjectStore(database, "commandJournal", { keyPath: "commandId" }, [
        ["byBatchId", "batchId"], ["stage", "stage"]
      ]);
      ensureObjectStore(database, "workflowTemplates", { keyPath: "templateId" });
      ensureObjectStore(database, "workflowTemplateRevisions", { keyPath: ["templateId", "revision"] }, [
        ["byTemplateId", "templateId"]
      ]);
      ensureObjectStore(database, "workflowRuns", { keyPath: "workflowId" });
      ensureObjectStore(database, "savedFavorites", { keyPath: "id" }, [
        ["sha256", "sha256"], ["updatedAt", "updatedAt"]
      ]);
      ensureObjectStore(database, "savedFavoriteBlobs", { keyPath: "id" });
      ensureObjectStore(database, "collections", { keyPath: "id" }, [
        ["sortOrder", "sortOrder"]
      ]);
      ensureObjectStore(database, "collectionFavorites", { keyPath: "key" }, [
        ["byFavoriteId", "favoriteId"], ["byCollectionId", "collectionId"]
      ]);
      ensureObjectStore(database, "resultTags", { keyPath: "key" }, [
        ["byProjectId", "projectId"], ["byResultId", "resultId"]
      ]);
      ensureObjectStore(database, "favoriteUses", { keyPath: "key" }, [
        ["byFavoriteId", "favoriteId"]
      ]);
      ensureObjectStore(database, "transferJournal", { keyPath: "transferId" }, [
        ["status", "status"], ["updatedAt", "updatedAt"]
      ]);
      ensureObjectStore(database, "refinementJobs", { keyPath: "jobId" }, [["updatedAt", "updatedAt"]]);
      if (hadRefinementJobs) {
        const store = event.target?.transaction?.objectStore("refinementJobs");
        if (store && !store.indexNames.contains("updatedAt")) store.createIndex("updatedAt", "updatedAt", { unique: false });
        if (store && event.oldVersion < 5) {
          const cursorRequest = store.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            if (typeof cursor.value?.updatedAt !== "number" || !Number.isFinite(cursor.value.updatedAt)) {
              cursor.update({ ...cursor.value, updatedAt: refinementJobTimestamp(cursor.value) });
            }
            cursor.continue();
          };
        }
      }
      ensureObjectStore(database, "refinementTiles", { keyPath: "key" }, [
        ["byJobId", "jobId"], ["byJobStatus", ["jobId", "status"]]
      ]);
      ensureObjectStore(database, "refinementAssets", { keyPath: "assetId" }, [
        ["byJobId", "jobId"], ["sha256", "sha256"], ["role", "role"]
      ]);
      ensureObjectStore(database, "compositionAttempts", { keyPath: "compositionId" }, [
        ["byJobId", "jobId"], ["status", "status"]
      ]);
      ensureObjectStore(database, "creativeProjects", { keyPath: "id" });
      ensureObjectStore(database, "creativeVersions", { keyPath: "id" });
      ensureObjectStore(database, "creativeAssets", { keyPath: "id" }, [["blobId", "blobId"]]);
      ensureObjectStore(database, "creativeAssetBlobs", { keyPath: "blobId" }, [["sha256", "sha256"]]);
      ensureObjectStore(database, "flowDefinitions", { keyPath: "id" });
      ensureObjectStore(database, "creativeRuns", { keyPath: "id" });
      ensureObjectStore(database, "creativeOperations", { keyPath: "id" });
      ensureObjectStore(database, "reviewDecisions", { keyPath: "id" });
      ensureObjectStore(database, "deliverySets", { keyPath: "id" });
      ensureObjectStore(database, "creationRecipes", { keyPath: "recipeId" }, [["updatedAt", "updatedAt"]]);
      ensureObjectStore(database, "recipeBatchRuns", { keyPath: "batchRunId" }, [
        ["updatedAt", "updatedAt"], ["recipeId", "recipeId"]
      ]);
      ensureObjectStore(database, "recipeBatchItems", { keyPath: "key" }, [
        ["byBatchRunId", "batchRunId"], ["byBatchStatus", ["batchRunId", "stage"]]
      ]);
      ensureObjectStore(database, "textLayers", { keyPath: "layerId" }, [
        ["byProjectId", "projectId"], ["byTargetKey", "targetKey"], ["updatedAt", "updatedAt"]
      ]);
      ensureObjectStore(database, "resultIndex", { keyPath: "resultId" }, [
        ["byProjectId", "projectId"], ["updatedAt", "updatedAt"]
      ]);
      ensureObjectStore(database, "thumbnailCache", { keyPath: "cacheKey" }, [
        ["sha256", "sha256"], ["lastUsedAt", "lastUsedAt"]
      ]);
    };
    request.onblocked = (event) => {
      if (settled) return;
      settled = true;
      const error = new Error("工作台数据库升级被其他窗口阻止，请关闭其他画境窗口后重试。");
      lifecycle.blocked(event, error);
      lifecycle.openFailed(error);
      reject(error);
    };
    request.onsuccess = () => {
      const database = request.result;
      if (settled) {
        database.close();
        return;
      }
      settled = true;
      database.onversionchange = (event) => lifecycle.versionchange(event);
      lifecycle.opened(database);
      resolve(database);
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      const error = request.error || new Error("Could not open the workbench database.");
      lifecycle.openFailed(error);
      reject(error);
    };
  });
}

function requestResult(request) {
  return () => request.result ?? null;
}

function runTransaction(databasePromise, storeNames, mode, issueRequests, { allowDuringTransfer = false, transferId } = {}) {
  const lifecycle = databaseLifecycles.get(databasePromise);
  let release;
  try {
    release = lifecycle?.accept();
  } catch (error) {
    return Promise.reject(error);
  }
  return databasePromise.then((database) => {
    const names = mode === "readwrite" ? [...new Set([...(Array.isArray(storeNames) ? storeNames : [storeNames]), "transferJournal"])] : storeNames;
    const transaction = database.transaction(names, mode);
    let result;
    let transactionError = null;

    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => {
        // Some writes populate their result in an IndexedDB success callback.
        // Read that result only after commit, before crossing the desktop bridge.
        try { resolve(typeof result === "function" ? result() : result); }
        catch (error) { reject(error); }
      };
      transaction.onerror = (event) => {
        transactionError = event.target?.error || transaction.error || transactionError;
      };
      transaction.onabort = () => reject(transactionError || transaction.error || new Error("Workbench database transaction aborted."));

      const abort = (error) => {
        transactionError = error;
        try {
          transaction.abort();
        } catch {
          reject(error);
        }
      };

      const issue = () => {
        try {
          result = issueRequests(transaction, abort);
        } catch (error) {
          abort(error);
        }
      };
      if (mode !== "readwrite" || allowDuringTransfer) {
        issue();
        return;
      }
      const request = transaction.objectStore("transferJournal").getAll();
      request.onsuccess = () => {
        const active = request.result.filter((record) => ["in_progress", "blocked"].includes(record?.status));
        if (active.length) {
          abort(new Error("备份恢复尚未结束，工作台写入已暂停。请先继续恢复或明确放弃本次恢复。"));
          return;
        }
        issue();
      };
      request.onerror = () => abort(request.error || new Error("备份恢复状态读取失败，工作台写入已暂停。"));
    });
  }).finally(() => release?.());
}

function createDatabaseLifecycle(onLifecycle) {
  let accepting = true;
  let closeRequested = false;
  let connection = null;
  let openSettled = false;
  let pending = 0;
  let closed = false;
  let closeError = new Error("工作台数据库连接已关闭。");
  let resolveClosed;
  const closePromise = new Promise((resolve) => { resolveClosed = resolve; });

  function notify(event) {
    try {
      onLifecycle?.(event);
    } catch {
      // Lifecycle feedback must not interfere with database operations.
    }
  }

  function closeWhenDrained() {
    if (!closeRequested || !openSettled || pending > 0 || closed) return;
    closed = true;
    try {
      connection?.close();
    } finally {
      connection = null;
      resolveClosed();
    }
  }

  function requestClose(error = closeError) {
    accepting = false;
    closeRequested = true;
    closeError = error;
    closeWhenDrained();
    return closePromise;
  }

  return {
    accept() {
      if (!accepting) throw closeError;
      pending += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        pending -= 1;
        closeWhenDrained();
      };
    },
    opened(database) {
      connection = database;
      openSettled = true;
      closeWhenDrained();
    },
    openFailed() {
      openSettled = true;
      closeWhenDrained();
    },
    blocked(event, error) {
      notify({ type: "blocked", oldVersion: event?.oldVersion, newVersion: event?.newVersion });
      requestClose(error);
    },
    versionchange(event) {
      const error = new Error("工作台数据库发生版本变更，当前连接已停止接收新操作。");
      notify({ type: "versionchange", oldVersion: event?.oldVersion, newVersion: event?.newVersion });
      requestClose(error);
    },
    close() {
      return requestClose();
    }
  };
}

function itemKey(batchId, itemId) {
  return JSON.stringify([batchId, itemId]);
}

function resultIndexProjectKey(projectId) {
  return `\u0000project:${projectId}`;
}

function normalizedProjectUpdatedAt(value) {
  return (typeof value === "number" && Number.isFinite(value))
    || (typeof value === "string" && value.trim())
    ? value
    : null;
}

function assertProjectIndexSummaries(summaries) {
  if (!Array.isArray(summaries) || summaries.length > 10000) throw new TypeError("画布结果索引摘要列表无效。");
  const seen = new Set();
  return summaries.map((summary) => {
    assertPlainRecord(summary, "画布结果索引摘要");
    if (Object.keys(summary).some((key) => !["id", "updatedAt"].includes(key))) throw new TypeError("画布结果索引摘要字段无效。");
    const id = assertStoredId(summary.id, "来源画布");
    if (seen.has(id)) throw new TypeError("画布结果索引摘要不能重复。");
    seen.add(id);
    const updatedAt = normalizedProjectUpdatedAt(summary.updatedAt);
    if (summary.updatedAt !== undefined && summary.updatedAt !== null && updatedAt === null) {
      throw new TypeError("画布结果索引更新时间无效。");
    }
    return { id, updatedAt };
  });
}

function assertProjectResultIndexEntries(projectId, entries) {
  const fields = new Set([
    "id", "origin", "type", "projectId", "projectName", "resultId", "nodeId", "taskId", "runId", "deliveryId",
    "assetId", "missing", "date", "aspectRatio", "parameters", "batchIds", "tags", "ordinal"
  ]);
  if (!Array.isArray(entries) || entries.length > 100000) throw new TypeError("画布结果索引条目无效。");
  const seen = new Set();
  return entries.map((entry, ordinal) => {
    assertPlainRecord(entry, "画布结果索引条目");
    if (Object.keys(entry).some((key) => !fields.has(key)) || entry.projectId !== projectId
      || typeof entry.resultId !== "string" || !entry.resultId || typeof entry.nodeId !== "string" || !entry.nodeId
      || !Number.isSafeInteger(ordinal)) throw new TypeError("画布结果索引条目字段无效。");
    const key = JSON.stringify([projectId, entry.nodeId]);
    if (entry.id !== key || seen.has(key)) throw new TypeError("画布结果索引条目不能重复或复合编号无效。");
    seen.add(key);
    assertJsonValue(entry, "画布结果索引条目");
    return {
      ...structuredClone(entry),
      resultId: key,
      recordType: "result",
      ordinal,
      updatedAt: 0
    };
  });
}

function loadProjectBatches(transaction, projectId, cache, onReady, abort) {
  const cached = cache.get(projectId);
  if (Array.isArray(cached)) {
    onReady(cached);
    return;
  }
  if (cached) {
    cached.callbacks.push(onReady);
    return;
  }
  const pending = { callbacks: [onReady] };
  cache.set(projectId, pending);
  const request = transaction.objectStore("batches").index("projectId").getAll(projectId);
  request.onsuccess = () => {
    cache.set(projectId, request.result);
    pending.callbacks.forEach((callback) => callback(request.result));
  };
  request.onerror = () => abort(request.error || new Error("画布结果批次读取失败。"));
}

const SAFE_STORED_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const STARTER_PROJECT_ID = /^project-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function assertThumbnailCacheMetadata(record, blob) {
  assertPlainRecord(record, "缩略图缓存记录");
  const allowed = new Set(["cacheKey", "sha256", "size", "version", "mimeType", "blobSize", "lastUsedAt"]);
  if (Object.keys(record).some((key) => !allowed.has(key))
    || record.cacheKey !== thumbnailCacheKey({ sha256: record.sha256, size: record.size, version: record.version })
    || typeof record.version !== "string" || record.version !== record.version.trim() || record.version.length > 128
    || typeof record.mimeType !== "string" || !record.mimeType.startsWith("image/")
    || !Number.isSafeInteger(record.blobSize) || record.blobSize < 1 || record.blobSize > MAX_THUMBNAIL_BLOB_RPC_BYTES
    || !Number.isSafeInteger(record.lastUsedAt) || record.lastUsedAt < 0) {
    throw new TypeError("缩略图缓存记录无效。");
  }
  assertThumbnailSize(record.size);
  if (blob !== undefined && (typeof Blob === "undefined" || !(blob instanceof Blob)
    || blob.size !== record.blobSize || blob.type !== record.mimeType)) {
    throw new TypeError("缩略图缓存 Blob 与记录不匹配。");
  }
  return record;
}

function assertThumbnailCacheKey(cacheKey) {
  if (typeof cacheKey !== "string" || cacheKey.length > 256) throw new TypeError("缩略图缓存编号无效。");
  const parts = cacheKey.split(":");
  if (parts.length < 3 || thumbnailCacheKey({
    sha256: parts[0], size: Number(parts[1]), version: parts.slice(2).join(":")
  }) !== cacheKey) throw new TypeError("缩略图缓存编号无效。");
  return cacheKey;
}

function assertStoredId(value, label) {
  if (typeof value !== "string" || !SAFE_STORED_ID.test(value)) throw new TypeError(`${label}编号无效。`);
  return value;
}

function assertPlainRecord(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError(`${label}格式无效。`);
  }
  return value;
}

function assertJsonValue(value, label, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label}只能包含有限数字。`);
    return;
  }
  if (!value || typeof value !== "object" || (typeof Blob !== "undefined" && value instanceof Blob)) {
    throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  }
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  }
  if (ancestors.has(value)) throw new TypeError(`${label}不能包含循环引用。`);
  ancestors.add(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) assertJsonValue(child, label, ancestors);
  ancestors.delete(value);
}

function assertCreativeJsonValue(value, label, state = { ancestors: new Set(), nodes: 0 }, depth = 0) {
  state.nodes += 1;
  if (state.nodes > MAX_CREATIVE_JSON_NODES || depth > MAX_CREATIVE_JSON_DEPTH) {
    throw new RangeError(`${label}超出结构限制。`);
  }
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") {
    if (value.length > MAX_CREATIVE_RECORD_BYTES) throw new RangeError(`${label}字段过长。`);
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label}只能包含有限数字。`);
    return;
  }
  if (!value || typeof value !== "object" || (typeof Blob !== "undefined" && value instanceof Blob)) {
    throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  }
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  }
  if (state.ancestors.has(value)) throw new TypeError(`${label}不能包含循环引用。`);
  state.ancestors.add(value);
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || keys.some((key) => key !== "length"
      && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))) {
      throw new TypeError(`${label}数组包含不支持的字段。`);
    }
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) throw new TypeError(`${label}不能包含稀疏数组。`);
      assertCreativeJsonValue(value[index], label, state, depth + 1);
    }
    state.ancestors.delete(value);
    return;
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length > MAX_CREATIVE_JSON_NODES) throw new RangeError(`${label}字段过多。`);
  for (const key of keys) {
    if (typeof key !== "string" || key.length > MAX_CREATIVE_RECORD_BYTES
      || key === "__proto__" || key === "prototype" || key === "constructor") {
      throw new TypeError(`${label}包含不支持的字段。`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError(`${label}字段必须是普通数据。`);
    }
    assertCreativeJsonValue(descriptor.value, label, state, depth + 1);
  }
  state.ancestors.delete(value);
}

function assertCreativeJsonRecord(record, label, idField = "id") {
  assertPlainRecord(record, label);
  assertCreativeJsonValue(record, label);
  const encoded = JSON.stringify(record);
  if (typeof encoded !== "string" || new TextEncoder().encode(encoded).byteLength > MAX_CREATIVE_RECORD_BYTES) {
    throw new RangeError(`${label}超过大小限制。`);
  }
  if (idField) assertStoredId(record[idField], label);
  return record;
}

function assertCreativePatch(patch, label) {
  assertCreativeJsonRecord(patch, label, null);
  if (Object.keys(patch).some((key) => ["id", "revision"].includes(key))) {
    throw new TypeError(`${label}字段无效。`);
  }
  return patch;
}

function assertCreativeAssetBlobRecord(record) {
  assertPlainRecord(record, "创作素材 Blob");
  const fields = ["blobId", "sha256", "size", "blob"];
  if (Reflect.ownKeys(record).length !== fields.length || fields.some((field) => {
    const descriptor = Object.getOwnPropertyDescriptor(record, field);
    return !descriptor?.enumerable || !Object.hasOwn(descriptor, "value");
  })) {
    throw new TypeError("创作素材 Blob 字段无效。");
  }
  assertStoredId(record.blobId, "创作素材 Blob");
  if (typeof record.sha256 !== "string" || !SHA256_PATTERN.test(record.sha256)
    || !Number.isSafeInteger(record.size) || record.size <= 0 || record.size > MAX_ASSET_RPC_BYTES
    || typeof Blob === "undefined" || !(record.blob instanceof Blob) || record.blob.size !== record.size
    || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(record.blob.type)) {
    throw new TypeError("创作素材 Blob 与摘要或大小不匹配。");
  }
  return record;
}

function assertCreativeMutableRecord(record, label) {
  assertCreativeJsonRecord(record, label);
  if (record.revision !== undefined && record.revision !== 1) throw new TypeError(`${label}初始修订号无效。`);
  return { ...structuredClone(record), revision: 1 };
}

function assertCreativeExpectedRevision(expectedRevision, label) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new TypeError(`${label}更新 CAS 参数无效。`);
}

function sortCreativeRecords(records) {
  return records.sort((left, right) => String(left.id).localeCompare(String(right.id), "en"));
}

function assertPreservedStarterProject(project) {
  if (project === null) return;
  assertPlainRecord(project, "恢复目标默认画布");
  const projectKeys = ["id", "name", "graph", "createdAt", "updatedAt"];
  if (Object.keys(project).length !== projectKeys.length || projectKeys.some((key) => !Object.hasOwn(project, key))
    || typeof project.id !== "string" || !STARTER_PROJECT_ID.test(project.id)
    || project.name !== "我的第一个画布" || !Number.isSafeInteger(project.createdAt)
    || project.updatedAt !== project.createdAt) {
    throw new TypeError("恢复目标默认画布记录无效。");
  }
  assertPlainRecord(project.graph, "恢复目标默认画布图形");
  if (Object.keys(project.graph).length !== 2 || !Object.hasOwn(project.graph, "nodes") || !Object.hasOwn(project.graph, "edges")
    || !Array.isArray(project.graph.nodes) || project.graph.nodes.length !== 0
    || !Array.isArray(project.graph.edges) || project.graph.edges.length !== 0) {
    throw new TypeError("恢复目标默认画布必须为空。");
  }
  assertJsonValue(project, "恢复目标默认画布");
}

function assertPortableTransfer(record) {
  assertPlainRecord(record, "备份恢复记录");
  assertJsonValue(record, "备份恢复记录");
  if (typeof record.transferId !== "string" || !SAFE_STORED_ID.test(record.transferId)
    || ![1, 2].includes(record.formatVersion) || !["export", "restore"].includes(record.direction)
    || typeof record.phase !== "string" || !record.phase || record.phase.length > 80
    || !["in_progress", "blocked", "complete", "abandoned"].includes(record.status)
    || typeof record.owner !== "string" || !record.owner || record.owner.length > 128
    || typeof record.restoreTarget !== "string" || !record.restoreTarget || record.restoreTarget.length > 160
    || (record.manifestSha256 !== null && (typeof record.manifestSha256 !== "string" || !SHA256_PATTERN.test(record.manifestSha256)))
    || typeof record.startedAt !== "string" || Number.isNaN(Date.parse(record.startedAt))
    || typeof record.updatedAt !== "string" || Number.isNaN(Date.parse(record.updatedAt))) {
    throw new TypeError("备份恢复记录字段无效。");
  }
  if (record.storeCursor !== null && (typeof record.storeCursor !== "object" || Array.isArray(record.storeCursor))) {
    throw new TypeError("备份恢复记录游标无效。");
  }
  if (record.assetCursor !== null && (typeof record.assetCursor !== "object" || Array.isArray(record.assetCursor))) {
    throw new TypeError("备份恢复记录素材游标无效。");
  }
  if (record.settingsMayHaveApplied !== undefined && typeof record.settingsMayHaveApplied !== "boolean") {
    throw new TypeError("备份恢复设置状态无效。");
  }
  if (record.preservedStarterProject !== undefined) {
    if (record.direction !== "restore") throw new TypeError("只有恢复记录可以保存目标默认画布。");
    assertPreservedStarterProject(record.preservedStarterProject);
  }
  if (record.featureSwitchesBefore !== undefined) {
    const legacyNames = ["workbench", "batchPlanner", "workflowRunner", "assetLibrary", "newExporter"];
    const featureCount = record.featureSwitchesBefore && typeof record.featureSwitchesBefore === "object"
      && !Array.isArray(record.featureSwitchesBefore) ? Object.keys(record.featureSwitchesBefore).length : -1;
    const names = featureCount === legacyNames.length
      ? legacyNames : [...legacyNames, "refinementRunner", "compositionEngine"];
    if (!record.featureSwitchesBefore || typeof record.featureSwitchesBefore !== "object" || Array.isArray(record.featureSwitchesBefore)
      || Object.keys(record.featureSwitchesBefore).length !== names.length
      || names.some((name) => typeof record.featureSwitchesBefore[name] !== "boolean")) {
      throw new TypeError("备份恢复前的功能设置无效。");
    }
  }
  return record;
}

function assertPortableStoreName(storeName) {
  if (typeof storeName !== "string" || !PORTABLE_DATA_STORES.includes(storeName)) throw new TypeError("备份工作台数据表无效。");
  return storeName;
}

function assertActivePortableRestore(transaction, transferId, abort, onReady) {
  const request = transaction.objectStore("transferJournal").get(transferId);
  request.onsuccess = () => {
    const transfer = request.result;
    if (!transfer || transfer.direction !== "restore" || transfer.status !== "in_progress") {
      abort(new Error("备份恢复编号或状态无效，拒绝写入。"));
      return;
    }
    onReady(transfer);
  };
  request.onerror = () => abort(request.error || new Error("备份恢复状态读取失败。"));
}

function portableStoredRecord(storeName, source) {
  if (storeName === "refinementAssets") {
    const { blob, blobRef, ...metadata } = source;
    return metadata;
  }
  if (storeName === "creativeAssetBlobs") {
    const { blob, blobRef, ...metadata } = source;
    return metadata;
  }
  return storeName === "batches"
    ? { ...source, restorePaused: true, restoreOrigin: PORTABLE_RESTORE_ORIGIN }
    : storeName === "workflowRuns"
      ? { ...source, paused: true, restorePaused: true, restoreOrigin: PORTABLE_RESTORE_ORIGIN }
      : storeName === "refinementJobs"
        ? { ...source, updatedAt: refinementJobTimestamp(source), status: "paused", restorePaused: true, restoreOrigin: PORTABLE_RESTORE_ORIGIN }
        : storeName === "refinementTiles"
          ? { ...source, status: "paused", restorePaused: true, restoreOrigin: PORTABLE_RESTORE_ORIGIN }
      : source;
}

function portableComparableRows(storeName, records) {
  if (storeName === "savedFavoriteBlobs") return records.map(({ id }) => ({ id }));
  if (storeName === "creativeAssetBlobs") return records.map((record) => portableStoredRecord(storeName, record));
  return records.map((record) => {
    const comparable = portableStoredRecord(storeName, record);
    if (storeName !== "refinementAssets" || !comparable) return comparable;
    const { blob, blobRef, ...metadata } = comparable;
    return metadata;
  });
}

function stablePortableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stablePortableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stablePortableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function portableExpectedStores(expectedStores) {
  assertPlainRecord(expectedStores, "恢复工作台快照");
  const expected = {};
  for (const storeName of PORTABLE_DATA_STORES) {
    const records = expectedStores[storeName] ?? [];
    if (!Array.isArray(records)) throw new TypeError(`恢复工作台 ${storeName} 记录无效。`);
    if (storeName !== "savedFavoriteBlobs") records.forEach((record) => assertJsonValue(record, `恢复工作台 ${storeName}`));
    expected[storeName] = records;
  }
  return expected;
}

function assertTemplateRecord(template) {
  assertPlainRecord(template, "工作流模板");
  assertJsonValue(template, "工作流模板");
  const normalized = createWorkflowTemplate(template);
  assertStoredId(normalized.templateId, "工作流模板");
  return normalized;
}

function assertRunRecord(run) {
  assertPlainRecord(run, "工作流运行记录");
  assertJsonValue(run, "工作流运行记录");
  assertStoredId(run.workflowId, "工作流运行记录");
  if (!Array.isArray(run.items)) throw new TypeError("工作流任务列表无效。");
  return run;
}

function assertFavoriteRecord(record) {
  assertPlainRecord(record, "收藏素材元数据");
  assertJsonValue(record, "收藏素材元数据");
  assertStoredId(record.id, "收藏素材");
  assertStoredId(record.assetId, "收藏素材");
  if (typeof record.name !== "string" || !record.name.trim()
    || record.type !== "image"
    || typeof record.mimeType !== "string" || !record.mimeType.toLowerCase().startsWith("image/")
    || !Number.isSafeInteger(record.size) || record.size <= 0
    || typeof record.sha256 !== "string" || !SHA256_PATTERN.test(record.sha256)
    || !Array.isArray(record.sourceRefs)
    || !Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== "string")
    || !Number.isFinite(record.savedAt) || !Number.isFinite(record.updatedAt)) {
    throw new TypeError("收藏素材元数据无效。");
  }
  return record;
}

function assertCollectionRecord(record) {
  assertPlainRecord(record, "素材集合");
  assertJsonValue(record, "素材集合");
  assertStoredId(record.id, "素材集合");
  if (typeof record.name !== "string" || !record.name.trim()
    || !Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== "string")
    || !Number.isFinite(record.sortOrder)
    || !Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt)) {
    throw new TypeError("素材集合元数据无效。");
  }
  return record;
}

function validatePatch(patch, allowed, label) {
  assertPlainRecord(patch, label);
  if (Object.keys(patch).some((key) => !allowed.has(key))) throw new TypeError(`${label}字段无效。`);
  assertJsonValue(patch, label);
}

const REFINEMENT_ROLE_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

function assertRefinementRecord(record, idField, label) {
  assertPlainRecord(record, label);
  assertJsonValue(record, label);
  assertStoredId(record[idField], label);
  return record;
}

function assertRefinementJobPageFilters(filters = {}) {
  assertPlainRecord(filters, "精修作业筛选条件");
  if (Object.keys(filters).some((key) => !["offset", "limit", "status", "projectId"].includes(key))) {
    throw new TypeError("精修作业筛选条件字段无效。");
  }
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 50;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("分页起点无效。");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RangeError("分页数量无效。");
  const normalized = { offset, limit };
  if (filters.status !== undefined) {
    if (typeof filters.status !== "string" || !filters.status || filters.status.length > 64) {
      throw new TypeError("精修作业状态筛选无效。");
    }
    normalized.status = filters.status;
  }
  if (filters.projectId !== undefined) normalized.projectId = assertStoredId(filters.projectId, "来源画布");
  return normalized;
}

function assertRefinementPatch(patch, reservedFields, label) {
  assertPlainRecord(patch, label);
  if (Object.keys(patch).some((key) => reservedFields.has(key))) throw new TypeError(`${label}字段无效。`);
  assertJsonValue(patch, label);
}

function assertRefinementAssetMetadata(asset) {
  assertPlainRecord(asset, "精修素材元数据");
  assertJsonValue(asset, "精修素材元数据");
  assertStoredId(asset.assetId, "精修素材");
  assertStoredId(asset.jobId, "精修作业");
  if (typeof asset.role !== "string" || !REFINEMENT_ROLE_PATTERN.test(asset.role)
    || typeof asset.sha256 !== "string" || !SHA256_PATTERN.test(asset.sha256)
    || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_REFINEMENT_ASSET_BYTES
    || typeof asset.mimeType !== "string" || asset.mimeType.length > 128
    || !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(asset.mimeType)) {
    throw new TypeError("精修素材元数据无效。");
  }
  return asset;
}

function sameRefinementAssetIdentity(left, right) {
  return left.assetId === right.assetId && left.jobId === right.jobId && left.role === right.role
    && left.sha256 === right.sha256 && left.size === right.size && left.mimeType === right.mimeType;
}

function refinementTileKey(jobId, tileId) {
  return JSON.stringify([jobId, tileId]);
}

function refinementAssetMetadataOnly(record) {
  if (!record) return record;
  const { blob, ...metadata } = record;
  return metadata;
}

function namedStoreError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function collectionFavoriteKey(collectionId, favoriteId) {
  return JSON.stringify([collectionId, favoriteId]);
}

function favoriteUseKey(favoriteId, kind, ownerId) {
  return JSON.stringify([favoriteId, kind, ownerId]);
}

function containsFavoriteReference(value, favoriteId) {
  if (!value || typeof value !== "object") return false;
  for (const [key, child] of Object.entries(value)) {
    if (["favoriteId", "savedFavoriteId", "savedAssetId"].includes(key) && child === favoriteId) return true;
    if (["favoriteIds", "savedFavoriteIds", "savedAssetIds", "referenceAssetIds", "sourceAssetIds"].includes(key)
      && Array.isArray(child) && child.includes(favoriteId)) return true;
    if (containsFavoriteReference(child, favoriteId)) return true;
  }
  return false;
}

function favoriteBlockers(favoriteId, { collectionLinks = [], uses = [], revisions = [], batches = [], batchItems = [], runs = [] } = {}) {
  const blockers = collectionLinks
    .filter((entry) => entry.favoriteId === favoriteId)
    .map((entry) => ({ kind: "collection", id: entry.collectionId }));
  for (const use of uses) {
    if (use.favoriteId === favoriteId) blockers.push({ kind: use.kind, id: use.ownerId, ...(use.label ? { label: use.label } : {}) });
  }
  for (const revision of revisions) {
    if (containsFavoriteReference(revision, favoriteId)) blockers.push({ kind: "template", id: revision.templateId, revision: revision.revision });
  }
  const batchById = new Map(batches.map((batch) => [batch.batchId, batch]));
  for (const item of batchItems) {
    const batch = batchById.get(item.batchId);
    if (batch && !["completed", "cancelled", "rejected", "deleted"].includes(batch.status)
      && containsFavoriteReference(item, favoriteId)) {
      blockers.push({ kind: "batch", id: batch.batchId, itemId: item.itemId });
    }
  }
  for (const envelope of runs) {
    if (containsFavoriteReference(envelope.run, favoriteId)) blockers.push({ kind: "run", id: envelope.workflowId });
  }
  const seen = new Set();
  return blockers.filter((blocker) => {
    const key = JSON.stringify(blocker);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function readFavoriteBlockerData(transaction, onReady, abort) {
  const storeNames = ["collectionFavorites", "favoriteUses", "workflowTemplateRevisions", "batches", "batchItems", "workflowRuns"];
  const data = {};
  let remaining = storeNames.length;
  for (const name of storeNames) {
    const request = transaction.objectStore(name).getAll();
    request.onsuccess = () => {
      data[name] = request.result;
      remaining -= 1;
      if (remaining === 0) {
        try { onReady(data); } catch (error) { abort?.(error); }
      }
    };
  }
}

export function createWorkbenchDb({ indexedDB = globalThis.indexedDB, idbKeyRange = globalThis.IDBKeyRange, onLifecycle } = {}) {
  if (!indexedDB || typeof indexedDB.open !== "function") {
    throw new Error("IndexedDB is not available.");
  }

  const lifecycle = createDatabaseLifecycle(onLifecycle);
  const databasePromise = openDatabase(indexedDB, lifecycle);
  // Keep the shared open promise handled before the first database call is submitted.
  databasePromise.catch(() => {});
  databaseLifecycles.set(databasePromise, lifecycle);

  function prepareBatch({ batch, items, command }) {
    return runTransaction(databasePromise, ["batches", "batchItems", "commandJournal"], "readwrite", (transaction) => {
      transaction.objectStore("batches").add(batch);

      const itemStore = transaction.objectStore("batchItems");
      for (const item of items) {
        itemStore.add({
          ...item,
          key: item.key ?? itemKey(batch.batchId, item.itemId),
          batchId: batch.batchId,
          projectId: batch.projectId
        });
      }

      transaction.objectStore("commandJournal").add({ ...command, batchId: batch.batchId });
    });
  }

  function getCommand(commandId) {
    return runTransaction(databasePromise, "commandJournal", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("commandJournal").get(commandId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getBatch(batchId) {
    return runTransaction(databasePromise, "batches", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("batches").get(batchId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listBatches(limit = 100) {
    return runTransaction(databasePromise, "batches", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("batches").getAll();
      request.onsuccess = () => {
        result = request.result.sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt)).slice(0, limit);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listBatchItems(batchId) {
    return runTransaction(databasePromise, "batchItems", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("batchItems").index("byBatchId").getAll(batchId);
      request.onsuccess = () => {
        result = request.result.sort((left, right) => Number(left.ordinal) - Number(right.ordinal));
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function patchCommand(commandId, patch) {
    return runTransaction(databasePromise, "commandJournal", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("commandJournal");
      const request = store.get(commandId);
      request.onsuccess = () => {
        if (!request.result) return;
        result = { ...request.result, ...patch, commandId, batchId: request.result.batchId };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function patchBatch(batchId, patch) {
    return runTransaction(databasePromise, "batches", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("batches");
      const request = store.get(batchId);
      request.onsuccess = () => {
        if (!request.result) return;
        result = { ...request.result, ...patch, batchId };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function patchBatchItem(batchId, itemId, patch) {
    return runTransaction(databasePromise, "batchItems", "readwrite", (transaction) => {
      let result;
      const store = transaction.objectStore("batchItems");
      const request = store.index("byBatchId").getAll(batchId);
      request.onsuccess = () => {
        const item = request.result.find((entry) => entry.itemId === itemId);
        if (!item) return;
        result = { ...item, ...patch, key: item.key, batchId, itemId: item.itemId };
        store.put(result);
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createTemplate(template) {
    const snapshot = assertTemplateRecord(template);
    if (snapshot.revision !== 1) throw new RangeError("新建模板必须从修订版 1 开始。");
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readwrite", (transaction) => {
      transaction.objectStore("workflowTemplates").add({
        templateId: snapshot.templateId,
        currentRevision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      transaction.objectStore("workflowTemplateRevisions").add(structuredClone(snapshot));
      return structuredClone(snapshot);
    });
  }

  function appendTemplateRevision(template, expectedCurrentRevision) {
    const snapshot = assertTemplateRecord(template);
    if (!Number.isSafeInteger(expectedCurrentRevision) || expectedCurrentRevision < 1
      || snapshot.revision !== expectedCurrentRevision + 1) throw new TypeError("模板修订 CAS 参数无效。");
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readwrite", (transaction, abort) => {
      let result;
      const templates = transaction.objectStore("workflowTemplates");
      const currentRequest = templates.get(snapshot.templateId);
      currentRequest.onsuccess = () => {
        const current = currentRequest.result;
        if (!current) {
          abort(namedStoreError("NotFoundError", "找不到工作流模板。"));
          return;
        }
        if (current.currentRevision !== expectedCurrentRevision) {
          abort(namedStoreError("ConflictError", "工作流模板已被其他操作修订。"));
          return;
        }
        const stored = structuredClone(snapshot);
        transaction.objectStore("workflowTemplateRevisions").add(stored);
        templates.put({ ...current, currentRevision: snapshot.revision, updatedAt: Date.now() });
        result = stored;
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getTemplateRevision(templateId, revision) {
    assertStoredId(templateId, "工作流模板");
    if (!Number.isSafeInteger(revision) || revision < 1) throw new TypeError("模板修订号无效。");
    return runTransaction(databasePromise, "workflowTemplateRevisions", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("workflowTemplateRevisions").get([templateId, revision]);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function getCurrentTemplate(templateId) {
    assertStoredId(templateId, "工作流模板");
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("workflowTemplates").get(templateId);
      request.onsuccess = () => {
        if (!request.result) return;
        const revisionRequest = transaction.objectStore("workflowTemplateRevisions").get([templateId, request.result.currentRevision]);
        revisionRequest.onsuccess = () => { result = revisionRequest.result; };
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listCurrentTemplates() {
    return runTransaction(databasePromise, ["workflowTemplates", "workflowTemplateRevisions"], "readonly", (transaction, abort) => {
      let result = [];
      const templatesRequest = transaction.objectStore("workflowTemplates").getAll();
      templatesRequest.onsuccess = () => {
        const templates = templatesRequest.result;
        if (templates.length === 0) return;
        let remaining = templates.length;
        const current = [];
        for (const entry of templates) {
          const revisionRequest = transaction.objectStore("workflowTemplateRevisions").get([entry.templateId, entry.currentRevision]);
          revisionRequest.onsuccess = () => {
            if (!revisionRequest.result) {
              abort(namedStoreError("NotFoundError", "工作流模板当前修订缺失。"));
              return;
            }
            current.push(revisionRequest.result);
            if (--remaining === 0) {
              result = current.sort((left, right) => left.templateId < right.templateId ? -1 : left.templateId > right.templateId ? 1 : 0);
            }
          };
        }
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function listTemplateRevisions(templateId) {
    assertStoredId(templateId, "工作流模板");
    return runTransaction(databasePromise, "workflowTemplateRevisions", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("workflowTemplateRevisions").index("byTemplateId").getAll(templateId);
      request.onsuccess = () => { result = request.result.sort((left, right) => right.revision - left.revision); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function createRun(run) {
    assertRunRecord(run);
    const storedRun = structuredClone(run);
    return runTransaction(databasePromise, "workflowRuns", "readwrite", (transaction) => {
      transaction.objectStore("workflowRuns").add({ workflowId: run.workflowId, revision: 1, run: storedRun });
      return storedRun;
    });
  }

  function getRunSnapshot(workflowId) {
    assertStoredId(workflowId, "工作流运行记录");
    return runTransaction(databasePromise, "workflowRuns", "readonly", (transaction) => {
      let result;
      const request = transaction.objectStore("workflowRuns").get(workflowId);
      request.onsuccess = () => { result = request.result; };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  async function getRun(workflowId) {
    return (await getRunSnapshot(workflowId))?.run;
  }

  function listRuns() {
    return runTransaction(databasePromise, "workflowRuns", "readonly", (transaction) => {
      let result = [];
      const request = transaction.objectStore("workflowRuns").getAll();
      request.onsuccess = () => { result = request.result.map(({ run }) => run); };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function updateRun(workflowId, updater) {
    assertStoredId(workflowId, "工作流运行记录");
    if (typeof updater !== "function") throw new TypeError("工作流更新需要同步回调。");
    return runTransaction(databasePromise, "workflowRuns", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("workflowRuns");
      const request = store.get(workflowId);
      request.onsuccess = () => {
        const stored = request.result;
        if (!stored) return;
        try {
          const next = updater(structuredClone(stored.run));
          if (next && typeof next.then === "function") throw new TypeError("工作流持久更新回调必须同步完成。");
          if (next === undefined) {
            result = structuredClone(stored.run);
            return;
          }
          assertRunRecord(next);
          if (next.workflowId !== workflowId) throw new TypeError("工作流更新不能更改运行编号。");
          const nextRun = structuredClone(next);
          store.put({ workflowId, revision: stored.revision + 1, run: nextRun });
          result = nextRun;
        } catch (error) {
          abort(error);
        }
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

  function replaceRun(workflowId, expectedRevision, run) {
    assertStoredId(workflowId, "工作流运行记录");
    assertRunRecord(run);
    if (run.workflowId !== workflowId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
      throw new TypeError("工作流更新 CAS 参数无效。");
    }
    return runTransaction(databasePromise, "workflowRuns", "readwrite", (transaction, abort) => {
      let result;
      const store = transaction.objectStore("workflowRuns");
      const request = store.get(workflowId);
      request.onsuccess = () => {
        if (!request.result) {
          abort(namedStoreError("NotFoundError", "找不到工作流运行记录。"));
          return;
        }
        if (request.result.revision !== expectedRevision) {
          abort(namedStoreError("ConflictError", "工作流运行记录已被其他操作更新。"));
          return;
        }
        result = structuredClone(run);
        store.put({ workflowId, revision: expectedRevision + 1, run: result });
      };
      return { get result() { return result; } };
    }).then((value) => value.result);
  }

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
    return runTransaction(databasePromise, "resultIndex", "readonly", (transaction) => {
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
            || current.projectUpdatedAt !== summary.updatedAt) stale.push(summary);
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
    filterAssetMetadata([], filters);
    const offset = filters.offset ?? 0;
    const limit = filters.limit ?? 50;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("分页起点无效。");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RangeError("分页数量无效。");
    const selectedProjectIds = filters.projectId
      ? scopedProjectIds.filter((id) => id === filters.projectId)
      : scopedProjectIds;

    return runTransaction(databasePromise, ["resultIndex", "resultTags", "batches"], "readonly", (transaction, abort) => {
      const resultStore = transaction.objectStore("resultIndex");
      const tagStore = transaction.objectStore("resultTags");
      const batchCache = new Map();
      let projectOffset = 0;
      let total = 0;
      let items = [];
      let result = { items, total, offset, limit, nextOffset: null };

      const finish = () => {
        result = {
          items, total, offset, limit,
          nextOffset: offset + items.length < total ? offset + items.length : null
        };
      };

      const readProject = () => {
        if (projectOffset >= selectedProjectIds.length) {
          finish();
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
                const batchIds = batches
                  .filter((batch) => Array.isArray(batch?.taskIds) && batch.taskIds.includes(record.taskId))
                  .map(({ batchId }) => batchId)
                  .filter((batchId, index, values) => typeof batchId === "string" && values.indexOf(batchId) === index);
                const { recordType, projectUpdatedAt, updatedAt, ordinal, ...metadata } = record;
                const entry = {
                  ...metadata,
                  resultId: record.nodeId,
                  tags: normalizeTags(Array.isArray(tagRequest.result?.tags) ? tagRequest.result.tags : []),
                  batchIds
                };
                if (filterAssetMetadata([entry], filters).length) {
                  if (total >= offset && items.length < limit) items.push(entry);
                  total += 1;
                }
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
              const batchIds = batchRows
                .filter((batch) => Array.isArray(batch?.taskIds) && batch.taskIds.includes(row.taskId))
                .map(({ batchId }) => batchId)
                .filter((batchId, itemIndex, values) => typeof batchId === "string" && values.indexOf(batchId) === itemIndex);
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
    filterAssetMetadata([], filters);
    const offset = filters.offset ?? 0;
    const limit = filters.limit ?? 50;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("分页起点无效。");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new RangeError("分页数量无效。");
    return runTransaction(databasePromise, "savedFavorites", "readonly", (transaction, abort) => {
      const store = transaction.objectStore("savedFavorites");
      const cursorRequest = store.openCursor();
      let total = 0;
      let items = [];
      let result = { items, total, offset, limit, nextOffset: null };
      cursorRequest.onsuccess = (event) => {
        const cursor = event.target?.result;
        if (!cursor) {
          result = {
            items, total, offset, limit,
            nextOffset: offset + items.length < total ? offset + items.length : null
          };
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
          if (filterAssetMetadata([metadata], filters).length) {
            if (total >= offset && items.length < limit) items.push(record);
            total += 1;
          }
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

  function close() {
    return lifecycle.close();
  }

  return {
    prepareBatch,
    getCommand,
    getBatch,
    listBatches,
    listBatchItems,
    patchCommand,
    patchBatch,
    patchBatchItem,
    createTemplate,
    appendTemplateRevision,
    getCurrentTemplate,
    listCurrentTemplates,
    getTemplateRevision,
    listTemplateRevisions,
    createRun,
    getRun,
    listRuns,
    updateRun,
    getRunSnapshot,
    replaceRun,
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
    loadRefinementAssetBlob,
    listBatchMetadata,
    listResultTags,
    setResultTags,
    findStaleProjectIndexes,
    replaceProjectResultIndex,
    listProjectResultIndexPage,
    getProjectResultMetadataByIds,
    listFavoriteMetadata,
    listFavoriteMetadataPage,
    getFavoriteMetadataByIds,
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
    deleteFavorite,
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
    listDeliverySetsByProject,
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
    clearThumbnailCache,
    inspectPortableRestoreProgress,
    clearPortableRestoreTarget,
    close
  };
}

function isStoredId(value, prefix) {
  if (typeof value !== "string" || !value.startsWith(`${prefix}-`)) return false;
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.slice(prefix.length + 1));
}

function assertExactRpcRequest(request, operation, fields) {
  if (!request || typeof request !== "object" || Array.isArray(request)
    || request.type !== "WORKBENCH_STUDIO_DB" || request.operation !== operation) {
    throw new TypeError("工作台数据库请求无效。");
  }
  const allowed = new Set(["type", "operation", ...fields]);
  if (Object.keys(request).some((key) => !allowed.has(key))
    || fields.some((key) => !Object.hasOwn(request, key))) throw new TypeError("工作台数据库参数无效。");
}

function assertRpcId(value, label) {
  return assertStoredId(value, label);
}

async function dispatchStudioOperation(getWorkbenchDb, request) {
  const operation = request.operation;
  const fields = {
    createTemplate: ["template"],
    appendTemplateRevision: ["template", "expectedCurrentRevision"],
    getCurrentTemplate: ["templateId"],
    listCurrentTemplates: [],
    getTemplateRevision: ["templateId", "revision"],
    listTemplateRevisions: ["templateId"],
    createRun: ["run"],
    getRun: ["workflowId"],
    getRunSnapshot: ["workflowId"],
    listRuns: [],
    replaceRun: ["workflowId", "expectedRevision", "run"],
    createRefinementJob: ["job", "tiles"],
    getRefinementJob: ["jobId"],
    listRefinementJobs: [],
    listRefinementJobsPage: ["filters"],
    updateRefinementJob: ["jobId", "expectedRevision", "patch"],
    getRefinementTile: ["jobId", "tileId"],
    listRefinementTiles: ["jobId"],
    updateRefinementTile: ["jobId", "tileId", "expectedRevision", "patch"],
    createCompositionAttempt: ["attempt"],
    getCompositionAttempt: ["compositionId"],
    listCompositionAttempts: ["jobId"],
    updateCompositionAttempt: ["compositionId", "expectedRevision", "patch"],
    saveRefinementAssetMetadata: ["asset"],
    getRefinementAssetMetadata: ["assetId"],
    listRefinementAssetMetadata: ["jobId"],
    listBatchMetadata: [],
    listResultTags: [],
    setResultTags: ["projectId", "resultId", "tags"],
    findStaleProjectIndexes: ["summaries"],
    replaceProjectResultIndex: ["summary", "entries"],
    listProjectResultIndexPage: ["filters", "projectIds"],
    getProjectResultMetadataByIds: ["references"],
    listFavoriteMetadata: [],
    listFavoriteMetadataPage: ["filters"],
    getFavoriteMetadataByIds: ["ids"],
    findFavoritesByHash: ["sha256"],
    getFavorite: ["favoriteId"],
    updateFavorite: ["favoriteId", "patch"],
    getThumbnailCache: ["cacheKey"],
    saveThumbnailCache: ["record", "bytes"],
    pruneThumbnailCache: ["maxBytes"],
    createCollection: ["collection"],
    listCollections: [],
    listCollectionFavorites: ["collectionId"],
    updateCollection: ["collectionId", "patch"],
    reorderCollections: ["collectionIds"],
    moveFavoritesToCollection: ["favoriteIds", "collectionId"],
    removeFavoritesFromCollection: ["favoriteIds", "collectionId"],
    registerFavoriteUse: ["use"],
    removeFavoriteUse: ["use"],
    listFavoriteBlockers: ["favoriteId"],
    deleteFavorite: ["favoriteId"],
    getActivePortableTransfer: [],
    getPortableTransfer: ["transferId"],
    beginPortableTransfer: ["transfer", "requireEmptyTarget"],
    updatePortableTransfer: ["transferId", "patch"],
    readPortableStorePage: ["storeName", "offset", "limit"],
    writePortableStore: ["transferId", "storeName", "records"],
    creativeGetProject: ["id"],
    creativeCreateProject: ["project"],
    creativeUpdateProject: ["id", "expectedRevision", "patch"],
    creativeListProjects: [],
    creativeCreateVersion: ["version"],
    creativeGetVersion: ["id"],
    creativeListVersionsByProject: ["projectId"],
    creativeCreateAsset: ["asset"],
    creativeGetAsset: ["id"],
    creativeListAssetsByProject: ["projectId"],
    creativeFindAssetBlobsByHashAndSize: ["sha256", "size"],
    creativeGetFlow: ["id"],
    creativeCreateFlow: ["flow"],
    creativeUpdateFlow: ["id", "expectedRevision", "patch"],
    creativeListFlowsByProject: ["projectId"],
    creativeGetRun: ["id"],
    creativeCreateRun: ["run"],
    creativeUpdateRun: ["id", "expectedRevision", "patch"],
    creativeListRunsByProject: ["projectId"],
    creativeGetOperation: ["id"],
    creativeCreateOperation: ["operationRecord"],
    creativeUpdateOperation: ["id", "expectedRevision", "patch"],
    creativeListOperationsByRun: ["runId"],
    creativeAppendReviewDecision: ["decision"],
    creativeListReviewDecisionsByProject: ["projectId"],
    creativeGetDeliverySet: ["id"],
    creativeCreateDeliverySet: ["deliverySet"],
    creativeUpdateDeliverySet: ["id", "expectedRevision", "patch"],
    creativeListDeliverySetsByProject: ["projectId"],
    saveCreationRecipe: ["recipe"],
    getCreationRecipe: ["recipeId"],
    listCreationRecipes: [],
    deleteCreationRecipe: ["recipeId"],
    createRecipeBatchRun: ["batchRun", "items"],
    getRecipeBatchRun: ["batchRunId"],
    listRecipeBatchRuns: [],
    updateRecipeBatchRun: ["batchRunId", "patch"],
    listRecipeBatchItems: ["batchRunId"],
    updateRecipeBatchItem: ["batchRunId", "itemId", "patch"],
    saveTextLayer: ["layer"],
    getTextLayer: ["layerId"],
    listTextLayers: [],
    listTextLayersByProject: ["projectId"],
    deleteTextLayer: ["layerId"],
    listCleanupInventory: [],
    deleteUnselectedRefinementAssets: ["assetIds"],
    clearThumbnailCache: ["cacheKeys"]
  };
  if (!Object.hasOwn(fields, operation)) throw new TypeError("工作台数据库操作无效。");
  assertExactRpcRequest(request, operation, fields[operation]);

  switch (operation) {
    case "createTemplate":
      assertTemplateRecord(request.template);
      return getWorkbenchDb().createTemplate(request.template);
    case "appendTemplateRevision":
      assertTemplateRecord(request.template);
      if (!Number.isSafeInteger(request.expectedCurrentRevision) || request.expectedCurrentRevision < 1) throw new TypeError("模板修订 CAS 参数无效。");
      return getWorkbenchDb().appendTemplateRevision(request.template, request.expectedCurrentRevision);
    case "getCurrentTemplate": {
      const templateId = assertRpcId(request.templateId, "工作流模板");
      return getWorkbenchDb().getCurrentTemplate(templateId);
    }
    case "listCurrentTemplates":
      return getWorkbenchDb().listCurrentTemplates();
    case "getTemplateRevision":
      if (!Number.isSafeInteger(request.revision) || request.revision < 1) throw new TypeError("模板修订号无效。");
      {
        const templateId = assertRpcId(request.templateId, "工作流模板");
        return getWorkbenchDb().getTemplateRevision(templateId, request.revision);
      }
    case "listTemplateRevisions": {
      const templateId = assertRpcId(request.templateId, "工作流模板");
      return getWorkbenchDb().listTemplateRevisions(templateId);
    }
    case "createRun":
      assertRunRecord(request.run);
      return getWorkbenchDb().createRun(request.run);
    case "getRun": {
      const workflowId = assertRpcId(request.workflowId, "工作流运行记录");
      return getWorkbenchDb().getRun(workflowId);
    }
    case "getRunSnapshot": {
      const workflowId = assertRpcId(request.workflowId, "工作流运行记录");
      return getWorkbenchDb().getRunSnapshot(workflowId);
    }
    case "listRuns":
      return getWorkbenchDb().listRuns();
    case "replaceRun":
      assertRunRecord(request.run);
      if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) throw new TypeError("工作流更新 CAS 参数无效。");
      {
        const workflowId = assertRpcId(request.workflowId, "工作流运行记录");
        if (request.run.workflowId !== workflowId) throw new TypeError("工作流更新不能更改运行编号。");
        return getWorkbenchDb().replaceRun(workflowId, request.expectedRevision, request.run);
      }
    case "createRefinementJob":
      assertRefinementRecord(request.job, "jobId", "精修作业");
      if (!Array.isArray(request.tiles)) throw new TypeError("精修切片列表无效。");
      request.tiles.forEach((tile) => assertRefinementRecord(tile, "tileId", "精修切片"));
      return getWorkbenchDb().createRefinementJob(request.job, request.tiles);
    case "getRefinementJob":
      return getWorkbenchDb().getRefinementJob(assertStoredId(request.jobId, "精修作业"));
    case "listRefinementJobs":
      return getWorkbenchDb().listRefinementJobs();
    case "listRefinementJobsPage": {
      const filters = assertRefinementJobPageFilters(request.filters);
      return getWorkbenchDb().listRefinementJobsPage(filters);
    }
    case "updateRefinementJob":
      if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) throw new TypeError("精修作业更新 CAS 参数无效。");
      assertRefinementPatch(request.patch, new Set(["jobId", "revision"]), "精修作业更新");
      return getWorkbenchDb().updateRefinementJob(assertStoredId(request.jobId, "精修作业"), request.expectedRevision, request.patch);
    case "getRefinementTile":
      return getWorkbenchDb().getRefinementTile(assertStoredId(request.jobId, "精修作业"), assertStoredId(request.tileId, "精修切片"));
    case "listRefinementTiles":
      return getWorkbenchDb().listRefinementTiles(assertStoredId(request.jobId, "精修作业"));
    case "updateRefinementTile":
      if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) throw new TypeError("精修切片更新 CAS 参数无效。");
      assertRefinementPatch(request.patch, new Set(["jobId", "tileId", "key", "revision"]), "精修切片更新");
      return getWorkbenchDb().updateRefinementTile(
        assertStoredId(request.jobId, "精修作业"), assertStoredId(request.tileId, "精修切片"), request.expectedRevision, request.patch
      );
    case "createCompositionAttempt":
      assertRefinementRecord(request.attempt, "compositionId", "合成尝试");
      assertStoredId(request.attempt.jobId, "精修作业");
      return getWorkbenchDb().createCompositionAttempt(request.attempt);
    case "getCompositionAttempt":
      return getWorkbenchDb().getCompositionAttempt(assertStoredId(request.compositionId, "合成尝试"));
    case "listCompositionAttempts":
      return getWorkbenchDb().listCompositionAttempts(assertStoredId(request.jobId, "精修作业"));
    case "updateCompositionAttempt":
      if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) throw new TypeError("合成尝试更新 CAS 参数无效。");
      assertRefinementPatch(request.patch, new Set(["compositionId", "jobId", "revision"]), "合成尝试更新");
      return getWorkbenchDb().updateCompositionAttempt(
        assertStoredId(request.compositionId, "合成尝试"), request.expectedRevision, request.patch
      );
    case "saveRefinementAssetMetadata":
      assertRefinementAssetMetadata(request.asset);
      return getWorkbenchDb().saveRefinementAssetMetadata(request.asset);
    case "getRefinementAssetMetadata":
      return getWorkbenchDb().getRefinementAssetMetadata(assertStoredId(request.assetId, "精修素材"));
    case "listRefinementAssetMetadata":
      return getWorkbenchDb().listRefinementAssetMetadata(assertStoredId(request.jobId, "精修作业"));
    case "listBatchMetadata":
      return getWorkbenchDb().listBatchMetadata();
    case "listResultTags":
      return getWorkbenchDb().listResultTags();
    case "setResultTags":
      if (!Array.isArray(request.tags) || request.tags.length > 100 || request.tags.some((tag) => typeof tag !== "string" || tag.length > 128)) {
        throw new TypeError("结果标签列表无效。");
      }
      {
        const projectId = assertRpcId(request.projectId, "来源画布");
        const resultId = assertRpcId(request.resultId, "结果");
        return getWorkbenchDb().setResultTags(projectId, resultId, request.tags);
      }
    case "findStaleProjectIndexes":
      assertProjectIndexSummaries(request.summaries);
      return getWorkbenchDb().findStaleProjectIndexes(request.summaries);
    case "replaceProjectResultIndex":
      assertProjectIndexSummaries([request.summary]);
      assertProjectResultIndexEntries(request.summary.id, request.entries);
      return getWorkbenchDb().replaceProjectResultIndex(request.summary, request.entries);
    case "listProjectResultIndexPage":
      assertPlainRecord(request.filters, "画布结果筛选条件");
      assertJsonValue(request.filters, "画布结果筛选条件");
      filterAssetMetadata([], request.filters);
      return getWorkbenchDb().listProjectResultIndexPage(request.filters, request.projectIds);
    case "getProjectResultMetadataByIds":
      return getWorkbenchDb().getProjectResultMetadataByIds(request.references);
    case "listFavoriteMetadata":
      return getWorkbenchDb().listFavoriteMetadata();
    case "listFavoriteMetadataPage":
      assertPlainRecord(request.filters, "收藏素材筛选条件");
      assertJsonValue(request.filters, "收藏素材筛选条件");
      filterAssetMetadata([], request.filters);
      return getWorkbenchDb().listFavoriteMetadataPage(request.filters);
    case "getFavoriteMetadataByIds":
      return getWorkbenchDb().getFavoriteMetadataByIds(request.ids);
    case "findFavoritesByHash":
      if (typeof request.sha256 !== "string" || !SHA256_PATTERN.test(request.sha256)) throw new TypeError("收藏素材摘要无效。");
      return getWorkbenchDb().findFavoritesByHash(request.sha256);
    case "getFavorite": {
      const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
      return getWorkbenchDb().getFavorite(favoriteId);
    }
    case "updateFavorite": {
      const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
      validatePatch(request.patch, new Set(["name", "tags", "sourceRefs", "updatedAt"]), "收藏素材更新");
      return getWorkbenchDb().updateFavorite(favoriteId, request.patch);
    }
    case "getThumbnailCache": {
      const record = await getWorkbenchDb().getThumbnailCache(assertThumbnailCacheKey(request.cacheKey));
      if (!record) return null;
      const { blob, ...metadata } = record;
      if (!(blob instanceof Blob)) throw new TypeError("缩略图缓存 Blob 无效。");
      const buffer = await blob.arrayBuffer();
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== blob.size) throw new Error("缩略图缓存读取失败。");
      return { ...metadata, bytes: Array.from(new Uint8Array(buffer)) };
    }
    case "saveThumbnailCache": {
      assertPlainRecord(request.record, "缩略图缓存记录");
      if (!Array.isArray(request.bytes) || request.bytes.length !== request.record.blobSize
        || request.bytes.length > MAX_THUMBNAIL_BLOB_RPC_BYTES
        || request.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
        throw new TypeError("缩略图缓存字节无效。");
      }
      const blob = new Blob([Uint8Array.from(request.bytes)], { type: request.record.mimeType });
      const record = await getWorkbenchDb().saveThumbnailCache(request.record, blob);
      const { blob: _savedBlob, ...metadata } = record;
      return metadata;
    }
    case "pruneThumbnailCache":
      if (!Number.isSafeInteger(request.maxBytes) || request.maxBytes < 0 || request.maxBytes > MAX_THUMBNAIL_CACHE_BYTES) {
        throw new RangeError("缩略图缓存容量无效。");
      }
      return getWorkbenchDb().pruneThumbnailCache(request.maxBytes);
    case "createCollection":
      assertCollectionRecord(request.collection);
      return getWorkbenchDb().createCollection(request.collection);
    case "listCollections":
      return getWorkbenchDb().listCollections();
    case "listCollectionFavorites": {
      const collectionId = assertRpcId(request.collectionId, "素材集合");
      return getWorkbenchDb().listCollectionFavorites(collectionId);
    }
    case "updateCollection": {
      const collectionId = assertRpcId(request.collectionId, "素材集合");
      validatePatch(request.patch, new Set(["name", "tags", "sortOrder", "updatedAt"]), "素材集合更新");
      return getWorkbenchDb().updateCollection(collectionId, request.patch);
    }
    case "reorderCollections":
      if (!Array.isArray(request.collectionIds) || request.collectionIds.length > 1000 || new Set(request.collectionIds).size !== request.collectionIds.length) throw new TypeError("素材集合顺序无效。");
      request.collectionIds.forEach((id) => assertRpcId(id, "素材集合"));
      return getWorkbenchDb().reorderCollections(request.collectionIds);
    case "moveFavoritesToCollection":
    case "removeFavoritesFromCollection":
      if (!Array.isArray(request.favoriteIds) || request.favoriteIds.length > 1000 || new Set(request.favoriteIds).size !== request.favoriteIds.length) throw new TypeError("收藏素材编号列表无效。");
      request.favoriteIds.forEach((id) => assertRpcId(id, "收藏素材"));
      {
        const collectionId = assertRpcId(request.collectionId, "素材集合");
        return operation === "moveFavoritesToCollection"
          ? getWorkbenchDb().moveFavoritesToCollection(request.favoriteIds, collectionId)
          : getWorkbenchDb().removeFavoritesFromCollection(request.favoriteIds, collectionId);
      }
    case "registerFavoriteUse":
    case "removeFavoriteUse":
      assertPlainRecord(request.use, "收藏素材占用");
      if (Object.keys(request.use).some((key) => !["favoriteId", "kind", "ownerId", "label"].includes(key))) throw new TypeError("收藏素材占用字段无效。");
      assertJsonValue(request.use, "收藏素材占用");
      assertRpcId(request.use.favoriteId, "收藏素材");
      assertRpcId(request.use.ownerId, "占用对象");
      if (!new Set(["template", "batch", "export", "run"]).has(request.use.kind)) throw new TypeError("收藏素材占用类型无效。");
      if (request.use.label !== undefined && (typeof request.use.label !== "string" || request.use.label.length > 256)) throw new TypeError("占用对象名称无效。");
      return operation === "registerFavoriteUse"
        ? getWorkbenchDb().registerFavoriteUse(request.use)
        : getWorkbenchDb().removeFavoriteUse(request.use);
    case "listFavoriteBlockers": {
      const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
      return getWorkbenchDb().listFavoriteBlockers(favoriteId);
    }
    case "deleteFavorite": {
      const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
      return getWorkbenchDb().deleteFavorite(favoriteId);
    }
    case "getActivePortableTransfer":
      return getWorkbenchDb().getActivePortableTransfer();
    case "getPortableTransfer":
      return getWorkbenchDb().getPortableTransfer(assertRpcId(request.transferId, "备份恢复"));
    case "beginPortableTransfer":
      if (typeof request.requireEmptyTarget !== "boolean") throw new TypeError("空白恢复目标选项无效。");
      assertJsonValue(request.transfer, "备份恢复记录");
      return getWorkbenchDb().beginPortableTransfer(request.transfer, { requireEmptyTarget: request.requireEmptyTarget });
    case "updatePortableTransfer":
      return getWorkbenchDb().updatePortableTransfer(assertRpcId(request.transferId, "备份恢复"), request.patch);
    case "readPortableStorePage":
      if (typeof request.storeName !== "string" || !Number.isSafeInteger(request.offset) || !Number.isSafeInteger(request.limit)) {
        throw new TypeError("备份工作台数据分页参数无效。");
      }
      return getWorkbenchDb().readPortableStorePage(request.storeName, request.offset, request.limit);
    case "writePortableStore":
      return getWorkbenchDb().writePortableStore(
        assertRpcId(request.transferId, "备份恢复"), request.storeName, request.records
      );
    case "creativeGetProject": {
      const id = assertRpcId(request.id, "创作项目");
      return getWorkbenchDb().getCreativeProject(id);
    }
    case "creativeCreateProject":
      assertCreativeMutableRecord(request.project, "创作项目");
      return getWorkbenchDb().createCreativeProject(request.project);
    case "creativeUpdateProject": {
      assertCreativeExpectedRevision(request.expectedRevision, "创作项目");
      assertCreativePatch(request.patch, "创作项目更新");
      const id = assertRpcId(request.id, "创作项目");
      return getWorkbenchDb().updateCreativeProject(id, request.expectedRevision, request.patch);
    }
    case "creativeListProjects":
      return getWorkbenchDb().listCreativeProjects();
    case "creativeCreateVersion":
      assertCreativeJsonRecord(request.version, "创作版本");
      assertRpcId(request.version.projectId, "创作项目");
      assertRpcId(request.version.assetId, "创作素材");
      return getWorkbenchDb().createCreativeVersion(request.version);
    case "creativeGetVersion": {
      const id = assertRpcId(request.id, "创作版本");
      return getWorkbenchDb().getCreativeVersion(id);
    }
    case "creativeListVersionsByProject": {
      const projectId = assertRpcId(request.projectId, "创作项目");
      return getWorkbenchDb().listCreativeVersionsByProject(projectId);
    }
    case "creativeCreateAsset":
      assertCreativeJsonRecord(request.asset, "创作素材");
      assertRpcId(request.asset.projectId, "创作项目");
      assertRpcId(request.asset.blobId, "创作素材 Blob");
      if (typeof request.asset.sha256 !== "string" || !SHA256_PATTERN.test(request.asset.sha256)
        || !Number.isSafeInteger(request.asset.size) || request.asset.size <= 0 || request.asset.size > MAX_ASSET_RPC_BYTES
        || typeof request.asset.mimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(request.asset.mimeType)) {
        throw new TypeError("创作素材摘要或大小无效。");
      }
      return getWorkbenchDb().createCreativeAsset(request.asset);
    case "creativeGetAsset": {
      const id = assertRpcId(request.id, "创作素材");
      return getWorkbenchDb().getCreativeAsset(id);
    }
    case "creativeListAssetsByProject": {
      const projectId = assertRpcId(request.projectId, "创作项目");
      return getWorkbenchDb().listCreativeAssetsByProject(projectId);
    }
    case "creativeFindAssetBlobsByHashAndSize":
      if (typeof request.sha256 !== "string" || !SHA256_PATTERN.test(request.sha256)
        || !Number.isSafeInteger(request.size) || request.size <= 0 || request.size > MAX_ASSET_RPC_BYTES) {
        throw new TypeError("创作素材摘要或大小无效。");
      }
      return getWorkbenchDb().findCreativeAssetBlobsByHashAndSize(request.sha256, request.size);
    case "creativeGetFlow": {
      const id = assertRpcId(request.id, "创作流程");
      return getWorkbenchDb().getFlowDefinition(id);
    }
    case "creativeCreateFlow":
      assertCreativeMutableRecord(request.flow, "创作流程");
      assertRpcId(request.flow.projectId, "创作项目");
      return getWorkbenchDb().createFlowDefinition(request.flow);
    case "creativeUpdateFlow": {
      assertCreativeExpectedRevision(request.expectedRevision, "创作流程");
      assertCreativePatch(request.patch, "创作流程更新");
      const id = assertRpcId(request.id, "创作流程");
      return getWorkbenchDb().updateFlowDefinition(id, request.expectedRevision, request.patch);
    }
    case "creativeListFlowsByProject": {
      const projectId = assertRpcId(request.projectId, "创作项目");
      return getWorkbenchDb().listFlowDefinitionsByProject(projectId);
    }
    case "creativeGetRun": {
      const id = assertRpcId(request.id, "创作运行");
      return getWorkbenchDb().getCreativeRun(id);
    }
    case "creativeCreateRun":
      assertCreativeMutableRecord(request.run, "创作运行");
      assertRpcId(request.run.projectId, "创作项目");
      return getWorkbenchDb().createCreativeRun(request.run);
    case "creativeUpdateRun": {
      assertCreativeExpectedRevision(request.expectedRevision, "创作运行");
      assertCreativePatch(request.patch, "创作运行更新");
      const id = assertRpcId(request.id, "创作运行");
      return getWorkbenchDb().updateCreativeRun(id, request.expectedRevision, request.patch);
    }
    case "creativeListRunsByProject": {
      const projectId = assertRpcId(request.projectId, "创作项目");
      return getWorkbenchDb().listCreativeRunsByProject(projectId);
    }
    case "creativeGetOperation": {
      const id = assertRpcId(request.id, "创作操作");
      return getWorkbenchDb().getCreativeOperation(id);
    }
    case "creativeCreateOperation":
      assertCreativeMutableRecord(request.operationRecord, "创作操作");
      assertRpcId(request.operationRecord.runId, "创作运行");
      return getWorkbenchDb().createCreativeOperation(request.operationRecord);
    case "creativeUpdateOperation": {
      assertCreativeExpectedRevision(request.expectedRevision, "创作操作");
      assertCreativePatch(request.patch, "创作操作更新");
      const id = assertRpcId(request.id, "创作操作");
      return getWorkbenchDb().updateCreativeOperation(id, request.expectedRevision, request.patch);
    }
    case "creativeListOperationsByRun": {
      const runId = assertRpcId(request.runId, "创作运行");
      return getWorkbenchDb().listCreativeOperationsByRun(runId);
    }
    case "creativeAppendReviewDecision":
      assertCreativeJsonRecord(request.decision, "评审决策");
      assertRpcId(request.decision.projectId, "创作项目");
      return getWorkbenchDb().appendReviewDecision(request.decision);
    case "creativeListReviewDecisionsByProject": {
      const projectId = assertRpcId(request.projectId, "创作项目");
      return getWorkbenchDb().listReviewDecisionsByProject(projectId);
    }
    case "creativeGetDeliverySet": {
      const id = assertRpcId(request.id, "交付集");
      return getWorkbenchDb().getDeliverySet(id);
    }
    case "creativeCreateDeliverySet":
      assertCreativeMutableRecord(request.deliverySet, "交付集");
      assertRpcId(request.deliverySet.projectId, "创作项目");
      return getWorkbenchDb().createDeliverySet(request.deliverySet);
    case "creativeUpdateDeliverySet": {
      assertCreativeExpectedRevision(request.expectedRevision, "交付集");
      assertCreativePatch(request.patch, "交付集更新");
      const id = assertRpcId(request.id, "交付集");
      return getWorkbenchDb().updateDeliverySet(id, request.expectedRevision, request.patch);
    }
    case "creativeListDeliverySetsByProject": {
      const projectId = assertRpcId(request.projectId, "创作项目");
      return getWorkbenchDb().listDeliverySetsByProject(projectId);
    }
    case "saveCreationRecipe":
      assertRpcId(request.recipe?.recipeId, "创作配方");
      return getWorkbenchDb().saveCreationRecipe(request.recipe);
    case "getCreationRecipe":
      return getWorkbenchDb().getCreationRecipe(assertRpcId(request.recipeId, "创作配方"));
    case "listCreationRecipes":
      return getWorkbenchDb().listCreationRecipes();
    case "deleteCreationRecipe":
      return getWorkbenchDb().deleteCreationRecipe(assertRpcId(request.recipeId, "创作配方"));
    case "createRecipeBatchRun":
      assertRpcId(request.batchRun?.batchRunId, "配方批次");
      if (!Array.isArray(request.items) || !request.items.length || request.items.length > 200) throw new TypeError("批次数量无效。");
      for (const item of request.items) {
        assertRpcId(item?.itemId, "配方商品");
        if (item.batchRunId !== request.batchRun.batchRunId || item.key !== JSON.stringify([item.batchRunId, item.itemId])) {
          throw new TypeError("批次条目与所属批次不符。");
        }
      }
      return getWorkbenchDb().createRecipeBatchRun(request.batchRun, request.items);
    case "getRecipeBatchRun":
      return getWorkbenchDb().getRecipeBatchRun(assertRpcId(request.batchRunId, "配方批次"));
    case "listRecipeBatchRuns":
      return getWorkbenchDb().listRecipeBatchRuns();
    case "updateRecipeBatchRun":
      return getWorkbenchDb().updateRecipeBatchRun(assertRpcId(request.batchRunId, "配方批次"), request.patch);
    case "listRecipeBatchItems":
      return getWorkbenchDb().listRecipeBatchItems(assertRpcId(request.batchRunId, "配方批次"));
    case "updateRecipeBatchItem":
      return getWorkbenchDb().updateRecipeBatchItem(assertRpcId(request.batchRunId, "配方批次"), assertRpcId(request.itemId, "配方商品"), request.patch);
    case "saveTextLayer":
      assertRpcId(request.layer?.layerId, "文字层");
      return getWorkbenchDb().saveTextLayer(request.layer);
    case "getTextLayer":
      return getWorkbenchDb().getTextLayer(assertRpcId(request.layerId, "文字层"));
    case "listTextLayers":
      return getWorkbenchDb().listTextLayers();
    case "listTextLayersByProject":
      return getWorkbenchDb().listTextLayersByProject(assertRpcId(request.projectId, "画布项目"));
    case "deleteTextLayer":
      return getWorkbenchDb().deleteTextLayer(assertRpcId(request.layerId, "文字层"));
    case "listCleanupInventory":
      return getWorkbenchDb().listCleanupInventory();
    case "deleteUnselectedRefinementAssets":
      return getWorkbenchDb().deleteUnselectedRefinementAssets(request.assetIds);
    case "clearThumbnailCache":
      if (request.cacheKeys !== null && !Array.isArray(request.cacheKeys)) throw new TypeError("缓存编号列表无效。");
      return getWorkbenchDb().clearThumbnailCache(request.cacheKeys);
    default:
      throw new TypeError("工作台数据库操作无效。");
  }
}

export async function handleWorkbenchDbRpcRequest({ request, sender, isTrustedSender, getWorkbenchDb } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "工作台数据库请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function") return { accepted: false, error: "工作台数据库服务尚未准备好。" };
  try {
    const result = await dispatchStudioOperation(getWorkbenchDb, request);
    return { accepted: true, result: result ?? null };
  } catch (error) {
    return {
      accepted: false,
      error: error instanceof Error ? error.message : "工作台数据库操作失败。",
      ...(error?.name === "ConflictError" ? { errorName: "ConflictError" } : {})
    };
  }
}

export async function handleWorkbenchAssetReadRequest({ request, sender, isTrustedSender, readAsset } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "工作台素材读取请求来源无效。" };
  }
  if (typeof readAsset !== "function") return { accepted: false, error: "工作台素材读取服务尚未准备好。" };
  try {
    if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_ASSET_READ"
      || Object.keys(request).some((key) => !["type", "assetId", "offset"].includes(key))) {
      throw new TypeError("工作台素材读取参数无效。");
    }
    const assetId = assertRpcId(request.assetId, "核心素材");
    const offset = request.offset === undefined ? 0 : request.offset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % ASSET_RPC_CHUNK_BYTES !== 0) {
      throw new RangeError("工作台素材分块位置无效。");
    }
    const blob = await readAsset(assetId);
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size <= 0 || blob.size > MAX_ASSET_RPC_BYTES
      || typeof blob.type !== "string" || !blob.type || typeof blob.slice !== "function") {
      throw new TypeError("工作台素材缺失、不可读取或超过单素材读取上限。");
    }
    if (offset >= blob.size) throw new RangeError("工作台素材分块位置超出范围。");
    const end = Math.min(blob.size, offset + ASSET_RPC_CHUNK_BYTES);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("工作台素材分块读取失败。");
    return {
      accepted: true,
      result: { assetId, offset, totalBytes: blob.size, mimeType: blob.type, bytes: Array.from(new Uint8Array(buffer)) }
    };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "工作台素材读取失败。" };
  }
}

function assertFavoriteBlobChunk(request, type) {
  const allowed = new Set(["type", "transferId", "favoriteId", "offset", "totalBytes", "mimeType", "record", "bytes", "restoreOnly"]);
  if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== type
    || Object.keys(request).some((key) => !allowed.has(key))) {
    throw new TypeError("收藏原图分块参数无效。");
  }
  assertStoredId(request.transferId, "收藏传输");
  const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
  if (request.restoreOnly !== undefined && typeof request.restoreOnly !== "boolean") throw new TypeError("收藏原图恢复模式无效。");
  if (!Number.isSafeInteger(request.totalBytes) || request.totalBytes <= 0 || request.totalBytes > MAX_FAVORITE_BLOB_RPC_BYTES
    || typeof request.mimeType !== "string" || !request.mimeType.toLowerCase().startsWith("image/")
    || request.mimeType !== request.mimeType.toLowerCase()
    || !Number.isSafeInteger(request.offset) || request.offset < 0 || request.offset % FAVORITE_BLOB_RPC_CHUNK_BYTES !== 0
    || request.offset >= request.totalBytes || !Array.isArray(request.bytes)) {
    throw new TypeError("收藏原图分块位置或大小无效。");
  }
  const expectedLength = Math.min(FAVORITE_BLOB_RPC_CHUNK_BYTES, request.totalBytes - request.offset);
  if (request.bytes.length !== expectedLength
    || request.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new TypeError("收藏原图分块内容无效。");
  }
  return favoriteId;
}

function assertFavoriteBlobReadRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_FAVORITE_BLOB_READ"
    || Object.keys(request).some((key) => !["type", "favoriteId", "offset"].includes(key))) {
    throw new TypeError("收藏原图读取参数无效。");
  }
  const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
  const offset = request.offset === undefined ? 0 : request.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % FAVORITE_BLOB_RPC_CHUNK_BYTES !== 0) {
    throw new RangeError("收藏原图分块位置无效。");
  }
  return { favoriteId, offset };
}

export async function handleWorkbenchFavoriteBlobWriteRequest({ request, sender, isTrustedSender, getWorkbenchDb, transfers = favoriteBlobWriteTransfers } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "收藏原图写入请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function" || !(transfers instanceof Map)) {
    return { accepted: false, error: "收藏原图写入服务尚未准备好。" };
  }
  try {
    const favoriteId = assertFavoriteBlobChunk(request, "WORKBENCH_FAVORITE_BLOB_WRITE");
    const { transferId, offset, totalBytes, mimeType, bytes } = request;
    let transfer = transfers.get(transferId);
    if (offset === 0) {
      if (transfer || !Object.hasOwn(request, "record")) throw new TypeError("收藏原图传输已存在或缺少元数据。");
      const record = assertFavoriteRecord(request.record);
      if (record.id !== favoriteId || record.size !== totalBytes || record.mimeType !== mimeType) {
        throw new TypeError("收藏原图分块与元数据不匹配。");
      }
      const reservedBytes = [...transfers.values()].reduce((sum, current) => sum + current.totalBytes, 0);
      if (reservedBytes + totalBytes > MAX_FAVORITE_BLOB_RPC_BYTES) throw new RangeError("收藏原图并行传输超过内存上限。");
      transfer = { favoriteId, record: structuredClone(record), totalBytes, mimeType, restoreOnly: request.restoreOnly === true, nextOffset: 0, chunks: [] };
      transfers.set(transferId, transfer);
    } else if (!transfer || Object.hasOwn(request, "record")) {
      throw new TypeError("收藏原图传输状态无效。");
    }
    if (transfer.favoriteId !== favoriteId || transfer.totalBytes !== totalBytes || transfer.mimeType !== mimeType
      || transfer.restoreOnly !== (request.restoreOnly === true)
      || transfer.nextOffset !== offset) {
      throw new TypeError("收藏原图分块顺序或传输信息不匹配。");
    }
    transfer.chunks.push(Uint8Array.from(bytes));
    transfer.nextOffset += bytes.length;
    if (transfer.nextOffset < totalBytes) {
      return { accepted: true, result: { transferId, nextOffset: transfer.nextOffset, complete: false } };
    }
    try {
      const blob = new Blob(transfer.chunks, { type: mimeType });
      const saved = transfer.restoreOnly
        ? await getWorkbenchDb().restoreFavoriteBlob(transferId, favoriteId, blob).then(() => ({ id: favoriteId }))
        : await getWorkbenchDb().createFavorite(transfer.record, blob);
      return { accepted: true, result: { transferId, nextOffset: totalBytes, complete: true, favorite: saved } };
    } finally {
      transfers.delete(transferId);
    }
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "收藏原图写入失败。" };
  }
}

export async function handleWorkbenchFavoriteBlobAbortRequest({ request, sender, isTrustedSender, transfers = favoriteBlobWriteTransfers } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "收藏原图取消请求来源无效。" };
  }
  try {
    if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_FAVORITE_BLOB_ABORT"
      || Object.keys(request).some((key) => !["type", "transferId", "favoriteId"].includes(key))) {
      throw new TypeError("收藏原图取消参数无效。");
    }
    assertStoredId(request.transferId, "收藏传输");
    const favoriteId = assertRpcId(request.favoriteId, "收藏素材");
    const transfer = transfers.get(request.transferId);
    if (transfer?.favoriteId === favoriteId) transfers.delete(request.transferId);
    return { accepted: true, result: { aborted: transfer?.favoriteId === favoriteId } };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "收藏原图取消失败。" };
  }
}

export async function handleWorkbenchFavoriteBlobReadRequest({ request, sender, isTrustedSender, getWorkbenchDb } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "收藏原图读取请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function") return { accepted: false, error: "收藏原图读取服务尚未准备好。" };
  try {
    const { favoriteId, offset } = assertFavoriteBlobReadRequest(request);
    const blob = await getWorkbenchDb().loadFavoriteBlob(favoriteId);
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size <= 0 || blob.size > MAX_FAVORITE_BLOB_RPC_BYTES
      || typeof blob.type !== "string" || !blob.type.toLowerCase().startsWith("image/") || typeof blob.slice !== "function"
      || offset >= blob.size) {
      throw new TypeError("收藏原图缺失、不可读取或超过单素材读取上限。");
    }
    const end = Math.min(blob.size, offset + FAVORITE_BLOB_RPC_CHUNK_BYTES);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("收藏原图分块读取失败。");
    return {
      accepted: true,
      result: { favoriteId, offset, totalBytes: blob.size, mimeType: blob.type, bytes: Array.from(new Uint8Array(buffer)) }
    };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "收藏原图读取失败。" };
  }
}

export async function handleWorkbenchTaskRunQuery({ request, sender, isTrustedSender, queryTaskRun } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "工作流任务状态请求来源无效。" };
  }
  if (typeof queryTaskRun !== "function") return { accepted: false, error: "工作流任务状态读取服务尚未准备好。" };
  try {
    if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_TASK_RUN_QUERY"
      || Object.keys(request).some((key) => !["type", "projectId", "taskId", "runId"].includes(key))) {
      throw new TypeError("工作流任务状态查询参数无效。");
    }
    const projectId = assertRpcId(request.projectId, "来源画布");
    const taskId = assertRpcId(request.taskId, "本地任务");
    const runId = assertRpcId(request.runId, "任务运行");
    const result = await queryTaskRun(projectId, taskId, runId);
    const status = ["queued", "running", "completed", "failed"].includes(result?.status) ? result.status : "unknown";
    return { accepted: true, result: { status } };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "工作流任务状态读取失败。" };
  }
}

export { MAX_ASSET_RPC_BYTES, MAX_FAVORITE_BLOB_RPC_BYTES, FAVORITE_BLOB_RPC_CHUNK_BYTES as MAX_FAVORITE_BLOB_RPC_CHUNK_BYTES };

export {
  MAX_REFINEMENT_ASSET_BYTES,
  REFINEMENT_ASSET_RPC_CHUNK_BYTES as MAX_REFINEMENT_ASSET_RPC_CHUNK_BYTES
};

function assertRefinementAssetChunk(request, type) {
  const allowed = new Set([
    "type", "transferId", "assetId", "jobId", "role", "sha256", "totalBytes", "mimeType", "offset", "metadata", "bytes"
  ]);
  if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== type
    || Object.keys(request).some((key) => !allowed.has(key))) {
    throw new TypeError("精修素材分块参数无效。");
  }
  assertStoredId(request.transferId, "精修素材传输");
  assertStoredId(request.assetId, "精修素材");
  assertStoredId(request.jobId, "精修作业");
  if (typeof request.role !== "string" || !REFINEMENT_ROLE_PATTERN.test(request.role)
    || typeof request.sha256 !== "string" || !SHA256_PATTERN.test(request.sha256)
    || !Number.isSafeInteger(request.totalBytes) || request.totalBytes <= 0 || request.totalBytes > MAX_REFINEMENT_ASSET_BYTES
    || typeof request.mimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(request.mimeType)
    || !Number.isSafeInteger(request.offset) || request.offset < 0
    || request.offset % REFINEMENT_ASSET_RPC_CHUNK_BYTES !== 0 || request.offset >= request.totalBytes
    || !Array.isArray(request.bytes)) {
    throw new TypeError("精修素材分块位置或元数据无效。");
  }
  const expectedLength = Math.min(REFINEMENT_ASSET_RPC_CHUNK_BYTES, request.totalBytes - request.offset);
  if (request.bytes.length !== expectedLength
    || request.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new TypeError("精修素材分块内容无效。");
  }
  if (request.offset === 0) {
    assertRefinementAssetMetadata(request.metadata);
    if (request.metadata.assetId !== request.assetId || request.metadata.jobId !== request.jobId
      || request.metadata.role !== request.role || request.metadata.sha256 !== request.sha256
      || request.metadata.size !== request.totalBytes || request.metadata.mimeType !== request.mimeType) {
      throw new TypeError("精修素材分块与元数据不匹配。");
    }
  } else if (Object.hasOwn(request, "metadata")) {
    throw new TypeError("精修素材元数据只能随首块发送。");
  }
  return {
    transferId: request.transferId,
    assetId: request.assetId,
    jobId: request.jobId,
    role: request.role,
    sha256: request.sha256,
    totalBytes: request.totalBytes,
    mimeType: request.mimeType,
    offset: request.offset,
    bytes: request.bytes
  };
}

function assertRefinementAssetReadRequest(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_REFINEMENT_ASSET_READ"
    || Object.keys(request).some((key) => !["type", "assetId", "offset"].includes(key))) {
    throw new TypeError("精修素材读取参数无效。");
  }
  const assetId = assertStoredId(request.assetId, "精修素材");
  const offset = request.offset === undefined ? 0 : request.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % REFINEMENT_ASSET_RPC_CHUNK_BYTES !== 0) {
    throw new RangeError("精修素材分块位置无效。");
  }
  return { assetId, offset };
}

export async function handleWorkbenchRefinementAssetWriteRequest({ request, sender, isTrustedSender, getWorkbenchDb, transfers = refinementAssetWriteTransfers } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "精修素材写入请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function" || !(transfers instanceof Map)) {
    return { accepted: false, error: "精修素材写入服务尚未准备好。" };
  }
  try {
    const chunk = assertRefinementAssetChunk(request, "WORKBENCH_REFINEMENT_ASSET_WRITE");
    let transfer = transfers.get(chunk.transferId);
    if (chunk.offset === 0) {
      if (transfer) throw new TypeError("精修素材传输编号已存在。");
      const bufferedBytes = [...transfers.values()].reduce((sum, current) => sum + current.bufferedBytes, 0);
      if (bufferedBytes + chunk.bytes.length > MAX_REFINEMENT_ASSET_STAGING_BYTES) {
        throw new RangeError("精修素材并行传输超过暂存内存上限。");
      }
      transfer = {
        asset: structuredClone(request.metadata), assetId: chunk.assetId, jobId: chunk.jobId,
        role: chunk.role, sha256: chunk.sha256, totalBytes: chunk.totalBytes,
        mimeType: chunk.mimeType, nextOffset: 0, bufferedBytes: 0, chunks: []
      };
      transfers.set(chunk.transferId, transfer);
    } else if (!transfer) {
      throw new TypeError("精修素材传输状态无效。");
    }
    if (transfer.assetId !== chunk.assetId || transfer.jobId !== chunk.jobId || transfer.role !== chunk.role
      || transfer.sha256 !== chunk.sha256 || transfer.totalBytes !== chunk.totalBytes || transfer.mimeType !== chunk.mimeType
      || transfer.nextOffset !== chunk.offset) {
      throw new TypeError("精修素材分块顺序或传输信息不匹配。");
    }
    const bufferedBytes = [...transfers.values()].reduce((sum, current) => sum + current.bufferedBytes, 0);
    if (bufferedBytes + chunk.bytes.length > MAX_REFINEMENT_ASSET_STAGING_BYTES) {
      throw new RangeError("精修素材并行传输超过暂存内存上限。");
    }
    transfer.chunks.push(Uint8Array.from(chunk.bytes));
    transfer.bufferedBytes += chunk.bytes.length;
    transfer.nextOffset += chunk.bytes.length;
    if (transfer.nextOffset < transfer.totalBytes) {
      return { accepted: true, result: { transferId: chunk.transferId, assetId: chunk.assetId, nextOffset: transfer.nextOffset, complete: false } };
    }
    try {
      const blob = new Blob(transfer.chunks, { type: transfer.mimeType });
      const asset = await getWorkbenchDb().saveRefinementAssetBlob(transfer.asset, blob);
      return { accepted: true, result: { transferId: chunk.transferId, assetId: chunk.assetId, nextOffset: transfer.totalBytes, complete: true, asset } };
    } finally {
      transfers.delete(chunk.transferId);
    }
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "精修素材写入失败。" };
  }
}

export async function handleWorkbenchRefinementAssetReadRequest({ request, sender, isTrustedSender, getWorkbenchDb } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "精修素材读取请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function") return { accepted: false, error: "精修素材读取服务尚未准备好。" };
  try {
    const { assetId, offset } = assertRefinementAssetReadRequest(request);
    const record = await getWorkbenchDb().getRefinementAssetForTransfer(assetId);
    if (!record) throw new TypeError("精修素材不存在。");
    const asset = refinementAssetMetadataOnly(record);
    assertRefinementAssetMetadata(asset);
    const blob = record.blob;
    if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== asset.size || blob.type !== asset.mimeType
      || offset >= asset.size) {
      throw new TypeError("精修素材缺失、不可读取或分块位置超出范围。");
    }
    const end = Math.min(asset.size, offset + REFINEMENT_ASSET_RPC_CHUNK_BYTES);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("精修素材分块读取失败。");
    return {
      accepted: true,
      result: {
        assetId, jobId: asset.jobId, role: asset.role, sha256: asset.sha256,
        offset, totalBytes: asset.size, mimeType: asset.mimeType, bytes: Array.from(new Uint8Array(buffer))
      }
    };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "精修素材读取失败。" };
  }
}

export async function handleWorkbenchRefinementAssetAbortRequest({ request, sender, isTrustedSender, transfers = refinementAssetWriteTransfers } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "精修素材取消请求来源无效。" };
  }
  try {
    if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_REFINEMENT_ASSET_ABORT"
      || Object.keys(request).some((key) => !["type", "transferId", "assetId"].includes(key))) {
      throw new TypeError("精修素材取消参数无效。");
    }
    assertStoredId(request.transferId, "精修素材传输");
    const assetId = assertStoredId(request.assetId, "精修素材");
    const transfer = transfers.get(request.transferId);
    if (transfer?.assetId === assetId) transfers.delete(request.transferId);
    return { accepted: true, result: { aborted: transfer?.assetId === assetId } };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "精修素材取消失败。" };
  }
}

function assertCreativeAssetBlobChunk(request) {
  const allowed = new Set(["type", "transferId", "blobId", "sha256", "totalBytes", "mimeType", "offset", "metadata", "bytes"]);
  assertPlainRecord(request, "创作素材 Blob 分块请求");
  if (request.type !== "WORKBENCH_CREATIVE_ASSET_WRITE"
    || Reflect.ownKeys(request).some((key) => typeof key !== "string" || !allowed.has(key))) {
    throw new TypeError("创作素材 Blob 分块参数无效。");
  }
  assertStoredId(request.transferId, "创作素材传输");
  assertStoredId(request.blobId, "创作素材 Blob");
  if (typeof request.sha256 !== "string" || !SHA256_PATTERN.test(request.sha256)
    || !Number.isSafeInteger(request.totalBytes) || request.totalBytes <= 0 || request.totalBytes > MAX_ASSET_RPC_BYTES
    || typeof request.mimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(request.mimeType)
    || !Number.isSafeInteger(request.offset) || request.offset < 0
    || request.offset % CREATIVE_ASSET_RPC_CHUNK_BYTES !== 0 || request.offset >= request.totalBytes
    || !Array.isArray(request.bytes)) {
    throw new TypeError("创作素材 Blob 分块位置或元数据无效。");
  }
  const expectedLength = Math.min(CREATIVE_ASSET_RPC_CHUNK_BYTES, request.totalBytes - request.offset);
  assertCreativeAssetByteArray(request.bytes, expectedLength, "创作素材 Blob 分块内容");
  if (request.offset === 0) {
    assertCreativeJsonRecord(request.metadata, "创作素材 Blob 元数据", "blobId");
    if (Reflect.ownKeys(request.metadata).length !== 3
      || request.metadata.blobId !== request.blobId || request.metadata.sha256 !== request.sha256
      || request.metadata.size !== request.totalBytes) {
      throw new TypeError("创作素材 Blob 首块元数据不匹配。");
    }
  } else if (Object.hasOwn(request, "metadata")) {
    throw new TypeError("创作素材 Blob 元数据只能随首块发送。");
  }
  return {
    transferId: request.transferId,
    blobId: request.blobId,
    sha256: request.sha256,
    totalBytes: request.totalBytes,
    mimeType: request.mimeType,
    offset: request.offset,
    bytes: request.bytes
  };
}

function assertCreativeAssetByteArray(bytes, expectedLength, label) {
  if (!Array.isArray(bytes) || bytes.length !== expectedLength || Reflect.ownKeys(bytes).length !== expectedLength + 1) {
    throw new TypeError(`${label}无效。`);
  }
  for (let index = 0; index < expectedLength; index += 1) {
    if (!Object.hasOwn(bytes, index) || !Number.isInteger(bytes[index]) || bytes[index] < 0 || bytes[index] > 255) {
      throw new TypeError(`${label}无效。`);
    }
  }
}

export async function handleWorkbenchCreativeAssetWriteRequest({
  request, sender, isTrustedSender, getWorkbenchDb, transfers = creativeAssetBlobWriteTransfers
} = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "创作素材 Blob 写入请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function" || !(transfers instanceof Map)) {
    return { accepted: false, error: "创作素材 Blob 写入服务尚未准备好。" };
  }

  let cleanupTransfer = null;
  try {
    const chunk = assertCreativeAssetBlobChunk(request);
    let transfer = transfers.get(chunk.transferId);
    if (chunk.offset === 0) {
      if (transfer) throw new TypeError("创作素材 Blob 传输编号已存在。");
      const stagedBytes = [...transfers.values()].reduce((sum, current) => sum + current.bufferedBytes, 0);
      if (stagedBytes + chunk.bytes.length > MAX_CREATIVE_ASSET_STAGING_BYTES) {
        throw new RangeError("创作素材 Blob 并行传输超过暂存内存上限。");
      }
      transfer = {
        transferId: chunk.transferId,
        blobId: chunk.blobId, sha256: chunk.sha256, totalBytes: chunk.totalBytes, mimeType: chunk.mimeType,
        nextOffset: 0, bufferedBytes: 0, chunks: []
      };
      transfers.set(chunk.transferId, transfer);
      cleanupTransfer = transfer;
    } else if (!transfer) {
      throw new TypeError("创作素材 Blob 传输状态无效。");
    } else {
      cleanupTransfer = transfer;
    }
    if (transfer.blobId !== chunk.blobId || transfer.sha256 !== chunk.sha256
      || transfer.totalBytes !== chunk.totalBytes || transfer.mimeType !== chunk.mimeType
      || transfer.nextOffset !== chunk.offset) {
      throw new TypeError("创作素材 Blob 分块顺序或传输信息不匹配。");
    }
    const stagedBytes = [...transfers.values()].reduce((sum, current) => sum + current.bufferedBytes, 0);
    if (stagedBytes + chunk.bytes.length > MAX_CREATIVE_ASSET_STAGING_BYTES) {
      throw new RangeError("创作素材 Blob 并行传输超过暂存内存上限。");
    }
    transfer.chunks.push(Uint8Array.from(chunk.bytes));
    transfer.bufferedBytes += chunk.bytes.length;
    transfer.nextOffset += chunk.bytes.length;
    if (transfer.nextOffset < transfer.totalBytes) {
      return { accepted: true, result: { transferId: chunk.transferId, blobId: chunk.blobId, nextOffset: transfer.nextOffset, complete: false } };
    }

    try {
      const blob = new Blob(transfer.chunks, { type: transfer.mimeType });
      const fingerprint = await readBlobFingerprint(blob);
      if (fingerprint.size !== transfer.totalBytes || fingerprint.sha256 !== transfer.sha256) {
        throw new TypeError("创作素材 Blob 摘要或大小校验失败。");
      }
      const metadata = await getWorkbenchDb().createCreativeAssetBlob({
        blobId: transfer.blobId, sha256: transfer.sha256, size: transfer.totalBytes, blob
      });
      if (!metadata || metadata.blobId !== transfer.blobId || metadata.sha256 !== transfer.sha256
        || metadata.size !== transfer.totalBytes) {
        throw new TypeError("创作素材 Blob 写入回执无效。");
      }
      return {
        accepted: true,
        result: {
          transferId: chunk.transferId, blobId: chunk.blobId, nextOffset: transfer.totalBytes,
          complete: true, metadata: { blobId: metadata.blobId, sha256: metadata.sha256, size: metadata.size }
        }
      };
    } finally {
      transfers.delete(chunk.transferId);
    }
  } catch (error) {
    if (cleanupTransfer && transfers.get(cleanupTransfer.transferId) === cleanupTransfer) {
      transfers.delete(cleanupTransfer.transferId);
    } else if (typeof request?.transferId === "string" && request.offset !== 0) {
      const transfer = transfers.get(request.transferId);
      if (transfer && transfer.blobId === request.blobId) transfers.delete(request.transferId);
    }
    return { accepted: false, error: error instanceof Error ? error.message : "创作素材 Blob 写入失败。" };
  }
}

function assertCreativeAssetBlobReadRequest(request) {
  assertPlainRecord(request, "创作素材 Blob 读取请求");
  if (request.type !== "WORKBENCH_CREATIVE_ASSET_READ"
    || Reflect.ownKeys(request).some((key) => typeof key !== "string" || !["type", "blobId", "offset"].includes(key))) {
    throw new TypeError("创作素材 Blob 读取参数无效。");
  }
  const blobId = assertStoredId(request.blobId, "创作素材 Blob");
  const offset = request.offset === undefined ? 0 : request.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % CREATIVE_ASSET_RPC_CHUNK_BYTES !== 0) {
    throw new RangeError("创作素材 Blob 分块位置无效。");
  }
  return { blobId, offset };
}

export async function handleWorkbenchCreativeAssetReadRequest({ request, sender, isTrustedSender, getWorkbenchDb } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "创作素材 Blob 读取请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function") return { accepted: false, error: "创作素材 Blob 读取服务尚未准备好。" };
  try {
    const { blobId, offset } = assertCreativeAssetBlobReadRequest(request);
    const db = getWorkbenchDb();
    const record = await db.getCreativeAssetBlobForTransfer(blobId);
    const blob = await db.getCreativeAssetBlob(blobId);
    if (!record || record.blobId !== blobId || typeof record.sha256 !== "string" || !SHA256_PATTERN.test(record.sha256)
      || !Number.isSafeInteger(record.size) || record.size <= 0 || record.size > MAX_ASSET_RPC_BYTES
      || typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== record.size
      || !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(blob.type) || offset >= record.size) {
      throw new TypeError("创作素材 Blob 不存在、不可读取或分块位置超出范围。");
    }
    const end = Math.min(record.size, offset + CREATIVE_ASSET_RPC_CHUNK_BYTES);
    const buffer = await blob.slice(offset, end).arrayBuffer();
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("创作素材 Blob 分块读取失败。");
    return {
      accepted: true,
      result: {
        blobId, sha256: record.sha256, totalBytes: record.size, mimeType: blob.type,
        offset, bytes: Array.from(new Uint8Array(buffer))
      }
    };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "创作素材 Blob 读取失败。" };
  }
}

export async function handleWorkbenchCreativeAssetAbortRequest({
  request, sender, isTrustedSender, transfers = creativeAssetBlobWriteTransfers
} = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "创作素材 Blob 取消请求来源无效。" };
  }
  try {
    assertPlainRecord(request, "创作素材 Blob 取消请求");
    if (request.type !== "WORKBENCH_CREATIVE_ASSET_ABORT"
      || Reflect.ownKeys(request).some((key) => typeof key !== "string" || !["type", "transferId", "blobId"].includes(key))) {
      throw new TypeError("创作素材 Blob 取消参数无效。");
    }
    assertStoredId(request.transferId, "创作素材传输");
    const blobId = assertStoredId(request.blobId, "创作素材 Blob");
    const transfer = transfers.get(request.transferId);
    if (transfer?.blobId === blobId) transfers.delete(request.transferId);
    return { accepted: true, result: { aborted: transfer?.blobId === blobId } };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "创作素材 Blob 取消失败。" };
  }
}

function requireReadRequest(request, operation) {
  if (!request || typeof request !== "object" || Array.isArray(request) || request.type !== "WORKBENCH_DB_READ" || request.operation !== operation) {
    throw new TypeError("工作台读取请求无效。");
  }
  const parameter = operation === "listBatches" ? "limit"
    : operation === "getCommand" ? "commandId"
      : "batchId";
  const allowed = new Set(["type", "operation", parameter]);
  if (Object.keys(request).some((key) => !allowed.has(key))) throw new TypeError("工作台读取参数无效。");
}

function requireReadId(value, prefix) {
  if (!isStoredId(value, prefix)) throw new TypeError("工作台记录编号无效。");
  return value;
}

function validateReadParameters(request, operation) {
  requireReadRequest(request, operation);
  if (operation === "getBatch" || operation === "listBatchItems") return { id: requireReadId(request.batchId, "batch") };
  if (operation === "getCommand") return { id: requireReadId(request.commandId, "command") };
  const limit = request.limit === undefined ? 100 : request.limit;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 100) throw new RangeError("工作台批次数量无效。");
  return { limit };
}

export async function handleWorkbenchDbReadRequest({ request, sender, isTrustedSender, getWorkbenchDb } = {}) {
  if (typeof isTrustedSender !== "function" || !isTrustedSender(sender)) {
    return { accepted: false, error: "工作台读取请求来源无效。" };
  }
  if (typeof getWorkbenchDb !== "function") return { accepted: false, error: "工作台读取服务尚未准备好。" };

  try {
    const operation = request?.operation;
    if (!["getBatch", "getCommand", "listBatches", "listBatchItems"].includes(operation)) {
      throw new TypeError("工作台读取操作无效。");
    }
    const parameters = validateReadParameters(request, operation);
    const database = getWorkbenchDb();
    let result;
    if (operation === "getBatch") result = await database.getBatch(parameters.id);
    else if (operation === "getCommand") result = await database.getCommand(parameters.id);
    else if (operation === "listBatches") result = await database.listBatches(parameters.limit);
    else result = await database.listBatchItems(parameters.id);
    return { accepted: true, result: result ?? null };
  } catch (error) {
    return { accepted: false, error: error instanceof Error ? error.message : "工作台记录读取失败。" };
  }
}

export function createWorkbenchDbReader({ sendMessage } = {}) {
  if (typeof sendMessage !== "function") throw new TypeError("工作台读取通信尚未准备好。");

  async function read(operation, parameters = {}) {
    const response = await sendMessage({ type: "WORKBENCH_DB_READ", operation, ...parameters });
    if (response?.accepted !== true) throw new Error(response?.error || "工作台记录读取失败。");
    return response.result;
  }

  return Object.freeze({
    async getBatch(batchId) {
      return read("getBatch", { batchId: requireReadId(batchId, "batch") });
    },
    async getCommand(commandId) {
      return read("getCommand", { commandId: requireReadId(commandId, "command") });
    },
    async listBatches(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 0 || limit > 100) throw new RangeError("工作台批次数量无效。");
      return read("listBatches", { limit });
    },
    async listBatchItems(batchId) {
      return read("listBatchItems", { batchId: requireReadId(batchId, "batch") });
    }
  });
}

export function createWorkbenchDbClient({ sendMessage } = {}) {
  if (typeof sendMessage !== "function") throw new TypeError("工作台数据库通信尚未准备好。");

  async function studio(operation, parameters = {}) {
    const response = await sendMessage({ type: "WORKBENCH_STUDIO_DB", operation, ...parameters });
    if (response?.accepted !== true) {
      const error = new Error(response?.error || "工作台数据库操作失败。");
      if (response?.errorName === "ConflictError") error.name = "ConflictError";
      throw error;
    }
    return response.result;
  }

  const batchReader = createWorkbenchDbReader({ sendMessage });
  const portableStore = Object.freeze({
    getActiveTransfer: () => studio("getActivePortableTransfer"),
    getTransfer(transferId) { return studio("getPortableTransfer", { transferId: assertRpcId(transferId, "备份恢复") }); },
    beginTransfer(transfer, { requireEmptyTarget = false } = {}) {
      assertPortableTransfer(transfer);
      return studio("beginPortableTransfer", { transfer, requireEmptyTarget });
    },
    updateTransfer(transferId, patch) {
      assertStoredId(transferId, "备份恢复");
      return studio("updatePortableTransfer", { transferId, patch });
    },
    readStorePage(storeName, offset = 0, limit = 100) {
      assertPortableStoreName(storeName);
      return studio("readPortableStorePage", { storeName, offset, limit });
    },
    writeStore(transferId, storeName, records) {
      assertStoredId(transferId, "备份恢复");
      assertPortableStoreName(storeName);
      return studio("writePortableStore", { transferId, storeName, records });
    }
  });
  const templateStore = Object.freeze({
    createTemplate(template) {
      assertTemplateRecord(template);
      if (template.revision !== 1) throw new RangeError("新建模板必须从修订版 1 开始。");
      return studio("createTemplate", { template });
    },
    appendTemplateRevision(template, expectedCurrentRevision) {
      assertTemplateRecord(template);
      if (!Number.isSafeInteger(expectedCurrentRevision) || expectedCurrentRevision < 1
        || template.revision !== expectedCurrentRevision + 1) throw new TypeError("模板修订 CAS 参数无效。");
      return studio("appendTemplateRevision", { template, expectedCurrentRevision });
    },
    getCurrentTemplate(templateId) { return studio("getCurrentTemplate", { templateId: assertRpcId(templateId, "工作流模板") }); },
    getTemplateRevision(templateId, revision) {
      if (!Number.isSafeInteger(revision) || revision < 1) throw new TypeError("模板修订号无效。");
      return studio("getTemplateRevision", { templateId: assertRpcId(templateId, "工作流模板"), revision });
    },
    listCurrentTemplates: () => studio("listCurrentTemplates"),
    listTemplateRevisions(templateId) { return studio("listTemplateRevisions", { templateId: assertRpcId(templateId, "工作流模板") }); }
  });

  const workflowStore = Object.freeze({
    createRun(run) { assertRunRecord(run); return studio("createRun", { run }); },
    getRun(workflowId) { return studio("getRun", { workflowId: assertRpcId(workflowId, "工作流运行记录") }); },
    listRuns() { return studio("listRuns"); },
    async updateRun(workflowId, updater) {
      const id = assertRpcId(workflowId, "工作流运行记录");
      if (typeof updater !== "function") throw new TypeError("工作流更新需要同步回调。");
      const snapshot = await studio("getRunSnapshot", { workflowId: id });
      if (!snapshot?.run) return null;
      const next = updater(structuredClone(snapshot.run));
      if (next && typeof next.then === "function") throw new TypeError("工作流持久更新回调必须同步完成。");
      if (next === undefined) return structuredClone(snapshot.run);
      assertRunRecord(next);
      if (next.workflowId !== id) throw new TypeError("工作流更新不能更改运行编号。");
      return studio("replaceRun", { workflowId: id, expectedRevision: snapshot.revision, run: next });
    }
  });

  const refinementStore = Object.freeze({
    createRefinementJob(job, tiles) {
      assertRefinementRecord(job, "jobId", "精修作业");
      if (!Array.isArray(tiles)) throw new TypeError("精修切片列表无效。");
      tiles.forEach((tile) => assertRefinementRecord(tile, "tileId", "精修切片"));
      return studio("createRefinementJob", { job, tiles });
    },
    getRefinementJob(jobId) { return studio("getRefinementJob", { jobId: assertStoredId(jobId, "精修作业") }); },
    listRefinementJobs: () => studio("listRefinementJobs"),
    listRefinementJobsPage(filters = {}) {
      return studio("listRefinementJobsPage", { filters: assertRefinementJobPageFilters(filters) });
    },
    updateRefinementJob(jobId, expectedRevision, patch) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new TypeError("精修作业更新 CAS 参数无效。");
      assertRefinementPatch(patch, new Set(["jobId", "revision"]), "精修作业更新");
      return studio("updateRefinementJob", { jobId: assertStoredId(jobId, "精修作业"), expectedRevision, patch });
    },
    getRefinementTile(jobId, tileId) {
      return studio("getRefinementTile", { jobId: assertStoredId(jobId, "精修作业"), tileId: assertStoredId(tileId, "精修切片") });
    },
    listRefinementTiles(jobId) { return studio("listRefinementTiles", { jobId: assertStoredId(jobId, "精修作业") }); },
    updateRefinementTile(jobId, tileId, expectedRevision, patch) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new TypeError("精修切片更新 CAS 参数无效。");
      assertRefinementPatch(patch, new Set(["jobId", "tileId", "key", "revision"]), "精修切片更新");
      return studio("updateRefinementTile", {
        jobId: assertStoredId(jobId, "精修作业"), tileId: assertStoredId(tileId, "精修切片"), expectedRevision, patch
      });
    },
    createCompositionAttempt(attempt) {
      assertRefinementRecord(attempt, "compositionId", "合成尝试");
      assertStoredId(attempt.jobId, "精修作业");
      return studio("createCompositionAttempt", { attempt });
    },
    getCompositionAttempt(compositionId) {
      return studio("getCompositionAttempt", { compositionId: assertStoredId(compositionId, "合成尝试") });
    },
    listCompositionAttempts(jobId) { return studio("listCompositionAttempts", { jobId: assertStoredId(jobId, "精修作业") }); },
    updateCompositionAttempt(compositionId, expectedRevision, patch) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new TypeError("合成尝试更新 CAS 参数无效。");
      assertRefinementPatch(patch, new Set(["compositionId", "jobId", "revision"]), "合成尝试更新");
      return studio("updateCompositionAttempt", {
        compositionId: assertStoredId(compositionId, "合成尝试"), expectedRevision, patch
      });
    },
    saveRefinementAssetMetadata(asset) {
      assertRefinementAssetMetadata(asset);
      return studio("saveRefinementAssetMetadata", { asset });
    },
    getRefinementAssetMetadata(assetId) {
      return studio("getRefinementAssetMetadata", { assetId: assertStoredId(assetId, "精修素材") });
    },
    listRefinementAssetMetadata(jobId) { return studio("listRefinementAssetMetadata", { jobId: assertStoredId(jobId, "精修作业") }); },
    async saveRefinementAsset(asset, blob) {
      assertRefinementAssetMetadata(asset);
      if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== asset.size || blob.type !== asset.mimeType) {
        throw new TypeError("精修素材 Blob 与元数据不匹配。");
      }
      const randomUUID = globalThis.crypto?.randomUUID;
      if (typeof randomUUID !== "function") throw new Error("精修素材传输编号服务尚未准备好。");
      const transferId = `refinement-upload-${randomUUID.call(globalThis.crypto)}`;
      let offset = 0;
      let attempted = false;
      try {
        while (offset < blob.size) {
          const end = Math.min(blob.size, offset + REFINEMENT_ASSET_RPC_CHUNK_BYTES);
          const buffer = await blob.slice(offset, end).arrayBuffer();
          if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("精修素材分块读取失败。");
          attempted = true;
          const response = await sendMessage({
            type: "WORKBENCH_REFINEMENT_ASSET_WRITE", transferId,
            assetId: asset.assetId, jobId: asset.jobId, role: asset.role, sha256: asset.sha256,
            totalBytes: asset.size, mimeType: asset.mimeType, offset,
            ...(offset === 0 ? { metadata: asset } : {}), bytes: Array.from(new Uint8Array(buffer))
          });
          if (response?.accepted !== true) throw new Error(response?.error || "精修素材写入失败。");
          const result = response.result;
          if (!result || result.transferId !== transferId || result.assetId !== asset.assetId
            || result.nextOffset !== end || result.complete !== (end === blob.size)) {
            throw new TypeError("精修素材写入回执无效。");
          }
          if (end === blob.size) {
            assertRefinementAssetMetadata(result.asset);
            if (!sameRefinementAssetIdentity(result.asset, asset)) throw new TypeError("精修素材写入回执无效。");
            return result.asset;
          }
          offset = end;
        }
      } catch (error) {
        if (attempted) {
          try { await sendMessage({ type: "WORKBENCH_REFINEMENT_ASSET_ABORT", transferId, assetId: asset.assetId }); } catch {}
        }
        throw error;
      }
      throw new Error("精修素材分块传输未完成。");
    },
    async loadRefinementAssetBlob(assetId) {
      const id = assertStoredId(assetId, "精修素材");
      const chunks = [];
      let offset = 0;
      let identity = null;
      do {
        const response = await sendMessage({ type: "WORKBENCH_REFINEMENT_ASSET_READ", assetId: id, offset });
        if (response?.accepted !== true) throw new Error(response?.error || "精修素材读取失败。");
        const result = response.result;
        if (!result || result.assetId !== id || typeof result.jobId !== "string" || !SAFE_STORED_ID.test(result.jobId) || typeof result.role !== "string"
          || !REFINEMENT_ROLE_PATTERN.test(result.role) || typeof result.sha256 !== "string" || !SHA256_PATTERN.test(result.sha256)
          || result.offset !== offset || !Number.isSafeInteger(result.totalBytes) || result.totalBytes <= 0
          || result.totalBytes > MAX_REFINEMENT_ASSET_BYTES || typeof result.mimeType !== "string"
          || !/^image\/[a-z0-9][a-z0-9.+-]*$/.test(result.mimeType) || !Array.isArray(result.bytes)
          || result.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
          throw new TypeError("精修素材分块响应无效。");
        }
        const currentIdentity = {
          jobId: result.jobId, role: result.role, sha256: result.sha256, totalBytes: result.totalBytes, mimeType: result.mimeType
        };
        if (identity && Object.keys(identity).some((key) => identity[key] !== currentIdentity[key])) {
          throw new Error("精修素材在读取期间发生变化。");
        }
        identity ||= currentIdentity;
        const expectedLength = Math.min(REFINEMENT_ASSET_RPC_CHUNK_BYTES, result.totalBytes - offset);
        if (result.bytes.length !== expectedLength) throw new TypeError("精修素材分块长度无效。");
        chunks.push(Uint8Array.from(result.bytes));
        offset += result.bytes.length;
      } while (offset < identity.totalBytes);
      return new Blob(chunks, { type: identity.mimeType });
    }
  });

  const creativeProjects = Object.freeze({
    getProject(id) { return studio("creativeGetProject", { id: assertRpcId(id, "创作项目") }); },
    createProject(project) {
      assertCreativeJsonRecord(project, "创作项目");
      if (project.revision !== undefined && project.revision !== 1) throw new TypeError("创作项目初始修订号无效。");
      return studio("creativeCreateProject", { project });
    },
    updateProject(id, expectedRevision, patch) {
      assertCreativeExpectedRevision(expectedRevision, "创作项目");
      return studio("creativeUpdateProject", {
        id: assertRpcId(id, "创作项目"), expectedRevision, patch: assertCreativePatch(patch, "创作项目更新")
      });
    },
    listProjects: () => studio("creativeListProjects")
  });

  const creativeVersions = Object.freeze({
    createVersion(version) { return studio("creativeCreateVersion", { version: assertCreativeJsonRecord(version, "创作版本") }); },
    getVersion(id) { return studio("creativeGetVersion", { id: assertRpcId(id, "创作版本") }); },
    listVersionsByProject(projectId) {
      return studio("creativeListVersionsByProject", { projectId: assertRpcId(projectId, "创作项目") });
    }
  });

  const creativeAssets = Object.freeze({
    createAsset(asset) { return studio("creativeCreateAsset", { asset: assertCreativeJsonRecord(asset, "创作素材") }); },
    getAsset(id) { return studio("creativeGetAsset", { id: assertRpcId(id, "创作素材") }); },
    listAssetsByProject(projectId) {
      return studio("creativeListAssetsByProject", { projectId: assertRpcId(projectId, "创作项目") });
    }
  });

  const creativeAssetBlobs = Object.freeze({
    findByHashAndSize(sha256, size) {
      if (typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)
        || !Number.isSafeInteger(size) || size <= 0 || size > MAX_ASSET_RPC_BYTES) {
        throw new TypeError("创作素材摘要或大小无效。");
      }
      return studio("creativeFindAssetBlobsByHashAndSize", { sha256, size }).then((records) => {
        if (!Array.isArray(records) || records.some((record) => !record || Object.keys(record).length !== 3
          || !SAFE_STORED_ID.test(record.blobId) || record.sha256 !== sha256 || record.size !== size)) {
          throw new TypeError("创作素材摘要索引响应无效。");
        }
        return records;
      });
    },
    async createBlob(record) {
      assertCreativeAssetBlobRecord(record);
      const randomUUID = globalThis.crypto?.randomUUID;
      if (typeof randomUUID !== "function") throw new Error("创作素材传输编号服务尚未准备好。");
      const transferId = `creative-blob-upload-${randomUUID.call(globalThis.crypto)}`;
      assertStoredId(transferId, "创作素材传输");
      let offset = 0;
      let attempted = false;
      try {
        while (offset < record.size) {
          const end = Math.min(record.size, offset + CREATIVE_ASSET_RPC_CHUNK_BYTES);
          const buffer = await record.blob.slice(offset, end).arrayBuffer();
          if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("创作素材分块读取失败。");
          attempted = true;
          const response = await sendMessage({
            type: "WORKBENCH_CREATIVE_ASSET_WRITE", transferId, blobId: record.blobId, sha256: record.sha256,
            totalBytes: record.size, mimeType: record.blob.type, offset,
            ...(offset === 0 ? { metadata: { blobId: record.blobId, sha256: record.sha256, size: record.size } } : {}),
            bytes: Array.from(new Uint8Array(buffer))
          });
          if (response?.accepted !== true) throw new Error(response?.error || "创作素材 Blob 写入失败。");
          const result = response.result;
          if (!result || result.transferId !== transferId || result.blobId !== record.blobId
            || result.nextOffset !== end || result.complete !== (end === record.size)
            || Object.keys(result).length !== (end === record.size ? 5 : 4)) {
            throw new TypeError("创作素材 Blob 写入回执无效。");
          }
          if (end === record.size) {
            const metadata = result.metadata;
            if (!metadata || Object.keys(metadata).length !== 3 || metadata.blobId !== record.blobId
              || metadata.sha256 !== record.sha256 || metadata.size !== record.size) {
              throw new TypeError("创作素材 Blob 写入回执无效。");
            }
            return { blobId: metadata.blobId, sha256: metadata.sha256, size: metadata.size };
          }
          offset = end;
        }
      } catch (error) {
        if (attempted) {
          try { await sendMessage({ type: "WORKBENCH_CREATIVE_ASSET_ABORT", transferId, blobId: record.blobId }); } catch {}
        }
        throw error;
      }
      throw new Error("创作素材 Blob 分块传输未完成。");
    },
    async getBlob(blobId) {
      const id = assertRpcId(blobId, "创作素材 Blob");
      const chunks = [];
      let offset = 0;
      let identity = null;
      do {
        const response = await sendMessage({ type: "WORKBENCH_CREATIVE_ASSET_READ", blobId: id, offset });
        if (response?.accepted !== true) throw new Error(response?.error || "创作素材 Blob 读取失败。");
        const result = response.result;
        if (!result || Object.keys(result).length !== 6 || result.blobId !== id
          || typeof result.sha256 !== "string" || !SHA256_PATTERN.test(result.sha256)
          || result.offset !== offset || !Number.isSafeInteger(result.totalBytes) || result.totalBytes <= 0
          || result.totalBytes > MAX_ASSET_RPC_BYTES || typeof result.mimeType !== "string"
          || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(result.mimeType) || result.mimeType !== result.mimeType.toLowerCase()
          || !Array.isArray(result.bytes) || result.bytes.length > CREATIVE_ASSET_RPC_CHUNK_BYTES) {
          throw new TypeError("创作素材 Blob 分块响应无效。");
        }
        const currentIdentity = { sha256: result.sha256, totalBytes: result.totalBytes, mimeType: result.mimeType };
        if (identity && Object.keys(identity).some((key) => identity[key] !== currentIdentity[key])) {
          throw new Error("创作素材 Blob 在读取期间发生变化。");
        }
        identity ||= currentIdentity;
        const expectedLength = Math.min(CREATIVE_ASSET_RPC_CHUNK_BYTES, result.totalBytes - offset);
        assertCreativeAssetByteArray(result.bytes, expectedLength, "创作素材 Blob 分块");
        chunks.push(Uint8Array.from(result.bytes));
        offset += result.bytes.length;
      } while (offset < identity.totalBytes);
      return new Blob(chunks, { type: identity.mimeType });
    }
  });

  const creativeFlows = Object.freeze({
    getFlow(id) { return studio("creativeGetFlow", { id: assertRpcId(id, "创作流程") }); },
    createFlow(flow) {
      assertCreativeJsonRecord(flow, "创作流程");
      if (flow.revision !== undefined && flow.revision !== 1) throw new TypeError("创作流程初始修订号无效。");
      return studio("creativeCreateFlow", { flow });
    },
    updateFlow(id, expectedRevision, patch) {
      assertCreativeExpectedRevision(expectedRevision, "创作流程");
      return studio("creativeUpdateFlow", { id: assertRpcId(id, "创作流程"), expectedRevision, patch: assertCreativePatch(patch, "创作流程更新") });
    },
    listFlowsByProject(projectId) { return studio("creativeListFlowsByProject", { projectId: assertRpcId(projectId, "创作项目") }); }
  });

  const creativeRuns = Object.freeze({
    getRun(id) { return studio("creativeGetRun", { id: assertRpcId(id, "创作运行") }); },
    createRun(run) {
      assertCreativeJsonRecord(run, "创作运行");
      if (run.revision !== undefined && run.revision !== 1) throw new TypeError("创作运行初始修订号无效。");
      return studio("creativeCreateRun", { run });
    },
    updateRun(id, expectedRevision, patch) {
      assertCreativeExpectedRevision(expectedRevision, "创作运行");
      return studio("creativeUpdateRun", { id: assertRpcId(id, "创作运行"), expectedRevision, patch: assertCreativePatch(patch, "创作运行更新") });
    },
    listRunsByProject(projectId) { return studio("creativeListRunsByProject", { projectId: assertRpcId(projectId, "创作项目") }); }
  });

  const creativeOperations = Object.freeze({
    getOperation(id) { return studio("creativeGetOperation", { id: assertRpcId(id, "创作操作") }); },
    createOperation(operationRecord) {
      assertCreativeJsonRecord(operationRecord, "创作操作");
      if (operationRecord.revision !== undefined && operationRecord.revision !== 1) throw new TypeError("创作操作初始修订号无效。");
      return studio("creativeCreateOperation", { operationRecord });
    },
    updateOperation(id, expectedRevision, patch) {
      assertCreativeExpectedRevision(expectedRevision, "创作操作");
      return studio("creativeUpdateOperation", { id: assertRpcId(id, "创作操作"), expectedRevision, patch: assertCreativePatch(patch, "创作操作更新") });
    },
    listOperationsByRun(runId) { return studio("creativeListOperationsByRun", { runId: assertRpcId(runId, "创作运行") }); }
  });

  const creativeReviewDecisions = Object.freeze({
    appendDecision(decision) { return studio("creativeAppendReviewDecision", { decision: assertCreativeJsonRecord(decision, "评审决策") }); },
    listDecisionsByProject(projectId) {
      return studio("creativeListReviewDecisionsByProject", { projectId: assertRpcId(projectId, "创作项目") });
    }
  });

  const creativeDeliverySets = Object.freeze({
    getDeliverySet(id) { return studio("creativeGetDeliverySet", { id: assertRpcId(id, "交付集") }); },
    createDeliverySet(deliverySet) {
      assertCreativeJsonRecord(deliverySet, "交付集");
      if (deliverySet.revision !== undefined && deliverySet.revision !== 1) throw new TypeError("交付集初始修订号无效。");
      return studio("creativeCreateDeliverySet", { deliverySet });
    },
    updateDeliverySet(id, expectedRevision, patch) {
      assertCreativeExpectedRevision(expectedRevision, "交付集");
      return studio("creativeUpdateDeliverySet", { id: assertRpcId(id, "交付集"), expectedRevision, patch: assertCreativePatch(patch, "交付集更新") });
    },
    listDeliverySetsByProject(projectId) {
      return studio("creativeListDeliverySetsByProject", { projectId: assertRpcId(projectId, "创作项目") });
    }
  });

  const creative = Object.freeze({
    projects: creativeProjects,
    versions: creativeVersions,
    assets: creativeAssets,
    assetBlobs: creativeAssetBlobs,
    flows: creativeFlows,
    runs: creativeRuns,
    operations: creativeOperations,
    reviewDecisions: creativeReviewDecisions,
    deliverySets: creativeDeliverySets
  });

  const collectionStore = Object.freeze({
    listBatchMetadata: () => studio("listBatchMetadata"),
    listResultTags: () => studio("listResultTags"),
    setResultTags(projectId, resultId, tags) {
      if (!Array.isArray(tags) || tags.length > 100 || tags.some((tag) => typeof tag !== "string" || tag.length > 128)) {
        throw new TypeError("结果标签列表无效。");
      }
      return studio("setResultTags", {
        projectId: assertRpcId(projectId, "来源画布"), resultId: assertRpcId(resultId, "结果"), tags
      });
    },
    findStaleProjectIndexes(summaries) {
      const normalized = assertProjectIndexSummaries(summaries);
      return studio("findStaleProjectIndexes", { summaries: normalized });
    },
    replaceProjectResultIndex(summary, entries) {
      const [normalized] = assertProjectIndexSummaries([summary]);
      assertProjectResultIndexEntries(normalized.id, entries);
      return studio("replaceProjectResultIndex", { summary: normalized, entries });
    },
    listProjectResultIndexPage(filters, projectIds) {
      assertPlainRecord(filters, "画布结果筛选条件");
      assertJsonValue(filters, "画布结果筛选条件");
      filterAssetMetadata([], filters);
      if (!Array.isArray(projectIds) || projectIds.length > 10000) throw new TypeError("画布结果索引范围无效。");
      projectIds.forEach((id) => assertRpcId(id, "来源画布"));
      if (new Set(projectIds).size !== projectIds.length) throw new TypeError("画布结果索引范围不能重复。");
      return studio("listProjectResultIndexPage", { filters, projectIds });
    },
    getProjectResultMetadataByIds(references) {
      if (!Array.isArray(references) || references.length > 10000) throw new TypeError("画布结果编号列表无效。");
      const normalized = references.map((reference) => {
        assertPlainRecord(reference, "画布结果编号");
        if (Object.keys(reference).some((key) => !["projectId", "resultId"].includes(key))) throw new TypeError("画布结果编号字段无效。");
        return {
          projectId: assertRpcId(reference.projectId, "来源画布"),
          resultId: assertRpcId(reference.resultId, "结果")
        };
      });
      return studio("getProjectResultMetadataByIds", { references: normalized });
    },
    listFavoriteMetadata: () => studio("listFavoriteMetadata"),
    listFavoriteMetadataPage(filters) {
      assertPlainRecord(filters, "收藏素材筛选条件");
      assertJsonValue(filters, "收藏素材筛选条件");
      filterAssetMetadata([], filters);
      return studio("listFavoriteMetadataPage", { filters });
    },
    getFavoriteMetadataByIds(ids) {
      if (!Array.isArray(ids) || ids.length > 10000) throw new TypeError("收藏素材编号列表无效。");
      return studio("getFavoriteMetadataByIds", { ids: ids.map((id) => assertRpcId(id, "收藏素材")) });
    },
    findFavoritesByHash(sha256) { return studio("findFavoritesByHash", { sha256 }); },
    getFavorite(favoriteId) { return studio("getFavorite", { favoriteId: assertRpcId(favoriteId, "收藏素材") }); },
    async createFavorite(record, blob) {
      assertFavoriteRecord(record);
      if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== record.size || blob.type !== record.mimeType) {
        throw new TypeError("收藏原图必须是与元数据匹配的独立图片 Blob。");
      }
      if (blob.size > MAX_FAVORITE_BLOB_RPC_BYTES) throw new RangeError("收藏原图超过单素材传输上限。");
      const randomUUID = globalThis.crypto?.randomUUID;
      if (typeof randomUUID !== "function") throw new Error("收藏原图传输编号服务尚未准备好。");
      const transferId = `favorite-upload-${randomUUID.call(globalThis.crypto)}`;
      let offset = 0;
      let attempted = false;
      try {
        while (offset < blob.size) {
          const end = Math.min(blob.size, offset + FAVORITE_BLOB_RPC_CHUNK_BYTES);
          const buffer = await blob.slice(offset, end).arrayBuffer();
          if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("收藏原图分块读取失败。");
          const request = {
            type: "WORKBENCH_FAVORITE_BLOB_WRITE",
            transferId,
            favoriteId: record.id,
            offset,
            totalBytes: blob.size,
            mimeType: blob.type,
            ...(offset === 0 ? { record } : {}),
            bytes: Array.from(new Uint8Array(buffer))
          };
          attempted = true;
          const response = await sendMessage(request);
          if (response?.accepted !== true) throw new Error(response?.error || "收藏原图写入失败。");
          const result = response.result;
          if (!result || result.transferId !== transferId || result.nextOffset !== end
            || result.complete !== (end === blob.size)) throw new TypeError("收藏原图写入回执无效。");
          if (end === blob.size) {
            if (!result.favorite || result.favorite.id !== record.id) throw new TypeError("收藏原图写入回执无效。");
            return result.favorite;
          }
          offset = end;
        }
      } catch (error) {
        if (attempted) {
          try {
            await sendMessage({ type: "WORKBENCH_FAVORITE_BLOB_ABORT", transferId, favoriteId: record.id });
          } catch {}
        }
        throw error;
      }
      throw new Error("收藏原图分块传输未完成。");
    },
    async loadFavoriteBlob(favoriteId) {
      const id = assertRpcId(favoriteId, "收藏素材");
      const chunks = [];
      let offset = 0;
      let totalBytes = null;
      let mimeType = null;
      do {
        const response = await sendMessage({ type: "WORKBENCH_FAVORITE_BLOB_READ", favoriteId: id, offset });
        if (response?.accepted !== true) throw new Error(response?.error || "收藏原图读取失败。");
        const result = response.result;
        if (!result || result.favoriteId !== id || result.offset !== offset
          || !Number.isSafeInteger(result.totalBytes) || result.totalBytes <= 0 || result.totalBytes > MAX_FAVORITE_BLOB_RPC_BYTES
          || typeof result.mimeType !== "string" || !result.mimeType.toLowerCase().startsWith("image/")
          || result.mimeType !== result.mimeType.toLowerCase() || !Array.isArray(result.bytes)
          || result.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
          throw new TypeError("收藏原图分块响应无效。");
        }
        if (totalBytes === null) {
          totalBytes = result.totalBytes;
          mimeType = result.mimeType;
        } else if (totalBytes !== result.totalBytes || mimeType !== result.mimeType) {
          throw new Error("收藏原图在读取期间发生变化。");
        }
        const expectedLength = Math.min(FAVORITE_BLOB_RPC_CHUNK_BYTES, totalBytes - offset);
        if (result.bytes.length !== expectedLength) throw new TypeError("收藏原图分块长度无效。");
        chunks.push(Uint8Array.from(result.bytes));
        offset += result.bytes.length;
      } while (offset < totalBytes);
      return new Blob(chunks, { type: mimeType });
    },
    async restoreFavoriteBlob(transferId, record, blob) {
      assertStoredId(transferId, "备份恢复");
      assertFavoriteRecord(record);
      if (typeof Blob === "undefined" || !(blob instanceof Blob) || blob.size !== record.size || blob.type !== record.mimeType
        || blob.size <= 0 || blob.size > MAX_FAVORITE_BLOB_RPC_BYTES) throw new TypeError("收藏原图与备份资料不匹配。");
      let offset = 0;
      let attempted = false;
      try {
        while (offset < blob.size) {
          const end = Math.min(blob.size, offset + FAVORITE_BLOB_RPC_CHUNK_BYTES);
          const buffer = await blob.slice(offset, end).arrayBuffer();
          if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== end - offset) throw new Error("收藏原图分块读取失败。");
          const response = await sendMessage({
            type: "WORKBENCH_FAVORITE_BLOB_WRITE",
            transferId,
            favoriteId: record.id,
            offset,
            totalBytes: blob.size,
            mimeType: blob.type,
            restoreOnly: true,
            ...(offset === 0 ? { record } : {}),
            bytes: Array.from(new Uint8Array(buffer))
          });
          attempted = true;
          if (response?.accepted !== true) throw new Error(response?.error || "收藏原图恢复失败。");
          const result = response.result;
          if (!result || result.transferId !== transferId || result.nextOffset !== end
            || result.complete !== (end === blob.size) || (end === blob.size && result.favorite?.id !== record.id)) {
            throw new TypeError("收藏原图恢复回执无效。");
          }
          offset = end;
        }
        return { id: record.id };
      } catch (error) {
        if (attempted) {
          try { await sendMessage({ type: "WORKBENCH_FAVORITE_BLOB_ABORT", transferId, favoriteId: record.id }); } catch {}
        }
        throw error;
      }
    },
    updateFavorite(favoriteId, patch) {
      validatePatch(patch, new Set(["name", "tags", "sourceRefs", "updatedAt"]), "收藏素材更新");
      return studio("updateFavorite", { favoriteId: assertRpcId(favoriteId, "收藏素材"), patch });
    },
    createCollection(collection) { assertCollectionRecord(collection); return studio("createCollection", { collection }); },
    listCollections: () => studio("listCollections"),
    listCollectionFavorites(collectionId) {
      return studio("listCollectionFavorites", { collectionId: assertRpcId(collectionId, "素材集合") });
    },
    updateCollection(collectionId, patch) {
      validatePatch(patch, new Set(["name", "tags", "sortOrder", "updatedAt"]), "素材集合更新");
      return studio("updateCollection", { collectionId: assertRpcId(collectionId, "素材集合"), patch });
    },
    reorderCollections(collectionIds) {
      if (!Array.isArray(collectionIds) || collectionIds.length > 1000) throw new TypeError("素材集合顺序无效。");
      collectionIds.forEach((id) => assertRpcId(id, "素材集合"));
      return studio("reorderCollections", { collectionIds });
    },
    moveFavoritesToCollection(favoriteIds, collectionId) {
      if (!Array.isArray(favoriteIds) || favoriteIds.length > 1000) throw new TypeError("收藏素材编号列表无效。");
      favoriteIds.forEach((id) => assertRpcId(id, "收藏素材"));
      return studio("moveFavoritesToCollection", { favoriteIds, collectionId: assertRpcId(collectionId, "素材集合") });
    },
    removeFavoritesFromCollection(favoriteIds, collectionId) {
      if (!Array.isArray(favoriteIds) || favoriteIds.length > 1000) throw new TypeError("收藏素材编号列表无效。");
      favoriteIds.forEach((id) => assertRpcId(id, "收藏素材"));
      return studio("removeFavoritesFromCollection", { favoriteIds, collectionId: assertRpcId(collectionId, "素材集合") });
    },
    registerFavoriteUse(use) { return studio("registerFavoriteUse", { use }); },
    removeFavoriteUse(use) { return studio("removeFavoriteUse", { use }); },
    listFavoriteBlockers(favoriteId) { return studio("listFavoriteBlockers", { favoriteId: assertRpcId(favoriteId, "收藏素材") }); },
    deleteFavorite(favoriteId) { return studio("deleteFavorite", { favoriteId: assertRpcId(favoriteId, "收藏素材") }); }
  });

  const thumbnailStore = Object.freeze({
    async getThumbnailCache(cacheKey) {
      const key = assertThumbnailCacheKey(cacheKey);
      const response = await studio("getThumbnailCache", { cacheKey: key });
      if (response == null) return null;
      const { bytes, ...metadata } = response;
      if (!Array.isArray(bytes) || bytes.length !== metadata.blobSize || bytes.length > MAX_THUMBNAIL_BLOB_RPC_BYTES
        || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
        throw new TypeError("缩略图缓存响应无效。");
      }
      const blob = new Blob([Uint8Array.from(bytes)], { type: metadata.mimeType });
      assertThumbnailCacheMetadata(metadata, blob);
      return { ...metadata, blob };
    },
    async saveThumbnailCache(record, blob) {
      assertThumbnailCacheMetadata(record, blob);
      const buffer = await blob.arrayBuffer();
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== blob.size) throw new Error("缩略图缓存写入失败。");
      return studio("saveThumbnailCache", { record, bytes: Array.from(new Uint8Array(buffer)) });
    },
    pruneThumbnailCache(maxBytes = MAX_THUMBNAIL_CACHE_BYTES) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_THUMBNAIL_CACHE_BYTES) {
        throw new RangeError("缩略图缓存容量无效。");
      }
      return studio("pruneThumbnailCache", { maxBytes });
    }
  });

  async function loadAsset(assetId) {
    const id = assertRpcId(assetId, "核心素材");
    const chunks = [];
    let offset = 0;
    let totalBytes = null;
    let mimeType = null;
    do {
      const response = await sendMessage({ type: "WORKBENCH_ASSET_READ", assetId: id, offset });
      if (response?.accepted !== true) throw new Error(response?.error || "工作台素材读取失败。");
      const result = response.result;
      if (!result || result.assetId !== id || result.offset !== offset
        || !Number.isSafeInteger(result.totalBytes) || result.totalBytes <= 0 || result.totalBytes > MAX_ASSET_RPC_BYTES
        || typeof result.mimeType !== "string" || !result.mimeType
        || !Array.isArray(result.bytes) || result.bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
        throw new TypeError("工作台素材分块响应无效。");
      }
      if (totalBytes === null) {
        totalBytes = result.totalBytes;
        mimeType = result.mimeType;
      } else if (totalBytes !== result.totalBytes || mimeType !== result.mimeType) {
        throw new Error("工作台素材在读取期间发生变化。");
      }
      const expectedLength = Math.min(ASSET_RPC_CHUNK_BYTES, totalBytes - offset);
      if (result.bytes.length !== expectedLength) throw new TypeError("工作台素材分块长度无效。");
      chunks.push(Uint8Array.from(result.bytes));
      offset += result.bytes.length;
    } while (offset < totalBytes);
    return new Blob(chunks, { type: mimeType });
  }

  async function queryTaskRun({ projectId, taskId, runId } = {}) {
    const request = {
      type: "WORKBENCH_TASK_RUN_QUERY",
      projectId: assertRpcId(projectId, "来源画布"),
      taskId: assertRpcId(taskId, "本地任务"),
      runId: assertRpcId(runId, "任务运行")
    };
    const response = await sendMessage(request);
    if (response?.accepted !== true) throw new Error(response?.error || "工作流任务状态读取失败。");
    const status = response.result?.status;
    return { status: ["queued", "running", "completed", "failed"].includes(status) ? status : "unknown" };
  }

  const recipeStore = Object.freeze({
    saveCreationRecipe(recipe) { return studio("saveCreationRecipe", { recipe }); },
    getCreationRecipe(recipeId) { return studio("getCreationRecipe", { recipeId: assertRpcId(recipeId, "创作配方") }); },
    listCreationRecipes: () => studio("listCreationRecipes"),
    deleteCreationRecipe(recipeId) { return studio("deleteCreationRecipe", { recipeId: assertRpcId(recipeId, "创作配方") }); },
    createRecipeBatchRun(batchRun, items) { return studio("createRecipeBatchRun", { batchRun, items }); },
    getRecipeBatchRun(batchRunId) { return studio("getRecipeBatchRun", { batchRunId: assertRpcId(batchRunId, "配方批次") }); },
    listRecipeBatchRuns: () => studio("listRecipeBatchRuns"),
    updateRecipeBatchRun(batchRunId, patch) { return studio("updateRecipeBatchRun", { batchRunId: assertRpcId(batchRunId, "配方批次"), patch }); },
    listRecipeBatchItems(batchRunId) { return studio("listRecipeBatchItems", { batchRunId: assertRpcId(batchRunId, "配方批次") }); },
    updateRecipeBatchItem(batchRunId, itemId, patch) {
      return studio("updateRecipeBatchItem", { batchRunId: assertRpcId(batchRunId, "配方批次"), itemId: assertRpcId(itemId, "配方商品"), patch });
    }
  });

  const textLayerStore = Object.freeze({
    saveTextLayer(layer) { return studio("saveTextLayer", { layer }); },
    getTextLayer(layerId) { return studio("getTextLayer", { layerId: assertRpcId(layerId, "文字层") }); },
    listTextLayers: () => studio("listTextLayers"),
    listTextLayersByProject(projectId) { return studio("listTextLayersByProject", { projectId: assertRpcId(projectId, "画布项目") }); },
    deleteTextLayer(layerId) { return studio("deleteTextLayer", { layerId: assertRpcId(layerId, "文字层") }); }
  });

  const maintenanceStore = Object.freeze({
    listCleanupInventory: () => studio("listCleanupInventory"),
    deleteUnselectedRefinementAssets: (assetIds) => studio("deleteUnselectedRefinementAssets", { assetIds }),
    clearThumbnailCache: (cacheKeys = null) => studio("clearThumbnailCache", { cacheKeys })
  });

  return Object.freeze({
    batchReader,
    portableStore,
    templateStore,
    workflowStore,
    refinementStore,
    thumbnailStore,
    creative,
    recipeStore,
    textLayerStore,
    maintenanceStore,
    listCleanupInventory: maintenanceStore.listCleanupInventory,
    deleteUnselectedRefinementAssets: maintenanceStore.deleteUnselectedRefinementAssets,
    clearThumbnailCache: maintenanceStore.clearThumbnailCache,
    ...refinementStore,
    collectionStore,
    loadAsset,
    queryTaskRun,
    recoverTaskSubmission: queryTaskRun
  });
}
