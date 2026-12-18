import { MAX_PROOF_BYTES } from "../domain/proofBook.mjs";
import { resolveGalleryList, collectGalleryMatches } from "./gallerySelection.mjs";

const ASSET_PAGE_SIZE = 50;

function normalizePage(page, offset, limit, label) {
  if (Array.isArray(page)) {
    return { items: page, total: page.length, offset, limit, nextOffset: null };
  }
  if (!page || !Array.isArray(page.items)) throw new TypeError(`${label}列表格式无效。`);
  return {
    items: page.items,
    total: Number.isSafeInteger(page.total) ? page.total : page.items.length,
    offset: Number.isSafeInteger(page.offset) ? page.offset : offset,
    limit: Number.isSafeInteger(page.limit) ? page.limit : limit,
    nextOffset: Number.isSafeInteger(page.nextOffset) ? page.nextOffset : null
  };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error || "操作失败。");
}

export function createStudioController({
  workflowCoordinator,
  collectionService,
  exportCoordinator,
  storage,
  thumbnailService,
  setStudioData,
  onStatus = () => {},
  runExport,
  selectDirectory,
  download,
  uuid = () => globalThis.crypto?.randomUUID?.()
} = {}) {
  if (!workflowCoordinator?.templateService || !workflowCoordinator?.workflowRunService
    || !collectionService || !exportCoordinator || !storage
    || typeof setStudioData !== "function" || typeof onStatus !== "function" || typeof uuid !== "function") {
    throw new TypeError("创作工作台服务或界面回调无效。");
  }

  const templateStore = storage.templateStore;
  const collectionStore = storage.collectionStore;
  const executeExport = typeof runExport === "function"
    ? runExport
    : (plan, options) => exportCoordinator.run(plan, options);
  let lastViewContext = {};
  let galleryContext = {};
  let galleryRevision = 0;
  let activeExportController = null;
  let exportPlan = null;
  let exportRevision = 0;
  const issuedPlans = new WeakSet();
  let exportProgress = null;

  async function loadThumbnailMap(items) {
    const thumbnailUrls = new Map();
    if (typeof thumbnailService?.loadThumbnail !== "function") return thumbnailUrls;
    const images = (Array.isArray(items) ? items : []).filter((item) => item?.type === "image").slice(0, 12);
    await Promise.all(images.map(async (item) => {
      try {
        const thumbnail = await thumbnailService.loadThumbnail({ item, size: 256 });
        if (!(thumbnail?.blob instanceof Blob)) return;
        for (const key of [item.id, item.assetId, item.resultId]) {
          if (typeof key === "string" && key) thumbnailUrls.set(key, thumbnail.blob);
        }
      } catch {}
    }));
    return thumbnailUrls;
  }

  function report(error, fallback = "操作失败。") {
    onStatus(error ? `${fallback}${errorMessage(error)}` : fallback);
  }

  async function collectionRows(collections) {
    return Promise.all(collections.map(async (collection) => {
      if (typeof collectionStore?.listCollectionFavorites !== "function") return { ...collection };
      const favoriteIds = await collectionStore.listCollectionFavorites(collection.id);
      if (!Array.isArray(favoriteIds) || favoriteIds.some((id) => typeof id !== "string")) {
        throw new TypeError("素材集合成员索引格式无效。");
      }
      return { ...collection, favoriteIds: [...favoriteIds] };
    }));
  }

  async function refresh(viewContext = {}) {
    const view = viewContext.view || "workflows";
    const revision = view === "gallery" ? ++galleryRevision : null;
    if (view !== "gallery") lastViewContext = { ...viewContext };
    try {
      if (view === "workflows") {
        if (typeof templateStore?.listCurrentTemplates !== "function") throw new Error("当前模板目录暂不可用。");
        const [templates, runs, workflowFavoritePageValue] = await Promise.all([
          templateStore.listCurrentTemplates(),
          workflowCoordinator.workflowRunService.listRuns(),
          collectionService.listFavorites({ offset: 0, limit: ASSET_PAGE_SIZE })
        ]);
        if (!Array.isArray(templates) || !Array.isArray(runs)) throw new TypeError("工作流目录格式无效。");
        const workflowFavoritePage = normalizePage(workflowFavoritePageValue, 0, ASSET_PAGE_SIZE, "工作流收藏");
        const workflowThumbnailUrls = await loadThumbnailMap(workflowFavoritePage.items);
        const data = {
          templates,
          runs,
          workflowFavoritePage,
          thumbnailUrls: workflowThumbnailUrls
        };
        setStudioData(data);
        return data;
      }
      if (view === "gallery") {
        const filters = typeof viewContext.currentProjectId === "string" && viewContext.currentProjectId
          ? { projectId: viewContext.currentProjectId }
          : {};
        const query = {};
        for (const key of ["searchText", "batchTag", "aspectRatio", "dateFrom", "dateTo"]) {
          const value = viewContext.galleryQuery?.[key];
          if (value !== undefined && value !== null && value !== "") query[key] = value;
        }
        Object.assign(filters, query, { includeBatchTags: true });
        const resultOffset = Number.isSafeInteger(viewContext.galleryResultOffset) ? viewContext.galleryResultOffset : 0;
        const favoriteOffset = Number.isSafeInteger(viewContext.galleryFavoriteOffset) ? viewContext.galleryFavoriteOffset : 0;
        const favoriteFilters = { ...filters };
        delete favoriteFilters.projectId;
        const [resultPageValue, favoritePageValue] = await Promise.all([
          collectionService.listProjectResults({ ...filters, offset: resultOffset, limit: ASSET_PAGE_SIZE }),
          collectionService.listFavorites({ ...favoriteFilters, offset: favoriteOffset, limit: ASSET_PAGE_SIZE })
        ]);
        if (revision !== galleryRevision) return { status: "superseded" };
        const resultPage = normalizePage(resultPageValue, resultOffset, ASSET_PAGE_SIZE, "画廊项目结果");
        const favoritePage = normalizePage(favoritePageValue, favoriteOffset, ASSET_PAGE_SIZE, "画廊收藏");
        const data = {
          galleryQuery: query,
          galleryBatchTags: [...new Set([...(resultPageValue.batchTags || []), ...(favoritePageValue.batchTags || [])])],
          galleryProjectId: viewContext.currentProjectId || null,
          galleryResults: resultPage.items,
          galleryResultPage: resultPage,
          galleryFavorites: favoritePage.items,
          galleryFavoritePage: favoritePage,
          thumbnailUrls: new Map()
        };
        galleryContext = { ...viewContext, galleryQuery: query };
        lastViewContext = galleryContext;
        setStudioData(data);
        return data;
      }
      if (view === "assets") {
        const filters = typeof viewContext.currentProjectId === "string" && viewContext.currentProjectId
          ? { projectId: viewContext.currentProjectId }
          : {};
        const favoriteFilters = { ...filters };
        delete favoriteFilters.projectId;
        const resultOffset = Number.isSafeInteger(viewContext.projectResultOffset) ? viewContext.projectResultOffset : 0;
        const favoriteOffset = Number.isSafeInteger(viewContext.favoriteOffset) ? viewContext.favoriteOffset : 0;
        const [projectResultPageValue, favoritePageValue, collections] = await Promise.all([
          collectionService.listProjectResults({ ...filters, offset: resultOffset, limit: ASSET_PAGE_SIZE }),
          collectionService.listFavorites({ ...favoriteFilters, offset: favoriteOffset, limit: ASSET_PAGE_SIZE }),
          collectionService.listCollections()
        ]);
        if (!Array.isArray(collections)) throw new TypeError("素材集合列表格式无效。");
        const projectResultPage = normalizePage(projectResultPageValue, resultOffset, ASSET_PAGE_SIZE, "项目结果");
        const favoritePage = normalizePage(favoritePageValue, favoriteOffset, ASSET_PAGE_SIZE, "收藏素材");
        const [resultThumbnailUrls, favoriteThumbnailUrls] = await Promise.all([
          loadThumbnailMap(projectResultPage.items),
          loadThumbnailMap(favoritePage.items)
        ]);
        const thumbnailUrls = new Map([...resultThumbnailUrls, ...favoriteThumbnailUrls]);
        const data = {
          projectResults: projectResultPage.items,
          projectResultPage,
          favorites: favoritePage.items,
          favoritePage,
          thumbnailUrls,
          collections: await collectionRows(collections)
        };
        setStudioData(data);
        return data;
      }
      if (view === "exports") {
        const filters = typeof viewContext.currentProjectId === "string" && viewContext.currentProjectId
          ? { projectId: viewContext.currentProjectId }
          : {};
        const resultOffset = Number.isSafeInteger(viewContext.projectResultOffset) ? viewContext.projectResultOffset : 0;
        const favoriteOffset = Number.isSafeInteger(viewContext.favoriteOffset) ? viewContext.favoriteOffset : 0;
        const selection = await exportCoordinator.listSelectableAssets({
          ...filters,
          projectResultOffset: resultOffset,
          favoriteOffset,
          limit: ASSET_PAGE_SIZE
        });
        const projectResultPage = normalizePage(selection.resultPage || selection.results, resultOffset, ASSET_PAGE_SIZE, "导出项目结果");
        const favoritePage = normalizePage(selection.favoritePage || selection.favorites, favoriteOffset, ASSET_PAGE_SIZE, "导出收藏素材");
        const collections = await collectionRows(selection.collections || []);
        const exportAssets = [...projectResultPage.items, ...favoritePage.items]
          .filter((asset) => asset?.selectable === true && typeof asset.assetId === "string")
          .map((asset) => ({ ...asset }));
        const [resultThumbnailUrls, favoriteThumbnailUrls] = await Promise.all([
          loadThumbnailMap(projectResultPage.items),
          loadThumbnailMap(favoritePage.items)
        ]);
        const data = {
          exportAssets,
          exportResultPage: projectResultPage,
          exportFavoritePage: favoritePage,
          thumbnailUrls: new Map([...resultThumbnailUrls, ...favoriteThumbnailUrls]),
          collections,
          ...(exportPlan ? { exportPlan } : {}),
          ...(exportProgress ? { exportProgress } : {})
        };
        setStudioData(data);
        return data;
      }
      return {};
    } catch (error) {
      if (revision !== null && revision !== galleryRevision) return { status: "superseded" };
      report(error, "工作台数据读取失败：");
      return { status: "failed", error: errorMessage(error) };
    }
  }

  async function refreshLast(view) {
    return refresh({ ...lastViewContext, view: view || lastViewContext.view || "workflows" });
  }

  async function handleAction(action, payload = {}) {
    if (activeExportController && (action === "run-export" || action === "prepare-export")) {
      return { status: "rejected", error: "已有导出任务正在进行。" };
    }
    if (action === "run-export" && issuedPlans.has(payload.plan) && payload.plan !== exportPlan) {
      return { status: "rejected", error: "导出清单已变更，请重新预览。" };
    }
    try {
      switch (action) {
        case "preview-template": {
          if (typeof workflowCoordinator.previewByTemplate !== "function") throw new Error("工作流预演服务暂不可用。");
          const result = await workflowCoordinator.previewByTemplate(payload);
          setStudioData({ workflowPreview: result });
          return result;
        }
        case "load-workflow-favorite-page": {
          const offset = payload.offset ?? 0;
          const pageValue = await collectionService.listFavorites({ offset, limit: ASSET_PAGE_SIZE });
          const page = normalizePage(pageValue, offset, ASSET_PAGE_SIZE, "工作流收藏");
          const thumbnailUrls = await loadThumbnailMap(page.items);
          setStudioData({ workflowFavoritePage: page, thumbnailUrls });
          return page;
        }
        case "load-asset-page": {
          if (payload.kind === "results") {
            return refresh({ ...lastViewContext, view: "assets", projectResultOffset: payload.offset });
          }
          if (payload.kind === "favorites") {
            return refresh({ ...lastViewContext, view: "assets", favoriteOffset: payload.offset });
          }
          throw new TypeError("素材分页类型无效。");
        }
        case "save-gallery-proof": {
          if (typeof download !== "function") throw new Error("桌面保存服务不可用。");
          const { code, bytes, projectId } = payload;
          if (!projectId || projectId !== galleryContext.currentProjectId) throw new Error("画布已切换，请重新生成选片册。");
          if (typeof code !== "string" || !/^[A-F0-9]{10}$/.test(code) || !(bytes instanceof Uint8Array)
            || bytes.length > MAX_PROOF_BYTES || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
            || new TextDecoder().decode(bytes.subarray(-6)) !== "%%EOF\n") throw new Error("选片册文件无效。");
          const saved = await download({ filename: `选片册-${code}.pdf`, bytes, saveAs: true });
          return { status: saved == null ? "cancelled" : "saved" };
        }
        case "resolve-gallery-list":
        case "collect-gallery-matches": {
          const revision = galleryRevision;
          const projectId = galleryContext.currentProjectId || null;
          if (payload.projectId !== projectId) throw new Error("当前画布已切换，请刷新画廊。");
          const result = action === "resolve-gallery-list"
            ? await resolveGalleryList(collectionService, projectId, payload.refs)
            : await collectGalleryMatches(collectionService, galleryContext, payload);
          if (revision !== galleryRevision) return { status: "rejected", error: "画廊已刷新，请重新选择。" };
          return result;
        }
        case "search-gallery": {
          return refresh({
            ...galleryContext, view: "gallery", galleryQuery: payload,
            galleryResultOffset: 0, galleryFavoriteOffset: 0
          });
        }
        case "load-gallery-page": {
          if (payload.kind === "results") {
            return refresh({ ...galleryContext, view: "gallery", galleryResultOffset: payload.offset });
          }
          if (payload.kind === "favorites") {
            return refresh({ ...galleryContext, view: "gallery", galleryFavoriteOffset: payload.offset });
          }
          throw new TypeError("画廊分页类型无效。");
        }
        case "load-gallery-thumbnail": {
          const item = payload.item;
          if (!item || item.type !== "image" || typeof thumbnailService?.loadThumbnail !== "function") {
            throw new TypeError("画廊缩略图服务暂不可用。");
          }
          return thumbnailService.loadThumbnail({ item, size: 256 });
        }
        case "load-gallery-original": {
          const item = payload.item;
          if (!item || item.type !== "image" || typeof collectionService.loadOriginal !== "function") {
            throw new TypeError("画廊原图读取服务暂不可用。");
          }
          return collectionService.loadOriginal(item);
        }
        case "load-export-asset-page": {
          if (payload.kind === "results") {
            return refresh({ ...lastViewContext, view: "exports", projectResultOffset: payload.offset });
          }
          if (payload.kind === "favorites") {
            return refresh({ ...lastViewContext, view: "exports", favoriteOffset: payload.offset });
          }
          throw new TypeError("导出素材分页类型无效。");
        }
        case "save-template": {
          let saved;
          if (payload.templateId) {
            saved = await workflowCoordinator.templateService.revise(payload.templateId, payload.template);
          } else {
            const id = uuid();
            if (typeof id !== "string" || !id.trim()) throw new Error("无法分配模板编号。");
            saved = await workflowCoordinator.templateService.create({
              ...payload.template,
              templateId: `template-${id}`
            });
          }
          await refreshLast("workflows");
          return saved;
        }
        case "template-history": {
          const revisions = await workflowCoordinator.templateService.listRevisions(payload.templateId);
          setStudioData({ templateHistory: { templateId: payload.templateId, revisions } });
          return revisions;
        }
        case "start-template": {
          const result = await workflowCoordinator.startByTemplate(payload);
          await refreshLast("workflows");
          return result;
        }
        case "recover-template-start": {
          const result = await workflowCoordinator.recoverStartByTemplate(payload.operationKey);
          await refreshLast("workflows");
          return result;
        }
        case "pause-workflow": {
          const result = await workflowCoordinator.workflowRunService.pause(payload.workflowId);
          await refreshLast("workflows");
          return result;
        }
        case "resume-workflow": {
          const result = await workflowCoordinator.workflowRunService.resume(payload.workflowId);
          await refreshLast("workflows");
          return result;
        }
        case "select-workflow-results": {
          const result = await workflowCoordinator.workflowRunService.selectResults(payload.workflowId, payload.itemId, payload.assetIds);
          await refreshLast("workflows");
          return result;
        }
        case "recover-workflow-item": {
          const result = await workflowCoordinator.recover(payload.workflowId, payload.itemId);
          await refreshLast("workflows");
          return result;
        }
        case "continue-workflow-item": {
          const result = await workflowCoordinator.workflowRunService.continueFromResult(payload.workflowId, payload.itemId, payload.runId);
          await refreshLast("workflows");
          return result;
        }
        case "retry-workflow-item": {
          const result = await workflowCoordinator.workflowRunService.retryItem(payload.workflowId, payload.itemId);
          await refreshLast("workflows");
          return result;
        }
        case "set-result-tags": {
          const result = await collectionService.setResultTags(payload);
          await refreshLast();
          return result;
        }
        case "favorite-result": {
          const result = await collectionService.favoriteResult(payload);
          await refreshLast();
          return result;
        }
        case "import-legacy-gallery-star": {
          return collectionService.favoriteResult(payload);
        }
        case "create-collection": {
          const result = await collectionService.createCollection(payload);
          await refreshLast("assets");
          return result;
        }
        case "rename-collection": {
          const result = await collectionService.renameCollection(payload);
          await refreshLast("assets");
          return result;
        }
        case "set-collection-tags": {
          const result = await collectionService.setCollectionTags(payload);
          await refreshLast("assets");
          return result;
        }
        case "reorder-collections": {
          const result = await collectionService.reorderCollections(payload);
          await refreshLast("assets");
          return result;
        }
        case "move-favorite": {
          const result = await collectionService.moveFavoritesToCollection([payload.favoriteId], payload.collectionId);
          await refreshLast("assets");
          return result;
        }
        case "remove-favorite-from-collection": {
          const result = await collectionService.removeFavoritesFromCollection([payload.favoriteId], payload.collectionId);
          await refreshLast("assets");
          return result;
        }
        case "set-favorite-tags": {
          const result = await collectionService.setFavoriteTags(payload);
          await refreshLast("assets");
          return result;
        }
        case "delete-favorite": {
          const result = await collectionService.deleteFavoriteIfUnused(payload.favoriteId);
          await refreshLast("assets");
          return result;
        }
        case "apply-favorite": {
          const prepared = await collectionService.prepareApply(payload);
          onStatus("收藏原图已校验；当前版本没有向现有画布直接写入，素材载荷已准备好。");
          return prepared;
        }
        case "prepare-export": {
          const revision = ++exportRevision;
          if (exportPlan) {
            exportPlan = null;
            setStudioData({ exportPlan: null });
          }
          const plan = await exportCoordinator.createPlan({
            outputName: payload.outputName,
            selection: {
              scope: payload.fromGallery ? "gallery" : "selected",
              ids: payload.assetIds,
              ...(Array.isArray(payload.assets) ? { assets: payload.assets } : {})
            },
            mode: payload.mode,
            ...(payload.serialStart !== undefined ? { serialStart: payload.serialStart } : {}),
            includePrompts: payload.includePrompts,
            missingPolicy: payload.missingPolicy
          });
          if (revision !== exportRevision) return { status: "rejected", error: "导出选择已变更。" };
          issuedPlans.add(plan);
          exportPlan = plan;
          exportProgress = null;
          setStudioData({ exportPlan, exportProgress: null });
          return exportPlan;
        }
        case "invalidate-export-plan": {
          exportRevision += 1;
          // A checkbox toggle with no preview should not rebuild every thumbnail.
          if (exportPlan || (exportProgress && !exportProgress.active)) {
            exportPlan = null;
            if (!exportProgress?.active) exportProgress = null;
            setStudioData({ exportPlan, exportProgress });
          }
          return { status: "cleared" };
        }
        case "run-export": {
          const plan = payload.plan || exportPlan;
          if (!plan) throw new Error("请先预览导出清单。");
          const abortController = new AbortController();
          activeExportController = abortController;
          const totalItems = plan.itemCount ?? plan.items?.length ?? 0;
          const totalBytes = plan.totalBytes ?? 0;
          let directory;
          if (typeof selectDirectory === "function") {
            directory = await selectDirectory(plan);
            if (!directory || abortController.signal.aborted || (issuedPlans.has(plan) && plan !== exportPlan)) {
              return { status: "cancelled" };
            }
          }
          exportProgress = { active: true, phase: "preparing", completedItems: 0, totalItems, completedBytes: 0, totalBytes };
          setStudioData({ exportProgress });
          const result = await executeExport(plan, {
            directory,
            signal: abortController.signal,
            onProgress: (event = {}) => {
              if (activeExportController !== abortController || (event.exportId && event.exportId !== plan.exportId)) return;
              // Main process and renderer report different fields at different times.
              const completedItems = Math.max(exportProgress.completedItems, event.completedItems ?? event.itemIndex ?? 0);
              const completedBytes = Math.max(exportProgress.completedBytes, event.completedBytes ?? 0);
              const phase = event.phase === "completed" ? "verifying" : event.phase || exportProgress.phase;
              if (completedItems === exportProgress.completedItems && completedBytes === exportProgress.completedBytes
                && phase === exportProgress.phase) return;
              exportProgress = { ...exportProgress, phase, completedItems, completedBytes };
              setStudioData({ exportProgress });
            }
          });
          const done = ["completed", "completed-partial"].includes(result?.status);
          exportProgress = {
            ...exportProgress, active: false, phase: result?.status || "finished",
            ...(done ? { completedItems: totalItems, completedBytes: totalBytes } : {}),
            ...(result?.error ? { error: result.error } : {})
          };
          setStudioData({ exportProgress });
          if (result?.status === "failed" || result?.status === "rejected") report(result.error, "导出失败：");
          return result;
        }
        case "cancel-export": {
          if (!activeExportController) return { status: "idle" };
          activeExportController.abort();
          return { status: "cancelling" };
        }
        default:
          throw new RangeError(`不支持的工作台操作：${String(action)}`);
      }
    } catch (error) {
      if (action === "run-export") {
        exportProgress = { ...(exportProgress || {}), active: false, phase: "failed", error: errorMessage(error) };
        setStudioData({ exportProgress });
      }
      report(error, "操作失败：");
      return { status: "failed", error: errorMessage(error) };
    } finally {
      if (action === "run-export") activeExportController = null;
    }
  }

  async function handleTaskEvent(event) {
    try {
      const result = await workflowCoordinator.handleTaskEvent(event);
      if (result?.status !== "ignored") await refreshLast("workflows");
      return result;
    } catch (error) {
      report(error, "工作流任务事件处理失败：");
      return { status: "failed", error: errorMessage(error) };
    }
  }

  async function restore() {
    try {
      const result = await workflowCoordinator.restore();
      await refreshLast("workflows");
      return result;
    } catch (error) {
      report(error, "工作流恢复失败：");
      return { status: "failed", error: errorMessage(error) };
    }
  }

  return Object.freeze({ refresh, handleAction, handleTaskEvent, restore });
}
