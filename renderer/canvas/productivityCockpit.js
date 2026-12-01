(() => {
  "use strict";

  const policy = globalThis.__jsbProductivityCockpitPolicy;
  if (!policy || typeof document === "undefined") return;

  const FILTERS = [
    ["all", "全部"],
    ["queued", "排队"],
    ["running", "运行中"],
    ["failed", "失败"],
    ["completed", "完成"]
  ];
  const state = {
    entry: null,
    panel: null,
    backdrop: null,
    open: false,
    snapshot: null,
    runtimeError: null,
    refreshTimer: 0,
    refreshInFlight: false,
    refreshAgain: false,
    observer: null,
    returnFocus: null
  };

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function taskStatusValues() {
    return [...document.querySelectorAll(".task-card .task-status[data-status]")]
      .map((element) => element.getAttribute("data-status") || "");
  }

  function sendRuntime(message) {
    return new Promise((resolve, reject) => {
      if (!globalThis.chrome?.runtime?.sendMessage) {
        reject(new Error("扩展队列通信不可用"));
        return;
      }
      try {
        const timeout = window.setTimeout(() => reject(new Error("队列通信超时")), 5000);
        try { chrome.runtime.sendMessage(message, (response) => {
          window.clearTimeout(timeout);
          const runtimeError = chrome.runtime.lastError;
          if (runtimeError) reject(new Error(runtimeError.message));
          else resolve(response);
        }); } catch (error) { window.clearTimeout(timeout); throw error; }
      } catch (error) {
        reject(error);
      }
    });
  }

  function buttonByText(text) {
    return [...document.querySelectorAll("button")]
      .find((button) => button.textContent.trim() === text) || null;
  }

  function targets() {
    const retry = buttonByText("失败全部重试");
    return {
      batchRun: document.querySelector(".jsb-batch-toolbar__button"),
      retry,
      export: document.querySelector("#jsb-zip-export-button"),
      batchCreate: document.querySelector("#jsb-batchcreate-button"),
      pause: document.querySelector('[data-fleet-action="pause"]'),
      concurrency: document.querySelector("[data-fleet-concurrency]")
    };
  }

  function dispatchExisting(element) {
    if (!element || element.disabled) return false;
    element.click();
    return true;
  }

  function queueControlTargets() {
    return policy.queueControlTargets(state.snapshot);
  }

  function confirmBulkAction(message, count) {
    return policy.confirmBulkAction(message, count, globalThis.confirm);
  }

  function openPanel(force) {
    state.open = force === undefined ? !state.open : Boolean(force);
    if (!state.panel || !state.backdrop || !state.entry) return;
    state.panel.hidden = !state.open;
    state.backdrop.hidden = !state.open;
    state.entry.setAttribute("aria-expanded", String(state.open));
    state.panel.classList.toggle("is-open", state.open);
    if (state.open) {
      state.returnFocus = document.activeElement;
      state.panel.querySelector("button")?.focus();
      scheduleRefresh();
    } else if (state.returnFocus?.isConnected) state.returnFocus.focus();
  }

  function updateEntry(stats) {
    if (!state.entry || !stats) return;
    const badge = state.entry.querySelector("[data-cockpit-badge]");
    const attention = stats.failed + stats.running;
    if (badge) {
      badge.textContent = attention > 99 ? "99+" : String(attention);
      badge.hidden = attention === 0;
    }
    state.entry.setAttribute("aria-label", attention ? `打开生产力驾驶舱，${attention} 个任务需要关注` : "打开生产力驾驶舱");
  }

  function render(stats) {
    if (!state.panel || !stats) return;
    for (const key of ["total", "queued", "running", "completed", "failed"]) {
      const value = state.panel.querySelector(`[data-cockpit-stat="${key}"]`);
      if (value) value.textContent = String(stats[key]);
    }
    const scope = state.panel.querySelector("[data-cockpit-scope]");
    if (scope) scope.textContent = state.runtimeError ? "当前画布状态统计" : "全局队列记录";
    const pause = state.panel.querySelector('[data-cockpit-action="pause"]');
    if (pause) pause.textContent = stats.paused ? "恢复派发" : "暂停派发";
    const clearRateLimit = state.panel.querySelector('[data-cockpit-action="clearRateLimit"]');
    if (clearRateLimit) {
      clearRateLimit.disabled = !stats.cooldownUntil || clearRateLimit.dataset.busy === "1";
      clearRateLimit.title = stats.cooldownUntil ? "立即解除当前限流冷却并恢复队列派发" : "当前没有限流冷却";
    }
    const controlTargets = queueControlTargets();
    const cancelActive = state.panel.querySelector('[data-cockpit-action="cancelActive"]');
    if (cancelActive) {
      cancelActive.disabled = !state.snapshot || Boolean(state.runtimeError)
        || controlTargets.activeKeys.length === 0 || cancelActive.dataset.busy === "1";
    }
    const clearFailed = state.panel.querySelector('[data-cockpit-action="clearFailed"]');
    if (clearFailed) {
      clearFailed.disabled = !state.snapshot || Boolean(state.runtimeError)
        || controlTargets.removableFailedKeys.length === 0 || clearFailed.dataset.busy === "1";
    }
    const concurrency = state.panel.querySelector("[data-cockpit-concurrency]");
    if (concurrency) concurrency.value = String(stats.maxConcurrency);
    const eta = state.panel.querySelector("[data-cockpit-eta]");
    if (eta) eta.textContent = policy.formatEta(stats.etaMs);
    const sync = state.panel.querySelector("[data-cockpit-sync]");
    if (sync) sync.textContent = stats.updatedAt ? new Date(stats.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "刚刚";

    const currentTargets = targets();
    const availability = policy.actionAvailability(stats, {
      batchRun: Boolean(currentTargets.batchRun && !currentTargets.batchRun.disabled),
      retry: Boolean(currentTargets.retry && !currentTargets.retry.disabled),
      export: Boolean(currentTargets.export && !currentTargets.export.disabled)
    });
    for (const [action, available] of Object.entries(availability)) {
      const button = state.panel.querySelector(`[data-cockpit-action="${action}"]`);
      if (button) button.disabled = !available;
    }
    const create = state.panel.querySelector('[data-cockpit-action="batchCreate"]');
    if (create) create.disabled = !currentTargets.batchCreate;

    const note = state.panel.querySelector("[data-cockpit-note]");
    if (note) {
      note.className = "jsb-cockpit__note";
      if (state.runtimeError) {
        note.classList.add("is-warning");
        note.textContent = "网页队列暂时不可读，当前数字来自画布任务卡。";
      } else if (stats.total === 0) {
        note.textContent = "还没有任务。先批量建任务，驾驶舱会自动跟踪进度。";
      } else if (stats.failed > 0) {
        note.classList.add("is-danger");
        note.textContent = `有 ${stats.failed} 个失败任务，建议先重试后再导出。`;
      } else if (stats.running + stats.queued > 0) {
        note.textContent = `正在处理 ${stats.running + stats.queued} 个任务，队列会按并发 ${stats.maxConcurrency} 自动派发。`;
      } else {
        note.classList.add("is-success");
        note.textContent = "这一批任务已完成，可以打包下载结果。";
      }
    }
    updateEntry(stats);
  }

  async function refresh() {
    if (state.refreshInFlight) {
      state.refreshAgain = true;
      return;
    }
    state.refreshInFlight = true;
    state.runtimeError = null;
    try {
      let snapshot = state.snapshot;
      try {
        const response = await sendRuntime({ type: "GET_QUEUE_SNAPSHOT" });
        if (response?.accepted && response.snapshot) snapshot = response.snapshot;
        else throw new Error("没有收到队列快照");
      } catch (error) {
        state.runtimeError = error;
        snapshot = null;
      }
      state.snapshot = snapshot;
      const stats = policy.deriveStats(snapshot, taskStatusValues());
      render(stats);
    } finally {
      state.refreshInFlight = false;
      if (state.refreshAgain) {
        state.refreshAgain = false;
        scheduleRefresh();
      }
    }
  }

  function scheduleRefresh() {
    if (state.refreshTimer || document.hidden) return;
    state.refreshTimer = window.setTimeout(() => {
      state.refreshTimer = 0;
      void refresh();
    }, 80);
  }

  async function clearRateLimitCooldown(button) {
    if (!button || button.disabled) return;
    button.dataset.busy = "1";
    button.disabled = true;
    try {
      const response = await sendRuntime({ type: "CLEAR_RATE_LIMIT_COOLDOWN" });
      if (!response?.accepted) throw new Error(response?.error || "解除限流冷却失败");
      state.snapshot = response.snapshot || state.snapshot;
      globalThis.__jsbToast?.("已手动解除限流冷却，队列恢复派发", { type: "success" });
    } catch (error) {
      globalThis.__jsbToast?.(`解除限流冷却失败：${error instanceof Error ? error.message : String(error)}`, { type: "warning" });
    } finally {
      delete button.dataset.busy;
      scheduleRefresh();
    }
  }

  async function clearFailedTasks(button) {
    const { removableFailedKeys } = queueControlTargets();
    if (!confirmBulkAction(`确定清除 ${removableFailedKeys.length} 条失败记录吗？`, removableFailedKeys.length)) return;
    button.dataset.busy = "1";
    button.disabled = true;
    try {
      const response = await sendRuntime({ type: "CLEAR_FAILED_TASKS" });
      if (!response?.accepted) throw new Error(response?.error || "清除失败记录未被接受");
      globalThis.__jsbToast?.(`已清除失败记录 ${response.removed || 0} 个`, { type: "success" });
    } catch (error) {
      globalThis.__jsbToast?.(error instanceof Error ? error.message : String(error), { type: "error" });
    } finally {
      delete button.dataset.busy;
      scheduleRefresh();
    }
  }

  async function cancelActiveTasks(button) {
    const { activeKeys } = queueControlTargets();
    if (!confirmBulkAction(`确定取消 ${activeKeys.length} 个活动任务吗？`, activeKeys.length)) return;
    button.dataset.busy = "1";
    button.disabled = true;
    try {
      const response = await sendRuntime({ type: "CANCEL_ACTIVE_TASKS" });
      if (!response?.accepted) throw new Error(response?.error || "取消活动任务未被接受");
      globalThis.__jsbToast?.(`已取消活动任务 ${response.cancelled || 0} 个`, { type: "success" });
    } catch (error) {
      globalThis.__jsbToast?.(error instanceof Error ? error.message : String(error), { type: "error" });
    } finally {
      delete button.dataset.busy;
      scheduleRefresh();
    }
  }

  function createPanel() {
    const backdrop = make("button", "jsb-cockpit__backdrop");
    backdrop.type = "button";
    backdrop.setAttribute("aria-label", "关闭生产力驾驶舱");
    backdrop.hidden = true;
    backdrop.addEventListener("click", () => openPanel(false));

    const panel = make("aside", "jsb-cockpit");
    panel.hidden = true;
    panel.setAttribute("aria-label", "生产力驾驶舱");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.id = "jsb-cockpit-panel";
    panel.innerHTML = `
      <header class="jsb-cockpit__header">
        <div><span class="jsb-cockpit__eyebrow">WORKFLOW CONTROL</span><h2>生产力驾驶舱</h2></div>
        <button type="button" class="jsb-cockpit__close" data-cockpit-action="close" aria-label="关闭生产力驾驶舱">×</button>
      </header>
      <div class="jsb-cockpit__sync">同步于 <span data-cockpit-sync>刚刚</span></div>
      <section class="jsb-cockpit__metrics" aria-label="任务统计">
        <div class="jsb-cockpit__metric jsb-cockpit__metric--wide"><span data-cockpit-scope>全局队列记录</span><strong data-cockpit-stat="total">0</strong></div>
        <div class="jsb-cockpit__metric"><span>排队</span><strong data-cockpit-stat="queued">0</strong></div>
        <div class="jsb-cockpit__metric"><span>运行中</span><strong data-cockpit-stat="running">0</strong></div>
        <div class="jsb-cockpit__metric"><span>已完成</span><strong data-cockpit-stat="completed">0</strong></div>
        <div class="jsb-cockpit__metric jsb-cockpit__metric--danger"><span>失败</span><strong data-cockpit-stat="failed">0</strong></div>
      </section>
      <section class="jsb-cockpit__queue" aria-label="队列状态">
        <div><span class="jsb-cockpit__section-label">队列状态</span><strong data-cockpit-eta>暂无估算</strong></div>
        <button type="button" class="jsb-cockpit__pause" data-cockpit-action="pause">暂停派发</button>
        <label>并发 <select data-cockpit-concurrency aria-label="最大并发数">
          <option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option>
          <option value="5">5</option><option value="6">6</option><option value="7">7</option><option value="8">8</option>
        </select></label>
        <button type="button" class="jsb-cockpit__cooldown" data-cockpit-action="clearRateLimit" disabled>解除限流冷却</button>
      </section>
      <p class="jsb-cockpit__note" data-cockpit-note>正在读取网页任务…</p>
      <section class="jsb-cockpit__actions" aria-label="批量操作">
        <button type="button" data-cockpit-action="batchCreate">批量建任务</button>
        <button type="button" data-cockpit-action="batchRun">批量运行</button>
        <button type="button" data-cockpit-action="retry">失败重试</button>
        <button type="button" data-cockpit-action="export">打包下载</button>
        <button type="button" data-cockpit-action="cancelActive" disabled>取消活动任务</button>
        <button type="button" data-cockpit-action="clearFailed" disabled>清除失败记录</button>
        <button type="button" data-cockpit-action="fleet">打开队列</button>
      </section>
      <section class="jsb-cockpit__filters" aria-label="任务筛选">
        <span class="jsb-cockpit__section-label">快速聚焦</span>
        <div>${FILTERS.map(([filter, label]) => `<button type="button" data-cockpit-action="filter" data-cockpit-filter="${filter}">${label}</button>`).join("")}</div>
      </section>
    `;
    panel.addEventListener("click", (clickEvent) => {
      const target = clickEvent.target.closest("[data-cockpit-action]");
      if (!target) return;
      const action = target.dataset.cockpitAction;
      if (action === "close") openPanel(false);
      else if (action === "filter") {
        dispatchExisting(document.querySelector(`[data-jsb-focus-filter="${target.dataset.cockpitFilter}"]`));
        scheduleRefresh();
      } else if (action === "clearRateLimit") {
        void clearRateLimitCooldown(target);
      } else if (action === "cancelActive") {
        void cancelActiveTasks(target);
      } else if (action === "clearFailed") {
        void clearFailedTasks(target);
      } else if (action === "concurrency") {
        const source = targets().concurrency;
        if (source) {
          source.value = target.value;
          source.dispatchEvent(new Event("change", { bubbles: true }));
        }
        scheduleRefresh();
      } else {
        const currentTargets = targets();
        const targetMap = { batchRun: currentTargets.batchRun, retry: currentTargets.retry, export: currentTargets.export, batchCreate: currentTargets.batchCreate, pause: currentTargets.pause, fleet: document.querySelector(".jsb-fleet-dock-btn") };
        if (["batchCreate", "export", "fleet"].includes(action)) openPanel(false);
        if (!dispatchExisting(targetMap[action])) globalThis.__jsbToast?.("当前操作暂不可用，请打开对应面板后重试", { type: "warning" });
        scheduleRefresh();
      }
    });
    const concurrency = panel.querySelector("[data-cockpit-concurrency]");
    concurrency.addEventListener("change", (changeEvent) => {
      const source = targets().concurrency;
      if (!source) return;
      source.value = changeEvent.currentTarget.value;
      source.dispatchEvent(new Event("change", { bubbles: true }));
      scheduleRefresh();
    });
    document.body.append(backdrop, panel);
    state.backdrop = backdrop;
    state.panel = panel;
  }

  function createEntry() {
    const entry = make("button", "jsb-cockpit-entry");
    entry.type = "button";
    entry.setAttribute("aria-expanded", "false");
    entry.setAttribute("aria-controls", "jsb-cockpit-panel");
    entry.innerHTML = `<span class="jsb-cockpit-entry__icon" aria-hidden="true">◈</span><span>驾驶舱</span><b data-cockpit-badge hidden>0</b>`;
    entry.addEventListener("click", () => openPanel());
    state.entry = entry;
  }

  function mountEntry() {
    if (!state.entry) return;
    const actions = document.querySelector(".topbar-actions");
    if (actions) {
      if (state.entry.parentElement !== actions) actions.append(state.entry);
      state.entry.removeAttribute("data-cockpit-floating");
    } else if (!state.entry.isConnected) {
      state.entry.dataset.cockpitFloating = "1";
      document.body.append(state.entry);
    }
  }

  function init() {
    if (globalThis.__jsbProductivityCockpitInstalled || !document.body) return;
    globalThis.__jsbProductivityCockpitInstalled = true;
    createEntry();
    createPanel();
    mountEntry();
    scheduleRefresh();
    const onDomChange = () => {
      mountEntry();
      scheduleRefresh();
    };
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      // 自家渲染产物标记为静态：调度器会丢弃它们的自激变更，避免每次写统计都重取快照。
      [state.panel, state.entry, state.backdrop].forEach((root) => root && scheduler.markStatic(root));
      scheduler.register("productivityCockpit", onDomChange, { selectors: [".task-card", ".topbar-actions", ".react-flow__node"] });
    } else {
      let mutationFrame = 0;
      state.observer = new MutationObserver((records) => {
        // Ignore our own rendering: otherwise each stats write requests another snapshot.
        if (!records.some(({ target }) => ![state.panel, state.entry, state.backdrop]
          .some((root) => root && (root === target || root.contains(target))))) return;
        if (mutationFrame) return;
        mutationFrame = window.requestAnimationFrame(() => {
          mutationFrame = 0;
          mountEntry();
          scheduleRefresh();
        });
      });
      state.observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "data-status"]
      });
    }
    if (globalThis.chrome?.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message?.type !== "QUEUE_CHANGED") return;
        state.snapshot = message.snapshot || state.snapshot;
        scheduleRefresh();
      });
    }
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) scheduleRefresh();
    });
    document.addEventListener("keydown", (keydownEvent) => {
      if (keydownEvent.key === "Tab" && state.open) {
        const items = [...state.panel.querySelectorAll('button:not(:disabled), select:not(:disabled), [tabindex="0"]')]
          .filter((element) => element.getClientRects().length);
        const first = items[0], last = items[items.length - 1];
        if (keydownEvent.shiftKey && (document.activeElement === first || !state.panel.contains(document.activeElement))) {
          keydownEvent.preventDefault(); last?.focus();
        } else if (!keydownEvent.shiftKey && (document.activeElement === last || !state.panel.contains(document.activeElement))) {
          keydownEvent.preventDefault(); first?.focus();
        }
      }
      if (keydownEvent.key === "Escape" && state.open) {
        keydownEvent.preventDefault();
        openPanel(false);
      }
    }, true);
  }

  globalThis.__jsbProductivityCockpit = {
    refresh: scheduleRefresh,
    toggle: openPanel
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
