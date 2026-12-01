/**
 * 杰视帮等待可感知包：任务 HUD 层。
 * 职责：显示限流冷却倒计时、任务等待计时器与生成中骨架屏。
 * 加载顺序：index.html body 末尾在 platformPatch、canvasHooks、uiLayout、toast 之后加载。
 * 关系：沿用 platformPatch 的 .topbar-actions 注入位置和 uiLayout 的观察式钩子层，
 *       不 reparent React 节点；本层追加的元素会在 React 重渲染后自动重挂。
 */
(() => {
  "use strict";

  const WAITING_STATUSES = new Set(["queued", "sending", "generating"]);
  const RESULT_IMAGE_SELECTORS = ".task-card__result img, .task-result img, [data-result-image] img";
  const STATS_KEY = "jsbDailyStats";
  const FAILURE_DIAG_KEY = "jsbFailureDiagLog";
  const CRYSTAL_NS = "http://www.w3.org/2000/svg";
  const CRYSTAL_RADIUS = 16;
  const CRYSTAL_CIRCUMFERENCE = 2 * Math.PI * CRYSTAL_RADIUS;
  const CRYSTAL_STAGES = ["queued", "sending", "generating", "completed"];
  const CRYSTAL_LINGER_MS = 2600;
  const taskStates = new Map();
  const crystalLinger = new Map();
  // P0：扫描统一交给 domScheduler（单观察器 + 单帧合并 + 可见性暂停）。
  const scheduler = globalThis.__jsbDomScheduler || null;
  let tickOn = false;
  let scanQueued = false;
  let rateLimitUntil = 0;
  let rateLimitActive = false;
  let rateLimitInitialized = false;
  let rateLimitTicker = 0;
  let etaStats = null;
  let failureDiagLogs = [];

  function extensionApi() {
    return globalThis.chrome;
  }

  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = String(total % 60).padStart(2, "0");
    return `${String(minutes).padStart(2, "0")}:${seconds}`;
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = String(total % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  }

  // 钩子自身写入的 DOM 不应反过来触发扫描，交给调度器标记为静态区域。
  function markStatic(element) {
    scheduler?.markStatic?.(element);
    return element;
  }

  function removeHookElement(element, immediate) {
    if (!element || !element.isConnected || element.classList.contains("is-leaving")) return;
    if (immediate) {
      element.remove();
      return;
    }
    element.classList.add("is-leaving");
    window.setTimeout(() => element.remove(), 180);
  }

  function removeElapsed(card, immediate) {
    card.querySelectorAll(".jsb-elapsed").forEach((element) => removeHookElement(element, immediate));
  }

  function removeSkeleton(card, immediate) {
    card.querySelectorAll(".jsb-skeleton").forEach((element) => removeHookElement(element, immediate));
  }

  function domPositionHash(element) {
    const path = [];
    let current = element;
    while (current && current !== document.body) {
      let index = 0;
      let sibling = current;
      while (sibling.previousElementSibling) {
        sibling = sibling.previousElementSibling;
        index += 1;
      }
      path.unshift(`${current.tagName}:${index}`);
      current = current.parentElement;
    }
    return path.join("/");
  }

  function nodeKey(card) {
    const wrapper = card.closest(".react-flow__node");
    const nodeId = wrapper?.getAttribute("data-id") || wrapper?.getAttribute("data-nodeid");
    return nodeId ? `node:${nodeId}` : `dom:${domPositionHash(card)}`;
  }

  function ensureElapsed(card, status, since) {
    const statusElement = card.querySelector(".task-status");
    if (!statusElement) return;
    const existing = statusElement.querySelectorAll(".jsb-elapsed");
    const elapsed = statusElement.querySelector(".jsb-elapsed:not(.is-leaving)") || document.createElement("span");
    existing.forEach((element) => {
      if (element !== elapsed) removeHookElement(element, true);
    });
    const elapsedMs = Date.now() - since;
    const renderKey = JSON.stringify([status, formatElapsed(elapsedMs), elapsedMs >= 600000,
      elapsedMs >= 1800000, globalThis.__jsbEta?.computeEta(etaStats)]);
    if (elapsed.isConnected && elapsed.dataset.renderKey === renderKey) return;
    elapsed.dataset.renderKey = renderKey;
    elapsed.className = "jsb-elapsed";
    elapsed.replaceChildren(document.createTextNode(`⏱ 已等待 ${formatElapsed(elapsedMs)}`));
    elapsed.title = `已处于“${status}”状态 ${formatElapsed(elapsedMs)}`;
    elapsed.classList.toggle("jsb-elapsed--warn", elapsedMs >= 10 * 60 * 1000);
    elapsed.classList.toggle("jsb-elapsed--danger", elapsedMs >= 30 * 60 * 1000);
    elapsed.setAttribute("aria-hidden", "true");
    markStatic(elapsed);
    const eta = globalThis.__jsbEta?.computeEta(etaStats);
    if (eta) {
      const etaLabel = document.createElement("span");
      const verdict = globalThis.__jsbEta?.etaVerdict(elapsedMs, eta.etaMs) || "normal";
      etaLabel.className = `jsb-eta${verdict === "slow" ? " jsb-eta--slow" : ""}`;
      etaLabel.textContent = `预计 ${globalThis.__jsbEta.formatEta(eta.etaMs)}`;
      if (verdict === "slow") etaLabel.title = "已超过预估的 1.5 倍，可能被限流";
      elapsed.append(document.createTextNode(" · "), etaLabel);
    }
    if (!elapsed.isConnected) statusElement.append(elapsed);
  }

  // v1.6.0 时间晶体：任务卡右上角 40px 环形进度，分段着色 + 复用 __jsbEta 的预计剩余。
  function crystalGroup(status) {
    if (status === "completed") return "completed";
    if (status === "failed") return "failed";
    return WAITING_STATUSES.has(status) ? "running" : "idle";
  }

  function createCrystal() {
    const svg = document.createElementNS(CRYSTAL_NS, "svg");
    svg.setAttribute("class", "jsb-crystal");
    svg.setAttribute("data-jsb-crystal", "1");
    svg.setAttribute("viewBox", "0 0 40 40");
    svg.setAttribute("aria-hidden", "true");
    const track = document.createElementNS(CRYSTAL_NS, "circle");
    track.setAttribute("class", "jsb-crystal__track");
    track.setAttribute("cx", "20");
    track.setAttribute("cy", "20");
    track.setAttribute("r", String(CRYSTAL_RADIUS));
    const ticks = document.createElementNS(CRYSTAL_NS, "g");
    ticks.setAttribute("class", "jsb-crystal__ticks");
    for (let index = 1; index < CRYSTAL_STAGES.length; index += 1) {
      const angle = -Math.PI / 2 + (Math.PI * 2 * index) / CRYSTAL_STAGES.length;
      const line = document.createElementNS(CRYSTAL_NS, "line");
      line.setAttribute("x1", String(20 + Math.cos(angle) * 11));
      line.setAttribute("y1", String(20 + Math.sin(angle) * 11));
      line.setAttribute("x2", String(20 + Math.cos(angle) * 21));
      line.setAttribute("y2", String(20 + Math.sin(angle) * 21));
      ticks.append(line);
    }
    const progress = document.createElementNS(CRYSTAL_NS, "circle");
    progress.setAttribute("class", "jsb-crystal__progress");
    progress.setAttribute("cx", "20");
    progress.setAttribute("cy", "20");
    progress.setAttribute("r", String(CRYSTAL_RADIUS));
    progress.style.strokeDasharray = String(CRYSTAL_CIRCUMFERENCE);
    progress.style.strokeDashoffset = String(CRYSTAL_CIRCUMFERENCE);
    const label = document.createElementNS(CRYSTAL_NS, "text");
    label.setAttribute("class", "jsb-crystal__label");
    label.setAttribute("x", "20");
    label.setAttribute("y", "20");
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("dominant-baseline", "central");
    svg.append(track, ticks, progress, label);
    return markStatic(svg);
  }

  function remainingLabel(since) {
    const eta = globalThis.__jsbEta?.computeEta?.(etaStats);
    if (!eta?.etaMs) return "";
    const remaining = eta.etaMs - (Date.now() - since);
    if (remaining <= 0) return "";
    const seconds = Math.round(remaining / 1000);
    return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }

  function crystalProgress(status, since) {
    if (status === "completed" || status === "failed") return 1;
    const stage = Math.max(0, CRYSTAL_STAGES.indexOf(status));
    const eta = globalThis.__jsbEta?.computeEta?.(etaStats);
    const elapsed = Math.max(0, Date.now() - since);
    // 缺少 ETA 样本时，段内进度取半，保证环仍有推进感而不虚报。
    const within = eta?.etaMs ? Math.min(0.95, elapsed / eta.etaMs) : 0.5;
    return Math.min(0.99, (stage + within) / (CRYSTAL_STAGES.length - 1));
  }

  function updateCrystal(crystal, status, since) {
    const group = crystalGroup(status);
    if (crystal.dataset.jsbCrystalStatus !== group) crystal.dataset.jsbCrystalStatus = group;
    const progress = crystal.querySelector(".jsb-crystal__progress");
    if (progress) progress.style.strokeDashoffset = String(CRYSTAL_CIRCUMFERENCE * (1 - crystalProgress(status, since)));
    const label = crystal.querySelector(".jsb-crystal__label");
    if (label) {
      const remaining = remainingLabel(since);
      label.textContent = remaining;
      const etaText = globalThis.__jsbEta?.formatEta?.(Number(globalThis.__jsbEta?.computeEta?.(etaStats)?.etaMs) || 0);
      crystal.title = remaining ? `预计剩余 ${remaining}${etaText ? `（预估总时长 ${etaText}）` : ""}` : `当前状态：${status}`;
    }
  }

  function ensureCrystal(card, status, since) {
    let crystal = card.querySelector('[data-jsb-crystal="1"]:not(.is-leaving)');
    if (!crystal) {
      crystal = createCrystal();
      card.append(crystal);
    }
    updateCrystal(crystal, status, since);
  }

  function removeCrystal(card, immediate) {
    card.querySelectorAll('[data-jsb-crystal="1"]').forEach((element) => removeHookElement(element, immediate));
  }

  function hasResultImage(card) {
    return Boolean(card.querySelector(RESULT_IMAGE_SELECTORS));
  }

  function ensureSkeleton(card) {
    const waitArea = card.querySelector(".task-card__inputs");
    if (!waitArea || hasResultImage(card)) {
      removeSkeleton(card, false);
      return;
    }
    const existing = waitArea.querySelectorAll(".jsb-skeleton");
    const skeleton = waitArea.querySelector(".jsb-skeleton:not(.is-leaving)") || document.createElement("div");
    existing.forEach((element) => {
      if (element !== skeleton) removeHookElement(element, true);
    });
    skeleton.className = "jsb-skeleton";
    skeleton.setAttribute("aria-hidden", "true");
    markStatic(skeleton);
    if (!skeleton.isConnected) waitArea.append(skeleton);
  }

  function taskIdOf(card) {
    const wrapper = card.closest(".react-flow__node");
    return wrapper?.getAttribute("data-id") || wrapper?.getAttribute("data-nodeid") || "";
  }

  function currentProjectId() {
    return document.querySelector(".project-picker select")?.value || "";
  }

  function ensureFailureDiag(card, status) {
    const existing = card.querySelector(".jsb-task-diag");
    if (status !== "failed") {
      if (existing) removeHookElement(existing, true);
      return;
    }
    const taskId = taskIdOf(card);
    const formatter = globalThis.__jsbFailureDiagFormat;
    const diag = taskId && formatter?.matchFailureForTask?.(failureDiagLogs, {
      projectId: currentProjectId(),
      taskId
    });
    if (!diag) {
      if (existing) removeHookElement(existing, true);
      return;
    }
    const statusEl = card.querySelector(".task-status");
    if (!statusEl) return;
    const banner = existing || document.createElement("div");
    const renderKey = `${diag.summary}|${diag.action}|${diag.meta}`;
    if (banner.isConnected && banner.dataset.renderKey === renderKey) return;
    banner.dataset.renderKey = renderKey;
    banner.className = "jsb-task-diag";
    banner.title = [diag.meta, diag.fullText].filter(Boolean).join(" | ");
    banner.textContent = `⚠ ${diag.summary}${diag.action ? ` · ${diag.action}` : ""}`;
    markStatic(banner);
    if (!banner.isConnected) statusEl.insertAdjacentElement("afterend", banner);
  }

  function ensureTaskQuickbar(card, status) {
    const taskId = taskIdOf(card);
    if (!taskId) return;
    let bar = card.querySelector(".jsb-task-quickbar");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "jsb-task-quickbar";
      bar.setAttribute("data-jsb-task-quickbar", taskId);
      markStatic(bar);

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "jsb-task-quickbar__btn jsb-task-quickbar__btn--retry";
      retryBtn.setAttribute("data-quick-action", "retry");
      retryBtn.textContent = "重试";
      retryBtn.title = "重新排队或恢复该失败任务";
      retryBtn.addEventListener("click", async (event) => {
        event.stopPropagation();
        const projectId = currentProjectId() || (await globalThis.__jsbCanvasWorkbenchBridge?.queryProject?.())?.id || "";
        if (!projectId) {
          globalThis.__jsbToast?.("未能识别当前画布编号，请从顶部队列面板重试", { type: "warning" });
          return;
        }
        try {
          const response = await extensionApi()?.runtime?.sendMessage?.({ type: "RETRY_TASKS", taskKeys: [`${projectId}:${taskId}`] });
          if (response?.accepted) {
            globalThis.__jsbToast?.("已触发任务重试", { type: "success" });
          } else {
            globalThis.__jsbToast?.(response?.error || "重试请求未被接受", { type: "error" });
          }
        } catch (error) {
          globalThis.__jsbToast?.(error instanceof Error ? error.message : "重试失败", { type: "error" });
        }
      });

      const cloneBtn = document.createElement("button");
      cloneBtn.type = "button";
      cloneBtn.className = "jsb-task-quickbar__btn";
      cloneBtn.setAttribute("data-quick-action", "clone");
      cloneBtn.textContent = "复制改词";
      cloneBtn.title = "复制提示词与参考图连线到新任务节点";
      cloneBtn.addEventListener("click", async (event) => {
        event.stopPropagation();
        const refBridge = globalThis.__jsbCanvasReferenceBridge;
        if (typeof refBridge?.cloneTaskForRerun !== "function") {
          globalThis.__jsbToast?.("画布克隆桥接尚未就绪", { type: "warning" });
          return;
        }
        try {
          await refBridge.cloneTaskForRerun(taskId);
          globalThis.__jsbToast?.("已复制为新任务节点，可直接改词再跑", { type: "success" });
        } catch (error) {
          globalThis.__jsbToast?.(error instanceof Error ? error.message : "复制任务失败", { type: "error" });
        }
      });

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "jsb-task-quickbar__btn";
      saveBtn.setAttribute("data-quick-action", "save-prompt");
      saveBtn.textContent = "存为模板";
      saveBtn.title = "把当前任务提示词存为「我的常用」模板";
      saveBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        globalThis.__jsbSavePromptFromTask?.(taskId);
      });

      bar.append(retryBtn, cloneBtn, saveBtn);
      card.append(bar);
    }
    const retryBtn = bar.querySelector('[data-quick-action="retry"]');
    if (retryBtn) retryBtn.hidden = status !== "failed";
  }

  function scanTasks() {
    const seen = new Set();
    document.querySelectorAll(".task-card").forEach((card) => {
      const key = nodeKey(card);
      const status = card.querySelector(".task-status")?.getAttribute("data-status") || "";
      seen.add(key);
      ensureFailureDiag(card, status);
      ensureTaskQuickbar(card, status);
      if (!WAITING_STATUSES.has(status)) {
        const previous = taskStates.get(key);
        if (previous) taskStates.delete(key);
        removeElapsed(card, false);
        removeSkeleton(card, false);
        // 终态让晶体短暂停留，便于看清完成/失败，再随其他钩子一起收回。
        const linger = crystalLinger.get(key);
        if (linger && Date.now() < linger.until) {
          ensureCrystal(card, linger.status, linger.since);
        } else {
          crystalLinger.delete(key);
          if (!linger && (status === "completed" || status === "failed")) {
            crystalLinger.set(key, { until: Date.now() + CRYSTAL_LINGER_MS, status, since: Date.now() });
            ensureCrystal(card, status, Date.now());
          } else {
            removeCrystal(card, false);
          }
        }
        return;
      }

      crystalLinger.delete(key);
      let state = taskStates.get(key);
      if (!state || state.status !== status) {
        if (state) removeElapsed(state.card, false);
        state = { status, since: Date.now(), card };
        taskStates.set(key, state);
      } else {
        state.card = card;
      }
      ensureElapsed(card, status, state.since);
      ensureCrystal(card, status, state.since);
      if (status === "generating") ensureSkeleton(card);
      else removeSkeleton(card, false);
    });

    taskStates.forEach((state, key) => {
      if (!seen.has(key)) {
        removeElapsed(state.card, false);
        removeSkeleton(state.card, false);
        removeCrystal(state.card, false);
        crystalLinger.delete(key);
        taskStates.delete(key);
      }
    });
  }

  function ensureRateLimitWidget() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions || !rateLimitActive) return;
    let widget = document.getElementById("jsb-rate-limit-hud");
    if (!widget) {
      widget = document.createElement("span");
      widget.id = "jsb-rate-limit-hud";
      widget.className = "jsb-rate-limit-hud";
      widget.setAttribute("role", "status");
      widget.setAttribute("aria-live", "polite");
      markStatic(widget);
      widget.title = "触发限流后等待 10 分钟；后台到期会自动移除暂停标记并恢复队列派发";
    }
    if (widget.parentElement !== actions) actions.append(widget);
    widget.textContent = `⚠ 限流冷却 ${formatRemaining(rateLimitUntil - Date.now())} 后自动恢复`;
  }

  function stopRateLimitTicker() {
    if (!rateLimitTicker) return;
    window.clearInterval(rateLimitTicker);
    rateLimitTicker = 0;
  }

  function showRateLimitEndedToast() {
    if (typeof globalThis.__jsbToast === "function") {
      globalThis.__jsbToast("限流冷却结束，队列已恢复派发", { type: "success" });
    }
  }

  function renderRateLimit(value, notify) {
    const nextUntil = Number(value) || 0;
    const active = nextUntil > Date.now();
    rateLimitUntil = nextUntil;
    if (active) {
      rateLimitActive = true;
      ensureRateLimitWidget();
      if (!rateLimitTicker) rateLimitTicker = window.setInterval(() => renderRateLimit(rateLimitUntil, true), 1000);
      return;
    }
    if (rateLimitActive && notify && rateLimitInitialized) showRateLimitEndedToast();
    rateLimitActive = false;
    document.getElementById("jsb-rate-limit-hud")?.remove();
    stopRateLimitTicker();
  }

  async function initRateLimit() {
    const storage = extensionApi()?.storage;
    if (!storage?.session) {
      rateLimitInitialized = true;
      return;
    }
    try {
      const state = await storage.session.get("rateLimitPausedUntil");
      renderRateLimit(state?.rateLimitPausedUntil, false);
    } catch (error) {
      renderRateLimit(0, false);
    }
    rateLimitInitialized = true;
  }

  function observeStorage() {
    const storage = extensionApi()?.storage;
    if (!storage?.onChanged?.addListener) return;
    storage.onChanged.addListener((changes, areaName) => {
      if (areaName === "local" && changes[STATS_KEY]) {
        void refreshEtaStats();
        return;
      }
      if (areaName === "local" && changes[FAILURE_DIAG_KEY]) {
        failureDiagLogs = Array.isArray(changes[FAILURE_DIAG_KEY].newValue) ? changes[FAILURE_DIAG_KEY].newValue : [];
        scheduleScan();
        return;
      }
      if (areaName === "session" && changes.rateLimitPausedUntil) renderRateLimit(changes.rateLimitPausedUntil.newValue, true);
    });
  }

  async function refreshEtaStats() {
    try {
      const storage = extensionApi()?.storage?.local;
      if (!storage) {
        etaStats = null;
        return;
      }
      // [FIX P1] 桌面桥接的 storage 忽略回调，回调式调用永不 settle，
      // 会让 etaStats 恒为 null 且后续 scheduleScan() 永不执行。
      const stored = await storage.get(STATS_KEY);
      etaStats = stored?.[STATS_KEY] || null;
    } catch (error) {
      etaStats = null;
      if (globalThis.__jsbDiag) globalThis.__jsbDiag.log("taskHud", "eta 统计读取失败", { error: String(error) });
    }
    scheduleScan();
  }

  function runScan() {
    scanTasks();
    if (rateLimitActive) ensureRateLimitWidget();
  }

  // 只有「存在等待中任务 / 晶体停留中」时才需要 1s 走时；空闲页面零定时器。
  function syncTick() {
    if (!scheduler) return;
    const needed = taskStates.size > 0 || crystalLinger.size > 0;
    if (needed === tickOn) return;
    tickOn = needed;
    scheduler.setTick("taskHud", needed);
  }

  function scheduleScan() {
    if (scheduler) {
      scheduler.requestScan("taskHud");
      return;
    }
    if (scanQueued || document.hidden) return;
    scanQueued = true;
    window.setTimeout(() => {
      scanQueued = false;
      runScan();
    }, 0);
  }

  async function refreshFailureDiags() {
    try {
      const storage = extensionApi()?.storage?.local;
      if (!storage?.get) return;
      const stored = await storage.get(FAILURE_DIAG_KEY);
      failureDiagLogs = Array.isArray(stored?.[FAILURE_DIAG_KEY]) ? stored[FAILURE_DIAG_KEY] : [];
    } catch {
      failureDiagLogs = [];
    }
    scheduleScan();
  }

  function init() {
    scanTasks();
    observeStorage();
    void refreshEtaStats();
    void refreshFailureDiags();
    void initRateLimit();
    if (scheduler) {
      // 脏区域：只有任务卡 / 顶栏动作的变更才需要本模块重扫。
      scheduler.register("taskHud", () => {
        runScan();
        syncTick();
      }, { selectors: [".task-card", ".topbar-actions"] });
      syncTick();
    } else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-status"]
      });
      window.setInterval(scheduleScan, 1000);
    }
    document.addEventListener("visibilitychange", scheduleScan);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
