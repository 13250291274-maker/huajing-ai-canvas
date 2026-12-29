/**
 * 新画布内核原生插件集合（P4 / 4.0.0-beta.2）。
 *
 * 彻底取代外部 DOM 外挂脚本（nodeArrangeCanvas / compareNodeDragFix / effectsController / mediaPipeline / canvasHooks），
 * 全程纯数据与 React/Store 驱动：零 DOM 观察器、零 DOM 类名爬虫选择器。
 */

const DEFAULT_NODE_WIDTH = 280;
const DEFAULT_NODE_HEIGHT = 220;

export function nodeBounds(node) {
  const x = Number(node?.position?.x) || 0;
  const y = Number(node?.position?.y) || 0;
  const width = Number(node?.width || node?.measured?.width) || DEFAULT_NODE_WIDTH;
  const height = Number(node?.height || node?.measured?.height) || DEFAULT_NODE_HEIGHT;
  return { x, y, width, height, right: x + width, bottom: y + height };
}

/**
 * 原生智能网格/行列排列与吸附插件（替代 nodeArrangeCanvas.js 外挂）。
 */
export function createNativeArrangePlugin({ defaultGap = 32, defaultSnapGrid = 16 } = {}) {
  function snapCoordinate(value, gridSize = defaultSnapGrid) {
    const step = Number(gridSize) > 0 ? Number(gridSize) : defaultSnapGrid;
    return Math.round((Number(value) || 0) / step) * step;
  }

  function snapPosition(position, { enabled = true, gridSize = defaultSnapGrid } = {}) {
    if (!enabled) return { x: Number(position?.x) || 0, y: Number(position?.y) || 0 };
    return {
      x: snapCoordinate(position?.x, gridSize),
      y: snapCoordinate(position?.y, gridSize)
    };
  }

  function computeGridLayout(nodes, selectedIds, {
    mode = "grid", // grid | row | column
    columns = null,
    gap = defaultGap,
    avoidUnselected = true
  } = {}) {
    const selectedSet = new Set(selectedIds || []);
    const selected = (nodes || []).filter((n) => selectedSet.has(n.id));
    if (selected.length < 2) return new Map();

    const ordered = [...selected].sort((a, b) => (a.position?.y || 0) - (b.position?.y || 0) || (a.position?.x || 0) - (b.position?.x || 0));
    const colCount = mode === "row"
      ? ordered.length
      : (mode === "column"
        ? 1
        : (Number.isInteger(columns) && columns >= 1 ? columns : Math.max(1, Math.ceil(Math.sqrt(ordered.length)))));

    const boundsList = ordered.map(nodeBounds);
    let originX = Math.min(...boundsList.map((b) => b.x));
    const originY = Math.min(...boundsList.map((b) => b.y));

    const colWidths = new Array(colCount).fill(0);
    const rowCount = Math.ceil(ordered.length / colCount);
    const rowHeights = new Array(rowCount).fill(0);

    ordered.forEach((_, idx) => {
      const col = idx % colCount;
      const row = Math.floor(idx / colCount);
      colWidths[col] = Math.max(colWidths[col], boundsList[idx].width);
      rowHeights[row] = Math.max(rowHeights[row], boundsList[idx].height);
    });

    const totalWidth = colWidths.reduce((a, b) => a + b, 0) + Math.max(0, colCount - 1) * gap;
    const totalHeight = rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, rowCount - 1) * gap;

    if (avoidUnselected) {
      const unselectedBounds = (nodes || []).filter((n) => !selectedSet.has(n.id)).map(nodeBounds);
      let shifted = true;
      let guard = 0;
      while (shifted && guard < 32) {
        shifted = false;
        guard += 1;
        for (const obstacle of unselectedBounds) {
          const overlapsX = originX < obstacle.right && (originX + totalWidth) > obstacle.x;
          const overlapsY = originY < obstacle.bottom && (originY + totalHeight) > obstacle.y;
          if (overlapsX && overlapsY) {
            originX = obstacle.right + gap;
            shifted = true;
          }
        }
      }
    }

    const colOffsets = [];
    let accX = originX;
    for (let c = 0; c < colCount; c += 1) {
      colOffsets.push(accX);
      accX += colWidths[c] + gap;
    }
    const rowOffsets = [];
    let accY = originY;
    for (let r = 0; r < rowCount; r += 1) {
      rowOffsets.push(accY);
      accY += rowHeights[r] + gap;
    }

    const nextPositions = new Map();
    ordered.forEach((node, idx) => {
      const col = idx % colCount;
      const row = Math.floor(idx / colCount);
      nextPositions.set(node.id, { x: Math.round(colOffsets[col]), y: Math.round(rowOffsets[row]) });
    });
    return nextPositions;
  }

  return Object.freeze({
    id: "native-arrange",
    snapCoordinate,
    snapPosition,
    computeGridLayout
  });
}

/**
 * 原生对比节点拖拽与卷帘状态插件（替代 compareNodeDragFix.js 指针劫持外挂）。
 */
export function createNativeCompareNodePlugin() {
  const sliderRatioByNode = new Map();
  const activeSliderNodes = new Set();

  return Object.freeze({
    id: "native-compare-node",
    getRatio(nodeId) {
      return sliderRatioByNode.has(nodeId) ? sliderRatioByNode.get(nodeId) : 0.5;
    },
    setRatio(nodeId, ratio) {
      const clamped = Math.max(0, Math.min(1, Number(ratio)));
      sliderRatioByNode.set(nodeId, Number.isFinite(clamped) ? clamped : 0.5);
      return sliderRatioByNode.get(nodeId);
    },
    beginSliderDrag(nodeId) {
      activeSliderNodes.add(nodeId);
    },
    endSliderDrag(nodeId) {
      activeSliderNodes.delete(nodeId);
    },
    isNodeDraggable(nodeId) {
      return !activeSliderNodes.has(nodeId);
    }
  });
}

/**
 * 原生视口裁剪与负载分级插件（替代 effectsController.js + mediaPipeline.js 的 DOM 扫描观察器）。
 */
export function createNativeViewportCullingPlugin({ margin = 600 } = {}) {
  function evaluateViewport(nodes, viewport = { x: 0, y: 0, zoom: 1, width: 1600, height: 900 }, selectedIds = []) {
    const zoom = Math.max(0.05, Number(viewport?.zoom) || 1);
    const viewW = Math.max(100, Number(viewport?.width) || 1600);
    const viewH = Math.max(100, Number(viewport?.height) || 900);
    const vx = Number(viewport?.x) || 0;
    const vy = Number(viewport?.y) || 0;
    const pad = margin / zoom;

    const minX = (-vx / zoom) - pad;
    const minY = (-vy / zoom) - pad;
    const maxX = ((-vx + viewW) / zoom) + pad;
    const maxY = ((-vy + viewH) / zoom) + pad;

    const selectedSet = new Set(selectedIds || []);
    const visibleIds = [];
    const offscreenIds = [];

    for (const node of nodes || []) {
      const b = nodeBounds(node);
      const intersects = b.right >= minX && b.x <= maxX && b.bottom >= minY && b.y <= maxY;
      if (intersects || selectedSet.has(node.id)) {
        visibleIds.push(node.id);
      } else {
        offscreenIds.push(node.id);
      }
    }

    const total = (nodes || []).length;
    const loadLevel = total >= 200 ? "heavy" : (total >= 80 ? "elevated" : "normal");

    return {
      total,
      visibleCount: visibleIds.length,
      offscreenCount: offscreenIds.length,
      visibleIds,
      offscreenIds,
      loadLevel
    };
  }

  return Object.freeze({
    id: "native-viewport-culling",
    evaluateViewport
  });
}

/**
 * 原生后台运行时桥接插件（替代 canvasHooks.js 中的 DOM 注入与状态轮询）。
 */
export function createNativeRuntimeBridgePlugin({ sendMessage, subscribe } = {}) {
  let unsubscribe = null;

  return Object.freeze({
    id: "native-runtime-bridge",
    async runTask(projectId, taskId, options = {}) {
      if (typeof sendMessage !== "function") return { accepted: false, error: "运行时通道未连接" };
      return sendMessage({ type: "RUN_TASK", projectId, taskId, ...options });
    },
    async cancelTask(projectId, taskId) {
      if (typeof sendMessage !== "function") return { accepted: false };
      return sendMessage({ type: "CANCEL_TASK", projectId, taskId });
    },
    async getProviderHealth() {
      if (typeof sendMessage !== "function") return { accepted: false, providers: [] };
      return sendMessage({ type: "GET_PROVIDER_HEALTH" });
    },
    attach(onEvent) {
      if (typeof subscribe === "function") {
        unsubscribe = subscribe(onEvent);
      }
      return () => {
        if (typeof unsubscribe === "function") unsubscribe();
        unsubscribe = null;
      };
    }
  });
}
