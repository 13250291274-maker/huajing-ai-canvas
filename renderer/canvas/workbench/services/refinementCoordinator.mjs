import { buildRefinementGeometry } from "../domain/refinementGeometry.mjs";
import { createSelectionRefinementPlan } from "../domain/selectionRefinementPlan.mjs";

const TASK_EVENT_TYPES = new Set(["TASK_STATUS", "TASK_RESULT", "TASK_ERROR"]);
const ACTIVE_TILE_STATUSES = new Set(["submission-pending", "submission-unknown", "waiting", "running", "waiting-results"]);
const RUN_STATUSES = new Set(["queued", "running", "completed", "failed"]);
const MAX_CAS_ATTEMPTS = 8;

function requireDependencies({ store, projectRepository, createProject, submitTask, queryTaskRun, fingerprintBlob, cropTile, canSubmit, uuid, now }) {
  const storeMethods = [
    "createRefinementJob", "getRefinementJob", "listRefinementJobs", "updateRefinementJob",
    "getRefinementTile", "listRefinementTiles", "updateRefinementTile", "saveRefinementAsset",
    "getRefinementAssetMetadata", "loadRefinementAssetBlob"
  ];
  if (!store || storeMethods.some((name) => typeof store[name] !== "function")) {
    throw new TypeError("精修协调器需要精修存储服务。");
  }
  if (typeof projectRepository?.loadProject !== "function" || typeof projectRepository?.loadAsset !== "function") {
    throw new TypeError("精修协调器需要 Core 画布与素材读取服务。");
  }
  for (const [name, value] of Object.entries({ createProject, submitTask, queryTaskRun, fingerprintBlob, cropTile, canSubmit, uuid, now })) {
    if (typeof value !== "function") throw new TypeError(`精修协调器缺少 ${name} 服务。`);
  }
}

function imageBlob(blob) {
  return typeof Blob !== "undefined" && blob instanceof Blob && blob.size > 0
    && typeof blob.type === "string" && /^image\//i.test(blob.type);
}

function normalizeFingerprint(fingerprint, blob) {
  if (!fingerprint || typeof fingerprint.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(fingerprint.sha256)
    || !Number.isSafeInteger(fingerprint.size) || fingerprint.size !== blob.size
    || typeof fingerprint.mimeType !== "string" || fingerprint.mimeType !== blob.type) {
    throw new TypeError("精修素材指纹与图片不匹配。");
  }
  return { sha256: fingerprint.sha256.toLowerCase(), size: fingerprint.size, mimeType: fingerprint.mimeType };
}

function isConflict(error) {
  return error?.name === "ConflictError";
}

function taskNode(project, taskId) {
  return (project?.graph?.nodes || []).find((node) => node?.kind === "task" && node.id === taskId) || null;
}

function resultNodes(project, taskId, runId, deliveryId = null) {
  return (project?.graph?.nodes || []).filter((node) => node?.kind === "result"
    && node.taskId === taskId && node.runId === runId
    && typeof node.deliveryId === "string" && node.deliveryId
    && (deliveryId === null || node.deliveryId === deliveryId)
    && typeof node.assetId === "string" && node.assetId);
}

function sameCandidate(candidate, node, runId) {
  return candidate.coreAssetId === node.assetId && candidate.resultId === node.id
    && candidate.runId === runId && candidate.deliveryId === node.deliveryId;
}

export function createRefinementCoordinator({
  store,
  projectRepository,
  createProject,
  submitTask,
  queryTaskRun,
  fingerprintBlob,
  cropTile,
  encodeMask,
  canSubmit = () => true,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now()
} = {}) {
  requireDependencies({ store, projectRepository, createProject, submitTask, queryTaskRun, fingerprintBlob, cropTile, canSubmit, uuid, now });
  const locks = new Map();

  function newId(prefix) {
    const value = uuid();
    if (typeof value !== "string" || !value || /[^A-Za-z0-9-]/.test(value)) throw new Error("精修编号服务无效。");
    return `${prefix}-${value}`;
  }

  async function withJobLock(jobId, operation) {
    const previous = locks.get(jobId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const current = previous.catch(() => {}).then(() => gate);
    locks.set(jobId, current);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      if (locks.get(jobId) === current) locks.delete(jobId);
    }
  }

  async function mutateJob(jobId, update) {
    let lastConflict;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const current = await store.getRefinementJob(jobId);
      if (!current) throw new RangeError("找不到精修作业。");
      const patch = update(current);
      if (!patch) return current;
      try {
        return await store.updateRefinementJob(jobId, current.revision, { ...patch, updatedAt: now() });
      } catch (error) {
        if (!isConflict(error)) throw error;
        lastConflict = error;
      }
    }
    throw lastConflict || new Error("精修作业更新冲突过多。");
  }

  async function mutateTile(jobId, tileId, update) {
    let lastConflict;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      const current = await store.getRefinementTile(jobId, tileId);
      if (!current) throw new RangeError("找不到精修切片。");
      const patch = update(current);
      if (!patch) return current;
      try {
        return await store.updateRefinementTile(jobId, tileId, current.revision, { ...patch, updatedAt: now() });
      } catch (error) {
        if (!isConflict(error)) throw error;
        lastConflict = error;
      }
    }
    throw lastConflict || new Error("精修切片更新冲突过多。");
  }

  async function saveAsset(jobId, assetId, role, blob) {
    if (!imageBlob(blob)) throw new TypeError("精修素材不是可读取的图片 Blob。");
    const frozenBlob = new Blob([blob], { type: blob.type });
    const fingerprint = normalizeFingerprint(await fingerprintBlob(frozenBlob), frozenBlob);
    const metadata = { assetId, jobId, role, ...fingerprint };
    await store.saveRefinementAsset(metadata, frozenBlob);
    return metadata;
  }

  async function validStoredAsset(jobId, assetId, role) {
    try {
      const [metadata, blob] = await Promise.all([
        store.getRefinementAssetMetadata(assetId),
        store.loadRefinementAssetBlob(assetId)
      ]);
      if (!metadata || metadata.jobId !== jobId || metadata.assetId !== assetId || metadata.role !== role || !imageBlob(blob)) return false;
      const fingerprint = normalizeFingerprint(await fingerprintBlob(blob), blob);
      return metadata.sha256 === fingerprint.sha256 && metadata.size === fingerprint.size && metadata.mimeType === fingerprint.mimeType;
    } catch {
      return false;
    }
  }

  async function verifyProject(job, tiles) {
    let project = await projectRepository.loadProject(job.projectId);
    if (!project) {
      const response = await createProject(job, tiles);
      if (response?.accepted !== true || (response.projectId && response.projectId !== job.projectId)) {
        throw new Error(response?.error || "Core 精修画布尚未确认创建。");
      }
      project = await projectRepository.loadProject(job.projectId);
    }
    if (!project || project.id !== job.projectId) throw new Error("Core 精修画布无法核验。");
    const nodes = project.graph?.nodes || [];
    const edges = project.graph?.edges || [];
    for (const tile of tiles) {
      const image = nodes.find((node) => node?.kind === "image" && node.id === tile.imageNodeId);
      const task = nodes.find((node) => node?.kind === "task" && node.id === tile.taskId);
      if (!image || image.assetId !== tile.coreAssetId || !task || task.prompt !== job.promptSnapshot
        || !edges.some((edge) => edge?.kind === "input" && edge.source === tile.imageNodeId && edge.target === tile.taskId)) {
        throw new Error("Core 精修画布中的图像或任务身份不匹配。");
      }
    }
    return project;
  }

  async function prepare(jobId) {
    let job = await store.getRefinementJob(jobId);
    if (!job) throw new RangeError("找不到精修作业。");
    if (job.status !== "preparing") return job;
    const sourceBlob = await store.loadRefinementAssetBlob(job.sourceAssetId);
    if (!imageBlob(sourceBlob)) throw new Error("已冻结的源图无法读取。");
    const sourceFingerprint = normalizeFingerprint(await fingerprintBlob(sourceBlob), sourceBlob);
    if (sourceFingerprint.sha256 !== job.sourceHash) throw new Error("已冻结的源图校验失败。");
    const tiles = await store.listRefinementTiles(jobId);
    for (const tile of tiles) {
      if (await validStoredAsset(jobId, tile.inputAssetId, "tile-input")) {
        if (tile.status === "preparing") {
          await mutateTile(jobId, tile.tileId, (current) => current.status === "preparing"
            ? { status: current.selectedForRun ? "ready" : "not-selected" } : null);
        }
        continue;
      }
      const cropped = await cropTile(sourceBlob, tile.expandedRect);
      await saveAsset(jobId, tile.inputAssetId, "tile-input", cropped);
      await mutateTile(jobId, tile.tileId, (current) => ({ status: current.selectedForRun ? "ready" : "not-selected", error: null }));
    }
    job = await store.getRefinementJob(jobId);
    const currentTiles = await store.listRefinementTiles(jobId);
    await verifyProject(job, currentTiles);
    return mutateJob(jobId, (current) => current.status === "preparing"
      ? { status: "ready", preparationError: null } : null);
  }

  async function createJob({
    sourceBlob,
    sourceRef = null,
    sourceName = "",
    sourceWidth,
    sourceHeight,
    rows = 2,
    cols = 2,
    overlap = 0,
    prompt,
    selectedTileIds
  } = {}) {
    if (!imageBlob(sourceBlob)) throw new TypeError("请选择可读取的源图。");
    if (typeof prompt !== "string") throw new TypeError("精修提示词必须是文本。");
    const geometry = buildRefinementGeometry({ sourceWidth, sourceHeight, rows, cols, overlap });
    const selected = selectedTileIds === undefined ? new Set(geometry.tiles.map(({ tileId }) => tileId))
      : Array.isArray(selectedTileIds) ? new Set(selectedTileIds) : null;
    if (!selected) throw new TypeError("已选精修切片列表无效。");
    if ([...selected].some((tileId) => !geometry.tiles.some((tile) => tile.tileId === tileId))) {
      throw new RangeError("已选精修切片中包含不存在的格。");
    }
    const jobId = newId("job");
    const projectId = newId("project");
    const sourceAssetId = newId("asset");
    const frozenSource = new Blob([sourceBlob], { type: sourceBlob.type });
    const sourceMetadata = await saveAsset(jobId, sourceAssetId, "source", frozenSource);
    const createdAt = now();
    const job = {
      jobId,
      status: "preparing",
      sourceAssetId,
      sourceHash: sourceMetadata.sha256,
      sourceRef,
      sourceName,
      sourceWidth,
      sourceHeight,
      rows,
      cols,
      overlap,
      promptSnapshot: prompt,
      planRevision: 1,
      selectionRevision: 1,
      projectId,
      activeTileId: null,
      preparationError: null,
      createdAt,
      updatedAt: createdAt
    };
    const tiles = geometry.tiles.map((geometryTile, ordinal) => ({
      jobId,
      tileId: geometryTile.tileId,
      row: geometryTile.row,
      column: geometryTile.column,
      ordinal: ordinal + 1,
      coreRect: geometryTile.coreRect,
      expandedRect: geometryTile.expandedRect,
      contentRect: geometryTile.contentRect,
      inputAssetId: newId("asset"),
      coreAssetId: newId("core-asset"),
      imageNodeId: newId("image"),
      taskId: newId("task"),
      selectedForRun: selected.has(geometryTile.tileId),
      status: "preparing",
      currentRunId: null,
      deliveryId: null,
      candidates: [],
      selection: { candidateAssetId: null, keepOriginal: false },
      history: [],
      error: null,
      createdAt,
      updatedAt: createdAt
    }));
    await store.createRefinementJob(job, tiles);
    try {
      return await prepare(jobId);
    } catch (error) {
      await mutateJob(jobId, (current) => current.status === "preparing"
        ? { preparationError: error instanceof Error ? error.message : String(error) } : null);
      return store.getRefinementJob(jobId);
    }
  }

  async function createSelectionJob({
    sourceBlob,
    sourceRef = null,
    sourceName = "",
    sourceWidth,
    sourceHeight,
    alphaMask,
    contextPixels = 128,
    prompt
  } = {}) {
    if (!imageBlob(sourceBlob)) throw new TypeError("请选择可读取的源图。");
    if (typeof prompt !== "string") throw new TypeError("精修提示词必须是文本。");
    if (typeof encodeMask !== "function") throw new Error("选区掩码 PNG 编码服务暂不可用。");
    const plan = createSelectionRefinementPlan({ sourceWidth, sourceHeight, alphaMask, contextPixels });
    const jobId = newId("job");
    const projectId = newId("project");
    const sourceAssetId = newId("asset");
    const selectionMaskAssetId = newId("asset");
    const frozenSource = new Blob([sourceBlob], { type: sourceBlob.type });
    const sourceMetadata = await saveAsset(jobId, sourceAssetId, "source", frozenSource);
    const maskBlob = await encodeMask(plan.alphaMask, sourceWidth, sourceHeight);
    if (!imageBlob(maskBlob) || maskBlob.type !== "image/png") throw new TypeError("选区掩码必须编码为 PNG 图片。");
    const maskMetadata = await saveAsset(jobId, selectionMaskAssetId, "selection-mask", maskBlob);
    const createdAt = now();
    const job = {
      jobId,
      kind: "selection",
      status: "preparing",
      sourceAssetId,
      sourceHash: sourceMetadata.sha256,
      sourceRef,
      sourceName,
      sourceWidth,
      sourceHeight,
      rows: 1,
      cols: 1,
      overlap: contextPixels,
      selectionRect: plan.selectionRect,
      selectionExpandedRect: plan.expandedRect,
      selectionMaskAssetId,
      selectionMaskSha256: maskMetadata.sha256,
      promptSnapshot: prompt,
      planRevision: 1,
      selectionRevision: 1,
      projectId,
      activeTileId: null,
      preparationError: null,
      createdAt,
      updatedAt: createdAt
    };
    const tiles = plan.tiles.map((planned, ordinal) => ({
      jobId,
      tileId: planned.tileId,
      row: 0,
      column: ordinal,
      ordinal: ordinal + 1,
      coreRect: planned.coreRect,
      expandedRect: planned.expandedRect,
      contentRect: planned.contentRect,
      inputAssetId: newId("asset"),
      coreAssetId: newId("core-asset"),
      imageNodeId: newId("image"),
      taskId: newId("task"),
      selectedForRun: planned.selectedForRun,
      status: "preparing",
      currentRunId: null,
      deliveryId: null,
      candidates: [],
      selection: { ...planned.selection },
      history: [],
      error: null,
      createdAt,
      updatedAt: createdAt
    }));
    await store.createRefinementJob(job, tiles);
    try {
      return await prepare(jobId);
    } catch (error) {
      await mutateJob(jobId, (current) => current.status === "preparing"
        ? { preparationError: error instanceof Error ? error.message : String(error) } : null);
      return store.getRefinementJob(jobId);
    }
  }

  async function resumePreparation(jobId) {
    return withJobLock(jobId, async () => {
      try {
        return await prepare(jobId);
      } catch (error) {
        await mutateJob(jobId, (current) => current.status === "preparing"
          ? { preparationError: error instanceof Error ? error.message : String(error) } : null);
        return store.getRefinementJob(jobId);
      }
    });
  }

  async function activeRun(job, tiles) {
    if (job.activeTileId) {
      const tile = tiles.find((entry) => entry.tileId === job.activeTileId);
      if (tile && tile.currentRunId && ACTIVE_TILE_STATUSES.has(tile.status)) return tile;
    }
    return tiles.find((tile) => tile.currentRunId && ACTIVE_TILE_STATUSES.has(tile.status)) || null;
  }

  async function finishJobIfNoPending(jobId, job, tiles) {
    if (job.status === "paused" || job.status === "submission-unknown") return;
    const selected = tiles.filter((tile) => tile.selectedForRun);
    if (selected.some((tile) => ACTIVE_TILE_STATUSES.has(tile.status))) return;
    if (selected.some((tile) => tile.status === "ready")) return;
    const failed = selected.some((tile) => tile.status === "failed");
    await mutateJob(jobId, (current) => current.activeTileId === null
      ? { status: failed ? "failed" : "completed" } : null);
  }

  async function scheduleNext(jobId, preferredTileId = null) {
    let job = await store.getRefinementJob(jobId);
    if (!job || job.status === "paused" || job.status === "preparing") return job;
    let tiles = await store.listRefinementTiles(jobId);
    const active = await activeRun(job, tiles);
    if (active) {
      if (job.activeTileId !== active.tileId) {
        await mutateJob(jobId, (current) => current.activeTileId === active.tileId ? null : { activeTileId: active.tileId });
      }
      return store.getRefinementJob(jobId);
    }
    if (!canSubmit()) {
      await mutateJob(jobId, (current) => current.status === "paused" ? null : { status: "paused" });
      return store.getRefinementJob(jobId);
    }
    const candidates = tiles.filter((tile) => tile.selectedForRun && tile.status === "ready" && tile.inputAssetId);
    const next = (preferredTileId && candidates.find((tile) => tile.tileId === preferredTileId)) || candidates[0];
    if (!next) {
      await finishJobIfNoPending(jobId, job, tiles);
      return store.getRefinementJob(jobId);
    }
    const runId = newId("run");
    let prepared;
    await mutateTile(jobId, next.tileId, (current) => {
      prepared = false;
      if (current.status !== "ready" || !current.selectedForRun || !current.inputAssetId) return null;
      prepared = true;
      return {
        status: "submission-pending",
        currentRunId: runId,
        deliveryId: null,
        error: null,
        errorCategory: null,
        startedAt: now(),
        attemptCount: (Number(current.attemptCount) || 0) + 1
      };
    });
    if (!prepared) return store.getRefinementJob(jobId);
    let reserved = false;
    await mutateJob(jobId, (current) => {
      reserved = current.activeTileId === null && current.status !== "paused";
      return reserved ? { activeTileId: next.tileId, status: "running" } : null;
    });
    if (!reserved) {
      await mutateTile(jobId, next.tileId, (current) => current.currentRunId === runId && current.status === "submission-pending"
        ? { status: "ready", currentRunId: null, deliveryId: null } : null);
      return store.getRefinementJob(jobId);
    }
    let acknowledgment;
    try {
      acknowledgment = await submitTask({ projectId: job.projectId, taskId: next.taskId, runId });
    } catch (error) {
      acknowledgment = { accepted: null, error: error instanceof Error ? error.message : String(error) };
    }
    if (acknowledgment?.accepted === true) {
      await mutateTile(jobId, next.tileId, (current) => current.currentRunId === runId && current.status === "submission-pending"
        ? { status: "waiting", error: null } : null);
    } else if (acknowledgment?.deferred === true) {
      await mutateTile(jobId, next.tileId, (current) => current.currentRunId === runId && current.status === "submission-pending"
        ? { status: "ready", currentRunId: null, deliveryId: null, error: null } : null);
      await mutateJob(jobId, (current) => current.activeTileId === next.tileId
        ? { status: "paused", activeTileId: null } : null);
    } else if (acknowledgment?.accepted === false) {
      await markFailed(jobId, next.tileId, runId, acknowledgment.error || "任务提交被 Core 拒绝。");
      job = await store.getRefinementJob(jobId);
      if (job.status !== "paused") return scheduleNext(jobId);
    } else {
      await mutateTile(jobId, next.tileId, (current) => current.currentRunId === runId
        && current.status === "submission-pending"
        ? { status: "submission-unknown", error: acknowledgment?.error || "任务提交回执未知，请核对 Core 画布。" } : null);
      await mutateJob(jobId, (current) => current.activeTileId === next.tileId
        ? { status: "submission-unknown" } : null);
    }
    return store.getRefinementJob(jobId);
  }

  function classifyTileFailure(errorMessage) {
    const cls = globalThis.__jsbFailureClassifierPolicy?.classifyFailure;
    if (typeof cls === "function") {
      return cls("", errorMessage).category;
    }
    const text = String(errorMessage || "").toLowerCase();
    if (/429|rate.?limit|timeout|network|offline|page.?not.?ready|selector|tab.?closed|限流|超时/.test(text)) {
      return "auto_backoff";
    }
    return "manual_pause";
  }

  async function markFailed(jobId, tileId, runId, errorMessage) {
    let changed = false;
    const errorCategory = classifyTileFailure(errorMessage);
    await mutateTile(jobId, tileId, (current) => {
      changed = false;
      if (current.currentRunId !== runId || current.status === "completed" || current.status === "failed") return null;
      changed = true;
      const startedAt = Number(current.startedAt);
      const lastDurationMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, now() - startedAt) : null;
      return {
        status: "failed",
        error: errorMessage || "精修任务失败。",
        errorCategory,
        ...(lastDurationMs !== null ? { lastDurationMs } : {})
      };
    });
    if (!changed) return;
    await mutateJob(jobId, (current) => current.activeTileId === tileId
      ? { activeTileId: null, status: current.status === "paused" ? "paused" : "running" } : null);
  }

  async function setRunning(jobId) {
    return mutateJob(jobId, (current) => ["ready", "paused", "failed", "submission-unknown"].includes(current.status)
      ? { status: "running" } : null);
  }

  async function start(jobId) {
    return withJobLock(jobId, async () => {
      let job = await store.getRefinementJob(jobId);
      if (!job) throw new RangeError("找不到精修作业。");
      if (job.status === "preparing") job = await prepare(jobId);
      if (job.status === "ready") await setRunning(jobId);
      return scheduleNext(jobId);
    });
  }

  async function queryRun(job, tile) {
    const response = await queryTaskRun({ projectId: job.projectId, taskId: tile.taskId, runId: tile.currentRunId });
    const status = typeof response === "string" ? response : response?.status;
    return RUN_STATUSES.has(status) ? status : "unknown";
  }

  async function reconcileRun(jobId, tile, { allowNext }) {
    let job = await store.getRefinementJob(jobId);
    const current = await store.getRefinementTile(jobId, tile.tileId);
    if (!current?.currentRunId || current.currentRunId !== tile.currentRunId) return store.getRefinementJob(jobId);
    let status = "unknown";
    try { status = await queryRun(job, current); } catch { status = "unknown"; }
    if (status === "unknown") {
      await mutateTile(jobId, current.tileId, (latest) => latest.currentRunId === current.currentRunId
        ? { status: "submission-unknown", error: "Core 尚未确认此运行，请人工核对后再继续。" } : null);
      await mutateJob(jobId, (latest) => latest.activeTileId === current.tileId
        ? { status: "paused" } : null);
      return store.getRefinementJob(jobId);
    }
    if (status === "queued" || status === "running") {
      await mutateTile(jobId, current.tileId, (latest) => latest.currentRunId === current.currentRunId
        && ACTIVE_TILE_STATUSES.has(latest.status)
        ? { status: status === "queued" ? "waiting" : "running", error: null } : null);
      await mutateJob(jobId, (latest) => latest.activeTileId === current.tileId && latest.status !== "paused"
        ? { status: "running" } : null);
      return store.getRefinementJob(jobId);
    }
    if (status === "failed") {
      await markFailed(jobId, current.tileId, current.currentRunId, "Core 确认此精修任务失败。");
      if (allowNext) return scheduleNext(jobId);
      return store.getRefinementJob(jobId);
    }
    const project = await projectRepository.loadProject(job.projectId);
    const task = taskNode(project, current.taskId);
    if (!project || project.id !== job.projectId || task?.lastRunId !== current.currentRunId || task.status !== "completed") {
      await mutateTile(jobId, current.tileId, (latest) => latest.currentRunId === current.currentRunId
        ? { status: "waiting-results", error: "Core 任务已完成，正在等待精确匹配的结果素材。" } : null);
      return store.getRefinementJob(jobId);
    }
    const deliveries = [...new Set(resultNodes(project, current.taskId, current.currentRunId).map((node) => node.deliveryId))];
    if (!deliveries.length) {
      await mutateTile(jobId, current.tileId, (latest) => latest.currentRunId === current.currentRunId
        ? { status: "waiting-results", error: "Core 任务已完成，尚未找到对应结果素材。" } : null);
      return store.getRefinementJob(jobId);
    }
    for (const deliveryId of deliveries) {
      await captureDelivery(jobId, current.tileId, current.currentRunId, deliveryId, { allowNext });
    }
    const latestTile = await store.getRefinementTile(jobId, current.tileId);
    if (latestTile?.status === "completed" && allowNext) return scheduleNext(jobId);
    return store.getRefinementJob(jobId);
  }

  async function resume(jobId) {
    return withJobLock(jobId, async () => {
      let job = await store.getRefinementJob(jobId);
      if (!job) throw new RangeError("找不到精修作业。");
      if (job.status === "preparing") job = await prepare(jobId);
      await setRunning(jobId);
      const tiles = await store.listRefinementTiles(jobId);
      const active = await activeRun(await store.getRefinementJob(jobId), tiles);
      if (active) return reconcileRun(jobId, active, { allowNext: true });
      return scheduleNext(jobId);
    });
  }

  async function pause(jobId) {
    return withJobLock(jobId, async () => {
      return mutateJob(jobId, (current) => ["completed", "failed", "preparing"].includes(current.status)
        ? null : { status: "paused" });
    });
  }

  async function retryTile(jobId, tileId) {
    return withJobLock(jobId, async () => {
      const job = await store.getRefinementJob(jobId);
      if (!job) throw new RangeError("找不到精修作业。");
      const tiles = await store.listRefinementTiles(jobId);
      if (await activeRun(job, tiles)) throw new Error("当前精修任务尚未结束，不能并行重试。");
      const tile = await store.getRefinementTile(jobId, tileId);
      if (!tile || tile.status !== "failed" || !tile.selectedForRun) throw new RangeError("只能重试已选中的失败格。");
      await mutateTile(jobId, tileId, (current) => current.status === "failed" && current.selectedForRun
        ? {
          status: "ready",
          currentRunId: null,
          deliveryId: null,
          history: [...(current.history || []), {
            runId: current.currentRunId,
            status: "failed",
            deliveryId: current.deliveryId || null,
            error: current.error || null,
            finishedAt: current.updatedAt || now()
          }],
          error: null
        } : null);
      await setRunning(jobId);
      return scheduleNext(jobId, tileId);
    });
  }

  async function retryFailedTiles(jobId, { includeManualPaused = false } = {}) {
    return withJobLock(jobId, async () => {
      const job = await store.getRefinementJob(jobId);
      if (!job) throw new RangeError("找不到精修作业。");
      const tiles = await store.listRefinementTiles(jobId);
      if (await activeRun(job, tiles)) throw new Error("当前精修任务尚未结束，不能并行重试。");

      const failedTiles = tiles.filter((tile) => tile?.selectedForRun
        && tile.status === "failed"
        && !(job.kind === "selection" && typeof tile.tileId === "string" && tile.tileId.startsWith("original-")));
      const retriedTileIds = [];
      const skippedManualTileIds = [];

      for (const tile of failedTiles) {
        const category = tile.errorCategory || classifyTileFailure(tile.error);
        if (!includeManualPaused && category === "manual_pause") {
          skippedManualTileIds.push(tile.tileId);
          continue;
        }
        await mutateTile(jobId, tile.tileId, (current) => current.status === "failed" && current.selectedForRun
          ? {
            status: "ready",
            currentRunId: null,
            deliveryId: null,
            history: [...(current.history || []), {
              runId: current.currentRunId,
              status: "failed",
              deliveryId: current.deliveryId || null,
              error: current.error || null,
              errorCategory: current.errorCategory || category,
              finishedAt: current.updatedAt || now()
            }],
            error: null,
            errorCategory: null
          } : null);
        retriedTileIds.push(tile.tileId);
      }

      if (!retriedTileIds.length) {
        return { job, retriedTileIds, skippedManualTileIds };
      }
      await setRunning(jobId);
      const updatedJob = await scheduleNext(jobId, retriedTileIds[0]);
      return { job: updatedJob, retriedTileIds, skippedManualTileIds };
    });
  }

  async function rerunTile(jobId, tileId, { promptOverride } = {}) {
    return withJobLock(jobId, async () => {
      const job = await store.getRefinementJob(jobId);
      if (!job) throw new RangeError("找不到精修作业。");
      if (job.kind === "selection" && typeof tileId === "string" && tileId.startsWith("original-")) {
        throw new RangeError("选区保护区块不能单独重跑。");
      }
      const tiles = await store.listRefinementTiles(jobId);
      if (await activeRun(job, tiles)) throw new Error("当前精修任务尚未结束，不能并行重跑。");
      const tile = await store.getRefinementTile(jobId, tileId);
      if (!tile || !tile.selectedForRun || !["completed", "failed"].includes(tile.status)) {
        throw new RangeError("只能重跑已选中的已完成或失败区块。");
      }
      const trimmedPrompt = typeof promptOverride === "string" && promptOverride.trim()
        ? promptOverride.trim()
        : null;
      await mutateTile(jobId, tileId, (current) => (current.selectedForRun && ["completed", "failed"].includes(current.status))
        ? {
          status: "ready",
          currentRunId: null,
          deliveryId: null,
          promptOverride: trimmedPrompt ?? current.promptOverride ?? null,
          history: [...(current.history || []), {
            runId: current.currentRunId || null,
            status: current.status,
            deliveryId: current.deliveryId || null,
            error: current.error || null,
            finishedAt: current.updatedAt || now()
          }],
          error: null
        } : null);
      await setRunning(jobId);
      return scheduleNext(jobId, tileId);
    });
  }

  async function appendCandidate(jobId, tileId, runId, node, blob, fingerprint) {
    const tile = await store.getRefinementTile(jobId, tileId);
    if (!tile || tile.currentRunId !== runId || (tile.candidates || []).some((candidate) => sameCandidate(candidate, node, runId))) return null;
    const assetId = newId("candidate");
    const metadata = { assetId, jobId, role: "candidate", ...fingerprint };
    await store.saveRefinementAsset(metadata, new Blob([blob], { type: blob.type }));
    let savedCandidate = null;
    await mutateTile(jobId, tileId, (current) => {
      if (current.currentRunId !== runId || (current.candidates || []).some((candidate) => sameCandidate(candidate, node, runId))) return null;
      savedCandidate = {
        assetId,
        coreAssetId: node.assetId,
        resultId: node.id,
        taskId: node.taskId,
        runId,
        deliveryId: node.deliveryId,
        sha256: fingerprint.sha256,
        size: fingerprint.size,
        mimeType: fingerprint.mimeType,
        createdAt: now()
      };
      return { candidates: [...(current.candidates || []), savedCandidate] };
    });
    return savedCandidate;
  }

  async function captureDelivery(jobId, tileId, runId, deliveryId, { allowNext = true } = {}) {
    if (typeof deliveryId !== "string" || !deliveryId) return { status: "ignored" };
    const job = await store.getRefinementJob(jobId);
    const tile = await store.getRefinementTile(jobId, tileId);
    if (!job || !tile || tile.currentRunId !== runId) return { status: "ignored" };
    const project = await projectRepository.loadProject(job.projectId);
    const task = taskNode(project, tile.taskId);
    if (!project || project.id !== job.projectId || task?.lastRunId !== runId || task.status !== "completed") {
      return { status: "ignored", reason: "core-run-mismatch" };
    }
    const nodes = resultNodes(project, tile.taskId, runId, deliveryId);
    if (!nodes.length) {
      await mutateTile(jobId, tileId, (current) => current.currentRunId === runId && current.status !== "completed"
        ? { status: "waiting-results", deliveryId, error: "尚未找到此回执对应的结果素材。" } : null);
      return { status: "waiting-results" };
    }
    const preparedCandidates = [];
    for (const node of nodes) {
      const current = await store.getRefinementTile(jobId, tileId);
      if (current?.currentRunId === runId && (current.candidates || []).some((candidate) => sameCandidate(candidate, node, runId))) continue;
      let blob;
      try { blob = await projectRepository.loadAsset(node.assetId); } catch { blob = null; }
      if (!imageBlob(blob)) {
        await mutateTile(jobId, tileId, (latest) => latest.currentRunId === runId && latest.status !== "completed"
          ? { status: "waiting-results", deliveryId, error: "Core 结果图片暂时无法读取。" } : null);
        return { status: "waiting-results" };
      }
      const frozen = new Blob([blob], { type: blob.type });
      const fingerprint = normalizeFingerprint(await fingerprintBlob(frozen), frozen);
      preparedCandidates.push({ node, blob: frozen, fingerprint });
    }
    for (const candidate of preparedCandidates) {
      await appendCandidate(jobId, tileId, runId, candidate.node, candidate.blob, candidate.fingerprint);
    }
    let completed = false;
    await mutateTile(jobId, tileId, (current) => {
      completed = false;
      if (current.currentRunId !== runId) return null;
      completed = true;
      const startedAt = Number(current.startedAt);
      const lastDurationMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, now() - startedAt) : null;
      return {
        status: "completed",
        deliveryId,
        error: null,
        errorCategory: null,
        ...(lastDurationMs !== null ? { lastDurationMs } : {})
      };
    });
    if (!completed) return { status: "ignored", reason: "stale-run" };
    await mutateJob(jobId, (current) => current.activeTileId === tileId
      ? { activeTileId: null, status: current.status === "paused" ? "paused" : "running" } : null);
    const currentJob = await store.getRefinementJob(jobId);
    if (allowNext && currentJob.status !== "paused") await scheduleNext(jobId);
    return { status: "completed", candidateCount: preparedCandidates.length };
  }

  async function handleTaskEvent(event = {}) {
    if (!TASK_EVENT_TYPES.has(event.type) || event.persisted !== true
      || typeof event.projectId !== "string" || typeof event.taskId !== "string" || typeof event.runId !== "string") {
      return { status: "ignored", reason: "not-a-persisted-task-event" };
    }
    const jobs = await store.listRefinementJobs();
    for (const job of jobs) {
      if (job.projectId !== event.projectId) continue;
      const tile = (await store.listRefinementTiles(job.jobId)).find((entry) => entry.taskId === event.taskId
        && entry.currentRunId === event.runId);
      if (!tile) continue;
      return withJobLock(job.jobId, async () => {
        const latestJob = await store.getRefinementJob(job.jobId);
        const latestTile = await store.getRefinementTile(job.jobId, tile.tileId);
        if (latestJob?.projectId !== event.projectId || latestTile?.taskId !== event.taskId
          || latestTile.currentRunId !== event.runId) return { status: "ignored", reason: "unmatched-task-run" };
        const project = await projectRepository.loadProject(event.projectId);
        const task = taskNode(project, event.taskId);
        if (!project || project.id !== event.projectId || task?.lastRunId !== event.runId) {
          return { status: "ignored", reason: "core-run-mismatch" };
        }
        if (event.type === "TASK_ERROR" || (event.type === "TASK_STATUS" && event.status === "failed")) {
          if (task.status !== "failed") return { status: "ignored", reason: "core-task-not-failed" };
          await markFailed(job.jobId, tile.tileId, event.runId, event.error || task.statusDetail || "Core 任务失败。");
          const afterFailure = await store.getRefinementJob(job.jobId);
          if (afterFailure.status !== "paused") await scheduleNext(job.jobId);
          return { status: "failed" };
        }
        if (event.type === "TASK_RESULT") {
          if (task.status !== "completed" || typeof event.deliveryId !== "string" || !event.deliveryId) {
            return { status: "ignored", reason: "missing-result-identity" };
          }
          return captureDelivery(job.jobId, tile.tileId, event.runId, event.deliveryId);
        }
        if (event.status === "completed") {
          if (task.status !== "completed") return { status: "ignored", reason: "core-task-not-completed" };
          const deliveries = typeof event.deliveryId === "string" && event.deliveryId
            ? [event.deliveryId]
            : [...new Set(resultNodes(project, event.taskId, event.runId).map((node) => node.deliveryId))];
          if (!deliveries.length) {
            await mutateTile(job.jobId, tile.tileId, (current) => current.currentRunId === event.runId
              ? { status: "waiting-results", error: "Core 任务已完成，尚未找到对应结果素材。" } : null);
            return { status: "waiting-results" };
          }
          let result = { status: "completed", candidateCount: 0 };
          for (const deliveryId of deliveries) result = await captureDelivery(job.jobId, tile.tileId, event.runId, deliveryId);
          return result;
        }
        if (["queued", "running", "generating", "processing", "sending"].includes(event.status)) {
          const nextStatus = ["running", "generating", "processing", "sending"].includes(event.status) ? "running" : "waiting";
          await mutateTile(job.jobId, tile.tileId, (current) => current.currentRunId === event.runId
            && !["completed", "failed"].includes(current.status)
            ? { status: nextStatus, error: null } : null);
          await mutateJob(job.jobId, (current) => current.activeTileId === tile.tileId && current.status === "submission-unknown"
            ? { status: "running" } : null);
          return { status: nextStatus };
        }
        return { status: "ignored", reason: "unsupported-task-status" };
      });
    }
    return { status: "ignored", reason: "unmatched-task-run" };
  }

  async function selectCandidate(jobId, tileId, assetId) {
    return withJobLock(jobId, async () => {
      const tile = await store.getRefinementTile(jobId, tileId);
      if (!tile || !(tile.candidates || []).some((candidate) => candidate.assetId === assetId)) {
        throw new RangeError("所选候选不属于此精修格。");
      }
      if (tile.selection?.candidateAssetId === assetId) return tile;
      let changed = false;
      await mutateTile(jobId, tileId, (current) => {
        changed = false;
        if (!(current.candidates || []).some((candidate) => candidate.assetId === assetId)) throw new RangeError("所选候选不属于此精修格。");
        if (current.selection?.candidateAssetId === assetId) return null;
        changed = true;
        return { selection: { ...(current.selection || {}), candidateAssetId: assetId, keepOriginal: current.selection?.keepOriginal === true } };
      });
      if (changed) {
        await mutateJob(jobId, (current) => ({ selectionRevision: current.selectionRevision + 1 }));
      }
      return store.getRefinementTile(jobId, tileId);
    });
  }

  async function keepOriginal(jobId, tileId, enabled) {
    if (typeof enabled !== "boolean") throw new TypeError("原图保留选项必须是布尔值。");
    return withJobLock(jobId, async () => {
      const tile = await store.getRefinementTile(jobId, tileId);
      if (!tile) throw new RangeError("找不到精修切片。");
      if ((tile.selection?.keepOriginal === true) === enabled) return tile;
      let changed = false;
      await mutateTile(jobId, tileId, (current) => {
        changed = false;
        if ((current.selection?.keepOriginal === true) === enabled) return null;
        changed = true;
        return { selection: { ...(current.selection || {}), candidateAssetId: current.selection?.candidateAssetId || null, keepOriginal: enabled } };
      });
      if (changed) await mutateJob(jobId, (current) => ({ selectionRevision: current.selectionRevision + 1 }));
      return store.getRefinementTile(jobId, tileId);
    });
  }

  async function restore() {
    const jobs = await store.listRefinementJobs();
    const restored = [];
    for (const job of jobs) {
      const result = await withJobLock(job.jobId, async () => {
        let currentJob = await store.getRefinementJob(job.jobId);
        if (["running", "submission-unknown"].includes(currentJob.status)) {
          currentJob = await mutateJob(job.jobId, (current) => ["running", "submission-unknown"].includes(current.status)
            ? { status: "paused" } : null);
        }
        const tiles = await store.listRefinementTiles(job.jobId);
        const active = await activeRun(currentJob, tiles);
        if (!active) return { jobId: job.jobId, status: currentJob.status };
        if (!["paused", "completed", "failed", "preparing"].includes(currentJob.status)) {
          currentJob = await mutateJob(job.jobId, (current) => !["paused", "completed", "failed", "preparing"].includes(current.status)
            ? { status: "paused" } : null);
        }
        const updatedJob = await reconcileRun(job.jobId, active, { allowNext: false });
        const updatedTile = await store.getRefinementTile(job.jobId, active.tileId);
        if (updatedTile.status === "submission-unknown") {
          return { jobId: job.jobId, status: "submission-unknown", message: "运行状态未知，请人工核对 Core 画布后再继续。" };
        }
        return { jobId: job.jobId, status: updatedTile.status, jobStatus: updatedJob.status };
      });
      restored.push(result);
    }
    return restored;
  }

  return Object.freeze({
    createJob,
    createSelectionJob,
    resumePreparation,
    start,
    resume,
    pause,
    retryTile,
    retryFailedTiles,
    rerunTile,
    handleTaskEvent,
    selectCandidate,
    keepOriginal,
    restore
  });
}
