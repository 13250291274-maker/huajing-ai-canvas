/**
 * 杰视帮特效分级控制器：按设备能力、画布负载与交互状态，全局分级降载动效。
 *
 * ── 来源标注 ──────────────────────────────────────────────────────
 * [WORK] 主体设计：full / reduced / off 三级，写入 <html data-effects>，
 *        由 performance.css 统一消费；尊重 prefers-reduced-motion。
 * [融合] 1) 修正 deviceMemory / hardwareConcurrency 在部分环境下为 undefined
 *           时误判的问题（WORK 原写法 `undefined <= 4` 为 false，逻辑侥幸成立，
 *           但 deviceMemory 为 0 的极端值会被当成低端机，这里改为显式判空）；
 *        2) load() 改为「先同步套用推荐值，再用存储值异步覆盖」，
 *           消除 WORK 版首帧无 data-effects 导致的动效闪一下；
 *        3) 页面隐藏时打 data-page-hidden，让后台标签页彻底停掉动画（WORK 已有，保留）；
 *        4) 全部 chrome.* 调用包 try/catch，非扩展上下文可安全降级。
 * [v3.11.0] 5) 新增大画布自适应降载：按 .react-flow__node 数量自动分级
 *              （<24 normal、24–47 heavy、>=48 extreme）写入 <html data-canvas-load>，
 *              节点减少后自动恢复；用户手动设置 data-effects="off" 时严格尊重。
 *           6) 新增画布视口平移/缩放/拖拽瞬时交互降载：节流写入
 *              <html data-canvas-interacting="1">，停手 ~180ms 后自动撤销。
 */
(function installEffectsController(global) {
  "use strict";

  const STORAGE_KEY = "jsbEffectsLevel";
  const LEVELS = new Set(["full", "reduced", "off"]);
  const LOAD_THRESHOLDS = Object.freeze({
    heavy: 24,
    extreme: 48
  });
  const INTERACTING_IDLE_MS = 180;
  const INTERACTING_THROTTLE_MS = 32;
  const VIEWPORT_SELECTOR = ".react-flow, .react-flow__pane, .react-flow__viewport, .react-flow__node, .flow-stage";

  let currentLoad = "normal";
  let lastNodeCount = 0;
  let interactingTimer = null;
  let lastInteractStamp = 0;
  let pointerDownOnCanvas = false;

  function prefersReducedMotion() {
    try {
      return Boolean(global.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
    } catch {
      return false;
    }
  }

  function numberOr(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
  }

  function recommendedLevel() {
    if (prefersReducedMotion()) return "off";
    const memory = numberOr(global.navigator?.deviceMemory, 8);
    const cores = numberOr(global.navigator?.hardwareConcurrency, 8);
    if (memory <= 4 || cores <= 4) return "reduced";
    return "full";
  }

  function apply(level) {
    const next = LEVELS.has(level) ? level : recommendedLevel();
    const root = global.document?.documentElement;
    if (root) root.dataset.effects = next;
    return next;
  }

  function classifyCanvasLoad(nodeCount) {
    const count = typeof nodeCount === "number" && Number.isFinite(nodeCount)
      ? Math.max(0, Math.floor(nodeCount))
      : 0;
    if (count >= LOAD_THRESHOLDS.extreme) return "extreme";
    if (count >= LOAD_THRESHOLDS.heavy) return "heavy";
    return "normal";
  }

  function applyCanvasLoad(nodeCount) {
    const count = typeof nodeCount === "number" && Number.isFinite(nodeCount)
      ? Math.max(0, Math.floor(nodeCount))
      : 0;
    lastNodeCount = count;
    const tier = classifyCanvasLoad(count);
    currentLoad = tier;
    const root = global.document?.documentElement;
    if (root) {
      root.dataset.canvasLoad = tier;
    }
    return tier;
  }

  function clearInteracting() {
    if (interactingTimer !== null) {
      global.clearTimeout?.(interactingTimer);
      interactingTimer = null;
    }
    const root = global.document?.documentElement;
    if (root) {
      delete root.dataset.canvasInteracting;
    }
    return false;
  }

  function markInteracting(idleMs = INTERACTING_IDLE_MS) {
    const root = global.document?.documentElement;
    const now = Date.now();
    const delay = typeof idleMs === "number" && Number.isFinite(idleMs) && idleMs > 0
      ? idleMs
      : INTERACTING_IDLE_MS;

    if (root && (root.dataset.canvasInteracting !== "1" || now - lastInteractStamp >= INTERACTING_THROTTLE_MS)) {
      root.dataset.canvasInteracting = "1";
      lastInteractStamp = now;
    }

    if (interactingTimer !== null) {
      global.clearTimeout?.(interactingTimer);
    }
    interactingTimer = global.setTimeout?.(() => {
      interactingTimer = null;
      const docRoot = global.document?.documentElement;
      if (docRoot) delete docRoot.dataset.canvasInteracting;
    }, delay) ?? null;

    return true;
  }

  function isInteracting() {
    return global.document?.documentElement?.dataset?.canvasInteracting === "1";
  }

  function isDegraded() {
    const root = global.document?.documentElement;
    const effects = root?.dataset?.effects || recommendedLevel();
    const load = root?.dataset?.canvasLoad || currentLoad;
    return effects === "off"
      || load === "heavy"
      || load === "extreme"
      || root?.dataset?.canvasInteracting === "1";
  }

  function isCanvasViewportEvent(event) {
    const target = event?.target;
    if (!target || typeof target.closest !== "function") return false;
    try {
      return Boolean(target.closest(VIEWPORT_SELECTOR));
    } catch {
      return false;
    }
  }

  function bindViewportInteractionListeners() {
    const doc = global.document;
    if (!doc?.addEventListener) return;

    doc.addEventListener("wheel", (event) => {
      if (isCanvasViewportEvent(event)) markInteracting();
    }, { passive: true, capture: true });

    doc.addEventListener("pointerdown", (event) => {
      pointerDownOnCanvas = isCanvasViewportEvent(event);
    }, { passive: true, capture: true });

    doc.addEventListener("pointermove", (event) => {
      if (!pointerDownOnCanvas) return;
      if (typeof event?.buttons === "number" && event.buttons === 0) {
        pointerDownOnCanvas = false;
        return;
      }
      markInteracting();
    }, { passive: true, capture: true });

    const endPointer = () => {
      pointerDownOnCanvas = false;
    };
    doc.addEventListener("pointerup", endPointer, { passive: true, capture: true });
    doc.addEventListener("pointercancel", endPointer, { passive: true, capture: true });

    doc.addEventListener("touchmove", (event) => {
      if (isCanvasViewportEvent(event)) markInteracting();
    }, { passive: true, capture: true });
  }

  // [FIX P2] 桌面桥接的 storage.get 只返回 Promise、忽略回调，
  // 回调式读取在桌面版永远不会触发，用户设置的特效等级无法恢复。
  // 改为 Promise 风格，并兼容返回值的两种形态（Promise / undefined）。
  async function readStored() {
    try {
      const storage = global.chrome?.storage?.local;
      if (!storage?.get) return;
      const result = await storage.get(STORAGE_KEY);
      const stored = result?.[STORAGE_KEY];
      if (LEVELS.has(stored)) apply(stored);
    } catch {
      /* 无 storage 权限或非扩展上下文：保持推荐值 */
    }
  }

  // 先同步落一个值，避免首帧无 data-effects 时动效先跑一遍再被关掉。
  apply();
  applyCanvasLoad(0);
  readStored();

  if (global.document) {
    global.document.addEventListener("visibilitychange", () => {
      const root = global.document.documentElement;
      if (global.document.hidden) {
        root.setAttribute("data-page-hidden", "");
        clearInteracting();
      } else {
        root.removeAttribute("data-page-hidden");
      }
    });
    bindViewportInteractionListeners();
  }

  global.__jsbEffects = {
    LOAD_THRESHOLDS,
    INTERACTING_IDLE_MS,
    get level() {
      return global.document?.documentElement?.dataset?.effects || recommendedLevel();
    },
    get canvasLoad() {
      return global.document?.documentElement?.dataset?.canvasLoad || currentLoad;
    },
    get nodeCount() {
      return lastNodeCount;
    },
    set(level) {
      const next = apply(level);
      // [FIX P3] set() 返回 Promise，try/catch 捕获不到异步拒绝，改为显式兜底。
      void Promise.resolve(global.chrome?.storage?.local?.set({ [STORAGE_KEY]: next }))
        .catch(() => { /* 忽略：设置项无法持久化时仍对当前会话生效 */ });
      return next;
    },
    classifyCanvasLoad,
    applyCanvasLoad,
    markInteracting,
    clearInteracting,
    isInteracting,
    isDegraded
  };
})(globalThis);
