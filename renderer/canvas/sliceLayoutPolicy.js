(function installSliceLayoutPolicy(global) {
  "use strict";

  const SLICE_WIDTH = 320;
  const SLICE_HEIGHT = 240;
  const TASK_HEIGHT = 560;
  const RESULT_OFFSET_X = 560;
  const RESULT_WIDTH = 320;
  const COMPOSITE_WIDTH = 320;
  const GAP_X = 40;
  const GAP_Y = 48;
  const SEARCH_LIMIT = 256;

  function bounds(rect) {
    const left = Number(rect?.left);
    const top = Number(rect?.top);
    const width = Number(rect?.width);
    const height = Number(rect?.height);
    const right = Number(rect?.right);
    const bottom = Number(rect?.bottom);
    if (![left, top].every(Number.isFinite)) return null;
    const normalizedRight = Number.isFinite(right) ? right : left + width;
    const normalizedBottom = Number.isFinite(bottom) ? bottom : top + height;
    if (![normalizedRight, normalizedBottom].every(Number.isFinite) || normalizedRight <= left || normalizedBottom <= top) return null;
    return { left, top, right: normalizedRight, bottom: normalizedBottom };
  }

  function overlaps(left, right) {
    return left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top;
  }

  function clientPointToFlowPoint(point, paneRect, viewportTransform) {
    const x = Number(point?.x);
    const y = Number(point?.y);
    const left = Number(paneRect?.left);
    const top = Number(paneRect?.top);
    const scale = Number(viewportTransform?.scale);
    const translateX = Number(viewportTransform?.translateX) || 0;
    const translateY = Number(viewportTransform?.translateY) || 0;
    if (![x, y, left, top, scale].every(Number.isFinite) || scale <= 0) throw new TypeError("画布坐标变换无效");
    return { x: (x - left - translateX) / scale, y: (y - top - translateY) / scale };
  }

  function flowPointToClientPoint(point, paneRect, viewportTransform) {
    const x = Number(point?.x);
    const y = Number(point?.y);
    const left = Number(paneRect?.left);
    const top = Number(paneRect?.top);
    const scale = Number(viewportTransform?.scale);
    const translateX = Number(viewportTransform?.translateX) || 0;
    const translateY = Number(viewportTransform?.translateY) || 0;
    if (![x, y, left, top, scale].every(Number.isFinite) || scale <= 0) throw new TypeError("画布坐标变换无效");
    return { x: left + translateX + x * scale, y: top + translateY + y * scale };
  }

  function resultHeight(file, scale) {
    const width = Number(file?.rect?.width) || 1;
    const height = Number(file?.rect?.height) || 1;
    return RESULT_WIDTH * scale * height / width;
  }

  function planSliceLayout({ sourceRect, occupiedRects = [], files = [], refinement = false, sourceWidth, sourceHeight, scale = 1, taskHeight } = {}) {
    const source = bounds(sourceRect);
    if (!source) throw new TypeError("原图节点位置无效");
    if (!Array.isArray(files) || files.length === 0) throw new TypeError("没有可排布的切片");

    const zoom = Math.max(0.15, Math.min(2, Number(scale) || 1));
    const orderedFiles = files.map((file, fileIndex) => ({
      file,
      fileIndex,
      row: Number(file?.rect?.row) || 0,
      column: Number(file?.rect?.column) || 0
    })).sort((left, right) => left.row - right.row || left.column - right.column || left.fileIndex - right.fileIndex);
    const sliceRowHeight = Math.max(SLICE_HEIGHT * zoom, ...orderedFiles.map(({ file }) => resultHeight(file, zoom)));
    const gapX = GAP_X * zoom;
    const gapY = GAP_Y * zoom;
    const resultOffsetX = RESULT_OFFSET_X * zoom;
    const resultWidth = RESULT_WIDTH * zoom;
    const compositeWidth = COMPOSITE_WIDTH * zoom;
    const taskXOffset = SLICE_WIDTH * zoom + gapX;
    const laneHeight = refinement
      ? Math.max(
        Number(taskHeight) || TASK_HEIGHT * zoom,
        ...orderedFiles.map(({ file }) => resultHeight(file, zoom)),
        Number(sourceWidth) > 0 ? COMPOSITE_WIDTH * zoom * Number(sourceHeight || 1) / Number(sourceWidth) : SLICE_HEIGHT * zoom
      )
      : sliceRowHeight;
    const compositeOffsetX = refinement
      ? taskXOffset + resultOffsetX + resultWidth + gapX
      : 0;
    const width = refinement
      ? compositeOffsetX + compositeWidth
      : (orderedFiles.length - 1) * (SLICE_WIDTH * zoom + gapX) + SLICE_WIDTH * zoom;
    const height = refinement
      ? orderedFiles.length * laneHeight + (orderedFiles.length - 1) * gapY
      : sliceRowHeight;
    const occupied = (Array.isArray(occupiedRects) ? occupiedRects : []).map(bounds).filter(Boolean);
    const startX = source.right + 32 * zoom;
    const startY = source.top;
    let origin = null;

    for (let row = 0; row < SEARCH_LIMIT && !origin; row += 1) {
      const y = startY + row * (height + gapY);
      let x = startX;
      for (let column = 0; column < SEARCH_LIMIT; column += 1) {
        const candidate = { left: x, top: y, right: x + width, bottom: y + height };
        const blockers = occupied.filter((rect) => overlaps(candidate, rect));
        if (blockers.length === 0) {
          origin = { x, y };
          break;
        }
        x = Math.max(x + gapX, ...blockers.map((rect) => rect.right + gapX));
      }
    }
    if (!origin) throw new Error("找不到避开既有节点的切片布局区域");

    const tiles = orderedFiles.map(({ fileIndex, row, column }, index) => {
      const laneY = refinement ? origin.y + index * (laneHeight + gapY) : origin.y;
      const slicePoint = refinement
        ? { x: origin.x, y: laneY }
        : { x: origin.x + index * (SLICE_WIDTH * zoom + gapX), y: laneY };
      const tile = { fileIndex, row, column, slicePoint };
      if (refinement) {
        const taskPoint = { x: slicePoint.x + taskXOffset, y: laneY };
        tile.taskPoint = taskPoint;
        tile.resultPoint = { x: taskPoint.x + resultOffsetX, y: taskPoint.y };
      }
      return tile;
    });
    const compositePoint = refinement
      ? { x: origin.x + compositeOffsetX, y: origin.y }
      : null;
    const reservation = { left: origin.x, top: origin.y, right: origin.x + width, bottom: origin.y + height };
    return { origin, reservation, tiles, compositePoint };
  }

  function findCompositePoint(batch, nodes, tileResults = []) {
    const taskIds = new Set((batch?.tiles || []).map((tile) => tile.taskId).filter(Boolean));
    const deliveries = new Map((Array.isArray(tileResults) ? tileResults : []).map((identity) => [identity.taskId, identity]));
    const results = (Array.isArray(nodes) ? nodes : []).filter((node) => node?.kind === "result"
      && taskIds.has(node.taskId)
      && (!deliveries.has(node.taskId) || (node.runId === deliveries.get(node.taskId).runId && node.deliveryId === deliveries.get(node.taskId).deliveryId))
      && Number.isFinite(Number(node.position?.x)) && Number.isFinite(Number(node.position?.y)));
    if (!results.length) return null;
    const firstTile = [...(batch?.tiles || [])].sort((left, right) => left.row - right.row || left.column - right.column)[0];
    const firstResult = results.filter((node) => node.taskId === firstTile?.taskId)
      .sort((left, right) => Number(left.position.y) - Number(right.position.y))[0] || results[0];
    const right = Math.max(...results.map((node) => Number(node.position.x) + (Number(node.width) > 0 ? Number(node.width) : RESULT_WIDTH)));
    return { x: right + GAP_X, y: Number(firstResult.position.y) };
  }

  function fitViewportToReservation(reservation, paneRect, viewportTransform, padding = 80) {
    const rect = bounds(reservation);
    const scale = Number(viewportTransform?.scale);
    const translateX = Number(viewportTransform?.translateX) || 0;
    const translateY = Number(viewportTransform?.translateY) || 0;
    const paneWidth = Number(paneRect?.width);
    const paneHeight = Number(paneRect?.height);
    if (!rect || !Number.isFinite(scale) || scale <= 0 || !Number.isFinite(paneWidth) || !Number.isFinite(paneHeight)) return null;
    const left = (rect.left - Number(paneRect.left || 0) - translateX) / scale;
    const top = (rect.top - Number(paneRect.top || 0) - translateY) / scale;
    const width = (rect.right - rect.left) / scale;
    const height = (rect.bottom - rect.top) / scale;
    const zoom = Math.max(0.15, Math.min(1, (paneWidth - padding * 2) / width, (paneHeight - padding * 2) / height));
    const x = paneWidth / 2 - (left + width / 2) * zoom;
    const y = paneHeight / 2 - (top + height / 2) * zoom;
    return { scale: zoom, translateX: x, translateY: y, transform: `translate(${x}px, ${y}px) scale(${zoom})` };
  }

  const api = {
    SLICE_WIDTH,
    SLICE_HEIGHT,
    TASK_HEIGHT,
    RESULT_OFFSET_X,
    RESULT_WIDTH,
    COMPOSITE_WIDTH,
    GAP_X,
    GAP_Y,
    clientPointToFlowPoint,
    flowPointToClientPoint,
    planSliceLayout,
    findCompositePoint,
    fitViewportToReservation
  };
  global.__jsbSliceLayoutPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
