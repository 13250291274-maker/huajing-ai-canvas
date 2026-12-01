/**
 * 杰视帮画布｜v1.6.0 运镜导演
 * 加载顺序：index.html body 末尾，在 canvasBooster.js / commandDeck.js 之后加载。
 * 职责：开启后自动巡览运行中任务节点，批次结束拉远全景，失败节点推近特写，镜像冷却时驻留。
 * 约束：只改 .react-flow__viewport 的 transform 与节点上的 data-* 钩子，不碰 React 状态。
 */
(() => {
  "use strict";
  if (typeof document === "undefined") return;

  const CINEMA_KEY = "jsbCinema";
  const CYCLE_MS = 4000;
  const GLIDE_MS = 900;
  const ACTIVE_STATUSES = new Set(["queued", "sending", "generating"]);
  const FOCUS_ZOOM = 1.15;
  const FAILED_ZOOM = 1.35;
  const FAILED_HOLD_MS = 6000;
  const OVERVIEW_PADDING = 80;

  const state = {
    on: false,
    button: null,
    timer: 0,
    index: 0,
    statuses: new Map(),
    hadActive: false,
    cooldownHold: false,
    lastCooldown: 0
  };

  function toast(message, options) {
    if (typeof globalThis.__jsbToast === "function") globalThis.__jsbToast(message, options);
  }

  function reducedMotion() {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  }

  function nodeId(node) {
    return node?.getAttribute?.("data-id") || node?.getAttribute?.("data-nodeid") || "";
  }

  function statusOf(node) {
    return node?.querySelector?.(".task-card .task-status")?.getAttribute?.("data-status") || "idle";
  }

  function taskNodes() {
    return [...document.querySelectorAll(".react-flow__node")].filter((node) => node.querySelector(".task-card"));
  }

  function paneEl() {
    return document.querySelector(".react-flow");
  }

  function viewportEl() {
    return document.querySelector(".react-flow__viewport");
  }

  // 节点位置取自它自身的 translate（flow 坐标），与 viewport 的 transform 解耦。
  function nodeOffset(node) {
    const computed = globalThis.getComputedStyle?.(node)?.transform;
    if (computed && computed !== "none") {
      const matched = computed.match(/matrix\(([^)]+)\)/);
      if (matched) {
        const parts = matched[1].split(",").map((value) => Number(value.trim()));
        if (parts.length >= 6 && Number.isFinite(parts[4]) && Number.isFinite(parts[5])) return { x: parts[4], y: parts[5] };
      }
    }
    const inline = node?.style?.transform || "";
    const matched = inline.match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/);
    return matched ? { x: Number(matched[1]), y: Number(matched[2]) } : null;
  }

  function applyCamera(viewport, centerX, centerY, zoom, pane) {
    const x = pane.clientWidth / 2 - centerX * zoom;
    const y = pane.clientHeight / 2 - centerY * zoom;
    viewport.style.transition = reducedMotion() ? "none" : `transform ${GLIDE_MS}ms cubic-bezier(.2, .8, .3, 1)`;
    viewport.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  }

  function focusNode(node, zoom) {
    const pane = paneEl();
    const viewport = viewportEl();
    const offset = nodeOffset(node);
    if (!pane || !viewport || !offset) return;
    applyCamera(viewport, offset.x + node.offsetWidth / 2, offset.y + node.offsetHeight / 2, zoom, pane);
  }

  function overview() {
    const pane = paneEl();
    const viewport = viewportEl();
    const nodes = taskNodes();
    if (!pane || !viewport || !nodes.length) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of nodes) {
      const offset = nodeOffset(node);
      if (!offset) continue;
      minX = Math.min(minX, offset.x);
      minY = Math.min(minY, offset.y);
      maxX = Math.max(maxX, offset.x + node.offsetWidth);
      maxY = Math.max(maxY, offset.y + node.offsetHeight);
    }
    if (!Number.isFinite(minX)) return;
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const zoom = Math.max(0.3, Math.min(1, Math.min(
      (pane.clientWidth - OVERVIEW_PADDING * 2) / width,
      (pane.clientHeight - OVERVIEW_PADDING * 2) / height
    )));
    applyCamera(viewport, (minX + maxX) / 2, (minY + maxY) / 2, zoom, pane);
  }

  function flagFailed(node) {
    if (!node) return;
    node.setAttribute("data-jsb-cinema", "failed");
    window.setTimeout(() => node.removeAttribute("data-jsb-cinema"), FAILED_HOLD_MS);
    focusNode(node, FAILED_ZOOM);
  }

  function countStatuses(nodes) {
    let completed = 0;
    let failed = 0;
    for (const node of nodes) {
      const status = statusOf(node);
      if (status === "completed") completed += 1;
      else if (status === "failed") failed += 1;
    }
    return { completed, failed };
  }

  function reportBatch(nodes) {
    const { completed, failed } = countStatuses(nodes);
    const parts = [`完成 ${completed} 张`];
    if (failed > 0) parts.push(`失败 ${failed} 张`);
    toast(`🎬 本批结束，已拉远全景：${parts.join("，")}`, { type: failed > 0 ? "warning" : "success", duration: 4200 });
  }

  function tick() {
    const nodes = taskNodes();
    const statuses = new Map();
    for (const node of nodes) {
      const id = nodeId(node);
      if (!id) continue;
      const status = statusOf(node);
      const previous = state.statuses.get(id);
      if (previous && previous !== status && status === "failed") flagFailed(node);
      statuses.set(id, status);
    }
    state.statuses = statuses;

    if (state.cooldownHold) {
      const failed = nodes.find((node) => statusOf(node) === "failed");
      if (failed) focusNode(failed, FAILED_ZOOM);
      return;
    }

    const active = nodes.filter((node) => ACTIVE_STATUSES.has(statusOf(node)));
    if (active.length) {
      state.hadActive = true;
      const node = active[state.index % active.length];
      state.index += 1;
      focusNode(node, FOCUS_ZOOM);
      return;
    }
    if (state.hadActive) {
      state.hadActive = false;
      overview();
      reportBatch(nodes);
    }
  }

  function formatRemaining(milliseconds) {
    const total = Math.max(0, Math.ceil(milliseconds / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = String(total % 60).padStart(2, "0");
    return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
  }

  function onFleetEvent(event) {
    const until = Number(event?.detail?.cooldownUntil) || 0;
    if (until <= Date.now()) {
      state.cooldownHold = false;
      return;
    }
    state.cooldownHold = true;
    const failed = taskNodes().find((node) => statusOf(node) === "failed");
    if (failed) flagFailed(failed);
    if (state.lastCooldown !== until) {
      state.lastCooldown = until;
      toast(`❄ 镜像冷却中，约 ${formatRemaining(until - Date.now())} 后自动恢复`, { type: "warning", duration: 4200 });
    }
  }

  function updateButton() {
    const button = state.button;
    if (!button) return;
    button.dataset.cinemaOn = state.on ? "1" : "0";
    button.textContent = state.on ? "🎬 运镜中" : "🎬 运镜";
    button.title = state.on ? "点击关闭自动运镜" : "点击开启自动运镜：巡览运行中任务";
    button.setAttribute("aria-pressed", String(state.on));
  }

  function setEnabled(on) {
    state.on = Boolean(on);
    try {
      globalThis.localStorage?.setItem(CINEMA_KEY, state.on ? "1" : "0");
    } catch {
      // 隐私模式下无法持久化时仍保留本次开关状态。
    }
    updateButton();
    if (state.timer) {
      window.clearInterval(state.timer);
      state.timer = 0;
    }
    if (!state.on) return;
    state.index = 0;
    state.hadActive = false;
    state.timer = window.setInterval(tick, CYCLE_MS);
    window.setTimeout(tick, 300);
  }

  function ensureButton() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions || state.button?.isConnected) return;
    const button = document.createElement("button");
    button.id = "jsb-cinema-toggle";
    button.className = "topbar-tool-button jsb-cinema-toggle";
    button.type = "button";
    button.dataset.cinemaToggle = "1";
    button.addEventListener("click", () => setEnabled(!state.on));
    actions.append(button);
    state.button = button;
    updateButton();
  }

  function readEnabled() {
    try {
      return globalThis.localStorage?.getItem(CINEMA_KEY) === "1";
    } catch {
      return false;
    }
  }

  function scan() {
    ensureButton();
  }

  function init() {
    scan();
    setEnabled(readEnabled());
    document.addEventListener("jsb-fleet-event", onFleetEvent);
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) scheduler.register("cinema", scan, { selectors: [".topbar-actions"] });
    else {
      const observer = new MutationObserver(scan);
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
    }
  }

  globalThis.__jsbCinema = {
    toggle: setEnabled,
    isOn: () => state.on,
    overview
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
