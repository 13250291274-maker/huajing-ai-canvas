/**
 * 杰视帮等待可感知包：Toast 通知层。
 * 职责：提供全局 __jsbToast(message, options)，管理右下角通知堆叠、计时与动作。
 * 加载顺序：index.html body 末尾在 platformPatch、canvasHooks、uiLayout 之后加载。
 * 关系：platformPatch 只调用本层暴露的全局函数；本层不改动 React 管理的 DOM。
 */
(() => {
  "use strict";

  const MAX_TOASTS = 4;
  const EXIT_MS = 180;

  function getContainer() {
    const container = document.getElementById("jsb-toast-container");
    if (container) return container;
    const host = document.body || document.documentElement;
    if (!host) return null;
    const created = document.createElement("div");
    created.id = "jsb-toast-container";
    created.className = "jsb-toast-container";
    created.setAttribute("aria-live", "polite");
    created.setAttribute("aria-label", "通知");
    host.append(created);
    return created;
  }

  function clearTimer(toast) {
    if (toast.__jsbTimer) {
      window.clearTimeout(toast.__jsbTimer);
      toast.__jsbTimer = 0;
    }
  }

  function dismiss(toast, immediate) {
    if (!toast || toast.__jsbClosed) return;
    toast.__jsbClosed = true;
    clearTimer(toast);
    if (immediate) {
      toast.remove();
      return;
    }
    toast.classList.remove("is-visible");
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), EXIT_MS);
  }

  function normalizeType(type) {
    return ["info", "success", "warning", "error"].includes(type) ? type : "info";
  }

  function show(message, options) {
    const opts = options && typeof options === "object" ? options : {};
    const container = getContainer();
    if (!container) return null;
    // 清掉仍在淡出中的已关闭节点，避免队首节点使淘汰循环无法前进。
    for (const child of [...container.children]) {
      if (child.__jsbClosed) child.remove();
    }
    while (container.children.length >= MAX_TOASTS) {
      const oldest = container.firstElementChild;
      if (!oldest) break;
      dismiss(oldest, true);
      // dismiss 对已关闭节点会直接返回；无论状态如何都要腾出一个位置。
      if (oldest.isConnected) oldest.remove();
    }

    const type = normalizeType(opts.type);
    const toast = document.createElement("div");
    toast.className = `jsb-toast jsb-toast--${type}`;
    toast.setAttribute("role", type === "error" ? "alert" : "status");

    const content = document.createElement("div");
    content.className = "jsb-toast__content";
    const text = document.createElement("div");
    text.className = "jsb-toast__message";
    text.textContent = String(message ?? "");
    content.append(text);

    const actions = Array.isArray(opts.actions) ? opts.actions : [];
    if (actions.length) {
      const actionRow = document.createElement("div");
      actionRow.className = "jsb-toast__actions";
      actions.forEach((action) => {
        if (!action || typeof action.label !== "string") return;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "jsb-toast__action";
        button.textContent = action.label;
        button.addEventListener("click", () => {
          if (typeof action.onClick === "function") action.onClick();
        });
        actionRow.append(button);
      });
      if (actionRow.childElementCount) content.append(actionRow);
    }

    const close = document.createElement("button");
    close.type = "button";
    close.className = "jsb-toast__close";
    close.setAttribute("aria-label", "关闭通知");
    close.textContent = "×";
    close.addEventListener("click", () => dismiss(toast, false));
    toast.append(content, close);
    container.append(toast);

    let remaining = Number.isFinite(opts.duration)
      ? Math.max(0, opts.duration)
      : type === "error" ? 8000 : 5000;
    let startedAt = 0;

    function schedule() {
      if (toast.__jsbClosed || toast.__jsbTimer || toast.matches(":hover") || toast.contains(document.activeElement)) return;
      // [FIX] duration 为 0 时旧逻辑把「无倒计时」当成「不调度」，
      // 结果是 toast 永久驻留，堆满后新的通知反而显示不出来。
      if (remaining <= 0) {
        dismiss(toast, false);
        return;
      }
      startedAt = Date.now();
      toast.__jsbTimer = window.setTimeout(() => {
        remaining = 0;
        dismiss(toast, false);
      }, remaining);
    }

    function pause() {
      if (!toast.__jsbTimer) return;
      window.clearTimeout(toast.__jsbTimer);
      toast.__jsbTimer = 0;
      remaining = Math.max(0, remaining - (Date.now() - startedAt));
    }
    toast.addEventListener("mouseenter", pause);
    toast.addEventListener("focusin", pause);
    toast.addEventListener("focusout", () => window.setTimeout(schedule, 0));
    toast.addEventListener("mouseleave", schedule);
    window.requestAnimationFrame(() => toast.classList.add("is-visible"));
    schedule();
    return toast;
  }

  globalThis.__jsbToast = show;
})();
