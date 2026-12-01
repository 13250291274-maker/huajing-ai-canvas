(function installEntryCompat(global) {
  if (!global.document) return;

  function normalizeBrandLogo() {
    for (const image of global.document.querySelectorAll('img[src="/brand-logo.png"]')) {
      image.setAttribute('src', './brand-logo.png');
    }
  }

  function injectWorkbenchLauncher() {
    const actions = global.document.querySelector(".topbar-actions");
    if (!actions || actions.querySelector("#jsb-workbench-open")) return;
    const button = global.document.createElement("button");
    button.className = "topbar-tool-button";
    button.id = "jsb-workbench-open";
    button.type = "button";
    button.title = "打开个人创作工作台";
    button.setAttribute("aria-label", "打开个人创作工作台");
    button.textContent = "工作台";
    button.addEventListener("click", () => {
      const api = global.__jsbCanvasWorkbenchUI;
      if (api?.isFeatureEnabled?.("workbench") === false) void api.openSettings?.();
      else void api?.open?.();
    });
    actions.prepend(button);
  }

  function scan() {
    normalizeBrandLogo();
    injectWorkbenchLauncher();
  }

  scan();
  // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
  const scheduler = global.__jsbDomScheduler;
  if (scheduler?.register) {
    scheduler.register("entryCompat", scan, { selectors: ["img", ".topbar-actions"] });
    return;
  }
  new MutationObserver(scan).observe(global.document.documentElement, {
    childList: true,
    subtree: true,
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
