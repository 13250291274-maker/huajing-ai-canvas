export const CREATIVE_FLOW_DEFAULT_RUN_BUDGET = 100;
export const CREATIVE_FLOW_HARD_LIMIT = 200;

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function scalar(value) {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
}

function serializeRange(range) {
  return range ? { min: scalar(range.min), max: scalar(range.max) } : null;
}

function exact(value) {
  return { min: value, max: value };
}

function sumRanges(ranges) {
  if (ranges.some((range) => range === null)) return null;
  return ranges.reduce((sum, range) => ({ min: sum.min + range.min, max: sum.max + range.max }), exact(0n));
}

function imageKey(nodeId, portId) {
  return `${nodeId}\u0000${portId}`;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function assertCompiledGraph(compiled) {
  const graph = compiled?.snapshot;
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)
    || !Array.isArray(compiled.topologicalOrder)) {
    throw new TypeError("创作流程预演需要已编译的流程图。");
  }
  return graph;
}

export function previewCreativeFlowGraph(compiled, { runBudget = CREATIVE_FLOW_DEFAULT_RUN_BUDGET, hardLimit = CREATIVE_FLOW_HARD_LIMIT } = {}) {
  const graph = assertCompiledGraph(compiled);
  const errors = [];
  const warnings = [];
  const plans = [];
  const outputs = new Map();

  const validHardLimit = Number.isSafeInteger(hardLimit) && hardLimit >= 1 && hardLimit <= CREATIVE_FLOW_HARD_LIMIT;
  const effectiveHardLimit = validHardLimit ? hardLimit : CREATIVE_FLOW_HARD_LIMIT;
  if (!validHardLimit) errors.push({ code: "INVALID_HARD_LIMIT", message: `流程硬上限必须是 1 到 ${CREATIVE_FLOW_HARD_LIMIT} 之间的整数。` });

  const validRunBudget = Number.isSafeInteger(runBudget) && runBudget >= 1 && runBudget <= effectiveHardLimit;
  const effectiveRunBudget = validRunBudget ? runBudget : Math.min(CREATIVE_FLOW_DEFAULT_RUN_BUDGET, effectiveHardLimit);
  if (!validRunBudget) errors.push({ code: "INVALID_RUN_BUDGET", message: `运行预算必须是 1 到 ${effectiveHardLimit} 之间的整数。` });

  function addNodeError(plan, code, message) {
    const issue = { code, message, nodeId: plan.nodeId };
    plan.errors.push(issue);
    errors.push(issue);
  }

  function addAggregateError(code, message) {
    errors.push({ code, message });
    for (const plan of plans) plan.errors.push({ code, message, nodeId: plan.nodeId });
  }

  function outputInfo(nodeId, portId) {
    return outputs.get(imageKey(nodeId, portId)) || null;
  }

  for (const nodeId of compiled.topologicalOrder) {
    const node = graph.nodes.find((entry) => entry.nodeId === nodeId);
    if (!node) continue;

    if (node.type === "reference-input") {
      outputs.set(imageKey(node.nodeId, "image"), {
        range: exact(1n),
        pendingSelectionRange: null,
        pendingSelectionNodeIds: []
      });
      continue;
    }

    if (node.type === "parameter-input") continue;

    if (node.type === "manual-selection") {
      const candidateEdge = graph.edges.find((edge) => edge.to.nodeId === node.nodeId && edge.to.portId === "candidates");
      const candidates = candidateEdge ? outputInfo(candidateEdge.from.nodeId, candidateEdge.from.portId) : null;
      const candidateRange = candidates?.range || null;
      const possibleCandidates = candidateRange?.max > 0n;
      const upstreamPendingIds = candidates?.pendingSelectionNodeIds || [];
      const selectionIds = uniqueSorted([...upstreamPendingIds, node.nodeId]);
      const selectedRange = candidateRange ? exact(possibleCandidates ? 1n : 0n) : null;
      const selectedSetRange = candidateRange
        ? { min: possibleCandidates ? 1n : 0n, max: candidateRange.max }
        : null;
      const selectedPendingRange = candidateRange
        ? { min: possibleCandidates ? 1n : 0n, max: possibleCandidates ? 1n : 0n }
        : null;
      outputs.set(imageKey(node.nodeId, "selected"), {
        range: selectedRange,
        pendingSelectionRange: selectedPendingRange,
        pendingSelectionNodeIds: selectionIds
      });
      outputs.set(imageKey(node.nodeId, "selectedSet"), {
        range: selectedSetRange,
        pendingSelectionRange: selectedSetRange,
        pendingSelectionNodeIds: selectionIds
      });
      continue;
    }

    if (node.type === "result-selection") {
      const candidateEdge = graph.edges.find((edge) => edge.to.nodeId === node.nodeId && edge.to.portId === "candidates");
      const candidates = candidateEdge ? outputInfo(candidateEdge.from.nodeId, candidateEdge.from.portId) : null;
      const candidateRange = candidates?.range || null;
      const limitPerInput = node.config.mode === "all" ? BigInt(node.config.maxResultsPerItem) : 1n;
      const selectedRange = candidateRange
        ? { min: 0n, max: candidateRange.max * limitPerInput }
        : null;
      outputs.set(imageKey(node.nodeId, "selectedSet"), {
        range: selectedRange,
        pendingSelectionRange: null,
        pendingSelectionNodeIds: []
      });
      continue;
    }

    if (node.type === "local-refinement") {
      const sourceEdge = graph.edges.find((edge) => edge.to.nodeId === node.nodeId && edge.to.portId === "source");
      const source = sourceEdge ? outputInfo(sourceEdge.from.nodeId, sourceEdge.from.portId) : null;
      outputs.set(imageKey(node.nodeId, "result"), {
        range: source?.range ? exact(source.range.max > 0n ? 1n : 0n) : null,
        pendingSelectionRange: source?.pendingSelectionRange || null,
        pendingSelectionNodeIds: source?.pendingSelectionNodeIds || []
      });
      continue;
    }

    if (node.type !== "image-generation") continue;

    const plan = {
      nodeId: node.nodeId,
      inputMode: node.config.inputMode,
      referenceCount: null,
      referenceCountRange: null,
      pendingSelectionRange: null,
      pendingSelectionNodeIds: [],
      waitingForSelection: false,
      plannedItems: null,
      plannedItemRange: null,
      errors: []
    };
    plans.push(plan);

    const referenceEdges = graph.edges.filter((edge) => edge.to.nodeId === node.nodeId && edge.to.portId === "references");
    const referenceInfos = referenceEdges.map((edge) => outputInfo(edge.from.nodeId, edge.from.portId));
    const referenceRange = referenceInfos.length === 0
      ? exact(0n)
      : sumRanges(referenceInfos.map((info) => info?.range || null));
    const pendingInfos = referenceInfos.filter((info) => info?.pendingSelectionNodeIds?.length > 0);
    const pendingRange = pendingInfos.length > 0
      ? sumRanges(pendingInfos.map((info) => info.pendingSelectionRange))
      : null;
    plan.referenceCountRange = serializeRange(referenceRange);
    plan.referenceCount = referenceRange && referenceRange.min === referenceRange.max ? scalar(referenceRange.min) : null;
    plan.pendingSelectionRange = serializeRange(pendingRange);
    plan.pendingSelectionNodeIds = uniqueSorted(pendingInfos.flatMap((info) => info.pendingSelectionNodeIds));
    plan.waitingForSelection = plan.pendingSelectionNodeIds.length > 0;

    if (referenceEdges.length === 0) {
      addNodeError(plan, "MISSING_REFERENCES", "生图节点没有连接参考图输入。");
    } else if (!referenceRange) {
      addNodeError(plan, "UNKNOWN_REFERENCE_COUNT", "参考图数量依赖尚未计算完成的上游节点。");
    } else if (referenceRange.max === 0n) {
      addNodeError(plan, "MISSING_REFERENCES", "生图节点没有可用的参考图。");
    }

    const parameterEdges = graph.edges.filter((edge) => edge.to.nodeId === node.nodeId && edge.to.portId === "parameters");
    const variables = parameterEdges.map((edge) => graph.nodes.find((entry) => entry.nodeId === edge.from.nodeId)?.config);
    let combinations = 1n;
    let variablesValid = true;
    if (node.config.mode === "pair") {
      const lengths = variables.map(({ values }) => values.length).filter((length) => length > 1);
      if (lengths.some((length) => length !== lengths[0])) {
        variablesValid = false;
        addNodeError(plan, "PAIR_LENGTH_MISMATCH", "配对方式下，多值参数的数量必须一致。");
      } else {
        combinations = BigInt(lengths[0] || 1);
      }
    } else if (node.config.mode === "combine") {
      for (const { values } of variables) combinations *= BigInt(values.length);
    } else {
      variablesValid = false;
      addNodeError(plan, "INVALID_MODE", "生图节点的参数组合方式无效。");
    }

    const repeatCount = node.config.repeatCount;
    if (!Number.isSafeInteger(repeatCount) || repeatCount < 1) {
      variablesValid = false;
      addNodeError(plan, "INVALID_REPEAT_COUNT", "生图节点的重复次数必须是正整数。");
    }

    let plannedRange = null;
    if (variablesValid) {
      const perReferenceCount = combinations * BigInt(repeatCount);
      if (node.config.inputMode === "per-image") {
        plannedRange = referenceRange
          ? { min: perReferenceCount * referenceRange.min, max: perReferenceCount * referenceRange.max }
          : null;
      } else if (node.config.inputMode === "once") {
        plannedRange = exact(perReferenceCount);
      } else {
        addNodeError(plan, "INVALID_INPUT_MODE", "生图节点的参考图输入方式无效。");
      }
    }

    plan.plannedItemRange = serializeRange(plannedRange);
    plan.plannedItems = plannedRange && plannedRange.min === plannedRange.max ? scalar(plannedRange.min) : null;

    const maxItems = node.config.maxItems;
    if (!Number.isSafeInteger(maxItems) || maxItems < 1) {
      addNodeError(plan, "INVALID_NODE_LIMIT", "生图节点的单节点上限无效。");
    } else if (plannedRange && plannedRange.max > BigInt(maxItems)) {
      const code = plannedRange.min > BigInt(maxItems) ? "NODE_ITEM_LIMIT_EXCEEDED" : "NODE_ITEM_LIMIT_POSSIBLE";
      if (code === "NODE_ITEM_LIMIT_EXCEEDED") addNodeError(plan, code, `生图节点计划超过单节点上限 ${maxItems} 项。`);
      else warnings.push({ code, nodeId: plan.nodeId, message: `生图节点可能超过单节点上限 ${maxItems} 项，提交前将按实际数量复核。` });
    }

    outputs.set(imageKey(node.nodeId, "candidates"), {
      range: plannedRange,
      pendingSelectionRange: pendingRange,
      pendingSelectionNodeIds: plan.pendingSelectionNodeIds
    });
  }

  const totalRange = sumRanges(plans.map((plan) => {
    const range = plan.plannedItemRange;
    return range ? { min: BigInt(range.min), max: BigInt(range.max) } : null;
  }));
  if (totalRange) {
    if (totalRange.max > BigInt(effectiveRunBudget)) {
      const code = totalRange.min > BigInt(effectiveRunBudget) ? "RUN_BUDGET_EXCEEDED" : "RUN_BUDGET_POSSIBLE";
      if (code === "RUN_BUDGET_EXCEEDED") addAggregateError(code, `流程任务数超过运行预算 ${effectiveRunBudget} 项。`);
      else warnings.push({ code, message: `流程可能超过运行预算 ${effectiveRunBudget} 项，提交前将按实际数量复核。` });
    }
    if (totalRange.max > BigInt(effectiveHardLimit)) {
      const code = totalRange.min > BigInt(effectiveHardLimit) ? "HARD_LIMIT_EXCEEDED" : "HARD_LIMIT_POSSIBLE";
      if (code === "HARD_LIMIT_EXCEEDED") addAggregateError(code, `流程任务数超过硬上限 ${effectiveHardLimit} 项。`);
      else warnings.push({ code, message: `流程可能超过硬上限 ${effectiveHardLimit} 项，提交前将按实际数量复核。` });
    }
  }

  return deepFreeze({
    valid: errors.length === 0,
    runBudget: validRunBudget ? runBudget : null,
    hardLimit: effectiveHardLimit,
    totalPlannedItems: totalRange && totalRange.min === totalRange.max ? scalar(totalRange.min) : null,
    totalPlannedItemRange: serializeRange(totalRange),
    nodes: plans,
    errors,
    warnings
  });
}
