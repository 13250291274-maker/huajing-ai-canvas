(() => {
  "use strict";

  const FOCUS_FILTERS = ["all", "queued", "running", "failed", "completed"];
  const FOCUS_LABELS = { all: "全部", queued: "排队", running: "运行中", failed: "失败", completed: "完成" };

  // 共享工具层（minimapStatus.js 等模块用的是同一份状态分组规则）。
  const { statusGroup } = globalThis.__jsbPolicyUtils || {};
  if (typeof statusGroup !== "function") throw new Error("policyUtils.js 未加载：statusFocus 依赖共享工具层");

  function statusValue(item) {
    if (typeof item === "string") return item;
    if (item?.status) return item.status;
    if (item?.dataset?.status) return item.dataset.status;
    return item?.querySelector?.(".task-status")?.getAttribute("data-status") || "";
  }

  function groupTaskStatuses(items) {
    const groups = { queued: [], running: [], failed: [], completed: [] };
    for (const item of Array.isArray(items) ? items : []) {
      const group = statusGroup(statusValue(item));
      if (group) groups[group].push(item);
    }
    return groups;
  }

  function countTaskStatuses(items) {
    const groups = groupTaskStatuses(items);
    return Object.fromEntries(Object.entries(groups).map(([key, values]) => [key, values.length]));
  }

  const api = { statusGroup, groupTaskStatuses, countTaskStatuses };
  globalThis.__jsbStatusFocus = api;
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof document === "undefined") return;

  let activeFilter = "all";
  let focusBar = null;
  let focusCanvas = null;
  let scanQueued = false;

  function toast(message, type = "info") {
    globalThis.__jsbToast?.(message, { type, duration: 3200 });
  }

  function reducedMotion() {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  }

  function canvasRoot() {
    return document.querySelector(".canvas-app") || document.querySelector(".flow-stage")?.closest(".canvas-app");
  }

  function taskNodes() {
    const nodes = [];
    const seen = new Set();
    document.querySelectorAll(".task-card").forEach((card) => {
      const node = card.closest(".react-flow__node") || card;
      if (seen.has(node)) return;
      seen.add(node);
      nodes.push(node);
    });
    return nodes;
  }

  function cardFor(node) {
    return node?.matches?.(".task-card") ? node : node?.querySelector?.(".task-card");
  }

  function nodeStatus(node) {
    return statusValue(cardFor(node));
  }

  function nodeLabel(node, index) {
    const card = cardFor(node);
    const title = card?.querySelector?.("[class*='task-title']")?.textContent?.trim();
    return title || node?.getAttribute?.("data-id") || `失败任务 ${index + 1}`;
  }

  function focusNode(node) {
    node?.scrollIntoView?.({ behavior: reducedMotion() ? "auto" : "smooth", block: "center", inline: "center" });
    node?.classList?.add("jsb-focus-target");
    window.setTimeout(() => node?.classList?.remove("jsb-focus-target"), 1600);
  }

  function renderFallback(nodes) {
    const panel = focusBar?.querySelector("[data-jsb-focus-fallback]");
    if (!panel) return;
    panel.replaceChildren();
    const note = document.createElement("span");
    note.className = "jsb-focus-fallback__note";
    note.textContent = "React Flow 未接受合成多选，逐项定位：";
    panel.append(note);
    nodes.forEach((node, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "jsb-focus-fallback__item";
      button.textContent = nodeLabel(node, index);
      button.title = "平移画布聚焦此失败任务";
      button.addEventListener("click", () => focusNode(node));
      panel.append(button);
    });
    panel.hidden = false;
  }

  function clearFallback() {
    const panel = focusBar?.querySelector("[data-jsb-focus-fallback]");
    if (panel) {
      panel.hidden = true;
      panel.replaceChildren();
    }
  }

  function dispatchMouseEvent(node, type) {
    let event;
    try {
      event = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, ctrlKey: true, metaKey: true });
    } catch {
      event = document.createEvent("MouseEvents");
      event.initMouseEvent(type, true, true, window, 1, 0, 0, 0, 0, true, false, false, false, 0, null);
    }
    node.dispatchEvent(event);
  }

  function selectFailedTasks() {
    const nodes = taskNodes().filter((node) => statusGroup(nodeStatus(node)) === "failed");
    if (nodes.length < 2) return;
    nodes.forEach((node) => ["mousedown", "mouseup", "click"].forEach((type) => dispatchMouseEvent(node, type)));
    window.setTimeout(() => {
      const selected = nodes.filter((node) => node.classList.contains("selected")).length;
      if (selected === nodes.length) {
        clearFallback();
        toast(`已选中 ${nodes.length} 个失败任务，可用批量工具重试`, "success");
        return;
      }
      renderFallback(nodes);
      toast("React Flow 未接受批量选中，已提供逐项聚焦", "warning");
    }, 80);
  }

  function setFilter(nextFilter) {
    activeFilter = FOCUS_FILTERS.includes(nextFilter) ? nextFilter : "all";
    const root = canvasRoot();
    if (focusCanvas && focusCanvas !== root) focusCanvas.removeAttribute("data-jsb-focus");
    focusCanvas = root;
    if (root) {
      if (activeFilter === "all") root.removeAttribute("data-jsb-focus");
      else root.setAttribute("data-jsb-focus", activeFilter);
    }
    if (activeFilter !== "failed") clearFallback();
    applyFocus();
    renderButtons(countTaskStatuses(taskNodes().map(cardFor)));
  }

  function applyFocus() {
    taskNodes().forEach((node) => {
      const dim = activeFilter !== "all" && statusGroup(nodeStatus(node)) !== activeFilter;
      node.classList.toggle("jsb-focus-dim", dim);
    });
  }

  // v1.5.0：供 minimapStatus.js 的点击联动调用——按状态过滤并定位到指定节点。
  function focusGroup(group, node) {
    const next = FOCUS_FILTERS.includes(group) ? group : "all";
    if (next !== "all" && activeFilter === next) {
      setFilter("all");
      return;
    }
    setFilter(next);
    if (next === "all") return;
    if (node && statusGroup(nodeStatus(node)) === next) {
      focusNode(node);
      return;
    }
    const first = taskNodes().find((item) => statusGroup(nodeStatus(item)) === next);
    if (first) focusNode(first);
  }

  function createFocusBar() {
    const bar = document.createElement("nav");
    bar.className = "jsb-focus-bar";
    bar.setAttribute("aria-label", "任务状态聚焦");
    bar.setAttribute("role", "toolbar");
    const filters = document.createElement("div");
    filters.className = "jsb-focus-bar__filters";
    FOCUS_FILTERS.forEach((filter) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "jsb-focus-filter";
      button.dataset.jsbFocusFilter = filter;
      button.setAttribute("aria-pressed", String(filter === activeFilter));
      const label = document.createElement("span");
      label.className = "jsb-focus-filter__label";
      label.textContent = FOCUS_LABELS[filter];
      const count = document.createElement("span");
      count.className = "jsb-focus-filter__count";
      count.dataset.jsbFocusCount = filter;
      count.textContent = "0";
      button.append(label, count);
      button.addEventListener("click", () => setFilter(filter));
      filters.append(button);
    });
    const select = document.createElement("button");
    select.type = "button";
    select.className = "jsb-focus-select-failed";
    select.dataset.jsbSelectFailed = "1";
    select.textContent = "☑ 全选失败任务";
    select.addEventListener("click", selectFailedTasks);
    const fallback = document.createElement("div");
    fallback.className = "jsb-focus-fallback";
    fallback.dataset.jsbFocusFallback = "1";
    fallback.hidden = true;
    bar.append(filters, select, fallback);
    return bar;
  }

  function renderButtons(counts) {
    if (!focusBar) return;
    FOCUS_FILTERS.forEach((filter) => {
      const button = focusBar.querySelector(`[data-jsb-focus-filter="${filter}"]`);
      const count = focusBar.querySelector(`[data-jsb-focus-count="${filter}"]`);
      const label = filter === "all" ? String(Object.values(counts).reduce((sum, value) => sum + value, 0)) : String(counts[filter]);
      if (count && count.textContent !== label) count.textContent = label;
      if (button) {
        button.setAttribute("aria-pressed", String(filter === activeFilter));
        button.classList.toggle("is-empty", filter !== "all" && counts[filter] === 0);
      }
    });
    const select = focusBar.querySelector("[data-jsb-select-failed]");
    if (select) select.hidden = activeFilter !== "failed" || counts.failed < 2;
  }

  function ensureUi() {
    const root = canvasRoot();
    if (!root) return;
    if (!focusBar || !focusBar.isConnected) focusBar = createFocusBar();
    if (focusBar.parentElement !== root) root.append(focusBar);
    focusCanvas = root;
    if (activeFilter === "all") root.removeAttribute("data-jsb-focus");
    else root.setAttribute("data-jsb-focus", activeFilter);
  }

  function scan() {
    ensureUi();
    const counts = countTaskStatuses(taskNodes().map(cardFor));
    renderButtons(counts);
    applyFocus();
  }

  function scheduleScan() {
    if (scanQueued || document.hidden) return;
    scanQueued = true;
    window.setTimeout(() => {
      scanQueued = false;
      scan();
    }, 0);
  }

  function onKeydown(event) {
    if (activeFilter !== "all" && event.key === "Escape") {
      event.preventDefault();
      setFilter("all");
    }
  }

  function init() {
    scan();
    document.addEventListener("keydown", onKeydown, true);
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("statusFocus", scan, { selectors: [".task-card", ".task-status"] });
    } else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "data-status"]
      });
    }
    document.addEventListener("visibilitychange", scheduleScan);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
