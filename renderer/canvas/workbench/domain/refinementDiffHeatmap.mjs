export const DEFAULT_MAX_DIFF_EDGE = 2048;
export const DEFAULT_DIFF_THRESHOLD = 16;
export const MAX_DIFF_PIXELS = DEFAULT_MAX_DIFF_EDGE * DEFAULT_MAX_DIFF_EDGE;

function assertPositiveInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label}必须是大于 0 的整数。`);
  }
  return value;
}

function assertRgbaBuffer(buffer, expectedLength, label) {
  if (!buffer || typeof buffer.length !== "number" || buffer.length !== expectedLength) {
    throw new TypeError(`${label}像素缓冲区尺寸不匹配。`);
  }
}

export function computeScaledDimensions(width, height, maxEdge = DEFAULT_MAX_DIFF_EDGE) {
  assertPositiveInt(width, "原图宽度");
  assertPositiveInt(height, "原图高度");
  assertPositiveInt(maxEdge, "最大边长");
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width, height, scaleX: 1, scaleY: 1 };
  }
  const ratio = maxEdge / longest;
  const scaledWidth = Math.max(1, Math.round(width * ratio));
  const scaledHeight = Math.max(1, Math.round(height * ratio));
  return {
    width: scaledWidth,
    height: scaledHeight,
    scaleX: scaledWidth / width,
    scaleY: scaledHeight / height
  };
}

function heatColor(intensity) {
  const clamped = Math.max(0, Math.min(1, intensity));
  if (clamped < 0.5) {
    const t = clamped * 2;
    return [Math.round(48 + t * 207), Math.round(215 - t * 20), Math.round(90 - t * 65)];
  }
  const t = (clamped - 0.5) * 2;
  return [255, Math.round(195 - t * 145), Math.round(25 + t * 10)];
}

export function computePixelDiffHeatmap({
  sourceRgba,
  composedRgba,
  width,
  height,
  threshold = DEFAULT_DIFF_THRESHOLD,
  tiles = [],
  scaleX = 1,
  scaleY = 1
} = {}) {
  assertPositiveInt(width, "热力图宽度");
  assertPositiveInt(height, "热力图高度");
  const totalPixels = width * height;
  if (totalPixels > MAX_DIFF_PIXELS) {
    throw new RangeError(`热力图像素总数 ${totalPixels} 超过上限 ${MAX_DIFF_PIXELS}。`);
  }
  const numericThreshold = Number(threshold);
  if (!Number.isFinite(numericThreshold) || numericThreshold < 0 || numericThreshold > 255) {
    throw new RangeError("热力图差异阈值必须在 0 到 255 之间。");
  }
  const expectedLength = totalPixels * 4;
  assertRgbaBuffer(sourceRgba, expectedLength, "源图");
  assertRgbaBuffer(composedRgba, expectedLength, "合成图");

  const heatmapRgba = new Uint8ClampedArray(expectedLength);
  const diffValues = new Float32Array(totalPixels);
  let hotPixelCount = 0;
  let totalDiff = 0;
  let globalMaxDiff = 0;

  for (let index = 0; index < totalPixels; index += 1) {
    const offset = index * 4;
    const dR = Math.abs(composedRgba[offset] - sourceRgba[offset]);
    const dG = Math.abs(composedRgba[offset + 1] - sourceRgba[offset + 1]);
    const dB = Math.abs(composedRgba[offset + 2] - sourceRgba[offset + 2]);
    const dA = Math.abs(composedRgba[offset + 3] - sourceRgba[offset + 3]);
    const weighted = Math.max(0.299 * dR + 0.587 * dG + 0.114 * dB, dA);
    diffValues[index] = weighted;
    totalDiff += weighted;
    if (weighted > globalMaxDiff) globalMaxDiff = weighted;

    if (weighted > numericThreshold) {
      hotPixelCount += 1;
      const denom = Math.max(1, 255 - numericThreshold);
      const norm = Math.min(1, (weighted - numericThreshold) / denom);
      const boosted = Math.pow(norm, 0.65);
      const [r, g, b] = heatColor(boosted);
      heatmapRgba[offset] = r;
      heatmapRgba[offset + 1] = g;
      heatmapRgba[offset + 2] = b;
      heatmapRgba[offset + 3] = Math.round(96 + boosted * 134);
    }
  }

  const tileDiffStats = [];
  if (Array.isArray(tiles)) {
    for (const tile of tiles) {
      if (!tile || typeof tile.tileId !== "string" || tile.tileId.startsWith("original-") || !tile.coreRect) continue;
      const x0 = Math.max(0, Math.floor(tile.coreRect.x * scaleX));
      const y0 = Math.max(0, Math.floor(tile.coreRect.y * scaleY));
      const x1 = Math.min(width, Math.ceil((tile.coreRect.x + tile.coreRect.width) * scaleX));
      const y1 = Math.min(height, Math.ceil((tile.coreRect.y + tile.coreRect.height) * scaleY));
      if (x1 <= x0 || y1 <= y0) continue;

      let sum = 0;
      let max = 0;
      let hot = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x += 1) {
          const val = diffValues[rowOffset + x];
          sum += val;
          if (val > max) max = val;
          if (val > numericThreshold) hot += 1;
          count += 1;
        }
      }
      tileDiffStats.push({
        tileId: tile.tileId,
        pixelCount: count,
        meanDiff: count > 0 ? Number((sum / count).toFixed(2)) : 0,
        maxDiff: Number(max.toFixed(2)),
        hotPixelRatio: count > 0 ? Number((hot / count).toFixed(4)) : 0
      });
    }
  }
  tileDiffStats.sort((a, b) => (b.hotPixelRatio - a.hotPixelRatio) || (b.maxDiff - a.maxDiff));

  return {
    heatmapRgba,
    width,
    height,
    threshold: numericThreshold,
    hotPixelCount,
    hotPixelRatio: totalPixels > 0 ? Number((hotPixelCount / totalPixels).toFixed(4)) : 0,
    meanDiff: totalPixels > 0 ? Number((totalDiff / totalPixels).toFixed(2)) : 0,
    maxDiff: Number(globalMaxDiff.toFixed(2)),
    tileDiffStats
  };
}
