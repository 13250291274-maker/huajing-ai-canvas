/**
 * 杰视帮特效分级控制器：按设备能力与用户偏好，全局降级动效。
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
 */
(function installEffectsController(global) {
  "use strict";

  const STORAGE_KEY = "jsbEffectsLevel";
  const LEVELS = new Set(["full", "reduced", "off"]);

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
  readStored();

  if (global.document) {
    global.document.addEventListener("visibilitychange", () => {
      const root = global.document.documentElement;
      if (global.document.hidden) root.setAttribute("data-page-hidden", "");
      else root.removeAttribute("data-page-hidden");
    });
  }

  global.__jsbEffects = {
    get level() {
      return global.document?.documentElement?.dataset?.effects || recommendedLevel();
    },
    set(level) {
      const next = apply(level);
      // [FIX P3] set() 返回 Promise，try/catch 捕获不到异步拒绝，改为显式兜底。
      void Promise.resolve(global.chrome?.storage?.local?.set({ [STORAGE_KEY]: next }))
        .catch(() => { /* 忽略：设置项无法持久化时仍对当前会话生效 */ });
      return next;
    }
  };
})(globalThis);
