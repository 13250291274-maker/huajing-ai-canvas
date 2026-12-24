/**
 * 杰视帮画布｜v0.5.0 视觉焕新钩子
 * 加载顺序：index.html body 末尾在 taskHud.js 之后加载。
 * 职责：任务状态视觉 class、阶段点阵、React Flow 连线流光、背景层和空状态引导。
 * 约束：只追加钩子元素，不 reparent React 节点，不改写 React 事件。
 * v1.5.0：结果揭幕动画（img.decode 后播）+ 连线粒子光流（offset-path，上限 30）。
 * v3.11.0：按 .react-flow__node 数量同步 data-canvas-load 分级，高负载/交互期间停用
 *          粒子流与揭幕动画；复用现有「节省内存」按钮触发离屏临时缓存回收与状态反馈。
 */
(() => {
  "use strict";

  const WAITING_STATUSES = new Set(["queued", "sending", "generating"]);
  const DOT_STATUSES = new Set(["queued", "sending", "generating", "completed", "failed"]);
  const TASK_CLASSES = ["jsb-task-generating", "jsb-task-completed", "jsb-task-failed"];
  const GUIDE_KEY = "jsb-guide-dismissed";
  const GUIDE_EXIT_MS = 180;
  const RESULT_IMAGE_SELECTORS = ".task-card__result img, .task-result img, [data-result-image] img";
  const REVEAL_CLASS = "jsb-reveal";
  const REVEAL_WINDOW_MS = 5000;
  const REVEAL_PLAY_MS = 700;
  const PARTICLE_CLASS = "jsb-edge-particle";
  const PARTICLE_LIMIT = 30;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const taskStates = new Map();
  const revealedImages = new WeakSet();
  const pendingReveal = new Map();
  // P0：扫描统一交给 domScheduler（单观察器 + 单帧合并 + 可见性暂停）。
  const scheduler = globalThis.__jsbDomScheduler || null;
  let tickOn = false;
  let lastActiveCount = 0;
  let scanQueued = false;
  let emptySince = 0;
  let motionPathSupported = null;
  let memoryFeedbackBound = false;

  // 钩子自身写入的 DOM 不应反过来触发扫描，交给调度器标记为静态区域。
  function markStatic(element) {
    scheduler?.markStatic?.(element);
    return element;
  }

  function nodeIdOf(element) {
    const wrapper = element?.closest?.(".react-flow__node");
    return wrapper?.getAttribute("data-id") || wrapper?.getAttribute("data-nodeid") || "";
  }

  function domPositionHash(element) {
    const path = [];
    let current = element;
    while (current && current !== document.body) {
      let index = 0;
      let sibling = current;
      while (sibling.previousElementSibling) {
        sibling = sibling.previousElementSibling;
        index += 1;
      }
      path.unshift(`${current.tagName}:${index}`);
      current = current.parentElement;
    }
    return path.join("/");
  }

  function taskKey(card) {
    const id = nodeIdOf(card);
    return id ? `node:${id}` : `dom:${domPositionHash(card)}`;
  }

  function statusOf(card) {
    return card.querySelector(".task-status")?.getAttribute("data-status") || "idle";
  }

  function isEffectsSuppressed() {
    if (reducedMotion()) return true;
    const root = document.documentElement;
    const effects = root?.dataset?.effects;
    const load = root?.dataset?.canvasLoad;
    return effects === "off"
      || load === "heavy"
      || load === "extreme"
      || root?.dataset?.canvasInteracting === "1";
  }

  function applyTaskClasses(card, status, key) {
    let state = taskStates.get(key);
    if (!state) {
      state = { status, card };
      taskStates.set(key, state);
    } else {
      if (state.status !== status && state.card && state.card !== card) {
        TASK_CLASSES.forEach((className) => state.card.classList.remove(className));
      }
      state.status = status;
      state.card = card;
    }

    card.classList.toggle("jsb-task-generating", status === "generating");
    card.classList.toggle("jsb-task-completed", status === "completed");
    card.classList.toggle("jsb-task-failed", status === "failed");
  }

  function removeStageDots(statusElement) {
    if (!statusElement) return;
    statusElement.parentElement?.querySelectorAll('[data-jsb-stage-dots="1"]').forEach((element) => element.remove());
  }

  function ensureStageDots(statusElement, status) {
    if (!statusElement) return;
    if (!DOT_STATUSES.has(status)) {
      removeStageDots(statusElement);
      return;
    }

    let dots = statusElement.previousElementSibling;
    if (!dots || dots.getAttribute("data-jsb-stage-dots") !== "1") {
      dots = document.createElement("span");
      dots.className = "jsb-stage-dots";
      dots.setAttribute("data-jsb-stage-dots", "1");
      dots.setAttribute("aria-hidden", "true");
      markStatic(dots);
      statusElement.before(dots);
    }

    const pointClasses = ["", "", "", ""];
    if (status === "queued") pointClasses[0] = "is-current";
    if (status === "sending") pointClasses[0] = "is-complete", pointClasses[1] = "is-current";
    if (status === "generating") pointClasses[0] = "is-complete", pointClasses[1] = "is-complete", pointClasses[2] = "is-current";
    if (status === "completed") pointClasses.fill("is-complete");
    if (status === "failed") pointClasses[0] = "is-complete", pointClasses[1] = "is-complete", pointClasses[2] = "is-error";

    if (dots.childElementCount !== 4) {
      dots.replaceChildren(...pointClasses.map(() => document.createElement("span")));
    }
    [...dots.children].forEach((point, index) => {
      if (point.className !== pointClasses[index]) point.className = pointClasses[index];
    });
  }

  function edgeEndpoints(edge) {
    const source = edge.getAttribute("data-source");
    const target = edge.getAttribute("data-target");
    if (source && target) return { source, target };

    const label = edge.getAttribute("aria-label") || "";
    const match = label.match(/^Edge from (.+) to (.+)$/);
    return match ? { source: match[1], target: match[2] } : null;
  }

  // v1.5.0：只在「等待态 → completed」这一次跃迁上排队揭幕，旧数据首扫不补播。
  function revealResultImages(card, key) {
    const images = [...card.querySelectorAll(RESULT_IMAGE_SELECTORS)];
    if (!images.length) {
      if (Date.now() - (pendingReveal.get(key) || 0) > REVEAL_WINDOW_MS) pendingReveal.delete(key);
      return;
    }
    pendingReveal.delete(key);
    images.forEach((image) => {
      if (image.complete && image.naturalWidth > 0) playReveal(image);
      else image.addEventListener("load", () => playReveal(image), { once: true });
    });
  }

  function playReveal(image) {
    if (!image?.isConnected || revealedImages.has(image) || isEffectsSuppressed()) return;
    revealedImages.add(image);
    const start = () => {
      if (!image.isConnected || isEffectsSuppressed()) return;
      image.classList.add(REVEAL_CLASS);
      window.setTimeout(() => image.classList.remove(REVEAL_CLASS), REVEAL_PLAY_MS);
    };
    // 纪律：必须等 img.decode() 成功再挂动画，避免半解码图片先闪一下。
    if (typeof image.decode === "function") image.decode().then(start, () => {});
    else if (image.complete && image.naturalWidth > 0) start();
  }

  function supportsMotionPath() {
    if (motionPathSupported === null) {
      motionPathSupported = typeof CSS !== "undefined" && typeof CSS.supports === "function"
        ? CSS.supports("offset-path", "path('M0,0 L1,1')")
        : false;
    }
    return motionPathSupported;
  }

  function ensureParticle(edge, path, index) {
    let particle = edge.querySelector(`.${PARTICLE_CLASS}`);
    if (!particle) {
      particle = document.createElementNS(SVG_NS, "circle");
      particle.setAttribute("class", PARTICLE_CLASS);
      particle.setAttribute("r", "2.6");
      particle.setAttribute("aria-hidden", "true");
      markStatic(particle);
      edge.append(particle);
    }
    const geometry = path.getAttribute("d") || "";
    if (geometry) particle.style.offsetPath = `path("${geometry}")`;
    particle.style.animationDelay = `${-(index % 5) * 0.42}s`;
    return particle;
  }

  // 纪律：粒子上限 30，高负载/交互降载/关闭特效/超限或不支持 motion path 时全部回收。
  function updateParticles(flowPaths) {
    const allowed = !isEffectsSuppressed() && supportsMotionPath()
      && flowPaths.length > 0 && flowPaths.length <= PARTICLE_LIMIT;
    if (!allowed) {
      document.querySelectorAll(`.${PARTICLE_CLASS}`).forEach((particle) => particle.remove());
      return;
    }
    const keep = new Set();
    flowPaths.forEach((path, index) => {
      const edge = path.closest(".react-flow__edge");
      if (edge) keep.add(ensureParticle(edge, path, index));
    });
    document.querySelectorAll(`.${PARTICLE_CLASS}`).forEach((particle) => {
      if (!keep.has(particle)) particle.remove();
    });
  }

  function updateEdges(activeNodeIds) {
    const flowPaths = [];
    document.querySelectorAll(".react-flow").forEach((flow) => {
      const edges = [...flow.querySelectorAll(".react-flow__edge")];
      const parsedEdges = edges.map((edge) => ({ edge, endpoints: edgeEndpoints(edge) }));
      const canLocate = parsedEdges.every(({ endpoints }) => Boolean(endpoints));
      const active = activeNodeIds.size > 0;
      flow.classList.toggle("jsb-canvas-active", active);
      flow.classList.toggle("jsb-canvas-active-fallback", active && !canLocate);

      parsedEdges.forEach(({ edge, endpoints }) => {
        const path = edge.querySelector("path.react-flow__edge-path");
        if (!path) return;
        if (!active) {
          path.classList.remove("jsb-edge-flow", "jsb-edge-dim");
          return;
        }

        const related = Boolean(endpoints && (activeNodeIds.has(endpoints.source) || activeNodeIds.has(endpoints.target)));
        path.classList.toggle("jsb-edge-flow", canLocate ? related : true);
        path.classList.toggle("jsb-edge-dim", canLocate && !related);
        if (path.classList.contains("jsb-edge-flow")) flowPaths.push(path);
      });
    });
    updateParticles(flowPaths);
  }

  function isGuideDismissed() {
    try {
      return globalThis.localStorage?.getItem(GUIDE_KEY) === "1";
    } catch {
      return false;
    }
  }

  function reducedMotion() {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
  }

  function createGuide() {
    const guide = document.createElement("aside");
    guide.className = "jsb-empty-guide";
    guide.setAttribute("data-jsb-empty-guide", "1");
    guide.setAttribute("aria-labelledby", "jsb-empty-guide-title");

    const eyebrow = document.createElement("div");
    eyebrow.className = "jsb-empty-guide__eyebrow";
    eyebrow.textContent = "Canvas / Start here";

    const title = document.createElement("h2");
    title.id = "jsb-empty-guide-title";
    title.className = "jsb-empty-guide__title";
    title.textContent = "把第一张图带进来，画布就会开始工作";

    const steps = document.createElement("ol");
    steps.className = "jsb-empty-guide__steps";
    [
      ["↳", "拖入图片素材"],
      ["✦", "创建生图任务"],
      ["→", "连线后点运行"]
    ].forEach(([iconText, label]) => {
      const item = document.createElement("li");
      const icon = document.createElement("span");
      icon.className = "jsb-empty-guide__icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = iconText;
      item.append(icon, document.createTextNode(label));
      steps.append(item);
    });

    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "jsb-empty-guide__dismiss";
    dismiss.textContent = "知道了";
    dismiss.addEventListener("click", () => {
      try {
        globalThis.localStorage?.setItem(GUIDE_KEY, "1");
      } catch {
        // 隐私模式下无法写入时仍允许本次关闭。
      }
      removeGuide(true);
    });

    guide.append(eyebrow, title, steps, dismiss);
    return markStatic(guide);
  }

  function removeGuide(immediate) {
    const guide = document.querySelector('[data-jsb-empty-guide="1"]');
    if (!guide) return;
    if (immediate || reducedMotion()) {
      guide.remove();
      return;
    }
    if (guide.classList.contains("is-leaving")) return;
    guide.classList.add("is-leaving");
    window.setTimeout(() => guide.remove(), GUIDE_EXIT_MS);
  }

  function updateGuide(nodeCount) {
    const stage = document.querySelector(".flow-stage");
    const hasNodes = nodeCount > 0;
    if (hasNodes || !stage || isGuideDismissed()) {
      emptySince = 0;
      if (hasNodes) removeGuide(false);
      return;
    }

    if (!emptySince) {
      emptySince = Date.now();
      window.setTimeout(scheduleScan, 800);
      return;
    }
    if (Date.now() - emptySince < 800) return;
    if (document.querySelector('[data-jsb-empty-guide="1"]')) return;

    stage.append(createGuide());
  }

  function ensureBackdrop() {
    if (document.querySelector('[data-jsb-canvas-backdrop="1"]')) return;
    const host = document.body || document.documentElement;
    if (!host) return;
    const backdrop = document.createElement("div");
    backdrop.className = "jsb-canvas-backdrop";
    backdrop.setAttribute("data-jsb-canvas-backdrop", "1");
    backdrop.setAttribute("aria-hidden", "true");
    markStatic(backdrop);
    host.append(backdrop);
  }

  function formatMb(bytes) {
    const safe = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  }

  // v3.11.0：复用现有「节省内存」按钮（严禁新增顶栏按钮），补充离屏减负与本地缓存体积提示。
  function bindMemorySaveFeedback() {
    if (memoryFeedbackBound || !document?.addEventListener) return;
    memoryFeedbackBound = true;
    document.addEventListener("click", (event) => {
      const btn = event?.target?.closest?.(".memory-save-button");
      if (!btn) return;
      const releasedTemp = globalThis.__jsbMediaPipeline?.reclaimOffscreenTempUrls?.() || 0;
      const offscreenCount = globalThis.__jsbMediaPipeline?.getOffscreenNodeCount?.() || 0;
      const cleanerBridge = globalThis.__jsbStorageCleanerBridge;
      if (!cleanerBridge?.scan) return;

      void Promise.resolve(cleanerBridge.scan())
        .then((scanResult) => {
          if (!scanResult) return;
          const reclaimable = formatMb(scanResult.totalReclaimableBytes);
          const used = formatMb(scanResult.usedBytes);
          const summary = `缓存统计 ${used} · 可安全清理 ${reclaimable}（离屏减负 ${offscreenCount} 节点${releasedTemp > 0 ? `，回收临时缓存 ${releasedTemp} 项` : ""}；工作台→备份与恢复可一键瘦身）`;
          window.setTimeout(() => {
            const notice = document.querySelector(".topbar-memory-notice");
            if (notice) {
              notice.setAttribute("title", summary);
              const baseText = (notice.textContent || "").trim();
              if (!baseText) {
                notice.textContent = `可安全清理 ${reclaimable}`;
              } else if (!baseText.includes("可安全清理")) {
                notice.textContent = `${baseText} · 可清 ${reclaimable}`;
              }
            }
          }, 120);
        })
        .catch(() => {});
    }, { passive: true });
  }

  function scan() {
    ensureBackdrop();
    const nodes = document.querySelectorAll(".react-flow__node");
    const nodeCount = nodes.length;
    globalThis.__jsbEffects?.applyCanvasLoad?.(nodeCount);

    const activeNodeIds = new Set();
    const seen = new Set();
    document.querySelectorAll(".task-card").forEach((card) => {
      const key = taskKey(card);
      const status = statusOf(card);
      const previousStatus = taskStates.get(key)?.status;
      seen.add(key);
      applyTaskClasses(card, status, key);
      ensureStageDots(card.querySelector(".task-status"), status);
      if (previousStatus && WAITING_STATUSES.has(previousStatus) && status === "completed") {
        pendingReveal.set(key, Date.now());
      }
      if (pendingReveal.has(key)) revealResultImages(card, key);
      if (WAITING_STATUSES.has(status)) {
        const id = nodeIdOf(card);
        if (id) activeNodeIds.add(id);
      }
    });

    taskStates.forEach((state, key) => {
      if (seen.has(key)) return;
      if (state.card?.isConnected) TASK_CLASSES.forEach((className) => state.card.classList.remove(className));
      taskStates.delete(key);
      pendingReveal.delete(key);
    });

    lastActiveCount = activeNodeIds.size;
    updateEdges(activeNodeIds);
    updateGuide(nodeCount);
  }

  // 只有「有待揭幕图片 / 有生成中节点」时才需要 1s 走时；空闲页面零定时器。
  function syncTick() {
    if (!scheduler) return;
    const needed = pendingReveal.size > 0 || lastActiveCount > 0;
    if (needed === tickOn) return;
    tickOn = needed;
    scheduler.setTick("canvasBooster", needed);
  }

  function scheduleScan() {
    if (scheduler) {
      scheduler.requestScan("canvasBooster");
      return;
    }
    if (scanQueued) return;
    scanQueued = true;
    window.setTimeout(() => {
      scanQueued = false;
      scan();
    }, 0);
  }

  function init() {
    bindMemorySaveFeedback();
    scan();
    if (scheduler) {
      // 脏区域：任务卡 / 画布节点 / 连线 / 画布容器 / 舞台的变更才需要本模块重扫。
      scheduler.register("canvasBooster", () => {
        scan();
        syncTick();
      }, { selectors: [".task-card", ".react-flow", ".react-flow__node", ".react-flow__edge", ".flow-stage"] });
      syncTick();
    } else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      window.setInterval(scheduleScan, 1000);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
