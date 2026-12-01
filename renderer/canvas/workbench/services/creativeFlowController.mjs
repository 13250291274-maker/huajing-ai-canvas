import { compileCreativeFlowGraph } from "../domain/creativeFlowGraph.mjs";
import { CREATIVE_FLOW_DEFAULT_RUN_BUDGET, previewCreativeFlowGraph } from "../domain/creativeFlowPreview.mjs";

import { convertLegacyWorkflowTemplate } from "../domain/legacyWorkflowToCreativeFlow.mjs";

const ACTIVE_FLOW_KEY = "huajing.creative.activeFlow.v1";
const GRAPH_HISTORY_LIMIT = 50;
const NODE_TYPES = new Set(["reference-input", "parameter-input", "image-generation", "manual-selection", "result-selection", "local-refinement", "delivery-output"]);

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value.trim();
}

function flowView(record) {
  return {
    flowId: record.id,
    projectId: record.projectId,
    name: record.name,
    revision: record.revision,
    nodes: Array.isArray(record.graph?.nodes) ? structuredClone(record.graph.nodes) : [],
    edges: Array.isArray(record.graph?.edges) ? structuredClone(record.graph.edges) : []
  };
}

function dependenciesValid({ creative, runService, setFlowData, uuid, now, resolveWaitingOperation, pauseOperation }) {
  if (typeof creative?.projects?.getProject !== "function" || typeof creative?.projects?.listProjects !== "function"
    || typeof creative?.flows?.getFlow !== "function" || typeof creative.flows.createFlow !== "function"
    || typeof creative.flows.updateFlow !== "function" || typeof creative.flows.listFlowsByProject !== "function"
    || typeof creative?.runs?.getRun !== "function" || typeof creative?.runs?.listRunsByProject !== "function"
    || ["createRun", "resume", "pause", "select", "reconcile", "completeWaitingNode", "restoreWaitingNode", "markWaitingUnknown", "failWaitingNode", "retryNode"].some((method) => typeof runService?.[method] !== "function")
    || typeof resolveWaitingOperation !== "function" || typeof pauseOperation !== "function"
    || typeof setFlowData !== "function" || typeof uuid !== "function" || typeof now !== "function") {
    throw new TypeError("创作流程的本地存储、运行服务或界面回调不可用。");
  }
}

export function createCreativeFlowController({
  creative,
  runService,
  legacyTemplateStore,
  storage = globalThis.localStorage,
  setFlowData,
  resolveWaitingOperation = async () => null,
  pauseOperation = async () => {},
  onStatus = () => {},
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now()
} = {}) {
  dependenciesValid({ creative, runService, setFlowData, uuid, now, resolveWaitingOperation, pauseOperation });
  let activeProjectId = null;
  let activeFlowId = null;
  const resolutionLocks = new Map();
  const graphHistory = new Map();

  function historyFor(flowId) {
    let history = graphHistory.get(flowId);
    if (!history) {
      history = { undo: [], redo: [] };
      graphHistory.set(flowId, history);
    }
    return history;
  }

  function graphSnapshot(graph) {
    return structuredClone({ nodes: graph.nodes, edges: graph.edges });
  }

  function pushHistory(stack, graph) {
    stack.push(graphSnapshot(graph));
    if (stack.length > GRAPH_HISTORY_LIMIT) stack.shift();
  }

  function saveActiveFlow(flowId) {
    activeFlowId = flowId || null;
    try {
      if (activeFlowId) storage?.setItem?.(ACTIVE_FLOW_KEY, activeFlowId);
      else storage?.removeItem?.(ACTIVE_FLOW_KEY);
    } catch {}
  }

  function savedActiveFlow() {
    try { return storage?.getItem?.(ACTIVE_FLOW_KEY) || null; } catch { return null; }
  }

  async function refresh({ projectId = activeProjectId, reconcileRuns = true } = {}) {
    activeProjectId = typeof projectId === "string" && projectId.trim() ? projectId.trim() : null;
    const project = activeProjectId ? await creative.projects.getProject(activeProjectId) : null;
    if (!project || project.id !== activeProjectId || project.archived === true) {
      activeProjectId = null;
      saveActiveFlow(null);
      setFlowData({ activeProjectId: null, flows: [], runs: [], legacyTemplates: [], activeFlowId: null, canUndo: false, canRedo: false });
      return { project: null, flows: [], runs: [] };
    }

    const [records, runs, templates] = await Promise.all([
      creative.flows.listFlowsByProject(project.id),
      creative.runs.listRunsByProject(project.id),
      typeof legacyTemplateStore?.listCurrentTemplates === "function"
        ? Promise.resolve().then(() => legacyTemplateStore.listCurrentTemplates()).catch(() => [])
        : []
    ]);
    const legacyTemplates = (Array.isArray(templates) ? templates : []).map(({ templateId, revision, name }) => ({ templateId, revision, name }));
    if (!Array.isArray(records) || !Array.isArray(runs)) throw new TypeError("创作流程或运行记录列表无效。");
    const flows = records.map(flowView);
    const preferredId = activeFlowId || savedActiveFlow();
    const selected = flows.find((flow) => flow.flowId === preferredId) || flows[0] || null;
    const scopedRuns = runs.filter((run) => flows.some((flow) => flow.flowId === run.flowId));
    if (reconcileRuns) {
      for (const run of scopedRuns) {
        for (const node of run.nodes || []) {
          if (!["waiting-output", "submission-unknown"].includes(node.status)) continue;
          const lockKey = `${run.runId}:${node.nodeId}`;
          if (resolutionLocks.has(lockKey)) continue;
          const resolving = (async () => {
            const resolution = await resolveWaitingOperation(run, node);
            if (resolution?.status === "completed") {
              await runService.completeWaitingNode(run.runId, node.nodeId, resolution.output);
            } else if (resolution?.status === "waiting-output" && resolution.operation) {
              await runService.restoreWaitingNode(run.runId, node.nodeId, resolution.operation);
            } else if (resolution?.status === "failed") {
              await runService.failWaitingNode(run.runId, node.nodeId, resolution.error);
            } else if (resolution?.status === "submission-unknown" && node.status === "waiting-output") {
              await runService.markWaitingUnknown(run.runId, node.nodeId, resolution.error);
            }
          })();
          resolutionLocks.set(lockKey, resolving);
          try { await resolving; }
          catch (error) { onStatus(error instanceof Error ? error.message : "创作流程远程结果核对失败。"); }
          finally { if (resolutionLocks.get(lockKey) === resolving) resolutionLocks.delete(lockKey); }
        }
      }
    }
    const latestRuns = reconcileRuns ? await creative.runs.listRunsByProject(project.id) : runs;
    const finalRuns = latestRuns.filter((run) => flows.some((flow) => flow.flowId === run.flowId));
    saveActiveFlow(selected?.flowId || null);
    const history = graphHistory.get(activeFlowId);
    setFlowData({
      activeProjectId: project.id,
      flows,
      runs: finalRuns,
      legacyTemplates,
      activeFlowId,
      canUndo: Boolean(history?.undo.length),
      canRedo: Boolean(history?.redo.length)
    });
    return { project, flows, runs: finalRuns, activeFlowId };
  }

  async function requireFlow(flowId) {
    const id = requiredText(flowId, "流程编号");
    const record = await creative.flows.getFlow(id);
    if (!record || record.id !== id || record.projectId !== activeProjectId) throw new Error("创作流程不存在或不属于当前项目。");
    return record;
  }

  async function saveGraph(record, graph, historyAction = "edit") {
    const timestamp = now();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new TypeError("创作流程时间无效。");
    const revision = record.revision + 1;
    const saved = await creative.flows.updateFlow(record.id, record.revision, {
      graph: { nodes: graph.nodes, edges: graph.edges, revision },
      updatedAt: timestamp
    });
    if (!saved || saved.id !== record.id || saved.revision !== revision) throw new Error("创作流程更新回执无效。");
    const history = historyFor(record.id);
    if (historyAction === "edit") {
      pushHistory(history.undo, flowView(record));
      history.redo.length = 0;
    } else if (historyAction === "undo") {
      history.undo.pop();
      pushHistory(history.redo, flowView(record));
    } else if (historyAction === "redo") {
      history.redo.pop();
      pushHistory(history.undo, flowView(record));
    }
    await refresh({ projectId: record.projectId, reconcileRuns: false });
    return flowView(saved);
  }

  async function start(flowId, inputSummary = {}, runBudget = CREATIVE_FLOW_DEFAULT_RUN_BUDGET) {
    const record = await requireFlow(flowId);
    const graph = flowView(record);
    const compiled = compileCreativeFlowGraph(graph);
    const preview = previewCreativeFlowGraph(compiled, { runBudget });
    if (!preview.valid) throw new Error(preview.errors.map(({ message }) => message).join(" "));
    const run = await runService.createRun({ graph, inputSummary, runBudget: preview.runBudget });
    if (!run || typeof run.runId !== "string") throw new Error("创作流程运行记录没有保存成功。");
    const result = await runService.resume(run.runId);
    await refresh();
    return result;
  }

  async function handleAction(action, payload = {}) {
    try {
      switch (action) {
        case "creative-flow:create": {
          const projectId = requiredText(payload.projectId || activeProjectId, "创作项目编号");
          if (projectId !== activeProjectId) throw new Error("请先打开对应的个人工作室项目。");
          const project = await creative.projects.getProject(projectId);
          if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
          const name = requiredText(payload.name, "流程名称");
          const id = `flow-${requiredText(uuid(), "流程编号")}`;
          const timestamp = now();
          if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new TypeError("创作流程时间无效。");
          const saved = await creative.flows.createFlow({
            id,
            projectId,
            name,
            graph: { nodes: [], edges: [], revision: 1 },
            createdAt: timestamp,
            updatedAt: timestamp,
            revision: 1
          });
          if (!saved || saved.id !== id || saved.revision !== 1) throw new Error("创作流程保存回执无效。");
          saveActiveFlow(id);
          await refresh();
          onStatus(`已建立流程“${name}”。`);
          return saved;
        }
        case "creative-flow:convert-legacy-template": {
          const projectId = requiredText(payload.projectId, "创作项目编号");
          const project = projectId === activeProjectId && await creative.projects.getProject(projectId);
          if (!project || project.archived === true) throw new Error("请先打开有效的个人工作室项目。");
          const templateId = requiredText(payload.templateId, "旧模板编号");
          if (!Number.isSafeInteger(payload.revision) || payload.revision < 1) throw new TypeError("旧模板修订号无效。");
          const template = await legacyTemplateStore?.getTemplateRevision?.(templateId, payload.revision);
          if (template?.templateId !== templateId || template.revision !== payload.revision) throw new Error("找不到该旧模板修订。");
          const id = `flow-${requiredText(uuid(), "流程编号")}`;
          const { sourceTemplate, graph } = convertLegacyWorkflowTemplate(template, { flowId: id, projectId, uuid });
          const timestamp = now();
          const saved = await creative.flows.createFlow({ id, projectId, name: graph.name, sourceTemplate,
            graph: { nodes: graph.nodes, edges: graph.edges, revision: 1 }, revision: 1,
            createdAt: timestamp, updatedAt: timestamp });
          if (!saved || saved.id !== id || saved.revision !== 1) throw new Error("图形流程保存回执无效。");
          saveActiveFlow(id);
          await refresh({ reconcileRuns: false });
          onStatus("已复制旧模板，可编辑新流程。");
          return saved;
        }
        case "creative-flow:switch": {
          const record = await requireFlow(payload.flowId);
          saveActiveFlow(record.id);
          await refresh();
          return { status: "selected", flowId: record.id };
        }
        case "creative-flow:add-node": {
          const record = await requireFlow(payload.flowId);
          if (!NODE_TYPES.has(payload.type)) throw new TypeError("流程节点类型无效。");
          const graph = flowView(record);
          const nodeId = `flow-node-${requiredText(uuid(), "节点编号")}`;
          graph.nodes.push({ nodeId, type: payload.type, position: structuredClone(payload.position || { x: 0, y: 0 }), config: structuredClone(payload.config || {}) });
          return saveGraph(record, graph);
        }
        case "creative-flow:update-node": {
          const record = await requireFlow(payload.flowId);
          const graph = flowView(record);
          const node = graph.nodes.find((entry) => entry.nodeId === payload.nodeId);
          if (!node) throw new Error("流程节点不存在。");
          if (!payload.patch || typeof payload.patch !== "object" || Array.isArray(payload.patch)
            || Object.keys(payload.patch).some((key) => !["config", "position"].includes(key))) throw new TypeError("流程节点更新内容无效。");
          if (payload.patch.config !== undefined) node.config = { ...node.config, ...structuredClone(payload.patch.config) };
          if (payload.patch.position !== undefined) node.position = structuredClone(payload.patch.position);
          return saveGraph(record, graph);
        }
        case "creative-flow:remove-node": {
          const record = await requireFlow(payload.flowId);
          const graph = flowView(record);
          graph.nodes = graph.nodes.filter(({ nodeId }) => nodeId !== payload.nodeId);
          graph.edges = graph.edges.filter(({ from, to }) => from.nodeId !== payload.nodeId && to.nodeId !== payload.nodeId);
          return saveGraph(record, graph);
        }
        case "creative-flow:add-edge": {
          const record = await requireFlow(payload.flowId);
          const graph = flowView(record);
          const from = structuredClone(payload.from);
          const to = structuredClone(payload.to);
          if (!graph.nodes.some(({ nodeId }) => nodeId === from?.nodeId)
            || !graph.nodes.some(({ nodeId }) => nodeId === to?.nodeId)) throw new Error("连线端点不属于当前流程。");
          graph.edges.push({ edgeId: `flow-edge-${requiredText(uuid(), "连线编号")}`, from, to });
          return saveGraph(record, graph);
        }
        case "creative-flow:undo": {
          const record = await requireFlow(payload.flowId);
          const history = graphHistory.get(record.id);
          const previous = history?.undo.at(-1);
          if (!previous) throw new Error("没有可撤销的流程编辑。");
          return saveGraph(record, previous, "undo");
        }
        case "creative-flow:redo": {
          const record = await requireFlow(payload.flowId);
          const history = graphHistory.get(record.id);
          const next = history?.redo.at(-1);
          if (!next) throw new Error("没有可重做的流程编辑。");
          return saveGraph(record, next, "redo");
        }
        case "creative-flow:remove-edge": {
          const record = await requireFlow(payload.flowId);
          const graph = flowView(record);
          graph.edges = graph.edges.filter(({ edgeId }) => edgeId !== payload.edgeId);
          return saveGraph(record, graph);
        }
        case "creative-flow:duplicate-template": {
          const record = await requireFlow(payload.flowId);
          const project = await creative.projects.getProject(record.projectId);
          if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
          const source = flowView(record);
          const copiedFlowId = `flow-${requiredText(uuid(), "流程编号")}`;
          const nodeIds = new Map(source.nodes.map((node) => [node.nodeId, `flow-node-${requiredText(uuid(), "节点编号")}`]));
          const nodes = source.nodes.map((node) => ({
            ...structuredClone(node),
            nodeId: nodeIds.get(node.nodeId)
          }));
          const edges = source.edges.map((edge) => ({
            ...structuredClone(edge),
            edgeId: `flow-edge-${requiredText(uuid(), "连线编号")}`,
            from: { ...structuredClone(edge.from), nodeId: nodeIds.get(edge.from.nodeId) },
            to: { ...structuredClone(edge.to), nodeId: nodeIds.get(edge.to.nodeId) }
          }));
          const name = `${record.name}（模板）`;
          const timestamp = now();
          if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new TypeError("创作流程时间无效。");
          const saved = await creative.flows.createFlow({
            id: copiedFlowId,
            projectId: record.projectId,
            name,
            graph: { nodes, edges, revision: 1 },
            createdAt: timestamp,
            updatedAt: timestamp,
            revision: 1
          });
          if (!saved || saved.id !== copiedFlowId || saved.revision !== 1) throw new Error("创作流程模板保存回执无效。");
          saveActiveFlow(copiedFlowId);
          await refresh({ projectId: record.projectId, reconcileRuns: false });
          onStatus(`已复制流程“${record.name}”为模板。`);
          return saved;
        }
        case "creative-flow:start": {
          const result = await start(payload.flowId, payload.inputSummary || {}, payload.runBudget ?? CREATIVE_FLOW_DEFAULT_RUN_BUDGET);
          onStatus(result.status === "waiting-output" ? "生图任务已提交，正在等待结果；不会重复提交。" : "创作流程已开始运行。");
          return result;
        }
        case "creative-flow:resume": {
          const result = await runService.resume(requiredText(payload.runId, "运行编号"));
          await refresh();
          return result;
        }
        case "creative-flow:pause": {
          const result = await runService.pause(requiredText(payload.runId, "运行编号"));
          await refresh();
          return result;
        }
        case "creative-flow:select": {
          const result = await runService.select(requiredText(payload.runId, "运行编号"), requiredText(payload.nodeId, "节点编号"), payload.selection);
          await refresh();
          return result;
        }
        case "creative-flow:open-refinement-job": {
          const run = await creative.runs.getRun(requiredText(payload.runId, "运行编号"));
          const node = run?.projectId === activeProjectId
            ? run.nodes?.find((entry) => entry.nodeId === payload.nodeId)
            : null;
          const jobId = requiredText(payload.jobId, "精修作业编号");
          if (node?.type !== "local-refinement" || node.status !== "waiting-output"
            || node.operation?.kind !== "refinement" || node.operation.jobId !== jobId) {
            throw new Error("此运行记录没有等待该精修作业。 ");
          }
          return { status: "open-refinement-job", jobId };
        }
        case "creative-flow:start-from-node": {
          const runId = requiredText(payload.runId, "运行编号");
          const run = await creative.runs.getRun(runId);
          if (!run || run.projectId !== activeProjectId) throw new Error("运行记录不属于当前项目。");
          const result = await runService.startFromNode(runId, requiredText(payload.nodeId, "节点编号"));
          await refresh();
          return result;
        }
        case "creative-flow:retry-node": {
          const result = await runService.retryNode(requiredText(payload.runId, "运行编号"), requiredText(payload.nodeId, "节点编号"));
          await refresh();
          return result;
        }
        case "creative-flow:reconcile": {
          const result = await runService.reconcile(requiredText(payload.runId, "运行编号"), requiredText(payload.nodeId, "节点编号"), payload.resolution);
          await refresh();
          return result;
        }
        default:
          throw new RangeError("未知创作流程操作。");
      }
    } catch (error) {
      onStatus(error instanceof Error ? error.message : "创作流程操作未完成。");
      return { status: "rejected", error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function handleTaskEvent() {
    return refresh({ projectId: activeProjectId });
  }

  async function pauseActiveRuns() {
    const projects = await creative.projects.listProjects();
    if (!Array.isArray(projects)) throw new TypeError("创作项目列表无效。");
    const outcomes = [];
    for (const project of projects) {
      const runs = await creative.runs.listRunsByProject(project.id);
      for (const run of runs) {
        if (["completed", "failed", "submission-unknown"].includes(run.status)) continue;
        for (const node of run.nodes || []) {
          if (node.status === "waiting-output" && node.operation) {
            try { await pauseOperation(run, node); } catch {}
          }
        }
        try { outcomes.push(await runService.pause(run.runId)); } catch {}
      }
    }
    return outcomes;
  }

  return Object.freeze({ refresh, handleAction, handleTaskEvent, pauseActiveRuns, start });
}
