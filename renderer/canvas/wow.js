/* 杰视帮画布｜体验层：主题切换与任务完成反馈。 */
(() => {
  "use strict";

  const THEMES = ["gold", "light", "neon"];
  const THEME_LABELS = {
    gold: "曜金黑",
    light: "极简白",
    neon: "霓虹夜"
  };
  const THEME_KEY = "jsbTheme";
  const ACTIVE_STATUSES = new Set(["queued", "sending", "generating"]);
  const statusStates = new Map();
  const celebrationTimes = new Map();
  let scanQueued = false;

  function reducedMotion() {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  }

  function readTheme() {
    try {
      const stored = globalThis.localStorage?.getItem(THEME_KEY);
      return THEMES.includes(stored) ? stored : "gold";
    } catch {
      return "gold";
    }
  }

  function applyTheme(theme, persist) {
    const value = THEMES.includes(theme) ? theme : "gold";
    document.documentElement.dataset.jsbTheme = value;
    const app = document.querySelector(".canvas-app");
    if (app) app.dataset.jsbTheme = value;
    if (persist) {
      try {
        globalThis.localStorage?.setItem(THEME_KEY, value);
      } catch {
        // 隐私模式下无法持久化时仍保留本次主题。
      }
    }
    const button = document.getElementById("jsb-theme-toggle");
    if (button) {
      button.dataset.theme = value;
      button.textContent = `🎨 ${THEME_LABELS[value]}`;
      button.title = `当前主题：${THEME_LABELS[value]}，点击切换`;
      button.setAttribute("aria-label", `切换主题，当前${THEME_LABELS[value]}`);
    }
  }

  function syncAppTheme() {
    const value = document.documentElement.dataset.jsbTheme || readTheme();
    const app = document.querySelector(".canvas-app");
    if (app && app.dataset.jsbTheme !== value) app.dataset.jsbTheme = value;
  }

  function ensureThemeButton() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions || document.getElementById("jsb-theme-toggle")) return;

    const button = document.createElement("button");
    button.id = "jsb-theme-toggle";
    button.className = "topbar-tool-button";
    button.type = "button";
    button.textContent = "🎨 主题";
    button.addEventListener("click", () => {
      const current = document.documentElement.dataset.jsbTheme || "gold";
      const index = THEMES.indexOf(current);
      applyTheme(THEMES[(index + 1) % THEMES.length], true);
    });
    actions.prepend(button);
    applyTheme(document.documentElement.dataset.jsbTheme || readTheme(), false);
  }

  function statusKey(statusElement) {
    const node = statusElement.closest(".react-flow__node");
    const id = node?.getAttribute("data-id") || node?.getAttribute("data-nodeid");
    if (id) return `node:${id}`;
    const card = statusElement.closest(".task-card");
    return card ? `card:${card.parentElement?.textContent?.slice(0, 80) || "unknown"}` : "status";
  }

  function celebrate(statusElement, key) {
    if (reducedMotion()) return;
    const now = Date.now();
    const last = celebrationTimes.get(key) || 0;
    if (now - last < 5000) return;
    celebrationTimes.set(key, now);

    const target = statusElement.closest(".react-flow__node")
      || statusElement.closest(".task-card")
      || statusElement;
    const rect = target.getBoundingClientRect();
    const burst = document.createElement("div");
    burst.className = "jsb-completion-burst";
    burst.setAttribute("data-jsb-completion-burst", "1");
    burst.setAttribute("aria-hidden", "true");
    burst.style.left = `${rect.left + rect.width / 2}px`;
    burst.style.top = `${rect.top + rect.height / 2}px`;
    (document.body || document.documentElement).append(burst);

    for (let index = 0; index < 24; index += 1) {
      const particle = document.createElement("i");
      particle.className = "jsb-completion-particle";
      const angle = Math.random() * Math.PI * 2;
      const distance = 40 + Math.random() * 50;
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance + 24;
      const arcHeight = 20 + Math.random() * 22;
      const rotation = -180 + Math.random() * 360;
      burst.append(particle);
      if (typeof particle.animate === "function") {
        particle.animate([
          { transform: "translate(0, 0) rotate(0deg)", opacity: 1 },
          { transform: `translate(${x * 0.55}px, ${y - arcHeight}px) rotate(${rotation * 0.45}deg)`, opacity: .86 },
          { transform: `translate(${x}px, ${y}px) rotate(${rotation}deg)`, opacity: 0 }
        ], { duration: 1000, easing: "cubic-bezier(.2, .8, .3, 1)", fill: "forwards" });
      } else {
        window.requestAnimationFrame(() => {
          particle.style.transition = "transform 1s cubic-bezier(.2, .8, .3, 1), opacity 1s ease";
          particle.style.transform = `translate(${x}px, ${y}px) rotate(${rotation}deg)`;
          particle.style.opacity = "0";
        });
      }
    }
    window.setTimeout(() => burst.remove(), 1200);
  }

  function scanStatuses() {
    const seen = new Set();
    document.querySelectorAll(".task-status[data-status]").forEach((statusElement) => {
      const key = statusKey(statusElement);
      const status = statusElement.getAttribute("data-status") || "idle";
      const previous = statusStates.get(key);
      if (previous && ACTIVE_STATUSES.has(previous) && status === "completed") celebrate(statusElement, key);
      statusStates.set(key, status);
      seen.add(key);
    });
    statusStates.forEach((_, key) => {
      if (!seen.has(key)) statusStates.delete(key);
    });
    const now = Date.now();
    celebrationTimes.forEach((time, key) => {
      if (now - time >= 5000) celebrationTimes.delete(key);
    });
  }

  function scan() {
    scanQueued = false;
    syncAppTheme();
    ensureThemeButton();
    scanStatuses();
  }

  function scheduleScan() {
    if (scanQueued || document.hidden) return;
    scanQueued = true;
    window.setTimeout(scan, 0);
  }

  function init() {
    applyTheme(readTheme(), false);
    scan();
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    // [LUNA] selectors 补 .topbar-actions / .canvas-app：主题按钮挂在顶栏，
    //        React 晚挂载时也能触发补扫；注册后立即定向扫一次。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("wow", scan, {
        selectors: [".topbar-actions", ".canvas-app", ".task-card", ".task-status"]
      });
      scheduler.requestScan?.("wow");
    } else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-status"]
      });
    }
    document.addEventListener("visibilitychange", scheduleScan);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
