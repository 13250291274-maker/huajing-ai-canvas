(function initCompareNodePolicy(global) {
  "use strict";

  const DEFAULT_WIDTH = 640;
  const DEFAULT_HEIGHT = 560;
  const MIN_WIDTH = 360;
  const MIN_HEIGHT = 280;
  const MIN_SCALE = 0.5;
  const MAX_SCALE = 2.5;

  function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function clamp(value, minimum, maximum, fallback) {
    return Math.min(maximum, Math.max(minimum, finiteNumber(value, fallback)));
  }

  function normalizeSize(value, minimum, fallback) {
    return Math.max(minimum, finiteNumber(value, fallback));
  }

  function normalizePosition(position) {
    return {
      x: finiteNumber(position?.x, 0),
      y: finiteNumber(position?.y, 0),
    };
  }

  function normalizeCompareNode(node) {
    return {
      id: String(node?.id || ""),
      kind: "compare",
      leftNodeId: String(node?.leftNodeId || ""),
      rightNodeId: String(node?.rightNodeId || ""),
      divider: clamp(node?.divider, 0, 100, 50),
      scale: clamp(node?.scale, MIN_SCALE, MAX_SCALE, 1),
      position: normalizePosition(node?.position),
      width: normalizeSize(node?.width, MIN_WIDTH, DEFAULT_WIDTH),
      height: normalizeSize(node?.height, MIN_HEIGHT, DEFAULT_HEIGHT),
    };
  }

  function createCompareNode(input) {
    return normalizeCompareNode({
      ...input,
      divider: input?.divider ?? 50,
      scale: input?.scale ?? 1,
      width: input?.width ?? DEFAULT_WIDTH,
      height: input?.height ?? DEFAULT_HEIGHT,
    });
  }

  function patchCompareNode(node, patch) {
    return normalizeCompareNode({ ...node, ...patch, id: node?.id });
  }

  function swapCompareSources(node) {
    return normalizeCompareNode({
      ...node,
      leftNodeId: node?.rightNodeId,
      rightNodeId: node?.leftNodeId,
    });
  }

  function isImageSource(node) {
    return node?.kind === "image" || node?.kind === "result";
  }

  // v1.8.6.2：把指针横坐标换算成分割线百分比（0~100）。
  // 用于「分割线命中带」在拖动时驱动分割线，避免依赖滑块伪元素的命中行为。
  // 入参非法时返回 null，由调用方决定是否跳过本次更新。
  function dividerPercentFromClientX(input) {
    const source = input && typeof input === "object" ? input : {};
    const clientX = Number(source.clientX);
    const left = Number(source.left);
    const width = Number(source.width);
    if (!Number.isFinite(clientX) || !Number.isFinite(left) || !Number.isFinite(width) || width <= 0) {
      return null;
    }
    return clamp(((clientX - left) / width) * 100, 0, 100, 50);
  }

  function resolveCompareSources(node, graphNodes) {
    const nodes = Array.isArray(graphNodes) ? graphNodes : [];
    const findSource = (id) => {
      const source = nodes.find((candidate) => candidate?.id === id);
      return isImageSource(source) ? source : null;
    };
    return {
      left: findSource(node?.leftNodeId),
      right: findSource(node?.rightNodeId),
    };
  }

  const api = {
    DEFAULT_WIDTH,
    DEFAULT_HEIGHT,
    MIN_WIDTH,
    MIN_HEIGHT,
    MIN_SCALE,
    MAX_SCALE,
    createCompareNode,
    normalizeCompareNode,
    patchCompareNode,
    swapCompareSources,
    resolveCompareSources,
    isImageSource,
    dividerPercentFromClientX,
  };

  global.__jsbCompareNodePolicy = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
