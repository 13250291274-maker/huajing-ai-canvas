import { compileCreativeFlowGraph } from "../domain/creativeFlowGraph.mjs";
import { CREATIVE_FLOW_DEFAULT_RUN_BUDGET, CREATIVE_FLOW_HARD_LIMIT } from "../domain/creativeFlowPreview.mjs";

const ADAPTERS = ["generation", "manualSelection", "refinement", "delivery"];
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneData(value, label, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label} 只能包含有限数字。`);
    return value;
  }
  if (typeof value !== "object") throw new TypeError(`${label} 只能包含普通数据。`);
  if (typeof Blob !== "undefined" && value instanceof Blob
    || typeof File !== "undefined" && value instanceof File
    || typeof URL !== "undefined" && value instanceof URL) {
    throw new TypeError(`${label} 不能包含 Blob、文件或 URL 对象。`);
  }
  if (ancestors.has(value)) throw new TypeError(`${label} 不能包含循环引用。`);

  const array = Array.isArray(value);
  if (array ? Object.getPrototypeOf(value) !== Array.prototype : !isPlainObject(value)) {
    throw new TypeError(`${label} 只能包含普通对象和数组。`);
  }
  ancestors.add(value);
  if (array) {
    const copy = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) throw new TypeError(`${label} 不能包含空数组项。`);
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new TypeError(`${label} 不能包含访问器属性。`);
      copy.push(cloneData(descriptor.value, label, ancestors));
    }
    const extraKeys = Reflect.ownKeys(value).filter((key) => key !== "length" && !/^(0|[1-9]\d*)$/.test(String(key)));
    if (extraKeys.length > 0) throw new TypeError(`${label} 数组不能包含额外属性。`);
    ancestors.delete(value);
    return copy;
  }

  const copy = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || ["__proto__", "prototype", "constructor"].includes(key)) {
      throw new TypeError(`${label} 不能包含原型控制字段。`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) throw new TypeError(`${label} 不能包含访问器或隐藏属性。`);
    copy[key] = cloneData(descriptor.value, label, ancestors);
  }
  ancestors.delete(value);
  return copy;
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function freezeRun(run) {
  if (!run) return null;
  return deepFreeze(run);
}

function assertDependencies({ runs, adapters }) {
  if (!runs || ["createRun", "getRun", "updateRun"].some((method) => typeof runs[method] !== "function")) {
    throw new TypeError("创作流程运行需要持久运行记录服务。 ");
  }
  if (!adapters || ADAPTERS.some((name) => typeof adapters[name] !== "function")) {
    throw new TypeError("创作流程运行需要完整的节点执行适配器。 ");
  }
}

function stateById(run, nodeId) {
  return run.nodes.find((state) => state.nodeId === nodeId) || null;
}

function validateRunBudget(runBudget) {
  if (!Number.isSafeInteger(runBudget) || runBudget < 1 || runBudget > CREATIVE_FLOW_HARD_LIMIT) {
    throw new RangeError(`运行预算必须是 1 到 ${CREATIVE_FLOW_HARD_LIMIT} 之间的整数。`);
  }
  return runBudget;
}

function replaceNode(run, nodeId, patch) {
  let found = false;
  const nodes = run.nodes.map((node) => {
    if (node.nodeId !== nodeId) return node;
    found = true;
    return { ...node, ...patch };
  });
  return found ? { ...run, nodes } : run;
}

function messageFor(error) {
  const message = typeof error?.message === "string" ? error.message : String(error || "运行失败。");
  return message.slice(0, 1000);
}

function operationKey(runId, nodeId) {
  return `creative-flow:${runId}:${nodeId}`;
}

function outputForSource(node) {
  if (node.type === "reference-input") {
    return {
      image: {
        sourceType: node.config.sourceType,
        sourceId: node.config.sourceId,
        sha256: node.config.sha256
      }
    };
  }
  return { parameters: { name: node.config.name, values: [...node.config.values] } };
}

function inputsForNode(run, node) {
  const edges = run.snapshot.graph.edges.filter((edge) => edge.to.nodeId === node.nodeId);
  const inputs = {};
  for (const edge of edges) {
    const upstream = stateById(run, edge.from.nodeId);
    const value = upstream?.output?.[edge.from.portId];
    if (value === undefined) throw new Error(`上游节点 ${edge.from.nodeId} 没有保存端口 ${edge.from.portId} 的输出。`);
    if (edge.to.portId === "references" || edge.to.portId === "parameters") {
      (inputs[edge.to.portId] ||= []).push(value);
    } else {
      inputs[edge.to.portId] = value;
    }
  }
  return deepFreeze(inputs);
}

function adapterFor(node, adapters) {
  if (node.type === "image-generation") return adapters.generation;
  if (["manual-selection", "result-selection"].includes(node.type)) return adapters.manualSelection;
  if (node.type === "local-refinement") return adapters.refinement;
  if (node.type === "delivery-output") return adapters.delivery;
  return null;
}

function validSelection(selection) {
  return Array.isArray(selection)
    && selection.length > 0
    && selection.every((id) => typeof id === "string" && SAFE_ID.test(id))
    && new Set(selection).size === selection.length;
}

function selectionForResults(candidates, config) {
  if (!Array.isArray(candidates)) throw new TypeError("没有可筛选的候选图。");
  const groups = new Map();
  for (const candidate of candidates) {
    if (!isPlainObject(candidate) || !validSelection([candidate.id])) throw new TypeError("候选图编号无效。");
    const key = typeof candidate.taskId === "string" && candidate.taskId ? candidate.taskId : candidate.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate.id);
  }
  const selection = [...groups.values()].flatMap((group) => config.mode === "all"
    ? group.slice(0, config.maxResultsPerItem)
    : group.slice(config.ordinal - 1, config.ordinal));
  if (!validSelection(selection)) throw new RangeError("筛选未得到有效且唯一的候选图。");
  return selection;
}

function countReferences(entries) {
  if (Array.isArray(entries)) return entries.reduce((total, entry) => total + countReferences(entry), 0n);
  if (!isPlainObject(entries)) throw new TypeError("生图参考图输入无效。");
  return 1n;
}

function countGenerationItems(node, inputs) {
  const referenceCount = countReferences(inputs.references || []);
  if (referenceCount === 0n) throw new RangeError("生图节点至少需要一张参考图。");
  const lengths = (inputs.parameters || []).map((entry) => {
    const values = (entry?.parameters ?? entry)?.values;
    if (!Array.isArray(values) || !values.length) throw new TypeError("生图参数值无效。");
    return BigInt(values.length);
  });
  const multi = lengths.filter((length) => length > 1n);
  if (node.config.mode === "pair" && multi.some((length) => length !== multi[0])) {
    throw new RangeError("配对方式下，多值参数的数量必须一致。");
  }
  const combinations = node.config.mode === "pair" ? (multi[0] || 1n) : lengths.reduce((total, length) => total * length, 1n);
  const count = combinations * BigInt(node.config.repeatCount) * (node.config.inputMode === "per-image" ? referenceCount : 1n);
  if (count > BigInt(node.config.maxItems)) throw new RangeError(`生图任务超过单节点上限 ${node.config.maxItems} 项。`);
  return Number(count);
}

function reservedGenerationItems(run) {
  if (Number.isSafeInteger(run.generationItemsSubmitted) && run.generationItemsSubmitted >= 0
    && run.generationItemsSubmitted <= CREATIVE_FLOW_HARD_LIMIT) return run.generationItemsSubmitted;
  if (run.generationItemsSubmitted === undefined && !run.nodes.some((node) => node.type === "image-generation"
    && (node.status !== "pending" || node.attempt > 0))) return 0;
  throw new Error("无法确认已使用的运行预算，请核对已有运行记录。");
}

function outputIsValid(type, output) {
  if (!isPlainObject(output)) return false;
  if (type === "image-generation") return Object.prototype.hasOwnProperty.call(output, "candidates");
  if (type === "manual-selection") return Object.prototype.hasOwnProperty.call(output, "selected")
    || Object.prototype.hasOwnProperty.call(output, "selectedSet");
  if (type === "result-selection") return Array.isArray(output.selectedSet) && output.selectedSet.length > 0;
  if (type === "local-refinement") return Object.prototype.hasOwnProperty.call(output, "result");
  return true;
}

function adapterContext(run, node, inputs, selection = null) {
  return deepFreeze({
    runId: run.runId,
    flow: run.snapshot.graph,
    node,
    inputs,
    inputSummary: run.snapshot.inputSummary,
    operationKey: stateById(run, node.nodeId).operationKey,
    ...(selection ? { selection } : {})
  });
}

export function createCreativeFlowRunService({ runs, adapters, uuid = () => globalThis.crypto?.randomUUID?.(), now = Date.now } = {}) {
  assertDependencies({ runs, adapters });
  if (typeof uuid !== "function" || typeof now !== "function") throw new TypeError("创作流程运行 ID 与时间服务不可用。");
  const activeRuns = new Map();
  const activeRetries = new Map();

  async function loadRun(runId) {
    const run = await runs.getRun(runId);
    if (!run) throw new RangeError("找不到创作流程运行记录。");
    return freezeRun(run);
  }

  async function updateRun(runId, update) {
    const updated = await runs.updateRun(runId, (current) => {
      if (!current) return undefined;
      const next = update(current);
      if (next && typeof next.then === "function") throw new TypeError("运行记录更新回调必须同步完成。");
      return next ? { ...next, updatedAt: now() } : next;
    });
    if (!updated) throw new RangeError("找不到创作流程运行记录。");
    return freezeRun(updated);
  }

  async function setNodeState(runId, nodeId, patch, runPatch = {}) {
    return updateRun(runId, (run) => {
      const summary = typeof runPatch === "function" ? runPatch(run) : runPatch;
      return { ...replaceNode(run, nodeId, patch), ...summary };
    });
  }

  async function createRun({ graph, inputSummary = {}, runBudget = CREATIVE_FLOW_DEFAULT_RUN_BUDGET } = {}) {
    const checkedRunBudget = validateRunBudget(runBudget);
    const compiled = compileCreativeFlowGraph(graph);
    const frozenInputSummary = deepFreeze(cloneData(inputSummary, "输入摘要"));
    if (!isPlainObject(frozenInputSummary)) throw new TypeError("输入摘要必须是普通对象。 ");
    const runId = `creative-flow-run-${uuid()}`;
    const timestamp = now();
    const snapshot = deepFreeze({
      graph: compiled.snapshot,
      topologicalOrder: compiled.topologicalOrder,
      inputSummary: frozenInputSummary
    });
    const run = {
      runId,
      flowId: compiled.snapshot.flowId,
      projectId: compiled.snapshot.projectId,
      flowRevision: compiled.snapshot.revision,
      runBudget: checkedRunBudget,
      generationItemsSubmitted: 0,
      snapshot,
      status: "ready",
      paused: false,
      currentNodeId: null,
      nodes: compiled.snapshot.nodes.map((node) => ({
        nodeId: node.nodeId,
        type: node.type,
        status: "pending",
        operationKey: operationKey(runId, node.nodeId),
        attempt: 0,
        selection: null,
        output: null,
        error: null,
        safeToRetry: false
      })),
      createdAt: timestamp,
      updatedAt: timestamp
    };
    const created = await runs.createRun(deepFreeze(run));
    if (!created) throw new Error("无法保存创作流程运行记录。");
    return freezeRun(created);
  }

  async function recoverRunningNodes(runId, run) {
    const runningNodes = run.nodes.filter(({ status }) => status === "running");
    if (runningNodes.length === 0) return run;
    const generationUnknown = runningNodes.some(({ type }) => type === "image-generation");
    return updateRun(runId, (current) => {
      const runningIds = new Set(runningNodes.map(({ nodeId }) => nodeId));
      const nodes = current.nodes.map((node) => {
        if (!runningIds.has(node.nodeId)) return node;
        return {
          ...node,
          status: node.type === "image-generation" ? "submission-unknown" : "interrupted",
          error: "进程中断时节点仍在运行，需先核对结果。",
          safeToRetry: false
        };
      });
      return {
        ...current,
        nodes,
        paused: true,
        status: generationUnknown ? "submission-unknown" : "paused"
      };
    });
  }

  async function runUntilBlocked(runId) {
    let run = await loadRun(runId);
    if (["completed", "submission-unknown", "failed", "awaiting-selection", "waiting-output"].includes(run.status)) return run;
    run = await recoverRunningNodes(runId, run);
    if (run.nodes.some(({ status }) => ["submission-unknown", "interrupted"].includes(status))) return run;
    if (run.nodes.some(({ status }) => status === "failed")) return run;
    if (run.nodes.some(({ status }) => status === "awaiting-selection")) return run;
    if (run.paused) {
      run = await updateRun(runId, (current) => ({ ...current, paused: false, status: "ready" }));
    }

    for (const nodeId of run.snapshot.topologicalOrder) {
      run = await loadRun(runId);
      if (run.paused) return run;
      const state = stateById(run, nodeId);
      if (!state || ["completed", "confirmed"].includes(state.status)) continue;
      if (state.status === "submission-unknown" || state.status === "interrupted") return run;
      if (state.status === "failed") return run;
      if (state.status === "awaiting-selection") return run;
      const node = run.snapshot.graph.nodes.find((entry) => entry.nodeId === nodeId);
      if (node.type === "manual-selection") {
        run = await setNodeState(runId, nodeId, { status: "awaiting-selection", error: null, safeToRetry: false }, {
          status: "awaiting-selection",
          currentNodeId: nodeId
        });
        return run;
      }
      if (node.type === "reference-input" || node.type === "parameter-input") {
        const output = outputForSource(node);
        run = await setNodeState(runId, nodeId, { status: "completed", output, error: null, safeToRetry: false }, (current) => ({
          status: current.paused ? "paused" : "running",
          currentNodeId: nodeId
        }));
        continue;
      }

      let inputs;
      let selection;
      let generationCount = 0;
      try {
        inputs = inputsForNode(run, node);
        if (node.type === "result-selection") selection = selectionForResults(inputs.candidates, node.config);
        if (node.type === "image-generation") generationCount = countGenerationItems(node, inputs);
      } catch (error) {
        return setNodeState(runId, nodeId, { status: "failed", error: messageFor(error), safeToRetry: false }, {
          status: "failed",
          paused: true,
          currentNodeId: nodeId
        });
      }
      let acquired = false;
      run = await updateRun(runId, (current) => {
        const latestState = stateById(current, nodeId);
        if (current.paused || latestState.status !== "pending") return undefined;
        const patch = { status: "running", attempt: latestState.attempt + 1, error: null, safeToRetry: false };
        let reserved;
        if (generationCount) {
          try {
            reserved = reservedGenerationItems(current) + generationCount;
            const budget = validateRunBudget(current.runBudget ?? CREATIVE_FLOW_DEFAULT_RUN_BUDGET);
            if (reserved > budget) throw new RangeError(`生图任务超过本次剩余运行预算（总计 ${budget} 项）。`);
          } catch (error) {
            return { ...replaceNode(current, nodeId, { status: "failed", error: messageFor(error), safeToRetry: false }),
              status: "failed", paused: true, currentNodeId: nodeId };
          }
        }
        acquired = true;
        return { ...replaceNode(current, nodeId, patch),
          ...(reserved === undefined ? {} : { generationItemsSubmitted: reserved }),
          status: "running", currentNodeId: nodeId };
      });
      const claimed = stateById(run, nodeId);
      if (!acquired || run.paused || claimed.status !== "running" || claimed.attempt !== state.attempt + 1) return run;
      const currentNode = run.snapshot.graph.nodes.find((entry) => entry.nodeId === nodeId);
      const adapter = adapterFor(currentNode, adapters);
      let result;
      try {
        result = await adapter(adapterContext(run, currentNode, inputs, selection));
      } catch (error) {
        const safeToRetry = error?.safeToRetry === true;
        const unknown = currentNode.type === "image-generation" && !safeToRetry;
        return setNodeState(runId, nodeId, {
          status: unknown ? "submission-unknown" : "failed",
          error: messageFor(error),
          safeToRetry: !unknown && safeToRetry
        }, {
          status: unknown ? "submission-unknown" : "failed",
          paused: true,
          currentNodeId: nodeId
        });
      }
      if (result?.status === "submission-unknown") {
        let operation = null;
        try {
          if (result.operation !== undefined) operation = cloneData(result.operation, "节点操作");
        } catch (error) {
          return setNodeState(runId, nodeId, { status: "submission-unknown", error: messageFor(error), safeToRetry: false }, {
            status: "submission-unknown",
            paused: true,
            currentNodeId: nodeId
          });
        }
        return setNodeState(runId, nodeId, { status: "submission-unknown", operation, error: messageFor(result.error || "提交状态未知。"), safeToRetry: false }, {
          status: "submission-unknown",
          paused: true,
          currentNodeId: nodeId
        });
      }
      if (result?.status === "waiting-output") {
        let operation = null;
        try {
          if (result.operation !== undefined) operation = cloneData(result.operation, "节点操作");
        } catch (error) {
          return setNodeState(runId, nodeId, { status: "failed", error: messageFor(error), safeToRetry: false }, {
            status: "failed",
            paused: true,
            currentNodeId: nodeId
          });
        }
        return setNodeState(runId, nodeId, { status: "waiting-output", operation, error: null, safeToRetry: false }, {
          status: "waiting-output",
          paused: true,
          currentNodeId: nodeId
        });
      }
      if (result?.status === "failed") {
        return setNodeState(runId, nodeId, {
          status: "failed",
          error: messageFor(result.error || "节点执行失败。"),
          safeToRetry: result.safeToRetry === true
        }, { status: "failed", paused: true, currentNodeId: nodeId });
      }
      if (result?.status !== "completed" || !outputIsValid(currentNode.type, result.output)) {
        const unknown = currentNode.type === "image-generation" && result?.status !== "completed";
        return setNodeState(runId, nodeId, {
          status: unknown ? "submission-unknown" : "failed",
          error: "节点执行回执或输出无效。",
          safeToRetry: false
        }, {
          status: unknown ? "submission-unknown" : "failed",
          paused: true,
          currentNodeId: nodeId
        });
      }
      let output;
      try {
        output = cloneData(result.output, "节点输出");
      } catch (error) {
        return setNodeState(runId, nodeId, { status: "failed", error: messageFor(error), safeToRetry: false }, {
          status: "failed",
          paused: true,
          currentNodeId: nodeId
        });
      }
      run = await setNodeState(runId, nodeId, { status: "completed", output, error: null, safeToRetry: false }, (current) => ({
        status: current.paused ? "paused" : "running",
        currentNodeId: nodeId
      }));
    }

    run = await updateRun(runId, (current) => ({
      ...current,
      status: current.paused ? "paused" : "completed",
      currentNodeId: null
    }));
    return run;
  }

  function resume(runId) {
    if (activeRuns.has(runId)) return activeRuns.get(runId);
    const promise = runUntilBlocked(runId).finally(() => activeRuns.delete(runId));
    activeRuns.set(runId, promise);
    return promise;
  }

  async function pause(runId) {
    const run = await loadRun(runId);
    if (["completed", "submission-unknown", "failed"].includes(run.status)) return run;
    return updateRun(runId, (current) => ({ ...current, paused: true, status: "paused" }));
  }

  async function applySelection(runId, nodeId, selection) {
    if (!validSelection(selection)) throw new TypeError("必须明确选择至少一个候选版本。 ");
    let run = await loadRun(runId);
    const state = stateById(run, nodeId);
    const node = run.snapshot.graph.nodes.find((entry) => entry.nodeId === nodeId);
    if (!state || node?.type !== "manual-selection" || state.status !== "awaiting-selection") {
      throw new RangeError("该节点当前不等待人工选择。 ");
    }
    const selectionSnapshot = deepFreeze([...selection]);
    run = await setNodeState(runId, nodeId, { status: "running", selection: selectionSnapshot, error: null }, {
      status: "running",
      paused: false,
      currentNodeId: nodeId
    });
    try {
      const result = await adapters.manualSelection(adapterContext(run, node, inputsForNode(run, node), selectionSnapshot));
      if (result?.status !== "completed" || !outputIsValid(node.type, result.output)) {
        return setNodeState(runId, nodeId, { status: "failed", error: "人工选择适配器没有返回有效结果。", safeToRetry: true }, {
          status: "failed",
          paused: true,
          currentNodeId: nodeId
        });
      }
      const output = cloneData(result.output, "节点输出");
      await setNodeState(runId, nodeId, { status: "completed", output, error: null, safeToRetry: false }, (current) => ({
        status: current.paused ? "paused" : "running",
        currentNodeId: nodeId
      }));
    } catch (error) {
      return setNodeState(runId, nodeId, { status: "failed", error: messageFor(error), safeToRetry: true }, {
        status: "failed",
        paused: true,
        currentNodeId: nodeId
      });
    }
    return loadRun(runId);
  }

  function select(runId, nodeId, selection) {
    if (activeRuns.has(runId)) return Promise.reject(new RangeError("该流程当前正在运行。 "));
    const promise = applySelection(runId, nodeId, selection)
      .then((run) => run.status === "failed" || run.paused ? run : runUntilBlocked(runId))
      .finally(() => activeRuns.delete(runId));
    activeRuns.set(runId, promise);
    return promise;
  }

  async function reconcile(runId, nodeId, resolution) {
    const run = await loadRun(runId);
    const state = stateById(run, nodeId);
    if (!state || !["submission-unknown", "interrupted"].includes(state.status)) {
      throw new RangeError("该节点没有待核对的运行状态。 ");
    }
    if (!isPlainObject(resolution)) throw new TypeError("运行核对结果无效。 ");
    if (["completed", "confirmed-completed"].includes(resolution.status)) {
      const output = cloneData(resolution.output, "核对输出");
      if (!outputIsValid(state.type, output)) throw new TypeError("核对结果缺少节点输出。 ");
      return setNodeState(runId, nodeId, { status: "confirmed", output, error: null, safeToRetry: false }, {
        status: "paused",
        paused: true,
        currentNodeId: nodeId
      });
    }
    if (["not-submitted", "confirmed-not-submitted"].includes(resolution.status)) {
      return setNodeState(runId, nodeId, { status: "pending", output: null, error: null, safeToRetry: false }, {
        status: "paused",
        paused: true,
        currentNodeId: nodeId
      });
    }
    if (["failed", "confirmed-failed"].includes(resolution.status)) {
      return setNodeState(runId, nodeId, {
        status: "failed",
        output: null,
        error: messageFor(resolution.error || "已核实节点失败。"),
        safeToRetry: resolution.safeToRetry === true
      }, { status: "failed", paused: true, currentNodeId: nodeId });
    }
    throw new RangeError("核对结果必须明确为完成、未提交或失败。 ");
  }

  async function completeWaitingNode(runId, nodeId, output) {
    const run = await loadRun(runId);
    const state = stateById(run, nodeId);
    if (!state || !["waiting-output", "submission-unknown"].includes(state.status)) throw new RangeError("该节点没有待接收的任务结果。 ");
    if (!outputIsValid(state.type, output)) throw new TypeError("任务结果缺少节点要求的输出。 ");
    const frozenOutput = cloneData(output, "节点输出");
    await setNodeState(runId, nodeId, { status: "completed", output: frozenOutput, error: null, safeToRetry: false }, {
      status: "ready",
      paused: false,
      currentNodeId: nodeId
    });
    return runUntilBlocked(runId);
  }

  async function restoreWaitingNode(runId, nodeId, operation) {
    const run = await loadRun(runId);
    const state = stateById(run, nodeId);
    if (!state) throw new RangeError("找不到需要恢复的流程节点。 ");
    const frozenOperation = cloneData(operation, "节点操作");
    if (!isPlainObject(frozenOperation) || typeof frozenOperation.kind !== "string" || !frozenOperation.kind.trim()
      || state.type === "image-generation" && frozenOperation.kind !== "generation"
      || state.type === "local-refinement" && frozenOperation.kind !== "refinement") {
      throw new TypeError("恢复的节点操作与节点类型不匹配。 ");
    }
    if (state.status === "waiting-output") {
      if (JSON.stringify(state.operation) !== JSON.stringify(frozenOperation)) throw new Error("等待中的节点操作不能被替换。 ");
      return run;
    }
    if (!["submission-unknown", "interrupted"].includes(state.status)) {
      throw new RangeError("该流程节点当前没有待恢复的远程操作。 ");
    }
    return setNodeState(runId, nodeId, { status: "waiting-output", operation: frozenOperation, error: null, safeToRetry: false }, {
      status: "waiting-output",
      paused: true,
      currentNodeId: nodeId
    });
  }

  async function markWaitingUnknown(runId, nodeId, error) {
    const run = await loadRun(runId);
    const state = stateById(run, nodeId);
    if (!state || state.status !== "waiting-output") throw new RangeError("该节点当前没有等待远程结果。 ");
    return setNodeState(runId, nodeId, {
      status: "submission-unknown",
      error: messageFor(error || "远程任务状态待核实。"),
      safeToRetry: false
    }, { status: "submission-unknown", paused: false, currentNodeId: nodeId });
  }

  async function failWaitingNode(runId, nodeId, error) {
    const run = await loadRun(runId);
    const state = stateById(run, nodeId);
    if (!state || !["waiting-output", "submission-unknown"].includes(state.status)) throw new RangeError("该节点当前没有等待远程结果。 ");
    return setNodeState(runId, nodeId, {
      status: "failed",
      error: messageFor(error || "远程任务明确失败。"),
      safeToRetry: false
    }, { status: "failed", paused: true, currentNodeId: nodeId });
  }

  async function createBranchRun(runId, nodeId, fromCompleted = false) {
    const run = await loadRun(runId);
    const state = stateById(run, nodeId);
    if (fromCompleted) {
      if (run.status !== "completed" || !state || !["completed", "confirmed"].includes(state.status)) {
        throw new RangeError("请从已完成的运行选择起始节点。");
      }
    } else if (!state || state.status !== "failed" || state.safeToRetry !== true) {
      throw new RangeError("只有已确认可以安全重试的失败节点才可重试。 ");
    }
    const runBudget = validateRunBudget(run.runBudget ?? CREATIVE_FLOW_DEFAULT_RUN_BUDGET);
    if (run.nodes.some((node) => node.nodeId !== nodeId
      && (["running", "waiting-output", "submission-unknown", "interrupted"].includes(node.status) || node.status === "failed"))) {
      throw new RangeError("其他节点仍有未核对或失败状态，不能安全创建重试运行。 ");
    }

    const graph = run.snapshot.graph;
    const retryBranch = new Set([nodeId]);
    let addedNode;
    do {
      addedNode = false;
      for (const edge of graph.edges) {
        if (retryBranch.has(edge.from.nodeId) && !retryBranch.has(edge.to.nodeId)) {
          retryBranch.add(edge.to.nodeId);
          addedNode = true;
        }
      }
    } while (addedNode);

    const newRunId = `creative-flow-run-${uuid()}`;
    const sourceStates = new Map(run.nodes.map((node) => [node.nodeId, node]));
    const reusableNodes = new Set();
    for (const currentNodeId of run.snapshot.topologicalOrder) {
      const node = graph.nodes.find((entry) => entry.nodeId === currentNodeId);
      const previous = sourceStates.get(currentNodeId);
      const dependencies = graph.edges
        .filter((edge) => edge.to.nodeId === currentNodeId)
        .map((edge) => edge.from.nodeId);
      const reusable = !retryBranch.has(currentNodeId)
        && node
        && previous?.type === node.type
        && ["completed", "confirmed"].includes(previous.status)
        && previous.operationKey === operationKey(run.runId, currentNodeId)
        && outputIsValid(node.type, previous.output)
        && (node.type !== "manual-selection" || validSelection(previous.selection))
        && dependencies.every((dependencyId) => reusableNodes.has(dependencyId));
      if (reusable) reusableNodes.add(currentNodeId);
    }

    if (fromCompleted && graph.nodes.some((node) => !retryBranch.has(node.nodeId) && !reusableNodes.has(node.nodeId))) {
      throw new Error("旧运行的上游结果未能核实，无法从选中节点运行。 ");
    }

    const timestamp = now();
    const newRun = {
      runId: newRunId,
      flowId: run.flowId,
      projectId: run.projectId,
      flowRevision: run.flowRevision,
      runBudget,
      generationItemsSubmitted: reservedGenerationItems(run),
      snapshot: run.snapshot,
      status: "ready",
      paused: false,
      currentNodeId: nodeId,
      nodes: graph.nodes.map((node) => {
        const previous = sourceStates.get(node.nodeId);
        if (reusableNodes.has(node.nodeId)) {
          return {
            nodeId: node.nodeId,
            type: node.type,
            status: previous.status,
            operationKey: operationKey(newRunId, node.nodeId),
            attempt: previous.attempt,
            selection: node.type === "manual-selection" ? cloneData(previous.selection, "节点选择") : null,
            output: cloneData(previous.output, "节点输出"),
            error: null,
            safeToRetry: false
          };
        }
        return {
          nodeId: node.nodeId,
          type: node.type,
          status: "pending",
          operationKey: operationKey(newRunId, node.nodeId),
          attempt: 0,
          selection: null,
          output: null,
          error: null,
          safeToRetry: false
        };
      }),
      createdAt: timestamp,
      updatedAt: timestamp
    };
    const created = await runs.createRun(deepFreeze(newRun));
    if (!created) throw new Error("无法保存创作流程运行记录。 ");
    return resume(newRunId);
  }

  function startBranch(runId, nodeId, fromCompleted) {
    if (activeRetries.has(runId)) return activeRetries.get(runId);
    if (activeRuns.has(runId)) return Promise.reject(new RangeError("该流程当前正在运行。 "));
    const promise = createBranchRun(runId, nodeId, fromCompleted).finally(() => activeRetries.delete(runId));
    activeRetries.set(runId, promise);
    return promise;
  }

  return Object.freeze({ createRun, resume, pause, select, reconcile, completeWaitingNode, restoreWaitingNode, markWaitingUnknown, failWaitingNode,
    retryNode: (runId, nodeId) => startBranch(runId, nodeId, false),
    startFromNode: (runId, nodeId) => startBranch(runId, nodeId, true) });
}
