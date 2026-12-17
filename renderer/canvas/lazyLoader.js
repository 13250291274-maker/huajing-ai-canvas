/**
 * 杰视帮 lazyLoader（融合版）：首屏 / 按需功能包拆分
 *
 * 背景：index.html 一次性同步加载了 26 个脚本 + 6 份样式表，合计约 780 KB，
 * 首屏必须全部解析执行完才可用。其中「批量生产 / 导出 ZIP / 提示词增强 /
 * 影院特效 / 效率驾驶舱」都属于用户主动触发或进阶能力，不该阻塞首屏。
 *
 * ── 三版来源与取舍 ──────────────────────────────────────────────────
 * [BU]   ✔ 用 <script src> 注入而非 import()
 *          业务模块全是没有 export 的 classic script，靠全局作用域互相通信。
 *          改用 import() 会让顶层声明脱离全局，且强制严格模式 —— 这正是
 *          LUNA 版架构失效的根因。这里坚持 classic script 注入。
 *        ✔ whenIdle 保持 global.requestIdleCallback(...) 的 this 绑定。
 *        ✔ pointerdown / keydown 双兜底。
 *
 * [LUNA] ✔ 分组语义（batch / results / prompt / cockpit / effects），
 *          支持 loadGroup(name) 细粒度按需加载，不必一次性全量。
 *        ✔ 事件驱动：监听 jsb:load-module，由业务代码点名要哪一组。
 *        ✘ 弃用 import()（见上）。
 *        ✘ 修复 LUNA 的顺序缺陷：兜底监听必须最先注册，且所有调度步骤
 *          各自 try/catch，任何一步抛错都不能连带打死后续兜底。
 *
 * [WORK] ✔ 兜底事件扩展到 pointerdown / keydown / touchstart 三种。
 *        ✔ 加载完成后派发 jsb:features-ready，并调用调度器全量扫描一次，
 *          让后加载的模块立刻拿到当前 DOM 状态。
 *        ✘ 修复 WORK 的 idle 调用：const idle = global.requestIdleCallback 后
 *          再 idle(...) 会丢失 this，抛 Illegal invocation。
 *
 * 注意：MV3 扩展页默认 CSP 禁止内联脚本与内联事件处理器，因此本文件必须是外部脚本。
 */
(() => {
  "use strict";

  const global = typeof globalThis !== "undefined" ? globalThis : this;

  // [LUNA 分组语义 + BU 成员] 按需包：组 -> 依赖脚本（按序）与样式
  const GROUPS = {
    batch: { scripts: ["./batchCreate.js"], styles: [] },
    results: { scripts: ["./zipExport.js"], styles: [] },
    prompt: { scripts: ["./promptEnhancerCanvas.js"], styles: [] },
    cockpit: { scripts: ["./commandDeck.js", "./productivityCockpit.js"], styles: ["./productivity-cockpit.css"] },
    effects: { scripts: ["./cinema.js"], styles: [] },
    slices: { scripts: ["./sliceLayoutPolicy.js", "./sliceTool.js"], styles: ["./sliceTool.css"] }
  };

  // [BU 兼容] 旧版 chunk id 映射到新分组，保证 __jsbLazy.ensure("commandDeck") 仍可用
  const LEGACY_CHUNKS = {
    commandDeck: "cockpit",
    zipExport: "results",
    batchCreate: "batch",
    cinema: "effects",
    promptEnhancer: "prompt",
    cockpit: "cockpit"
  };

  // [BU] 纯装饰 / 非首屏结构样式：首屏不阻塞渲染，空闲时注入。
  const DEFERRED_STYLES = [
    "./v1-upgrade.css",
    "./visual-v3.css",
    "./studio-v18.css",
    "./huajing-canvas-theme.css",
    "./huajing-panels-theme.css"
  ];

  // [WORK/LUNA 候选] WORK 与 LUNA 都下放了这些模块，BU 判定为首屏必需。
  // 默认不下放；在 <html> 上加 data-jsb-defer-optional="1" 可开启。
  const OPTIONAL_SCRIPTS = [
    "./statusFocus.js",
    "./batchTools.js",
    "./resultTools.js",
    "./minimapStatus.js",
    "./v1UpgradePolicy.js",
    "./wow.js",
    "./entryCompat.js"
  ];

  const pending = new Map(); // url -> Promise
  const pendingGroups = new Map(); // group name -> Promise
  const loadedGroups = new Set();
  const injectedStyles = new Set();
  let prefetched = false;
  let prefetchPromise = null;
  let deferOptional = false;

  function resolveDeferFlag() {
    try {
      return global.document?.documentElement?.dataset?.jsbDeferOptional === "1";
    } catch {
      return false;
    }
  }

  // [BU] 关键：保持 this 绑定。绝不能 const f = global.requestIdleCallback 再 f(...)。
  function whenIdle(callback, timeout) {
    try {
      if (typeof global.requestIdleCallback === "function") {
        global.requestIdleCallback(callback, { timeout: timeout || 1500 });
        return;
      }
    } catch {
      /* 某些环境下 requestIdleCallback 存在但调度失败，回退到 setTimeout */
    }
    global.setTimeout(callback, timeout || 200);
  }

  function injectStyle(href) {
    if (injectedStyles.has(href)) return;
    injectedStyles.add(href);
    try {
      const link = global.document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      global.document.head.appendChild(link);
    } catch {
      injectedStyles.delete(href);
    }
  }

  function keepRedesignStylesLast() {
    try {
      const links = Array.from(global.document.head.querySelectorAll('link[rel="stylesheet"]'));
      for (const filename of ["huajing-canvas-theme.css", "huajing-panels-theme.css", "workspace-redesign.css"]) {
        const link = links.find((item) => item.href.includes(filename));
        if (link) global.document.head.appendChild(link);
      }
    } catch {
      /* 样式顺序调整失败时保留正常加载结果 */
    }
  }

  function injectScript(src) {
    if (pending.has(src)) return pending.get(src);
    const promise = new Promise((resolve, reject) => {
      try {
        const script = global.document.createElement("script");
        script.src = src;
        script.async = false; // 同一组内保持按序执行
        script.onload = () => resolve(src);
        script.onerror = () => {
          // [FIX] 失败的 Promise 若一直留在 pending，之后每次都拿到同一个 rejected Promise，
          // 功能永久不可用且无法重试。这里清除缓存并移除失败节点。
          pending.delete(src);
          script.remove?.();
          reject(new Error(`failed to load ${src}`));
        };
        global.document.head.appendChild(script);
      } catch (error) {
        pending.delete(src);
        reject(error);
      }
    });
    pending.set(src, promise);
    return promise;
  }

  function injectDeferredStyles() {
    for (const href of DEFERRED_STYLES) injectStyle(href);
    keepRedesignStylesLast();
  }

  function loadGroup(name) {
    const group = GROUPS[name];
    if (!group) return Promise.resolve(false);
    if (loadedGroups.has(name)) return Promise.resolve(true);
    const pendingGroup = pendingGroups.get(name);
    if (pendingGroup) return pendingGroup;

    const promise = (async () => {
      try {
        for (const href of group.styles || []) injectStyle(href);
        for (const src of group.scripts) await injectScript(src);
        if (deferOptional) {
          // 可选组随任意分组一起补齐，避免开了开关却漏掉首屏依赖
          for (const src of OPTIONAL_SCRIPTS) await injectScript(src);
        }
        if ((group.styles || []).length) keepRedesignStylesLast();
        loadedGroups.add(name);
        return true;
      } catch (error) {
        loadedGroups.delete(name);
        if (typeof global.console !== "undefined" && global.console.warn) {
          global.console.warn(`[jsb][lazy] group ${name} failed`, error);
        }
        return false;
      } finally {
        pendingGroups.delete(name);
      }
    })();
    pendingGroups.set(name, promise);
    return promise;
  }

  function ensure(id) {
    // 兼容旧 chunk id 与新分组名
    return loadGroup(LEGACY_CHUNKS[id] || (GROUPS[id] ? id : ""));
  }

  function ensureAll() {
    if (prefetched) return Promise.resolve(true);
    if (prefetchPromise) return prefetchPromise;
    injectDeferredStyles();
    prefetchPromise = (async () => {
      // [FIX] loadGroup 捕获错误后返回 false，Promise.all 仍会成功，
      // 于是「部分分组失败」也被当成全部就绪。这里显式检查每组结果。
      const results = await Promise.all(Object.keys(GROUPS).map((name) => loadGroup(name)));
      const failed = Object.keys(GROUPS).filter((name, index) => results[index] !== true);
      if (failed.length) {
        // 失败后允许下次调用重试，而不是把 prefetched 永久钉死。
        prefetched = false;
        if (typeof global.console !== "undefined" && global.console.warn) {
          global.console.warn(`[jsb][lazy] groups failed: ${failed.join(", ")}`);
        }
        return false;
      }
      prefetched = true;
      // [WORK] 后加载的模块需要立刻拿到当前 DOM 状态，并通知业务侧就绪
      try {
        global.__jsbDomScheduler?.requestFullScan?.();
      } catch {
        /* 调度器不可用时忽略 */
      }
      try {
        global.document.dispatchEvent(new CustomEvent("jsb:features-ready"));
      } catch {
        /* 非 DOM 环境（测试用例）忽略 */
      }
      return true;
    })().finally(() => {
      prefetchPromise = null;
    });
    return prefetchPromise;
  }

  // [WORK] 用户一开始交互就立刻补齐，避免"按钮还没注入"的空窗。
  // [融合/LUNA 修复] 这一步必须在任何可能抛错的逻辑之前完成注册。
  function armInteractionFallback() {
    const doc = global.document;
    if (!doc?.addEventListener) return;
    const handler = () => {
      // ensureAll owns style injection. Moving loaded theme links again on
      // pointerdown can shift the toolbar before the matching pointerup.
      void ensureAll();
    };
    ["pointerdown", "keydown", "touchstart"].forEach((type) => {
      doc.addEventListener(type, handler, { once: true, passive: true, capture: true });
    });
  }

  const api = {
    ensure,
    loadGroup,
    ensureAll,
    loadAll: ensureAll, // [LUNA] 同名别名
    injectStyle,
    groups: () => [...loadedGroups],
    isLoaded: (name) => loadedGroups.has(LEGACY_CHUNKS[name] || name)
  };

  global.__jsbLazy = api; // [BU]
  global.__jsbLazyModules = { loadGroup, loadAll: ensureAll, isLoaded: api.isLoaded }; // [LUNA]
  global.__jsbFeatureLoader = { load: ensureAll }; // [WORK]
  if (typeof module === "object" && module.exports) module.exports = api;

  if (global.document) {
    deferOptional = resolveDeferFlag();

    // 顺序至关重要：先挂兜底，再排空闲预取。
    // [LUNA 教训] LUNA 正是因为把兜底写在 idle 调用之后，
    // idle 抛错导致兜底永远注册不上，五组模块全部加载不到。
    armInteractionFallback();

    try {
      if (global.document.readyState === "complete") {
        whenIdle(() => { void ensureAll(); }, 1500);
      } else {
        global.addEventListener?.("load", () => {
          whenIdle(() => { void ensureAll(); }, 1500);
        }, { once: true });
      }
    } catch (error) {
      if (typeof global.console !== "undefined" && global.console.warn) {
        global.console.warn("[jsb][lazy] prefetch scheduling failed", error);
      }
    }

    // [LUNA] 事件驱动：业务代码可点名加载某一组
    global.document.addEventListener("jsb:load-module", (event) => {
      const name = event.detail?.group;
      if (typeof name === "string") void ensure(name).catch(() => {});
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
