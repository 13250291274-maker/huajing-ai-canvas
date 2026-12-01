function requirePositiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${label} 必须是安全整数。`);
  }
  if (value < 1) {
    throw new RangeError(`${label} 必须是正整数。`);
  }
}

function requireIntegerRange(value, minimum, maximum, label) {
  if (!Number.isInteger(value)) {
    throw new TypeError(`${label} 必须是整数。`);
  }
  if (value < minimum || value > maximum) {
    throw new RangeError(`${label} 必须在 ${minimum} 到 ${maximum} 之间。`);
  }
}

function boundary(index, size, divisions) {
  return Number((BigInt(index) * BigInt(size)) / BigInt(divisions));
}

export function buildRefinementGeometry(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("参数必须是对象。");
  }

  const {
    sourceWidth,
    sourceHeight,
    rows = 2,
    cols = 2,
    overlap = 0
  } = options;

  requirePositiveSafeInteger(sourceWidth, "源图宽度");
  requirePositiveSafeInteger(sourceHeight, "源图高度");
  requireIntegerRange(rows, 1, 10, "行数");
  requireIntegerRange(cols, 1, 10, "列数");
  requireIntegerRange(overlap, 0, 4096, "重叠像素");

  if (rows * cols > 16) {
    throw new RangeError("切片总数不能超过 16 格。");
  }
  if (sourceWidth < cols || sourceHeight < rows) {
    throw new RangeError("网格必须确保每个核心格至少包含 1 个像素。");
  }

  const tiles = [];
  for (let row = 0; row < rows; row += 1) {
    const top = boundary(row, sourceHeight, rows);
    const bottom = boundary(row + 1, sourceHeight, rows);
    const expandedTop = top - Math.min(top, overlap);
    const expandedBottom = bottom + Math.min(sourceHeight - bottom, overlap);

    for (let column = 0; column < cols; column += 1) {
      const left = boundary(column, sourceWidth, cols);
      const right = boundary(column + 1, sourceWidth, cols);
      const expandedLeft = left - Math.min(left, overlap);
      const expandedRight = right + Math.min(sourceWidth - right, overlap);

      tiles.push({
        tileId: `r${row + 1}c${column + 1}`,
        row,
        column,
        coreRect: {
          x: left,
          y: top,
          width: right - left,
          height: bottom - top
        },
        expandedRect: {
          x: expandedLeft,
          y: expandedTop,
          width: expandedRight - expandedLeft,
          height: expandedBottom - expandedTop
        },
        contentRect: {
          x: left - expandedLeft,
          y: top - expandedTop,
          width: right - left,
          height: bottom - top
        }
      });
    }
  }

  return { sourceWidth, sourceHeight, rows, cols, overlap, tiles };
}
