const MAX_NODES = 24;
const MAX_EDGES = 48;
const MAX_GENERATORS = 6;
const MAX_ITEMS = 200;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const TEMPORARY_ID = /^(?:tmp|temp|draft|runtime)(?:[-_.]|$)/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const EPHEMERAL_KEY = /^(?:bloburl|objecturl|session(?:id|key)?|tab(?:id|index|number)?|(?:temporary)?site(?:id|key|token)?|cookie|credentials?|accessToken|authToken|loginState|filePath|localPath)$/i;
const NODE_TYPES = new Set([
  "reference-input",
  "parameter-input",
  "image-generation",
  "manual-selection",
  "result-selection",
  "local-refinement",
  "delivery-output"
]);
const NODE_PORTS = {
  "reference-input": { outputs: { image: "image" } },
  "parameter-input": { outputs: { parameters: "parameters" } },
  "image-generation": {
    inputs: { references: { type: "image-set", many: true }, parameters: { type: "parameters", many: true } },
    outputs: { candidates: "image-set" }
  },
  "manual-selection": {
    inputs: { candidates: { type: "image-set" } },
    outputs: { selected: "image", selectedSet: "image-set" }
  },
  "result-selection": {
    inputs: { candidates: { type: "image-set" } },
    outputs: { selectedSet: "image-set" }
  },
  "local-refinement": { inputs: { source: { type: "image" } }, outputs: { result: "image" } },
  "delivery-output": { inputs: { images: { type: "image-set" } } }
};

const ROOT_FIELDS = ["flowId", "projectId", "name", "revision", "nodes", "edges"];
const NODE_FIELDS = ["nodeId", "type", "position", "config"];
const EDGE_FIELDS = ["edgeId", "from", "to"];
const ENDPOINT_FIELDS = ["nodeId", "portId"];
const CONFIG_FIELDS = {
  "reference-input": ["sourceType", "sourceId", "sha256"],
  "parameter-input": ["name", "values"],
  "image-generation": ["promptTemplate", "mode", "repeatCount", "inputMode", "maxItems", "aspectRatio", "transparentBackground"],
  "manual-selection": [],
  "result-selection": ["mode", "ordinal", "maxResultsPerItem"],
  "local-refinement": ["rows", "cols", "overlap", "promptTemplate"],
  "delivery-output": ["name"]
};

function issue(code, message, path, location = {}) {
  return { code, message, path, ...location };
}

function objectLike(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function ownDataValue(object, key) {
  try {
    const descriptor = object && Object.getOwnPropertyDescriptor(object, key);
    return descriptor && "value" in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

function nodeLocation(path, graph) {
  const match = /^(?:graph\.)?nodes\[(\d+)\]/.exec(path);
  if (!match) return {};
  const nodes = ownDataValue(graph, "nodes");
  const node = Array.isArray(nodes) ? ownDataValue(nodes, match[1]) : null;
  const nodeId = ownDataValue(node, "nodeId");
  return typeof nodeId === "string" ? { nodeId } : { nodeIndex: Number(match[1]) };
}

function edgeLocation(path, graph) {
  const match = /^(?:graph\.)?edges\[(\d+)\]/.exec(path);
  if (!match) return {};
  const edges = ownDataValue(graph, "edges");
  const edge = Array.isArray(edges) ? ownDataValue(edges, match[1]) : null;
  const edgeId = ownDataValue(edge, "edgeId");
  return typeof edgeId === "string" ? { edgeId } : { edgeIndex: Number(match[1]) };
}

function valueLocation(path, graph) {
  return nodeLocation(path, graph).nodeId !== undefined || /^(?:graph\.)?nodes\[/.test(path)
    ? nodeLocation(path, graph)
    : edgeLocation(path, graph);
}

function cloneSafeData(value, path, graph, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    const finalKey = path.split(".").at(-1);
    if (typeof value === "string" && /^blob:/i.test(value) && finalKey !== "promptTemplate") {
      throw issue("temporary-value", "流程图不能保存临时 Blob URL。", path, valueLocation(path, graph));
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw issue("invalid-number", "流程图数字必须是有限值。", path, valueLocation(path, graph));
    return value;
  }
  if (typeof value !== "object") {
    throw issue("unsafe-value", "流程图只能保存普通数据，不能包含脚本或运行时对象。", path, valueLocation(path, graph));
  }
  if (typeof Blob !== "undefined" && value instanceof Blob
    || typeof File !== "undefined" && value instanceof File
    || typeof URL !== "undefined" && value instanceof URL) {
    throw issue("temporary-object", "流程图不能保存临时文件、Blob 或 URL 对象。", path, valueLocation(path, graph));
  }
  if (ancestors.has(value)) throw issue("cyclic-object", "流程图数据不能包含循环引用。", path, valueLocation(path, graph));

  const isArray = Array.isArray(value);
  let prototype;
  let keys;
  try {
    prototype = Object.getPrototypeOf(value);
    keys = Reflect.ownKeys(value);
  } catch {
    throw issue("unsafe-object", "流程图只能包含可读取的普通对象。", path, valueLocation(path, graph));
  }
  if (isArray ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
    throw issue("unsafe-object", "流程图只能包含普通对象和数组。", path, valueLocation(path, graph));
  }

  ancestors.add(value);
  if (isArray) {
    const result = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) {
        throw issue("unsafe-object", "流程图数组不能包含空项。", `${path}[${index}]`, valueLocation(path, graph));
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw issue("unsafe-object", "流程图不能包含访问器属性。", `${path}[${index}]`, valueLocation(path, graph));
      }
      result.push(cloneSafeData(descriptor.value, `${path}[${index}]`, graph, ancestors));
    }
    if (keys.some((key) => typeof key === "symbol" || key !== "length" && !/^(0|[1-9]\d*)$/.test(key))) {
      throw issue("unsafe-object", "流程图数组不能包含额外属性。", path, valueLocation(path, graph));
    }
    ancestors.delete(value);
    return result;
  }

  const result = {};
  for (const key of keys) {
    if (typeof key !== "string" || ["__proto__", "prototype", "constructor"].includes(key)) {
      throw issue("unsafe-key", "流程图不能包含原型控制字段。", path, valueLocation(path, graph));
    }
    if (EPHEMERAL_KEY.test(key)) {
      throw issue("temporary-value", "流程图不能保存会话、标签页或临时引用信息。", `${path}.${key}`, valueLocation(`${path}.${key}`, graph));
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw issue("unsafe-object", "流程图不能包含访问器或隐藏属性。", `${path}.${key}`, valueLocation(`${path}.${key}`, graph));
    }
    result[key] = cloneSafeData(descriptor.value, `${path}.${key}`, graph, ancestors);
  }
  ancestors.delete(value);
  return result;
}

function add(issues, code, message, path, location = {}) {
  issues.push(issue(code, message, path, location));
}

function requireObject(value, path, issues, location) {
  if (!objectLike(value)) {
    add(issues, "invalid-object", "流程图字段必须是普通对象。", path, location);
    return false;
  }
  return true;
}

function checkFields(value, allowed, path, issues, location) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) add(issues, "unknown-field", "流程图包含未定义字段。", `${path}.${key}`, location);
  }
}

function validId(value) {
  return typeof value === "string" && SAFE_ID.test(value) && !TEMPORARY_ID.test(value);
}

function hasPrefixedId(value, prefix) {
  const suffix = typeof value === "string" && value.startsWith(`${prefix}-`) ? value.slice(prefix.length + 1) : "";
  return SAFE_ID.test(suffix) && !TEMPORARY_ID.test(value);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function checkId(value, label, path, issues, location) {
  if (typeof value === "string" && TEMPORARY_ID.test(value)) {
    add(issues, "temporary-id", `${label}不能使用临时编号。`, path, location);
    return false;
  }
  if (!validId(value)) {
    add(issues, "invalid-id", `${label}编号无效。`, path, location);
    return false;
  }
  return true;
}

function nonBlank(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeConfig(type, config, path, nodeId, issues) {
  const location = { nodeId };
  if (!requireObject(config, path, issues, location)) return {};
  checkFields(config, CONFIG_FIELDS[type], path, issues, location);

  if (type === "reference-input") {
    if (!["version", "favorite"].includes(config.sourceType)) add(issues, "invalid-source-type", "参考图来源必须是版本或收藏。", `${path}.sourceType`, location);
    const prefix = config.sourceType === "favorite" ? "favorite-" : "version-";
    if (!hasPrefixedId(config.sourceId, prefix.slice(0, -1))) {
      add(issues, "invalid-source-id", "参考图来源编号无效。", `${path}.sourceId`, location);
    }
    const sha256 = typeof config.sha256 === "string" ? config.sha256.toLowerCase() : "";
    if (!SHA256.test(sha256)) add(issues, "invalid-sha256", "参考图摘要必须是 SHA-256。", `${path}.sha256`, location);
    return { sourceType: config.sourceType, sourceId: config.sourceId, sha256 };
  }

  if (type === "parameter-input") {
    const name = typeof config.name === "string" ? config.name.trim() : "";
    if (!name) add(issues, "invalid-parameter-name", "参数名称不能为空。", `${path}.name`, location);
    if (!Array.isArray(config.values) || config.values.length < 1 || config.values.some((entry) => typeof entry !== "string")) {
      add(issues, "invalid-parameter-values", "参数值必须是非空字符串列表。", `${path}.values`, location);
      return { name, values: [] };
    }
    return { name, values: [...config.values] };
  }

  if (type === "image-generation") {
    const promptTemplate = typeof config.promptTemplate === "string" ? config.promptTemplate : "";
    if (!promptTemplate.trim()) add(issues, "prompt-required", "生图提示词模板不能为空。", `${path}.promptTemplate`, location);
    const mode = config.mode === undefined ? "pair" : config.mode;
    const repeatCount = config.repeatCount === undefined ? 1 : config.repeatCount;
    const inputMode = config.inputMode === undefined ? "once" : config.inputMode;
    const maxItems = config.maxItems === undefined ? 100 : config.maxItems;
    const aspectRatio = config.aspectRatio === undefined ? "auto" : config.aspectRatio;
    const transparentBackground = config.transparentBackground === undefined ? false : config.transparentBackground;
    if (!new Set(["pair", "combine"]).has(mode)) add(issues, "invalid-mode", "生图组合方式无效。", `${path}.mode`, location);
    if (!Number.isSafeInteger(repeatCount) || repeatCount < 1 || repeatCount > MAX_ITEMS) add(issues, "invalid-repeat-count", `重复次数必须是 1 到 ${MAX_ITEMS} 之间的整数。`, `${path}.repeatCount`, location);
    if (!new Set(["once", "per-image"]).has(inputMode)) add(issues, "invalid-input-mode", "图像引用组合方式无效。", `${path}.inputMode`, location);
    if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_ITEMS) add(issues, "invalid-max-items", `生图节点上限必须在 1 到 ${MAX_ITEMS} 之间。`, `${path}.maxItems`, location);
    if (!nonBlank(aspectRatio)) add(issues, "invalid-aspect-ratio", "画布比例不能为空。", `${path}.aspectRatio`, location);
    if (typeof transparentBackground !== "boolean") add(issues, "invalid-background-option", "透明背景选项必须是布尔值。", `${path}.transparentBackground`, location);
    return { promptTemplate, mode, repeatCount, inputMode, maxItems, aspectRatio, transparentBackground };
  }

  if (type === "local-refinement") {
    const rows = config.rows === undefined ? 2 : config.rows;
    const cols = config.cols === undefined ? 2 : config.cols;
    const overlap = config.overlap === undefined ? 32 : config.overlap;
    if (!Number.isSafeInteger(rows) || rows < 1 || rows > 10
      || !Number.isSafeInteger(cols) || cols < 1 || cols > 10
      || rows * cols > 16
      || !Number.isSafeInteger(overlap) || overlap < 0 || overlap > 4096) {
      add(issues, "invalid-refinement-grid", "精修网格最多 16 格；行列为 1 到 10，重叠像素为 0 到 4096。", `${path}.rows`, location);
    }
    const promptTemplate = typeof config.promptTemplate === "string" ? config.promptTemplate : "";
    if (!promptTemplate.trim()) add(issues, "prompt-required", "精修提示词模板不能为空。", `${path}.promptTemplate`, location);
    return { rows, cols, overlap, promptTemplate };
  }

  if (type === "result-selection") {
    const mode = config.mode;
    const ordinal = config.ordinal;
    const maxResultsPerItem = config.maxResultsPerItem;
    const validMode = mode === "ordinal" || mode === "all";
    const validOrdinal = Number.isSafeInteger(ordinal) && ordinal >= 1 && ordinal <= MAX_ITEMS;
    const validLimit = Number.isSafeInteger(maxResultsPerItem) && maxResultsPerItem >= 1 && maxResultsPerItem <= MAX_ITEMS;
    if (!validMode || !validOrdinal || !validLimit) {
      add(issues, "invalid-result-selection", `结果选择必须使用 ordinal/all，序号与每项上限为 1 到 ${MAX_ITEMS} 的整数。`, path, location);
    }
    return { mode, ordinal, maxResultsPerItem };
  }

  if (type === "delivery-output") {
    const name = typeof config.name === "string" ? config.name.trim() : "";
    if (!name) add(issues, "invalid-delivery-name", "交付名称不能为空。", `${path}.name`, location);
    return { name };
  }

  return {};
}

function normalizeNode(rawNode, index, graph, issues, allIds) {
  const path = `nodes[${index}]`;
  const fallbackLocation = { nodeIndex: index };
  if (!requireObject(rawNode, path, issues, fallbackLocation)) return null;
  const nodeId = rawNode.nodeId;
  const location = typeof nodeId === "string" ? { nodeId } : fallbackLocation;
  checkFields(rawNode, NODE_FIELDS, path, issues, location);
  const idIsValid = checkId(nodeId, "节点", `${path}.nodeId`, issues, location);
  if (idIsValid) {
    if (allIds.has(nodeId)) add(issues, "duplicate-id", "流程图编号不能重复。", `${path}.nodeId`, location);
    else allIds.add(nodeId);
  }
  const type = rawNode.type;
  if (!NODE_TYPES.has(type)) {
    add(issues, "unknown-node-type", "流程图节点类型未知。", `${path}.type`, location);
    return null;
  }

  let position = { x: 0, y: 0 };
  if (requireObject(rawNode.position, `${path}.position`, issues, location)) {
    checkFields(rawNode.position, ["x", "y"], `${path}.position`, issues, location);
    if (!Number.isFinite(rawNode.position.x) || !Number.isFinite(rawNode.position.y)) {
      add(issues, "invalid-position", "节点位置必须包含有限的 x、y 坐标。", `${path}.position`, location);
    } else {
      position = { x: rawNode.position.x, y: rawNode.position.y };
    }
  }
  const config = normalizeConfig(type, rawNode.config, `${path}.config`, nodeId, issues);
  return { nodeId, type, position, config };
}

function normalizeEndpoint(value, path, graph, issues, location) {
  if (!requireObject(value, path, issues, location)) return null;
  checkFields(value, ENDPOINT_FIELDS, path, issues, location);
  if (typeof value.nodeId !== "string" || !validId(value.nodeId)) {
    add(issues, "invalid-endpoint", "边端点编号无效。", `${path}.nodeId`, location);
    return null;
  }
  if (typeof value.portId !== "string" || !SAFE_ID.test(value.portId)) {
    add(issues, "invalid-endpoint", "边端口编号无效。", `${path}.portId`, location);
    return null;
  }
  return { nodeId: value.nodeId, portId: value.portId };
}

function normalizeEdge(rawEdge, index, graph, nodesById, issues, allIds, incomingCounts, edgeKeys) {
  const path = `edges[${index}]`;
  const fallbackLocation = { edgeIndex: index };
  if (!requireObject(rawEdge, path, issues, fallbackLocation)) return null;
  const edgeId = rawEdge.edgeId;
  const location = typeof edgeId === "string" ? { edgeId } : fallbackLocation;
  checkFields(rawEdge, EDGE_FIELDS, path, issues, location);
  const idIsValid = checkId(edgeId, "边", `${path}.edgeId`, issues, location);
  if (idIsValid) {
    if (allIds.has(edgeId)) add(issues, "duplicate-id", "流程图编号不能重复。", `${path}.edgeId`, location);
    else allIds.add(edgeId);
  }
  const from = normalizeEndpoint(rawEdge.from, `${path}.from`, graph, issues, location);
  const to = normalizeEndpoint(rawEdge.to, `${path}.to`, graph, issues, location);
  if (!from || !to) return { edgeId, from, to };
  const sourceNode = nodesById.get(from.nodeId);
  const targetNode = nodesById.get(to.nodeId);
  if (!sourceNode || !targetNode) {
    add(issues, "missing-node", "边引用的节点不存在。", path, location);
    return { edgeId, from, to };
  }
  const sourceType = NODE_PORTS[sourceNode.type]?.outputs?.[from.portId];
  const targetPort = NODE_PORTS[targetNode.type]?.inputs?.[to.portId];
  if (!sourceType) {
    add(issues, "invalid-source-port", "边的起点不是有效输出端口。", `${path}.from.portId`, location);
    return { edgeId, from, to };
  }
  if (!targetPort) {
    add(issues, "invalid-target-port", "边的终点不是有效输入端口。", `${path}.to.portId`, location);
    return { edgeId, from, to };
  }
  if (sourceType !== targetPort.type && !(sourceType === "image" && targetPort.type === "image-set")) {
    add(issues, "port-type-mismatch", "边两端的数据类型不兼容。", path, location);
  }
  const targetKey = `${to.nodeId}\u0000${to.portId}`;
  const inputCount = incomingCounts.get(targetKey) || 0;
  if (inputCount > 0 && targetPort.many !== true) {
    add(issues, "input-already-connected", "该输入端口只能连接一条边。", path, location);
  }
  incomingCounts.set(targetKey, inputCount + 1);
  const edgeKey = `${from.nodeId}\u0000${from.portId}\u0000${to.nodeId}\u0000${to.portId}`;
  if (edgeKeys.has(edgeKey)) add(issues, "duplicate-edge", "同一组端口不能重复连线。", path, location);
  edgeKeys.add(edgeKey);
  return { edgeId, from, to };
}

function topologicalOrder(nodes, edges) {
  const indegree = new Map(nodes.map(({ nodeId }) => [nodeId, 0]));
  const downstream = new Map(nodes.map(({ nodeId }) => [nodeId, []]));
  for (const edge of edges) {
    if (!indegree.has(edge?.from?.nodeId) || !indegree.has(edge?.to?.nodeId)) continue;
    indegree.set(edge.to.nodeId, indegree.get(edge.to.nodeId) + 1);
    downstream.get(edge.from.nodeId).push(edge.to.nodeId);
  }
  const ready = [...indegree].filter(([, degree]) => degree === 0).map(([nodeId]) => nodeId).sort();
  const order = [];
  while (ready.length > 0) {
    const nodeId = ready.shift();
    order.push(nodeId);
    for (const targetId of downstream.get(nodeId).sort()) {
      const degree = indegree.get(targetId) - 1;
      indegree.set(targetId, degree);
      if (degree === 0) {
        ready.push(targetId);
        ready.sort();
      }
    }
  }
  return { order, remaining: new Set([...indegree].filter(([, degree]) => degree > 0).map(([nodeId]) => nodeId)) };
}

function inspect(input) {
  let graph;
  try {
    graph = cloneSafeData(input, "graph", input);
  } catch (error) {
    return { graph: null, nodes: [], edges: [], issues: [error?.code ? error : issue("unsafe-value", "流程图数据无效。", "graph")] };
  }
  const issues = [];
  if (!requireObject(graph, "graph", issues, {})) return { graph, nodes: [], edges: [], issues };
  checkFields(graph, ROOT_FIELDS, "graph", issues, {});
  const allIds = new Set();
  for (const [key, prefix] of [["flowId", "flow"], ["projectId", "project"]]) {
    const value = graph[key];
    if (!hasPrefixedId(value, prefix)) {
      add(issues, "invalid-id", `${prefix === "flow" ? "流程" : "项目"}编号无效。`, key);
      continue;
    }
    if (!checkId(value, prefix === "flow" ? "流程" : "项目", key, issues)) continue;
    if (allIds.has(value)) add(issues, "duplicate-id", "流程图编号不能重复。", key);
    else allIds.add(value);
  }
  const name = typeof graph.name === "string" ? graph.name.trim() : "";
  if (!name) add(issues, "invalid-name", "流程名称不能为空。", "name");
  if (!Number.isSafeInteger(graph.revision) || graph.revision < 1) add(issues, "invalid-revision", "流程修订号必须是正整数。", "revision");
  if (!Array.isArray(graph.nodes)) add(issues, "invalid-nodes", "流程节点必须是列表。", "nodes");
  else if (graph.nodes.length > MAX_NODES) {
    const node = graph.nodes[MAX_NODES];
    const location = typeof node?.nodeId === "string" ? { nodeId: node.nodeId } : { nodeIndex: MAX_NODES };
    add(issues, "node-limit", `流程最多包含 ${MAX_NODES} 个节点。`, `nodes[${MAX_NODES}]`, location);
  }
  if (!Array.isArray(graph.edges)) add(issues, "invalid-edges", "流程边必须是列表。", "edges");
  else if (graph.edges.length > MAX_EDGES) {
    const edge = graph.edges[MAX_EDGES];
    const location = typeof edge?.edgeId === "string" ? { edgeId: edge.edgeId } : { edgeIndex: MAX_EDGES };
    add(issues, "edge-limit", `流程最多包含 ${MAX_EDGES} 条边。`, `edges[${MAX_EDGES}]`, location);
  }
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return { graph, nodes: [], edges: [], issues };
  if (issues.some(({ code }) => code === "node-limit" || code === "edge-limit")) return { graph, nodes: [], edges: [], issues };

  const nodes = [];
  const nodesById = new Map();
  let generationCount = 0;
  let hasEntry = false;
  let hasOutput = false;
  for (let index = 0; index < graph.nodes.length; index += 1) {
    const node = normalizeNode(graph.nodes[index], index, graph, issues, allIds);
    if (!node) continue;
    nodes.push(node);
    if (node.type === "reference-input") hasEntry = true;
    if (node.type === "delivery-output") hasOutput = true;
    if (node.type === "image-generation") generationCount += 1;
    if (!nodesById.has(node.nodeId)) nodesById.set(node.nodeId, node);
  }
  if (generationCount > MAX_GENERATORS) add(issues, "generation-limit", `流程最多包含 ${MAX_GENERATORS} 个生图节点。`, "nodes");
  if (!hasEntry) add(issues, "missing-entry", "流程至少需要一个参考图入口。", "nodes");
  if (!hasOutput) add(issues, "missing-output", "流程至少需要一个交付输出。", "nodes");

  const edges = [];
  const incomingCounts = new Map();
  const edgeKeys = new Set();
  for (let index = 0; index < graph.edges.length; index += 1) {
    edges.push(normalizeEdge(graph.edges[index], index, graph, nodesById, issues, allIds, incomingCounts, edgeKeys));
  }

  const parameterNamesByGenerator = new Map();
  for (const edge of edges) {
    const parameterNode = nodesById.get(edge?.from?.nodeId);
    const generationNode = nodesById.get(edge?.to?.nodeId);
    if (parameterNode?.type !== "parameter-input" || generationNode?.type !== "image-generation") continue;
    const names = parameterNamesByGenerator.get(generationNode.nodeId) || new Set();
    const name = parameterNode.config.name;
    if (names.has(name)) add(issues, "duplicate-parameter", "同一生图节点不能连接同名参数。", `edges.${edge.edgeId}`, { edgeId: edge.edgeId });
    names.add(name);
    parameterNamesByGenerator.set(generationNode.nodeId, names);
  }

  const topology = topologicalOrder(nodes, edges);
  if (topology.order.length !== nodes.length) {
    const cyclicEdge = [...edges]
      .filter((edge) => topology.remaining.has(edge?.from?.nodeId) && topology.remaining.has(edge?.to?.nodeId))
      .sort((left, right) => compareText(String(left?.edgeId), String(right?.edgeId)))[0];
    add(issues, "cycle", "流程必须是无环有向图。", cyclicEdge ? `edges.${cyclicEdge.edgeId}` : "edges", cyclicEdge ? { edgeId: cyclicEdge.edgeId } : {});
  }
  return { graph, nodes, edges, issues, topology };
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

export class CreativeFlowGraphValidationError extends Error {
  constructor(issues) {
    super(issues[0]?.message || "流程图校验失败。");
    this.name = "CreativeFlowGraphValidationError";
    this.issues = deepFreeze([...issues]);
  }
}

export function validateCreativeFlowGraph(input) {
  const { issues } = inspect(input);
  return deepFreeze({ valid: issues.length === 0, issues: [...issues] });
}

export function compileCreativeFlowGraph(input) {
  const { graph, nodes, edges, issues, topology } = inspect(input);
  if (issues.length > 0) throw new CreativeFlowGraphValidationError(issues);
  const snapshot = {
    flowId: graph.flowId,
    projectId: graph.projectId,
    name: graph.name.trim(),
    revision: graph.revision,
    nodes: nodes.sort((left, right) => compareText(left.nodeId, right.nodeId)),
    edges: edges.sort((left, right) => compareText(left.edgeId, right.edgeId))
  };
  return deepFreeze({ snapshot, topologicalOrder: [...topology.order] });
}
