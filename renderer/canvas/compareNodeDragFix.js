/**
 * 杰视帮画布｜图像对比节点拖拽修复（v1.8.6.2）
 *
 * ── 缺陷与根因 ──────────────────────────────────────────────────────
 * 现象：画布中的「图像对比」节点无法拖动。
 *
 * 根因：对比节点的舞台区（.compare-node__stage，占节点约 75% 面积）被一个
 * 满铺的 <input class="compare-node__range nodrag"> 覆盖，它既是分割线拉杆，
 * 也带着 .nodrag。而 React Flow 的节点拖拽过滤器是：
 *
 *     drag.filter((event) => {
 *       const target = event.target;
 *       return !event.button
 *         && (!noDragClassName || !isTargetWithinNode(target, `.${noDragClassName}`, nodeEl))
 *         && (!handleSelector || isTargetWithinNode(target, handleSelector, nodeEl));
 *     })
 *
 * 其中 noDragClassName 默认就是 "nodrag"，判定方式是「从事件目标向上逐级 matches
 * 直到节点根」。因此只要按在拉杆上（即舞台任意位置），拖拽过滤器直接返回 false，
 * 节点拖动根本不会启动 —— 只剩下标题栏/端口行/底栏三条窄边可以拖，
 * 用户按常规「按住节点中间拖动」时表现为完全拖不动。
 *
 * ── 修复策略 ──────────────────────────────────────────────────────
 * 1. CSS（v1-upgrade.css）：拉杆整块 pointer-events:none，不再覆盖舞台；
 *    仅在滑块本体恢复命中，作为兜底保证分割线始终可拖。
 * 2. 本模块：在分割线上叠加一条 28px 宽的确定性命中带（.jsb-compare-divider-grab，
 *    带 .nodrag），由它独占「调整分割线」的交互，并按舞台宽度把指针位置换算成
 *    百分比驱动拉杆。命中带之外的舞台区域不再有任何 nodrag 元素，
 *    于是整块舞台恢复为节点拖动区。
 *
 * 约束（与项目既有纪律一致）：
 * - 只追加钩子元素，不 reparent / 不重写 React 节点结构；
 * - 扫描统一交给 domScheduler，调度器缺失时只做一次性扫描 + 就绪后补登记，
 *   不自建常驻 MutationObserver；
 * - 自行写入的 DOM 标记为静态区，避免自激扫描。
 */
(() => {
  "use strict";

  const global = typeof globalThis !== "undefined" ? globalThis : this;
  const GRAB_CLASS = "jsb-compare-divider-grab";
  const NODE_SELECTOR = ".compare-node";
  const DIVIDER_SELECTOR = ".compare-node__divider";
  const RANGE_SELECTOR = ".compare-node__range";
  const STAGE_SELECTOR = ".compare-node__stage";
  const IMAGE_SELECTOR = ".compare-node__image";
  const GRAB_WIDTH_PX = 28;

  function policy() {
    return global.__jsbCompareNodePolicy || null;
  }

  function stageOf(node) {
    return node?.querySelector?.(STAGE_SELECTOR) || null;
  }

  // 分割线当前百分比：优先读分割线自身的内联 left（React 每帧写入，始终存在），
  // 读不到再退回拉杆的 value。
  function dividerPercent(node) {
    const divider = node?.querySelector?.(DIVIDER_SELECTOR);
    const inlineLeft = divider?.style?.left;
    if (typeof inlineLeft === "string" && inlineLeft.endsWith("%")) {
      const parsed = Number.parseFloat(inlineLeft);
      if (Number.isFinite(parsed)) return Math.min(100, Math.max(0, parsed));
    }
    const range = node?.querySelector?.(RANGE_SELECTOR);
    const value = Number(range?.value);
    if (Number.isFinite(value)) return Math.min(100, Math.max(0, value));
    return 50;
  }

  function markStatic(element) {
    global.__jsbDomScheduler?.markStatic?.(element);
    return element;
  }

  // 用原生 value setter + input 事件驱动 React 受控 input，
  // 不能直接赋 range.value —— 那样不会触发 React 的 onChange。
  function driveRange(range, percent) {
    if (!range) return false;
    const next = String(Math.round(percent * 10) / 10);
    try {
      const descriptor = Object.getOwnPropertyDescriptor(global.HTMLInputElement?.prototype, "value");
      if (descriptor?.set) descriptor.set.call(range, next);
      else range.value = next;
    } catch {
      try {
        range.value = next;
      } catch {
        return false;
      }
    }
    try {
      range.dispatchEvent(new Event("input", { bubbles: true }));
      range.dispatchEvent(new Event("change", { bubbles: true }));
    } catch {
      return false;
    }
    return true;
  }

  function applyGrabPosition(grab, percent) {
    const next = `${percent}%`;
    if (grab.style.left !== next) grab.style.left = next;
  }

  function ensureGrab(node) {
    const stage = stageOf(node);
    if (!stage) return null;
    let grab = stage.querySelector(`:scope > .${GRAB_CLASS}`);
    if (!grab) {
      grab = global.document.createElement("div");
      grab.className = `${GRAB_CLASS} nodrag`;
      grab.setAttribute("data-jsb-compare-divider-grab", "1");
      grab.setAttribute("aria-hidden", "true");
      markStatic(grab);
      attachGrabHandlers(grab, node);
      stage.append(grab);
    }
    return grab;
  }

  function percentFromEvent(node, event) {
    const stage = stageOf(node);
    const rect = stage?.getBoundingClientRect?.();
    const helper = policy();
    if (!rect) return null;
    if (helper?.dividerPercentFromClientX) {
      return helper.dividerPercentFromClientX({
        clientX: event.clientX,
        left: rect.left,
        width: rect.width,
      });
    }
    if (!rect.width) return null;
    return Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100));
  }

  function attachGrabHandlers(grab, node) {
    let dragging = false;
    const onMove = (event) => {
      if (!dragging) return;
      const percent = percentFromEvent(node, event);
      if (percent === null) return;
      const range = node.querySelector(RANGE_SELECTOR);
      // 先移动命中带保证跟手，再驱动受控 input；React 重渲染后由扫描再校准一次。
      applyGrabPosition(grab, percent);
      driveRange(range, percent);
      event.preventDefault();
    };
    const onUp = (event) => {
      if (!dragging) return;
      dragging = false;
      try {
        grab.releasePointerCapture?.(event.pointerId);
      } catch {
        /* 指针已释放时忽略 */
      }
    };
    grab.addEventListener("pointerdown", (event) => {
      // 必须阻断：命中带带 .nodrag，React Flow 本就不会启动拖动；
      // 同时避免事件继续冒泡触发画布框选或平移。
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      try {
        grab.setPointerCapture?.(event.pointerId);
      } catch {
        /* 某些内核不支持时退化为文档级移动监听 */
      }
      // 让隐藏的拉杆获得焦点，保留键盘方向键微调能力。
      const range = node.querySelector(RANGE_SELECTOR);
      try {
        range?.focus?.({ preventScroll: true });
      } catch {
        /* 焦点不可用时忽略 */
      }
      const percent = percentFromEvent(node, event);
      if (percent !== null) {
        applyGrabPosition(grab, percent);
        driveRange(range, percent);
      }
    });
    grab.addEventListener("pointermove", onMove);
    grab.addEventListener("pointerup", onUp);
    grab.addEventListener("pointercancel", onUp);
  }

  // 图片默认是原生可拖拽元素，按住后会启动浏览器 DnD 并吞掉后续 pointermove，
  // 使 React Flow 的指针拖拽无法推进。统一关掉。
  function hardenImages(node) {
    node.querySelectorAll(IMAGE_SELECTOR).forEach((image) => {
      if (image.draggable) image.draggable = false;
      if (!image.hasAttribute("draggable")) image.setAttribute("draggable", "false");
    });
  }

  function fixNode(node) {
    hardenImages(node);
    const grab = ensureGrab(node);
    if (grab) applyGrabPosition(grab, dividerPercent(node));
  }

  function scan(context = {}) {
    if (!global.document?.querySelectorAll) return 0;
    const roots = Array.isArray(context.roots) ? context.roots.filter(Boolean) : [];
    const nodes = context.full || roots.length === 0
      ? [...global.document.querySelectorAll(NODE_SELECTOR)]
      : [...new Set(roots.flatMap((root) => {
        if (root.matches?.(NODE_SELECTOR)) return [root, ...root.querySelectorAll?.(NODE_SELECTOR) || []];
        const owner = root.closest?.(NODE_SELECTOR);
        return owner ? [owner] : [...root.querySelectorAll?.(NODE_SELECTOR) || []];
      }))];
    let count = 0;
    nodes.forEach((node) => {
      fixNode(node);
      count += 1;
    });
    return count;
  }

  function attach() {
    const scheduler = global.__jsbDomScheduler;
    if (scheduler?.register) {
      // 脏区域：只在对比节点或其命中带发生变化时重扫。
      scheduler.register("compareNodeDrag", scan, {
        selectors: [NODE_SELECTOR, `.${GRAB_CLASS}`],
      });
      scan();
      return "scheduler";
    }
    // 调度器缺失时的降级：只做一次性扫描，不留常驻观察器。
    scan();
    return "oneshot";
  }

  const api = {
    GRAB_CLASS,
    GRAB_WIDTH_PX,
    scan,
    dividerPercent,
    driveRange,
    attach,
  };

  global.__jsbCompareNodeDrag = api;
  if (typeof module === "object" && module.exports) module.exports = api;

  if (global.document) {
    attach();
    global.document.addEventListener("jsb:scheduler-ready", () => {
      attach();
    }, { once: true });
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
