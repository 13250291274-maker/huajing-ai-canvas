(function installV1UpgradePolicy(global) {
  "use strict";

  const MAX_RUN_KEYS = 256;

  /**
   * 本地运行去重闸门。
   * 注意：它作为公共 API 导出在 __jsbV1Upgrade 上（见文件末尾 api），
   * 不要因为「本文件内没有直接调用点」就删除 —— 启动冒烟曾因误删在此处抛
   * `ReferenceError: createRunGate is not defined`。
   */
  function createRunGate() {
    const accepted = new Map();
    return {
      accept(projectId, taskId, runId) {
        const key = [projectId, taskId, runId].join("\u0000");
        if (accepted.has(key)) return false;
        accepted.set(key, Date.now());
        while (accepted.size > MAX_RUN_KEYS) accepted.delete(accepted.keys().next().value);
        return true;
      },
      has(projectId, taskId, runId) {
        return accepted.has([projectId, taskId, runId].join("\u0000"));
      },
    };
  }

  function readImageDimensions(image) {
    const width = Number(image?.naturalWidth) || Number(image?.width) || 0;
    const height = Number(image?.naturalHeight) || Number(image?.height) || 0;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    const hasNatural = Number(image?.naturalWidth) > 0 && Number(image?.naturalHeight) > 0;
    return {
      width: Math.round(width),
      height: Math.round(height),
      source: hasNatural ? "natural" : "metadata",
    };
  }

  function toast(message, type = "info") {
    if (typeof global.__jsbToast === "function") global.__jsbToast(message, { type });
  }

  function mediaItem(node) {
    const image = node?.querySelector?.(".media-node__preview img");
    const wrapper = node?.closest?.(".react-flow__node");
    const nodeId = wrapper?.getAttribute("data-id") || wrapper?.getAttribute("data-nodeid") || "";
    if (!image || !nodeId) return null;
    return { node, nodeId, image };
  }

  function allMediaItems() {
    return [...global.document.querySelectorAll(".react-flow__node .media-node")]
      .map(mediaItem)
      .filter(Boolean);
  }

  function selectedMediaItems() {
    return [...global.document.querySelectorAll('.react-flow__node.selected .media-node, .react-flow__node[aria-selected="true"] .media-node')]
      .map(mediaItem)
      .filter(Boolean);
  }

  function formatDimensions(dimensions) {
    return dimensions ? `${dimensions.width} × ${dimensions.height} px` : "尺寸未知";
  }

  function requestCompare(items) {
    const sourceNodeIds = [...new Set((items || []).map((item) => item?.nodeId).filter(Boolean))].slice(0, 2);
    if (sourceNodeIds.length < 2) {
      toast("请选择两张图片或结果后再对比", "info");
      return;
    }
    global.dispatchEvent(new CustomEvent("jsb:create-image-compare", {
      detail: { sourceNodeIds },
    }));
    toast("已在画布创建图像对比节点", "success");
  }

  function decorateMediaNode(node) {
    if (!node || node.dataset.jsbV1Decorated === "1") return;
    const image = node.querySelector(".media-node__preview img");
    if (!image) return;
    node.dataset.jsbV1Decorated = "1";
    const badge = global.document.createElement("span");
    badge.className = "jsb-media-dimensions";
    badge.setAttribute("aria-label", "图片尺寸");
    badge.textContent = "尺寸未知";
    node.append(badge);
    const update = () => {
      const dimensions = readImageDimensions(image);
      badge.textContent = formatDimensions(dimensions);
      if (dimensions) {
        node.dataset.imageWidth = String(dimensions.width);
        node.dataset.imageHeight = String(dimensions.height);
      }
    };
    image.addEventListener("load", update, { passive: true });
    update();
  }

  function addCompareAction(node) {
    if (!node || node.querySelector(".jsb-compare-node-action")) return;
    const item = mediaItem(node);
    if (!item) return;
    const host = node.querySelector(".media-node__actions") || node.querySelector(".media-node__label");
    if (!host) return;
    const button = global.document.createElement("button");
    button.type = "button";
    button.className = "jsb-compare-node-action";
    button.textContent = "对比";
    button.title = "与另一张图片建立画布对比节点";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const selectedOther = selectedMediaItems().find((candidate) => candidate.node !== node);
      const other = selectedOther || allMediaItems().find((candidate) => candidate.node !== node);
      if (!other) {
        toast("画布中还没有另一张图片", "info");
        return;
      }
      requestCompare([item, other]);
    });
    host.append(button);
  }

  function absorbErrorBanners() {
    const banners = [...global.document.querySelectorAll(".error-banner:not([data-jsb-v1-seen])")];
    for (const banner of banners) {
      banner.dataset.jsbV1Seen = "1";
      const message = banner.textContent?.trim();
      banner.hidden = true;
      if (message) toast(message, "error");
    }
  }

  function ensureCompareToolbar() {
    const host = global.document.querySelector(".topbar-actions");
    if (!host || host.querySelector("#jsb-v1-compare-button")) return;
    const button = global.document.createElement("button");
    button.id = "jsb-v1-compare-button";
    button.type = "button";
    button.className = "topbar-tool-button jsb-v1-compare-button";
    button.textContent = "◐ 图像对比";
    button.title = "用当前选中的两张图片创建对比节点";
    button.addEventListener("click", () => requestCompare(selectedMediaItems()));
    host.prepend(button);
  }

  function bootUi() {
    if (!global.document?.body || global.__jsbV1UpgradeUiInstalled) return;
    global.__jsbV1UpgradeUiInstalled = true;
    const scan = () => {
      ensureCompareToolbar();
      for (const node of global.document.querySelectorAll(".media-node")) {
        decorateMediaNode(node);
        addCompareAction(node);
      }
      absorbErrorBanners();
    };
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    // [LUNA] selectors 补 .topbar-actions：React 顶栏晚挂载时也能触发补扫，
    //        保证「🎨 曜金黑 / ◐ 图像对比」按钮稳定出现；注册后立即定向扫一次。
    const scheduler = global.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("v1Upgrade", scan, {
        selectors: [".topbar-actions", ".media-node", ".jsb-compare-toolbar"]
      });
      scheduler.requestScan?.("v1Upgrade");
    }
    else {
      const observer = new MutationObserver(scan);
      observer.observe(global.document.body, { childList: true, subtree: true });
    }
    scan();
  }

  const api = { createRunGate, readImageDimensions, requestCompare };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.__jsbV1Upgrade = Object.assign(global.__jsbV1Upgrade || {}, api);
  if (global.document) {
    if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", bootUi, { once: true });
    else bootUi();
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
