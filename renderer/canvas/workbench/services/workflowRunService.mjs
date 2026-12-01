import { createBatchPlan } from "../domain/batchPlanner.mjs";
import { createWorkflowTemplate, normalizeWorkflowReferenceInputs } from "../domain/workflowTemplate.mjs";

const MAX_WORKFLOW_ITEMS = 1000;

function clone(value) {
  return structuredClone(value);
}

function normalizeReferenceSnapshot(value, template) {
  const templateInputs = normalizeWorkflowReferenceInputs(template.referenceInputs ?? []);
  const fixed = normalizeWorkflowReferenceInputs(value?.fixed ?? templateInputs);
  const runtime = normalizeWorkflowReferenceInputs(value?.runtime ?? []);
  if (JSON.stringify(fixed) !== JSON.stringify(templateInputs)) {
    throw new RangeError("工作流运行快照与模板固定收藏参考图不匹配。");
  }
  return { fixed, runtime };
}

function assertDependencies({ workbenchDb, workflowStore, projectRepository, createStageBatch, recoverStageBatch, submitTask }) {
  const requiredMethods = ["getBatch", "listBatchItems"];
  if (!workbenchDb || requiredMethods.some((method) => typeof workbenchDb[method] !== "function")) {
    throw new TypeError("工作流需要批次读取服务。");
  }
  if (!workflowStore || ["createRun", "getRun", "listRuns", "updateRun"].some((method) => typeof workflowStore[method] !== "function")) {
    throw new TypeError("工作流需要持久运行记录服务。");
  }
  if (typeof projectRepository?.loadProject !== "function" || typeof projectRepository?.loadAsset !== "function") {
    throw new TypeError("工作流需要本地画布与素材读取服务。");
  }
  if (typeof createStageBatch !== "function" || typeof recoverStageBatch !== "function" || typeof submitTask !== "function") {
    throw new TypeError("工作流需要批次创建、恢复和原调度服务。");
  }
}

function replaceItem(run, itemId, updater) {
  let replaced = false;
  const items = run.items.map((item) => {
    if (item.itemId !== itemId) return item;
    replaced = true;
    return updater(item);
  });
  return replaced ? { ...run, items } : run;
}

function imageResults(project, taskId, runId) {
  const unique = new Set();
  return (project?.graph?.nodes || []).filter((node) => {
    if (node?.kind !== "result" || node.taskId !== taskId || node.runId !== runId
      || typeof node.assetId !== "string" || !node.assetId || unique.has(node.assetId)) return false;
    unique.add(node.assetId);
    return true;
  });
}

function referenceNode(node) {
  return {
    ...(typeof node.id === "string" ? { id: node.id } : {}),
    assetId: node.assetId,
    ...(typeof node.title === "string" ? { title: node.title } : {}),
    mimeType: node.mimeType,
    kind: "result"
  };
}

async function isReadableImageBlob(blob) {
  if (!(blob
    && Number.isFinite(blob.size)
    && blob.size > 0
    && typeof blob.slice === "function"
    && typeof blob.type === "string"
    && blob.type.toLowerCase().startsWith("image/"))) return false;
  try {
    const bytes = await blob.slice(0, 1).arrayBuffer();
    return bytes instanceof ArrayBuffer ? bytes.byteLength > 0 : ArrayBuffer.isView(bytes) && bytes.byteLength > 0;
  } catch {
    return false;
  }
}

function operationKey(workflowId, itemId, runId, assetIds) {
  return `workflow:${JSON.stringify([workflowId, itemId, runId, assetIds])}`;
}

function planForStep(step, variables, assetIds) {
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
    referenceAssetIds: assetIds,
    availableReferenceAssetIds: assetIds
  });
  return plan.valid
    ? { ...plan, items: plan.items.map((item) => ({ ...item, transparentBackground: step.transparentBackground })) }
    : plan;
}

function publicResult(status, extra = {}) {
  return { status, ...extra };
}

function downstreamLocked(status) {
  return ["creating", "creation-unknown", "created", "running", "completed", "failed", "cancelled", "rejected"].includes(status);
}

function itemCompleted(run, item) {
  if (run.templateSnapshot.steps.length === 1) {
    return item.stage1State === "completed" && item.downstream.status === "completed";
  }
  const children = item.downstream.items || [];
  return item.stage1State === "completed"
    && item.downstream.status === "completed"
    && children.length > 0
    && children.every(({ executionState }) => executionState === "completed");
}

function summarizeRun(run) {
  const items = Array.isArray(run.items) ? run.items : [];
  let completed = 0;
  let failed = 0;
  let unknown = 0;
  let attention = 0;
  let active = 0;
  for (const item of items) {
    if (itemCompleted(run, item)) {
      completed += 1;
      continue;
    }
    const children = item.downstream.items || [];
    if (item.stage1State === "submission-unknown"
      || ["creating", "creation-unknown"].includes(item.downstream.status)
      || children.some(({ submitState }) => submitState === "submission-unknown" || submitState === "submitting")) {
      unknown += 1;
      continue;
    }
    if (item.stage1State === "failed" || ["dependency-failed", "failed", "rejected", "cancelled"].includes(item.downstream.status)
      || children.some(({ submitState, executionState }) => submitState === "failed" || ["failed", "cancelled"].includes(executionState))) {
      failed += 1;
      continue;
    }
    if (["awaiting-selection", "awaiting-branch-confirmation", "waiting-results", "waiting-assets", "invalid-plan"].includes(item.downstream.status)
      || children.some(({ executionState }) => ["waiting-results", "waiting-assets"].includes(executionState))) {
      attention += 1;
      continue;
    }
    if (["submitting", "queued", "running"].includes(item.stage1State)
      || ["ready", "creating", "created", "running"].includes(item.downstream.status)
      || children.some(({ submitState, executionState }) => submitState === "queued" || executionState === "running")) active += 1;
  }
  const state = run.paused ? "paused"
    : items.length > 0 && completed === items.length ? "completed"
      : unknown > 0 ? "submission-unknown"
        : failed > 0 ? "failed"
          : attention > 0 ? "needs-attention"
            : active > 0 ? "running" : "ready";
  return { state, totalItems: items.length, completedItems: completed, failedItems: failed, unknownItems: unknown, attentionItems: attention };
}

function projectRunSummary(run) {
  const statusSummary = summarizeRun(run);
  return {
    ...run,
    status: statusSummary.state === "needs-attention" ? "running" : statusSummary.state,
    statusSummary
  };
}

function withOptionalError(record, error, field = "error") {
  const updated = { ...record };
  if (typeof error === "string" && error.trim()) updated[field] = error;
  else delete updated[field];
  return updated;
}

function clearResultWaitDetails(downstream) {
  const updated = { ...downstream };
  for (const field of ["candidateAssetIds", "missingAssetIds", "selectedAssetIds", "requiredOrdinal", "maxResultsPerItem"]) {
    delete updated[field];
  }
  return updated;
}

function normalizeDownstreamItems(items) {
  if (!Array.isArray(items) || items.some((item) => typeof item?.itemId !== "string" || !item.itemId
    || typeof item.taskId !== "string" || !item.taskId || !Number.isSafeInteger(item.ordinal) || item.ordinal < 1)) return null;
  return items.map(({ itemId, taskId, ordinal }) => ({ itemId, taskId, ordinal, submitState: "not_started", runId: null }));
}

export function createWorkflowRunService({
  workbenchDb,
  workflowStore,
  projectRepository,
  createStageBatch,
  recoverStageBatch,
  submitTask,
  recoverTaskSubmission = async () => ({ status: "unknown" }),
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = Date.now
} = {}) {
  assertDependencies({ workbenchDb, workflowStore, projectRepository, createStageBatch, recoverStageBatch, submitTask });
  if (typeof uuid !== "function" || typeof now !== "function") throw new TypeError("工作流 ID 与时间服务不可用。");

  async function updateRun(workflowId, updater) {
    return workflowStore.updateRun(workflowId, (current) => {
      const next = updater(current);
      if (next && typeof next.then === "function") throw new TypeError("工作流持久更新回调必须同步完成。");
      return next && { ...projectRunSummary(next), updatedAt: now() };
    });
  }

  async function createRun({ template, upstreamBatchId, variables, projectName = "", referenceSnapshot, paused = false, restorePaused = false, restoreOrigin = "" } = {}) {
    const templateSnapshot = createWorkflowTemplate(template);
    const runTemplate = variables === undefined
      ? templateSnapshot
      : createWorkflowTemplate({ ...templateSnapshot, variables });
    const frozenReferences = normalizeReferenceSnapshot(referenceSnapshot, runTemplate);
    const batch = await workbenchDb.getBatch(upstreamBatchId);
    if (!batch || batch.batchId !== upstreamBatchId || batch.status !== "created") {
      throw new RangeError("工作流需要一个已创建的上游批次。");
    }
    const batchItems = await workbenchDb.listBatchItems(upstreamBatchId);
    if (!Array.isArray(batchItems) || batchItems.length === 0 || batchItems.length > MAX_WORKFLOW_ITEMS) {
      throw new RangeError("上游批次任务数量无效。");
    }
    const firstPlan = planForStep(runTemplate.steps[0], runTemplate.variables, []);
    if (!firstPlan.valid || firstPlan.items.length !== batchItems.length) {
      throw new RangeError("上游批次与模板第一阶段预演不匹配。");
    }
    const orderedItems = [...batchItems].sort((left, right) => Number(left.ordinal) - Number(right.ordinal));
    if (orderedItems.some((item, index) => item.ordinal !== index + 1 || item.prompt !== firstPlan.items[index].prompt)) {
      throw new RangeError("上游批次任务与模板第一阶段快照不匹配。");
    }

    const workflowId = `workflow-${batch.batchId}`;
    const createdAt = now();
    const run = projectRunSummary({
      workflowId,
      templateSnapshot: clone(runTemplate),
      templateId: runTemplate.templateId,
      templateRevision: runTemplate.revision,
      variables: clone(runTemplate.variables),
      referenceSnapshot: clone(frozenReferences),
      projectName: String(projectName || runTemplate.name).trim(),
      upstreamBatchId: batch.batchId,
      upstreamProjectId: batch.projectId,
      status: paused ? "paused" : "ready",
      paused: paused === true,
      ...(restorePaused === true && restoreOrigin === "huajing-workbench-backup/v1" ? { restorePaused: true, restoreOrigin } : {}),
      items: orderedItems.map((item) => ({
        itemId: item.itemId,
        taskId: item.taskId,
        ordinal: item.ordinal,
        prompt: item.prompt,
        stage1RunId: null,
        stage1State: "not_started",
        downstream: { status: "waiting-upstream", branches: [] }
      })),
      createdAt,
      updatedAt: createdAt
    });
    await workflowStore.createRun(run);
    return clone(run);
  }

  async function setStageOneOutcome(workflowId, itemId, runId, state, error = "") {
    return updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => {
      if (item.stage1RunId !== runId || item.stage1State !== "submitting") return item;
      const failed = state === "failed";
      const updated = {
        ...item,
        stage1State: state,
        downstream: failed ? { ...item.downstream, status: "dependency-failed", error } : item.downstream
      };
      if (error) updated.error = error;
      else delete updated.error;
      return updated;
    }));
  }

  async function submitStageOneItem(workflowId, itemId) {
    const before = await workflowStore.getRun(workflowId);
    if (!before || before.paused) return publicResult(before?.paused ? "paused" : "missing-workflow");
    const itemBefore = before.items.find(({ itemId: id }) => id === itemId);
    if (!itemBefore || itemBefore.stage1State !== "not_started") return publicResult("not-submitted");
    const runId = itemBefore.stage1RunId || uuid();
    let claimed = false;
    await updateRun(workflowId, (run) => {
      if (run.paused) return run;
      return replaceItem(run, itemId, (item) => {
        if (item.stage1State !== "not_started") return item;
        claimed = true;
        return { ...item, stage1RunId: runId, stage1State: "submitting" };
      });
    });
    if (!claimed) return publicResult("not-submitted");

    let response;
    try {
      response = await submitTask({
        workflowId,
        projectId: before.upstreamProjectId,
        taskId: itemBefore.taskId,
        itemId,
        runId,
        operationKey: `workflow:${workflowId}:stage1:${itemId}:${runId}`
      });
    } catch (error) {
      await setStageOneOutcome(workflowId, itemId, runId, "submission-unknown", String(error?.message || "提交状态待核实。"));
      return publicResult("submission-unknown", { itemId, runId });
    }
    if (response?.accepted === true) {
      await setStageOneOutcome(workflowId, itemId, runId, "queued");
      return publicResult("queued", { itemId, runId });
    }
    if (response?.accepted === false) {
      const error = String(response.error || "任务没有进入原调度。 ");
      await setStageOneOutcome(workflowId, itemId, runId, "failed", error);
      return publicResult("failed", { itemId, runId, error });
    }
    await setStageOneOutcome(workflowId, itemId, runId, "submission-unknown");
    return publicResult("submission-unknown", { itemId, runId });
  }

  async function start(workflowId) {
    const run = await workflowStore.getRun(workflowId);
    if (!run) return null;
    if (run.paused) return clone(run);
    for (const item of run.items) {
      if (item.stage1State === "not_started") await submitStageOneItem(workflowId, item.itemId);
    }
    return workflowStore.getRun(workflowId);
  }

  async function loadSelectedAssets(project, taskId, runId, assetIds) {
    const nodes = imageResults(project, taskId, runId);
    const byAssetId = new Map(nodes.map((node) => [node.assetId, node]));
    const selected = assetIds.map((assetId) => byAssetId.get(assetId)).filter(Boolean);
    if (selected.length !== assetIds.length) return { selected: [], missingAssetIds: [...assetIds] };
    const missingAssetIds = [];
    const readable = [];
    for (const node of selected) {
      let blob;
      try {
        blob = await projectRepository.loadAsset(node.assetId);
      } catch { /* Treat an unreadable local asset as an incomplete dependency. */ }
      if (!await isReadableImageBlob(blob)) {
        missingAssetIds.push(node.assetId);
        continue;
      }
      readable.push({ ...node, mimeType: blob.type.trim().toLowerCase() });
    }
    return { selected: readable, missingAssetIds };
  }

  async function persistBinding(workflowId, itemId, runId, assetIds, selectedNodes, status = "ready") {
    return updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => {
      if (item.stage1RunId !== runId || downstreamLocked(item.downstream.status)) return item;
      const previousDownstream = clearResultWaitDetails(item.downstream);
      return {
        ...item,
        stage1State: "completed",
        downstream: {
          ...previousDownstream,
          status: item.downstream.requiresBranchConfirmation ? "awaiting-branch-confirmation" : status,
          sourceRunId: runId,
          sourceAssetIds: [...assetIds],
          referenceNodes: selectedNodes.map(referenceNode),
          binding: {
            upstreamItemId: item.itemId,
            upstreamRunId: runId,
            sourceAssetIds: [...assetIds]
          }
        }
      };
    }));
  }

  async function markWaiting(workflowId, itemId, runId, status, details = {}) {
    await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => {
      if (item.stage1RunId !== runId || downstreamLocked(item.downstream.status)) return item;
      const downstream = { ...item.downstream };
      delete downstream.candidateAssetIds;
      delete downstream.missingAssetIds;
      return {
        ...item,
        stage1State: "completed",
        downstream: { ...downstream, status, sourceRunId: runId, ...details }
      };
    }));
    return publicResult(status, { itemId, runId, ...details });
  }

  async function dispatchReadyDownstream(workflowId, itemId) {
    const before = await workflowStore.getRun(workflowId);
    if (!before) return publicResult("missing-workflow");
    const itemBefore = before.items.find(({ itemId: id }) => id === itemId);
    if (!itemBefore) return publicResult("missing-item");
    if (before.paused) return publicResult("ready", { itemId });
    if (itemBefore.downstream.status === "creation-unknown" || itemBefore.downstream.status === "creating") {
      return publicResult("creation-unknown", { itemId, operationKey: itemBefore.downstream.operationKey });
    }
    if (itemBefore.downstream.status === "created") return publicResult("duplicate", { itemId });
    if (itemBefore.downstream.status !== "ready") return publicResult(itemBefore.downstream.status || "not-ready", { itemId });

    const assetIds = itemBefore.downstream.sourceAssetIds || [];
    const runId = itemBefore.downstream.sourceRunId;
    const plan = planForStep(before.templateSnapshot.steps[1], before.variables, assetIds);
    if (!plan.valid) {
      await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => ({
        ...item,
        downstream: { ...item.downstream, status: "invalid-plan", errors: plan.errors }
      })));
      return publicResult("invalid-plan", { itemId, errors: plan.errors });
    }

    const key = operationKey(workflowId, itemId, runId, assetIds);
    let claimed = false;
    await updateRun(workflowId, (run) => {
      if (run.paused) return run;
      return replaceItem(run, itemId, (item) => {
        if (item.downstream.status !== "ready" || item.downstream.sourceRunId !== runId) return item;
        claimed = true;
        return { ...item, downstream: { ...item.downstream, status: "creating", operationKey: key } };
      });
    });
    if (!claimed) return publicResult("duplicate", { itemId, operationKey: key });

    let response;
    try {
      response = await createStageBatch({
        workflowId,
        itemId,
        operationKey: key,
        template: before.templateSnapshot,
        step: before.templateSnapshot.steps[1],
        plan,
        projectName: `${before.projectName} · ${before.templateSnapshot.steps[1].name} · ${itemBefore.ordinal}`.slice(0, 100),
        sourceProjectId: before.upstreamProjectId,
        referenceNodes: clone(itemBefore.downstream.referenceNodes || []),
        binding: clone(itemBefore.downstream.binding)
      });
    } catch (error) {
      await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => ({
        ...item,
        downstream: { ...item.downstream, status: "creation-unknown", error: String(error?.message || "提交状态待核实。") }
      })));
      return publicResult("creation-unknown", { itemId, operationKey: key });
    }

    if (response?.status === "creation-unknown") {
      await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => ({
        ...item,
        downstream: {
          ...item.downstream,
          ...(typeof response.batchId === "string" ? { batchId: response.batchId } : {}),
          ...(typeof response.projectId === "string" ? { projectId: response.projectId } : {}),
          status: "creation-unknown"
        }
      })));
      return publicResult("creation-unknown", { itemId, operationKey: key, batchId: response.batchId });
    }
    if (response?.status !== "created" && response?.status !== "accepted") {
      await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => ({
        ...item,
        downstream: { ...item.downstream, status: "rejected", error: response?.error || "下游批次没有创建。" }
      })));
      return publicResult("rejected", { itemId, error: response?.error });
    }

    let downstreamItems = Array.isArray(response.items) ? response.items : [];
    if (downstreamItems.length === 0 && response.batchId) downstreamItems = await workbenchDb.listBatchItems(response.batchId);
    const normalizedItems = normalizeDownstreamItems(downstreamItems);
    if (typeof response.batchId !== "string" || !response.batchId
      || typeof response.projectId !== "string" || !response.projectId || normalizedItems === null) {
      await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => ({
        ...item,
        downstream: withOptionalError({
          ...item.downstream,
          ...(typeof response.batchId === "string" ? { batchId: response.batchId } : {}),
          ...(typeof response.projectId === "string" ? { projectId: response.projectId } : {}),
          status: "creation-unknown"
        }, "下游批次创建结果缺少可核对信息。")
      })));
      return publicResult("creation-unknown", { itemId, operationKey: key });
    }
    await updateRun(workflowId, (run) => replaceItem(run, itemId, (item) => ({
      ...item,
      downstream: {
        ...item.downstream,
        status: "created",
        batchId: response.batchId,
        projectId: response.projectId,
        items: normalizedItems
      }
    })));
    await submitDownstreamTasks(workflowId, itemId);
    return publicResult("created", { itemId, batchId: response.batchId, projectId: response.projectId });
  }

  async function submitDownstreamTasks(workflowId, itemId) {
    const run = await workflowStore.getRun(workflowId);
    const item = run?.items.find(({ itemId: id }) => id === itemId);
    if (!run || !item || run.paused || item.downstream.status !== "created") return;
    for (const downstreamItem of item.downstream.items || []) {
      if (downstreamItem.submitState !== "not_started") continue;
      const runId = uuid();
      let claimed = false;
      await updateRun(workflowId, (current) => {
        if (current.paused) return current;
        return replaceItem(current, itemId, (entry) => ({
          ...entry,
          downstream: {
            ...entry.downstream,
            items: entry.downstream.items.map((child) => {
              if (child.itemId !== downstreamItem.itemId || child.submitState !== "not_started") return child;
              claimed = true;
              return { ...child, runId, submitState: "submitting" };
            })
          }
        }));
      });
      if (!claimed) continue;
      let response;
      try {
        response = await submitTask({
          workflowId,
          projectId: item.downstream.projectId,
          taskId: downstreamItem.taskId,
          itemId: downstreamItem.itemId,
          runId,
          operationKey: `workflow:${workflowId}:stage2:${itemId}:${item.downstream.sourceRunId}:${downstreamItem.itemId}`
        });
      } catch (error) {
        response = { accepted: null, error: String(error?.message || "提交状态待核实。") };
      }
      const submitState = response?.accepted === true ? "queued" : response?.accepted === false ? "failed" : "submission-unknown";
      await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
        ...entry,
        downstream: {
          ...entry.downstream,
          items: entry.downstream.items.map((child) => child.itemId === downstreamItem.itemId && child.runId === runId
            ? child.executionState
              ? child
              : withOptionalError({ ...child, submitState }, response?.error)
            : child)
        }
      })));
    }
  }

  async function handleDownstreamTaskUpdate(workflowId, run, event) {
    const parentItem = run.items.find((item) => item.downstream.projectId === event.projectId
      && (item.downstream.items || []).some((child) => child.taskId === event.taskId && child.runId === event.runId));
    if (!parentItem) return publicResult("ignored", { reason: "unmatched-task-run" });
    const child = parentItem.downstream.items.find((entry) => entry.taskId === event.taskId && entry.runId === event.runId);
    const project = await projectRepository.loadProject(event.projectId);
    if (!project || project.id !== event.projectId) return publicResult("waiting-project", { itemId: parentItem.itemId });
    const task = (project.graph?.nodes || []).find((node) => node?.kind === "task" && node.id === event.taskId);
    if (!task || task.lastRunId !== event.runId) return publicResult("ignored", { reason: "stale-run" });
    if (event.type === "TASK_ERROR" && task.status !== "failed") return publicResult("ignored", { reason: "task-status-mismatch" });

    let executionState;
    let missingAssetIds = [];
    if (task.status === "failed") executionState = "failed";
    else if (task.status === "completed") {
      const results = imageResults(project, event.taskId, event.runId);
      if (results.length === 0) executionState = "waiting-results";
      else {
        const assetRead = await loadSelectedAssets(project, event.taskId, event.runId, results.map(({ assetId }) => assetId));
        missingAssetIds = assetRead.missingAssetIds;
        executionState = missingAssetIds.length ? "waiting-assets" : "completed";
      }
    } else if (["queued", "running", "generating", "processing"].includes(task.status)) executionState = "running";
    else return publicResult("ignored", { reason: "task-not-executing" });

    let matched = false;
    let allCompleted = false;
    await updateRun(workflowId, (current) => replaceItem(current, parentItem.itemId, (item) => {
      if (item.downstream.projectId !== event.projectId) return item;
      let childMatched = false;
      const items = (item.downstream.items || []).map((entry) => {
        if (entry.taskId !== event.taskId || entry.runId !== event.runId) return entry;
        childMatched = true;
        const updated = {
          ...entry,
          submitState: "queued",
          executionState
        };
        delete updated.error;
        delete updated.missingAssetIds;
        if (executionState === "failed" && typeof task.statusDetail === "string" && task.statusDetail.trim()) {
          updated.error = task.statusDetail;
        }
        if (missingAssetIds.length) updated.missingAssetIds = [...missingAssetIds];
        return updated;
      });
      if (!childMatched) return item;
      matched = true;
      allCompleted = items.length > 0 && items.every((entry) => entry.executionState === "completed");
      const failed = items.some((entry) => entry.executionState === "failed");
      return {
        ...item,
        downstream: {
          ...item.downstream,
          status: allCompleted ? "completed" : failed ? "failed" : "running",
          items
        }
      };
    }));
    if (!matched) return publicResult("ignored", { reason: "stale-run" });
    if (executionState === "completed") {
      return allCompleted ? publicResult("completed", { itemId: parentItem.itemId })
        : publicResult("running", { itemId: parentItem.itemId });
    }
    if (executionState === "failed") return publicResult("failed", { itemId: parentItem.itemId });
    return publicResult(executionState === "waiting-results" || executionState === "waiting-assets" ? "waiting-assets" : "running", {
      itemId: parentItem.itemId,
      ...(missingAssetIds.length ? { missingAssetIds } : {})
    });
  }

  async function handleTaskUpdate(workflowId, event = {}) {
    const run = await workflowStore.getRun(workflowId);
    if (!run) return publicResult("missing-workflow");
    const item = run.items.find(({ taskId, stage1RunId }) => taskId === event.taskId && stage1RunId === event.runId);
    if (!item || event.projectId !== run.upstreamProjectId) return handleDownstreamTaskUpdate(workflowId, run, event);
    if (["created", "creating", "creation-unknown", "rejected"].includes(item.downstream.status)) {
      return item.downstream.status === "created" ? publicResult("duplicate", { itemId: item.itemId })
        : publicResult(item.downstream.status, { itemId: item.itemId });
    }

    const project = await projectRepository.loadProject(run.upstreamProjectId);
    if (!project || project.id !== run.upstreamProjectId) return publicResult("waiting-project", { itemId: item.itemId });
    const task = (project.graph?.nodes || []).find((node) => node?.kind === "task" && node.id === item.taskId);
    if (!task || task.lastRunId !== event.runId) return publicResult("ignored", { reason: "stale-run" });
    if (event.type === "TASK_ERROR" && task.status !== "failed") return publicResult("ignored", { reason: "task-status-mismatch" });
    if (task.status === "failed") {
      await updateRun(workflowId, (current) => replaceItem(current, item.itemId, (entry) => ({
        ...entry,
        stage1State: "failed",
        downstream: { ...entry.downstream, status: "dependency-failed", sourceRunId: event.runId, error: task.statusDetail || "上游任务失败。" }
      })));
      return publicResult("dependency-failed", { itemId: item.itemId });
    }
    if (task.status !== "completed") return publicResult("waiting-upstream", { itemId: item.itemId });

    if (run.templateSnapshot.steps.length === 1) {
      const results = imageResults(project, item.taskId, event.runId);
      if (!results.length) return markWaiting(workflowId, item.itemId, event.runId, "waiting-results");
      const assetRead = await loadSelectedAssets(project, item.taskId, event.runId, results.map(({ assetId }) => assetId));
      if (assetRead.missingAssetIds.length) return markWaiting(workflowId, item.itemId, event.runId, "waiting-assets", { missingAssetIds: assetRead.missingAssetIds });
      await updateRun(workflowId, (current) => replaceItem(current, item.itemId, (entry) => ({
        ...entry,
        stage1State: "completed",
        downstream: {
          ...clearResultWaitDetails(entry.downstream),
          status: "completed",
          sourceRunId: event.runId,
          sourceAssetIds: results.map(({ assetId }) => assetId)
        }
      })));
      return publicResult("completed", { itemId: item.itemId });
    }

    const results = imageResults(project, item.taskId, event.runId);
    if (!results.length) return markWaiting(workflowId, item.itemId, event.runId, "waiting-results");
    const rule = run.templateSnapshot.resultRule;
    let selected;
    if (rule.mode === "ordinal") {
      if (results.length < rule.ordinal) {
        return markWaiting(workflowId, item.itemId, event.runId, "awaiting-selection", {
          candidateAssetIds: results.map(({ assetId }) => assetId),
          requiredOrdinal: rule.ordinal
        });
      }
      selected = [results[rule.ordinal - 1]];
    } else if (results.length > rule.maxResultsPerItem) {
      return markWaiting(workflowId, item.itemId, event.runId, "awaiting-selection", {
        candidateAssetIds: results.map(({ assetId }) => assetId),
        maxResultsPerItem: rule.maxResultsPerItem
      });
    } else {
      selected = results;
    }
    const assetRead = await loadSelectedAssets(project, item.taskId, event.runId, selected.map(({ assetId }) => assetId));
    if (assetRead.missingAssetIds.length) {
      return markWaiting(workflowId, item.itemId, event.runId, "waiting-assets", {
        candidateAssetIds: results.map(({ assetId }) => assetId),
        selectedAssetIds: selected.map(({ assetId }) => assetId),
        missingAssetIds: assetRead.missingAssetIds
      });
    }
    await updateRun(workflowId, (current) => replaceItem(current, item.itemId, (entry) => {
      if (entry.stage1RunId !== event.runId || downstreamLocked(entry.downstream.status)) return entry;
      const previousDownstream = clearResultWaitDetails(entry.downstream);
      return {
        ...entry,
        stage1State: "completed",
        downstream: {
          ...previousDownstream,
          status: entry.downstream.requiresBranchConfirmation ? "awaiting-branch-confirmation" : "ready",
          sourceRunId: event.runId,
          sourceAssetIds: selected.map(({ assetId }) => assetId),
          referenceNodes: assetRead.selected.map(referenceNode),
          binding: {
            upstreamItemId: item.itemId,
            upstreamRunId: event.runId,
            sourceAssetIds: selected.map(({ assetId }) => assetId)
          },
        }
      };
    }));
    const latest = await workflowStore.getRun(workflowId);
    const latestItem = latest?.items.find(({ itemId: id }) => id === item.itemId);
    if (latestItem && downstreamLocked(latestItem.downstream.status)) {
      return latestItem.downstream.status === "created" ? publicResult("duplicate", { itemId: item.itemId })
        : publicResult(latestItem.downstream.status, { itemId: item.itemId });
    }
    if (latest?.paused) return publicResult("ready", { itemId: item.itemId });
    if (latest?.items.find(({ itemId: id }) => id === item.itemId)?.downstream.status === "awaiting-branch-confirmation") {
      return publicResult("awaiting-branch-confirmation", { itemId: item.itemId, runId: event.runId });
    }
    return dispatchReadyDownstream(workflowId, item.itemId);
  }

  async function selectResults(workflowId, itemId, selectedAssetIds) {
    const run = await workflowStore.getRun(workflowId);
    const item = run?.items.find(({ itemId: id }) => id === itemId);
    if (!run || !item) return publicResult("missing-item");
    if (item.downstream.status !== "awaiting-selection") return publicResult("not-awaiting-selection", { itemId });
    if (!Array.isArray(selectedAssetIds) || selectedAssetIds.length === 0 || new Set(selectedAssetIds).size !== selectedAssetIds.length) {
      throw new RangeError("请选择不重复的结果图。");
    }
    const rule = run.templateSnapshot.resultRule;
    if ((rule.mode === "ordinal" && selectedAssetIds.length !== 1)
      || (rule.mode === "all" && selectedAssetIds.length > rule.maxResultsPerItem)) {
      throw new RangeError("选择的结果数量超过规则上限。");
    }
    const candidates = new Set(item.downstream.candidateAssetIds || []);
    if (selectedAssetIds.some((assetId) => !candidates.has(assetId))) throw new RangeError("选择的结果已不属于当前上游运行。");
    const project = await projectRepository.loadProject(run.upstreamProjectId);
    const task = project?.graph?.nodes?.find((node) => node?.kind === "task" && node.id === item.taskId);
    if (!project || task?.lastRunId !== item.downstream.sourceRunId) return publicResult("ignored", { reason: "stale-run" });
    const assetRead = await loadSelectedAssets(project, item.taskId, item.downstream.sourceRunId, selectedAssetIds);
    if (assetRead.missingAssetIds.length) {
      return markWaiting(workflowId, itemId, item.downstream.sourceRunId, "waiting-assets", {
        candidateAssetIds: [...candidates],
        selectedAssetIds: [...selectedAssetIds],
        missingAssetIds: assetRead.missingAssetIds
      });
    }
    await persistBinding(workflowId, itemId, item.downstream.sourceRunId, selectedAssetIds, assetRead.selected, "ready");
    const latest = await workflowStore.getRun(workflowId);
    if (latest?.paused) return publicResult("ready", { itemId });
    if (latest?.items.find(({ itemId: id }) => id === itemId)?.downstream.status === "awaiting-branch-confirmation") {
      return publicResult("awaiting-branch-confirmation", { itemId });
    }
    return dispatchReadyDownstream(workflowId, itemId);
  }

  async function pause(workflowId) {
    return updateRun(workflowId, (run) => ({ ...run, paused: true, status: "paused" }));
  }

  async function pauseForRestore(workflowId, restoreOrigin = "huajing-workbench-backup/v1") {
    return updateRun(workflowId, (run) => ({
      ...run,
      paused: true,
      status: "paused",
      restorePaused: true,
      restoreOrigin
    }));
  }

  async function resume(workflowId) {
    const resumed = await updateRun(workflowId, (run) => {
      const next = { ...run, paused: false, status: "running" };
      delete next.restorePaused;
      delete next.restoreOrigin;
      return next;
    });
    if (!resumed) return null;
    await start(workflowId);
    const latest = await workflowStore.getRun(workflowId);
    for (const item of latest.items) {
      if (item.downstream.status === "ready") await dispatchReadyDownstream(workflowId, item.itemId);
      else if (item.downstream.status === "created") await submitDownstreamTasks(workflowId, item.itemId);
    }
    return workflowStore.getRun(workflowId);
  }

  async function recover(workflowId, itemId) {
    const run = await workflowStore.getRun(workflowId);
    const item = run?.items.find(({ itemId: id }) => id === itemId);
    if (!run || !item) return publicResult("missing-item");
    if (item.stage1State === "submission-unknown") {
      let taskState;
      try {
        taskState = await recoverTaskSubmission({
          workflowId,
          projectId: run.upstreamProjectId,
          itemId,
          taskId: item.taskId,
          runId: item.stage1RunId,
          operationKey: `workflow:${workflowId}:stage1:${itemId}:${item.stage1RunId}`
        });
      } catch {
        return publicResult("submission-unknown", { itemId, runId: item.stage1RunId });
      }
      const recoveredState = taskState?.accepted === true ? "queued"
        : taskState?.accepted === false || taskState?.status === "failed" ? "failed"
          : ["queued", "running", "completed"].includes(taskState?.status) ? taskState.status
            : "submission-unknown";
      await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
        ...entry,
        stage1State: recoveredState,
        downstream: recoveredState === "failed"
          ? { ...entry.downstream, status: "dependency-failed", error: taskState?.error || "上游任务提交失败。" }
          : entry.downstream
      })));
      if (recoveredState === "completed") {
        await handleTaskUpdate(workflowId, {
          projectId: run.upstreamProjectId,
          taskId: item.taskId,
          runId: item.stage1RunId
        });
      }
      return publicResult(recoveredState, { itemId, runId: item.stage1RunId });
    }
    const downstream = item.downstream;
    const unknownChildren = (downstream.items || []).filter(({ submitState }) => submitState === "submission-unknown");
    if (unknownChildren.length > 0) {
      const outcomes = [];
      for (const child of unknownChildren) {
        let taskState;
        try {
          taskState = await recoverTaskSubmission({
            workflowId,
            projectId: downstream.projectId,
            itemId: child.itemId,
            taskId: child.taskId,
            runId: child.runId,
            operationKey: `workflow:${workflowId}:stage2:${itemId}:${downstream.sourceRunId}:${child.itemId}`
          });
        } catch {
          taskState = { status: "unknown" };
        }
        const hasPersistedExecution = ["queued", "running", "completed", "failed"].includes(taskState?.status);
        const submitState = taskState?.accepted === true || hasPersistedExecution ? "queued"
          : taskState?.accepted === false ? "failed" : "submission-unknown";
        await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
          ...entry,
          downstream: {
            ...entry.downstream,
            items: entry.downstream.items.map((entryChild) => entryChild.itemId === child.itemId
              ? entryChild.executionState
                ? entryChild
                : withOptionalError({ ...entryChild, submitState }, taskState?.error)
              : entryChild)
          }
        })));
        if (hasPersistedExecution) {
          const latest = await workflowStore.getRun(workflowId);
          await handleDownstreamTaskUpdate(workflowId, latest, {
            projectId: downstream.projectId,
            taskId: child.taskId,
            runId: child.runId
          });
        }
        outcomes.push(submitState);
      }
      return publicResult(outcomes.includes("submission-unknown") ? "submission-unknown" : "recovered", { itemId, outcomes });
    }
    if (downstream.status !== "creation-unknown" && downstream.status !== "creating") return publicResult("not-unknown", { itemId });
    let response;
    try {
      response = await recoverStageBatch({
        workflowId,
        itemId,
        operationKey: downstream.operationKey,
        batchId: downstream.batchId
      });
    } catch (error) {
      return publicResult("creation-unknown", { itemId, error: String(error?.message || "创建状态待核实。") });
    }
    if (response?.status !== "created" && response?.status !== "accepted") {
      if (response?.status === "rejected") {
        await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
          ...entry,
          downstream: { ...entry.downstream, status: "rejected", error: response.error }
        })));
        return publicResult("rejected", { itemId });
      }
      return publicResult("creation-unknown", { itemId, operationKey: downstream.operationKey });
    }
    let downstreamItems = Array.isArray(response.items) ? response.items : [];
    const recoveredBatchId = typeof response.batchId === "string" ? response.batchId : downstream.batchId;
    if (downstreamItems.length === 0 && recoveredBatchId) downstreamItems = await workbenchDb.listBatchItems(recoveredBatchId);
    const normalizedItems = normalizeDownstreamItems(downstreamItems);
    const recoveredProjectId = typeof response.projectId === "string" ? response.projectId : downstream.projectId;
    if (typeof recoveredBatchId !== "string" || !recoveredBatchId
      || typeof recoveredProjectId !== "string" || !recoveredProjectId || normalizedItems === null) {
      return publicResult("creation-unknown", { itemId, operationKey: downstream.operationKey });
    }
    await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
      ...entry,
      downstream: {
        ...entry.downstream,
        status: "created",
        batchId: recoveredBatchId,
        projectId: recoveredProjectId,
        items: normalizedItems
      }
    })));
    await submitDownstreamTasks(workflowId, itemId);
    return publicResult("created", { itemId, batchId: response.batchId || downstream.batchId });
  }

  async function retryItem(workflowId, itemId) {
    const run = await workflowStore.getRun(workflowId);
    const item = run?.items.find(({ itemId: id }) => id === itemId);
    if (!run || !item) return publicResult("missing-item");
    if (!["failed", "completed"].includes(item.stage1State)) throw new RangeError("只有已完成或失败的上游任务可以重试。");
    if (["creation-unknown", "creating"].includes(item.downstream.status)
      || item.downstream.items?.some(({ submitState }) => submitState === "submission-unknown" || submitState === "submitting")) {
      throw new RangeError("请先核对未决提交，再重试上游任务。");
    }
    const nextRunId = uuid();
    const previousBranch = {
      runId: item.stage1RunId,
      sourceAssetIds: item.downstream.sourceAssetIds || [],
      downstream: item.downstream
    };
    const needsConfirmation = typeof item.downstream.batchId === "string" && item.downstream.batchId.length > 0;
    await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
      ...entry,
      stage1RunId: nextRunId,
      stage1State: "not_started",
      branches: [...(entry.branches || []), previousBranch],
      downstream: {
        status: needsConfirmation ? "awaiting-branch-confirmation" : "waiting-upstream",
        requiresBranchConfirmation: needsConfirmation,
        branches: entry.downstream.branches || []
      }
    })));
    if (!run.paused) await submitStageOneItem(workflowId, itemId);
    return workflowStore.getRun(workflowId);
  }

  async function continueFromResult(workflowId, itemId, runId) {
    const run = await workflowStore.getRun(workflowId);
    const item = run?.items.find(({ itemId: id }) => id === itemId);
    if (!run || !item || item.downstream.status !== "awaiting-branch-confirmation" || item.downstream.sourceRunId !== runId) {
      return publicResult("not-awaiting-branch-confirmation", { itemId });
    }
    await updateRun(workflowId, (current) => replaceItem(current, itemId, (entry) => ({
      ...entry,
      downstream: { ...entry.downstream, status: "ready", requiresBranchConfirmation: false }
    })));
    if (run.paused) return publicResult("ready", { itemId });
    return dispatchReadyDownstream(workflowId, itemId);
  }

  async function restore() {
    const restored = [];
    for (const run of await workflowStore.listRuns()) {
      const updated = await updateRun(run.workflowId, (current) => ({
        ...current,
        paused: current.restorePaused === true || current.paused === true,
        items: current.items.map((item) => ({
          ...item,
          stage1State: item.stage1State === "submitting" ? "submission-unknown" : item.stage1State,
          downstream: {
            ...item.downstream,
            status: item.downstream.status === "creating" ? "creation-unknown" : item.downstream.status,
            items: (item.downstream.items || []).map((child) => ({
              ...child,
              submitState: child.submitState === "submitting" ? "submission-unknown" : child.submitState
            }))
          }
        }))
      }));
      restored.push(updated);
    }
    for (const run of restored) {
      if (run.paused) continue;
      for (const item of run.items) {
        if (item.downstream.status !== "ready") continue;
        await dispatchReadyDownstream(run.workflowId, item.itemId);
      }
    }
    return workflowStore.listRuns();
  }

  return Object.freeze({
    createRun,
    start,
    handleTaskUpdate,
    selectResults,
    pause,
    pauseForRestore,
    resume,
    retryItem,
    continueFromResult,
    recover,
    restore,
    getRun: (workflowId) => workflowStore.getRun(workflowId),
    listRuns: () => workflowStore.listRuns()
  });
}
