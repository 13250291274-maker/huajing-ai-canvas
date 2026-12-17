(function installSliceBatchPolicy(global) {
  "use strict";

  const MAX_TILES = 16;

  function textId(value, label) {
    const result = String(value ?? "").trim();
    if (!result || result.length > 160) throw new TypeError(`${label}无效`);
    return result;
  }

  function positiveInt(value, label) {
    const result = Number(value);
    if (!Number.isInteger(result) || result < 1) throw new TypeError(`${label}必须是正整数`);
    return result;
  }

  function resolveProjectId(selectedProjectId, search) {
    const selected = String(selectedProjectId ?? "").trim();
    if (selected) return selected;
    try { return new URLSearchParams(search || "").get("projectId") || ""; }
    catch { return ""; }
  }

  function normalizeBatch(input, expectedProjectId) {
    if (!input || typeof input !== "object") throw new TypeError("切片批次无效");
    const id = textId(input.id, "批次 ID");
    const projectId = textId(input.projectId, "项目 ID");
    if (expectedProjectId && projectId !== expectedProjectId) throw new Error("切片批次项目不匹配");
    const sourceNodeId = textId(input.sourceNodeId, "原图节点 ID");
    const sourceWidth = positiveInt(input.sourceWidth, "原图宽度");
    const sourceHeight = positiveInt(input.sourceHeight, "原图高度");
    const rows = Number(input.rows);
    const cols = Number(input.cols);
    if (!Number.isInteger(rows) || rows < 1 || rows > 10 || !Number.isInteger(cols) || cols < 1 || cols > 10 || rows * cols > MAX_TILES) {
      throw new RangeError("AI 切片批次最多支持 16 格");
    }
    if (!Array.isArray(input.tiles) || input.tiles.length !== rows * cols) throw new Error("AI 切片批次格数不完整");

    const seenTasks = new Set();
    const seenCells = new Set();
    const tiles = input.tiles.map((tile) => {
      if (!tile || typeof tile !== "object") throw new TypeError("切片记录无效");
      const taskId = textId(tile.taskId, "任务 ID");
      const sliceNodeId = textId(tile.sliceNodeId, "切片节点 ID");
      const row = Number(tile.row);
      const column = Number(tile.column);
      if (!Number.isInteger(row) || row < 0 || row >= rows || !Number.isInteger(column) || column < 0 || column >= cols) {
        throw new RangeError("切片行列位置无效");
      }
      const cell = `${row}:${column}`;
      if (seenTasks.has(taskId) || seenCells.has(cell)) throw new Error("切片任务或网格位置重复");
      seenTasks.add(taskId);
      seenCells.add(cell);
      const rect = tile.rect;
      const x = Number(rect?.x);
      const y = Number(rect?.y);
      const width = positiveInt(rect?.width, "切片宽度");
      const height = positiveInt(rect?.height, "切片高度");
      if (!Number.isInteger(x) || x < 0 || !Number.isInteger(y) || y < 0 || x + width > sourceWidth || y + height > sourceHeight) {
        throw new RangeError(`第 ${row + 1} 行第 ${column + 1} 列切片超出原图范围`);
      }
      return { taskId, sliceNodeId, row, column, rect: { x, y, width, height } };
    }).sort((a, b) => a.row - b.row || a.column - b.column);

    if (seenCells.size !== rows * cols) throw new Error("切片网格位置不完整");
    const sourceTitle = String(input.sourceTitle || "原图").trim().slice(0, 160) || "原图";
    const padding = input.padding ?? 0;
    if (!Number.isInteger(padding) || padding < 0 || padding > 32
      || (padding && (rows * cols < 2 || (cols > 1 && padding * 12 * cols > sourceWidth)
        || (rows > 1 && padding * 12 * rows > sourceHeight)))) throw new RangeError("切片重叠边距无效");
    return { id, projectId, sourceNodeId, sourceTitle, sourceWidth, sourceHeight, rows, cols, tiles,
      ...(padding ? { padding } : {}) };
  }

  function listBatches(project) {
    if (!Array.isArray(project?.sliceRefinementBatches)) return [];
    return project.sliceRefinementBatches.flatMap((batch) => {
      try { return [normalizeBatch(batch, project.id)]; } catch { return []; }
    });
  }

  function upsertBatch(project, input) {
    const batch = normalizeBatch(input, project?.id);
    const previous = Array.isArray(project?.sliceRefinementBatches) ? project.sliceRefinementBatches : [];
    return {
      ...project,
      sliceRefinementBatches: [...previous.filter((item) => item?.id !== batch.id), batch]
    };
  }

  function getTileSnapshot(project, batchId, taskId) {
    const batch = listBatches(project).find((item) => item.id === batchId);
    const tile = batch?.tiles.find((item) => item.taskId === taskId);
    if (!tile) return null;
    const task = project.graph?.nodes?.find((node) => node.id === taskId && node.kind === "task");
    if (!task) return null;
    const status = String(task.status || "idle");
    const lastRunId = String(task.lastRunId || "");
    const lastDeliveryId = String(task.lastDeliveryId || "");
    const assetIds = lastRunId && lastDeliveryId
      ? project.graph.nodes.filter((node) => node.kind === "result"
        && node.taskId === taskId
        && node.runId === lastRunId
        && node.deliveryId === lastDeliveryId
        && typeof node.assetId === "string"
        && node.assetId).map((node) => node.assetId)
      : [];
    return { batchId, tile, status, lastRunId, lastDeliveryId, assetIds };
  }

  function removeBatch(project, batchId) {
    const batches = Array.isArray(project?.sliceRefinementBatches) ? project.sliceRefinementBatches : [];
    return { ...project, sliceRefinementBatches: batches.filter((batch) => batch?.id !== batchId) };
  }

  const api = { MAX_TILES, resolveProjectId, normalizeBatch, listBatches, upsertBatch, getTileSnapshot, removeBatch };
  global.__jsbSliceBatchPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
