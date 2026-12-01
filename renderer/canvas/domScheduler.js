/**
 * 杰视帮 domScheduler：统一 DOM 扫描调度器（P0 性能治理）
 *
 * 背景：改造前 taskHud / canvasBooster / minimapStatus / resultTools / batchTools /
 * statusFocus / wow / zipExport / cinema / commandDeck / batchCreate / uiLayout /
 * v1UpgradePolicy / canvasHooks / promptEnhancerCanvas / productivityCockpit 各自对
 * document.body 开了一个 subtree MutationObserver，同一批 React 变更会被投递 16 次，
 * 每次都要重新 querySelectorAll 全树；另有 1s / 2s 固定轮询在后台持续唤醒。
 *
 * 本模块把这些收敛为：
 *   1. 全局仅 1 个 MutationObserver（观察器数量 N -> 1）；
 *   2. 单次变更在 1 个 requestAnimationFrame 内合并派发，模块只跑 1 次；
 *   3. 支持按 selector 做脏区域派发，只有命中的模块才扫描；
 *   4. 自带一个按需 1s ticker：只有存在「需要走时的 UI」时才启动，页面隐藏即停；
 *   5. 内置耗时埋点：每模块 / 每帧的扫描耗时、慢扫描次数、合并率。
 *
 * 加载顺序：必须在所有业务钩子脚本之前（index.html body 脚本块的最前面）。
 * 容错：本模块缺失或 register 不可用时，业务模块会回退到自己建观察器，行为不变。
 *
 * ── 融合版补充（来源标注）────────────────────────────────────────────
 * [BU]   主体实现：单观察者合并派发、脏区域过滤、静态节点跳过、按需 ticker、耗时埋点。
 * [WORK] 补充 requestFullScan / subscribe 两个兼容别名，使 WORK 系调用方
 *        （featureLoader 的 __jsbDomScheduler?.requestFullScan()）无需改动即可工作。
 * [LUNA] 补充 request 别名，与 LUNA 的 scheduler.request() 调用形态对齐；
 *        register 保持 (id, scan, options) 签名，LUNA 的 mediaPipeline 可直接接入。
 *
 * ── v1.8.6 增量合并（来源标注）──────────────────────────────────────
 * [TRI] 1) visibilitychange 只注册一次：原实现每个 register() 都会再绑一次监听，
 *          19 个模块就是 19 个重复回调。
 *       2) 补 regain 边界：已排帧但尚未执行时切后台，cancel 之后必须记住待重扫，
 *          否则恢复前台会漏掉这一帧。
 *       3) requestFullScan 真正覆盖「带 selectors 的模块」：原实现走 pendingAll，
 *          在 runFrame 里会被脏区过滤挡掉，导致按需加载后补扫失效。
 * [BU]   保留 context.full 语义 —— 修复后 full 仍为 true，下游模块判断不变。
 */
(() => {
  "use strict";

  const global = typeof globalThis !== "undefined" ? globalThis : this;
  const IGNORE_ATTR = "data-jsb-ignore-watch";
  const IGNORE_SELECTOR = `[${IGNORE_ATTR}]`;
  const RECORD_CAP = 400; // 单帧最多保留的 MutationRecord 条数，超出只计数
  const SLOW_SCAN_MS = 16; // 超过一帧预算即记为慢扫描
  const TICK_MS = 1000;

  const entries = new Map(); // id -> { id, scan, selectors, ignore, stats }
  const order = []; // 稳定派发顺序
  const tickRequesters = new Set();

  const metrics = {
    version: 1,
    observerCount: 0,
    registrations: 0,
    observerCallbacks: 0,
    recordsReceived: 0,
    recordsMerged: 0,
    frames: 0,
    scans: 0,
    totalScanMs: 0,
    maxScanMs: 0,
    slowScans: 0,
    skippedByRegion: 0,
    droppedWhileHidden: 0,
    tickCount: 0,
    tickerActive: false,
  };
  const moduleStats = new Map();

  let observer = null;
  const observedAttributes = new Set();
  let frame = 0;
  let pendingRecords = [];
  let pendingOverflow = 0;
  let pendingIds = new Set();
  let pendingAll = false;
  let pendingForceAll = false; // [TRI] 显式全量请求：跳过脏区过滤，所有模块都跑一次
  let paused = false;
  let resyncPending = false;
  let tickTimer = 0;
  let visibilityInstalled = false; // [TRI] visibilitychange 全局只注册一次

  function now() {
    return typeof global.performance !== "undefined" && typeof global.performance.now === "function"
      ? global.performance.now()
      : Date.now();
  }

  function nextFrame(callback) {
    if (typeof global.requestAnimationFrame === "function") return global.requestAnimationFrame(callback);
    return global.setTimeout(callback, 0);
  }

  function cancelFrame(handle) {
    if (!handle) return;
    if (typeof global.cancelAnimationFrame === "function") global.cancelAnimationFrame(handle);
    else global.clearTimeout(handle);
  }

  function isHidden() {
    try {
      return global.document?.hidden === true;
    } catch {
      return false;
    }
  }

  function statFor(id) {
    let stat = moduleStats.get(id);
    if (!stat) {
      stat = { id, scans: 0, totalMs: 0, maxMs: 0, lastMs: 0, slowScans: 0 };
      moduleStats.set(id, stat);
    }
    return stat;
  }

  /** 把元素（及其内部）标记为「自行维护的钩子」，其变更不再触发全量重扫。 */
  function markStatic(element) {
    if (!element || typeof element.setAttribute !== "function") return element;
    try {
      element.setAttribute(IGNORE_ATTR, "1");
    } catch {
      // 忽略：标记失败只影响优化，不影响正确性
    }
    return element;
  }

  function insideStatic(node) {
    if (!node || node.nodeType !== 1) return false;
    try {
      return typeof node.closest === "function" ? Boolean(node.closest(IGNORE_SELECTOR)) : false;
    } catch {
      return false;
    }
  }

  /** 判断某条变更记录是否完全由钩子自身造成（是则丢弃，避免自激循环）。 */
  function causedByHooks(record) {
    if (record.type === "attributes") return insideStatic(record.target);
    const added = record.addedNodes || [];
    const removed = record.removedNodes || [];
    if (!added.length && !removed.length) return false;
    for (const node of added) if (!insideStatic(node)) return false;
    for (const node of removed) if (!insideStatic(node)) return false;
    return true;
  }

  function matchesSelectors(node, selectors) {
    if (!node || !selectors || !selectors.length) return true;
    for (const selector of selectors) {
      try {
        if (node.nodeType === 1 && typeof node.matches === "function" && node.matches(selector)) return true;
        if (typeof node.querySelector === "function" && node.querySelector(selector)) return true;
        if (typeof node.closest === "function" && node.closest(selector)) return true;
      } catch {
        return true; // 选择器异常时保守派发
      }
    }
    return false;
  }

  /** 按脏区域挑出本帧真正需要扫描的模块。 */
  function selectEntries(records) {
    const hit = new Set();
    for (const entry of entries.values()) {
      if (!entry.selectors || !entry.selectors.length) {
        hit.add(entry.id);
        continue;
      }
      for (const record of records) {
        const target = record.target;
        if (matchesSelectors(target, entry.selectors)) {
          hit.add(entry.id);
          break;
        }
        let dirty = false;
        for (const node of record.addedNodes || []) {
          if (matchesSelectors(node, entry.selectors)) {
            dirty = true;
            break;
          }
        }
        if (dirty) {
          hit.add(entry.id);
          break;
        }
        for (const node of record.removedNodes || []) {
          if (matchesSelectors(node, entry.selectors)) {
            dirty = true;
            break;
          }
        }
        if (dirty) hit.add(entry.id);
      }
    }
    metrics.skippedByRegion += Math.max(0, entries.size - hit.size);
    return hit;
  }

  function collectRoots(records) {
    const roots = [];
    for (const record of records) {
      for (const node of record.addedNodes || []) {
        if (node.nodeType === 1 && !insideStatic(node)) roots.push(node);
      }
    }
    return roots;
  }

  function runEntry(entry, context) {
    const started = now();
    try {
      entry.scan(context);
    } catch (error) {
      // 单个钩子失败不能拖垮整帧
      if (typeof global.console !== "undefined" && global.console.warn) {
        global.console.warn(`[jsb][domScheduler] scan failed: ${entry.id}`, error);
      }
    }
    const duration = now() - started;
    metrics.scans += 1;
    metrics.totalScanMs += duration;
    if (duration > metrics.maxScanMs) metrics.maxScanMs = duration;
    if (duration >= SLOW_SCAN_MS) metrics.slowScans += 1;
    const stat = statFor(entry.id);
    stat.scans += 1;
    stat.totalMs += duration;
    stat.lastMs = duration;
    if (duration > stat.maxMs) stat.maxMs = duration;
    if (duration >= SLOW_SCAN_MS) stat.slowScans += 1;
  }

  function runFrame() {
    frame = 0;
    const records = pendingRecords;
    const overflow = pendingOverflow;
    const requestedIds = pendingIds;
    const requestedAll = pendingAll;
    const forcedAll = pendingForceAll;
    pendingRecords = [];
    pendingOverflow = 0;
    pendingIds = new Set();
    pendingAll = false;
    pendingForceAll = false;

    metrics.frames += 1;
    metrics.recordsMerged += records.length + overflow;

    const roots = collectRoots(records);
    const regionHit = requestedAll ? selectEntries(records) : requestedIds;
    const context = {
      reason: forcedAll ? "resync" : "mutation",
      records,
      roots,
      full: requestedAll || forcedAll, // [BU] 语义保留：全量请求仍带 full=true
      at: Date.now(),
    };
    for (const id of order) {
      const entry = entries.get(id);
      if (!entry) continue;
      if (forcedAll) {
        runEntry(entry, context); // 补扫阶段不做脏区过滤，带 selectors 的模块也要跑
        continue;
      }
      if (!requestedAll && !requestedIds.has(id)) continue;
      if (requestedAll && !regionHit.has(id)) continue;
      runEntry(entry, context);
    }
  }

  function scheduleFrame() {
    if (paused) {
      resyncPending = true;
      return;
    }
    if (frame) return;
    frame = nextFrame(runFrame);
  }

  function requestScan(id) {
    if (id) pendingIds.add(id);
    else pendingAll = true;
    scheduleFrame();
  }

  function onMutation(records) {
    metrics.observerCallbacks += 1;
    metrics.recordsReceived += records.length;
    const kept = [];
    for (const record of records) {
      if (causedByHooks(record)) continue;
      if (kept.length < RECORD_CAP) kept.push(record);
      else pendingOverflow += 1;
    }
    if (!kept.length) return;
    for (const record of kept) pendingRecords.push(record);
    pendingAll = true;
    scheduleFrame();
  }

  function installObserver() {
    const host = global.document?.body || global.document?.documentElement;
    if (!host || typeof global.MutationObserver !== "function") return;
    const attributeFilter = new Set(["class", "data-status"]);
    for (const entry of entries.values()) {
      for (const name of entry.attributeFilter || []) attributeFilter.add(name);
    }
    // 只有当新的注册带来了此前未观察的属性时才重挂，避免逐个模块重连观察器。
    let grew = false;
    for (const name of attributeFilter) {
      if (!observedAttributes.has(name)) {
        observedAttributes.add(name);
        grew = true;
      }
    }
    if (observer && !grew) return;
    if (observer) {
      const backlog = typeof observer.takeRecords === "function" ? observer.takeRecords() : [];
      observer.disconnect();
      if (backlog.length) requestFullScan();
    }
    observer = new global.MutationObserver(onMutation);
    observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [...observedAttributes],
    });
    metrics.observerCount = 1;
  }

  /* ---------------- 按需 ticker：只在有走时 UI 时运行 ---------------- */

  function stopTicker() {
    if (!tickTimer) return;
    global.clearInterval(tickTimer);
    tickTimer = 0;
    metrics.tickerActive = false;
  }

  function tick() {
    metrics.tickCount += 1;
    if (isHidden() || !tickRequesters.size) {
      stopTicker();
      return;
    }
    const ids = [...tickRequesters];
    const context = { reason: "tick", records: [], roots: [], full: false, at: Date.now() };
    for (const id of ids) {
      const entry = entries.get(id);
      if (entry) runEntry(entry, context);
    }
  }

  function startTicker() {
    if (tickTimer || isHidden() || !tickRequesters.size) return;
    tickTimer = global.setInterval(tick, TICK_MS);
    metrics.tickerActive = true;
  }

  function setTick(id, enabled) {
    if (enabled) tickRequesters.add(id);
    else tickRequesters.delete(id);
    if (!tickRequesters.size) stopTicker();
    else startTicker();
  }

  /* ---------------- 可见性：隐藏即暂停，恢复做一次增量同步 ---------------- */

  function onVisibilityChange() {
    if (isHidden()) {
      paused = true;
      // [TRI] 边界修复：如果「已排帧但还没跑到」时切后台，cancel 之后必须记住要补一次。
      if (frame || pendingRecords.length || pendingIds.size || pendingAll || pendingForceAll) resyncPending = true;
      cancelFrame(frame);
      frame = 0;
      stopTicker();
      return;
    }
    paused = false;
    if (resyncPending) {
      resyncPending = false;
      metrics.droppedWhileHidden += 1;
      requestScan(null);
    }
    startTicker();
  }

  function installVisibility() {
    const doc = global.document;
    if (visibilityInstalled || !doc?.addEventListener) return;
    visibilityInstalled = true; // [TRI] 去重：register() 每注册一个模块都会调用到这里
    paused = isHidden();
    doc.addEventListener("visibilitychange", onVisibilityChange, { passive: true });
  }

  /* ---------------- 对外 API ---------------- */

  function register(id, scan, options = {}) {
    if (typeof scan !== "function") return () => {};
    const entry = {
      id,
      scan,
      selectors: options.selectors || null,
      attributeFilter: options.attributeFilter || null,
    };
    if (!entries.has(id)) order.push(id);
    entries.set(id, entry);
    metrics.registrations = entries.size;
    installObserver(); // 重挂以覆盖新的 attributeFilter
    installVisibility();
    if (options.tick) setTick(id, true);
    return function unregister() {
      entries.delete(id);
      const index = order.indexOf(id);
      if (index >= 0) order.splice(index, 1);
      tickRequesters.delete(id);
      metrics.registrations = entries.size;
      if (!tickRequesters.size) stopTicker();
    };
  }

  function metricsSnapshot() {
    const modules = {};
    for (const stat of moduleStats.values()) {
      modules[stat.id] = {
        scans: stat.scans,
        totalMs: Number(stat.totalMs.toFixed(2)),
        maxMs: Number(stat.maxMs.toFixed(2)),
        lastMs: Number(stat.lastMs.toFixed(2)),
        avgMs: stat.scans ? Number((stat.totalMs / stat.scans).toFixed(3)) : 0,
        slowScans: stat.slowScans,
      };
    }
    const received = metrics.recordsReceived || 0;
    return {
      version: metrics.version,
      observerCount: metrics.observerCount,
      registrations: metrics.registrations,
      observerCallbacks: metrics.observerCallbacks,
      recordsReceived: received,
      recordsMerged: metrics.recordsMerged,
      mergeRatio: received ? Number((metrics.recordsMerged / received).toFixed(3)) : 1,
      frames: metrics.frames,
      scans: metrics.scans,
      totalScanMs: Number(metrics.totalScanMs.toFixed(2)),
      maxScanMs: Number(metrics.maxScanMs.toFixed(2)),
      avgScanMs: metrics.scans ? Number((metrics.totalScanMs / metrics.scans).toFixed(3)) : 0,
      slowScans: metrics.slowScans,
      skippedByRegion: metrics.skippedByRegion,
      droppedWhileHidden: metrics.droppedWhileHidden,
      tickCount: metrics.tickCount,
      tickerActive: metrics.tickerActive,
      paused,
      modules,
    };
  }

  function resetMetrics() {
    metrics.observerCallbacks = 0;
    metrics.recordsReceived = 0;
    metrics.recordsMerged = 0;
    metrics.frames = 0;
    metrics.scans = 0;
    metrics.totalScanMs = 0;
    metrics.maxScanMs = 0;
    metrics.slowScans = 0;
    metrics.skippedByRegion = 0;
    metrics.droppedWhileHidden = 0;
    metrics.tickCount = 0;
    moduleStats.clear();
  }

  // [WORK/LUNA 兼容层] 三版对同一个调度器用了三种调用名，这里统一收敛，
  // 避免业务模块因命名差异静默降级成「自建 MutationObserver」。
  // [BU+TRI] 全量同步：不依赖 mutation selector 命中，所有已注册模块都执行一次。
  // 用于从后台恢复、按需加载完成后的补扫，以及需要强制校准 UI 的场景。
  // TRI 指出原写法（requestScan(null)）会在 runFrame 被脏区过滤拦掉，
  // 因此改为显式置 pendingForceAll —— 既不丢 full 语义，也能真正覆盖带 selectors 的模块。
  function requestFullScan() {
    pendingForceAll = true;
    scheduleFrame();
  }

  const api = {
    register,
    subscribe: register, // [WORK] subscribe(name, cb, options) -> unregister
    requestScan,
    request: requestScan, // [LUNA] request(id)
    requestFullScan, // [WORK] 全量扫描
    setTick,
    markStatic,
    metrics: metricsSnapshot,
    resetMetrics,
    isPaused: () => paused,
    dispose() {
      if (observer) observer.disconnect();
      observer = null;
      stopTicker();
      cancelFrame(frame);
      frame = 0;
      entries.clear();
      order.length = 0;
      metrics.observerCount = 0;
    },
  };

  global.__jsbDomScheduler = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
