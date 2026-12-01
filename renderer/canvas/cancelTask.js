/**
 * v2.1.0 任务卡取消入口。
 * 画布卡片直接显示取消按钮，后台负责停止源网页生成并清理队列。
 */
(() => {
  "use strict";
  const ACTIVE = new Set(["queued", "sending", "generating"]);
  const BUTTON_ATTR = "data-jsb-cancel-task";
  const DB_NAME = "gpt-node-canvas";
  const TOAST = (message, type = "info") => {
    if (typeof globalThis.__jsbToast === "function") globalThis.__jsbToast(message, { type });
    else if (type === "error") globalThis.alert?.(message);
  };

  function nodeIdOf(card) {
    const node = card?.closest?.(".react-flow__node");
    return node?.getAttribute("data-id") || node?.getAttribute("data-nodeid") || "";
  }

  function openProjectDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法读取画布数据库"));
      request.onblocked = () => reject(new Error("画布数据库被其他页面占用"));
    });
  }

  async function currentProjectId() {
    const db = await openProjectDb();
    try {
      const projects = await new Promise((resolve, reject) => {
        const request = db.transaction("projects", "readonly").objectStore("projects").getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => reject(request.error || new Error("读取画布失败"));
      });
      projects.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const id = projects[0]?.id;
      if (typeof id !== "string" || !id) throw new Error("没有找到当前画布");
      return id;
    } finally {
      db.close();
    }
  }

  async function requestCancel(card, button) {
    const taskId = nodeIdOf(card);
    if (!taskId || button.disabled) return;
    const status = card.querySelector(".task-status")?.getAttribute("data-status") || "idle";
    if (!ACTIVE.has(status)) return;
    button.disabled = true;
    button.textContent = "取消中…";
    button.setAttribute("aria-busy", "true");
    try {
      const projectId = await currentProjectId();
      const response = await chrome.runtime.sendMessage({ type: "CANCEL_TASK", projectId, taskId });
      if (!response?.accepted) throw new Error(response?.error || "后台没有接受取消请求");
      TOAST("已取消生成任务", "success");
      syncCard(card);
    } catch (error) {
      button.disabled = false;
      button.textContent = "取消生成";
      button.removeAttribute("aria-busy");
      TOAST(`取消失败：${error instanceof Error ? error.message : String(error)}`, "error");
    }
  }

  function syncCard(card) {
    const status = card.querySelector(".task-status")?.getAttribute("data-status") || "idle";
    const button = card.querySelector(`[${BUTTON_ATTR}]`);
    if (!button) return;
    const active = ACTIVE.has(status);
    button.hidden = !active;
    if (!active && !button.getAttribute("aria-busy")) return;
    if (active && !button.getAttribute("aria-busy")) {
      button.disabled = false;
      button.textContent = "取消生成";
      button.title = "立即停止此任务的生图并关闭任务网页";
    }
  }

  function inject(card) {
    if (!card || !nodeIdOf(card)) return;
    const actions = card.querySelector(".task-card__actions");
    if (!actions || actions.querySelector(`[${BUTTON_ATTR}]`)) {
      syncCard(card);
      return;
    }
    card.setAttribute("data-jsb-cancel-hook", "1");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button nodrag jsb-cancel-task-button jsb-cancel-task-button--primary";
    button.setAttribute(BUTTON_ATTR, "1");
    button.setAttribute("aria-label", "取消生成");
    button.title = "立即停止此任务的生图并关闭任务网页";
    button.textContent = "取消生成";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void requestCancel(card, button);
    });
    actions.append(button);
    syncCard(card);
  }

  function scan(roots = [], full = false) {
    if (full || !roots.length) document.querySelectorAll(".task-card").forEach(inject);
    for (const root of roots) {
      if (!(root instanceof Element)) continue;
      if (root.matches(".task-card")) inject(root);
      root.querySelectorAll?.(".task-card").forEach(inject);
    }
    document.querySelectorAll(".task-card[data-jsb-cancel-hook]").forEach(syncCard);
  }

  const scheduler = globalThis.__jsbDomScheduler;
  if (scheduler?.register) {
    scheduler.register("cancelTask", (context) => scan(context?.roots || [], Boolean(context?.full)), {
      selectors: [".task-card", ".task-card__actions", ".task-status"]
    });
    scheduler.requestFullScan?.();
  } else {
    scan([], true);
    window.setTimeout(() => scan([], true), 500);
  }
})();
