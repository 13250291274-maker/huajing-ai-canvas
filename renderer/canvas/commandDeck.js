(() => {
  "use strict";

  const STATS_KEY = "jsbDailyStats";
  const FAILURE_DIAG_KEY = "jsbFailureDiagLog";
  const HISTORY_KEY = "jsbDailyStatsHistory";
  const HISTORY_CAP = 14;
  const DIRECTOR_KEY = "jsbDirectorMuted";
  const DIRECTOR_MIN_GAP_MS = 15000;
  const DIRECTOR_ACTIVE = new Set(["queued", "sending", "generating"]);
  const EMPTY_STATS = { completed: 0, failed: 0, images: 0, totalDurationMs: 0 };
  const state = {
    snapshot: { waiting: [], running: [], failed: [], retrying: [], completedCount: 0, failedCount: 0, paused: false, maxConcurrency: 3, fleet: normalizeFleet(null), startedAt: null },
    todayStats: { ...EMPTY_STATS, date: todayKey() },
    taskNames: new Map(),
    failureDiagLogs: [],
    fleetPanel: null,
    fleetButton: null,
    fleetOpen: false,
    cmdk: null,
    cmdkInput: null,
    cmdkList: null,
    cmdkOpen: false,
    filteredCommands: [],
    commandIndex: 0,
    previousFocus: null,
    statsDialog: null,
    statsOpen: false,
    statsPreviousFocus: null,
    statsHistory: [],
    directorStates: new Map(),
    directorPending: { completed: 0, failed: 0 },
    directorMuted: false,
    directorLastAt: 0,
    directorButton: null,
    cooldownTicker: 0,
    scanQueued: false,
    hasPulledInitialSnapshot: false
  };

  function toast(message, options) {
    if (typeof globalThis.__jsbToast === "function") globalThis.__jsbToast(message, options);
  }

  function todayKey() {
    const now = new Date();
    return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  }

  function normalizeStatsEntry(raw, date) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      date: typeof source.date === "string" ? source.date : date,
      completed: Number(source.completed) || 0,
      failed: Number(source.failed) || 0,
      images: Number(source.images) || 0,
      totalDurationMs: Number(source.totalDurationMs) || 0
    };
  }

  function mergeDailyStatsHistory(history, dailyStats, currentDate) {
    const entries = Array.isArray(history)
      ? history.map((entry) => normalizeStatsEntry(entry, "")).filter((entry) => entry.date)
      : [];
    const archived = normalizeStatsEntry(dailyStats, "");
    if (!archived.date || archived.date === currentDate) return entries.slice(-HISTORY_CAP);
    return [...entries.filter((entry) => entry.date !== archived.date), archived].slice(-HISTORY_CAP);
  }

  function shiftDateKey(date, offset) {
    const [year, month, day] = String(date).split("-").map(Number);
    const shifted = new Date(year, month - 1, day + offset);
    return [shifted.getFullYear(), String(shifted.getMonth() + 1).padStart(2, "0"), String(shifted.getDate()).padStart(2, "0")].join("-");
  }

  function buildWeekStats(history, todayStats, currentDate) {
    const byDate = new Map();
    for (const entry of Array.isArray(history) ? history : []) {
      const normalized = normalizeStatsEntry(entry, "");
      if (normalized.date) byDate.set(normalized.date, normalized);
    }
    const today = normalizeStatsEntry(todayStats, currentDate);
    if (today.date === currentDate) byDate.set(currentDate, { ...today, date: currentDate });
    return Array.from({ length: 7 }, (_, index) => {
      const date = shiftDateKey(currentDate, index - 6);
      return byDate.get(date) || { ...EMPTY_STATS, date };
    });
  }

  // v1.6.0 契约渲染：后台快照的 fleet 段由 Codex 侧提供，字段可能暂缺，缺则渲染层整体隐藏。
  function optionalNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function normalizeFleet(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const heal = source.heal && typeof source.heal === "object" ? source.heal : {};
    return {
      effectiveConcurrency: optionalNumber(source.effectiveConcurrency),
      concurrencyLimit: optionalNumber(source.concurrencyLimit),
      cooldownUntil: Number(source.cooldownUntil) || 0,
      heal: {
        attempts: Number(heal.attempts) || 0,
        recovered: Number(heal.recovered) || 0,
        pendingRetry: Number(heal.pendingRetry) || 0
      }
    };
  }

  function normalizeSnapshot(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      waiting: Array.isArray(source.waiting) ? source.waiting.filter((key) => typeof key === "string") : [],
      running: Array.isArray(source.running) ? source.running.filter((key) => typeof key === "string") : [],
      failed: Array.isArray(source.failed) ? source.failed.filter((key) => typeof key === "string") : [],
      retrying: Array.isArray(source.retrying) ? source.retrying.filter((key) => typeof key === "string") : [],
      completedCount: Number(source.completedCount) || 0,
      failedCount: Number(source.failedCount) || 0,
      paused: source.paused === true,
      maxConcurrency: Number(source.maxConcurrency) || 3,
      startedAt: source.startedAt && typeof source.startedAt === "object" ? source.startedAt : null,
      fleet: normalizeFleet(source.fleet)
    };
  }

  function parseQueueKey(key) {
    try {
      const value = JSON.parse(key);
      if (!Array.isArray(value) || value.length !== 2 || value.some((part) => typeof part !== "string")) return null;
      return { projectId: value[0], taskId: value[1] };
    } catch {
      return null;
    }
  }

  function queueKeyTail(key) {
    const text = String(key || "");
    return text.length > 28 ? `…${text.slice(-27)}` : text || "未知任务";
  }

  function taskNameFor(key) {
    const parsed = parseQueueKey(key);
    if (!parsed) return queueKeyTail(key);
    return state.taskNames.get(`${parsed.projectId}\u0000${parsed.taskId}`) || queueKeyTail(key);
  }

  function sendRuntime(message) {
    return new Promise((resolve, reject) => {
      if (!globalThis.chrome?.runtime?.sendMessage) {
        reject(new Error("扩展通信不可用"));
        return;
      }
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const runtimeError = chrome.runtime.lastError;
          if (runtimeError) {
            reject(new Error(runtimeError.message));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function createStageDots(status) {
    const dots = createElement("span", "jsb-stage-dots");
    dots.setAttribute("aria-hidden", "true");
    const current = status === "running" ? 2 : status === "failed" ? 3 : 0;
    for (let index = 0; index < 4; index += 1) {
      const dot = createElement("span");
      if (index < current) dot.classList.add("is-complete");
      if (index === current) dot.classList.add("is-current");
      if (status === "failed" && index === 3) dot.classList.add("is-error");
      dots.append(dot);
    }
    return dots;
  }

  function formatDuration(milliseconds) {
    const seconds = Math.max(0, Math.round(milliseconds / 1e3));
    if (seconds < 60) return `${seconds} 秒`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} 分钟`;
    return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
  }

  function optionalWaitLabel(key) {
    const startedAt = state.snapshot.startedAt?.[key];
    const timestamp = Number(startedAt);
    if (Number.isFinite(timestamp) && timestamp > 0) return `已等待 ${formatDuration(Date.now() - timestamp)}`;
    const parsed = parseQueueKey(key);
    const elapsed = parsed ? findTaskNode(parsed.taskId)?.querySelector(".jsb-elapsed")?.textContent?.trim() : "";
    return elapsed || null;
  }

  function findTaskNode(taskId) {
    return [...document.querySelectorAll(".react-flow__node")].find((node) => node.getAttribute("data-id") === taskId) || null;
  }

  function prefersReducedMotion() {
    const media = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
    return Boolean(media?.matches);
  }

  function locateTask(key) {
    const parsed = parseQueueKey(key);
    if (!parsed) {
      toast("队列 key 无法解析，无法定位任务", { type: "error" });
      return;
    }
    const node = findTaskNode(parsed.taskId);
    if (!node) {
      toast("当前画布未找到该任务节点", { type: "info" });
      return;
    }
    node.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center", inline: "center" });
    node.classList.add("jsb-fleet-target");
    window.setTimeout(() => node.classList.remove("jsb-fleet-target"), 1600);
  }

  async function cancelTask(key) {
    const parsed = parseQueueKey(key);
    if (!parsed) {
      toast("队列 key 无法解析，无法取消任务", { type: "error" });
      return;
    }
    try {
      const response = await sendRuntime({ type: "CANCEL_TASK", ...parsed });
      if (!response?.accepted) throw new Error(response?.error || "取消任务未被接受");
      toast("已取消任务", { type: "success" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    }
  }

  // v1.5.0 导演播报：聚合「活跃 → 完成/失败」跃迁，一轮批次跑完后汇总播报。
  function readDirectorMuted() {
    try {
      return globalThis.localStorage?.getItem(DIRECTOR_KEY) === "1";
    } catch {
      return false;
    }
  }

  function setDirectorMuted(muted) {
    state.directorMuted = muted;
    try {
      globalThis.localStorage?.setItem(DIRECTOR_KEY, muted ? "1" : "0");
    } catch {
      // 隐私模式下无法持久化时仍保留本次开关状态。
    }
    updateDirectorButton();
  }

  function updateDirectorButton() {
    const button = state.directorButton;
    if (!button) return;
    const muted = state.directorMuted;
    button.dataset.directorMuted = muted ? "1" : "0";
    button.textContent = muted ? "🔇 播报已静音" : "🔊 播报开启";
    button.title = muted ? "点击开启完成播报与语音" : "点击静音，只保留 toast 提示";
    button.setAttribute("aria-pressed", String(!muted));
  }

  function directorSummary(pending) {
    const parts = [];
    if (pending.completed > 0) parts.push(`${pending.completed} 张完成`);
    if (pending.failed > 0) parts.push(`${pending.failed} 张失败，可在队列面板重试`);
    if (!parts.length) return "";
    return `本批 ${parts.join("，")}`;
  }

  function speakDirector(message) {
    const synth = globalThis.speechSynthesis;
    if (state.directorMuted || !synth || typeof globalThis.SpeechSynthesisUtterance !== "function") return;
    try {
      synth.cancel();
      const utterance = new globalThis.SpeechSynthesisUtterance(message);
      utterance.lang = "zh-CN";
      utterance.rate = 1.05;
      const voice = (synth.getVoices?.() || []).find((candidate) => /zh|cmn/i.test(candidate.lang || ""));
      if (voice) utterance.voice = voice;
      synth.speak(utterance);
    } catch {
      // 语音不可用时静默降级，toast 已经承担提示职责。
    }
  }

  function activeTaskCount() {
    let active = 0;
    state.directorStates.forEach((status) => {
      if (DIRECTOR_ACTIVE.has(status)) active += 1;
    });
    return active;
  }

  function announceDirector() {
    const pending = state.directorPending;
    if (pending.completed + pending.failed === 0) return;
    const now = Date.now();
    if (now - state.directorLastAt < DIRECTOR_MIN_GAP_MS) return;
    if (activeTaskCount() > 0) return;
    const message = directorSummary(pending);
    if (!message) return;
    state.directorLastAt = now;
    state.directorPending = { completed: 0, failed: 0 };
    toast(message, { type: pending.failed > 0 ? "warning" : "success", duration: 4200 });
    speakDirector(message);
  }

  function trackDirectorTransitions() {
    const seen = new Set();
    document.querySelectorAll(".task-card").forEach((card) => {
      const node = card.closest(".react-flow__node");
      const id = node?.getAttribute("data-id") || node?.getAttribute("data-nodeid") || "";
      const status = card.querySelector(".task-status")?.getAttribute("data-status") || "idle";
      if (!id) return;
      seen.add(id);
      const previous = state.directorStates.get(id);
      if (previous && DIRECTOR_ACTIVE.has(previous)) {
        if (status === "completed") state.directorPending.completed += 1;
        else if (status === "failed") state.directorPending.failed += 1;
      }
      state.directorStates.set(id, status);
    });
    state.directorStates.forEach((_, id) => {
      if (!seen.has(id)) state.directorStates.delete(id);
    });
    announceDirector();
  }

  function renderFleetList() {
    if (!state.fleetPanel) return;
    const list = state.fleetPanel.querySelector("[data-fleet-list]");
    const empty = state.fleetPanel.querySelector("[data-fleet-empty]");
    const retrying = new Set(state.snapshot.retrying);
    const entries = [
      ...state.snapshot.running.map((key) => ({ key, status: "running", label: "运行中" })),
      ...state.snapshot.waiting.map((key) => ({ key, status: "waiting", label: "排队中" })),
      ...state.snapshot.failed.map((key) => retrying.has(key)
        ? ({ key, status: "retrying", label: "自动重试中" })
        : ({ key, status: "failed", label: "失败，可重试" }))
    ];
    list.replaceChildren();
    empty.hidden = entries.length > 0;
    for (const entry of entries) {
      const item = createElement("article", `jsb-fleet-item jsb-fleet-item--${entry.status}`);
      item.append(createStageDots(entry.status));
      const body = createElement("div", "jsb-fleet-item__body");
      const title = createElement("div", "jsb-fleet-item__title", taskNameFor(entry.key));
      title.title = taskNameFor(entry.key);
      const meta = createElement("div", "jsb-fleet-item__meta", entry.label);
      const wait = optionalWaitLabel(entry.key);
      if (wait) meta.append(" · ", wait);
      body.append(title, meta);
      if (entry.status === "failed") {
        const parsed = parseQueueKey(entry.key);
        const diag = parsed && globalThis.__jsbFailureDiagFormat?.matchFailureForTask?.(state.failureDiagLogs, parsed);
        if (diag) {
          const isManual = diag.category === "manual_pause";
          const prefix = isManual ? "【需人工处理】" : "";
          const diagLine = createElement(
            "div",
            `jsb-fleet-item__diag${isManual ? " jsb-fleet-item__diag--manual" : ""}`,
            prefix + diag.summary + (diag.action ? ` · ${diag.action}` : "")
          );
          diagLine.title = [diag.meta, diag.fullText].filter(Boolean).join(" | ");
          body.append(diagLine);
        }
      }
      const actions = createElement("div", "jsb-fleet-item__actions");
      const locate = createElement("button", "jsb-fleet-action", "定位");
      locate.type = "button";
      locate.title = "定位画布节点";
      locate.disabled = !parseQueueKey(entry.key);
      locate.addEventListener("click", () => locateTask(entry.key));
      const cancel = createElement("button", `jsb-fleet-action ${entry.status === "failed" ? "" : "jsb-fleet-action--danger"}`, entry.status === "failed" ? "重试" : "取消");
      cancel.type = "button";
      cancel.title = entry.status === "failed" ? "重新排队" : "取消任务或停止自动重试";
      cancel.disabled = !parseQueueKey(entry.key);
      cancel.addEventListener("click", () => entry.status === "failed" ? void retryTasks([entry.key]) : void cancelTask(entry.key));
      actions.append(locate, cancel);
      if (entry.status === "failed") {
        const remove = createElement("button", "jsb-fleet-action", "移除");
        remove.type = "button";
        remove.title = "移除失败记录，不删除画布节点或历史统计";
        remove.disabled = !parseQueueKey(entry.key);
        remove.addEventListener("click", () => void removeFailedTask(entry.key));
        actions.append(remove);
      }
      item.append(body, actions);
      list.append(item);
    }
  }

  // v1.6.0 契约渲染：后台尚未提供 fleet 段时，徽章与整条契约区保持隐藏。
  function formatCooldown(milliseconds) {
    const total = Math.max(0, Math.ceil(milliseconds / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  function renderContract() {
    const panel = state.fleetPanel;
    const fleet = state.snapshot.fleet;
    if (!panel || !fleet) return;
    const contract = panel.querySelector("[data-fleet-contract]");
    const effective = panel.querySelector("[data-fleet-effective]");
    const cooldown = panel.querySelector("[data-fleet-cooldown]");
    const heal = panel.querySelector("[data-fleet-heal]");
    if (!contract) return;

    const hasEffective = fleet.effectiveConcurrency !== null;
    if (effective) {
      effective.hidden = !hasEffective;
      effective.textContent = hasEffective
        ? `⚙ 有效并发 ${fleet.effectiveConcurrency}${fleet.concurrencyLimit ? `/${fleet.concurrencyLimit}` : ""}`
        : "";
      effective.title = hasEffective ? "后台按限流与健康度动态调整后的实际并发" : "";
    }

    const remaining = fleet.cooldownUntil - Date.now();
    if (cooldown) {
      cooldown.hidden = remaining <= 0;
      cooldown.textContent = remaining > 0 ? `❄ 冷却 ${formatCooldown(remaining)}` : "";
    }

    const healTotal = fleet.heal.attempts + fleet.heal.recovered + fleet.heal.pendingRetry;
    if (heal) {
      heal.hidden = healTotal === 0;
      heal.textContent = healTotal
        ? `🩹 自愈 ${fleet.heal.recovered}/${fleet.heal.attempts}${fleet.heal.pendingRetry ? ` · 待重试 ${fleet.heal.pendingRetry}` : ""}`
        : "";
    }

    contract.hidden = !hasEffective && remaining <= 0 && healTotal === 0;
    syncCooldownTicker();
  }

  function syncCooldownTicker() {
    const active = (state.snapshot.fleet?.cooldownUntil || 0) > Date.now();
    if (active && !state.cooldownTicker) {
      state.cooldownTicker = window.setInterval(() => renderFleet(), 1000);
    } else if (!active && state.cooldownTicker) {
      window.clearInterval(state.cooldownTicker);
      state.cooldownTicker = 0;
    }
  }

  function dispatchFleetEvent() {
    const fleet = state.snapshot.fleet || {};
    document.dispatchEvent(new CustomEvent("jsb-fleet-event", {
      detail: {
        effectiveConcurrency: fleet.effectiveConcurrency ?? null,
        cooldownUntil: fleet.cooldownUntil || 0,
        batchActive: state.snapshot.running.length + state.snapshot.waiting.length > 0
      }
    }));
  }

  function renderFleet() {
    if (!state.fleetButton || !state.fleetPanel) return;
    const running = state.snapshot.running.length;
    const waiting = state.snapshot.waiting.length;
    const failed = state.snapshot.failed.length;
    const active = running + waiting;
    state.fleetButton.classList.toggle("is-idle", active === 0 && failed === 0);
    state.fleetButton.classList.toggle("has-failed", failed > 0);
    const labelText = active === 0 && failed === 0
      ? "队列"
      : failed > 0
        ? (active > 0 ? `运行 ${running} · 排队 ${waiting} · 失败 ${failed}` : `失败 ${failed}`)
        : `运行 ${running} · 排队 ${waiting}`;
    state.fleetButton.querySelector("[data-fleet-label]").textContent = labelText;
    state.fleetButton.setAttribute("aria-label", active === 0 && failed === 0
      ? "打开任务队列，当前无任务"
      : `打开任务队列，运行 ${running} 个，排队 ${waiting} 个，失败 ${failed} 个`);
    state.fleetPanel.querySelector("[data-fleet-running]").textContent = String(running);
    state.fleetPanel.querySelector("[data-fleet-waiting]").textContent = String(waiting);
    state.fleetPanel.querySelector("[data-fleet-completed]").textContent = String(state.todayStats.completed);
    state.fleetPanel.querySelector("[data-fleet-failed]").textContent = String(failed);
    const retryAllBtn = state.fleetPanel.querySelector("[data-fleet-action=\"retryAll\"]");
    if (retryAllBtn) {
      retryAllBtn.textContent = failed > 0 ? `失败全部重试 (${failed})` : "失败全部重试";
      retryAllBtn.disabled = failed === 0;
    }
    const retryRecBtn = state.fleetPanel.querySelector("[data-fleet-action=\"retryRecoverable\"]");
    if (retryRecBtn) {
      retryRecBtn.disabled = failed === 0;
    }
    const pause = state.fleetPanel.querySelector("[data-fleet-action=\"pause\"]");
    if (pause) pause.textContent = state.snapshot.paused ? "恢复派发" : "暂停派发";
    const concurrency = state.fleetPanel.querySelector("[data-fleet-concurrency]");
    if (concurrency) concurrency.value = String(state.snapshot.maxConcurrency || 3);
    const targets = queueControlTargets();
    const cancelActive = state.fleetPanel.querySelector("[data-fleet-action=\"cancelActive\"]");
    if (cancelActive) cancelActive.disabled = targets.activeKeys.length === 0 || cancelActive.dataset.busy === "1";
    const clearFailed = state.fleetPanel.querySelector("[data-fleet-action=\"clearFailed\"]");
    if (clearFailed) clearFailed.disabled = targets.removableFailedKeys.length === 0 || clearFailed.dataset.busy === "1";
    renderContract();
    renderFleetList();
  }

  async function setQueuePaused(paused) {
    try {
      const response = await sendRuntime({ type: "SET_QUEUE_PAUSED", paused });
      if (!response?.accepted) throw new Error(response?.error || "队列操作失败");
      toast(paused ? "队列已暂停，运行中的任务继续" : "队列已恢复派发", { type: "success" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    }
  }

  async function setMaxConcurrency(value) {
    try {
      const response = await sendRuntime({ type: "SET_MAX_CONCURRENCY", value: Number(value) });
      if (!response?.accepted) throw new Error(response?.error || "并发设置失败");
      toast(`最大并发已设为 ${response.maxConcurrency}`, { type: "success" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    }
  }

  async function retryTasks(taskKeys) {
    const mode = arguments[1] === "recoverable-only" ? "recoverable-only" : "force";
    try {
      const response = await sendRuntime({ type: "RETRY_TASKS", taskKeys, mode });
      if (!response?.accepted) throw new Error(response?.error || "重试失败");
      const parts = [];
      if (response.retried) parts.push(`已重新排队 ${response.retried} 个任务`);
      if (response.skippedManualCount) parts.push(`已跳过 ${response.skippedManualCount} 个需人工处理任务（不浪费额度）`);
      const recovery = response.resultRecovery;
      if (recovery?.resumed) parts.push(`${recovery.resumed} 个任务已恢复原结果监听，不会重新生成`);
      if (recovery?.noMonitor) parts.push(`${recovery.noMonitor} 个结果恢复任务未重新生图：未找到已保存的结果监听。请打开原网页检查对话；如果右下角仍显示“重试图片回传”，点击该按钮。没有按钮时，请先确认原结果无法恢复，再决定是否新建任务`);
      if (recovery?.missingTab) parts.push(`${recovery.missingTab} 个结果恢复任务未重新生图：找不到原网页标签，请打开原对话并使用网页上的“重试图片回传”`);
      if (recovery?.failed) parts.push(`${recovery.failed} 个任务未重新生图：原结果监听恢复失败，请检查原网页是否仍打开、是否需要登录，然后再次重试`);
      if (!parts.length) parts.push(`已重新排队 ${response.retried || 0} 个任务`);
      toast(parts.join("；"), { type: response.retried || recovery?.resumed ? "success" : "info" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    }
  }

  function queueControlTargets() {
    const retrying = new Set(state.snapshot.retrying);
    return {
      activeKeys: [...new Set([...state.snapshot.waiting, ...state.snapshot.running, ...state.snapshot.retrying])],
      removableFailedKeys: state.snapshot.failed.filter((key) => isTaskKey(key) && !retrying.has(key))
    };
  }

  // 与 queuePolicy 共用同一份「任务键合法性」判定。
  const { isTaskKey } = globalThis.__jsbPolicyUtils || {};
  if (typeof isTaskKey !== "function") throw new Error("policyUtils.js 未加载：commandDeck 依赖共享工具层");

  function confirmBulkAction(message, count) {
    const policy = globalThis.__jsbProductivityCockpitPolicy;
    if (typeof policy?.confirmBulkAction === "function") return policy.confirmBulkAction(message, count, globalThis.confirm);
    return Number(count) > 0 && typeof globalThis.confirm === "function" && globalThis.confirm(message) === true;
  }

  async function removeFailedTask(taskKey) {
    try {
      const response = await sendRuntime({ type: "REMOVE_FAILED_TASK", taskKey });
      if (!response?.accepted) throw new Error(response?.error || "移除失败记录未被接受");
      toast(`已移除失败记录 ${response.removed || 0} 个`, { type: "success" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    }
  }

  async function clearFailedTasks(button) {
    const { removableFailedKeys } = queueControlTargets();
    if (!confirmBulkAction(`确定清除 ${removableFailedKeys.length} 条失败记录吗？`, removableFailedKeys.length)) return;
    if (button) {
      button.dataset.busy = "1";
      button.disabled = true;
    }
    try {
      const response = await sendRuntime({ type: "CLEAR_FAILED_TASKS" });
      if (!response?.accepted) throw new Error(response?.error || "清除失败记录未被接受");
      toast(`已清除失败记录 ${response.removed || 0} 个`, { type: "success" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    } finally {
      if (button) {
        delete button.dataset.busy;
        renderFleet();
      }
    }
  }

  async function cancelActiveTasks(button) {
    const { activeKeys } = queueControlTargets();
    if (!confirmBulkAction(`确定取消 ${activeKeys.length} 个活动任务吗？`, activeKeys.length)) return;
    if (button) {
      button.dataset.busy = "1";
      button.disabled = true;
    }
    try {
      const response = await sendRuntime({ type: "CANCEL_ACTIVE_TASKS" });
      if (!response?.accepted) throw new Error(response?.error || "取消活动任务未被接受");
      toast(`已取消活动任务 ${response.cancelled || 0} 个`, { type: "success" });
      await pullQueueSnapshot();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { type: "error" });
    } finally {
      if (button) {
        delete button.dataset.busy;
        renderFleet();
      }
    }
  }

  function createFleetUi() {
    if (state.fleetButton || !document.body) return;
    const button = createElement("button", "jsb-fleet-dock-btn");
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    const icon = createElement("span", "jsb-fleet-dock-btn__icon", "⏱");
    icon.setAttribute("aria-hidden", "true");
    const label = createElement("span", "jsb-fleet-dock-btn__label");
    label.dataset.fleetLabel = "1";
    button.append(icon, label);
    button.addEventListener("click", () => toggleFleet());

    const panel = createElement("aside", "jsb-fleet-panel");
    panel.hidden = true;
    panel.setAttribute("aria-label", "全局任务队列");
    const header = createElement("header", "jsb-fleet-panel__header");
    const heading = createElement("div", "jsb-fleet-panel__heading");
    heading.append(createElement("span", "jsb-fleet-panel__eyebrow", "指挥中心"), createElement("h2", "jsb-fleet-panel__title", "全局队列"));
    const close = createElement("button", "jsb-fleet-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "收起队列面板");
    close.addEventListener("click", () => toggleFleet(false));
    header.append(heading, close);
    const summary = createElement("div", "jsb-fleet-summary");
    for (const item of [["运行中", "running"], ["排队中", "waiting"], ["今日完成", "completed"], ["失败", "failed"]]) {
      const card = createElement("div", "jsb-fleet-summary__item");
      card.append(createElement("strong", "jsb-fleet-summary__value", "0"), createElement("span", "jsb-fleet-summary__label", item[0]));
      card.querySelector("strong").dataset[`fleet${item[1][0].toUpperCase()}${item[1].slice(1)}`] = "1";
      summary.append(card);
    }
    const list = createElement("div", "jsb-fleet-list");
    list.dataset.fleetList = "1";
    const empty = createElement("div", "jsb-fleet-empty", "暂无任务");
    empty.dataset.fleetEmpty = "1";
    // v1.6.0 契约条：有效并发 / 冷却倒计时 / 自愈计数，字段缺失时整条隐藏。
    const contract = createElement("div", "jsb-fleet-contract");
    contract.dataset.fleetContract = "1";
    contract.hidden = true;
    const effective = createElement("span", "jsb-fleet-badge", "");
    effective.dataset.fleetEffective = "1";
    const cooldown = createElement("span", "jsb-fleet-badge jsb-fleet-badge--cooldown", "");
    cooldown.dataset.fleetCooldown = "1";
    cooldown.hidden = true;
    const heal = createElement("span", "jsb-fleet-badge jsb-fleet-badge--heal", "");
    heal.dataset.fleetHeal = "1";
    heal.hidden = true;
    contract.append(effective, cooldown, heal);

    const controls = createElement("div", "jsb-fleet-controls");
    const pause = createElement("button", "jsb-fleet-action", "暂停派发");
    pause.type = "button";
    pause.dataset.fleetAction = "pause";
    pause.addEventListener("click", () => void setQueuePaused(!state.snapshot.paused));
    const concurrencyLabel = createElement("label", "jsb-fleet-concurrency", "并发");
    const concurrency = document.createElement("select");
    concurrency.dataset.fleetConcurrency = "1";
    concurrency.setAttribute("aria-label", "最大并发数");
    for (let value = 1; value <= 8; value += 1) concurrency.append(createElement("option", "", String(value)));
    concurrency.addEventListener("change", () => void setMaxConcurrency(concurrency.value));
    concurrencyLabel.append(concurrency);
    const retryAll = createElement("button", "jsb-fleet-action", "失败全部重试");
    retryAll.type = "button";
    retryAll.dataset.fleetAction = "retryAll";
    retryAll.addEventListener("click", () => void retryTasks(state.snapshot.failed, "force"));
    const retryRecoverable = createElement("button", "jsb-fleet-action", "仅重试可恢复");
    retryRecoverable.type = "button";
    retryRecoverable.dataset.fleetAction = "retryRecoverable";
    retryRecoverable.title = "仅重试网络/限流/瞬态失败项，跳过审核、参数与额度错误";
    retryRecoverable.addEventListener("click", () => void retryTasks(state.snapshot.failed, "recoverable-only"));
    const cancelActive = createElement("button", "jsb-fleet-action jsb-fleet-action--danger", "取消活动任务");
    cancelActive.type = "button";
    cancelActive.dataset.fleetAction = "cancelActive";
    cancelActive.addEventListener("click", () => void cancelActiveTasks(cancelActive));
    const clearFailed = createElement("button", "jsb-fleet-action jsb-fleet-action--danger", "清除失败记录");
    clearFailed.type = "button";
    clearFailed.dataset.fleetAction = "clearFailed";
    clearFailed.addEventListener("click", () => void clearFailedTasks(clearFailed));
    const director = createElement("button", "jsb-fleet-action jsb-fleet-action--director", "🔊 播报开启");
    director.type = "button";
    director.dataset.fleetDirector = "1";
    director.addEventListener("click", () => {
      setDirectorMuted(!state.directorMuted);
      toast(state.directorMuted ? "已静音播报" : "已开启播报", { type: "info" });
    });
    controls.append(pause, concurrencyLabel, retryAll, cancelActive, clearFailed, director);
    state.directorButton = director;
    updateDirectorButton();
    panel.append(header, summary, contract, controls, list, empty);
    document.body.append(button, panel);
    state.fleetButton = button;
    state.fleetPanel = panel;
    renderFleet();
  }

  function toggleFleet(force) {
    createFleetUi();
    state.fleetOpen = force === undefined ? !state.fleetOpen : Boolean(force);
    state.fleetPanel.hidden = !state.fleetOpen;
    state.fleetButton.setAttribute("aria-expanded", String(state.fleetOpen));
    state.fleetPanel.classList.toggle("is-open", state.fleetOpen);
    if (state.fleetOpen) {
      void pullQueueSnapshot();
      void loadTaskNames().then(renderFleet);
      void refreshTodayStats();
      void refreshFailureDiags();
    }
  }

  async function refreshFailureDiags() {
    try {
      const storage = globalThis.chrome?.storage?.local;
      if (!storage?.get) return;
      const stored = await storage.get(FAILURE_DIAG_KEY);
      state.failureDiagLogs = Array.isArray(stored?.[FAILURE_DIAG_KEY]) ? stored[FAILURE_DIAG_KEY] : [];
      if (state.fleetOpen) renderFleetList();
    } catch {
      // ignore storage read error
    }
  }

  function openRawDb() {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) {
        reject(new Error("IndexedDB 不可用"));
        return;
      }
      const request = indexedDB.open("gpt-node-canvas");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法读取画布数据库"));
      request.onblocked = () => reject(new Error("画布数据库正被占用"));
    });
  }

  async function loadTaskNames() {
    try {
      const db = await openRawDb();
      if (!db.objectStoreNames.contains("projects")) {
        db.close();
        return;
      }
      const projects = await new Promise((resolve, reject) => {
        const request = db.transaction("projects", "readonly").objectStore("projects").getAll();
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
        request.onerror = () => reject(request.error || new Error("无法读取画布项目"));
      });
      db.close();
      const names = new Map();
      for (const project of projects) {
        const projectId = project?.id ?? project?.projectId;
        const nodes = project?.graph?.nodes;
        if (typeof projectId !== "string" || !Array.isArray(nodes)) continue;
        for (const node of nodes) {
          if (node?.kind !== "task" || typeof node.id !== "string") continue;
          const name = node.name || node.title || node.prompt;
          if (typeof name === "string" && name.trim()) names.set(`${projectId}\u0000${node.id}`, name.trim());
        }
      }
      state.taskNames = names;
    } catch {
      state.taskNames = new Map();
    }
  }

  async function pullQueueSnapshot() {
    try {
      const response = await sendRuntime({ type: "GET_QUEUE_SNAPSHOT" });
      if (response?.accepted && response.snapshot) {
        state.snapshot = normalizeSnapshot(response.snapshot);
        if (state.snapshot.failed.length > 0) void refreshFailureDiags();
        renderFleet();
        dispatchFleetEvent();
      }
    } catch {
      if (state.fleetOpen) toast("暂时无法读取任务队列", { type: "error" });
    }
  }

  async function refreshTodayStats() {
    const bundle = await readStatsBundle();
    state.todayStats = bundle.todayStats;
    state.statsHistory = bundle.history;
    renderFleet();
    renderStats(state.todayStats);
  }

  function createCommandUi() {
    if (state.cmdk || !document.body) return;
    const root = createElement("section", "jsb-cmdk");
    root.hidden = true;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "命令面板");
    const card = createElement("div", "jsb-cmdk__card");
    const heading = createElement("div", "jsb-cmdk__heading");
    heading.append(createElement("span", "jsb-cmdk__eyebrow", "指挥中心"), createElement("strong", "jsb-cmdk__title", "执行命令"));
    const hint = createElement("kbd", "jsb-cmdk__hint", "ESC");
    heading.append(hint);
    const input = createElement("input", "jsb-cmdk__input");
    input.type = "search";
    input.placeholder = "搜索命令…";
    input.setAttribute("aria-label", "搜索命令");
    input.addEventListener("input", () => {
      state.commandIndex = 0;
      renderCommands(input.value);
    });
    const list = createElement("div", "jsb-cmdk__list");
    list.setAttribute("role", "listbox");
    input.setAttribute("aria-controls", "jsb-cmdk-list");
    list.id = "jsb-cmdk-list";
    const footer = createElement("div", "jsb-cmdk__footer", "↑↓ 选择 · Enter 执行 · Esc 关闭");
    card.append(heading, input, list, footer);
    root.append(card);
    root.addEventListener("click", (event) => {
      if (event.target === root) closeCommandDeck();
    });
    document.body.append(root);
    state.cmdk = root;
    state.cmdkInput = input;
    state.cmdkList = list;
  }

  function normalizeQuery(query) {
    return String(query ?? "").replace(/\s+/g, "").toLocaleLowerCase();
  }

  function commandText(command) {
    const keywords = Array.isArray(command?.keywords) ? command.keywords.join(" ") : command?.keywords;
    return [command?.label, command?.hint, keywords].filter(Boolean).join(" ");
  }

  function matchCommand(command, query) {
    const normalized = normalizeQuery(query);
    return !normalized || normalizeQuery(commandText(command)).includes(normalized);
  }

  function filterTaskMatches(tasks, query) {
    const normalized = normalizeQuery(query);
    if (!normalized) return [];
    return (Array.isArray(tasks) ? tasks : []).filter((task) => {
      const text = [task?.label, task?.text].filter(Boolean).join(" ");
      return normalizeQuery(text).includes(normalized);
    });
  }

  function rankEntries(commandList, tasks, query) {
    const commands = (Array.isArray(commandList) ? commandList : [])
      .filter((command) => matchCommand(command, query))
      .map((command) => ({ type: "command", ...command }));
    const taskEntries = filterTaskMatches(tasks, query).map((task) => ({ type: "task", ...task }));
    return [...commands, ...taskEntries].slice(0, 8);
  }

  function findCanvasButton(label) {
    return document.querySelector(`.canvas-toolbar button[aria-label="${label}"]`);
  }

  function clickExisting(selector, missingMessage) {
    const button = document.querySelector(selector);
    if (!button) {
      toast(missingMessage, { type: "info" });
      return;
    }
    button.click();
  }

  function clickButtonByText(selector, text, missingMessage) {
    const button = [...document.querySelectorAll(selector)].find((candidate) => candidate.textContent?.includes(text));
    if (!button) {
      toast(missingMessage, { type: "info" });
      return;
    }
    button.click();
  }

  function applyTheme(theme) {
    const wow = globalThis.__jsbWow;
    if (typeof wow?.applyTheme === "function") wow.applyTheme(theme, true);
    const button = document.getElementById("jsb-theme-toggle");
    for (let index = 0; button && document.documentElement.dataset.jsbTheme !== theme && index < 3; index += 1) button.click();
    if (document.documentElement.dataset.jsbTheme === theme) return;
    document.documentElement.dataset.jsbTheme = theme;
    const app = document.querySelector(".canvas-app");
    if (app) app.dataset.jsbTheme = theme;
    try {
      globalThis.localStorage?.setItem("jsbTheme", theme);
    } catch {
      // 隐私模式下无法持久化时仍保留本次主题。
    }
  }

  const THEME_COMMANDS = [
    ["gold", "曜金黑", "切换到曜金黑主题", "主题 gold"],
    ["light", "极简白", "切换到极简白主题", "主题 light 白"],
    ["neon", "霓虹夜", "切换到霓虹夜主题", "主题 neon 霓虹"]
  ];

  const commands = [
    { id: "open-workbench", label: "打开个人创作工作台", hint: "查看项目与工作区", keywords: "工作台 项目 画布", run: () => globalThis.__jsbCanvasWorkbenchUI?.open?.() },
    { id: "workbench-settings", label: "工作台功能设置", hint: "单独关闭或恢复工作台功能", keywords: "工作台 设置 停用 恢复", run: () => globalThis.__jsbCanvasWorkbenchUI?.openSettings?.() },
    { id: "return-canvas", label: "返回画布", hint: "关闭个人创作工作台", keywords: "返回 画布", run: () => globalThis.__jsbCanvasWorkbenchUI?.close?.() },
    { id: "add-image-task", label: "新增生图任务", hint: "创建任务节点", keywords: "生图 节点 image", run: () => clickExisting('.canvas-toolbar button[aria-label="新增生图节点"]', "未找到新增生图入口") },
    { id: "add-text-task", label: "新增文字任务", hint: "创建文字节点", keywords: "文字 节点 text", run: () => clickExisting('.canvas-toolbar button[aria-label="新增文字节点"]', "未找到新增文字入口") },
    { id: "upload-image", label: "上传图片", hint: "导入图片到画布", keywords: "上传 图像 image", run: () => clickExisting('.canvas-toolbar button[aria-label="上传图像"]', "未找到上传图像入口") },
    { id: "save-backup", label: "保存画布备份", hint: "导出本地快照", keywords: "保存 备份 backup", run: saveCanvasBackup },
    { id: "toggle-fleet", label: "展开/收起队列面板", hint: "打开指挥中心", keywords: "队列 运行 任务 fleet 指挥中心", run: () => toggleFleet() },
    { id: "open-material-library", label: "打开素材库", hint: "浏览本地素材", keywords: "素材 素材库 library", run: () => clickButtonByText(".topbar-actions button", "素材库", "未找到素材库入口") },
    { id: "open-prompt-library", label: "打开提示词库", hint: "搜索与追加提示词", keywords: "提示词 提示词库 prompt", run: () => clickExisting("#jsb-prompt-lib", "未找到提示词库入口") },
    { id: "adapter-diagnostics", label: "适配器诊断", hint: "检查 ChatOpens 连接", keywords: "适配器 诊断 ChatOpens", run: () => clickExisting("#jsb-tools", "未找到适配器诊断入口") },
    ...THEME_COMMANDS.map(([id, label, hint, keywords]) => ({ id: `theme-${id}`, label, hint, keywords, run: () => applyTheme(id) })),
    { id: "compare-images", label: "图像对比", hint: "打开前后对比工具", keywords: "图像 对比 compare", run: () => clickExisting("#jsb-v1-compare-button", "未找到图像对比入口") },
    { id: "focus-all", label: "状态聚焦：全部", hint: "显示全部任务", keywords: "状态 聚焦 全部", run: () => clickExisting('[data-jsb-focus-filter="all"]', "未找到状态聚焦入口") },
    { id: "focus-queued", label: "状态聚焦：排队", hint: "只看排队任务", keywords: "状态 聚焦 排队 queued", run: () => clickExisting('[data-jsb-focus-filter="queued"]', "未找到状态聚焦入口") },
    { id: "focus-running", label: "状态聚焦：运行中", hint: "只看运行中任务", keywords: "状态 聚焦 运行中 running", run: () => clickExisting('[data-jsb-focus-filter="running"]', "未找到状态聚焦入口") },
    { id: "focus-failed", label: "状态聚焦：失败", hint: "只看失败任务", keywords: "状态 聚焦 失败 failed", run: () => clickExisting('[data-jsb-focus-filter="failed"]', "未找到状态聚焦入口") },
    { id: "focus-completed", label: "状态聚焦：完成", hint: "只看已完成任务", keywords: "状态 聚焦 完成 completed", run: () => clickExisting('[data-jsb-focus-filter="completed"]', "未找到状态聚焦入口") },
    { id: "zip-export", label: "打包下载全部结果", hint: "将结果图下载为 ZIP", keywords: "打包 下载 ZIP zip 结果", run: () => clickExisting("#jsb-zip-export-button", "未找到打包下载入口") },
    { id: "batch-selected", label: "批量运行选中任务", hint: "提交当前选中任务", keywords: "批量 运行 选中任务 batch", run: () => clickExisting(".jsb-batch-toolbar__button", "未找到批量运行入口") },
    { id: "toggle-director", label: "开启/关闭完成播报", hint: "语音汇总本批结果", keywords: "播报 语音 静音 director 汇总", run: () => setDirectorMuted(!state.directorMuted) },
    // [升级] 一键导出后台诊断日志：排障时不用再让用户去翻 %APPDATA% 找存储文件。
    { id: "assistant-v3", label: "打开 AI 创作助手", hint: "拆分镜头与制作套图", keywords: "商品 套图 生成 助手", run: () => clickExisting("#huajing-assistant-open","助手还未就绪") },
    { id: "safe-diagnostics", label: "导出脱敏诊断", hint: "仅保存队列数量、失败数与回传阶段统计", keywords: "诊断 反馈 diag", run: () => exportDiagnostics(true) },
    { id: "export-diagnostics", label: "导出诊断日志", hint: "含任务标识，仅供本机排障", keywords: "诊断 日志 排障 diag log", run: () => exportDiagnostics(false) }
  ];

  /**
   * [升级] 导出后台诊断日志。
   * 向后台索取运行日志，拼成 JSON 后交给主进程下载到用户的下载目录。
   */
  async function exportDiagnostics(summaryOnly=false) {
    let payload;
    try {
      payload = await sendRuntime({ type: "GET_DIAGNOSTICS" });
    } catch (error) {
      toast(`导出失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!payload?.accepted) {
      toast(`导出失败：${payload?.error || "后台没有返回诊断日志"}`);
      return;
    }
    const entries = Array.isArray(payload.entries) ? payload.entries : [];
    const returnTrace = Array.isArray(payload.returnTrace) ? payload.returnTrace : [];
    if (!summaryOnly && !entries.length && !returnTrace.length) {
      toast("暂无诊断日志：先运行一次任务再来导出。");
      return;
    }
    const { sanitizeFilenameText } = globalThis.__jsbPolicyUtils || {};
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const name = typeof sanitizeFilenameText === "function"
      ? sanitizeFilenameText("jsb-diagnostics", 40)
      : "jsb-diagnostics";
    const text = JSON.stringify(summaryOnly ? globalThis.__hjCanvasV3.diagnosticSummary(payload) : { exportedAt: payload.exportedAt, queue: payload.queue, entries, returnTrace }, null, 2);
    try {
      await chrome.downloads.download({
        url: `data:application/json;charset=utf-8,${encodeURIComponent(text)}`,
        filename: `${name}-${summaryOnly ? "summary-" : ""}${stamp}.json`,
        saveAs: true
      });
      toast(summaryOnly ? "已导出脱敏诊断统计。" : `诊断日志已导出（${entries.length + returnTrace.length} 条）`);
    } catch (error) {
      toast(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function commandAvailable(command) {
    if (typeof document === "undefined") return true;
    if (command.id === "open-workbench") return Boolean(globalThis.__jsbCanvasWorkbenchUI
      && globalThis.__jsbCanvasWorkbenchUI.isFeatureEnabled?.("workbench") !== false
      && !globalThis.__jsbCanvasWorkbenchUI.isOpen?.());
    if (command.id === "workbench-settings") return typeof globalThis.__jsbCanvasWorkbenchUI?.openSettings === "function";
    if (command.id === "return-canvas") return Boolean(globalThis.__jsbCanvasWorkbenchUI?.isOpen?.());
    if (command.id === "compare-images") return Boolean(document.querySelector("#jsb-v1-compare-button"));
    if (command.id.startsWith("focus-")) return Boolean(document.querySelector(`[data-jsb-focus-filter="${command.id.slice(6)}"]`));
    if (command.id === "zip-export") return Boolean(document.querySelector("#jsb-zip-export-button"));
    if (command.id === "batch-selected") {
      const button = document.querySelector(".jsb-batch-toolbar__button");
      return Boolean(button && !button.disabled && !button.closest("[hidden]"));
    }
    return true;
  }

  function collectTaskEntries() {
    return [...document.querySelectorAll(".task-card")].map((card, index) => {
      const node = card.closest(".react-flow__node");
      const prompt = card.querySelector(".task-prompt")?.value || card.querySelector(".task-prompt")?.textContent || "";
      const connectedText = [...card.querySelectorAll(".text-input-preview span")].map((element) => element.textContent || "").join(" ");
      const text = [prompt, connectedText].filter(Boolean).join(" ") || card.textContent || "";
      return {
        id: node?.getAttribute("data-id") || node?.getAttribute("data-nodeid") || `task-${index}`,
        label: card.querySelector(".task-title")?.textContent?.trim() || "未命名任务",
        status: card.querySelector(".task-status")?.getAttribute("data-status") || "idle",
        text,
        node
      };
    });
  }

  function taskStatusLabel(status) {
    return {
      idle: "尚未运行",
      queued: "等待运行",
      sending: "正在发送",
      generating: "生成中",
      completed: "已完成",
      failed: "运行失败",
      manual_action: "需要手动处理"
    }[status] || status || "未知状态";
  }

  function focusTask(entry) {
    const node = entry.node || [...document.querySelectorAll(".react-flow__node")].find((candidate) => (
      candidate.getAttribute("data-id") || candidate.getAttribute("data-nodeid")
    ) === entry.id);
    if (!node) {
      toast("当前画布未找到该任务节点", { type: "info" });
      return;
    }
    node.scrollIntoView({ block: "center", inline: "center" });
    node.classList.add("jsb-focus-target");
    window.setTimeout(() => node.classList.remove("jsb-focus-target"), 1600);
  }

  const cmdkPolicy = { normalizeQuery, matchCommand, rankEntries };

  function saveCanvasBackup() {
    const button = [...document.querySelectorAll(".topbar-actions button")].find((candidate) => candidate.textContent?.includes("保存画布"));
    if (!button) {
      toast("未找到保存画布入口", { type: "info" });
      return;
    }
    button.click();
  }

  function renderCommands(query = "") {
    state.filteredCommands = rankEntries(commands.filter(commandAvailable), collectTaskEntries(), query);
    state.commandIndex = Math.max(0, Math.min(state.commandIndex, state.filteredCommands.length - 1));
    state.cmdkList.replaceChildren();
    for (const [index, entry] of state.filteredCommands.entries()) {
      const item = createElement("button", `jsb-cmdk__item${entry.type === "task" ? " jsb-cmdk__item--task" : ""}`);
      item.type = "button";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(index === state.commandIndex));
      item.id = `jsb-cmdk-option-${index}`;
      if (entry.type === "task") {
        const snippet = String(entry.text || "").replace(/\s+/g, " ").trim().slice(0, 40);
        const status = createElement("span", "jsb-cmdk__task-status", taskStatusLabel(entry.status));
        status.dataset.status = entry.status || "idle";
        item.append(
          createElement("span", "jsb-cmdk__item-label", snippet ? `${entry.label} / ${snippet}` : entry.label),
          status
        );
      } else {
        item.append(createElement("span", "jsb-cmdk__item-label", entry.label), createElement("span", "jsb-cmdk__item-hint", entry.hint || (index === state.commandIndex ? "Enter 执行" : "")));
      }
      // [FIX] 原实现在 mouseenter 里整列重建（replaceChildren），
      // DOM 变更后光标下的新节点会再次收到 mouseenter，形成持续重建与闪烁。
      // 改为只更新高亮状态，不重建 DOM。
      item.addEventListener("mouseenter", () => setActiveCommandIndex(index, false));
      item.addEventListener("click", () => executeCommand(index));
      state.cmdkList.append(item);
      if (index === state.commandIndex) item.scrollIntoView?.({ block: "nearest" });
    }
    state.cmdkInput.setAttribute("aria-activedescendant", state.filteredCommands.length ? `jsb-cmdk-option-${state.commandIndex}` : "");
    if (state.filteredCommands.length === 0) state.cmdkList.append(createElement("div", "jsb-cmdk__empty", "没有匹配的命令或任务"));
  }

  /**
   * 更新命令面板的当前高亮项（不重建 DOM）。
   * @param {number} index 目标序号
   * @param {boolean} scroll 是否滚动到可见区域
   */
  function setActiveCommandIndex(index, scroll) {
    state.commandIndex = index;
    const items = [...(state.cmdkList?.children || [])];
    items.forEach((element, position) => element.setAttribute?.("aria-selected", String(position === index)));
    state.cmdkInput?.setAttribute?.(
      "aria-activedescendant",
      state.filteredCommands.length ? `jsb-cmdk-option-${index}` : ""
    );
    if (scroll) items[index]?.scrollIntoView?.({ block: "nearest" });
  }

  function executeCommand(index) {
    const entry = state.filteredCommands[index];
    if (!entry) return;
    closeCommandDeck();
    if (entry.type === "task") focusTask(entry);
    else entry.run();
  }

  function openCommandDeck() {
    createCommandUi();
    if (state.cmdkOpen) return;
    state.previousFocus = document.activeElement;
    state.cmdkOpen = true;
    state.cmdk.hidden = false;
    state.cmdkInput.value = "";
    renderCommands("");
    state.cmdkInput.focus();
  }

  function closeCommandDeck() {
    if (!state.cmdkOpen) return;
    state.cmdkOpen = false;
    state.cmdk.hidden = true;
    const previous = state.previousFocus;
    state.previousFocus = null;
    if (previous && typeof previous.focus === "function" && document.contains(previous)) previous.focus();
  }

  // [FIX P0] 桌面桥接（desktop-canvas.js）的 storage 只返回 Promise、忽略回调，
  // 回调式调用会让 Promise 永不 settle，导致统计面板整体失效。
  // 改为 Promise 风格：Chrome MV3 与桌面桥接两种环境都支持。
  async function readLocal(keys) {
    if (!globalThis.chrome?.storage?.local) throw new Error("扩展存储不可用");
    return (await chrome.storage.local.get(keys)) || {};
  }

  async function writeLocal(value) {
    if (!globalThis.chrome?.storage?.local) throw new Error("扩展存储不可用");
    await chrome.storage.local.set(value);
  }

  async function readStatsBundle() {
    const today = todayKey();
    try {
      const stored = await readLocal([STATS_KEY, HISTORY_KEY]);
      const daily = stored[STATS_KEY];
      let history = Array.isArray(stored[HISTORY_KEY])
        ? stored[HISTORY_KEY].map((entry) => normalizeStatsEntry(entry, "")).filter((entry) => entry.date).slice(-HISTORY_CAP)
        : [];
      if (daily?.date && daily.date !== today) {
        history = mergeDailyStatsHistory(history, daily, today);
        await writeLocal({ [HISTORY_KEY]: history, [STATS_KEY]: { ...EMPTY_STATS, date: today } });
        return { todayStats: { ...EMPTY_STATS, date: today }, history };
      }
      return { todayStats: normalizeStatsEntry(daily, today), history };
    } catch {
      return { todayStats: { ...EMPTY_STATS, date: today }, history: [] };
    }
  }

  function dateLabel(date) {
    const [, month, day] = String(date).split("-").map(Number);
    return `${month}/${day}`;
  }

  function renderWeekChart(history, todayStats) {
    if (!state.statsDialog) return;
    const chart = state.statsDialog.querySelector("[data-jsb-week-chart]");
    if (!chart) return;
    const today = todayKey();
    const entries = buildWeekStats(history, todayStats, today);
    const maxCompleted = Math.max(1, ...entries.map((entry) => entry.completed));
    chart.replaceChildren();
    const heading = createElement("div", "jsb-week-heading", "近 7 天完成趋势");
    const bars = createElement("div", "jsb-week-bars");
    for (const entry of entries) {
      const column = createElement("div", "jsb-week-column");
      const bar = createElement("div", "jsb-week-bar");
      const height = entry.completed > 0 ? Math.max(2, Math.round(entry.completed / maxCompleted * 40)) : 2;
      bar.style.height = `${height}px`;
      bar.title = `${dateLabel(entry.date)} · 完成 ${entry.completed} · 失败 ${entry.failed}`;
      bar.classList.toggle("is-today", entry.date === today);
      const label = createElement("span", "jsb-week-label", dateLabel(entry.date));
      column.append(bar, label);
      bars.append(column);
    }
    chart.append(heading, bars);
  }

  function renderStats(stats, history = state.statsHistory) {
    if (!state.statsDialog) return;
    state.statsDialog.querySelector('[data-stat="images"]').textContent = String(stats.images);
    state.statsDialog.querySelector('[data-stat="completed"]').textContent = String(stats.completed);
    state.statsDialog.querySelector('[data-stat="failed"]').textContent = String(stats.failed);
    const average = stats.completed > 0 && stats.totalDurationMs > 0 ? formatDuration(stats.totalDurationMs / stats.completed) : "--";
    state.statsDialog.querySelector('[data-stat="average"]').textContent = average;
    const noteEl = state.statsDialog.querySelector(".jsb-stats-dialog__note");
    const metrics = state.snapshot?.metrics;
    if (noteEl && metrics && metrics.total > 0) {
      const ratePct = (metrics.successRate * 100).toFixed(1);
      const p50 = metrics.p50DurationMs > 0 ? formatDuration(metrics.p50DurationMs) : "--";
      noteEl.textContent = `近 ${metrics.total} 次运行成功率 ${ratePct}%（自愈 ${metrics.autoRecoveredCount} 次 · P50 耗时 ${p50}）`;
    }
    renderWeekChart(history, stats);
  }

  function createStatsUi() {
    if (state.statsDialog || !document.body) return;
    const dialog = createElement("section", "jsb-stats-dialog");
    dialog.hidden = true;
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "今日统计");
    const card = createElement("div", "jsb-stats-dialog__card");
    const header = createElement("header", "jsb-stats-dialog__header");
    const heading = createElement("div");
    heading.append(createElement("span", "jsb-stats-dialog__eyebrow", "运行概览"), createElement("h2", "jsb-stats-dialog__title", "今日统计"));
    const close = createElement("button", "jsb-stats-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭统计");
    close.addEventListener("click", () => closeStats());
    header.append(heading, close);
    const grid = createElement("div", "jsb-stats-grid");
    for (const item of [["images", "生成图片"], ["completed", "完成任务"], ["failed", "失败任务"], ["average", "平均耗时"]]) {
      const metric = createElement("div", "jsb-stats-metric");
      metric.append(createElement("strong", "jsb-stats-metric__value", "--"), createElement("span", "jsb-stats-metric__label", item[1]));
      metric.querySelector("strong").dataset.stat = item[0];
      grid.append(metric);
    }
    const note = createElement("p", "jsb-stats-dialog__note", "按本地日期统计；缺少任务时间戳时不估算平均耗时。");
    const weekChart = createElement("section", "jsb-week-chart");
    weekChart.dataset.jsbWeekChart = "1";
    weekChart.setAttribute("aria-label", "近 7 天完成趋势");
    card.append(header, grid, weekChart, note);
    dialog.append(card);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeStats();
    });
    document.body.append(dialog);
    state.statsDialog = dialog;
  }

  async function openStats() {
    createStatsUi();
    if (state.statsOpen) return;
    state.statsPreviousFocus = document.activeElement;
    state.statsOpen = true;
    state.statsDialog.hidden = false;
    const bundle = await readStatsBundle();
    state.todayStats = bundle.todayStats;
    state.statsHistory = bundle.history;
    renderStats(state.todayStats, state.statsHistory);
    renderFleet();
    state.statsDialog.querySelector(".jsb-stats-close").focus();
  }

  function closeStats() {
    if (!state.statsOpen) return;
    state.statsOpen = false;
    state.statsDialog.hidden = true;
    const previous = state.statsPreviousFocus;
    state.statsPreviousFocus = null;
    if (previous && typeof previous.focus === "function" && document.contains(previous)) previous.focus();
  }

  function ensureStatsButton() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions || actions.querySelector("#jsb-stats-button")) return;
    const button = createElement("button", "topbar-tool-button", "📊 统计");
    button.id = "jsb-stats-button";
    button.type = "button";
    button.title = "查看今日统计";
    button.addEventListener("click", () => void openStats());
    actions.prepend(button);
  }

  function scan() {
    state.scanQueued = false;
    createFleetUi();
    createCommandUi();
    createStatsUi();
    ensureStatsButton();
    trackDirectorTransitions();
    if (!state.hasPulledInitialSnapshot) {
      state.hasPulledInitialSnapshot = true;
      void pullQueueSnapshot();
      void refreshTodayStats();
    }
  }

  function scheduleScan() {
    if (state.scanQueued) return;
    state.scanQueued = true;
    window.requestAnimationFrame(scan);
  }

  function onGlobalKeydown(event) {
    const isCmdkInput = event.target?.closest?.(".jsb-cmdk__input");
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !isCmdkInput) {
      event.preventDefault();
      openCommandDeck();
      return;
    }
    if (state.cmdkOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeCommandDeck();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const count = state.filteredCommands.length;
        if (count > 0) {
          state.commandIndex = (state.commandIndex + delta + count) % count;
          renderCommands(state.cmdkInput.value);
        }
      } else if (event.key === "Enter") {
        event.preventDefault();
        executeCommand(state.commandIndex);
      }
      return;
    }
    if (state.statsOpen && event.key === "Escape") {
      event.preventDefault();
      closeStats();
    }
  }

  function boot() {
    if (globalThis.__jsbCommandDeckInstalled) return;
    globalThis.__jsbCommandDeckInstalled = true;
    document.addEventListener("keydown", onGlobalKeydown, true);
    state.directorMuted = readDirectorMuted();
    if (document.body) {
      // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
      const scheduler = globalThis.__jsbDomScheduler;
      if (scheduler?.register) scheduler.register("commandDeck", scan, { selectors: [".topbar-actions", ".task-card"] });
      else {
        const observer = new MutationObserver(scheduleScan);
        observer.observe(document.body, { childList: true, subtree: true });
      }
    }
    if (globalThis.chrome?.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message) => {
        if (message?.type !== "QUEUE_CHANGED") return;
        state.snapshot = normalizeSnapshot(message.snapshot);
        renderFleet();
        dispatchFleetEvent();
        void refreshTodayStats();
      });
    }
    scan();
    window.setInterval(() => void refreshTodayStats(), 60 * 1000);
  }

  const statsPolicy = { mergeDailyStatsHistory, buildWeekStats };
  globalThis.__jsbStatsPolicy = statsPolicy;
  globalThis.__jsbCmdk = cmdkPolicy;
  if (typeof module === "object" && module.exports) module.exports = { ...statsPolicy, ...cmdkPolicy };
  if (typeof document === "undefined") return;

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
  else boot();
})();
