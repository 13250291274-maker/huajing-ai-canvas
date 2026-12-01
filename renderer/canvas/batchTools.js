/**
 * 杰视帮画布｜批量运行工具
 * 依赖 React Flow 的选中态，只负责把用户选中的任务按顺序交给原有运行按钮。
 */
(() => {
  "use strict";

  let toolbar;
  let scanQueued = false;
  let submitting = false;

  function selectedTasks() {
    return [...document.querySelectorAll(".react-flow__node.selected")]
      .map((node) => ({ node, card: node.querySelector(".task-card"), button: node.querySelector("button.run-button") }))
      .filter((entry) => entry.card && entry.button);
  }

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function notify(message, type = "info") {
    globalThis.__jsbToast?.(message, { type, duration: 2600 });
  }

  async function runSelected() {
    if (submitting) return;
    const entries = selectedTasks().filter((entry) => !entry.button.disabled);
    if (!entries.length) {
      notify("选中的任务都在运行中，或还没有准备好", "warning");
      return;
    }
    submitting = true;
    ensureToolbar();
    let started = 0;
    try {
    for (const entry of entries) {
      if (!entry.button.isConnected || entry.button.disabled) continue;
      entry.button.click();
      started += 1;
      await new Promise((resolve) => window.setTimeout(resolve, 180));
    }
    notify(`已提交 ${started} 个任务，后续由队列自动派发`, "success");
    } finally {
      submitting = false;
      scheduleScan();
    }
  }

  function ensureToolbar() {
    if (!toolbar?.isConnected) {
      toolbar = make("div", "jsb-batch-toolbar");
      toolbar.setAttribute("role", "toolbar");
      toolbar.setAttribute("aria-label", "批量任务工具");
      // 工具条自身是本模块产出，标记静态后可避免"写入 -> 重扫 -> 再写入"的自激循环。
      globalThis.__jsbDomScheduler?.markStatic?.(toolbar);
      document.body?.append(toolbar);
    }
    const entries = selectedTasks();
    const visible = entries.length >= 2;
    toolbar.hidden = !visible;
    if (!visible) return;
    if (toolbar.childElementCount) {
      const title = toolbar.querySelector(".jsb-batch-toolbar__title");
      const label = `已选 ${entries.length} 个任务`;
      if (title.textContent !== label) title.textContent = label;
      toolbar.querySelector("button").disabled = submitting;
      return;
    }
    const title = make("span", "jsb-batch-toolbar__title", `已选 ${entries.length} 个任务`);
    const run = make("button", "jsb-batch-toolbar__button", "批量运行");
    run.type = "button";
    run.disabled = submitting;
    run.addEventListener("click", () => void runSelected());
    const hint = make("span", "jsb-batch-toolbar__hint", "队列会自动控制并发");
    toolbar.append(title, run, hint);
  }

  function scheduleScan() {
    if (scanQueued || document.hidden) return;
    scanQueued = true;
    window.setTimeout(() => {
      scanQueued = false;
      ensureToolbar();
    }, 0);
  }

  function init() {
    ensureToolbar();
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("batchTools", ensureToolbar, { selectors: [".react-flow__node--selected", ".task-card"] });
    } else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "data-status"] });
    }
    document.addEventListener("visibilitychange", scheduleScan);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
