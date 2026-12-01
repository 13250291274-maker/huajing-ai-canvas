import { compileCreativeFlowGraph } from "../domain/creativeFlowGraph.mjs";
import { CREATIVE_FLOW_DEFAULT_RUN_BUDGET, CREATIVE_FLOW_HARD_LIMIT, previewCreativeFlowGraph } from "../domain/creativeFlowPreview.mjs";

const NODE_TYPES = [
  ["reference-input", "参考图"],
  ["parameter-input", "参数"],
  ["image-generation", "生图"],
  ["manual-selection", "人工选片"],
  ["result-selection", "结果筛选"],
  ["local-refinement", "局部精修"],
  ["delivery-output", "交付输出"]
];
const CONFIG_FIELDS = {
  "reference-input": ["sourceType", "sourceId", "sha256"],
  "parameter-input": ["name", "values"],
  "image-generation": ["promptTemplate", "mode", "repeatCount", "inputMode", "maxItems", "aspectRatio", "transparentBackground"],
  "manual-selection": [],
  "result-selection": ["mode", "ordinal", "maxResultsPerItem"],
  "local-refinement": ["rows", "cols", "overlap", "promptTemplate"],
  "delivery-output": ["name"]
};
const PORTS = {
  "reference-input": { outputs: ["image"] },
  "parameter-input": { outputs: ["parameters"] },
  "image-generation": { inputs: ["references", "parameters"], outputs: ["candidates"] },
  "manual-selection": { inputs: ["candidates"], outputs: ["selected", "selectedSet"] },
  "result-selection": { inputs: ["candidates"], outputs: ["selectedSet"] },
  "local-refinement": { inputs: ["source"], outputs: ["result"] },
  "delivery-output": { inputs: ["images"], outputs: [] }
};
const STATUS_LABELS = {
  ready: "待开始",
  running: "进行中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
  pending: "等待中",
  confirmed: "已核实",
  interrupted: "中断待核对",
  "awaiting-selection": "等待选片",
  "waiting-output": "等待画布任务完成",
  "submission-unknown": "提交状态待核实"
};

function createElement(document, tagName, className = "", text = undefined) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function setData(element, name, value) {
  element.setAttribute(`data-${name}`, value);
  return element;
}

function createButton(document, action, label, onClick, attributes = {}) {
  const button = createElement(document, "button", "wb-button wb-button--quiet", label);
  button.type = "button";
  button.setAttribute("data-action", action);
  for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value);
  button.addEventListener("click", onClick);
  return button;
}

function createField(document, labelText, control, className = "wb-field") {
  const label = createElement(document, "label", className);
  label.append(createElement(document, "span", "", labelText), control);
  return label;
}

function createInput(document, type = "text", value = "") {
  const input = createElement(document, "input", "wb-input");
  input.type = type;
  input.value = String(value ?? "");
  return input;
}

function createTextarea(document, value = "") {
  const textarea = createElement(document, "textarea", "wb-input wb-textarea");
  textarea.value = String(value ?? "");
  return textarea;
}

function createSelect(document, options, value) {
  const select = createElement(document, "select", "wb-input");
  for (const [optionValue, label] of options) {
    const option = createElement(document, "option", "", label);
    option.value = optionValue;
    select.append(option);
  }
  select.value = value;
  return select;
}

function formatRange(range) {
  if (!range) return "数量待定";
  return range.min === range.max ? `${range.min} 项` : `${range.min}–${range.max} 项`;
}

function nodeLabel(type) {
  return NODE_TYPES.find(([value]) => value === type)?.[1] || type || "未知节点";
}

function defaultConfig(type) {
  if (type === "reference-input") return { sourceType: "version", sourceId: "", sha256: "" };
  if (type === "parameter-input") return { name: "", values: [] };
  if (type === "image-generation") return {
    promptTemplate: "",
    mode: "pair",
    repeatCount: 1,
    inputMode: "once",
    maxItems: 100,
    aspectRatio: "auto",
    transparentBackground: false
  };
  if (type === "manual-selection") return {};
  if (type === "result-selection") return { mode: "ordinal", ordinal: 1, maxResultsPerItem: 1 };
  if (type === "local-refinement") return { rows: 2, cols: 2, overlap: 32, promptTemplate: "" };
  if (type === "delivery-output") return { name: "" };
  return {};
}

function fieldValue(config, field) {
  const value = config?.[field];
  if (Array.isArray(value)) return value.join("\n");
  return value ?? "";
}

function fieldControl(document, type, field, value) {
  if (type === "reference-input" && field === "sourceType") {
    return createSelect(document, [["version", "版本"], ["favorite", "收藏"]], value || "version");
  }
  if (type === "image-generation" && field === "mode") {
    return createSelect(document, [["pair", "按组配对"], ["combine", "组合"]], value || "pair");
  }
  if (type === "image-generation" && field === "inputMode") {
    return createSelect(document, [["once", "每组一次"], ["per-image", "每张图分别处理"]], value || "once");
  }
  if (type === "result-selection" && field === "mode") {
    return createSelect(document, [["ordinal", "指定序号"], ["all", "全部结果"]], value || "ordinal");
  }
  if (type === "image-generation" && field === "transparentBackground") {
    const input = createInput(document, "checkbox");
    input.checked = value === true;
    return input;
  }
  if (type === "image-generation" && ["repeatCount", "maxItems"].includes(field)
    || type === "local-refinement" && ["rows", "cols", "overlap"].includes(field)
    || type === "result-selection" && ["ordinal", "maxResultsPerItem"].includes(field)) {
    return createInput(document, "number", value);
  }
  if (type === "image-generation" && field === "promptTemplate"
    || type === "local-refinement" && field === "promptTemplate"
    || type === "parameter-input" && field === "values") {
    return createTextarea(document, value);
  }
  return createInput(document, "text", value);
}

function valueFromControl(type, field, control) {
  if (type === "image-generation" && field === "transparentBackground") return control.checked === true;
  if (type === "image-generation" && ["repeatCount", "maxItems"].includes(field)
    || type === "local-refinement" && ["rows", "cols", "overlap"].includes(field)
    || type === "result-selection" && ["ordinal", "maxResultsPerItem"].includes(field)) {
    return control.value === "" ? "" : Number(control.value);
  }
  if (type === "parameter-input" && field === "values") {
    return String(control.value).split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
  }
  return control.value;
}

function endpointOptions(nodes, direction) {
  const values = [];
  for (const node of nodes) {
    const ports = PORTS[node.type]?.[direction] || [];
    for (const portId of ports) {
      const endpoint = { nodeId: node.nodeId, portId };
      values.push([JSON.stringify(endpoint), `${node.nodeId} · ${portId}`]);
    }
  }
  return values;
}

function runNodeMap(run) {
  return new Map((Array.isArray(run.nodes) ? run.nodes : []).map((node) => [node.nodeId, node]));
}

function candidateId(candidate) {
  if (typeof candidate === "string") return candidate;
  return typeof candidate?.candidateId === "string" ? candidate.candidateId
    : typeof candidate?.assetId === "string" ? candidate.assetId
      : typeof candidate?.versionId === "string" ? candidate.versionId
        : typeof candidate?.id === "string" ? candidate.id
          : typeof candidate?.nodeId === "string" ? candidate.nodeId : "";
}

function candidateLabel(candidate, id) {
  return typeof candidate === "string" ? candidate
    : String(candidate?.title || candidate?.name || id);
}

function manualCandidates(run, nodeId) {
  const graph = run.snapshot?.graph;
  if (!graph) return [];
  const states = runNodeMap(run);
  const incoming = graph.edges.filter((edge) => edge.to.nodeId === nodeId && edge.to.portId === "candidates");
  return incoming.flatMap((edge) => {
    const output = states.get(edge.from.nodeId)?.output?.[edge.from.portId];
    return Array.isArray(output) ? output : [];
  }).map((candidate) => ({ id: candidateId(candidate), label: candidateLabel(candidate, candidateId(candidate)) })).filter(({ id }) => id);
}

function statusLabel(value) {
  return STATUS_LABELS[value] || value || "状态未知";
}

export function createCreativeFlowPanel({ document, onAction = () => {} } = {}) {
  if (!document?.createElement || typeof onAction !== "function") throw new TypeError("创作流程面板依赖无效。");

  function send(action, payload) {
    return onAction(action, payload);
  }

  function addConfigField(card, flow, node, field, labelText) {
    if (!CONFIG_FIELDS[node.type]?.includes(field)) return;
    const control = fieldControl(document, node.type, field, fieldValue(node.config, field));
    setData(control, "node-config", `${node.nodeId}:${field}`);
    control.addEventListener("change", () => send("creative-flow:update-node", {
      flowId: flow.flowId,
      nodeId: node.nodeId,
      patch: { config: { [field]: valueFromControl(node.type, field, control) } }
    }));
    card.append(createField(document, labelText, control, "wb-field wb-field--wide"));
  }

  function renderNodeConfig(card, flow, node) {
    if (node.type === "reference-input") {
      addConfigField(card, flow, node, "sourceType", "来源类型");
      addConfigField(card, flow, node, "sourceId", "版本或收藏编号");
      addConfigField(card, flow, node, "sha256", "图像 SHA-256");
    } else if (node.type === "parameter-input") {
      addConfigField(card, flow, node, "name", "变量名称");
      addConfigField(card, flow, node, "values", "变量候选值（每行一个）");
    } else if (node.type === "image-generation") {
      addConfigField(card, flow, node, "promptTemplate", "提示词模板（保留原文）");
      addConfigField(card, flow, node, "mode", "变量组合");
      addConfigField(card, flow, node, "repeatCount", "重复次数");
      addConfigField(card, flow, node, "inputMode", "参考图输入方式");
      addConfigField(card, flow, node, "maxItems", "单次项目上限");
      addConfigField(card, flow, node, "aspectRatio", "画面比例");
      addConfigField(card, flow, node, "transparentBackground", "透明背景");
    } else if (node.type === "manual-selection") {
      card.append(createElement(document, "p", "wb-content__copy", "此节点会等待用户明确选择候选图。"));
    } else if (node.type === "result-selection") {
      addConfigField(card, flow, node, "mode", "筛选方式");
      addConfigField(card, flow, node, "ordinal", "结果序号");
      addConfigField(card, flow, node, "maxResultsPerItem", "每项最多结果数");
    } else if (node.type === "local-refinement") {
      addConfigField(card, flow, node, "rows", "精修行数（总格数最多 16）");
      addConfigField(card, flow, node, "cols", "精修列数");
      addConfigField(card, flow, node, "overlap", "切片重叠像素");
      addConfigField(card, flow, node, "promptTemplate", "精修提示词（保留原文）");
    } else if (node.type === "delivery-output") {
      addConfigField(card, flow, node, "name", "交付名称");
    }
  }

  function renderDiagram(section, flow) {
    if (!flow.nodes.length) return;
    const viewport = createElement(document, "div", "wb-flow-viewport");
    viewport.setAttribute("aria-label", "流程图，方向键可移动节点");
    const layer = createElement(document, "div", "wb-flow-layer");
    if (!layer.style) return;
    const offsetX = 24 - Math.min(0, ...flow.nodes.map(({ position }) => position.x));
    const offsetY = 24 - Math.min(0, ...flow.nodes.map(({ position }) => position.y));
    const size = { width: 134, height: 48 };
    const positions = new Map(flow.nodes.map(({ nodeId, position }) => [nodeId, position]));
    const links = flow.edges.map((edge) => {
      const line = createElement(document, "span", "wb-flow-link");
      line.setAttribute("aria-hidden", "true");
      layer.append(line);
      return { edge, line };
    });
    function drawLinks() {
      for (const { edge, line } of links) {
        const from = positions.get(edge.from.nodeId);
        const to = positions.get(edge.to.nodeId);
        if (!from || !to) continue;
        const x = from.x + size.width;
        const dx = to.x - x;
        const dy = to.y - from.y;
        line.style.left = `${x + offsetX}px`;
        line.style.top = `${from.y + offsetY + size.height / 2}px`;
        line.style.width = `${Math.hypot(dx, dy)}px`;
        line.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
      }
    }
    layer.style.width = `${Math.max(...flow.nodes.map(({ position }) => position.x)) + offsetX + size.width + 32}px`;
    layer.style.height = `${Math.max(...flow.nodes.map(({ position }) => position.y)) + offsetY + size.height + 32}px`;
    for (const node of flow.nodes) {
      const chip = createElement(document, "button", "wb-flow-node", nodeLabel(node.type));
      chip.type = "button";
      chip.setAttribute("aria-label", `${nodeLabel(node.type)}，${node.nodeId}`);
      chip.style.width = `${size.width}px`;
      chip.style.height = `${size.height}px`;
      function draw(position) {
        positions.set(node.nodeId, position);
        chip.style.left = `${position.x + offsetX}px`;
        chip.style.top = `${position.y + offsetY}px`;
        drawLinks();
      }
      function save(position) {
        if (position.x === node.position.x && position.y === node.position.y) return;
        send("creative-flow:update-node", { flowId: flow.flowId, nodeId: node.nodeId, patch: { position } });
      }
      let drag;
      chip.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        chip.setPointerCapture(event.pointerId);
      });
      chip.addEventListener("pointermove", (event) => {
        if (drag?.id !== event.pointerId) return;
        draw({ x: node.position.x + event.clientX - drag.x, y: node.position.y + event.clientY - drag.y });
      });
      chip.addEventListener("pointerup", (event) => {
        if (drag?.id !== event.pointerId) return;
        drag = null;
        save(positions.get(node.nodeId));
      });
      chip.addEventListener("pointercancel", () => { drag = null; draw(node.position); });
      chip.addEventListener("keydown", (event) => {
        const delta = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[event.key];
        if (!delta) return;
        event.preventDefault();
        save({ x: node.position.x + delta[0], y: node.position.y + delta[1] });
      });
      draw(node.position);
      layer.append(chip);
    }
    viewport.append(layer);
    section.append(viewport);
  }

  function renderNodes(section, flow) {
    const group = createElement(document, "div", "wb-studio-list");
    for (const node of flow.nodes) {
      const card = createElement(document, "article", "wb-studio-card wb-studio-card--stage");
      setData(card, "node-id", node.nodeId);
      const header = createElement(document, "div", "wb-studio-actions");
      header.append(createElement(document, "h3", "wb-studio-card__title", `${nodeLabel(node.type)} · ${node.nodeId}`));
      header.append(createButton(document, "creative-flow:remove-node", "移除节点", () => send("creative-flow:remove-node", {
        flowId: flow.flowId,
        nodeId: node.nodeId
      })));
      card.append(header);
      card.append(createElement(document, "p", "wb-content__copy", `位置 ${node.position.x}, ${node.position.y}`));
      let pointerStart = null;
      card.addEventListener("pointerdown", (event) => {
        const target = event.target;
        if (event.button !== undefined && event.button !== 0) return;
        if (target !== card && (target?.closest?.("button,input,select,textarea,a")
          || ["BUTTON", "INPUT", "SELECT", "TEXTAREA", "A"].includes(target?.tagName))) return;
        if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        pointerStart = {
          pointerId: event.pointerId,
          clientX: event.clientX,
          clientY: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY
        };
        card.setPointerCapture?.(event.pointerId);
        event.preventDefault?.();
      });
      card.addEventListener("pointermove", (event) => {
        if (!pointerStart || (event.pointerId !== undefined && event.pointerId !== pointerStart.pointerId)
          || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        pointerStart.lastX = event.clientX;
        pointerStart.lastY = event.clientY;
      });
      card.addEventListener("pointerup", (event) => {
        if (!pointerStart || (event.pointerId !== undefined && event.pointerId !== pointerStart.pointerId)) return;
        const position = {
          x: node.position.x + (Number.isFinite(event.clientX) ? event.clientX : pointerStart.lastX) - pointerStart.clientX,
          y: node.position.y + (Number.isFinite(event.clientY) ? event.clientY : pointerStart.lastY) - pointerStart.clientY
        };
        pointerStart = null;
        if (position.x === node.position.x && position.y === node.position.y) return;
        send("creative-flow:update-node", { flowId: flow.flowId, nodeId: node.nodeId, patch: { position } });
      });
      card.addEventListener("pointercancel", () => { pointerStart = null; });
      renderNodeConfig(card, flow, node);
      group.append(card);
    }
    if (flow.nodes.length === 0) group.append(createElement(document, "p", "wb-empty", "流程还没有节点。"));
    section.append(group);
  }

  function renderAddNode(section, flow) {
    const card = createElement(document, "section", "wb-studio-card");
    card.append(createElement(document, "h3", "wb-studio-card__title", "添加节点"));
    const typeSelect = createSelect(document, NODE_TYPES, "image-generation");
    setData(typeSelect, "field", "new-node-type");
    card.append(createField(document, "节点类型", typeSelect));
    card.append(createButton(document, "creative-flow:add-node", "添加到流程", () => {
      const type = typeSelect.value;
      if (!CONFIG_FIELDS[type]) return;
      send("creative-flow:add-node", {
        flowId: flow.flowId,
        type,
        position: { x: flow.nodes.length * 100, y: 0 },
        config: defaultConfig(type)
      });
    }));
    section.append(card);
  }

  function renderEdges(section, flow) {
    const card = createElement(document, "section", "wb-studio-card");
    card.append(createElement(document, "h3", "wb-studio-card__title", "流程连线"));
    const list = createElement(document, "div", "wb-studio-list");
    for (const edge of flow.edges) {
      const row = createElement(document, "div", "wb-studio-item");
      setData(row, "edge-id", edge.edgeId);
      row.append(createElement(document, "p", "wb-content__copy",
        `${edge.edgeId} · ${edge.from.nodeId}.${edge.from.portId} → ${edge.to.nodeId}.${edge.to.portId}`));
      const remove = createButton(document, "creative-flow:remove-edge", "移除连线", () => send("creative-flow:remove-edge", {
        flowId: flow.flowId,
        edgeId: edge.edgeId
      }));
      setData(remove, "edge-remove", edge.edgeId);
      row.append(remove);
      list.append(row);
    }
    if (flow.edges.length === 0) list.append(createElement(document, "p", "wb-empty", "还没有连线。"));
    card.append(list);
    const fromSelect = createSelect(document, endpointOptions(flow.nodes, "outputs"), "");
    const toSelect = createSelect(document, endpointOptions(flow.nodes, "inputs"), "");
    setData(fromSelect, "field", "edge-from");
    setData(toSelect, "field", "edge-to");
    card.append(createField(document, "起点端口", fromSelect));
    card.append(createField(document, "终点端口", toSelect));
    const error = createElement(document, "p", "wb-status");
    setData(error, "edge-error", "true");
    card.append(createButton(document, "creative-flow:add-edge", "添加连线", () => {
      try {
        const from = JSON.parse(fromSelect.value);
        const to = JSON.parse(toSelect.value);
        if (!flow.nodes.some(({ nodeId }) => nodeId === from.nodeId)
          || !flow.nodes.some(({ nodeId }) => nodeId === to.nodeId)) throw new TypeError("请先选择有效端口。");
        error.textContent = "";
        send("creative-flow:add-edge", { flowId: flow.flowId, from, to });
      } catch {
        error.textContent = "请选择有效的起点和终点端口。";
      }
    }));
    section.append(card);
  }

  function renderValidation(section, flow) {
    const card = createElement(document, "section", "wb-studio-card");
    card.append(createElement(document, "h3", "wb-studio-card__title", "运行预检"));
    let issues = [];
    let compiled = null;
    try {
      compiled = compileCreativeFlowGraph(flow);
    } catch (error) {
      issues = Array.isArray(error?.issues) ? error.issues : [{ message: "流程无法编译。", path: "" }];
    }
    const budget = createInput(document, "number", CREATIVE_FLOW_DEFAULT_RUN_BUDGET);
    budget.setAttribute("min", "1");
    budget.setAttribute("max", String(CREATIVE_FLOW_HARD_LIMIT));
    budget.setAttribute("step", "1");
    setData(budget, "field", "run-budget");
    card.append(createField(document, "本次运行预算（最多 200 项）", budget));
    const summary = createElement(document, "div", "wb-studio-list");
    setData(summary, "preflight", "true");
    card.append(summary);
    let preview = null;
    function updatePreflight() {
      summary.replaceChildren();
      preview = compiled
        ? previewCreativeFlowGraph(compiled, { runBudget: budget.value.trim() ? Number(budget.value) : Number.NaN })
        : null;
      if (issues.length > 0) {
        setData(card, "flow-valid", "false");
        for (const issue of issues) {
          const location = issue.nodeId ? `节点 ${issue.nodeId}` : issue.edgeId ? `连线 ${issue.edgeId}` : issue.path || "流程";
          const row = createElement(document, "p", "wb-status", `${location} · ${issue.message || "流程配置无效。"}`);
          if (issue.nodeId) setData(row, "validation-node", issue.nodeId);
          if (issue.edgeId) setData(row, "validation-edge", issue.edgeId);
          setData(row, "validation-code", issue.code || "invalid");
          summary.append(row);
        }
      } else if (preview) {
        summary.append(createElement(document, "p", "wb-status", `流程总计：${formatRange(preview.totalPlannedItemRange)}（预算 ${preview.runBudget ?? "无效"} / ${CREATIVE_FLOW_HARD_LIMIT} 项）`));
        for (const plan of preview.nodes) {
          const waiting = plan.waitingForSelection
            ? `；人工选片待定 ${formatRange(plan.pendingSelectionRange)}`
            : "";
          const row = createElement(document, "p", "wb-content__copy", `${plan.nodeId} · 计划 ${formatRange(plan.plannedItemRange)}${waiting}`);
          setData(row, "generation-plan", plan.nodeId);
          summary.append(row);
        }
        for (const issue of [...preview.errors, ...preview.warnings]) {
          const row = createElement(document, "p", "wb-status", issue.message);
          setData(row, "preflight-code", issue.code);
          summary.append(row);
        }
        if (preview.valid) summary.append(createElement(document, "p", "wb-status", "预检通过，可以开始运行。"));
        setData(card, "flow-valid", preview.valid ? "true" : "false");
      } else {
        setData(card, "flow-valid", "false");
      }
      start.disabled = !preview?.valid;
    }
    const start = createButton(document, "creative-flow:start", "开始运行", () => {
      updatePreflight();
      if (!preview?.valid) return;
      const payload = { flowId: flow.flowId, runBudget: preview.runBudget };
      if (section.currentData?.inputSummary !== undefined) payload.inputSummary = section.currentData.inputSummary;
      send("creative-flow:start", payload);
    });
    card.append(start);
    budget.addEventListener("input", updatePreflight);
    budget.addEventListener("change", updatePreflight);
    updatePreflight();
    section.append(card);
  }

  function renderRunNode(card, flow, run, nodeState) {
    const row = createElement(document, "section", "wb-studio-item");
    setData(row, "run-node-id", nodeState.nodeId);
    setData(row, "node-status", nodeState.status);
    row.append(createElement(document, "h4", "wb-studio-card__title", `${nodeLabel(nodeState.type)} · ${nodeState.nodeId}`));
    row.append(createElement(document, "p", "wb-content__copy", statusLabel(nodeState.status)));
    if (run.status === "completed" && ["completed", "confirmed"].includes(nodeState.status)
      && !["reference-input", "parameter-input"].includes(nodeState.type)) {
      row.append(createButton(document, "creative-flow:start-from-node", "从此节点开始新运行", () => send("creative-flow:start-from-node", {
        runId: run.runId, nodeId: nodeState.nodeId
      })));
    }
    if (nodeState.error) row.append(createElement(document, "p", "wb-status", nodeState.error));
    if (nodeState.status === "waiting-output" && nodeState.operation?.kind === "refinement"
      && typeof nodeState.operation.jobId === "string") {
      row.append(createButton(document, "creative-flow:open-refinement-job", "继续精修与合成", () => send("creative-flow:open-refinement-job", {
        runId: run.runId,
        nodeId: nodeState.nodeId,
        jobId: nodeState.operation.jobId
      })));
    }
    if (nodeState.status === "awaiting-selection") {
      const choices = createElement(document, "div", "wb-studio-choices");
      const selected = [];
      for (const candidate of manualCandidates(run, nodeState.nodeId)) {
        const checkbox = createInput(document, "checkbox");
        checkbox.value = candidate.id;
        setData(checkbox, "candidate-id", candidate.id);
        choices.append(createField(document, candidate.label, checkbox, "wb-field wb-field--inline"));
        selected.push(checkbox);
      }
      row.append(choices);
      row.append(createButton(document, "creative-flow:select", "确认选片", () => {
        const selection = selected.filter((input) => input.checked).map((input) => input.value);
        if (selection.length > 0) send("creative-flow:select", { runId: run.runId, nodeId: nodeState.nodeId, selection });
      }));
    }
    if (["submission-unknown", "interrupted"].includes(nodeState.status)) {
      const output = createTextarea(document, "{}");
      setData(output, "field", `reconcile-output:${nodeState.nodeId}`);
      row.append(createField(document, "已核实完成时的输出 JSON", output, "wb-field wb-field--wide"));
      const error = createElement(document, "p", "wb-status");
      row.append(error);
      row.append(createButton(document, "creative-flow:reconcile", "确认已完成", () => {
        try {
          const value = JSON.parse(output.value || "{}");
          send("creative-flow:reconcile", { runId: run.runId, nodeId: nodeState.nodeId, resolution: { status: "completed", output: value } });
          error.textContent = "";
        } catch {
          error.textContent = "输出内容必须是有效 JSON。";
        }
      }, { "data-resolution": "completed" }));
      row.append(createButton(document, "creative-flow:reconcile", "已核实未提交", () => send("creative-flow:reconcile", {
        runId: run.runId,
        nodeId: nodeState.nodeId,
        resolution: { status: "not-submitted" }
      }), { "data-resolution": "not-submitted" }));
    }
    if (nodeState.status === "failed" && nodeState.safeToRetry === true) {
      row.append(createButton(document, "creative-flow:retry-node", "安全重试此节点", () => send("creative-flow:retry-node", {
        runId: run.runId,
        nodeId: nodeState.nodeId
      })));
    }
    card.append(row);
  }

  function renderRuns(section, flow, runs) {
    const panel = createElement(document, "section", "wb-studio-section");
    panel.append(createElement(document, "h2", "wb-section-title", "运行记录"));
    const flowRuns = runs.filter((run) => run.flowId === flow.flowId);
    if (flowRuns.length === 0) panel.append(createElement(document, "p", "wb-empty", "暂无运行记录。"));
    for (const run of flowRuns) {
      const card = createElement(document, "article", "wb-studio-card");
      setData(card, "run-id", run.runId);
      card.append(createElement(document, "h3", "wb-studio-card__title", `运行 ${run.runId} · ${statusLabel(run.status)}`));
      const states = Array.isArray(run.nodes) ? run.nodes : [];
      const needsReconciliation = states.some(({ status }) => ["submission-unknown", "interrupted"].includes(status));
      const waitingForSelection = states.some(({ status }) => status === "awaiting-selection");
      const hasFailure = states.some(({ status }) => status === "failed");
      if (!needsReconciliation && !waitingForSelection && !hasFailure && run.status === "running") {
        card.append(createButton(document, "creative-flow:pause", "暂停", () => send("creative-flow:pause", { runId: run.runId })));
      }
      if (!needsReconciliation && !waitingForSelection && !hasFailure && ["ready", "paused"].includes(run.status)) {
        card.append(createButton(document, "creative-flow:resume", "恢复运行", () => send("creative-flow:resume", { runId: run.runId })));
      }
      for (const nodeState of states) renderRunNode(card, flow, run, nodeState);
      panel.append(card);
    }
    section.append(panel);
  }

  function render(container, data = {}) {
    if (!container?.replaceChildren) throw new TypeError("创作流程面板容器无效。");
    const model = data || {};
    const flows = Array.isArray(model.flows) ? model.flows : [];
    const activeFlow = flows.find((flow) => flow.flowId === model.activeFlowId) || null;
    const section = createElement(document, "section", "wb-studio-section");
    section.currentData = model;
    section.append(createElement(document, "h2", "wb-section-title", "创作流程"));

    const flowControls = createElement(document, "section", "wb-studio-card");
    const flowOptions = flows.map(({ flowId, name }) => [flowId, name || flowId]);
    const flowSelect = createSelect(document, flowOptions, activeFlow?.flowId || "");
    setData(flowSelect, "field", "active-flow");
    flowSelect.addEventListener("change", () => {
      if (flowSelect.value) send("creative-flow:switch", { flowId: flowSelect.value });
    });
    flowControls.append(createField(document, "当前流程", flowSelect));
    const projectId = model.activeProjectId || model.projectId || model.project?.id || "";
    const flowName = createInput(document, "text");
    setData(flowName, "field", "new-flow-name");
    flowControls.append(createField(document, "新流程名称", flowName));
    const createFlow = createButton(document, "creative-flow:create", "新建流程", () => {
      const name = String(flowName.value || "").trim();
      if (projectId && name) send("creative-flow:create", { projectId, name });
    });
    createFlow.disabled = !projectId;
    flowControls.append(createFlow);
    const legacyTemplates = Array.isArray(model.legacyTemplates) ? model.legacyTemplates : [];
    if (projectId && legacyTemplates.length) {
      const options = legacyTemplates.map((template, index) => [String(index), `${template.name} · 修订 ${template.revision}`]);
      const legacySelect = createSelect(document, [["", "请选择"], ...options], "");
      setData(legacySelect, "field", "legacy-template");
      const convert = createButton(document, "creative-flow:convert-legacy-template", "复制为图形流程", () => {
        if (legacySelect.value === "") return;
        const selected = legacyTemplates[Number(legacySelect.value)];
        if (selected) send("creative-flow:convert-legacy-template", { projectId, templateId: selected.templateId, revision: selected.revision });
      });
      convert.disabled = true;
      legacySelect.addEventListener("change", () => { convert.disabled = legacySelect.value === ""; });
      flowControls.append(createField(document, "旧工作流模板", legacySelect), convert,
        createElement(document, "p", "wb-content__copy", "复制会在当前项目创建可编辑的新流程，旧模板可继续使用。"));
    }
    if (activeFlow) {
      flowControls.append(createButton(document, "creative-flow:duplicate-template", "复制为模板", () => send("creative-flow:duplicate-template", { flowId: activeFlow.flowId })));
      const undo = createButton(document, "creative-flow:undo", "撤销", () => send("creative-flow:undo", { flowId: activeFlow.flowId }));
      undo.disabled = model.canUndo !== true;
      const redo = createButton(document, "creative-flow:redo", "重做", () => send("creative-flow:redo", { flowId: activeFlow.flowId }));
      redo.disabled = model.canRedo !== true;
      flowControls.append(undo, redo);
    }
    section.append(flowControls);

    if (!activeFlow) {
      section.append(createElement(document, "p", "wb-empty", "请选择或新建一个流程。"));
      container.replaceChildren(section);
      return;
    }

    renderAddNode(section, activeFlow);
    renderDiagram(section, activeFlow);
    renderNodes(section, activeFlow);
    renderEdges(section, activeFlow);
    renderValidation(section, activeFlow);
    renderRuns(section, activeFlow, Array.isArray(model.runs) ? model.runs : []);
    container.replaceChildren(section);
  }

  return Object.freeze({ render });
}
