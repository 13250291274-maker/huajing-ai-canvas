import { createBatchPlan } from "../domain/batchPlanner.mjs";
import { createWorkflowTemplate, normalizeWorkflowReferenceInputs } from "../domain/workflowTemplate.mjs";
import { createWorkflowTemplateService } from "./workflowTemplateService.mjs";
import { createWorkflowRunService } from "./workflowRunService.mjs";

const TASK_EVENT_TYPES = new Set(["TASK_STATUS", "TASK_ERROR", "TASK_RESULT"]);
const BACKUP_RESTORE_ORIGIN = "huajing-workbench-backup/v1";

function assertDependencies({ storage, projectRepository, batchCreateService, sendMessage }) {
  if (!storage?.batchReader || !storage?.templateStore || !storage?.workflowStore) {
    throw new TypeError("工作流协调器需要工作台批次、模板和运行存储。");
  }
  if (typeof storage.queryTaskRun !== "function" && typeof storage.recoverTaskSubmission !== "function") {
    throw new TypeError("工作流协调器需要任务运行查询 RPC。");
  }
  if (typeof projectRepository?.loadProject !== "function" || typeof projectRepository?.loadAsset !== "function") {
    throw new TypeError("工作流协调器需要本地画布与素材读取服务。");
  }
  if (typeof batchCreateService?.createBatch !== "function"
    || typeof batchCreateService?.recoverCreate !== "function"
    || typeof batchCreateService?.recoverCreateByOperationKey !== "function"
    || typeof batchCreateService?.getCommand !== "function"
    || typeof batchCreateService?.listBatches !== "function") {
    throw new TypeError("工作流协调器需要批次创建与恢复服务。");
  }
  if (typeof sendMessage !== "function") throw new TypeError("后台任务通信尚未准备好。");
}

function planForStep(step, variables, referenceAssetIds = []) {
  const hasRatioVariable = variables.some(({ name }) => name === "比例");
  const planVariables = hasRatioVariable || step.aspectRatio === "auto"
    ? variables
    : [...variables, { name: "比例", values: [step.aspectRatio] }];
  const plan = createBatchPlan({
    promptTemplate: step.promptTemplate,
    variables: planVariables,
    mode: step.mode,
    repeatCount: step.repeatCount,
    maxItems: step.maxItems,
    referenceAssetIds,
    availableReferenceAssetIds: referenceAssetIds
  });
  return plan.valid
    ? { ...plan, items: plan.items.map((item) => ({ ...item, transparentBackground: step.transparentBackground })) }
    : plan;
}

function defaultOperationKey(template, projectName, uuid) {
  const intentId = uuid();
  if (typeof intentId !== "string" || !intentId.trim()) throw new Error("无法分配工作流启动编号。");
  return `workflow-start:${JSON.stringify([template.templateId, template.revision, projectName, intentId])}`;
}

function readStartMetadata(command, batch) {
  const metadata = command?.payload?.workflowMetadata;
  if (!command || command.batchId !== batch.batchId || command.planHash !== batch.planHash
    || command.payload?.batchId !== batch.batchId || metadata?.schemaVersion !== 1
    || typeof metadata.projectName !== "string" || !metadata.projectName.trim()
    || metadata.projectName !== batch.projectName) {
    throw new Error("批次缺少有效的工作流启动快照，不能安全恢复。");
  }
  return {
    template: createWorkflowTemplate(metadata.templateSnapshot),
    projectName: metadata.projectName,
    referenceSnapshot: metadata.referenceSnapshot
  };
}

function favoriteReferenceKey(favoriteId) {
  return `favorite:${favoriteId}`;
}

function combineReferenceInputs(fixed, runtime) {
  const duplicate = new Set(fixed.map(({ favoriteId }) => favoriteId));
  if (runtime.some(({ favoriteId }) => duplicate.has(favoriteId))) {
    throw new RangeError("同一收藏不能同时作为模板固定和本次运行参考图。");
  }
  return [...fixed, ...runtime];
}

export function createWorkflowCoordinator({
  storage,
  projectRepository,
  batchCreateService,
  collectionService,
  sendMessage,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = Date.now
} = {}) {
  assertDependencies({ storage, projectRepository, batchCreateService, sendMessage });
  const templateService = createWorkflowTemplateService({ store: storage.templateStore });

  async function submitTask({ projectId, taskId, runId }) {
    const response = await sendMessage({ type: "RUN_TASK", projectId, taskId, runId });
    if (response?.accepted === true) return { accepted: true };
    if (response?.accepted === false) return { accepted: false, error: response.error };
    return { accepted: null, error: response?.error };
  }

  async function queryTaskRun({ projectId, taskId, runId }) {
    const query = storage.recoverTaskSubmission || storage.queryTaskRun;
    return query({ projectId, taskId, runId });
  }

  async function createStageBatch({ plan, projectName, sourceProjectId, referenceNodes, operationKey }) {
    return batchCreateService.createBatch({
      plan,
      projectName,
      sourceProjectId,
      referenceNodes,
      operationKey
    });
  }

  async function recoverStageBatch({ operationKey, batchId } = {}) {
    if (typeof operationKey === "string" && operationKey.trim()) {
      return batchCreateService.recoverCreateByOperationKey(operationKey);
    }
    if (typeof batchId === "string" && batchId.trim()) return batchCreateService.recoverCreate(batchId);
    return null;
  }

  const workflowRunService = createWorkflowRunService({
    workbenchDb: storage.batchReader,
    workflowStore: storage.workflowStore,
    projectRepository,
    createStageBatch,
    recoverStageBatch,
    submitTask,
    recoverTaskSubmission: queryTaskRun,
    uuid,
    now
  });

  async function resolveReferenceSnapshot(template, runtimeReferenceInputs) {
    const fixed = normalizeWorkflowReferenceInputs(template.referenceInputs ?? []);
    const runtime = normalizeWorkflowReferenceInputs(runtimeReferenceInputs ?? []);
    const all = combineReferenceInputs(fixed, runtime);
    if (all.length > 0 && typeof collectionService?.loadOriginalWithFingerprint !== "function") {
      throw new TypeError("工作流收藏参考图读取服务尚未准备好。");
    }
    for (const reference of all) {
      const loaded = await collectionService.loadOriginalWithFingerprint({
        origin: "favorite",
        id: reference.favoriteId,
        sha256: reference.sha256
      });
      const blob = loaded?.blob;
      const fingerprint = loaded?.fingerprint;
      if (!blob || !Number.isSafeInteger(blob.size) || blob.size <= 0
        || typeof blob.arrayBuffer !== "function" || typeof blob.type !== "string" || !blob.type.toLowerCase().startsWith("image/")
        || fingerprint?.sha256 !== reference.sha256 || fingerprint.size !== blob.size || fingerprint.mimeType !== blob.type) {
        throw new Error(`收藏“${reference.name || reference.favoriteId}”的原图摘要与模板快照不匹配。`);
      }
    }
    return {
      referenceSnapshot: { fixed, runtime },
      favoriteInputs: all,
      referenceAssetIds: all.map(({ favoriteId }) => favoriteReferenceKey(favoriteId))
    };
  }

  async function previewByTemplate({ templateId, revision, variables, runtimeReferenceInputs } = {}) {
    const template = revision === undefined
      ? await templateService.get(templateId)
      : await templateService.getRevision(templateId, revision);
    if (!template) return { status: "missing-template", templateId, revision };
    const runTemplate = variables === undefined
      ? template
      : createWorkflowTemplate({ ...template, variables });
    const references = await resolveReferenceSnapshot(runTemplate, runtimeReferenceInputs);
    const plan = planForStep(runTemplate.steps[0], runTemplate.variables, references.referenceAssetIds);
    if (!plan.valid) return { status: "invalid-plan", templateSnapshot: runTemplate, plan, referenceSnapshot: references.referenceSnapshot };
    return {
      status: "ready",
      templateSnapshot: runTemplate,
      plan,
      referenceSnapshot: references.referenceSnapshot,
      favoriteInputs: references.favoriteInputs
    };
  }

  async function startByTemplate({ templateId, revision, variables, runtimeReferenceInputs, projectName, operationKey } = {}) {
    const preview = await previewByTemplate({ templateId, revision, variables, runtimeReferenceInputs });
    if (preview.status !== "ready") return { ...preview, ...(operationKey ? { operationKey } : {}) };
    const runTemplate = preview.templateSnapshot;
    const normalizedProjectName = typeof projectName === "string" && projectName.trim()
      ? projectName.trim()
      : runTemplate.name;
    const plan = preview.plan;
    const stableOperationKey = operationKey ?? defaultOperationKey(runTemplate, normalizedProjectName, uuid);

    const batch = await batchCreateService.createBatch({
      plan,
      projectName: normalizedProjectName,
      referenceNodes: [],
      favoriteInputs: preview.favoriteInputs,
      operationKey: stableOperationKey,
      workflowMetadata: {
        schemaVersion: 1,
        projectName: normalizedProjectName,
        templateSnapshot: runTemplate,
        referenceSnapshot: preview.referenceSnapshot
      }
    });
    if (batch?.status !== "created") return { ...batch, operationKey: stableOperationKey };

    return startCreatedBatch(batch, stableOperationKey);
  }

  async function ensureWorkflowForBatch(batch) {
    const existingRun = (await workflowRunService.listRuns()).find(({ upstreamBatchId }) => upstreamBatchId === batch.batchId);
    if (existingRun) {
      return batch.restorePaused === true
        ? workflowRunService.pauseForRestore(existingRun.workflowId, BACKUP_RESTORE_ORIGIN)
        : existingRun;
    }
    const command = await batchCreateService.getCommand(batch.commandId);
    const saved = readStartMetadata(command, batch);
    return workflowRunService.createRun({
      template: saved.template,
      upstreamBatchId: batch.batchId,
      projectName: saved.projectName,
      referenceSnapshot: saved.referenceSnapshot,
      paused: batch.restorePaused === true,
      restorePaused: batch.restorePaused === true,
      ...(batch.restorePaused === true ? { restoreOrigin: BACKUP_RESTORE_ORIGIN } : {})
    });
  }

  async function startCreatedBatch(batch, operationKey) {
    const storedBatch = await storage.batchReader.getBatch(batch.batchId);
    if (!storedBatch || storedBatch.status !== "created") {
      return { status: "creation-unknown", ...(operationKey ? { operationKey } : {}), batchId: batch.batchId };
    }
    const workflow = await ensureWorkflowForBatch(storedBatch);
    if (workflow.paused) return { status: "paused", ...(operationKey ? { operationKey } : {}), batch: storedBatch, workflow };
    const started = await workflowRunService.start(workflow.workflowId);
    return { status: "started", ...(operationKey ? { operationKey } : {}), batch: storedBatch, workflow: started };
  }

  async function startBatch(batchId) {
    if (typeof batchId !== "string" || !batchId.trim()) throw new RangeError("批次编号无效。");
    const normalizedBatchId = batchId.trim();
    const batch = await storage.batchReader.getBatch(normalizedBatchId);
    if (!batch || batch.batchId !== normalizedBatchId) throw new RangeError("找不到已创建的批次。");
    if (batch.status !== "created" || typeof batch.projectId !== "string" || !batch.projectId) {
      throw new RangeError("批次创建状态尚未确认。");
    }

    let workflow = (await workflowRunService.listRuns()).find(({ upstreamBatchId }) => upstreamBatchId === normalizedBatchId);
    if (!workflow) {
      const batchItems = await storage.batchReader.listBatchItems(normalizedBatchId);
      if (!Array.isArray(batchItems) || batchItems.length === 0 || batchItems.length > 1000) {
        throw new RangeError("已创建批次缺少有效的持久任务项。");
      }
      const orderedItems = [...batchItems].sort((left, right) => Number(left.ordinal) - Number(right.ordinal));
      if ((Number.isSafeInteger(batch.itemCount) && batch.itemCount !== orderedItems.length)
        || orderedItems.some((item, index) => item.batchId !== normalizedBatchId
          || item.projectId !== batch.projectId
          || item.status !== "created"
          || item.runState !== "not_started"
          || item.ordinal !== index + 1
          || typeof item.prompt !== "string"
          || !item.prompt.trim())) {
        throw new RangeError("批次任务项不完整或已经开始运行。");
      }

      const template = createWorkflowTemplate({
        templateId: `batch-${normalizedBatchId}`,
        name: typeof batch.projectName === "string" && batch.projectName.trim() ? batch.projectName.trim() : normalizedBatchId,
        revision: 1,
        variables: [{ name: "批次提示词", values: orderedItems.map(({ prompt }) => prompt) }],
        steps: [{
          stepId: "batch",
          name: "批次任务",
          promptTemplate: "{{批次提示词}}",
          mode: "pair",
          repeatCount: 1,
          maxItems: orderedItems.length,
          aspectRatio: "auto",
          transparentBackground: false
        }],
        bindings: [],
        source: {}
      });
      try {
        workflow = await workflowRunService.createRun({
          template,
          upstreamBatchId: normalizedBatchId,
          projectName: template.name
        });
      } catch (error) {
        workflow = (await workflowRunService.listRuns()).find(({ upstreamBatchId }) => upstreamBatchId === normalizedBatchId);
        if (!workflow) throw error;
      }
    }

    const started = await workflowRunService.start(workflow.workflowId);
    if (!started) throw new Error("批次工作流运行记录已丢失。");
    return { status: "started", batch, workflow: started };
  }

  async function recoverStartByTemplate(operationKey) {
    if (typeof operationKey !== "string" || !operationKey.trim()) throw new RangeError("工作流启动编号无效。");
    const recovered = await batchCreateService.recoverCreateByOperationKey(operationKey);
    if (recovered?.status !== "created") return { ...(recovered || { status: "missing-command" }), operationKey };
    const batch = await storage.batchReader.getBatch(recovered.batchId);
    if (!batch || batch.status !== "created") return { status: "creation-unknown", operationKey, batchId: recovered.batchId };
    return startCreatedBatch(batch, operationKey);
  }

  async function handleTaskEvent(event = {}) {
    if (!TASK_EVENT_TYPES.has(event.type) || event.persisted !== true
      || typeof event.projectId !== "string" || typeof event.taskId !== "string" || typeof event.runId !== "string") {
      return { status: "ignored", reason: "not-a-persisted-task-event" };
    }
    const runs = await workflowRunService.listRuns();
    const targets = runs.filter((run) => (run.upstreamProjectId === event.projectId
      && run.items.some((item) => item.taskId === event.taskId && item.stage1RunId === event.runId))
      || run.items.some((item) => item.downstream.projectId === event.projectId
        && (item.downstream.items || []).some((child) => child.taskId === event.taskId && child.runId === event.runId)));
    if (targets.length === 0) return { status: "ignored", reason: "unmatched-task-run" };
    const results = [];
    for (const run of targets) results.push(await workflowRunService.handleTaskUpdate(run.workflowId, event));
    return results.length === 1 ? results[0] : { status: "routed", results };
  }

  async function restore() {
    const restored = await workflowRunService.restore();
    const runs = Array.isArray(restored) ? [...restored] : [];
    const linkedBatchIds = new Set(runs.map(({ upstreamBatchId }) => upstreamBatchId));
    const batches = await batchCreateService.listBatches(100);
    for (const batch of batches) {
      if (batch.status !== "created" || linkedBatchIds.has(batch.batchId)) continue;
      const command = await batchCreateService.getCommand(batch.commandId);
      if (command?.payload?.workflowMetadata?.schemaVersion !== 1) continue;
      const storedBatch = await storage.batchReader.getBatch(batch.batchId);
      if (!storedBatch || storedBatch.status !== "created") continue;
      const workflow = await ensureWorkflowForBatch(storedBatch);
      if (storedBatch.restorePaused === true) {
        runs.push(workflow);
      } else {
        runs.push(await workflowRunService.start(workflow.workflowId));
      }
      linkedBatchIds.add(batch.batchId);
    }
    return runs;
  }

  return Object.freeze({
    templateService,
    workflowRunService,
    previewByTemplate,
    startByTemplate,
    startBatch,
    restore,
    recover: (workflowId, itemId) => workflowRunService.recover(workflowId, itemId),
    recoverCreateByOperationKey: (operationKey) => batchCreateService.recoverCreateByOperationKey(operationKey),
    recoverStartByTemplate,
    handleTaskEvent
  });
}
