/**
 * 杰视帮媒体管线｜懒加载提示、视口外节点渲染减负与 Blob URL 生命周期。
 * 由 domScheduler 统一驱动，不创建自己的持续全树 MutationObserver。
 *
 * ── 来源标注 ──────────────────────────────────────────────────────
 * [LUNA] 主体实现：图片 loading/decoding/fetchpriority 批量打标、
 *        blob: URL 的登记与按 owner 释放、独立 metrics。
 * [BU]   接入方式改为 BU 的 register(id, scan, options) 签名；
 *        BU 的 resultTools 负责「画廊按视口挂载/卸载 src」，
 *        本模块负责「原生懒加载属性与 blob 回收」，两者职责不重叠。
 * [融合] 1) 增加 brand 图标白名单，避免给品牌图加 loading=lazy（LUNA 已有）；
 *        2) register 失败时不再自建 MutationObserver 长期观察，
 *           改为一次性 scan + 由 domScheduler 补登记，杜绝观察器数量回弹；
 *        3) decorateImage 后打 data-jsb-media-decorated，避免重复写属性。
 *
 * ── v1.8.6 增量合并（来源标注）──────────────────────────────────────
 * [TRI] 4) register 带 selectors + attributeFilter(["src"])：原来每次 DOM 变更都全树扫图片，
 *          现在只在新节点真正落在图片容器里时才扫，并支持 src 变更上榜。
 *       5) 增量扫描：调度器给出的脏根逐个扫描并去重，不再无条件整棵树重扫。
 *       6) releaseAllObjectUrls() + pagehide 兜底：页面卸载时一次性释放所有登记的 blob。
 * [BU]   保留 — 调度器缺失时的降级仍为「一次性扫描」，不自建常驻观察器（见 2）。
 *
 * ── v3.11.0 视口外画布节点渲染减负 ─────────────────────────────────
 * 7) 单个 IntersectionObserver（rootMargin 600px）仅针对画布内离屏且未选中的
 *    .react-flow__node 写入 data-jsb-offscreen="1"（交由 performance.css 启用
 *    content-visibility 与动画暂停），并仅回收明确标记为可回收且未被任何在树 <img>
 *    引用的临时 blob URL。
 * 8) 硬约束：严禁清空或破坏 DOM 中图片节点的 src / currentSrc / naturalWidth /
 *    naturalHeight，保证 zipExport.js / sliceTool.js / canvasClipboard.js 正常读取导出。
 */
(() => {
  "use strict";

  const global = typeof globalThis !== "undefined" ? globalThis : this;

  // [TRI] 保留数组形态：既要拼成查询串，也要交给调度器做 selectors 脏区派发。
  const IMAGE_SELECTORS = [
    ".task-card__result img",
    ".task-result img",
    "[data-result-image] img",
    ".media-node__preview img",
    ".jsb-gallery img",
    ".jsb-batchcreate-paste-preview__image"
  ];
  const NODE_SELECTOR = ".react-flow__node";
  const WATCH_SELECTORS = [...IMAGE_SELECTORS, NODE_SELECTOR];
  const IMAGE_SELECTOR = IMAGE_SELECTORS.join(", ");
  const OFFSCREEN_ROOT_MARGIN = "600px 600px 600px 600px";

  // Map<blobUrl, { owner: any, recyclable: boolean }>
  const trackedUrls = new Map();
  const observedNodes = new Set();
  const offscreenNodes = new Set();
  let nodeObserver = null;

  const metrics = {
    imagesDecorated: 0,
    scans: 0, // [TRI]
    urlsTracked: 0,
    urlsReleased: 0,
    recyclableUrlsReleased: 0,
    lastScanDurationMs: 0,
    maxScanDurationMs: 0 // [TRI]
  };

  function now() {
    return global.performance?.now?.() ?? Date.now();
  }

  function imageSource(image) {
    return image?.currentSrc || image?.getAttribute?.("src") || image?.src || "";
  }

  function isBrandImage(image) {
    return /(?:^|\/)(?:brand-logo|icon(?:-\d+)?)\.(?:png|svg)$/i.test(imageSource(image));
  }

  function decorateImage(image) {
    if (!image || isBrandImage(image)) return false;
    if (image.dataset && image.dataset.jsbMediaDecorated === "1") return false;
    const loading = image.getAttribute?.("loading");
    const decoding = image.getAttribute?.("decoding");
    if (loading !== "eager") image.setAttribute?.("loading", "lazy");
    if (!decoding) image.setAttribute?.("decoding", "async");
    if (!image.getAttribute?.("fetchpriority")) image.setAttribute?.("fetchpriority", "low");
    if (image.dataset) image.dataset.jsbMediaDecorated = "1";
    return true;
  }

  function isNodeSelected(node) {
    if (!node) return false;
    return Boolean(
      node.classList?.contains?.("selected")
      || node.getAttribute?.("aria-selected") === "true"
    );
  }

  function nodeOwnerKey(node) {
    if (!node?.getAttribute) return "";
    return node.getAttribute("data-id") || node.getAttribute("data-nodeid") || "";
  }

  // 安全防线：任何仍在 DOM <img> 中被引用的 blob URL 严禁被离屏减负回收，
  // 保证 zipExport / sliceTool / canvasClipboard 随时可读取完整 src 与尺寸。
  function collectReferencedBlobUrls() {
    const referenced = new Set();
    const doc = global.document;
    if (!doc?.querySelectorAll) return referenced;
    for (const img of doc.querySelectorAll("img")) {
      const src = img?.getAttribute?.("src") || img?.src || "";
      const currentSrc = img?.currentSrc || "";
      if (src.startsWith("blob:")) referenced.add(src);
      if (currentSrc.startsWith("blob:")) referenced.add(currentSrc);
    }
    return referenced;
  }

  function reclaimTempUrlsForNode(node, referencedSet = null) {
    if (!node) return 0;
    const ownerId = nodeOwnerKey(node);
    let released = 0;
    let referenced = referencedSet;

    for (const [url, meta] of [...trackedUrls]) {
      if (!meta?.recyclable) continue;
      const ownerMatches = meta.owner === node || (ownerId && meta.owner === ownerId);
      if (!ownerMatches) continue;
      if (!referenced) referenced = collectReferencedBlobUrls();
      if (referenced.has(url)) continue;
      if (releaseObjectUrl(url)) {
        released += 1;
        metrics.recyclableUrlsReleased += 1;
      }
    }
    return released;
  }

  function reclaimOffscreenTempUrls() {
    if (trackedUrls.size === 0) return 0;
    const referenced = collectReferencedBlobUrls();
    let released = 0;
    for (const node of [...offscreenNodes]) {
      if (!node?.isConnected) {
        offscreenNodes.delete(node);
        continue;
      }
      if (isNodeSelected(node)) {
        setNodeOffscreen(node, false);
        continue;
      }
      released += reclaimTempUrlsForNode(node, referenced);
    }
    return released;
  }

  function setNodeOffscreen(node, offscreen) {
    if (!node) return;
    if (offscreen && !isNodeSelected(node)) {
      if (node.getAttribute?.("data-jsb-offscreen") !== "1") {
        node.setAttribute?.("data-jsb-offscreen", "1");
      }
      offscreenNodes.add(node);
      reclaimTempUrlsForNode(node);
    } else {
      if (node.getAttribute?.("data-jsb-offscreen") === "1") {
        node.removeAttribute?.("data-jsb-offscreen");
      }
      offscreenNodes.delete(node);
    }
  }

  function handleNodeIntersections(entries) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      const node = entry?.target;
      if (!node) continue;
      if (!node.isConnected) {
        nodeObserver?.unobserve?.(node);
        observedNodes.delete(node);
        offscreenNodes.delete(node);
        continue;
      }
      const shouldOffload = !entry.isIntersecting && !isNodeSelected(node);
      setNodeOffscreen(node, shouldOffload);
    }
  }

  function ensureNodeObserver() {
    if (nodeObserver) return nodeObserver;
    const ObserverCtor = global.IntersectionObserver;
    if (typeof ObserverCtor !== "function") return null;
    try {
      nodeObserver = new ObserverCtor(handleNodeIntersections, {
        root: null,
        rootMargin: OFFSCREEN_ROOT_MARGIN,
        threshold: 0
      });
    } catch {
      nodeObserver = null;
    }
    return nodeObserver;
  }

  function pruneDisconnectedNodes() {
    for (const node of [...observedNodes]) {
      if (!node?.isConnected) {
        nodeObserver?.unobserve?.(node);
        observedNodes.delete(node);
        offscreenNodes.delete(node);
      }
    }
  }

  function rootMatchesNode(root) {
    if (!root || root.nodeType !== 1 || typeof root.matches !== "function") return false;
    try {
      return root.matches(NODE_SELECTOR);
    } catch {
      return false;
    }
  }

  function registerCanvasNode(node, observer) {
    if (!node || !node.isConnected) return false;
    let added = false;
    if (!observedNodes.has(node)) {
      observedNodes.add(node);
      observer?.observe?.(node);
      added = true;
    }
    if (isNodeSelected(node) && node.getAttribute?.("data-jsb-offscreen") === "1") {
      setNodeOffscreen(node, false);
    }
    return added;
  }

  function scanNodes(root = global.document) {
    pruneDisconnectedNodes();
    if (!root) return 0;
    const observer = ensureNodeObserver();
    let observed = 0;
    if (rootMatchesNode(root) && registerCanvasNode(root, observer)) observed += 1;
    if (typeof root.querySelectorAll === "function") {
      for (const node of root.querySelectorAll(NODE_SELECTOR)) {
        if (registerCanvasNode(node, observer)) observed += 1;
      }
    }
    return observed;
  }

  // [TRI] 脏根本身可能就是那张 <img>（此时 querySelectorAll 查不到自己）。
  function rootMatchesImage(root) {
    if (!root || root.nodeType !== 1 || typeof root.matches !== "function") return false;
    try {
      return root.matches(IMAGE_SELECTOR);
    } catch {
      return false;
    }
  }

  function scanRoot(root) {
    if (!root) return 0;
    let count = 0;
    if (rootMatchesImage(root) && decorateImage(root)) count += 1;
    if (typeof root.querySelectorAll === "function") {
      for (const image of root.querySelectorAll(IMAGE_SELECTOR)) {
        if (decorateImage(image)) count += 1;
      }
    }
    return count;
  }

  function recordScan(started, count) {
    const duration = Math.max(0, now() - started);
    metrics.imagesDecorated += count;
    metrics.scans += 1;
    metrics.lastScanDurationMs = duration;
    if (duration > metrics.maxScanDurationMs) metrics.maxScanDurationMs = duration;
  }

  function scanImages(root = global.document) {
    const started = now();
    const count = scanRoot(root);
    scanNodes(root);
    recordScan(started, count);
    return count;
  }

  // [TRI] 增量：调度器给了脏根就只扫脏根；全量请求或没有脏根时才扫整棵树。
  function scanFromScheduler(context) {
    const roots = Array.isArray(context?.roots) && context.roots.length ? context.roots : null;
    if (!roots || context?.full) {
      scanImages(global.document);
      return;
    }
    const started = now();
    let count = 0;
    const seen = new Set();
    for (const root of roots) {
      if (!root || seen.has(root)) continue;
      seen.add(root);
      count += scanRoot(root);
      scanNodes(root);
    }
    recordScan(started, count);
  }

  function trackObjectUrl(url, owner = null, options = null) {
    if (typeof url !== "string" || !url.startsWith("blob:")) return url;
    if (!trackedUrls.has(url)) metrics.urlsTracked += 1;
    trackedUrls.set(url, {
      owner,
      recyclable: Boolean(options && options.recyclable)
    });
    return url;
  }

  function releaseObjectUrl(url) {
    if (!trackedUrls.has(url)) return false;
    global.__hjCanvasV3?.discard?.(url);
    trackedUrls.delete(url);
    global.URL?.revokeObjectURL?.(url);
    metrics.urlsReleased += 1;
    return true;
  }

  function releaseObjectUrlsForOwner(owner) {
    let released = 0;
    for (const [url, meta] of [...trackedUrls]) {
      if (meta?.owner === owner && releaseObjectUrl(url)) released += 1;
    }
    return released;
  }

  // [TRI] 页面卸载兜底：来不及逐个 owner 释放时，一次性清空全部登记的 blob。
  function releaseAllObjectUrls() {
    let released = 0;
    for (const url of [...trackedUrls.keys()]) {
      if (releaseObjectUrl(url)) released += 1;
    }
    nodeObserver?.disconnect?.();
    nodeObserver = null;
    observedNodes.clear();
    offscreenNodes.clear();
    return released;
  }

  function getOffscreenNodeCount() {
    let count = 0;
    for (const node of [...offscreenNodes]) {
      if (!node?.isConnected) {
        offscreenNodes.delete(node);
      } else {
        count += 1;
      }
    }
    return count;
  }

  function getMetrics() {
    return {
      ...metrics,
      trackedUrls: trackedUrls.size,
      observedNodes: observedNodes.size,
      offscreenNodes: getOffscreenNodeCount()
    };
  }

  // [TRI] 接入时把 selectors 交给调度器，只有落在图片容器或画布节点里的变更才会触发本模块。
  function onSchedule(context) {
    scanFromScheduler(context);
  }

  function attach() {
    const scheduler = global.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("mediaPipeline", onSchedule, {
        selectors: WATCH_SELECTORS,
        attributeFilter: ["src", "class"]
      });
      return "scheduler";
    }
    // [融合] 调度器缺失时的降级：只做一次性扫描，不留常驻 MutationObserver。
    // 若后续调度器加载完成，会由 bootstrap 再次调用 attach() 补登记。
    scanImages();
    return "oneshot";
  }

  if (global.document) {
    const mode = attach();
    if (mode === "scheduler") scanImages();
    global.addEventListener?.("pagehide", releaseAllObjectUrls, { passive: true });
    global.document.addEventListener("jsb:scheduler-ready", () => {
      if (global.__jsbDomScheduler?.register) {
        global.__jsbDomScheduler.register("mediaPipeline", onSchedule, {
          selectors: WATCH_SELECTORS,
          attributeFilter: ["src", "class"]
        });
        scanImages();
      }
    }, { once: true });
  }

  global.__jsbMediaPipeline = {
    OFFSCREEN_ROOT_MARGIN,
    decorateImage,
    scanImages,
    scanNodes,
    trackObjectUrl,
    releaseObjectUrl,
    releaseObjectUrlsForOwner,
    releaseAllObjectUrls,
    reclaimOffscreenTempUrls,
    getOffscreenNodeCount,
    getMetrics
  };
  if (typeof module === "object" && module.exports) module.exports = global.__jsbMediaPipeline;
})();
