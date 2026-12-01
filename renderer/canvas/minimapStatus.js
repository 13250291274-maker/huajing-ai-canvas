(() => {
  "use strict";

  const MINIMAP_STATUS_CLASSES = Object.freeze({
    queued: "jsb-minimap-queued",
    running: "jsb-minimap-running",
    failed: "jsb-minimap-failed",
    completed: "jsb-minimap-completed",
    idle: "jsb-minimap-idle"
  });
  const MINIMAP_CLASS_NAMES = Object.freeze(Object.values(MINIMAP_STATUS_CLASSES));

  // 与 statusFocus.js 共用同一份状态分组规则，避免两处规则各自演进。
  const { statusGroup } = globalThis.__jsbPolicyUtils || {};
  if (typeof statusGroup !== "function") throw new Error("policyUtils.js 未加载：minimapStatus 依赖共享工具层");

  function statusToMinimapClass(status) {
    return MINIMAP_STATUS_CLASSES[statusGroup(status) || "idle"];
  }

  const api = { MINIMAP_STATUS_CLASSES, statusGroup, statusToMinimapClass };
  globalThis.__jsbMinimapStatus = api;
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  let scanQueued = false;

  function domStatusGroup(status) {
    return globalThis.__jsbStatusFocus?.statusGroup?.(status) || statusGroup(status);
  }

  function domStatusClass(status) {
    return MINIMAP_STATUS_CLASSES[domStatusGroup(status) || "idle"];
  }

  function nodeId(node) {
    return node?.getAttribute?.("data-id") || node?.getAttribute?.("data-nodeid") || "";
  }

  function resolvePairs(canvasNodes, minimapNodes) {
    const minimapById = new Map(
      minimapNodes
        .map((node) => [nodeId(node), node])
        .filter(([id]) => id)
    );
    if (minimapById.size === canvasNodes.length && canvasNodes.every((node) => minimapById.has(nodeId(node)))) {
      return canvasNodes.map((node) => [node, minimapById.get(nodeId(node))]);
    }
    if (canvasNodes.length !== minimapNodes.length) return null;
    return canvasNodes.map((node, index) => [node, minimapNodes[index]]);
  }

  function clearClasses(nodes) {
    nodes.forEach((node) => MINIMAP_CLASS_NAMES.forEach((name) => { if (node.classList.contains(name)) node.classList.remove(name); }));
  }

  function scan() {
    scanQueued = false;
    const minimapNodes = [...document.querySelectorAll(".react-flow__minimap-node")];
    if (!minimapNodes.length) return;
    const canvasNodes = [...document.querySelectorAll(".react-flow__node")];
    const pairs = resolvePairs(canvasNodes, minimapNodes);
    if (!pairs) { clearClasses(minimapNodes); return; }
    for (const [canvasNode, minimapNode] of pairs) {
      const status = canvasNode.querySelector(".task-card .task-status")?.getAttribute("data-status");
      const desired = status == null ? null : domStatusClass(status);
      for (const name of MINIMAP_CLASS_NAMES) {
        const active = name === desired;
        if (minimapNode.classList.contains(name) !== active) minimapNode.classList.toggle(name, active);
      }
    }
  }

  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    window.setTimeout(scan, 0);
  }

  function installMinimapClick() {
    if (globalThis.__jsbMinimapClickInstalled || !document.body) return;
    globalThis.__jsbMinimapClickInstalled = true;
    document.addEventListener("click", (event) => {
      const minimapNode = event.target?.closest?.(".react-flow__minimap-node");
      if (!minimapNode) return;
      const canvasNodes = [...document.querySelectorAll(".react-flow__node")];
      const minimapNodes = [...document.querySelectorAll(".react-flow__minimap-node")];
      const pairs = resolvePairs(canvasNodes, minimapNodes);
      if (!pairs) return;
      const pair = pairs.find(([, node]) => node === minimapNode);
      if (!pair) return;
      const [canvasNode] = pair;
      const status = canvasNode.querySelector(".task-card .task-status")?.getAttribute("data-status");
      const focus = globalThis.__jsbStatusFocus;
      if (focus?.focusGroup) focus.focusGroup(statusGroup(status) || "all", canvasNode);
    });
  }

  function init() {
    if (globalThis.__jsbMinimapStatusUiInstalled || !document.body) return;
    globalThis.__jsbMinimapStatusUiInstalled = true;
    scan();
    installMinimapClick();
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("minimapStatus", scan, { selectors: [".react-flow__minimap-node", ".react-flow__node", ".task-status"] });
      return;
    }
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "data-status"]
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
