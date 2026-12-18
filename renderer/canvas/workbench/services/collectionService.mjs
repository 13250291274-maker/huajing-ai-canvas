import {
  assertThumbnailSize,
  buildProjectResultIndex,
  bytesEqual,
  classifyMediaType,
  createAssetPage,
  normalizeTags,
  readBlobFingerprint,
  thumbnailCacheKey
} from "../domain/assetCatalog.mjs";

function requireText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value.trim();
}

function requireIdList(values, label) {
  if (!Array.isArray(values) || values.some((value) => typeof value !== "string" || !value.trim())) {
    throw new TypeError(`${label}列表无效。`);
  }
  if (new Set(values).size !== values.length) throw new RangeError(`${label}不能重复。`);
  return [...values];
}

function sameSource(left, right) {
  return left.projectId === right.projectId
    && left.nodeId === right.nodeId
    && left.taskId === right.taskId
    && left.runId === right.runId;
}

function parameterSummary(task) {
  return {
    prompt: typeof task.prompt === "string" ? task.prompt : "",
    aspectRatio: task.aspectRatio ?? null,
    aspectRatioEnabled: task.aspectRatioEnabled === true,
    transparentBackground: task.transparentBackground === true
  };
}

export function favoriteCatalogMetadata(record) {
  const sourceRefs = Array.isArray(record.sourceRefs) ? record.sourceRefs : [];
  const firstSource = sourceRefs[0] || {};
  const sourceRatios = [...new Set(sourceRefs.map((source) => source.parameters?.aspectRatio).filter((ratio) => typeof ratio === "string"))];
  return {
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
}

const INDEXABLE_PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;

function canIndexProjectSummaries(summaries) {
  return summaries.every((summary) => INDEXABLE_PROJECT_ID.test(summary.id)
    && (summary.updatedAt == null || (typeof summary.updatedAt === "number" && Number.isFinite(summary.updatedAt))
      || (typeof summary.updatedAt === "string" && summary.updatedAt.trim())));
}

function assertStore(store) {
  const required = [
    "listBatchMetadata", "listResultTags", "setResultTags", "listCollections", "listFavoriteMetadata", "findFavoritesByHash", "getFavorite",
    "loadFavoriteBlob", "createFavorite", "updateFavorite", "createCollection", "updateCollection",
    "reorderCollections", "moveFavoritesToCollection", "removeFavoritesFromCollection", "listFavoriteBlockers", "deleteFavorite"
  ];
  if (!store || required.some((method) => typeof store[method] !== "function")) {
    throw new TypeError("素材库存储接口尚未准备好。");
  }
}

export function createCollectionService({ store, canvasReader, uuid = () => globalThis.crypto?.randomUUID?.(), now = Date.now, digest } = {}) {
  assertStore(store);
  if (typeof canvasReader?.listProjects !== "function"
    || typeof canvasReader?.queryProject !== "function"
    || typeof canvasReader?.loadAsset !== "function") {
    throw new TypeError("只读画布入口尚未准备好。");
  }
  if (typeof uuid !== "function" || typeof now !== "function") throw new TypeError("素材库编号或时间服务无效。");

  function allocateId(prefix) {
    const value = uuid();
    if (typeof value !== "string" || !value.trim()) throw new Error("素材库编号分配失败。");
    return `${prefix}-${value}`;
  }

  async function fingerprint(blob) {
    return readBlobFingerprint(blob, digest ? { digest } : undefined);
  }

  function hasProjectResultIndex() {
    return typeof store.findStaleProjectIndexes === "function"
      && typeof store.replaceProjectResultIndex === "function"
      && typeof store.listProjectResultIndexPage === "function";
  }

  async function readProjectSummaries() {
    const summaries = await canvasReader.listProjects();
    if (!Array.isArray(summaries)) throw new Error("画布列表不可用。");
    const seen = new Set();
    return summaries.map((summary) => {
      if (typeof summary?.id !== "string" || !summary.id || seen.has(summary.id)) throw new Error("画布索引不完整。");
      seen.add(summary.id);
      return { id: summary.id, updatedAt: summary.updatedAt ?? null };
    });
  }

  async function refreshProjectResultIndexes(summaries) {
    const stale = await store.findStaleProjectIndexes(summaries);
    if (!Array.isArray(stale)) throw new Error("画布结果索引状态不可用。");
    const staleIds = new Set(stale.map((summary) => summary?.id));
    for (const summary of summaries) {
      if (!staleIds.has(summary.id)) continue;
      const project = await canvasReader.queryProject(summary.id);
      if (!project || project.id !== summary.id) throw new Error("无法读取画布结果索引。");
      const entries = buildProjectResultIndex({ projects: [project] });
      await store.replaceProjectResultIndex(summary, entries);
    }
  }

  async function listProjectResults(filters = {}) {
    const summaries = (await readProjectSummaries()).filter(({ id }) => !filters.projectId || id === filters.projectId);
    if (hasProjectResultIndex() && canIndexProjectSummaries(summaries)) {
      await refreshProjectResultIndexes(summaries);
      return store.listProjectResultIndexPage(filters, summaries.map(({ id }) => id));
    }
    const [projects, batches, tagsByProjectResultId] = await Promise.all([
      Promise.all(summaries.map(async ({ id }) => {
        const project = await canvasReader.queryProject(id);
        if (!project || project.id !== id) throw new Error("无法读取画布结果索引。");
        return project;
      })),
      store.listBatchMetadata(),
      store.listResultTags()
    ]);
    const index = buildProjectResultIndex({ projects, batches, tagsByProjectResultId });
    const page = createAssetPage(filters);
    for (const item of index) page.add(item);
    return page.finish();
  }

  async function listFavorites(filters = {}) {
    if (typeof store.listFavoriteMetadataPage === "function") {
      const page = await store.listFavoriteMetadataPage(filters);
      if (!page || !Array.isArray(page.items)) throw new Error("收藏素材索引不可用。");
      return { ...page, items: page.items.map(favoriteCatalogMetadata) };
    }
    const records = await store.listFavoriteMetadata();
    if (!Array.isArray(records)) throw new Error("收藏素材索引不可用。");
    const metadata = records.map(favoriteCatalogMetadata);
    const page = createAssetPage(filters);
    for (const item of metadata) page.add(item);
    return page.finish();
  }

  async function getProjectResultMetadataByIds(references) {
    if (!Array.isArray(references) || references.length > 10000) {
      throw new TypeError("画布结果编号列表无效。");
    }
    const normalizedReferences = references.map((reference) => {
      if (!reference || typeof reference !== "object" || Array.isArray(reference)
        || Object.keys(reference).some((key) => !["projectId", "resultId"].includes(key))) {
        throw new TypeError("画布结果编号列表无效。");
      }
      return {
        projectId: requireText(reference.projectId, "来源画布编号"),
        resultId: requireText(reference.resultId, "结果编号")
      };
    });
    if (!normalizedReferences.length) return [];
    const requested = new Set(normalizedReferences.map(({ projectId }) => projectId));
    const summaries = (await readProjectSummaries()).filter(({ id }) => requested.has(id));
    if (hasProjectResultIndex() && typeof store.getProjectResultMetadataByIds === "function"
      && canIndexProjectSummaries(summaries)) {
      await refreshProjectResultIndexes(summaries);
      const liveProjectIds = new Set(summaries.map(({ id }) => id));
      const liveReferences = normalizedReferences.filter(({ projectId }) => liveProjectIds.has(projectId));
      const values = await store.getProjectResultMetadataByIds(liveReferences);
      if (!Array.isArray(values) || values.length !== liveReferences.length) throw new Error("画布结果元数据读取失败。");
      const byKey = new Map(liveReferences.map((reference, index) => [JSON.stringify([reference.projectId, reference.resultId]), values[index]]));
      return normalizedReferences.map((reference) => byKey.get(JSON.stringify([reference.projectId, reference.resultId])) || null);
    }

    const liveProjectIds = new Set(summaries.map(({ id }) => id));
    const projectIds = [...new Set(normalizedReferences.map(({ projectId }) => projectId).filter((id) => liveProjectIds.has(id)))];
    const [projects, batches, tagsByProjectResultId] = await Promise.all([
      Promise.all(projectIds.map((id) => canvasReader.queryProject(id))),
      store.listBatchMetadata(),
      store.listResultTags()
    ]);
    const indexes = new Map(projects.filter((project) => project && project.graph)
      .flatMap((project) => buildProjectResultIndex({ projects: [project], batches, tagsByProjectResultId }))
      .map((entry) => [JSON.stringify([entry.projectId, entry.resultId]), entry]));
    return normalizedReferences.map((reference) => indexes.get(JSON.stringify([reference.projectId, reference.resultId])) || null);
  }

  async function getFavoriteMetadataByIds(ids) {
    const favoriteIds = requireIdList(ids, "收藏素材编号");
    if (typeof store.getFavoriteMetadataByIds === "function") {
      const records = await store.getFavoriteMetadataByIds(favoriteIds);
      if (!Array.isArray(records) || records.length !== favoriteIds.length) throw new Error("收藏素材元数据读取失败。");
      return records;
    }
    return Promise.all(favoriteIds.map((id) => store.getFavorite(id)));
  }

  async function setResultTags({ projectId, resultId, tags } = {}) {
    const sourceProjectId = requireText(projectId, "来源画布编号");
    const sourceResultId = requireText(resultId, "结果编号");
    if (!Array.isArray(tags) || tags.length > 100 || tags.some((tag) => typeof tag !== "string" || tag.length > 128)) {
      throw new TypeError("结果标签列表无效。");
    }
    const project = await canvasReader.queryProject(sourceProjectId);
    if (!project || project.id !== sourceProjectId) throw new Error("找不到来源画布。");
    const nodes = Array.isArray(project.graph?.nodes) ? project.graph.nodes : [];
    if (!nodes.some((node) => node?.id === sourceResultId && ["result", "text_result"].includes(node.kind))) {
      throw new Error("找不到该画布中的结果。");
    }
    const normalizedTags = normalizeTags(tags);
    const savedTags = await store.setResultTags(sourceProjectId, sourceResultId, normalizedTags);
    if (!Array.isArray(savedTags)) throw new Error("结果标签未能保存。");
    return normalizeTags(savedTags);
  }

  async function favoriteResult({ projectId, resultId, tags = [] } = {}) {
    const sourceProjectId = requireText(projectId, "来源画布编号");
    const sourceResultId = requireText(resultId, "结果编号");
    const project = await canvasReader.queryProject(sourceProjectId);
    if (!project || project.id !== sourceProjectId) throw new Error("找不到来源画布。");
    const nodes = Array.isArray(project.graph?.nodes) ? project.graph.nodes : [];
    const result = nodes.find((node) => node?.id === sourceResultId && node.kind === "result");
    if (!result || typeof result.assetId !== "string" || !result.assetId) throw new Error("所选结果不是可收藏的图片。");
    const task = nodes.find((node) => node?.id === result.taskId && node.kind === "task");
    if (!task) throw new Error("生成任务来源不存在。");

    const blob = await canvasReader.loadAsset(result.assetId);
    const source = await fingerprint(blob);
    if (classifyMediaType(source.mimeType) !== "image") throw new Error("只有可读取的图片结果可以收藏。");
    const savedAt = now();
    const batches = await store.listBatchMetadata();
    if (!Array.isArray(batches)) throw new Error("批次结果索引不可用。");
    const sourceRef = {
      projectId: sourceProjectId,
      nodeId: result.id,
      taskId: task.id,
      runId: typeof result.runId === "string" ? result.runId : null,
      deliveryId: typeof result.deliveryId === "string" ? result.deliveryId : null,
      parameters: parameterSummary(task),
      batchIds: batches
        .filter((batch) => batch?.projectId === sourceProjectId && Array.isArray(batch.taskIds) && batch.taskIds.includes(task.id))
        .map(({ batchId }) => batchId)
        .filter((batchId, index, values) => typeof batchId === "string" && values.indexOf(batchId) === index),
      savedAt
    };
    const normalizedTags = normalizeTags(tags);
    const candidates = await store.findFavoritesByHash(source.sha256);
    if (!Array.isArray(candidates)) throw new Error("收藏去重索引不可用。");
    for (const candidate of candidates) {
      if (candidate?.sha256 !== source.sha256 || candidate.size !== source.size || candidate.mimeType !== source.mimeType) continue;
      const candidateBlob = await store.loadFavoriteBlob(candidate.id);
      const candidateFingerprint = await fingerprint(candidateBlob);
      if (candidateFingerprint.sha256 !== source.sha256
        || candidateFingerprint.size !== source.size
        || candidateFingerprint.mimeType !== source.mimeType
        || !bytesEqual(candidateFingerprint.bytes, source.bytes)) continue;
      const sourceRefs = Array.isArray(candidate.sourceRefs) ? candidate.sourceRefs : [];
      const nextSourceRefs = sourceRefs.some((entry) => sameSource(entry, sourceRef)) ? sourceRefs : [...sourceRefs, sourceRef];
      const nextTags = normalizeTags([...normalizeTags(candidate.tags || []), ...normalizedTags]);
      if (nextSourceRefs.length !== sourceRefs.length || nextTags.length !== normalizeTags(candidate.tags || []).length) {
        const updated = await store.updateFavorite(candidate.id, { sourceRefs: nextSourceRefs, tags: nextTags, updatedAt: savedAt });
        if (!updated) throw new Error("重复收藏记录未能更新。");
        return { favorite: updated, reused: true };
      }
      return { favorite: candidate, reused: true };
    }

    const id = allocateId("favorite");
    const favorite = {
      id,
      assetId: id,
      name: typeof result.title === "string" && result.title.trim() ? result.title.trim() : "生成结果",
      type: "image",
      mimeType: source.mimeType,
      size: source.size,
      sha256: source.sha256,
      sourceRefs: [sourceRef],
      tags: normalizedTags,
      savedAt,
      updatedAt: savedAt
    };
    const copiedBlob = new Blob([source.bytes], { type: source.mimeType });
    const saved = await store.createFavorite(favorite, copiedBlob);
    if (!saved || saved.id !== id) throw new Error("收藏素材未能保存。");
    return { favorite: saved, reused: false };
  }

  async function readOriginal({ origin, id, assetId, sha256 } = {}) {
    if (origin === "project-result") {
      const blob = await canvasReader.loadAsset(requireText(assetId, "核心素材编号"));
      if (!blob) throw new Error("项目原图缺失。");
      return { blob, fingerprint: null };
    }
    if (origin === "favorite") {
      const favorite = await store.getFavorite(requireText(id, "收藏编号"));
      if (!favorite) throw new Error("收藏原图缺失。");
      const blob = await store.loadFavoriteBlob(favorite.id);
      const source = await fingerprint(blob);
      if (source.sha256 !== (sha256 || favorite.sha256) || source.size !== favorite.size || source.mimeType !== favorite.mimeType) {
        throw new Error("收藏原图校验失败。");
      }
      return { blob, fingerprint: source };
    }
    throw new TypeError("素材来源类型无效。");
  }

  async function loadOriginalWithFingerprint(options = {}) {
    return readOriginal(options);
  }

  async function loadOriginal(options = {}) {
    return (await loadOriginalWithFingerprint(options)).blob;
  }

  async function createThumbnailRequest({ item, size, version } = {}) {
    assertThumbnailSize(size);
    if (!item || item.type !== "image") throw new TypeError("只有图片结果可以生成缩略图。");
    const { blob, fingerprint: cachedFingerprint } = await readOriginal({
      origin: item.origin,
      id: item.id,
      assetId: item.assetId,
      projectId: item.projectId,
      sha256: item.sha256
    });
    const source = cachedFingerprint || await fingerprint(blob);
    if (item.sha256 && item.sha256 !== source.sha256) throw new Error("原图摘要已变化。");
    return {
      blob,
      width: size,
      height: size,
      size: source.size,
      mimeType: source.mimeType,
      sha256: source.sha256,
      cacheKey: thumbnailCacheKey({ sha256: source.sha256, size, version })
    };
  }

  async function createCollection({ name, tags = [] } = {}) {
    const timestamp = now();
    const record = {
      id: allocateId("collection"),
      name: requireText(name, "集合名称"),
      tags: normalizeTags(tags),
      sortOrder: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp
    };
    const created = await store.createCollection(record);
    if (!created || created.id !== record.id) throw new Error("集合未能保存。");
    return created;
  }

  async function listCollections() {
    const collections = await store.listCollections();
    if (!Array.isArray(collections)) throw new Error("素材集合索引不可用。");
    return collections;
  }

  async function renameCollection({ collectionId, name } = {}) {
    const id = requireText(collectionId, "集合编号");
    const updated = await store.updateCollection(id, { name: requireText(name, "集合名称"), updatedAt: now() });
    if (!updated) throw new Error("找不到要改名的集合。");
    return updated;
  }

  async function setCollectionTags({ collectionId, tags } = {}) {
    const id = requireText(collectionId, "集合编号");
    const updated = await store.updateCollection(id, { tags: normalizeTags(tags), updatedAt: now() });
    if (!updated) throw new Error("找不到要设置标签的集合。");
    return updated;
  }

  async function setFavoriteTags({ favoriteId, tags } = {}) {
    const id = requireText(favoriteId, "收藏编号");
    const updated = await store.updateFavorite(id, { tags: normalizeTags(tags), updatedAt: now() });
    if (!updated) throw new Error("找不到要设置标签的收藏。");
    return updated;
  }

  async function reorderCollections({ collectionIds } = {}) {
    const ids = requireIdList(collectionIds, "集合编号");
    return store.reorderCollections(ids);
  }

  async function moveFavoritesToCollection({ favoriteIds, collectionId } = {}) {
    return store.moveFavoritesToCollection(requireIdList(favoriteIds, "收藏编号"), requireText(collectionId, "集合编号"));
  }

  async function removeFavoritesFromCollection({ favoriteIds, collectionId } = {}) {
    return store.removeFavoritesFromCollection(requireIdList(favoriteIds, "收藏编号"), requireText(collectionId, "集合编号"));
  }

  async function deleteFavoriteIfUnused(favoriteId) {
    const id = requireText(favoriteId, "收藏编号");
    const blockers = await store.listFavoriteBlockers(id);
    if (!Array.isArray(blockers)) throw new Error("素材占用记录不可用，不能清理原图。");
    if (blockers.length > 0) return { deleted: false, blockedBy: blockers, deletedObjects: [] };
    const result = await store.deleteFavorite(id);
    if (!result || result.deleted !== true || !Array.isArray(result.deletedObjects)) {
      throw new Error("收藏原图删除结果未确认。");
    }
    return { deleted: true, blockedBy: [], deletedObjects: result.deletedObjects };
  }

  async function prepareApply({ favoriteId, projectId } = {}) {
    const id = requireText(favoriteId, "收藏编号");
    const targetProjectId = requireText(projectId, "目标画布编号");
    const favorite = await store.getFavorite(id);
    if (!favorite) throw new Error("收藏素材不存在。");
    const project = await canvasReader.queryProject(targetProjectId);
    if (!project || project.id !== targetProjectId) throw new Error("找不到目标画布。");
    const blob = await store.loadFavoriteBlob(id);
    const source = await fingerprint(blob);
    if (source.sha256 !== favorite.sha256 || source.size !== favorite.size || source.mimeType !== favorite.mimeType) {
      throw new Error("收藏原图校验失败。");
    }
    const assetId = allocateId("asset");
    const nodeId = allocateId("image");
    return {
      projectId: targetProjectId,
      asset: { id: assetId, blob: new Blob([source.bytes], { type: source.mimeType }), mimeType: source.mimeType, size: source.size, sha256: source.sha256 },
      node: { id: nodeId, kind: "image", assetId, title: favorite.name || "收藏素材" },
      sourceMapping: { savedAssetId: favorite.id, sourceRefs: Array.isArray(favorite.sourceRefs) ? favorite.sourceRefs.map((entry) => ({ ...entry })) : [] }
    };
  }

  return Object.freeze({
    listProjectResults,
    getProjectResultMetadataByIds,
    listFavorites,
    getFavoriteMetadataByIds,
    setResultTags,
    favoriteResult,
    loadOriginal,
    loadOriginalWithFingerprint,
    createThumbnailRequest,
    createCollection,
    listCollections,
    renameCollection,
    setCollectionTags,
    setFavoriteTags,
    reorderCollections,
    moveFavoritesToCollection,
    removeFavoritesFromCollection,
    deleteFavoriteIfUnused,
    prepareApply
  });
}
