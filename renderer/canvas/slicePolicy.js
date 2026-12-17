(function installSlicePolicy(global) {
  "use strict";

  const MAX_GRID_SIZE = 10;
  const MAX_REFINEMENT_CELLS = 16;
  const OUTPUT_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
  const REFINEMENT_OBJECTIVES = {
    general: "保守提升当前切片的清晰度与细节，避免过度锐化或改变原有质感。",
    text: "仅改善当前切片中已有文字的清晰度与笔画完整性。对于明显模糊或错乱、且能依据可见笔画和上下文可靠判断的字形，可尝试修复；无法可靠辨认时保持原样，不猜测或补写品牌名、数字或文案。其余可辨内容逐字保留原文，保持原有措辞和换行，不得改写、增删、补写或重新排版文字。",
    artifacts: "仅修复当前切片中明确可见的局部错误或瑕疵；不确定时保持原样，不新增或移除其他内容。",
    commercialProduct: "对当前切片中的商品照片做商业级修饰：提升材质与细节表现，平衡光线、反射和阴影，仅修复轻微且明显的瑕疵；保持商品几何形状、位置、取景构图和品牌标识不变。",
    ecommercePoster: "精修当前切片中的电商海报，提升画面清晰度和文字可读性；保留原有版式、全部文案、Logo、信息层级和字体，不新增、改写或删除任何元素。",
  };
  const REFINEMENT_BOUNDARY = "保持当前切片边界、构图以及所有元素的位置、大小、角度和相互关系不变。";

  function normalizeGrid(rows, cols) {
    const normalizedRows = Number(rows);
    const normalizedCols = Number(cols);
    if (!Number.isInteger(normalizedRows) || normalizedRows < 1 || normalizedRows > MAX_GRID_SIZE
      || !Number.isInteger(normalizedCols) || normalizedCols < 1 || normalizedCols > MAX_GRID_SIZE) {
      return null;
    }
    return { rows: normalizedRows, cols: normalizedCols, count: normalizedRows * normalizedCols };
  }

  function normalizeRefinementGrid(rows, cols) {
    const grid = normalizeGrid(rows, cols);
    return grid && grid.count <= MAX_REFINEMENT_CELLS ? grid : null;
  }

  function planManualCompose({ rows, cols, images, assignments, allowMinorResize = false } = {}) {
    const grid = normalizeGrid(rows, cols);
    if (!grid) return { ok: false, reason: `网格行列必须是 1 到 ${MAX_GRID_SIZE} 的整数` };
    if (!Array.isArray(images) || images.length !== grid.count) return { ok: false, reason: `需要恰好 ${grid.count} 张图片` };

    const byId = new Map();
    const normalizedImages = [];
    for (const image of images) {
      const id = String(image?.id ?? "").trim();
      const x = Number(image?.x);
      const y = Number(image?.y);
      const width = positiveSafeInteger(image?.width);
      const height = positiveSafeInteger(image?.height);
      if (!id || byId.has(id) || !Number.isFinite(x) || !Number.isFinite(y) || width === null || height === null) {
        return { ok: false, reason: "图片节点、位置或原始像素尺寸无效" };
      }
      const normalized = { id, x, y, width, height, sourceIndex: normalizedImages.length };
      byId.set(id, normalized);
      normalizedImages.push(normalized);
    }

    let assigned;
    if (assignments === undefined) {
      assigned = [...normalizedImages].sort((left, right) => left.y - right.y || left.x - right.x || left.sourceIndex - right.sourceIndex)
        .map((image, index) => ({ id: image.id, row: Math.floor(index / grid.cols), column: index % grid.cols }));
    } else {
      if (!Array.isArray(assignments) || assignments.length !== grid.count) return { ok: false, reason: "每个网格位置都必须分配一张图片" };
      assigned = assignments;
    }

    const seenIds = new Set();
    const seenCells = new Set();
    const cells = [];
    for (const assignment of assigned) {
      const id = String(assignment?.id ?? "").trim();
      const row = Number(assignment?.row);
      const column = Number(assignment?.column);
      const image = byId.get(id);
      const cell = `${row}:${column}`;
      if (!image || seenIds.has(id) || !Number.isInteger(row) || row < 0 || row >= grid.rows
        || !Number.isInteger(column) || column < 0 || column >= grid.cols || seenCells.has(cell)) {
        return { ok: false, reason: "每张图片必须且只能分配到一个有效网格位置" };
      }
      seenIds.add(id);
      seenCells.add(cell);
      cells.push({ id, row, column, width: image.width, height: image.height });
    }
    if (seenIds.size !== grid.count || seenCells.size !== grid.count) return { ok: false, reason: "网格位置不完整" };

    const columnWidths = new Array(grid.cols).fill(0);
    const rowHeights = new Array(grid.rows).fill(0);
    cells.forEach((cell) => {
      columnWidths[cell.column] = Math.max(columnWidths[cell.column], cell.width);
      rowHeights[cell.row] = Math.max(rowHeights[cell.row], cell.height);
    });
    const columnOffsets = [];
    const rowOffsets = [];
    for (let column = 0; column < grid.cols; column += 1) {
      columnOffsets[column] = column ? columnOffsets[column - 1] + columnWidths[column - 1] : 0;
    }
    for (let row = 0; row < grid.rows; row += 1) {
      rowOffsets[row] = row ? rowOffsets[row - 1] + rowHeights[row - 1] : 0;
    }
    const resizeAdjustments = [];
    cells.forEach((cell) => {
      const image = byId.get(cell.id);
      const targetWidth = columnWidths[cell.column];
      const targetHeight = rowHeights[cell.row];
      const differenceWidth = Math.abs(targetWidth - image.width);
      const differenceHeight = Math.abs(targetHeight - image.height);
      if ((differenceWidth || differenceHeight) && differenceWidth <= 4 && differenceHeight <= 4) {
        resizeAdjustments.push({
          id: cell.id,
          row: cell.row,
          column: cell.column,
          resultWidth: image.width,
          resultHeight: image.height,
          targetWidth,
          targetHeight,
          differenceWidth,
          differenceHeight
        });
      }
    });

    return {
      ok: true,
      rows: grid.rows,
      cols: grid.cols,
      width: columnWidths.reduce((total, width) => total + width, 0),
      height: rowHeights.reduce((total, height) => total + height, 0),
      columnWidths,
      rowHeights,
      requiresResizeConfirmation: resizeAdjustments.length > 0 && !allowMinorResize,
      resizeAdjustments,
      cells: cells.map((cell) => ({
        ...cell,
        x: columnOffsets[cell.column],
        y: rowOffsets[cell.row]
      })).sort((left, right) => left.row - right.row || left.column - right.column)
    };
  }

  function buildRefinementPrompt({ template, customText } = {}) {
    const templateId = String(template ?? "general").trim();
    const customPrompt = String(customText ?? "");
    if (templateId === "custom" && customPrompt.trim()) return customPrompt;
    const objective = Object.prototype.hasOwnProperty.call(REFINEMENT_OBJECTIVES, templateId)
      ? REFINEMENT_OBJECTIVES[templateId]
      : REFINEMENT_OBJECTIVES.general;
    return `${objective}\n${REFINEMENT_BOUNDARY}`;
  }

  function stitchFailure(code, reason, row = null, column = null) {
    return { ok: false, code, reason, row, column };
  }

  function positiveSafeInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  }

  function nonNegativeSafeInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : null;
  }

  function greatestCommonDivisor(left, right) {
    let a = left;
    let b = right;
    while (b !== 0) {
      const remainder = a % b;
      a = b;
      b = remainder;
    }
    return a;
  }

  function stitchPosition(row, column) {
    return `第 ${row + 1} 行第 ${column + 1} 列`;
  }

  function buildStitchLayout(tiles, { allowMinorResize = false } = {}) {
    if (!Array.isArray(tiles) || tiles.length === 0) {
      return stitchFailure("invalid_tiles", "没有可拼接的切片结果");
    }

    const normalizedTiles = [];
    let maxRow = -1;
    let maxColumn = -1;
    for (const tile of tiles) {
      const row = nonNegativeSafeInteger(tile?.row);
      const column = nonNegativeSafeInteger(tile?.column);
      if (row === null || column === null) {
        return stitchFailure("invalid_position", "切片记录缺少有效的行列位置", row, column);
      }
      if (row >= MAX_GRID_SIZE || column >= MAX_GRID_SIZE) {
        return stitchFailure("invalid_position", `${stitchPosition(row, column)}超出网格范围`, row, column);
      }

      const rect = tile?.rect;
      const x = nonNegativeSafeInteger(rect?.x);
      const y = nonNegativeSafeInteger(rect?.y);
      const sourceWidth = positiveSafeInteger(rect?.width);
      const sourceHeight = positiveSafeInteger(rect?.height);
      if (x === null || y === null || sourceWidth === null || sourceHeight === null) {
        return stitchFailure("invalid_source_rect", `${stitchPosition(row, column)}的源裁切矩形无效`, row, column);
      }

      const resultWidth = positiveSafeInteger(tile?.resultWidth);
      const resultHeight = positiveSafeInteger(tile?.resultHeight);
      if (resultWidth === null || resultHeight === null) {
        return stitchFailure("invalid_result_size", `${stitchPosition(row, column)}没有有效的回图尺寸`, row, column);
      }

      normalizedTiles.push({
        row,
        column,
        rect: { x, y, width: sourceWidth, height: sourceHeight },
        resultWidth,
        resultHeight,
      });
      maxRow = Math.max(maxRow, row);
      maxColumn = Math.max(maxColumn, column);
    }

    const rows = maxRow + 1;
    const columns = maxColumn + 1;
    if (!normalizeRefinementGrid(rows, columns)) {
      return stitchFailure("grid_too_large", `AI 精修拼接网格最多支持 ${MAX_REFINEMENT_CELLS} 块`);
    }

    const byPosition = new Map();
    for (const tile of normalizedTiles) {
      const key = `${tile.row},${tile.column}`;
      if (byPosition.has(key)) {
        return stitchFailure("duplicate_tile", `${stitchPosition(tile.row, tile.column)}出现重复结果`, tile.row, tile.column);
      }
      byPosition.set(key, tile);
    }

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        if (!byPosition.has(`${row},${column}`)) {
          return stitchFailure("missing_tile", `缺少${stitchPosition(row, column)}的回图`, row, column);
        }
      }
    }

    let sourceY = 0;
    for (let row = 0; row < rows; row += 1) {
      const firstInRow = byPosition.get(`${row},0`);
      const rowHeight = firstInRow.rect.height;
      if (firstInRow.rect.x !== 0 || firstInRow.rect.y !== sourceY) {
        return stitchFailure("invalid_source_grid", `${stitchPosition(row, 0)}的源裁切位置不能与网格对齐`, row, 0);
      }

      let sourceX = 0;
      for (let column = 0; column < columns; column += 1) {
        const tile = byPosition.get(`${row},${column}`);
        const above = row > 0 ? byPosition.get(`${row - 1},${column}`) : null;
        if (tile.rect.x !== sourceX || tile.rect.y !== sourceY || tile.rect.height !== rowHeight
          || (above && (tile.rect.x !== above.rect.x || tile.rect.width !== above.rect.width))) {
          return stitchFailure("invalid_source_grid", `${stitchPosition(row, column)}的源裁切边界不能组成连续网格`, row, column);
        }
        sourceX += tile.rect.width;
      }
      sourceY += rowHeight;
    }

    const reference = byPosition.get("0,0");
    const divisor = greatestCommonDivisor(reference.resultWidth, reference.rect.width);
    const scaleNumerator = reference.resultWidth / divisor;
    const scaleDenominator = reference.rect.width / divisor;
    const scale = scaleNumerator / scaleDenominator;
    const layoutTiles = [];
    const resizeAdjustments = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const tile = byPosition.get(`${row},${column}`);
        const position = stitchPosition(row, column);
        const leftNumerator = tile.rect.x * scaleNumerator;
        const topNumerator = tile.rect.y * scaleNumerator;
        const rightNumerator = (tile.rect.x + tile.rect.width) * scaleNumerator;
        const bottomNumerator = (tile.rect.y + tile.rect.height) * scaleNumerator;
        if (![leftNumerator, topNumerator, rightNumerator, bottomNumerator].every(Number.isSafeInteger)) {
          return stitchFailure("unaligned_layout", `${position}按统一比例放置后无法落在整数像素边界`, row, column);
        }
        const x = Math.round(leftNumerator / scaleDenominator);
        const y = Math.round(topNumerator / scaleDenominator);
        const right = Math.round(rightNumerator / scaleDenominator);
        const bottom = Math.round(bottomNumerator / scaleDenominator);
        const targetWidth = right - x;
        const targetHeight = bottom - y;
        if (targetWidth < 1 || targetHeight < 1) {
          return stitchFailure("unaligned_layout", `${position}按统一比例放置后尺寸小于 1 像素`, row, column);
        }
        const differenceWidth = Math.abs(tile.resultWidth - targetWidth);
        const differenceHeight = Math.abs(tile.resultHeight - targetHeight);
        if (differenceWidth > 4 || differenceHeight > 4) {
          return stitchFailure("incompatible_scale", `${position}的回图与目标网格尺寸差异超过 4px/边（${tile.resultWidth}×${tile.resultHeight} → ${targetWidth}×${targetHeight}），无法自动拼接`, row, column);
        }
        if (differenceWidth || differenceHeight) {
          resizeAdjustments.push({
            row,
            column,
            resultWidth: tile.resultWidth,
            resultHeight: tile.resultHeight,
            targetWidth,
            targetHeight,
            differenceWidth,
            differenceHeight
          });
        }

        layoutTiles.push({
          row,
          column,
          x,
          y,
          width: allowMinorResize ? targetWidth : tile.resultWidth,
          height: allowMinorResize ? targetHeight : tile.resultHeight,
        });
      }
    }

    const lastColumn = byPosition.get(`${rows - 1},${columns - 1}`);
    const widthNumerator = (lastColumn.rect.x + lastColumn.rect.width) * scaleNumerator;
    const heightNumerator = (lastColumn.rect.y + lastColumn.rect.height) * scaleNumerator;
    if (!Number.isSafeInteger(widthNumerator) || !Number.isSafeInteger(heightNumerator)) {
      return stitchFailure("unaligned_layout", "合成图边界无法落在整数像素位置");
    }
    const width = Math.round(widthNumerator / scaleDenominator);
    const height = Math.round(heightNumerator / scaleDenominator);

    if (resizeAdjustments.length && !allowMinorResize) {
      return {
        ...stitchFailure("minor_resize_confirmation_required", "部分回图与目标网格尺寸相差不超过 4px/边，轻微缩放前需要确认"),
        requiresResizeConfirmation: true,
        resizeAdjustments,
      };
    }

    return {
      ok: true,
      rows,
      columns,
      scale,
      width,
      height,
      tiles: layoutTiles,
    };
  }

  function normalizeDimension(value) {
    const dimension = Number(value);
    if (!Number.isInteger(dimension) || dimension < 1) throw new RangeError("图片尺寸必须是正整数");
    return dimension;
  }

  function buildSliceRects(width, height, rows, cols) {
    const grid = normalizeGrid(rows, cols);
    if (!grid) throw new RangeError(`网格行列必须是 1 到 ${MAX_GRID_SIZE} 的整数`);
    const imageWidth = normalizeDimension(width);
    const imageHeight = normalizeDimension(height);
    if (imageWidth < grid.cols || imageHeight < grid.rows) {
      throw new RangeError(`图片尺寸不足：width=${imageWidth}、height=${imageHeight} 必须分别不小于 cols=${grid.cols}、rows=${grid.rows}`);
    }

    const cellWidth = Math.floor(imageWidth / grid.cols);
    const cellHeight = Math.floor(imageHeight / grid.rows);
    const rects = [];
    for (let row = 0; row < grid.rows; row += 1) {
      const y = row * cellHeight;
      const bottom = row === grid.rows - 1 ? imageHeight : y + cellHeight;
      for (let column = 0; column < grid.cols; column += 1) {
        const x = column * cellWidth;
        const right = column === grid.cols - 1 ? imageWidth : x + cellWidth;
        rects.push({ row, column, x, y, width: right - x, height: bottom - y });
      }
    }
    return rects;
  }

  // 每格保留独立的原图归属区域 rect，上传的是更大的 crop。边缘向内平移，
  // 保证模型收到相同尺寸、相同比例的切片，避免边角格出现额外留白。
  function overlapCrop(rect, width, height, rows, cols, padding) {
    function axis(start, size, total, count) {
      const cell = Math.floor(total / count);
      const length = Math.min(total, cell + total % count + 2 * padding);
      const origin = Math.max(0, Math.min(total - length, start - Math.floor((length - size) / 2)));
      return [origin, length];
    }
    const [x, w] = axis(rect.x, rect.width, width, cols);
    const [y, h] = axis(rect.y, rect.height, height, rows);
    return { x, y, width: w, height: h };
  }

  function overlapPadding(width, height, rows, cols) {
    if (rows * cols <= 1) return 0;
    const step = Math.min(cols > 1 ? width / cols : Infinity, rows > 1 ? height / rows : Infinity);
    return Math.min(32, Math.floor(step / 12));
  }

  function buildOverlapLayout(tiles, batch, { allowMinorResize = false } = {}) {
    const { sourceWidth: w, sourceHeight: h, rows, cols, padding } = batch;
    if (!normalizeRefinementGrid(rows, cols) || tiles.length !== rows * cols
        || !Number.isInteger(padding) || padding < 1 || padding > overlapPadding(w, h, rows, cols)) {
      return stitchFailure("invalid_source_grid", "重叠切片数量或边距无效");
    }
    const ordered = [...tiles].sort((a,b) => a.row - b.row || a.column - b.column);
    const rects = buildSliceRects(w, h, rows, cols);
    const crops = rects.map(rect => overlapCrop(rect, w, h, rows, cols, padding));
    const ratios = [];
    for (const [i,tile] of ordered.entries()) {
      const rect = rects[i], crop = crops[i];
      if (tile.row !== rect.row || tile.column !== rect.column
          || ["x","y","width","height"].some(k => tile.rect?.[k] !== rect[k])
          || !positiveSafeInteger(tile.resultWidth) || !positiveSafeInteger(tile.resultHeight)) {
        return stitchFailure("invalid_source_grid", "切片位置或回图尺寸无效");
      }
      ratios.push(tile.resultWidth / crop.width, tile.resultHeight / crop.height);
    }
    // Use both axes of every tile so a single rounded corner cannot set the entire scale.
    ratios.sort((a,b) => a-b);
    const scale = (ratios[ordered.length - 1] + ratios[ordered.length]) / 2;
    const px = value => Math.round(value * scale);
    const width = px(w), height = px(h);
    const resizeAdjustments = [], places = [];
    for (const [i,tile] of ordered.entries()) {
      const { row, column, resultWidth, resultHeight } = tile;
      const rect = rects[i], crop = crops[i];
      const targetWidth = px(crop.width), targetHeight = px(crop.height);
      const delta = Math.max(Math.abs(resultWidth - targetWidth), Math.abs(resultHeight - targetHeight));
      if (delta > 4 || !targetWidth || !targetHeight) {
        return stitchFailure("incompatible_scale", stitchPosition(row,column) + "的回图比例不匹配，请检查该格是否被裁切或补边", row, column);
      }
      if (delta) resizeAdjustments.push({ row,column,resultWidth,resultHeight,targetWidth,targetHeight });
      const x = px(Math.max(0, rect.x - padding)), y = px(Math.max(0, rect.y - padding));
      const right = px(Math.min(w, rect.x + rect.width + padding));
      const bottom = px(Math.min(h, rect.y + rect.height + padding));
      if (right <= x || bottom <= y) return stitchFailure("unaligned_layout", "合成尺寸过小");
      // Shared boundaries are rounded only once in global coordinates.
      places.push({ row, column, x, y, width: right-x, height: bottom-y, crop,
        leftBand: column ? px(rect.x + padding) - x : 0,
        topBand: row ? px(rect.y + padding) - y : 0,
        rightBand: column + 1 < cols ? right - px(rect.x + rect.width - padding) : 0 });
    }
    if (resizeAdjustments.length && !allowMinorResize) {
      return { ...stitchFailure("minor_resize_confirmation_required", "重叠回图尺寸存在轻微偏差"), resizeAdjustments };
    }
    return { ok:true, width,height,scale,tiles:places };
  }

  // Row-major blending. Only read the two thin strips that already have neighbours.
  // At four-way intersections normalize by the weights already drawn, including alpha.
  function blendOverlapStrip(previous, current, place, offsetY) {
    const ramp = t => t * t * (3 - 2 * t);
    const { leftBand, rightBand, topBand, width } = place;
    const a = previous.data, b = current.data;
    for (let y = 0; y < current.height; y++) {
      const fy = y + offsetY < topBand ? ramp((y + offsetY + 0.5) / topBand) : 1;
      for (let x = 0; x < current.width; x++) {
        const fx = x < leftBand ? ramp((x + 0.5) / leftBand)
          : x >= width - rightBand ? ramp((width - x - 0.5) / rightBand) : 1;
        const weight = fx * fy;
        const prior = (1 - fy) + (x < leftBand ? fy * (1 - fx) : 0);
        const i = 4 * (y * current.width + x);
        const wa = prior * a[i + 3], wb = weight * b[i + 3];
        for (let k = i; k < i + 3; k++) b[k] = wa + wb ? (a[k]*wa + b[k]*wb)/(wa+wb) : 0;
        b[i+3] = (wa + wb)/(prior + weight);
      }
    }
  }

  function drawOverlapTile(ctx, image, place, scale) {
    const { x,y,width,height,crop,leftBand,topBand } = place;
    const top = topBand && ctx.getImageData(x,y,width,topBand);
    const left = leftBand && height > topBand && ctx.getImageData(x,y+topBand,leftBand,height-topBand);
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(x,y,width,height);
      ctx.clip();
      ctx.clearRect(x,y,width,height);
      const dx = Math.round(crop.x * scale), dy = Math.round(crop.y * scale);
      ctx.drawImage(image, dx, dy, Math.round((crop.x + crop.width) * scale) - dx,
        Math.round((crop.y + crop.height) * scale) - dy);
    } finally { ctx.restore(); }
    function blend(strip, dy) {
      if (!strip) return;
      const pixels = ctx.getImageData(x,y+dy,strip.width,strip.height);
      blendOverlapStrip(strip,pixels,place,dy);
      ctx.putImageData(pixels,x,y+dy);
    }
    blend(top,0);
    blend(left,topBand);
  }

  function resolveOutputMime(mime) {
    const normalized = String(mime ?? "").trim().toLowerCase().split(";", 1)[0];
    return OUTPUT_MIMES.has(normalized) ? normalized : "image/png";
  }

  function resolveOutputExtension(mime) {
    const normalized = resolveOutputMime(mime);
    return normalized === "image/jpeg" ? "jpg" : normalized.slice("image/".length);
  }

  // 与 zipExportPolicy 共用同一份文件名清洗规则（原先两份实现对 fallback 的处理不一致）。
  const { sanitizeFilename } = globalThis.__jsbPolicyUtils || {};
  if (typeof sanitizeFilename !== "function") throw new Error("policyUtils.js 未加载：slicePolicy 依赖共享工具层");

  function baseName(value) {
    const raw = String(value ?? "");
    const separator = Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\"));
    const extension = raw.lastIndexOf(".");
    return extension > separator ? raw.slice(0, extension) : raw;
  }

  function buildSliceFileNames(originalName, rects, mime) {
    const base = sanitizeFilename(baseName(originalName));
    const extension = resolveOutputExtension(mime);
    return (Array.isArray(rects) ? rects : []).map((rect, index) => {
      const row = Number.isInteger(Number(rect?.row)) ? Number(rect.row) + 1 : index + 1;
      const column = Number.isInteger(Number(rect?.column)) ? Number(rect.column) + 1 : 1;
      return `${base}-${String(row).padStart(2, "0")}-${String(column).padStart(2, "0")}.${extension}`;
    });
  }

  function normalizeOutputOptions(options) {
    const source = options && typeof options === "object" ? options : {};
    const exportZip = source.exportZip !== false;
    const createNodes = source.createNodes !== false;
    return { exportZip, createNodes, enabled: exportZip || createNodes };
  }

  const api = {
    MAX_GRID_SIZE,
    normalizeGrid,
    normalizeRefinementGrid,
    planManualCompose,
    buildRefinementPrompt,
    buildStitchLayout,
    overlapPadding, overlapCrop, buildOverlapLayout, blendOverlapStrip, drawOverlapTile,
    buildSliceRects,
    resolveOutputMime,
    resolveOutputExtension,
    buildSliceFileNames,
    normalizeOutputOptions,
  };
  global.__jsbSlicePolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
