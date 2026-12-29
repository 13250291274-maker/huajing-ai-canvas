import { createProduction } from "./services/production.mjs";
import { createAssistantService } from "./services/assistantService.mjs";
import { createWorkbenchRouter } from "./ui/router.mjs";
import { createWorkbenchShell } from "./ui/shell.mjs";
import { createTaskQueryService } from "./services/taskQueryService.mjs";
import { createBatchCreateService } from "./services/batchCreateService.mjs";
import { createCollectionService } from "./services/collectionService.mjs";
import { createExportCoordinator } from "./services/exportCoordinator.mjs";
import { createStudioController } from "./services/studioController.mjs";
import { createWorkflowCoordinator } from "./services/workflowCoordinator.mjs";
import { createRecipeBatchService } from "./services/recipeBatchService.mjs";
import { createAutoBackupService } from "./services/autoBackupService.mjs";
import { createStorageCleanerService } from "./services/storageCleanerService.mjs";
import { createRefinementCoordinator } from "./services/refinementCoordinator.mjs";
import { createCompositionService } from "./services/compositionService.mjs";
import { createSelectionCompositionService } from "./services/selectionCompositionService.mjs";
import { createRefinementProjectService } from "./services/refinementProjectService.mjs";
import { createRefinementCompositionBridgeService } from "./services/refinementCompositionBridgeService.mjs";
import { createCreativeAssetService } from "./services/creativeAssetService.mjs";
import { createCreativeVersionService } from "./services/creativeVersionService.mjs";
import { createCreativeReviewService } from "./services/creativeReviewService.mjs";
import { createCreativeDeliverySetService } from "./services/creativeDeliverySetService.mjs";
import { createCreativeDeliveryExporter } from "./services/creativeDeliveryExporter.mjs";
import { createCreativeStudioController } from "./services/creativeStudioController.mjs";
import { createCreativeFlowController } from "./services/creativeFlowController.mjs";
import { createCreativeFlowRunService } from "./services/creativeFlowRunService.mjs";
import { createCreativeFlowRunStoreAdapter } from "./services/creativeFlowRunStoreAdapter.mjs";
import { createCreativeFlowAdapters } from "./services/creativeFlowAdapters.mjs";
import { createImageTileCropper } from "./services/tileCropper.mjs";
import { createThumbnailService } from "./services/thumbnailService.mjs";
import { readBlobFingerprint } from "./domain/assetCatalog.mjs";
import { decodeRgbaPng, decodeSelectionMaskPng, encodeRgbaPng, encodeSelectionMaskPng } from "./domain/selectionMaskCodec.mjs";
import { createGalleryPreferences } from "./domain/galleryPreferences.mjs";
import { matchLegacyGalleryStars } from "./domain/legacyGalleryMigration.mjs";
import { createWorkbenchFeatureSwitches } from "./services/featureSwitches.mjs";
import { createTextLayerCompositeService } from "./services/textLayerCompositeService.mjs";
import {
  TEXT_LAYER_TOGGLE_STORAGE_KEY,
  assertNotTextCompositeForAI,
  buildTextLayerTargetKey,
  normalizeTextLayer,
  stripTextLayersFromAiPayload
} from "./domain/textLayer.mjs";
import { createWorkbenchDb, createWorkbenchDbClient } from "./storage/workbenchDb.mjs";
import * as corePortableStorage from "./storage/corePortableStorage.mjs";
import { createPortableBackupService, createPortableBlobDigest } from "./storage/portableBackupService.mjs";
import { persistCanvasEngine, resolveCanvasEngine } from "./canvasEnginePolicy.mjs";

export function installWorkbench(windowObject = globalThis) {
  const existing = windowObject.__jsbCanvasWorkbenchUI;
  if (existing) return existing;

  const document = windowObject.document;
  const canvasRoot = document?.getElementById("root");
  if (!document?.body || !canvasRoot) return null;

  const router = createWorkbenchRouter();
  const getBridge = () => windowObject.__jsbCanvasWorkbenchBridge;
  const runtime = windowObject.chrome?.runtime;
  const coreWriteGate = windowObject.__jsbCoreWriteGate;
  const fallbackSettings = new Map();
  let featureSettingsError = "";
  let featureStorage;
  try {
    featureStorage = windowObject.localStorage;
  } catch {
    featureSettingsError = "本机设置存储不可用；停用状态可能无法跨重启保留。";
  }
  if (!featureStorage || typeof featureStorage.getItem !== "function" || typeof featureStorage.setItem !== "function") {
    featureStorage = {
      getItem(key) { return fallbackSettings.get(key) ?? null; },
      setItem(key, value) { fallbackSettings.set(key, value); }
    };
  }
  const galleryPreferences = createGalleryPreferences({ storage: featureStorage });
  const initialUiPreferences = galleryPreferences.get();
  const galleryPreferenceStatus = galleryPreferences.getStatus();
  if (galleryPreferenceStatus.message) {
    featureSettingsError = [featureSettingsError, galleryPreferenceStatus.message].filter(Boolean).join(" ");
  }
  let featureSwitches;
  try {
    featureSwitches = createWorkbenchFeatureSwitches({ storage: featureStorage });
  } catch {
    featureSettingsError = "功能设置无法读取；工作台已先停用以保留原画布。";
    featureSwitches = createWorkbenchFeatureSwitches({
      storage: {
        getItem(key) { return fallbackSettings.get(key) ?? null; },
        setItem(key, value) { fallbackSettings.set(key, value); }
      },
      defaults: { workbench: false, batchPlanner: false, workflowRunner: false, assetLibrary: false, newExporter: false, refinementRunner: false, compositionEngine: false }
    });
  }
  const sendMessage = (message) => {
    if (typeof runtime?.sendMessage !== "function") return Promise.reject(new Error("后台队列通信尚未准备好。"));
    try {
      return Promise.resolve(runtime.sendMessage(message));
    } catch (error) {
      return Promise.reject(error);
    }
  };
  const workbenchDbClient = runtime?.sendMessage
    ? createWorkbenchDbClient({ sendMessage })
    : null;
  let shell = null;
  let workbenchLifecycleNotice = "";
  const onWorkbenchDbLifecycle = (event) => {
    workbenchLifecycleNotice = event?.type === "blocked"
      ? "工作台数据库升级被其他画境窗口占用；关闭其他画境窗口后重试。"
      : event?.type === "versionchange"
        ? "工作台数据结构已更新；请刷新当前画布后继续。已接收的本地操作会先收尾。"
        : "工作台数据库状态发生变化；请稍后重试。";
    shell?.setStatus(workbenchLifecycleNotice);
  };
  let portableBackupDb = null;
  try {
    if (windowObject.indexedDB?.open) portableBackupDb = createWorkbenchDb({
      indexedDB: windowObject.indexedDB,
      onLifecycle: onWorkbenchDbLifecycle
    });
  } catch {
    portableBackupDb = null;
  }
  const workbenchDbReader = workbenchDbClient?.batchReader || null;
  const batchCreateService = workbenchDbReader
    ? createBatchCreateService({ storage: workbenchDbReader, sendMessage })
    : null;
  const taskQueryService = runtime?.onMessage?.addListener && typeof runtime.sendMessage === "function"
    ? createTaskQueryService({
      bridge: {
        listProjects: (...args) => getBridge().listProjects(...args),
        queryProject: (...args) => getBridge().queryProject(...args)
      },
      sendMessage,
      workbenchDbReader,
      runtime,
      resumeTargets: [windowObject, document],
      isVisible: () => document.visibilityState !== "hidden"
    })
    : null;
  let studioController = null;
  let workflowCoordinator = null;
  let refinementCoordinator = null;
  let compositionService = null;
  let selectionCompositionService = null;
  let creativeStudioController = null;
  let creativeFlowController = null;
  let recipeBatchService = null;
  let assistantService = null;
  let production = null;
  let recipeBusy = false;
  async function reloadRecipes(projectId) {
    if (!recipeBatchService) return;
    await recipeBatchService.refreshPending(projectId);
    if (!projectId || (shell.isOpen() && router.getState().view==="workflows")) {
      shell.setStudioData({creationRecipes:await recipeBatchService.listRecipes(),recipeBatches:await recipeBatchService.listBatches()});
    }
  }
  let textLayerCompositeService = null;
  let autoBackupService = null;
  let storageCleanerService = null;
  let latestCleanupScan = null;
  const baseDimensionsByKey = {};
  let textLayersEnabled = (() => {
    try {
      const raw = featureStorage?.getItem?.(TEXT_LAYER_TOGGLE_STORAGE_KEY);
      return raw === null || raw === undefined ? true : raw !== "false" && raw !== "0";
    } catch {
      return true;
    }
  })();

  async function refreshTextLayers() {
    if (!workbenchDbClient?.textLayerStore?.listTextLayers) return [];
    const layers = await workbenchDbClient.textLayerStore.listTextLayers().catch(() => []);
    shell?.setStudioData({
      textLayers: Array.isArray(layers) ? layers : [],
      textLayersEnabled,
      baseDimensionsByKey: { ...baseDimensionsByKey }
    });
    return layers;
  }
  let currentRefinementJobId = null;
  let currentRefinementJobOffset = 0;
  let currentRefinementFavoriteOffset = 0;
  let currentRefinementCandidatePreview = null;
  let currentCompositionPreview = null;
  let currentCompositionDiffHeatmap = null;
  let preferredRefinementSource = null;
  let refinementSourceRequestId = 0;
  const compositionControllers = new Map();
  let portableBackupService = null;
  let portableBackupError = "";
  let activePortableBackupWork = null;
  let shutdownPreparationPromise = null;
  let acceptingUiOperations = true;
  const pendingUiOperations = new Set();
  let acceptingRuntimeWriteEvents = true;
  const pendingRuntimeWriteEvents = new Set();
  let currentProject = null;
  let legacyGalleryMigrationPromise = null;
  let legacyGalleryUnresolvedCount = 0;
  let taskSubscription = null;
  let taskSubscriptionKey = "";

  function clearTaskSubscription() {
    taskSubscription?.unsubscribe();
    taskSubscription = null;
    taskSubscriptionKey = "";
  }

  function trackRuntimeWrite(work) {
    const tracked = Promise.resolve(work).catch(() => {}).finally(() => pendingRuntimeWriteEvents.delete(tracked));
    pendingRuntimeWriteEvents.add(tracked);
    return tracked;
  }

  async function drainRuntimeWrites() {
    while (pendingRuntimeWriteEvents.size) await Promise.all([...pendingRuntimeWriteEvents]);
  }

  function trackUiOperation(work) {
    if (!acceptingUiOperations) return Promise.resolve({ status: "shutting-down" });
    let resolveOperation;
    let rejectOperation;
    const operation = new Promise((resolve, reject) => {
      resolveOperation = resolve;
      rejectOperation = reject;
    });
    let tracked;
    tracked = operation.finally(() => pendingUiOperations.delete(tracked));
    pendingUiOperations.add(tracked);
    try {
      Promise.resolve(work()).then(resolveOperation, rejectOperation);
    } catch (error) {
      rejectOperation(error);
    }
    return tracked;
  }

  async function drainUiOperations() {
    while (pendingUiOperations.size) await Promise.allSettled([...pendingUiOperations]);
  }

  function taskRequestForState() {
    const state = router.getState();
    const scope = state.filters.taskScope || "current-project";
    if (scope === "all-projects") return { scope };
    if (scope === "batch") return {
      scope,
      projectId: state.filters.batchProjectId,
      batchId: state.filters.batchId
    };
    return state.projectId ? { scope: "current-project", projectId: state.projectId } : { scope: "all-projects" };
  }

  async function syncTaskSubscription() {
    const state = router.getState();
    if (!shell?.isOpen() || !["tasks", "batches"].includes(state.view)) {
      clearTaskSubscription();
      return null;
    }
    if (!taskQueryService) {
      clearTaskSubscription();
      shell.setTaskError("暂时无法读取任务队列；请在画境桌面版中重试。");
      return null;
    }
    const request = taskRequestForState();
    const requestKey = JSON.stringify(request);
    if (taskSubscription && taskSubscriptionKey === requestKey) return taskSubscription.refresh();
    clearTaskSubscription();
    taskSubscriptionKey = requestKey;
    taskSubscription = taskQueryService.subscribe(request, shell.setTaskSnapshot, () => shell.setTaskError("任务状态暂时无法读取；可以稍后重试。"));
    return taskSubscription.ready;
  }

  async function refreshWorkbenchBatches() {
    if (!batchCreateService || !shell) return [];
    try {
      const batches = await batchCreateService.listBatches();
      const entries = await Promise.all(batches.map(async (batch) => ({
        batch,
        items: await batchCreateService.listBatchItems(batch.batchId),
        command: batch.commandId ? await batchCreateService.getCommand(batch.commandId) : null
      })));
      shell.setWorkbenchBatches(entries);
      return entries;
    } catch {
      shell.setStatus("批次读取暂时失败；原有画布和批次记录未改动。");
      return null;
    }
  }

  async function createBatch({ plan, projectName, runMode = "create-only" } = {}) {
    try {
      return await featureSwitches.withProducer("batchPlanner", async () => {
        if (!batchCreateService) {
          shell.setStatus("批次存储或后台通信暂不可用。");
          return { status: "rejected" };
        }
        const state = router.getState();
        const project = await getBridge()?.queryProject?.(state.projectId);
        const result = await batchCreateService.createBatch({
          plan,
          projectName,
          sourceProjectId: project?.id || null,
          referenceNodes: project?.graph?.nodes || []
        });
        await refreshWorkbenchBatches();
        await refreshProjects();
        if (result.status === "created" && runMode === "create-and-run") {
          if (!featureSwitches.isEnabled("workflowRunner") || !workflowCoordinator) {
            shell.setStatus("批次画布已创建；工作流运行功能已停用，任务仍未提交。");
            return { ...result, runStatus: "disabled" };
          }
          try {
            const runResult = await featureSwitches.withProducer("workflowRunner", () => workflowCoordinator.startBatch(result.batchId));
            await refreshWorkbenchBatches();
            const states = runResult.workflow?.items || [];
            const unknownCount = states.filter((item) => item.stage1State === "submission-unknown").length;
            shell.setStatus(unknownCount
              ? `批次已创建；${unknownCount} 项提交状态待核实，不会自动重发。`
              : "批次已创建并提交到原任务队列；请以任务状态确认结果。");
            return { ...result, runResult };
          } catch (error) {
            shell.setStatus(`批次已创建；运行状态待核实，请从工作流中检查。${error instanceof Error ? ` ${error.message}` : ""}`);
            return { ...result, runStatus: "unknown" };
          }
        }
        if (result.status === "created") shell.setStatus("独立批次画布已创建；任务仍未运行。");
        else if (result.status === "creation-unknown") shell.setStatus("创建结果待核实；请从“我的创作批次”恢复原命令，不要重新创建。");
        else shell.setStatus("批次创建未被接受；请查看批次记录中的原因。");
        return result;
      });
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "批次没有创建，请稍后重试。");
      return { status: "rejected" };
    }
  }

  async function pauseWorkflowSubmissions() {
    const runs = await workflowCoordinator?.workflowRunService?.listRuns?.() || [];
    for (const run of runs) {
      if (run?.paused !== true && typeof run?.workflowId === "string") {
        try { await workflowCoordinator.workflowRunService.pause(run.workflowId); } catch {}
      }
    }
  }

  async function pauseRefinementSubmissions() {
    if (!refinementCoordinator || !workbenchDbClient?.listRefinementJobs) return;
    const jobs = await workbenchDbClient.listRefinementJobs();
    for (const job of jobs) {
      if (job?.jobId && !["completed", "failed", "preparing"].includes(job.status)) {
        try { await refinementCoordinator.pause(job.jobId); } catch {}
      }
    }
  }

  async function changeFeatureSwitch(feature, enabled) {
    const draining = featureSwitches.setEnabled(feature, enabled);
    if (!enabled && (feature === "workbench" || feature === "workflowRunner")) await pauseWorkflowSubmissions();
    if (!enabled && (feature === "workbench" || feature === "workflowRunner")) await creativeFlowController?.pauseActiveRuns();
    if (!enabled && (feature === "workbench" || feature === "refinementRunner")) await pauseRefinementSubmissions();
    if (!enabled && (feature === "workbench" || feature === "compositionEngine")) {
      for (const controller of compositionControllers.values()) controller.abort();
    }
    if (!enabled && (feature === "workbench" || feature === "newExporter")) {
      await studioController?.handleAction("cancel-export");
    }
    await draining;
    if (!enabled && feature === "workbench") shell?.close();
    return featureSwitches.getSettings();
  }

  function featureForStudioAction(action) {
    if (["save-template", "start-template", "recover-template-start", "resume-workflow", "select-workflow-results",
      "recover-workflow-item", "continue-workflow-item", "retry-workflow-item"].includes(action)) return "workflowRunner";
    if (action === "preview-template") return "workflowRunner";
    if (action === "load-workflow-favorite-page") return "assetLibrary";
    if (["set-result-tags", "favorite-result", "import-legacy-gallery-star", "create-collection", "rename-collection", "set-collection-tags",
      "reorder-collections", "move-favorite", "remove-favorite-from-collection", "set-favorite-tags", "delete-favorite",
      "apply-favorite"].includes(action)) return "assetLibrary";
    if (action === "creative:import-asset") return "assetLibrary";
    if (["prepare-export", "run-export", "load-export-asset-page", "save-gallery-proof"].includes(action)) return "newExporter";
    if (action === "creative:export-delivery") return "newExporter";
    if (["creative-flow:start", "creative-flow:resume", "creative-flow:pause", "creative-flow:select",
      "creative-flow:retry-node", "creative-flow:start-from-node", "creative-flow:reconcile"].includes(action)) return "workflowRunner";
    return null;
  }

  async function recoverBatch(batchId) {
    if (!batchCreateService) return null;
    try {
      const result = await batchCreateService.recoverCreate(batchId);
      await refreshWorkbenchBatches();
      await refreshProjects();
      if (result?.status === "created") {
        try {
          await studioController?.restore();
          shell.setStatus("已用原命令确认批次；工作流记录已同步。");
        } catch {
          shell.setStatus("批次已确认；工作流记录暂时无法同步，可稍后重试。");
        }
      } else if (result?.status === "creation-unknown") shell.setStatus("后台结果仍待核实；保留原批次编号，请稍后再恢复。");
      else if (result?.status === "rejected") shell.setStatus("原批次命令被拒绝；查看批次记录中的原因。");
      return result;
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "批次恢复失败，请稍后重试。");
      return null;
    }
  }

  function hasCapability(name) {
    const bridge = getBridge();
    return Boolean(bridge && typeof bridge.capabilities === "function" && bridge.capabilities()?.[name]);
  }

  async function refreshProjects() {
    const bridge = getBridge();
    if (!hasCapability("listProjects") || typeof bridge?.listProjects !== "function" || typeof bridge?.queryProject !== "function") {
      shell.setStatus("画布服务尚未准备好。");
      return false;
    }

    shell.setStatus("正在读取画布…");
    try {
      const [projects, currentProjectSnapshot] = await Promise.all([
        bridge.listProjects(),
        bridge.queryProject()
      ]);
      currentProject = currentProjectSnapshot || null;
      shell.setProjects(projects);
      shell.setCurrentProject(currentProject);
      if (currentProject?.graph?.nodes) {
        const imageNodes = currentProject.graph.nodes.filter((n) => (n?.kind === "image" || n?.kind === "result") && typeof n.assetId === "string");
        if (imageNodes.length) {
          const byGroup = new Map();
          for (const node of imageNodes) {
            const gid = typeof node.groupId === "string" && node.groupId ? node.groupId : currentProject.id;
            if (!byGroup.has(gid)) {
              byGroup.set(gid, {
                id: gid,
                name: gid === currentProject.id ? `当前画布 (${currentProject.name || "未命名"})` : `分组 ${gid}`,
                items: []
              });
            }
            byGroup.get(gid).items.push({
              itemId: node.id,
              sourceName: node.title || node.id,
              productName: node.title || node.id,
              projectId: currentProject.id, nodeId: node.id, sourceAssetId: node.assetId
            });
          }
          shell?.setStudioData?.({ canvasGroups: [...byGroup.values()] });
        } else {
          shell?.setStudioData?.({ canvasGroups: [] });
        }
      }
      if (!router.getState().projectId && currentProject?.id) router.setProject(currentProject.id);
      if (!router.getState().selectedId && currentProject?.id) router.select(currentProject.id);
      shell.render();
      shell.setStatus(projects.length ? "已找到 " + projects.length + " 张画布。" : "还没有画布。");
      if (shell.isOpen() && router.getState().view === "batches") await refreshWorkbenchBatches();
      if (shell.isOpen() && ["tasks", "batches"].includes(router.getState().view)) await syncTaskSubscription();
      if (shell.isOpen() && ["workflows", "gallery", "assets", "exports"].includes(router.getState().view)) {
        if (router.getState().view === "gallery" && shell.isNewGalleryEnabled()) await migrateLegacyGalleryStars();
        await studioController?.refresh({ view: router.getState().view, currentProjectId: router.getState().projectId });
      }
      if (shell.isOpen() && router.getState().view === "canvas") {
        await studioController?.refresh({ view: "gallery", currentProjectId: router.getState().projectId }).catch(() => {});
        await refreshTextLayers();
      }
      return true;
    } catch {
      shell.setStatus("画布读取失败。可以稍后重试。");
      return false;
    }
  }

  async function migrateLegacyGalleryStars() {
    if (legacyGalleryMigrationPromise) return legacyGalleryMigrationPromise;
    legacyGalleryMigrationPromise = (async () => {
      let localStorage;
      let raw;
      try {
        localStorage = windowObject.localStorage;
        raw = localStorage?.getItem("jsbGalleryStars");
      } catch {
        shell.setStatus("无法读取旧版画廊收藏；原有记录未改动。");
        return 0;
      }
      if (raw === null || raw === undefined || raw === "") return 0;

      let stars;
      try {
        stars = JSON.parse(raw);
      } catch {
        shell.setStatus("旧版画廊收藏记录无法解析；原有记录未改动。");
        return 0;
      }
      if (!Array.isArray(stars)) {
        shell.setStatus("旧版画廊收藏记录格式无法识别；原有记录未改动。");
        return 0;
      }
      const projectId = router.getState().projectId;
      if (!currentProject || currentProject.id !== projectId || !studioController) {
        legacyGalleryUnresolvedCount = stars.length;
        shell.setStudioData({ legacyGalleryUnresolvedCount });
        return legacyGalleryUnresolvedCount;
      }

      const visibleImages = [];
      for (const nodeElement of document.querySelectorAll(".react-flow__node")) {
        const nodeId = nodeElement.getAttribute("data-id") || nodeElement.getAttribute("data-nodeid");
        const image = nodeElement.querySelector?.(".task-card__result img, .task-result img, [data-result-image] img, .media-node__preview img");
        const src = image?.currentSrc || image?.src;
        if (nodeId && typeof src === "string" && src) visibleImages.push({ nodeId, src });
      }
      const { matches, unresolved } = matchLegacyGalleryStars({ stars, project: currentProject, visibleImages });
      const migratedUrls = new Set();
      for (const match of matches) {
        const result = await handleStudioAction("import-legacy-gallery-star", {
          projectId: match.projectId,
          resultId: match.resultId
        });
        if (result?.favorite?.id) migratedUrls.add(match.url);
      }
      const remaining = stars.filter((url) => !migratedUrls.has(url));
      if (migratedUrls.size) {
        try {
          localStorage.setItem("jsbGalleryStars", JSON.stringify(remaining));
        } catch {
          shell.setStatus("旧版收藏已保存为独立素材，但旧标记未能清理；重复打开不会重复创建收藏副本。");
          legacyGalleryUnresolvedCount = stars.length;
          shell.setStudioData({ legacyGalleryUnresolvedCount });
          return legacyGalleryUnresolvedCount;
        }
      }
      legacyGalleryUnresolvedCount = remaining.length;
      shell.setStudioData({ legacyGalleryUnresolvedCount });
      if (legacyGalleryUnresolvedCount) {
        shell.setStatus(`有 ${legacyGalleryUnresolvedCount} 条旧版收藏未能对应到当前结果，已保留原记录。`);
      } else if (migratedUrls.size) {
        shell.setStatus(`已将 ${migratedUrls.size} 条可确认的旧收藏保存到素材库。`);
      }
      return legacyGalleryUnresolvedCount;
    })().finally(() => {
      legacyGalleryMigrationPromise = null;
    });
    return legacyGalleryMigrationPromise;
  }

  async function openProject(projectId) {
    const bridge = getBridge();
    if (!hasCapability("openProject") || typeof bridge?.openProject !== "function") {
      shell.setStatus("暂时不能打开这张画布。");
      return false;
    }
    try {
      const project = await bridge.openProject(projectId);
      router.setProject(project?.id || projectId);
      router.select(project?.id || projectId);
      return await refreshProjects();
    } catch {
      shell.setStatus("画布没有打开，请重试。");
      return false;
    }
  }

  async function createProject(name) {
    const bridge = getBridge();
    if (!hasCapability("createProject") || typeof bridge?.createProject !== "function") {
      shell.setStatus("暂时不能新建画布。");
      return false;
    }
    try {
      const project = await bridge.createProject(name);
      if (!project?.id) throw new Error("New project is missing its ID.");
      router.setProject(project.id);
      router.select(project.id);
      return await refreshProjects();
    } catch {
      shell.setStatus("新画布没有创建，请重试。");
      return false;
    }
  }

  async function refreshPortableBackupState() {
    if (!portableBackupDb) {
      shell?.setStatus(portableBackupError || "便携备份服务暂时不可用。");
      return null;
    }
    try {
      const transfer = await portableBackupDb.getActivePortableTransfer();
      const gate = coreWriteGate?.getStatus?.();
      shell?.setStudioData({ backupTransfer: transfer, backupBusy: false,
        backupGateError: gate?.locked && !transfer ? (gate.error || "转移日志尚未核实，画布写入保持暂停。") : "" });
      const updaterStatus = await windowObject.jsbDesktop?.getUpdaterStatus?.().catch(() => null);
      if (updaterStatus) shell?.setStudioData({ updaterStatus });
      const healthResp = await sendMessage({ type: "GET_PROVIDER_HEALTH" }).catch(() => null);
      if (Array.isArray(healthResp?.providers)) shell?.setStudioData({ providerHealth: healthResp.providers });
      const activeEngine = windowObject.huajingCanvasEngine || resolveCanvasEngine({
        search: windowObject.location?.search || "",
        storage: featureStorage
      });
      shell?.setStudioData({ canvasEngine: activeEngine });
      return transfer;
    } catch (error) {
      coreWriteGate?.failClosed?.(error);
      shell?.setStatus(error instanceof Error ? error.message : "备份恢复状态读取失败，资料写入保持暂停。");
      const gate = coreWriteGate?.getStatus?.();
      shell?.setStudioData({ backupTransfer: null, backupBusy: false,
        backupGateError: gate?.error || "转移日志读取失败，画布写入保持暂停。" });
      return null;
    }
  }

  async function runPortableBackupAction(action) {
    if (shutdownPreparationPromise) {
      shell?.setStatus("工作台正在收尾，请稍后关闭窗口。备份操作未启动。");
      return { status: "rejected" };
    }
    const work = runPortableBackupActionOnce(action);
    activePortableBackupWork = work;
    try {
      return await work;
    } finally {
      if (activePortableBackupWork === work) activePortableBackupWork = null;
    }
  }

  async function runPortableBackupActionOnce(action) {
    if (!portableBackupService) {
      shell.setStatus(portableBackupError || "便携备份服务暂时不可用。");
      return { status: "unavailable" };
    }
    shell.setStudioData({ backupBusy: true, backupProgress: { phase: action === "export-portable-backup" ? "snapshot-core-assets" : "verifying" } });
    const startupWasLocked = windowObject.__jsbCoreWriteGateStartup?.locked === true;
    let reloadAfterTerminal = false;
    try {
      const result = action === "export-portable-backup"
        ? await portableBackupService.exportBackup()
        : action === "restore-portable-backup"
          ? await portableBackupService.restoreBackup()
          : await portableBackupService.abandonBackup();
      if (result?.status === "complete") shell.setStatus("便携备份操作已完成。");
      else if (result?.status === "abandoned") shell.setStatus("本次转移已放弃；只有能够核实属于本次恢复的资料才会清理。");
      else if (result?.status === "cancelled") shell.setStatus("已取消，原资料没有更改。");
      reloadAfterTerminal = startupWasLocked && (result?.status === "complete" || result?.status === "abandoned");
      return result;
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "便携备份操作失败，资料锁已保留。");
      return { status: "blocked", error: error instanceof Error ? error.message : String(error) };
    } finally {
      let transfer;
      try { transfer = await portableBackupDb?.getActivePortableTransfer?.(); }
      catch (error) { coreWriteGate?.failClosed?.(error); }
      const gate = coreWriteGate?.getStatus?.();
      shell.setStudioData({ backupBusy: false, backupTransfer: transfer || null,
        backupGateError: gate?.locked && !transfer ? (gate.error || "转移日志尚未核实，画布写入保持暂停。") : "" });
      if (reloadAfterTerminal) {
        try { windowObject.location?.reload?.(); } catch {}
      }
    }
  }

  async function refreshRefinementData({ jobOffset = currentRefinementJobOffset, favoriteOffset = currentRefinementFavoriteOffset } = {}) {
    if (!workbenchDbClient || !shell) return null;
    try {
      currentRefinementJobOffset = Number.isSafeInteger(jobOffset) && jobOffset >= 0 ? jobOffset : 0;
      currentRefinementFavoriteOffset = Number.isSafeInteger(favoriteOffset) && favoriteOffset >= 0 ? favoriteOffset : 0;
      const pageSize = 50;
      if (typeof workbenchDbClient.listRefinementJobsPage !== "function"
        || typeof workbenchDbClient.collectionStore.listFavoriteMetadataPage !== "function") {
        throw new Error("精修列表分页服务尚未准备好。");
      }
      const loadJobPage = (offset) => workbenchDbClient.listRefinementJobsPage({ offset, limit: pageSize });
      const loadFavoritePage = (offset) => workbenchDbClient.collectionStore.listFavoriteMetadataPage({ offset, limit: pageSize });
      const [initialJobPage, initialFavoritePage] = await Promise.all([
        loadJobPage(currentRefinementJobOffset),
        loadFavoritePage(currentRefinementFavoriteOffset)
      ]);
      let jobPage = initialJobPage;
      let favoritePage = initialFavoritePage;
      if (!jobPage || !Array.isArray(jobPage.items) || !Number.isSafeInteger(jobPage.total)) throw new Error("精修作业列表读取失败。");
      if (!favoritePage || !Array.isArray(favoritePage.items) || !Number.isSafeInteger(favoritePage.total)) throw new Error("收藏素材分页读取失败。");
      if (jobPage.offset >= jobPage.total && jobPage.offset > 0) {
        currentRefinementJobOffset = Math.floor(Math.max(0, jobPage.total - 1) / pageSize) * pageSize;
        jobPage = await loadJobPage(currentRefinementJobOffset);
      }
      if (favoritePage.offset >= favoritePage.total && favoritePage.offset > 0) {
        currentRefinementFavoriteOffset = Math.floor(Math.max(0, favoritePage.total - 1) / pageSize) * pageSize;
        favoritePage = await loadFavoritePage(currentRefinementFavoriteOffset);
      }
      const jobs = jobPage.items;
      let job = currentRefinementJobId ? await workbenchDbClient.getRefinementJob(currentRefinementJobId) : null;
      if (!job && jobs.length) {
        currentRefinementJobId = jobs[0].jobId;
        job = await workbenchDbClient.getRefinementJob(currentRefinementJobId);
      } else if (!job) {
        currentRefinementJobId = null;
      }
      const tiles = job ? await workbenchDbClient.listRefinementTiles(job.jobId) : [];
      const favoriteRows = favoritePage.items.slice();
      if (preferredRefinementSource?.favoriteId && !favoriteRows.some((favorite) => favorite.id === preferredRefinementSource.favoriteId)) {
        const [preferred] = await workbenchDbClient.collectionStore.getFavoriteMetadataByIds([preferredRefinementSource.favoriteId]);
        if (preferred) favoriteRows.push(preferred);
      }
      const sourceAssets = Array.isArray(favoriteRows) ? favoriteRows.map((favorite) => ({
        id: favorite.id,
        name: favorite.name,
        mimeType: favorite.mimeType,
        size: favorite.size,
        sha256: favorite.sha256,
        savedAt: favorite.savedAt
      })) : [];
      let compositionPreview = currentCompositionPreview?.jobId === job?.jobId ? currentCompositionPreview : null;
      let compositionSourceBlob = null;
      let compositionRecovery = null;
      if (job) {
        const attempts = await workbenchDbClient.listCompositionAttempts(job.jobId);
        const sortedAttempts = [...attempts].sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt));
        if (job.kind === "selection") {
          const recoverable = sortedAttempts.find((attempt) => ["preparing", "failed"].includes(attempt.status)
            && attempt.selectionMaskSha256 && attempt.rawCompositionId);
          if (recoverable) compositionRecovery = { compositionId: recoverable.compositionId, status: recoverable.status };
        }
        const latest = sortedAttempts.find((attempt) => ["ready", "saving", "saved"].includes(attempt.status) && attempt.previewAssetId);
        if (!compositionPreview && latest) {
          try {
            const blob = await workbenchDbClient.loadRefinementAssetBlob(latest.previewAssetId);
            compositionPreview = { jobId: job.jobId, compositionId: latest.compositionId, assetId: latest.previewAssetId,
              sha256: latest.sha256, status: latest.status, blob };
            currentCompositionPreview = compositionPreview;
          } catch {}
        }
        if (compositionPreview && job.sourceAssetId) {
          try {
            compositionSourceBlob = await workbenchDbClient.loadRefinementAssetBlob(job.sourceAssetId);
          } catch {
            compositionSourceBlob = null;
          }
        }
      }
      const compositionDiffHeatmap = (currentCompositionDiffHeatmap?.jobId === job?.jobId
        && currentCompositionDiffHeatmap?.compositionId === compositionPreview?.compositionId)
        ? currentCompositionDiffHeatmap
        : null;
      shell.setStudioData({
        refinementJobs: jobs,
        refinementJobPage: jobPage,
        refinementFavoritePage: favoritePage,
        currentRefinementJobId,
        refinementJob: job,
        refinementTiles: tiles,
        sourceAssets,
        preferredRefinementSource,
        compositionPreview,
        compositionSourceBlob,
        compositionDiffHeatmap,
        compositionRecovery,
        candidatePreview: currentRefinementCandidatePreview?.jobId === job?.jobId ? currentRefinementCandidatePreview : null
      });
      return { jobs, job, tiles, jobPage, favoritePage };
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "精修记录读取失败。");
      return null;
    }
  }

  async function handleRefinementAction(action, payload = {}) {
    if (action === "load-refinement-job-page" || action === "load-refinement-favorite-page") {
      const offset = Number.isSafeInteger(payload.offset) && payload.offset >= 0 ? payload.offset : 0;
      const result = await refreshRefinementData(action === "load-refinement-job-page"
        ? { jobOffset: offset }
        : { favoriteOffset: offset });
      return result ? { status: "loaded", offset } : { status: "unavailable" };
    }
    const coordinator = refinementCoordinator;
    if (!coordinator) {
      shell.setStatus("逐块精修服务暂时不可用；可以继续使用原画布。");
      return { status: "unavailable" };
    }
    const jobId = typeof payload.jobId === "string" && payload.jobId ? payload.jobId : currentRefinementJobId;
    try {
      if (action === "create-refinement-job") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.createJob(payload));
        currentRefinementJobId = job.jobId;
        currentRefinementJobOffset = 0;
        currentRefinementCandidatePreview = null;
        currentCompositionPreview = null;
        await refreshRefinementData();
        shell.setStatus(job.status === "ready"
          ? "分块预演已保存；可以逐块开始精修。"
          : "精修作业已保存但准备未完成；可继续恢复准备。");
        return job;
      }
      if (action === "create-selection-refinement-job") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.createSelectionJob(payload));
        currentRefinementJobId = job.jobId;
        currentRefinementJobOffset = 0;
        currentRefinementCandidatePreview = null;
        currentCompositionPreview = null;
        await refreshRefinementData();
        shell.setStatus(job.status === "ready"
          ? "选区与输入范围已保存；可以开始运行这一个局部任务。"
          : "选区作业已保存但准备未完成；可继续恢复准备。");
        return job;
      }
      if (action === "select-refinement-job") {
        currentRefinementJobId = payload.jobId || null;
        currentRefinementCandidatePreview = null;
        currentCompositionPreview = null;
        await refreshRefinementData();
        return { status: "selected", jobId: currentRefinementJobId };
      }
      if (action === "restore-refinements") {
        const result = await featureSwitches.withProducer("refinementRunner", () => coordinator.restore());
        await refreshRefinementData();
        shell.setStatus("已核对保存的精修作业；未自动重发未知任务。");
        return result;
      }
      if (action === "refinement-favorite-source") {
        const favoriteId = typeof payload.favoriteId === "string" ? payload.favoriteId : "";
        if (!favoriteId) throw new TypeError("请选择一张独立收藏原图。");
        const favoriteRecord = await workbenchDbClient.collectionStore?.getFavorite?.(favoriteId).catch(() => null);
        assertNotTextCompositeForAI(favoriteRecord);
        preferredRefinementSource = { favoriteId, requestId: ++refinementSourceRequestId };
        router.navigate("refinement");
        shell.render();
        await refreshRefinementData();
        shell.setStatus("已选择独立收藏原图；原图会先校验，再复制进精修资料。旧收藏保持不变。");
        return { status: "selected", favoriteId };
      }
      if (action === "load-refinement-source") {
        const favoriteId = typeof payload.favoriteId === "string" ? payload.favoriteId : "";
        const [favorite, blob] = await Promise.all([
          workbenchDbClient.collectionStore.getFavorite(favoriteId),
          workbenchDbClient.collectionStore.loadFavoriteBlob(favoriteId)
        ]);
        assertNotTextCompositeForAI(favorite);
        if (!favorite || !(blob instanceof Blob) || !favorite.mimeType?.startsWith("image/")) {
          throw new Error("找不到可读取的独立收藏原图。");
        }
        const fingerprint = await readBlobFingerprint(blob);
        if (fingerprint.sha256 !== favorite.sha256 || fingerprint.size !== favorite.size || fingerprint.mimeType !== favorite.mimeType) {
          throw new Error("独立收藏原图校验失败，未用于精修。");
        }
        return {
          favoriteId,
          name: favorite.name || "独立收藏原图",
          blob,
          sourceRef: { favoriteId, sha256: fingerprint.sha256 }
        };
      }
      if (action === "load-refinement-candidate-preview") {
        const tile = await workbenchDbClient.getRefinementTile(jobId, payload.tileId);
        const candidate = tile?.candidates?.find((entry) => entry.assetId === payload.assetId);
        if (!candidate) throw new Error("所选候选已不属于此精修格。");
        const blob = await workbenchDbClient.loadRefinementAssetBlob(candidate.assetId);
        currentRefinementCandidatePreview = { jobId, tileId: tile.tileId, assetId: candidate.assetId, blob };
        shell.setStudioData({ candidatePreview: currentRefinementCandidatePreview });
        return currentRefinementCandidatePreview;
      }
      if (action === "select-refinement-candidate") {
        const tile = await featureSwitches.withProducer("refinementRunner", () => coordinator.selectCandidate(jobId, payload.tileId, payload.assetId));
        currentRefinementCandidatePreview = null;
        await refreshRefinementData();
        shell.setStatus("已保存此格的候选选择；旧合成预览会按版本重新校验。");
        return tile;
      }
      if (action === "keep-refinement-original") {
        const tile = await featureSwitches.withProducer("refinementRunner", () => coordinator.keepOriginal(jobId, payload.tileId, payload.enabled === true));
        currentCompositionPreview = null;
        await refreshRefinementData();
        shell.setStatus(payload.enabled ? "此格将使用原图块参与合成。" : "已取消保留原图块。");
        return tile;
      }
      if (action === "pause-refinement-job") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.pause(jobId));
        await refreshRefinementData();
        shell.setStatus("精修作业已暂停；已接受的任务仍可正常回传。");
        return job;
      }
      if (action === "start-refinement-job" || action === "resume-refinement-job") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.resume(jobId));
        await refreshRefinementData();
        shell.setStatus(job.status === "submission-unknown"
          ? "任务提交状态未知；请核对任务页，系统不会自动重发。"
          : "精修作业已继续；任务按原队列逐格运行。");
        return job;
      }
      if (action === "resume-refinement-preparation") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.resumePreparation(jobId));
        await refreshRefinementData();
        shell.setStatus(job.status === "ready" ? "分块准备已完成；现在可以开始逐格精修。" : "分块准备仍未完成；可以再次恢复准备。");
        return job;
      }
      if (action === "retry-refinement-tile") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.retryTile(jobId, payload.tileId));
        await refreshRefinementData();
        shell.setStatus("已单独重试所选失败格；其他格与候选保持不变。");
        return job;
      }
      if (action === "retry-failed-refinement-tiles") {
        const result = await featureSwitches.withProducer("refinementRunner", () => coordinator.retryFailedTiles(jobId, {
          includeManualPaused: payload.includeManualPaused === true
        }));
        await refreshRefinementData();
        if (!result.retriedTileIds.length && result.skippedManualTileIds.length) {
          shell.setStatus(`全部 ${result.skippedManualTileIds.length} 个失败格均为审核/参数/额度问题，请排查原因后单格重试。`);
        } else if (result.skippedManualTileIds.length) {
          shell.setStatus(`已重试 ${result.retriedTileIds.length} 个可恢复失败格，跳过 ${result.skippedManualTileIds.length} 个需人工排查失败格。`);
        } else {
          shell.setStatus(`已重试 ${result.retriedTileIds.length} 个失败格。`);
        }
        return result;
      }
      if (action === "rerun-refinement-tile") {
        const job = await featureSwitches.withProducer("refinementRunner", () => coordinator.rerunTile(jobId, payload.tileId, {
          promptOverride: payload.promptOverride
        }));
        currentCompositionDiffHeatmap = null;
        await refreshRefinementData();
        shell.setStatus("已发起单块重跑；既有候选图已保留，生成完成后可重新对比。");
        return job;
      }
      if (action === "compute-refinement-diff-heatmap") {
        if (!compositionService?.computeDiffHeatmap) throw new Error("差异热力图 Worker 服务暂时不可用。");
        const heatmap = await featureSwitches.withProducer("compositionEngine", () => compositionService.computeDiffHeatmap(jobId, payload.compositionId, {
          threshold: payload.threshold
        }));
        currentCompositionDiffHeatmap = { jobId, compositionId: payload.compositionId, ...heatmap };
        await refreshRefinementData();
        shell.setStatus("差异热力图计算完成；可查看色差区块并点击重跑。");
        return heatmap;
      }
      if (action === "cancel-refinement-composition") {
        compositionControllers.get(jobId)?.abort();
        return { status: "cancelling" };
      }
      if (action === "preview-refinement-composition") {
        const job = await workbenchDbClient.getRefinementJob(jobId);
        const activeCompositionService = job?.kind === "selection" ? selectionCompositionService : compositionService;
        if (!activeCompositionService) throw new Error("合成 Worker 服务暂时不可用。");
        compositionControllers.get(jobId)?.abort();
        const controller = new AbortController();
        compositionControllers.set(jobId, controller);
        try {
          const result = await featureSwitches.withProducer("compositionEngine", () => activeCompositionService.preview(jobId, {
            mode: payload.mode === "context" ? "context" : "strict",
            featherWidth: Number(payload.featherWidth) || 0,
            signal: controller.signal,
            onProgress: (progress) => shell.setStudioData({ compositionProgress: progress })
          }));
          const blob = await workbenchDbClient.loadRefinementAssetBlob(result.assetId);
          currentCompositionPreview = { jobId, ...result, blob };
          currentCompositionDiffHeatmap = null;
          await refreshRefinementData();
          shell.setStatus("合成预览已生成；检查画面后再保存成品。");
          return result;
        } finally {
          if (compositionControllers.get(jobId) === controller) compositionControllers.delete(jobId);
        }
      }
      if (action === "resume-selection-refinement-composition") {
        if (!selectionCompositionService) throw new Error("选区合成恢复服务暂时不可用。");
        compositionControllers.get(jobId)?.abort();
        const controller = new AbortController();
        compositionControllers.set(jobId, controller);
        try {
          const result = await featureSwitches.withProducer("compositionEngine", () => selectionCompositionService.resume(jobId, payload.compositionId, {
            signal: controller.signal,
            onProgress: (progress) => shell.setStudioData({ compositionProgress: progress })
          }));
          const blob = await workbenchDbClient.loadRefinementAssetBlob(result.assetId);
          currentCompositionPreview = { jobId, ...result, blob };
          currentCompositionDiffHeatmap = null;
          await refreshRefinementData();
          shell.setStatus("选区合成已恢复；检查画面后再保存成品。");
          return result;
        } finally {
          if (compositionControllers.get(jobId) === controller) compositionControllers.delete(jobId);
        }
      }
      if (action === "save-refinement-composition") {
        const job = await workbenchDbClient.getRefinementJob(jobId);
        const activeCompositionService = job?.kind === "selection" ? selectionCompositionService : compositionService;
        if (!activeCompositionService) throw new Error("合成保存服务暂时不可用。");
        const result = await featureSwitches.withProducer("compositionEngine", () => activeCompositionService.save(jobId, payload.compositionId));
        await refreshRefinementData();
        await refreshProjects();
        await creativeFlowController?.handleTaskEvent();
        shell.setStatus("合成成品已保存到独立精修画布。");
        return result;
      }
      if (action === "backfill-selection-to-photoshop") {
        if (!selectionCompositionService?.extractBackfillPng) throw new Error("选区透明回填服务暂时不可用。");
        if (!desktopBridge?.beginPhotoshopImageTransfer) throw new Error("Photoshop 桥接服务不可用。");
        const policy = windowObject.__jsbPhotoshopTransferPolicy;
        if (!policy) throw new Error("Photoshop 传输策略尚未加载。");
        const extracted = await selectionCompositionService.extractBackfillPng(jobId, payload.compositionId);
        const psCtx = extracted.psContext || windowObject.__jsbLastPhotoshopContext;
        if (!psCtx?.documentId) throw new Error("未找到对应的 Photoshop 源文档上下文，请先从 PS 发送选区或普通新图层。");
        const placement = {
          left: (psCtx.selectionBounds?.left || 0) + extracted.placement.left,
          top: (psCtx.selectionBounds?.top || 0) + extracted.placement.top,
          width: extracted.width,
          height: extracted.height,
          docWidth: psCtx.docWidth,
          docHeight: psCtx.docHeight
        };
        const chunkCount = policy.getTransferChunkCount(extracted.blob.size);
        const requestId = await desktopBridge.beginPhotoshopImageTransfer({
          filename: `画境选区精修_${Date.now().toString().slice(-6)}.png`,
          mode: "layer-backfill",
          mimeType: "image/png",
          sizeBytes: extracted.blob.size,
          chunkCount,
          backfill: {
            targetDocumentId: psCtx.documentId,
            layerName: `画境选区回填_${Date.now().toString().slice(-6)}`,
            preserveAlpha: true,
            singleHistoryStep: true,
            placement
          }
        });
        for await (const chunk of policy.encodePngBlobChunks(extracted.blob)) {
          await desktopBridge.sendPhotoshopImageChunk({ requestId, index: chunk.index, data: chunk.data });
        }
        await desktopBridge.finishPhotoshopImageTransfer(requestId);
        shell.setStatus("已将带透明通道的选区精修结果非破坏性回填至 Photoshop 新建图层。");
        return { status: "ok", requestId };
      }
      throw new RangeError("未知精修操作。");
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "精修操作未完成。");
      return { status: "rejected", error: error instanceof Error ? error.message : "精修操作未完成。" };
    }
  }

  async function handleStudioAction(action, payload={}) {
    if (action.startsWith("assistant:")) {
      if (!assistantService) throw Error("工作台未能连接到桌面服务，请检查版本并重启。");
      switch (action) {
        case "assistant:history": return assistantService.history();
        case "assistant:refresh": return assistantService.refresh(payload.id);
        case "assistant:start": return featureSwitches.withProducer("workflowRunner",()=>assistantService.start(payload));
        case "assistant:export": return featureSwitches.withProducer("newExporter",()=>assistantService.exportSelected(payload.id,payload.ids,payload.mode));
        case "assistant:open":
          if (!await openProject(payload.projectId)) throw Error("画布未打开。");
          shell.close();
          return;
        case "assistant:blob": return production.sourceBlob(payload);
        case "assistant:favorite": return production.importFile(payload.file,payload.name,payload.tags);
        case "assistant:refine": {
          const original=await assistantService.output(payload.id,payload.assetId);
          const favorite=await production.importFile(await production.sourceBlob(original), original.name);
          return handleRefinementAction("refinement-favorite-source",{favoriteId:favorite.favoriteId});
        }
        case "assistant:review": {
          if (!payload.confirmed) throw Error("请确认核对请求。");
          const run=await assistantService.refresh(payload.id);
          if (!run.reference) throw Error("本批次未附原图。");
          const output=await assistantService.output(payload.id,payload.assetId);
          const project=await canvasReader.queryProject(run.projectId);
          const task=run.items.find(i=>i.outputAssetIds.includes(output.assetId));
          const source=project.graph.nodes.find(n=>n.kind==="image" && project.graph.edges.some(e=>e.source===n.id && e.target===task.taskId));
          if (!source) throw Error("缺少该镜头的原图。");
          return featureSwitches.withProducer("workflowRunner",()=>assistantService.start({intent:"review",provider:"gemini",
            brief:task.title,confirmed:true,reference:{projectId:project.id,nodeId:source.id,assetId:source.assetId},comparison:output}));
        }
        case "assistant:deliver": return production.exportImages({items:payload.items,outputName:payload.name,mode:"directory",grouping:"flat"});
      }
      throw Error("未知助手操作。");
    }
    if (action === "send-gallery-to-canvas") {
      const items = Array.isArray(payload?.items) ? payload.items.filter(Boolean) : [];
      if (!items.length) {
        shell.setStatus("请先选择至少一张画廊图片。");
        return { status: "rejected", error: "未选择图片" };
      }
      const refBridge = windowObject.__jsbCanvasReferenceBridge;
      if (typeof refBridge?.sendReferenceImagesToNewTask !== "function") {
        shell.setStatus("画布参考图桥接尚未就绪，请先切回画布后重试。");
        return { status: "unavailable" };
      }
      if (!studioController) {
        shell.setStatus("创作工作台服务尚未准备好。");
        return { status: "unavailable" };
      }
      try {
        for (const item of items) assertNotTextCompositeForAI(item);
        const prepared = [];
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          const original = await studioController.handleAction("load-gallery-original", { item });
          const blob = original?.blob || original;
          if (!blob || typeof blob.size !== "number" || blob.size <= 0) {
            throw new Error("无法读取所选图片的原图数据。");
          }
          const ext = String(blob.type || "").includes("jpeg") ? "jpg" : String(blob.type || "").includes("webp") ? "webp" : "png";
          const safeTitle = String(item.title || item.name || ("画廊参考图-" + (i + 1))).replace(/[\\/:*?"<>|]/g, "_");
          const file = typeof File === "function"
            ? new File([blob], safeTitle.endsWith("." + ext) ? safeTitle : `${safeTitle}.${ext}`, { type: blob.type || "image/png" })
            : Object.assign(blob, { name: `${safeTitle}.${ext}` });
          prepared.push({ file, title: safeTitle });
        }
        shell.close();
        const result = await refBridge.sendReferenceImagesToNewTask(prepared);
        const msg = `已将 ${prepared.length} 张参考图连入新任务节点`;
        shell.setStatus(msg);
        windowObject.__jsbToast?.(msg, { type: "success" });
        return { status: "ok", ...result };
      } catch (error) {
        const msg = error instanceof Error ? error.message : "发送到画布失败。";
        shell.setStatus(msg);
        windowObject.__jsbToast?.(msg, { type: "error" });
        return { status: "failed", error: msg };
      }
    }
    if (["export-portable-backup", "restore-portable-backup", "abandon-portable-backup"].includes(action)) {
      return runPortableBackupAction(action);
    }
    if (["select-auto-backup-dir", "toggle-auto-backup", "run-auto-backup-now"].includes(action)) {
      if (!autoBackupService) {
        shell?.setStatus("自动冷备服务尚未准备好。");
        return { status: "unavailable" };
      }
      try {
        let out;
        if (action === "select-auto-backup-dir") {
          out = await autoBackupService.selectTargetDirectory();
          if (!out?.canceled) shell?.setStatus(`已绑定外部冷备目录：${out.directory}`);
        } else if (action === "toggle-auto-backup") {
          out = autoBackupService.saveConfig({ enabled: Boolean(payload?.enabled) });
          shell?.setStatus(out.enabled ? "已开启定时静默增量冷备。" : "已停用定时冷备。");
        } else if (action === "run-auto-backup-now") {
          out = await autoBackupService.runIncrementalBackup({ force: true });
          shell?.setStatus(`增量冷备完成：新增上传 ${out.uploadedObjects} 项，跳过 ${out.skippedObjects} 项。`);
        }
        shell?.setStudioData({
          autoBackupConfig: autoBackupService.readConfig(),
          autoBackupRuns: autoBackupService.listRuns()
        });
        return out;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "自动冷备操作失败。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
    }
    if (["scan-reclaimable-storage", "execute-storage-cleanup"].includes(action)) {
      if (!storageCleanerService) {
        shell?.setStatus("磁盘瘦身服务尚未准备好。");
        return { status: "unavailable" };
      }
      try {
        if (action === "scan-reclaimable-storage") {
          latestCleanupScan = await storageCleanerService.scan();
          shell?.setStudioData({ storageCleanupScan: latestCleanupScan });
          shell?.setStatus(`扫描完成，可释放 ${(latestCleanupScan.totalReclaimableBytes / (1024 * 1024)).toFixed(2)} MB。`);
          return latestCleanupScan;
        }
        const summary = await storageCleanerService.execute({ scanToken: payload?.scanToken });
        latestCleanupScan = null;
        shell?.setStudioData({
          storageCleanupScan: null,
          storageCleanupLogs: storageCleanerService.listAuditLogs()
        });
        shell?.setStatus(`清理完成，共释放 ${(summary.freedBytes / (1024 * 1024)).toFixed(2)} MB。`);
        return summary;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "磁盘瘦身操作失败。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
    }
    if (["updater-set-channel", "updater-check", "updater-download", "updater-install"].includes(action)) {
      const desktop = windowObject.jsbDesktop;
      if (!desktop?.getUpdaterStatus) {
        shell?.setStatus("当前环境未提供桌面端自动更新服务。");
        return { status: "unavailable" };
      }
      try {
        if (action === "updater-set-channel") {
          const next = await desktop.setUpdaterChannel(payload?.channel);
          shell?.setStudioData({ updaterStatus: next });
          shell?.setStatus(`已切换更新通道为：${next.channel === "preview" ? "预览版 (preview)" : "稳定版 (stable)"}。`);
          return next;
        }
        if (action === "updater-check") {
          shell?.setStatus("正在检查新版本…");
          const next = await desktop.checkForUpdates();
          shell?.setStudioData({ updaterStatus: next });
          if (next.status === "available") shell?.setStatus(`发现新版本 v${next.availableVersion}，确认后可开始下载。`);
          else if (next.status === "not-available") shell?.setStatus("当前已是最新版本。");
          else if (next.error) shell?.setStatus(next.error);
          return next;
        }
        if (action === "updater-download") {
          shell?.setStatus("已确认下载更新包，请保持程序打开…");
          const next = await desktop.downloadUpdate();
          shell?.setStudioData({ updaterStatus: next });
          if (next.status === "downloaded") shell?.setStatus(`v${next.availableVersion} 下载完成，点击「冷备并重启安装」完成升级。`);
          else if (next.error) shell?.setStatus(next.error);
          return next;
        }
        // updater-install：严格执行安装前自动冷备门禁
        shell?.setStatus("安装前正在执行安全冷备，请稍候…");
        let backupId = null;
        if (autoBackupService?.getConfig?.()?.targetDir) {
          const backupRun = await autoBackupService.runBackupNow();
          if (!backupRun || backupRun.status !== "completed") {
            throw new Error(`安装前自动冷备未完成：${backupRun?.error || "未知原因"}，已中止安装。`);
          }
          backupId = backupRun.snapshotId || null;
        } else {
          const exported = await runPortableBackupAction("export-portable-backup");
          if (!exported || exported.status !== "exported") {
            throw new Error("未完成安装前便携备份，已取消重启安装以保护本地数据。");
          }
          backupId = exported.filePath || "portable-export";
        }
        const installed = await desktop.installUpdate({ preInstallBackupVerified: true, backupId });
        shell?.setStudioData({ updaterStatus: installed });
        shell?.setStatus("冷备已完成，正在启动安装向导…");
        return installed;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "自动更新操作失败。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
    }
    if (action === "refresh-provider-health" || action === "reset-provider-health") {
      try {
        const type = action === "reset-provider-health" ? "RESET_PROVIDER_HEALTH" : "GET_PROVIDER_HEALTH";
        const resp = await sendMessage({ type, ...(payload?.providerId ? { providerId: payload.providerId } : {}) });
        if (Array.isArray(resp?.providers)) {
          shell?.setStudioData({ providerHealth: resp.providers });
          shell?.setStatus(action === "reset-provider-health" ? "已重置生图通道冷却状态。" : "已刷新网页生图通道健康度。");
        }
        return resp;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "读取通道健康度失败。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
    }
    if (action === "set-canvas-engine") {
      const nextEngine = persistCanvasEngine(payload?.engine, featureStorage);
      shell?.setStudioData({ canvasEngine: nextEngine });
      shell?.setStatus(`已切换默认画布内核为 ${nextEngine === "next" ? "4.0 新内核 (next)" : "经典内核 (legacy)"}，正在重新加载…`);
      if (typeof windowObject.location?.reload === "function") {
        windowObject.location.reload();
      }
      return { status: "ok", engine: nextEngine };
    }
    if (action === "export-diagnostic-bundle") {
      const desktop = windowObject.jsbDesktop;
      if (!desktop?.exportDiagnosticBundle) {
        shell?.setStatus("当前环境不支持导出本地诊断包。");
        return { status: "unavailable" };
      }
      try {
        shell?.setStatus("正在收集脱敏运行日志并生成本地诊断包…");
        const diagResp = await sendMessage({ type: "GET_DIAGNOSTICS" }).catch(() => null);
        const queueResp = await sendMessage({ type: "GET_QUEUE_SNAPSHOT" }).catch(() => null);
        const out = await desktop.exportDiagnosticBundle({
          diagnostics: Array.isArray(diagResp?.entries) ? diagResp.entries : [],
          returnTrace: Array.isArray(diagResp?.returnTrace) ? diagResp.returnTrace : [],
          failures: Array.isArray(diagResp?.failureEntries) ? diagResp.failureEntries : [],
          queueSnapshot: queueResp?.snapshot || null
        });
        if (out?.canceled) {
          shell?.setStatus("已取消导出诊断包。");
        } else {
          shell?.setStatus(`已导出本地脱敏诊断包（${((out?.bytes || 0) / 1024).toFixed(1)} KB，绝不自动上传）。`);
        }
        return out;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "导出本地诊断包失败。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
    }
    if (action.includes("refinement") || action === "restore-refinements") {
      return handleRefinementAction(action, payload);
    }
    if (action === "open-size-fission") {
      const sourceItem = payload?.item || null;
      try {
        assertNotTextCompositeForAI(sourceItem);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "该图片不可用于尺寸裂变。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
      shell?.setStudioData({ fissionSource: sourceItem });
      router.navigate("workflows");
      shell?.render();
      shell?.setStatus(sourceItem ? `已选定裂变原图：${sourceItem.title || sourceItem.name || sourceItem.resultId || sourceItem.assetId}` : "请在「一键尺寸裂变」中选择原图。");
      return { status: "ok", fissionSource: sourceItem };
    }
    if ([
      "open-text-layer-editor",
      "select-text-layer-base",
      "save-text-layer",
      "delete-text-layer",
      "export-text-composite",
      "toggle-text-layers"
    ].includes(action)) {
      if (action === "toggle-text-layers") {
        textLayersEnabled = Boolean(payload?.enabled);
        try { featureStorage?.setItem?.(TEXT_LAYER_TOGGLE_STORAGE_KEY, textLayersEnabled ? "true" : "false"); } catch {}
        shell?.setStudioData({ textLayersEnabled });
        shell?.setStatus(textLayersEnabled ? "已开启文字层（画面与文案分离）。" : "已关闭文字层，画布恢复原有默认行为。");
        return { status: "ok", textLayersEnabled };
      }
      if (!workbenchDbClient?.textLayerStore || !textLayerCompositeService) {
        shell?.setStatus("文字层服务尚未准备好。");
        return { status: "unavailable" };
      }
      try {
        if (action === "open-text-layer-editor" || action === "select-text-layer-base") {
          const baseItem = payload?.item || null;
          assertNotTextCompositeForAI(baseItem);
          if (baseItem) {
            const key = buildTextLayerTargetKey(baseItem);
            const dims = await textLayerCompositeService.readBaseDimensions(baseItem).catch(() => null);
            if (dims?.width && dims?.height) baseDimensionsByKey[key] = dims;
            await refreshTextLayers();
            shell?.setStudioData({
              textLayerBaseItem: baseItem,
              textLayerBaseJustSelected: true,
              baseDimensionsByKey: { ...baseDimensionsByKey }
            });
          }
          if (action === "open-text-layer-editor") {
            router.navigate("canvas");
            await studioController?.refresh({ view: "gallery", currentProjectId: router.getState().projectId }).catch(() => {});
            shell?.render();
          }
          shell?.setStatus(baseItem ? `已选定排版底图：${baseItem.title || baseItem.name || baseItem.resultId || baseItem.assetId}` : "请选择底图开始文字排版。");
          return { status: "ok", baseItem };
        }
        if (action === "save-text-layer") {
          const normalized = normalizeTextLayer(payload?.layer);
          const saved = await workbenchDbClient.textLayerStore.saveTextLayer(normalized);
          await refreshTextLayers();
          shell?.setStatus("已保存文字层到当前项目（将随项目与便携备份保存）。");
          return { status: "ok", layer: saved };
        }
        if (action === "delete-text-layer") {
          const deleted = await workbenchDbClient.textLayerStore.deleteTextLayer(payload?.layerId);
          await refreshTextLayers();
          shell?.setStatus("已删除文字层。");
          return { status: "ok", ...deleted };
        }
        if (action === "export-text-composite") {
          const baseItem = payload?.baseItem;
          assertNotTextCompositeForAI(baseItem);
          const out = await textLayerCompositeService.exportCompositeToGallery({
            projectId: currentProject?.id || baseItem?.projectId || null,
            baseItem,
            layers: payload?.layers || [],
            title: payload?.title
          });
          await studioController?.refresh({ view: "gallery", currentProjectId: router.getState().projectId }).catch(() => {});
          await refreshTextLayers();
          shell?.setStatus(`已按底图原分辨率 ${out.width} × ${out.height} 导出文字合成成品进画廊（文案组 ${out.copyGroupId}，旧版已保留）。`);
          return { status: "ok", ...out };
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : "文字层操作未完成。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      }
    }
    if ([
      "save-creation-recipe",
      "update-creation-recipe",
      "duplicate-creation-recipe",
      "delete-creation-recipe",
      "export-creation-recipe",
      "import-creation-recipe",
      "extract-creation-recipe",
      "start-recipe-batch",
      "start-size-fission-batch",
      "pause-recipe-batch",
      "resume-recipe-batch",
      "retry-recipe-batch-item",
      "confirm-unsubmitted-retry-recipe-item",
      "mark-failed-recipe-item",
      "cancel-recipe-batch-item",
      "retry-failed-recipe-batch",
      "export-recipe-batch"
    ].includes(action)) {
      if (!recipeBatchService) {
        shell?.setStatus("创作配方服务尚未准备好。");
        return { status: "unavailable" };
      }
      const starting = ["start-recipe-batch","start-size-fission-batch"].includes(action);
      if (starting && recipeBusy) return {status:"busy"};
      if (starting && payload?.fillMode!=="smart-pad") {
        const count = action==="start-recipe-batch" ? payload?.items?.length :
          (payload?.specs?.length || 0)+(payload?.customSpec ? 1 : 0);
        if (!windowObject.confirm?.("将把商品图与提示词发至画布默认平台，计划提交 "+count+
          " 次生成请求，可能消耗额度。每项生成一次，模型和实际尺寸由平台决定。精修需在成片回传后手动执行。确认继续？")) {
          return {status:"cancelled"};
        }
      }
      if (starting) recipeBusy=true;
      try {
        let out;
        if (action === "save-creation-recipe") {
          const gen = payload?.generation && typeof payload.generation === "object"
            ? payload.generation
            : { promptTemplate: payload?.promptTemplate || "{{产品名}} {{卖点}} {{背景}}" };
          const ref = payload?.refinement && typeof payload.refinement === "object"
            ? payload.refinement
            : { enabled: Boolean(payload?.enableRefinement) };
          out = await recipeBatchService.saveRecipe({
            name: payload?.name || "新创作配方",
            category: payload?.category || "通用",
            description: payload?.description || "",
            generation: gen,
            refinement: ref,
            composition: payload?.composition,
            brandPalette: payload?.brandPalette
          });
          shell?.setStatus(`已保存创作配方：${out.name}`);
        } else if (action === "update-creation-recipe") {
          out = await recipeBatchService.updateRecipe(payload?.recipeId, payload?.patch || {});
          shell?.setStatus(`已更新创作配方：${out.name} (v${out.revision})`);
        } else if (action === "duplicate-creation-recipe") {
          out = await recipeBatchService.duplicateRecipe(payload?.recipeId, { name: payload?.name });
          shell?.setStatus(`已复制配方为：${out.name}`);
        } else if (action === "delete-creation-recipe") {
          out = await recipeBatchService.deleteRecipe(payload?.recipeId);
          shell?.setStatus("已删除创作配方。");
        } else if (action === "export-creation-recipe") {
          const json = await recipeBatchService.exportRecipe(payload?.recipeId);
          const fileName = `${payload?.recipeId || "recipe"}.huajing-recipe.json`;
          if (typeof Blob === "function" && typeof URL?.createObjectURL === "function" && document?.createElement) {
            const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
            const link = document.createElement("a");
            link.href = url;
            link.download = fileName;
            document.body?.appendChild?.(link);
            link.click();
            link.remove?.();
            setTimeout(() => URL.revokeObjectURL?.(url), 1000);
          }
          out = { json, fileName };
          shell?.setStatus(`已导出配方 JSON：${fileName}`);
        } else if (action === "import-creation-recipe") {
          out = await recipeBatchService.importRecipe(payload?.rawText || "");
          shell?.setStatus(`已导入配方：${out.name}`);
        } else if (action === "extract-creation-recipe") {
          const project = currentProject?.id ? await canvasReader.queryProject(currentProject.id).catch(() => currentProject) : currentProject;
          out = await recipeBatchService.extractAndSaveRecipe({ name: payload?.name, category: payload?.category, project });
          shell?.setStatus(`已从当前画布提取配方：${out.name}`);
        } else if (action === "start-recipe-batch") {
          const created = await recipeBatchService.createBatch({
            recipeId: payload?.recipeId,
            items: payload?.items || [],
            variableValues: payload?.variableValues
          });
          out = await recipeBatchService.startOrResumeBatch(created.batchRun.batchRunId);
          shell?.setStatus("批量队列任务已处理。");
        } else if (action === "start-size-fission-batch") {
          const created = await recipeBatchService.createSizeFissionBatch(payload || {});
          out = await recipeBatchService.startOrResumeBatch(created.batchRun.batchRunId);
          shell?.setStatus("一键尺寸裂变队列已处理。");
        } else if (action === "pause-recipe-batch") {
          out = await recipeBatchService.pauseBatch(payload?.batchRunId);
          shell?.setStatus(out?.status === "pausing" ? "已请求暂停批次：正在等待当前生图项安全收尾。" : "批次已暂停。");
        } else if (action === "resume-recipe-batch") {
          out = await recipeBatchService.startOrResumeBatch(payload?.batchRunId);
          shell?.setStatus("已从断点继续执行批量队列。");
        } else if (action === "retry-recipe-batch-item") {
          out = await recipeBatchService.retryBatchItem(payload?.batchRunId, payload?.itemId);
          shell?.setStatus("已发起单项重试，请查看该项状态。");
        } else if (action === "confirm-unsubmitted-retry-recipe-item") {
          out = await recipeBatchService.confirmUnsubmittedAndRetryItem(payload?.batchRunId, payload?.itemId);
          shell?.setStatus("已按人工确认重试待确认单项。");
        } else if (action === "mark-failed-recipe-item") {
          out = await recipeBatchService.markItemFailed(payload?.batchRunId, payload?.itemId, payload?.reason);
          shell?.setStatus("已人工标记该条目为失败。");
        } else if (action === "cancel-recipe-batch-item") {
          out = await recipeBatchService.cancelBatchItem(payload?.batchRunId, payload?.itemId, {
            confirmedMayHaveCharged: Boolean(payload?.confirmedMayHaveCharged)
          });
          shell?.setStatus(out?.status === "needs-confirmation" ? out.warning : "已取消该批量条目（保留记录、不再续跑）。");
        } else if (action === "retry-failed-recipe-batch") {
          out = await recipeBatchService.retryFailedItems(payload?.batchRunId);
          shell?.setStatus("已重试失败商品条目。");
        } else if (action === "export-recipe-batch") {
          out = await recipeBatchService.exportBatchByProduct(payload?.batchRunId);
          shell?.setStatus(out.status==="cancelled" ? "已取消导出。" : `已交付 ${out.itemCount || 0} 张成品。`);
        }
        await reloadRecipes();
        return out;
      } catch (error) {
        const msg = error instanceof Error ? error.message : "配方操作未完成。";
        shell?.setStatus(msg);
        return { status: "rejected", error: msg };
      } finally { if (starting) recipeBusy=false; }
    }
    if (action.startsWith("creative:")) {
      if (action === "creative:open-source-canvas") return openProject(payload.projectId);
      if (action === "creative:continue-flow") {
        if (!creativeStudioController || !creativeFlowController) {
          shell.setStatus("创作流程服务暂不可用；原有画布仍可继续使用。");
          return { status: "unavailable" };
        }
        try {
          await creativeStudioController.selectProject(payload.projectId);
          router.navigate("workflows");
          shell.render();
          const result = await creativeFlowController.refresh({ projectId: payload.projectId });
          if (!result.flows.some((flow) => flow.flowId === payload.flowId)) throw new Error("工程中的流程已不存在。");
          return creativeFlowController.handleAction("creative-flow:switch", { flowId: payload.flowId });
        } catch (error) {
          shell.setStatus(error instanceof Error ? error.message : "无法继续所选流程。");
          return { status: "rejected" };
        }
      }
      if (!creativeStudioController) {
        shell.setStatus("个人工作室本地存储暂不可用；原有画布不受影响。");
        return { status: "unavailable" };
      }
      const feature = featureForStudioAction(action);
      const runAction = () => creativeStudioController.handleAction(action, payload);
      if (!feature) return runAction();
      try { return await featureSwitches.withProducer(feature, runAction); }
      catch (error) {
        shell.setStatus(error instanceof Error ? error.message : "此个人工作室功能已停用。");
        return { status: "disabled" };
      }
    }
    if (action.startsWith("creative-flow:")) {
      if (!creativeFlowController) {
        shell.setStatus("创作流程服务暂不可用；原有工作流仍可使用。");
        return { status: "unavailable" };
      }
      const feature = featureForStudioAction(action);
      const runAction = async () => {
        const result = await creativeFlowController.handleAction(action, payload);
        if (action === "creative-flow:open-refinement-job" && result?.status === "open-refinement-job") {
          currentRefinementJobId = result.jobId;
          router.navigate("refinement");
          shell.render();
          await refreshRefinementData();
        }
        return result;
      };
      if (!feature) return runAction();
      try { return await featureSwitches.withProducer(feature, runAction); }
      catch (error) {
        shell.setStatus(error instanceof Error ? error.message : "此创作流程功能已停用。");
        return { status: "disabled" };
      }
    }
    if (!studioController) {
      shell.setStatus("创作工作台的本地存储或桌面导出服务尚未准备好。");
      return { status: "unavailable" };
    }
    const feature = featureForStudioAction(action);
    const runAction = () => studioController.handleAction(action, payload);
    if (!feature) return runAction();
    try {
      return await featureSwitches.withProducer(feature, runAction);
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "此工作台功能已停用。");
      return { status: "disabled" };
    }
  }

  shell = createWorkbenchShell({
    document,
    host: document.body,
    canvasRoot,
    router,
    onOpenProject: (projectId) => trackUiOperation(() => openProject(projectId)),
    onCreateProject: (name) => trackUiOperation(() => createProject(name)),
    onNavigate(view) {
      return trackUiOperation(async () => {
      if (view === "batches") await refreshWorkbenchBatches();
      if (view === "workflows") await reloadRecipes();
      if (view === "backup") await refreshPortableBackupState();
      if (view === "refinement") await refreshRefinementData();
      if (view === "gallery" && shell.isNewGalleryEnabled()) await migrateLegacyGalleryStars();
      if (["workflows", "gallery", "assets", "exports"].includes(view)) {
        if (studioController) await studioController.refresh({ view, currentProjectId: router.getState().projectId });
        else shell.setStatus("创作工作台的本地存储或桌面导出服务尚未准备好。");
      }
      if (view === "canvas") {
        await studioController?.refresh({ view: "gallery", currentProjectId: router.getState().projectId }).catch(() => {});
        await refreshTextLayers();
      }
      const creativeData = view === "creative" || view === "workflows" ? await creativeStudioController?.refresh() : null;
      if (view === "workflows") await creativeFlowController?.refresh({ projectId: creativeData?.project?.id || null });
      await syncTaskSubscription();
      });
    },
    onTaskScopeChange: (...args) => trackUiOperation(() => syncTaskSubscription(...args)),
    onBatchSelect: (...args) => trackUiOperation(() => syncTaskSubscription(...args)),
    onCreateBatch: (...args) => trackUiOperation(() => createBatch(...args)),
    onRecoverBatch: (...args) => trackUiOperation(() => recoverBatch(...args)),
    onCancelTask: (request) => trackUiOperation(() => taskQueryService?.cancelTask(request)),
    onRetryTask: (request) => trackUiOperation(() => taskQueryService?.retryTask(request)),
    featureSwitches,
    featureSettingsMessage: featureSettingsError || "设置保存在本机。",
    onFeatureSwitchChange: (feature, enabled) => trackUiOperation(() => changeFeatureSwitch(feature, enabled)),
    uiPreferences: initialUiPreferences,
    onUiPreferenceChange: (name, value) => {
      const saved = galleryPreferences.update({ [name]: value });
      const saveStatus = galleryPreferences.getStatus();
      if (saveStatus.status === "unavailable") throw new Error(saveStatus.message || "界面设置未能保存。");
      return saved;
    },
    onLegacyGalleryOpen: () => windowObject.__jsbOpenLegacyGallery?.(),
    onStudioAction: (action, payload) => trackUiOperation(() => handleStudioAction(action, payload)),
    onGlobalPause: (paused) => trackUiOperation(async () => {
      if (!taskQueryService) throw new Error("后台队列通信尚未准备好。");
      const result = await taskQueryService.setGlobalPaused(paused);
      await syncTaskSubscription();
      return result;
    }),
    onClose: clearTaskSubscription
  });
  if (workbenchLifecycleNotice) shell.setStatus(workbenchLifecycleNotice);

  const desktopBridge = windowObject.jsbDesktop;
  const backupBridgeReady = [
    "beginWorkbenchBackupExport", "writeWorkbenchBackupChunk", "finishWorkbenchBackupFile", "finishWorkbenchBackupExport",
    "cancelWorkbenchBackupExport", "beginWorkbenchBackupRestore", "readWorkbenchBackupChunk", "finishWorkbenchBackupRestore",
    "cancelWorkbenchBackupRestore", "beginWorkbenchBackupHash", "writeWorkbenchBackupHashChunk", "finishWorkbenchBackupHash",
    "cancelWorkbenchBackupHash"
  ].every((name) => typeof desktopBridge?.[name] === "function");
  if (portableBackupDb && backupBridgeReady && typeof runtime?.sendMessage === "function"
    && typeof coreWriteGate?.withPortableWritePermit === "function") {
    try {
      portableBackupService = createPortableBackupService({
        coreStorage: corePortableStorage,
        workbenchDb: portableBackupDb,
        coreWriteGate,
        beginTransfer: (transfer, options) => sendMessage({
          type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN",
          transfer,
          requireEmptyTarget: options?.requireEmptyTarget === true
        }),
        bridge: desktopBridge,
        indexedDB: windowObject.indexedDB,
        settingsStorage: featureStorage,
        getQueueSnapshot: () => sendMessage({ type: "GET_QUEUE_SNAPSHOT" }),
        digestBlob: createPortableBlobDigest(desktopBridge),
        onProgress: (progress) => shell?.setStudioData({ backupProgress: progress })
      });
    } catch (error) {
      portableBackupError = error instanceof Error ? error.message : "便携备份服务未能启动。";
    }
  } else {
    portableBackupError = !portableBackupDb ? "工作台数据库连接不可用，无法执行备份与恢复。"
      : !backupBridgeReady ? "便携备份磁盘通道尚未准备好。"
        : !coreWriteGate ? "画布写入保护尚未准备好。"
          : "后台队列通信尚未准备好。";
  }
  const exportBridgeReady = [
    "beginWorkbenchExport", "writeWorkbenchExportChunk", "finishWorkbenchExportAsset",
    "finishWorkbenchExport", "cancelWorkbenchExport"
  ].every((name) => typeof desktopBridge?.[name] === "function");
  const canvasReader = {
    listProjects: (...args) => getBridge()?.listProjects?.(...args),
    queryProject: (...args) => getBridge()?.queryProject?.(...args),
    loadAsset: (assetId) => workbenchDbClient?.loadAsset(assetId)
  };
  let cropTile = null;
  try {
    cropTile = createImageTileCropper({
      createImageBitmap: windowObject.createImageBitmap?.bind(windowObject),
      OffscreenCanvasClass: windowObject.OffscreenCanvas,
      document
    });
  } catch {}
  if (workbenchDbClient && runtime?.sendMessage && cropTile) {
    try {
      const refinementProjectService = createRefinementProjectService({ sendMessage });
      refinementCoordinator = createRefinementCoordinator({
        store: workbenchDbClient.refinementStore,
        projectRepository: { loadProject: canvasReader.queryProject, loadAsset: canvasReader.loadAsset },
        createProject: refinementProjectService.createProject,
        submitTask: async ({ projectId, taskId, runId }) => {
          if (!featureSwitches.isEnabled("refinementRunner")) {
            return { deferred: true, error: "逐块精修功能已停用，任务尚未提交。" };
          }
          return sendMessage({ type: "RUN_TASK", projectId, taskId, runId });
        },
        canSubmit: () => featureSwitches.isEnabled("refinementRunner"),
        queryTaskRun: workbenchDbClient.queryTaskRun,
        fingerprintBlob: (blob) => readBlobFingerprint(blob),
        cropTile,
        encodeMask: (alphaMask, width, height) => encodeSelectionMaskPng(alphaMask, width, height, {
          OffscreenCanvasClass: windowObject.OffscreenCanvas,
          document
        })
      });
      const compositionBridge = createRefinementCompositionBridgeService({ sendMessage });
      compositionService = createCompositionService({
        store: workbenchDbClient.refinementStore,
        fingerprintBlob: (blob) => readBlobFingerprint(blob),
        saveCoreComposition: compositionBridge.saveCoreComposition,
        queryCoreComposition: compositionBridge.queryCoreComposition
      });
      selectionCompositionService = createSelectionCompositionService({
        store: workbenchDbClient.refinementStore,
        compositionService,
        fingerprintBlob: (blob) => readBlobFingerprint(blob),
        decodePixels: (blob, width, height) => decodeRgbaPng(blob, width, height, {
          createImageBitmap: windowObject.createImageBitmap?.bind(windowObject),
          OffscreenCanvasClass: windowObject.OffscreenCanvas,
          document
        }),
        decodeMask: (blob, width, height) => decodeSelectionMaskPng(blob, width, height, {
          createImageBitmap: windowObject.createImageBitmap?.bind(windowObject),
          OffscreenCanvasClass: windowObject.OffscreenCanvas,
          document
        }),
        encodePng: (pixels) => encodeRgbaPng(pixels, { OffscreenCanvasClass: windowObject.OffscreenCanvas, document })
      });
      runtime.onMessage?.addListener?.((message) => {
        if (!message?.persisted || !["TASK_STATUS", "TASK_ERROR", "TASK_RESULT"].includes(message.type)) return;
        if (!acceptingRuntimeWriteEvents) return;
        trackRuntimeWrite(refinementCoordinator?.handleTaskEvent(message).then(async () => {
          await creativeFlowController?.handleTaskEvent(message);
          if (shell.isOpen() && router.getState().view === "refinement") return refreshRefinementData();
          return null;
        }));
      });
    } catch (error) {
      refinementCoordinator = null;
      compositionService = null;
      selectionCompositionService = null;
      shell.setStatus(error instanceof Error ? error.message : "逐块精修服务未能启动。");
    }
  }
  if (workbenchDbClient && exportBridgeReady) {
    try {
      const collectionService = createCollectionService({ store: workbenchDbClient.collectionStore, canvasReader });
      const thumbnailService = createThumbnailService({
        store: workbenchDbClient.thumbnailStore,
        createThumbnailRequest: (request) => collectionService.createThumbnailRequest(request),
        document
      });
      const workflowBatchCreateService = {
        createBatch: (...args) => featureSwitches.withProducer("workflowRunner", () => batchCreateService.createBatch(...args)),
        recoverCreate: (...args) => featureSwitches.withProducer("workflowRunner", () => batchCreateService.recoverCreate(...args)),
        recoverCreateByOperationKey: (...args) => featureSwitches.withProducer("workflowRunner", () => batchCreateService.recoverCreateByOperationKey(...args)),
        getCommand: (...args) => batchCreateService.getCommand(...args),
        listBatches: (...args) => batchCreateService.listBatches(...args)
      };
      const workflowSendMessage = (message) => message?.type === "RUN_TASK"
        ? featureSwitches.withProducer("workflowRunner", () => sendMessage(message))
        : sendMessage(message);
      workflowCoordinator = createWorkflowCoordinator({
        storage: workbenchDbClient,
        projectRepository: { loadProject: canvasReader.queryProject, loadAsset: canvasReader.loadAsset },
        collectionService,
        batchCreateService: workflowBatchCreateService,
        sendMessage: workflowSendMessage
      });
      production = createProduction({db:workbenchDbClient,reader:canvasReader,batches:batchCreateService,
        sendMessage,preferences:windowObject.chrome.storage?.local,bridge:desktopBridge});
      assistantService = createAssistantService({db:workbenchDbClient,production,reader:canvasReader});
      recipeBatchService = createRecipeBatchService({
        recipeStore: workbenchDbClient.recipeStore,
        resolveReference: production.resolveRef,
        submitProductGeneration: args=>featureSwitches.withProducer("workflowRunner",()=>production.submitRecipe(args)),
        inspectGeneration: production.inspect,
        exportBatchAssets: args=>featureSwitches.withProducer("newExporter",()=>production.exportImages(args)),
        onItemCompleted: async ({ item, batchTag, extraTags = [] }) => {
          if (!item?.projectId || !collectionService?.setResultTags) return;
          const project = await canvasReader.queryProject(item.projectId).catch(() => null);
          const nodes = Array.isArray(project?.graph?.nodes) ? project.graph.nodes : [];
          const matchedResults = nodes.filter((node) => node?.kind === "result"
            && ((Array.isArray(item.outputAssetIds) && item.outputAssetIds.includes(node.assetId))
              || (item.taskId && node.taskId === item.taskId && node.runId===item.runId)));
          const existingRows = await workbenchDbClient.collectionStore.listResultTags().catch(() => []);
          const nextTags = [batchTag, ...(Array.isArray(extraTags) ? extraTags : [])].filter(Boolean);
          for (const node of matchedResults) {
            const row = Array.isArray(existingRows) ? existingRows.find((entry) => entry?.resultId === node.id && entry?.projectId === item.projectId) : null;
            const merged = [...new Set([...(Array.isArray(row?.tags) ? row.tags : []), ...nextTags])];
            await collectionService.setResultTags({ projectId: item.projectId, resultId: node.id, tags: merged });
          }
          if (router.getState().view === "gallery" && studioController) {
            await studioController.refresh({ view: "gallery", currentProjectId: router.getState().projectId });
          }
        }
      });
      if (desktopBridge?.selectAutoBackupDirectory) {
        autoBackupService = createAutoBackupService({
          storage: featureStorage,
          bridge: desktopBridge,
          workbenchDb: workbenchDbClient,
          getQueueSnapshot: () => sendMessage({ type: "GET_QUEUE_SNAPSHOT" }),
          digestBlob: desktopBridge.beginWorkbenchBackupHash ? createPortableBlobDigest(desktopBridge) : null
        });
        shell?.setStudioData({
          autoBackupConfig: autoBackupService.readConfig(),
          autoBackupRuns: autoBackupService.listRuns()
        });
      }
      if (workbenchDbClient?.listCleanupInventory) {
        storageCleanerService = createStorageCleanerService({
          storage: featureStorage,
          bridge: desktopBridge || {},
          workbenchDb: workbenchDbClient
        });
        shell?.setStudioData({
          storageCleanupLogs: storageCleanerService.listAuditLogs()
        });
        globalThis.__jsbStorageCleanerBridge = Object.freeze({
          scan: async () => {
            latestCleanupScan = await storageCleanerService.scan();
            shell?.setStudioData({
              storageCleanupScan: latestCleanupScan,
              storageCleanupLogs: storageCleanerService.listAuditLogs()
            });
            return latestCleanupScan;
          },
          getLastScan: () => latestCleanupScan,
          listAuditLogs: () => storageCleanerService.listAuditLogs()
        });
      }
      void recipeBatchService.restore().then(async () => {
        const [creationRecipes, recipeBatches] = await Promise.all([
          recipeBatchService.listRecipes(),
          recipeBatchService.listBatches()
        ]);
        shell?.setStudioData({ creationRecipes, recipeBatches });
      }).catch(() => {});
      const exportCoordinator = createExportCoordinator({
        collectionService,
        projectReader: { queryProject: canvasReader.queryProject },
        assetReader: { loadAsset: canvasReader.loadAsset },
        bridge: desktopBridge
      });
      studioController = createStudioController({
        download: desktopBridge.download,
        workflowCoordinator,
        collectionService,
        exportCoordinator,
        storage: workbenchDbClient,
        thumbnailService,
        setStudioData: (data) => shell?.setStudioData(data),
        onStatus: (message) => shell?.setStatus(message)
      });
      textLayerCompositeService = createTextLayerCompositeService({
        store: workbenchDbClient.collectionStore,
        canvasReader,
        readOriginal: async (baseItem) => {
          const out = await studioController.handleAction("load-gallery-original", { item: baseItem });
          return out?.blob || out;
        }
      });
      void refreshTextLayers().catch(() => {});
      try {
        const creative = workbenchDbClient.creative;
        const assetService = createCreativeAssetService({
          projects: creative.projects,
          assets: creative.assets,
          blobs: creative.assetBlobs
        });
        const versionService = createCreativeVersionService({
          projects: creative.projects,
          assets: creative.assets,
          versions: creative.versions,
          uuid: () => windowObject.crypto?.randomUUID?.(),
          now: () => Date.now()
        });
        const reviewService = createCreativeReviewService({
          projects: creative.projects,
          versionService,
          reviewDecisions: creative.reviewDecisions,
          uuid: () => windowObject.crypto?.randomUUID?.(),
          now: () => Date.now()
        });
        const deliveryService = createCreativeDeliverySetService({
          projects: creative.projects,
          versionService,
          deliverySets: creative.deliverySets,
          uuid: () => windowObject.crypto?.randomUUID?.(),
          now: () => Date.now()
        });
        const createContactSheets = async ({ title, items }) => {
          const pageSize = 24;
          const columns = 4;
          const cellWidth = 390;
          const cellHeight = 350;
          const pageCount = Math.ceil(items.length / pageSize);
          const pages = [];
          for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
            const pageItems = items.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);
            const rows = Math.ceil(pageItems.length / columns);
            const offscreenSupported = typeof windowObject.OffscreenCanvas === "function";
            if (typeof windowObject.createImageBitmap !== "function") throw new Error("无法读取交付接触表图片。");
            const canvas = offscreenSupported
              ? new windowObject.OffscreenCanvas(24 + columns * cellWidth, 96 + rows * cellHeight + 24)
              : document.createElement("canvas");
            canvas.width = 24 + columns * cellWidth;
            canvas.height = 96 + rows * cellHeight + 24;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("无法创建交付接触表画布。");
            context.fillStyle = "#f4f4f5";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.fillStyle = "#18181b";
            context.font = "bold 28px sans-serif";
            context.fillText(String(title).slice(0, 48), 24, 44, canvas.width - 48);
            context.font = "16px sans-serif";
            context.fillText(`第 ${pageIndex + 1} / ${pageCount} 页`, 24, 72);
            for (const [index, item] of pageItems.entries()) {
              const absoluteIndex = pageIndex * pageSize + index;
              const column = index % columns;
              const row = Math.floor(index / columns);
              const cellX = 24 + column * cellWidth;
              const cellY = 96 + row * cellHeight;
              context.fillStyle = "#ffffff";
              context.fillRect(cellX, cellY, cellWidth - 12, cellHeight - 12);
              const bitmap = await windowObject.createImageBitmap(item.blob);
              try {
                const maxWidth = cellWidth - 36;
                const maxHeight = cellHeight - 96;
                const scale = Math.min(maxWidth / bitmap.width, maxHeight / bitmap.height, 1);
                const width = Math.max(1, Math.round(bitmap.width * scale));
                const height = Math.max(1, Math.round(bitmap.height * scale));
                context.drawImage(bitmap, cellX + (cellWidth - 12 - width) / 2, cellY + 12 + (maxHeight - height) / 2, width, height);
              } finally {
                bitmap.close?.();
              }
              context.fillStyle = "#18181b";
              context.font = "16px sans-serif";
              context.fillText(`${absoluteIndex + 1}. ${item.title}`, cellX + 12, cellY + cellHeight - 32, cellWidth - 36);
            }
            let blob;
            if (typeof canvas.convertToBlob === "function") blob = await canvas.convertToBlob({ type: "image/png" });
            else blob = await new Promise((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("接触表 PNG 编码失败。")), "image/png"));
            if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size <= 0) throw new Error("接触表 PNG 编码结果无效。");
            pages.push({ fileName: `contact-sheet-${String(pageIndex + 1).padStart(2, "0")}.png`, blob });
          }
          return pages;
        };
        const deliveryExporter = createCreativeDeliveryExporter({
          creative,
          assetService,
          createContactSheets,
          bridge: desktopBridge
        });
        creativeStudioController = createCreativeStudioController({
          creative,
          assetService,
          versionService,
          reviewService,
          deliveryService,
          canvasReader,
          exportDelivery: deliveryExporter.exportDelivery,
          storage: featureStorage,
          setStudioData: (data) => shell?.setStudioData(data),
          onStatus: (message) => shell?.setStatus(message),
          uuid: () => windowObject.crypto?.randomUUID?.(),
          now: () => Date.now()
        });
        try {
          if (!workflowCoordinator || !refinementCoordinator) throw new Error("旧任务队列或逐块精修服务尚未准备好。");
          const adapters = createCreativeFlowAdapters({
            creative,
            assetService,
            versionService,
            collectionStore: workbenchDbClient.collectionStore,
            batchCreateService,
            workflowCoordinator,
            canvasReader,
            refinementCoordinator,
            workbenchDb: workbenchDbClient,
            deliveryService,
            getImageDimensions: async (blob) => {
              if (typeof windowObject.createImageBitmap !== "function") throw new Error("图像尺寸读取服务不可用。");
              const bitmap = await windowObject.createImageBitmap(blob);
              try {
                if (!Number.isSafeInteger(bitmap.width) || bitmap.width <= 0
                  || !Number.isSafeInteger(bitmap.height) || bitmap.height <= 0) throw new Error("无法读取图像尺寸。");
                return { width: bitmap.width, height: bitmap.height };
              } finally {
                bitmap.close?.();
              }
            },
            uuid: () => windowObject.crypto?.randomUUID?.(),
            now: () => Date.now()
          });
          const runStore = createCreativeFlowRunStoreAdapter({ runs: creative.runs });
          const runService = createCreativeFlowRunService({ runs: runStore, adapters,
            uuid: () => windowObject.crypto?.randomUUID?.(), now: () => Date.now() });
          creativeFlowController = createCreativeFlowController({
            creative,
            runService,
            legacyTemplateStore: workbenchDbClient.templateStore,
            storage: featureStorage,
            setFlowData: (data) => shell?.setStudioData(data),
            resolveWaitingOperation: adapters.resolveWaitingOperation,
            pauseOperation: adapters.pauseOperation,
            onStatus: (message) => shell?.setStatus(message),
            uuid: () => windowObject.crypto?.randomUUID?.(),
            now: () => Date.now()
          });
        } catch (error) {
          creativeFlowController = null;
          shell.setStatus(error instanceof Error ? `创作流程暂不可用：${error.message}` : "创作流程暂不可用；原有工作流不受影响。");
        }
      } catch (error) {
        creativeStudioController = null;
        shell.setStatus(error instanceof Error ? `个人工作室暂不可用：${error.message}` : "个人工作室暂不可用；原有工作流不受影响。");
      }
      runtime?.onMessage?.addListener?.((message) => {
        if (!message?.persisted || !["TASK_STATUS", "TASK_ERROR", "TASK_RESULT"].includes(message.type)) return;
        if (!acceptingRuntimeWriteEvents) return;
        if (message.type !== "TASK_STATUS" || ["completed","failed"].includes(message.status)) {
          trackRuntimeWrite(reloadRecipes(message.projectId));
        }
        trackRuntimeWrite(Promise.resolve(studioController?.handleTaskEvent(message))
          .then(() => creativeFlowController?.handleTaskEvent(message)));
      });
    } catch (error) {
      studioController = null;
      shell.setStatus(error instanceof Error ? error.message : "创作工作台服务未能启动。");
    }
  }

  async function prepareForShutdown() {
    if (shutdownPreparationPromise) return shutdownPreparationPromise;
    shell.setStatus("正在保存工作台资料，并等待已开始的操作收尾…");
    acceptingUiOperations = false;
    shutdownPreparationPromise = (async () => {
      acceptingRuntimeWriteEvents = false;
      clearTaskSubscription();
      for (const controller of compositionControllers.values()) controller.abort();
      await Promise.all([
        featureSwitches.freezeAndDrain(),
        activePortableBackupWork || Promise.resolve(),
        drainUiOperations()
      ]);
      await drainRuntimeWrites();
      await Promise.all([pauseWorkflowSubmissions(), pauseRefinementSubmissions(), creativeFlowController?.pauseActiveRuns()]);
      if (workbenchDbClient) {
        const response = await sendMessage({ type: "WORKBENCH_DB_CLOSE" });
        if (response?.accepted !== true) throw new Error(response?.error || "后台工作台资料尚未完成保存。");
      }
      await portableBackupDb?.close?.();
      return { status: "drained" };
    })();
    try {
      return await shutdownPreparationPromise;
    } catch (error) {
      shell.setStatus(error instanceof Error ? error.message : "工作台资料收尾未完成，请稍后重试关闭。");
      shutdownPreparationPromise = null;
      throw error;
    }
  }

  const api = Object.freeze({
    open() {
      return trackUiOperation(async () => {
      let activeTransfer = null;
      try { activeTransfer = await portableBackupDb?.getActivePortableTransfer?.(); }
      catch (error) { coreWriteGate?.failClosed?.(error); }
      const gate = coreWriteGate?.getStatus?.();
      const gateLocked = gate?.locked === true;
      if (!featureSwitches.isEnabled("workbench") && !activeTransfer && !gateLocked) {
        shell.openSettings();
        return false;
      }
      shell.closeSettings();
      if (activeTransfer || gateLocked) {
        router.navigate("backup");
        shell.setStudioData({ backupTransfer: activeTransfer, backupBusy: false,
          backupGateError: gateLocked && !activeTransfer ? (gate.error || "转移日志尚未核实，画布写入保持暂停。") : "" });
      }
      shell.open();
      await refreshProjects();
      await refreshWorkbenchBatches();
      await syncTaskSubscription();
      if (studioController && !activeTransfer && !gateLocked) {
        await studioController.restore();
        const view = router.getState().view;
        if (["workflows", "gallery", "assets", "exports"].includes(view)) {
          await studioController.refresh({ view, currentProjectId: router.getState().projectId });
        }
        const creativeData = view === "creative" || view === "workflows" ? await creativeStudioController?.refresh() : null;
        if (view === "workflows") await creativeFlowController?.refresh({ projectId: creativeData?.project?.id || null });
      }
      if (refinementCoordinator && !activeTransfer && !gateLocked) {
        await refinementCoordinator.restore();
        if (router.getState().view === "refinement") await refreshRefinementData();
      }
      if (activeTransfer || gateLocked) await refreshPortableBackupState();
      return !activeTransfer && !gateLocked;
      });
    },
    close: shell.close,
    prepareForShutdown,
    isOpen: shell.isOpen,
    openSettings: shell.openSettings,
    closeSettings: shell.closeSettings,
    isSettingsOpen: shell.isSettingsOpen,
    isFeatureEnabled: (feature) => featureSwitches.isEnabled(feature),
    navigate(view) {
      const state = router.navigate(view);
      shell.render();
      trackUiOperation(async () => {
        if (view === "batches") await refreshWorkbenchBatches();
      if (view === "workflows") await reloadRecipes();
        if (view === "backup") await refreshPortableBackupState();
        if (view === "refinement") await refreshRefinementData();
        if (view === "gallery" && shell.isNewGalleryEnabled()) await migrateLegacyGalleryStars();
        if (["workflows", "gallery", "assets", "exports"].includes(view)) {
          if (studioController) await studioController.refresh({ view, currentProjectId: router.getState().projectId });
          else shell.setStatus("创作工作台的本地存储或桌面导出服务尚未准备好。");
        }
        const creativeData = view === "creative" || view === "workflows" ? await creativeStudioController?.refresh() : null;
        if (view === "workflows") await creativeFlowController?.refresh({ projectId: creativeData?.project?.id || null });
        await syncTaskSubscription();
      });
      return state;
    },
    getState: router.getState
  });
  windowObject.jsbDesktop?.onUpdaterStatus?.((updaterStatus) => {
    shell?.setStudioData({ updaterStatus });
  });
  windowObject.__jsbCanvasWorkbenchUI = api;
  return api;
}

if (typeof document !== "undefined") installWorkbench(globalThis);
