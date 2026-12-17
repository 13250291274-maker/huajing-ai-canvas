import { readBlobFingerprint } from "../domain/assetCatalog.mjs";
import { createExportPlan } from "../domain/exportPlanner.mjs";
import { createExportJobService } from "./exportJobService.mjs";

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value.trim();
}

function pageItems(page, label) {
  if (!page || !Array.isArray(page.items)) throw new Error(`${label}索引不可用。`);
  return page.items;
}

async function readAllPages(listPage, filters = {}) {
  const items = [];
  let offset = 0;
  while (true) {
    const page = await listPage({ ...filters, offset, limit: 500 });
    items.push(...pageItems(page, "素材"));
    if (page.nextOffset === null || page.nextOffset === undefined) return items;
    if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error("素材分页索引无效。");
    offset = page.nextOffset;
  }
}

function resultBinding(result) {
  return {
    kind: "project-result",
    assetId: result.assetId,
    projectId: result.projectId,
    nodeId: result.nodeId,
    taskId: result.taskId,
    runId: typeof result.runId === "string" ? result.runId : null,
    deliveryId: typeof result.deliveryId === "string" ? result.deliveryId : null,
    batchId: Array.isArray(result.batchIds) ? result.batchIds[0] || null : null,
    prompt: typeof result.parameters?.prompt === "string" ? result.parameters.prompt : ""
  };
}

function favoriteSource(favorite) {
  const refs = Array.isArray(favorite.sourceRefs) ? favorite.sourceRefs : [];
  const source = refs.find((entry) => entry && typeof entry.projectId === "string" && entry.projectId
    && typeof entry.nodeId === "string" && entry.nodeId
    && typeof entry.taskId === "string" && entry.taskId) || null;
  if (!source) return null;
  return {
    projectId: source.projectId,
    nodeId: source.nodeId,
    taskId: source.taskId,
    runId: typeof source.runId === "string" ? source.runId : null,
    deliveryId: typeof source.deliveryId === "string" ? source.deliveryId : null,
    batchId: Array.isArray(source.batchIds) ? source.batchIds[0] || null : null,
    prompt: typeof source.parameters?.prompt === "string" ? source.parameters.prompt : ""
  };
}

function sameFavoriteSource(favorite, expected) {
  if (!expected) return true;
  return (Array.isArray(favorite?.sourceRefs) ? favorite.sourceRefs : []).some((source) => source
    && source.projectId === expected.projectId
    && source.nodeId === expected.nodeId
    && source.taskId === expected.taskId
    && (typeof source.runId === "string" ? source.runId : null) === expected.runId
    && (typeof source.deliveryId === "string" ? source.deliveryId : null) === expected.deliveryId);
}

function projectResultNode(project, binding) {
  if (!project || project.id !== binding.projectId) return null;
  const nodes = Array.isArray(project.graph?.nodes) ? project.graph.nodes : [];
  const result = nodes.find((node) => node?.id === binding.nodeId && node.kind === "result");
  if (!result || result.assetId !== binding.assetId || result.taskId !== binding.taskId
    || (typeof result.runId === "string" ? result.runId : null) !== binding.runId
    || (typeof result.deliveryId === "string" ? result.deliveryId : null) !== binding.deliveryId) return null;
  if (!nodes.some((node) => node?.id === binding.taskId && node.kind === "task")) return null;
  return result;
}

export function createExportCoordinator({
  collectionService,
  projectReader,
  assetReader,
  bridge = globalThis.jsbDesktop,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  digest
} = {}) {
  if (typeof collectionService?.listProjectResults !== "function"
    || typeof collectionService?.listFavorites !== "function"
    || typeof collectionService?.listCollections !== "function"
    || typeof collectionService?.loadOriginal !== "function") {
    throw new TypeError("素材与收藏服务尚未准备好。");
  }
  if (typeof projectReader?.queryProject !== "function" || typeof assetReader?.loadAsset !== "function") {
    throw new TypeError("项目来源或原图读取服务尚未准备好。");
  }
  if (!bridge || typeof uuid !== "function") throw new TypeError("导出服务或编号服务尚未准备好。");

  const bindingsByPlan = new WeakMap();

  async function listSelectableAssets(filters = {}) {
    const resultOffset = filters.projectResultOffset ?? filters.offset ?? 0;
    const favoriteOffset = filters.favoriteOffset ?? 0;
    const limit = filters.limit ?? 50;
    const { projectResultOffset, favoriteOffset: ignoredFavoriteOffset, offset, limit: ignoredLimit, ...assetFilters } = filters;
    const favoriteFilters = { ...assetFilters };
    delete favoriteFilters.projectId;
    const [projectResultPage, favoritePage, collections] = await Promise.all([
      collectionService.listProjectResults({ ...assetFilters, offset: resultOffset, limit }),
      collectionService.listFavorites({ ...favoriteFilters, offset: favoriteOffset, limit }),
      collectionService.listCollections()
    ]);
    if (!Array.isArray(collections)) throw new Error("素材集合索引不可用。");
    const results = pageItems(projectResultPage, "项目结果")
      .filter((entry) => entry?.type === "image")
      .map((entry) => ({ ...entry, origin: "project-result", selectable: Boolean(entry.assetId?.trim?.()) && !entry.missing }));
    const favorites = pageItems(favoritePage, "收藏素材")
      .filter((entry) => entry?.type === "image" || String(entry?.mimeType || "").toLowerCase().startsWith("image/"))
      .map((entry) => ({ ...entry, origin: "favorite", selectable: Boolean(entry.assetId?.trim?.()) && !entry.missing }));
    return {
      results,
      resultPage: { ...projectResultPage, items: results },
      favorites,
      favoritePage: { ...favoritePage, items: favorites },
      collections: collections.map((entry) => ({ ...entry }))
    };
  }

  async function candidateAssets(selection) {
    if (Array.isArray(selection?.assets)) {
      const selectedProjectEntries = selection.assets.filter((asset) => asset?.origin === "project-result");
      const selectedFavoriteEntries = selection.assets.filter((asset) => asset?.origin === "favorite");
      const projectReferences = selectedProjectEntries.map(({ projectId, resultId }) => ({ projectId, resultId }));
      const favoriteIds = selectedFavoriteEntries.map(({ id }) => id);
      if (projectReferences.length && typeof collectionService.getProjectResultMetadataByIds !== "function") {
        throw new TypeError("已选择项目结果的按编号读取服务尚未准备好。");
      }
      if (favoriteIds.length && typeof collectionService.getFavoriteMetadataByIds !== "function") {
        throw new TypeError("已选择收藏的按编号读取服务尚未准备好。");
      }
      const [projectEntries, favoriteEntries] = await Promise.all([
        projectReferences.length ? collectionService.getProjectResultMetadataByIds(projectReferences) : [],
        favoriteIds.length ? collectionService.getFavoriteMetadataByIds(favoriteIds) : []
      ]);
      if (!Array.isArray(projectEntries) || projectEntries.length !== projectReferences.length
        || !Array.isArray(favoriteEntries) || favoriteEntries.length !== favoriteIds.length) {
        throw new Error("已选择素材的最新索引读取失败。");
      }
      const candidates = new Map();
      for (let index = 0; index < selectedProjectEntries.length; index += 1) {
        const selected = selectedProjectEntries[index];
        const result = projectEntries[index];
        if (!result || result.assetId !== selected.assetId || result.type !== "image") continue;
        const binding = resultBinding(result);
        if (typeof binding.projectId !== "string" || !binding.projectId || typeof binding.nodeId !== "string" || !binding.nodeId
          || typeof binding.taskId !== "string" || !binding.taskId || typeof binding.assetId !== "string" || !binding.assetId) continue;
        candidates.set(result.assetId, [...(candidates.get(result.assetId) || []), { origin: "project-result", metadata: result, binding }]);
      }
      for (let index = 0; index < selectedFavoriteEntries.length; index += 1) {
        const favorite = favoriteEntries[index];
        if (!favorite || favorite.id !== selectedFavoriteEntries[index].id
          || favorite.assetId !== selectedFavoriteEntries[index].assetId
          || !(favorite.type === "image" || String(favorite.mimeType || "").toLowerCase().startsWith("image/"))) continue;
        const source = favoriteSource(favorite);
        const binding = {
          kind: "favorite",
          assetId: favorite.assetId,
          favoriteId: favorite.id,
          source,
          projectId: source?.projectId || null,
          nodeId: source?.nodeId || null,
          taskId: source?.taskId || null,
          runId: source?.runId || null,
          deliveryId: source?.deliveryId || null,
          batchId: source?.batchId || null,
          prompt: source?.prompt || "",
          sha256: favorite.sha256,
          size: favorite.size,
          mimeType: favorite.mimeType
        };
        candidates.set(favorite.assetId, [...(candidates.get(favorite.assetId) || []), { origin: "favorite", metadata: favorite, binding }]);
      }
      return candidates;
    }

    const filters = {};
    for (const key of ["projectId", "batchId"]) {
      if (selection?.[key]) filters[key] = selection[key];
    }
    const favoriteFilters = { ...filters };
    delete favoriteFilters.projectId;
    const [results, favorites] = await Promise.all([
      readAllPages((page) => collectionService.listProjectResults(page), filters),
      readAllPages((page) => collectionService.listFavorites(page), favoriteFilters)
    ]);
    const candidates = new Map();
    for (const result of results) {
      if (result?.type !== "image" || typeof result.assetId !== "string" || !result.assetId) continue;
      const binding = resultBinding(result);
      if (typeof binding.projectId !== "string" || !binding.projectId || typeof binding.nodeId !== "string" || !binding.nodeId
        || typeof binding.taskId !== "string" || !binding.taskId) continue;
      const entry = { origin: "project-result", metadata: result, binding };
      candidates.set(result.assetId, [...(candidates.get(result.assetId) || []), entry]);
    }
    for (const favorite of favorites) {
      if (typeof favorite?.assetId !== "string" || !favorite.assetId
        || !(favorite.type === "image" || String(favorite.mimeType || "").toLowerCase().startsWith("image/"))) continue;
      const source = favoriteSource(favorite);
      const binding = {
        kind: "favorite",
        assetId: favorite.assetId,
        favoriteId: favorite.id,
        source,
        projectId: source?.projectId || null,
        nodeId: source?.nodeId || null,
        taskId: source?.taskId || null,
        runId: source?.runId || null,
        deliveryId: source?.deliveryId || null,
        batchId: source?.batchId || null,
        prompt: source?.prompt || "",
        sha256: favorite.sha256,
        size: favorite.size,
        mimeType: favorite.mimeType
      };
      const entry = { origin: "favorite", metadata: favorite, binding };
      candidates.set(favorite.assetId, [...(candidates.get(favorite.assetId) || []), entry]);
    }
    return candidates;
  }

  async function readProjectAsset(binding) {
    const project = await projectReader.queryProject(binding.projectId);
    const node = projectResultNode(project, binding);
    if (!node) throw new Error("结果来源已变化或不可用。");
    const blob = await assetReader.loadAsset(binding.assetId);
    if (!blob) throw new Error("项目原图缺失。");
    return { blob, fileName: typeof node.title === "string" && node.title.trim() ? node.title.trim() : `${binding.nodeId}.png` };
  }

  async function readFavoriteAsset(binding, metadata = null) {
    let favorite = metadata;
    if (!favorite && typeof collectionService.getFavoriteMetadataByIds === "function") {
      favorite = (await collectionService.getFavoriteMetadataByIds([binding.favoriteId]))?.[0] || null;
    }
    if (!favorite && typeof collectionService.getFavoriteMetadataByIds !== "function") {
      const favorites = await readAllPages((page) => collectionService.listFavorites(page));
      favorite = favorites.find((entry) => entry?.id === binding.favoriteId) || null;
    }
    if (!favorite || favorite.assetId !== binding.assetId || favorite.sha256 !== binding.sha256
      || favorite.size !== binding.size || favorite.mimeType !== binding.mimeType
      || !sameFavoriteSource(favorite, binding.source)) throw new Error("收藏来源已变化或不可用。");
    const original = typeof collectionService.loadOriginalWithFingerprint === "function"
      ? await collectionService.loadOriginalWithFingerprint({ origin: "favorite", id: binding.favoriteId, sha256: binding.sha256 })
      : { blob: await collectionService.loadOriginal({ origin: "favorite", id: binding.favoriteId, sha256: binding.sha256 }), fingerprint: null };
    if (!original?.blob) throw new Error("收藏原图缺失。");
    return {
      blob: original.blob,
      fingerprint: original.fingerprint || null,
      fileName: typeof favorite.name === "string" && favorite.name.trim() ? favorite.name.trim() : `${binding.favoriteId}.png`
    };
  }

  async function fingerprint(blob) {
    return readBlobFingerprint(blob, digest ? { digest } : undefined);
  }

  async function createPlan({
    exportId,
    outputName,
    selection,
    mode = "directory",
    serialStart,
    includePrompts = false,
    missingPolicy = "block"
  } = {}) {
    if (!selection || !Array.isArray(selection.ids)) throw new TypeError("必须明确选择要导出的结果。");
    const id = typeof exportId === "string" && exportId.trim()
      ? exportId.trim()
      : `export-${requiredText(uuid(), "导出编号")}`;
    const candidates = await candidateAssets(selection);
    const assets = [];
    const bindings = new Map();
    for (const assetId of selection.ids) {
      const matches = candidates.get(assetId) || [];
      if (matches.length > 1) {
        assets.push({ assetId, available: true, size: 0, sha256: "0".repeat(64), mimeType: "application/octet-stream" });
        assets.push({ assetId });
        continue;
      }
      const candidate = matches[0];
      if (!candidate) continue;
      const { metadata, binding, origin } = candidate;
      try {
        const loaded = origin === "project-result"
          ? await readProjectAsset(binding)
          : await readFavoriteAsset(binding, metadata);
        const source = origin === "favorite" && loaded.fingerprint ? loaded.fingerprint : await fingerprint(loaded.blob);
        if (origin === "favorite" && (source.sha256 !== binding.sha256 || source.size !== binding.size || source.mimeType !== binding.mimeType)) {
          throw new Error("收藏原图校验失败。");
        }
        const asset = {
          assetId,
          fileName: loaded.fileName || metadata.name || metadata.title || `${assetId}.png`,
          size: source.size,
          sha256: source.sha256,
          mimeType: source.mimeType,
          sourceProjectId: binding.projectId,
          batchId: binding.batchId,
          taskId: binding.taskId,
          runId: binding.runId,
          deliveryId: binding.deliveryId,
          prompt: binding.prompt
        };
        assets.push(asset);
        bindings.set(assetId, { ...binding, fileName: asset.fileName, size: source.size, sha256: source.sha256, mimeType: source.mimeType });
      } catch (error) {
        assets.push({ assetId, available: false, missingReason: error instanceof Error ? error.message : "结果原图不可读取。" });
      }
    }
    const plan = createExportPlan({ exportId: id, outputName, selection, assets, mode, serialStart, includePrompts, missingPolicy });
    bindingsByPlan.set(plan, bindings);
    return plan;
  }

  async function run(plan, { signal, onProgress } = {}) {
    const bindings = plan && typeof plan === "object" ? bindingsByPlan.get(plan) : null;
    if (!bindings || plan.valid !== true) return { status: "rejected", error: "请先处理缺失结果或修正导出计划。" };
    const service = createExportJobService({
      bridge,
      readAsset: async (assetId) => {
        const binding = bindings.get(assetId);
        if (!binding) throw new Error(`导出结果“${assetId}”没有冻结来源。`);
        const loaded = binding.kind === "project-result"
          ? await readProjectAsset(binding)
          : await readFavoriteAsset(binding);
        const source = loaded.fingerprint || await fingerprint(loaded.blob);
        if (source.sha256 !== binding.sha256 || source.size !== binding.size || source.mimeType !== binding.mimeType) {
          throw new Error(`结果“${assetId}”与确认时的原图不同。`);
        }
        return loaded.blob;
      }
    });
    return service.run(plan, { signal, onProgress });
  }

  return Object.freeze({ listSelectableAssets, createPlan, run });
}
