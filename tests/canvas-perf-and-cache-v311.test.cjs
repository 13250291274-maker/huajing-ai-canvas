const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const ROOT = path.resolve(__dirname, "..");

function createFakeElement(tagName, attrs = {}) {
  const attributes = new Map();
  const classSet = new Set();
  const listeners = new Map();
  const children = [];

  const el = {
    nodeType: 1,
    tagName: String(tagName || "DIV").toUpperCase(),
    isConnected: true,
    parentElement: null,
    dataset: {},
    style: {},
    children,
    get childElementCount() {
      return children.length;
    },
    classList: {
      add(...names) { names.forEach((n) => classSet.add(n)); },
      remove(...names) { names.forEach((n) => classSet.delete(n)); },
      contains(name) { return classSet.has(name); },
      toggle(name, force) {
        if (force === undefined) {
          if (classSet.has(name)) { classSet.delete(name); return false; }
          classSet.add(name); return true;
        }
        if (force) classSet.add(name);
        else classSet.delete(name);
        return Boolean(force);
      }
    },
    get className() { return [...classSet].join(" "); },
    set className(val) {
      classSet.clear();
      String(val || "").split(/\s+/).filter(Boolean).forEach((n) => classSet.add(n));
    },
    setAttribute(k, v) {
      const str = String(v);
      attributes.set(k, str);
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[camel] = str;
      }
    },
    getAttribute(k) {
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(el.dataset, camel)) {
          return String(el.dataset[camel]);
        }
      }
      return attributes.has(k) ? attributes.get(k) : null;
    },
    removeAttribute(k) {
      attributes.delete(k);
      if (k.startsWith("data-")) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete el.dataset[camel];
      }
    },
    append(...nodes) {
      for (const n of nodes) {
        n.parentElement = el;
        children.push(n);
      }
    },
    matches(selector) {
      const parts = String(selector).split(",").map((s) => s.trim()).filter(Boolean);
      return parts.some((part) => {
        if (part.startsWith(".")) {
          const tokens = part.split(/\s+/);
          const last = tokens[tokens.length - 1];
          if (last === "img") return el.tagName === "IMG";
          return classSet.has(last.slice(1));
        }
        if (part === "img") return el.tagName === "IMG";
        return false;
      });
    },
    closest(selector) {
      let cur = el;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(type, event = {}) {
      const list = listeners.get(type) || [];
      for (const fn of list) fn(event);
    }
  };

  for (const [k, v] of Object.entries(attrs)) {
    if (k === "className") el.className = v;
    else if (k === "src" || k === "currentSrc" || k === "naturalWidth" || k === "naturalHeight") {
      el[k] = v;
      if (k === "src") el.setAttribute("src", v);
    } else {
      el.setAttribute(k, v);
    }
  }
  return el;
}

function loadEffectsControllerInSandbox({ timers } = {}) {
  const htmlRoot = createFakeElement("html");
  const docListeners = new Map();
  const doc = {
    documentElement: htmlRoot,
    hidden: false,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of docListeners.get(type) || []) fn(event);
    }
  };

  const sandbox = {
    document: doc,
    navigator: { deviceMemory: 16, hardwareConcurrency: 12 },
    matchMedia: () => ({ matches: false }),
    setTimeout: timers ? timers.setTimeout : setTimeout,
    clearTimeout: timers ? timers.clearTimeout : clearTimeout,
    Date,
    console
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;

  const src = fs.readFileSync(path.join(ROOT, "renderer/canvas/effectsController.js"), "utf8");
  vm.runInNewContext(src, sandbox, { filename: "effectsController.js" });
  return { sandbox, doc, htmlRoot, effects: sandbox.__jsbEffects };
}

test("v3.11.0 节点数负载分级切换与自动恢复，且严格尊重用户手动 data-effects=off", () => {
  const { htmlRoot, effects } = loadEffectsControllerInSandbox();

  assert.equal(effects.canvasLoad, "normal");
  assert.equal(htmlRoot.dataset.canvasLoad, "normal");

  assert.equal(effects.applyCanvasLoad(23), "normal");
  assert.equal(htmlRoot.dataset.canvasLoad, "normal");

  assert.equal(effects.applyCanvasLoad(24), "heavy");
  assert.equal(htmlRoot.dataset.canvasLoad, "heavy");
  assert.equal(effects.isDegraded(), true);

  assert.equal(effects.applyCanvasLoad(47), "heavy");
  assert.equal(htmlRoot.dataset.canvasLoad, "heavy");

  assert.equal(effects.applyCanvasLoad(48), "extreme");
  assert.equal(htmlRoot.dataset.canvasLoad, "extreme");
  assert.equal(effects.isDegraded(), true);

  // 节点减少后自动恢复到 heavy -> normal
  assert.equal(effects.applyCanvasLoad(30), "heavy");
  assert.equal(htmlRoot.dataset.canvasLoad, "heavy");

  assert.equal(effects.applyCanvasLoad(10), "normal");
  assert.equal(htmlRoot.dataset.canvasLoad, "normal");
  assert.equal(effects.isDegraded(), false);

  // 用户手动关闭特效时，节点数变化不得覆写 data-effects="off"
  effects.set("off");
  assert.equal(htmlRoot.dataset.effects, "off");
  effects.applyCanvasLoad(60);
  assert.equal(htmlRoot.dataset.effects, "off");
  effects.applyCanvasLoad(5);
  assert.equal(htmlRoot.dataset.effects, "off");
  assert.equal(htmlRoot.dataset.canvasLoad, "normal");
  assert.equal(effects.isDegraded(), true);
});

test("v3.11.0 画布视口交互降载节流与 ~180ms 防抖自动撤销", () => {
  let nextId = 1;
  const scheduled = new Map();
  const fakeTimers = {
    setTimeout(fn, delay) {
      const id = nextId++;
      scheduled.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      scheduled.delete(id);
    }
  };

  const { doc, htmlRoot, effects } = loadEffectsControllerInSandbox({ timers: fakeTimers });
  const flowPane = createFakeElement("div", { className: "react-flow__pane" });
  const unrelatedBtn = createFakeElement("button", { className: "topbar-tool-button" });

  // 非画布区域滚动不触发交互降载
  doc.dispatch("wheel", { target: unrelatedBtn });
  assert.equal(htmlRoot.dataset.canvasInteracting, undefined);
  assert.equal(effects.isInteracting(), false);

  // 画布视口缩放触发交互降载并创建 ~180ms 防抖定时器
  doc.dispatch("wheel", { target: flowPane });
  assert.equal(htmlRoot.dataset.canvasInteracting, "1");
  assert.equal(effects.isInteracting(), true);
  assert.equal(scheduled.size, 1);
  const firstTimer = [...scheduled.values()][0];
  assert.equal(firstTimer.delay, 180);

  // 连续拖拽刷新防抖（仅保留 1 个有效定时）
  doc.dispatch("pointerdown", { target: flowPane, buttons: 1 });
  doc.dispatch("pointermove", { target: flowPane, buttons: 1 });
  assert.equal(scheduled.size, 1);
  assert.equal(htmlRoot.dataset.canvasInteracting, "1");

  // 停手 ~180ms 后自动撤销
  const [[, timer]] = [...scheduled.entries()];
  scheduled.clear();
  timer.fn();
  assert.equal(htmlRoot.dataset.canvasInteracting, undefined);
  assert.equal(effects.isInteracting(), false);
});

test("v3.11.0 离屏节点渲染减负不破坏 zipExport/sliceTool 读取 img.src 与尺寸，且无新增常驻 MutationObserver", () => {
  const observerInstances = [];
  class FakeIntersectionObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.observed = new Set();
      observerInstances.push(this);
    }
    observe(node) { this.observed.add(node); }
    unobserve(node) { this.observed.delete(node); }
    disconnect() { this.observed.clear(); }
    trigger(entries) { this.callback(entries); }
  }

  let mutationObserverCreated = 0;
  class ForbiddenMutationObserver {
    constructor() { mutationObserverCreated += 1; }
    observe() {}
    disconnect() {}
  }

  const revokedUrls = [];
  const registeredSchedulers = [];
  const body = createFakeElement("body");

  // 创建 2 个结果图节点：node-offscreen（离屏未选中）、node-selected（离屏但已选中）
  const offscreenNode = createFakeElement("div", { className: "react-flow__node result-node", "data-id": "node-offscreen" });
  const offscreenPreview = createFakeElement("div", { className: "media-node__preview" });
  const offscreenImg = createFakeElement("img", {
    src: "blob:https://huajing.local/live-result-1",
    currentSrc: "blob:https://huajing.local/live-result-1",
    naturalWidth: 2048,
    naturalHeight: 1536
  });
  offscreenPreview.append(offscreenImg);
  offscreenNode.append(offscreenPreview);

  const selectedNode = createFakeElement("div", { className: "react-flow__node result-node selected", "data-id": "node-selected" });
  const selectedPreview = createFakeElement("div", { className: "media-node__preview" });
  const selectedImg = createFakeElement("img", {
    src: "blob:https://huajing.local/live-result-2",
    currentSrc: "blob:https://huajing.local/live-result-2",
    naturalWidth: 1024,
    naturalHeight: 1024
  });
  selectedPreview.append(selectedImg);
  selectedNode.append(selectedPreview);

  body.append(offscreenNode, selectedNode);

  const doc = {
    body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener: () => {}
  };

  const sandbox = {
    document: doc,
    IntersectionObserver: FakeIntersectionObserver,
    MutationObserver: ForbiddenMutationObserver,
    URL: { revokeObjectURL: (url) => revokedUrls.push(url) },
    __jsbDomScheduler: {
      register(id, fn, opts) {
        registeredSchedulers.push({ id, fn, opts });
      }
    },
    addEventListener: () => {},
    performance: { now: () => 10 },
    Date,
    console
  };
  sandbox.globalThis = sandbox;

  const src = fs.readFileSync(path.join(ROOT, "renderer/canvas/mediaPipeline.js"), "utf8");
  vm.runInNewContext(src, sandbox, { filename: "mediaPipeline.js" });

  const pipeline = sandbox.__jsbMediaPipeline;
  assert.equal(mutationObserverCreated, 0, "严禁新增常驻全树 MutationObserver");
  assert.equal(observerInstances.length, 1, "应仅创建单个 IntersectionObserver");
  assert.equal(observerInstances[0].options.rootMargin, "600px 600px 600px 600px");
  assert.equal(registeredSchedulers.length, 1);
  assert.ok(registeredSchedulers[0].opts.selectors.includes(".react-flow__node"));

  // 登记 2 个 blob：1 个仍在 DOM img 中引用的活 URL（即使误标 recyclable 也绝不可回收），1 个已不被 DOM 引用的临时 URL
  pipeline.trackObjectUrl("blob:https://huajing.local/live-result-1", "node-offscreen", { recyclable: true });
  pipeline.trackObjectUrl("blob:https://huajing.local/temp-thumb-old", "node-offscreen", { recyclable: true });

  // 模拟两个节点离开视口
  observerInstances[0].trigger([
    { target: offscreenNode, isIntersecting: false },
    { target: selectedNode, isIntersecting: false }
  ]);

  // 未选中的离屏节点打上减负标记；已选中的节点不被减负
  assert.equal(offscreenNode.getAttribute("data-jsb-offscreen"), "1");
  assert.equal(selectedNode.getAttribute("data-jsb-offscreen"), null);
  assert.equal(pipeline.getOffscreenNodeCount(), 1);

  // 仅回收无 DOM 引用的临时 blob，严禁回收正在被结果图 <img> 使用的 blob
  assert.deepEqual(revokedUrls, ["blob:https://huajing.local/temp-thumb-old"]);

  // 硬约束验证：模拟 zipExport.js 与 sliceTool.js 读取离屏结果图的 src / currentSrc / naturalWidth / naturalHeight
  const exportedSrc = offscreenImg.currentSrc || offscreenImg.src;
  assert.equal(exportedSrc, "blob:https://huajing.local/live-result-1");
  assert.equal(offscreenImg.getAttribute("src"), "blob:https://huajing.local/live-result-1");
  assert.equal(offscreenImg.naturalWidth, 2048);
  assert.equal(offscreenImg.naturalHeight, 1536);

  // 节点回到视口后自动解除离屏减负
  observerInstances[0].trigger([{ target: offscreenNode, isIntersecting: true }]);
  assert.equal(offscreenNode.getAttribute("data-jsb-offscreen"), null);
  assert.equal(pipeline.getOffscreenNodeCount(), 0);
});

test("v3.11.0 缓存清理复用两阶段 ProtectedAssetSet 与白名单，零误删受保护资产与测试目录", async () => {
  const { createStorageCleanerService } = await import(
    pathToFileURL(path.join(ROOT, "renderer/canvas/workbench/services/storageCleanerService.mjs")).href
  );
  const { createTempCacheCleaner } = require(path.join(ROOT, "src/platform/tempCacheCleaner.js"));

  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const oldTs = nowMs - 30 * 60 * 1000;
  const oldMtime = new Date(nowMs - 48 * 3600 * 1000);

  // 1) 验证 tempCacheCleaner 保留 huajing-ai-canvas-agent-test 目录，仅清理可安全清理的过期临时文件
  const sandboxTemp = fs.mkdtempSync(path.join(os.tmpdir(), "hj-v311-cache-"));
  try {
    const protectedTestDir = path.join(sandboxTemp, "huajing-ai-canvas-agent-test");
    const protectedFile = path.join(protectedTestDir, "keep-me.png");
    fs.mkdirSync(protectedTestDir, { recursive: true });
    fs.writeFileSync(protectedFile, "protected-agent-test-data");
    fs.utimesSync(protectedFile, oldMtime, oldMtime);

    const reclaimableFile = path.join(sandboxTemp, "huajing-export-stale.tmp");
    fs.writeFileSync(reclaimableFile, "x".repeat(4096));
    fs.utimesSync(reclaimableFile, oldMtime, oldMtime);

    const tempCleaner = createTempCacheCleaner({
      getTempRoot: () => sandboxTemp,
      now: () => nowMs
    });

    // 2) 验证 storageCleanerService 两阶段 ProtectedAssetSet 校验与空间统计
    const inventoryState = {
      savedFavorites: [{ id: "fav-asset-1", assetId: "core-1" }],
      deliverySets: [{ versionId: "ver-1", assetIds: ["delivered-1"] }],
      creativeAssets: [{ id: "creative-1", versionId: "ver-1", delivered: true, size: 500_000 }],
      refinementJobs: [{ jobId: "j1", status: "completed", sourceAssetId: "src-1" }],
      refinementTiles: [{ tileId: "t1", status: "completed", inputAssetId: "in-1", selection: { candidateAssetId: "cand-selected" } }],
      refinementAssets: [
        { assetId: "src-1", role: "source", size: 400_000, createdAt: oldTs },
        { assetId: "cand-selected", role: "candidate", size: 300_000, createdAt: oldTs },
        { assetId: "cand-unselected-a", role: "candidate", size: 200_000, createdAt: oldTs },
        { assetId: "cand-becomes-fav", role: "candidate", size: 150_000, createdAt: oldTs },
        { assetId: "comp-stale", role: "composition", size: 100_000, createdAt: oldTs }
      ],
      compositionAttempts: [],
      recipeBatchItems: [],
      thumbnailCache: [{ cacheKey: "thumb-1", blobSize: 50_000 }]
    };

    const deletedAssetIds = [];
    const deletedThumbKeys = [];
    const memStorage = new Map();

    const service = createStorageCleanerService({
      storage: {
        getItem: (k) => memStorage.get(k) ?? null,
        setItem: (k, v) => memStorage.set(k, String(v))
      },
      bridge: {
        scanTempCache: () => tempCleaner.scanTemp(),
        cleanTempCache: (payload) => tempCleaner.cleanTemp(payload)
      },
      workbenchDb: {
        listCleanupInventory: async () => structuredClone(inventoryState),
        deleteUnselectedRefinementAssets: async (ids) => {
          deletedAssetIds.push(...ids);
          return { deleted: ids.length };
        },
        clearThumbnailCache: async (keys) => {
          deletedThumbKeys.push(...keys);
          return { deleted: keys.length };
        }
      },
      now: () => nowMs,
      uuid: () => "scan-token-v311"
    });

    const scan = await service.scan();
    assert.equal(scan.scanToken, "scan-token-v311");
    assert.equal(scan.counts.unselectedCandidates, 2);
    assert.equal(scan.counts.staleCompositions, 1);
    assert.equal(scan.counts.thumbnails, 1);
    assert.equal(scan.counts.tempFiles, 1);
    assert.ok(scan.usedBytes > scan.totalReclaimableBytes, "应准确统计已用空间且大于可清理体积");
    assert.ok(scan.protectedBytes > 0, "应统计受保护资产体积");
    assert.equal(scan.plan.tempPaths.some((p) => p.includes("huajing-ai-canvas-agent-test")), false);

    // 模拟扫描后、执行前用户将 cand-becomes-fav 加入收藏（二阶段二次校验必须拦截删除！）
    inventoryState.savedFavorites.push({ id: "cand-becomes-fav", assetId: "core-new" });

    const summary = await service.execute({ scanToken: scan.scanToken });
    assert.deepEqual(deletedAssetIds.sort(), ["cand-unselected-a", "comp-stale"]);
    assert.equal(deletedAssetIds.includes("cand-becomes-fav"), false, "二次校验必须阻止删除新收藏资产");
    assert.equal(deletedAssetIds.includes("src-1"), false, "严禁删除原图");
    assert.equal(deletedAssetIds.includes("cand-selected"), false, "严禁删除当前选中候选");
    assert.deepEqual(deletedThumbKeys, ["thumb-1"]);
    assert.equal(summary.deletedTempFiles, 1);
    assert.equal(fs.existsSync(protectedFile), true, "白名单目录 huajing-ai-canvas-agent-test 绝不可被删除");
    assert.equal(fs.existsSync(reclaimableFile), false, "过期临时文件应被安全清理");
    assert.equal(service.listAuditLogs().length, 1);
  } finally {
    fs.rmSync(sandboxTemp, { recursive: true, force: true });
  }
});

test("v3.11.0 铁律红线守卫：双主题兼容、不改写节点定位 transform、不向顶栏新增按钮", () => {
  const perfCss = fs.readFileSync(path.join(ROOT, "renderer/canvas/performance.css"), "utf8");
  assert.ok(perfCss.includes('[data-canvas-load="heavy"]'), "performance.css 应消费 heavy 档");
  assert.ok(perfCss.includes('[data-canvas-load="extreme"]'), "performance.css 应消费 extreme 档");
  assert.ok(perfCss.includes('[data-canvas-interacting="1"]'), "performance.css 应消费交互降载属性");
  assert.ok(perfCss.includes('[data-jsb-theme="light"]'), "performance.css 必须兼容浅色主题");
  assert.ok(perfCss.includes('.react-flow__node[data-jsb-offscreen="1"]:not(.selected)'), "performance.css 应仅对离屏未选中节点减负");
  assert.equal(/\.react-flow__node\s*\{[^}]*transform\s*:\s*none/i.test(perfCss), false, "严禁对 .react-flow__node 自身设置 transform: none");

  const wbCss = fs.readFileSync(path.join(ROOT, "renderer/canvas/workbench/workbench.css"), "utf8");
  assert.ok(wbCss.includes("flex: 0 0 auto"), "新增纵向 flex 子项应带 flex: 0 0 auto 防裁切");

  const boosterJs = fs.readFileSync(path.join(ROOT, "renderer/canvas/canvasBooster.js"), "utf8");
  assert.equal(/\.topbar-actions[\s\S]{0,120}(?:append|prepend|insertBefore)\(/.test(boosterJs), false, "严禁向 .topbar-actions 追加独立按钮");
});
