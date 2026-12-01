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

function readRect(rect, sourceWidth, sourceHeight, label) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) {
    throw new TypeError(`${label} 必须是矩形对象。`);
  }

  const { x, y, width, height } = rect;
  for (const [value, name] of [[x, "x"], [y, "y"], [width, "width"], [height, "height"]]) {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`${label}.${name} 必须是安全整数。`);
    }
  }
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > sourceWidth || y + height > sourceHeight) {
    throw new RangeError(`${label} 必须是源图范围内的正尺寸矩形。`);
  }

  return { x, y, width, height };
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width
    && b.x < a.x + a.width
    && a.y < b.y + b.height
    && b.y < a.y + a.height;
}

function validatePixelData(pixels, width, height, label) {
  if (!pixels || typeof pixels !== "object") {
    throw new TypeError(`${label} 必须提供像素对象。`);
  }
  if (pixels.width !== width || pixels.height !== height) {
    throw new RangeError(`${label}像素尺寸必须与对应矩形完全一致。`);
  }

  const data = pixels.data;
  const isByteView = data instanceof Uint8Array || data instanceof Uint8ClampedArray;
  if ((!isByteView && !Array.isArray(data)) || data.length !== width * height * 4) {
    throw new RangeError(`${label}像素数据长度与尺寸不匹配。`);
  }
  return data;
}

function axisWeight(position, coreStart, coreLength, featherWidth) {
  if (position < coreStart) {
    const distance = coreStart - position - 0.5;
    return Math.max(0, 1 - distance / featherWidth);
  }

  const coreEnd = coreStart + coreLength;
  if (position >= coreEnd) {
    const distance = position - coreEnd + 0.5;
    return Math.max(0, 1 - distance / featherWidth);
  }
  return 1;
}

function copyCorePixels(output, sourceWidth, coreRect, data) {
  for (let y = 0; y < coreRect.height; y += 1) {
    const sourceRow = y * coreRect.width * 4;
    const outputRow = ((coreRect.y + y) * sourceWidth + coreRect.x) * 4;
    for (let x = 0; x < coreRect.width; x += 1) {
      const sourceOffset = sourceRow + x * 4;
      const outputOffset = outputRow + x * 4;
      output[outputOffset] = data[sourceOffset];
      output[outputOffset + 1] = data[sourceOffset + 1];
      output[outputOffset + 2] = data[sourceOffset + 2];
      output[outputOffset + 3] = data[sourceOffset + 3];
    }
  }
}

function accumulateContextPixels(sums, sourceWidth, coreRect, expandedRect, data, featherWidth) {
  for (let y = 0; y < expandedRect.height; y += 1) {
    const sourceY = expandedRect.y + y;
    const yWeight = axisWeight(sourceY, coreRect.y, coreRect.height, featherWidth);
    if (yWeight === 0) continue;

    for (let x = 0; x < expandedRect.width; x += 1) {
      const sourceX = expandedRect.x + x;
      const weight = yWeight * axisWeight(sourceX, coreRect.x, coreRect.width, featherWidth);
      if (weight === 0) continue;

      const sourceOffset = (y * expandedRect.width + x) * 4;
      const pixelIndex = sourceY * sourceWidth + sourceX;
      const sumOffset = pixelIndex * 5;
      const alpha = data[sourceOffset + 3] / 255;

      sums[sumOffset] += data[sourceOffset] * alpha * weight;
      sums[sumOffset + 1] += data[sourceOffset + 1] * alpha * weight;
      sums[sumOffset + 2] += data[sourceOffset + 2] * alpha * weight;
      sums[sumOffset + 3] += data[sourceOffset + 3] * weight;
      sums[sumOffset + 4] += weight;
    }
  }
}

function finishContextPixels(output, sums) {
  for (let pixelIndex = 0; pixelIndex < output.length / 4; pixelIndex += 1) {
    const sumOffset = pixelIndex * 5;
    const sumAlpha = sums[sumOffset + 3];
    const sumWeight = sums[sumOffset + 4];
    const outputOffset = pixelIndex * 4;

    if (sumAlpha === 0 || sumWeight === 0) {
      output[outputOffset] = 0;
      output[outputOffset + 1] = 0;
      output[outputOffset + 2] = 0;
      output[outputOffset + 3] = 0;
      continue;
    }

    output[outputOffset] = sums[sumOffset] * 255 / sumAlpha;
    output[outputOffset + 1] = sums[sumOffset + 1] * 255 / sumAlpha;
    output[outputOffset + 2] = sums[sumOffset + 2] * 255 / sumAlpha;
    output[outputOffset + 3] = sumAlpha / sumWeight;
  }
}

export async function composeRgbaTiles(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("参数必须是对象。");
  }

  const {
    sourceWidth,
    sourceHeight,
    tiles,
    mode = "strict",
    featherWidth = 0,
    maxOutputPixels = 16_000_000,
    maxWorkingBytes = 256 * 1024 * 1024,
    loadTilePixels
  } = options;

  requirePositiveSafeInteger(sourceWidth, "源图宽度");
  requirePositiveSafeInteger(sourceHeight, "源图高度");
  requirePositiveSafeInteger(maxOutputPixels, "最大输出像素数");
  requirePositiveSafeInteger(maxWorkingBytes, "最大工作内存");
  requireIntegerRange(featherWidth, 0, 4096, "featherWidth");
  if (mode !== "strict" && mode !== "context") {
    throw new TypeError("mode 必须是 strict 或 context。");
  }
  if (mode === "context" && featherWidth === 0) {
    throw new RangeError("context 模式的 featherWidth 必须大于 0。");
  }
  if (!Array.isArray(tiles) || tiles.length < 1 || tiles.length > 16) {
    throw new RangeError("瓦片数量必须在 1 到 16 格之间。");
  }
  if (loadTilePixels !== undefined && typeof loadTilePixels !== "function") {
    throw new TypeError("loadTilePixels 必须是函数。");
  }

  const pixelCountBigInt = BigInt(sourceWidth) * BigInt(sourceHeight);
  if (pixelCountBigInt > BigInt(maxOutputPixels)) {
    throw new RangeError(`输出像素数超过限制 ${maxOutputPixels}。`);
  }
  const pixelCount = Number(pixelCountBigInt);
  const outputBytes = pixelCount * 4;
  const preparedTiles = [];
  let coveredPixels = 0;
  let maxTileBytes = 0;
  let hasExpandedOverlap = false;

  for (const tile of tiles) {
    if (!tile || typeof tile !== "object" || Array.isArray(tile)) {
      throw new TypeError("每个瓦片必须是对象。");
    }
    const coreRect = readRect(tile.coreRect, sourceWidth, sourceHeight, "coreRect");
    const expandedRect = readRect(tile.expandedRect, sourceWidth, sourceHeight, "expandedRect");
    if (expandedRect.x > coreRect.x
      || expandedRect.y > coreRect.y
      || expandedRect.x + expandedRect.width < coreRect.x + coreRect.width
      || expandedRect.y + expandedRect.height < coreRect.y + coreRect.height) {
      throw new RangeError("expandedRect 必须完整包含 coreRect。");
    }

    for (const previous of preparedTiles) {
      if (rectsOverlap(coreRect, previous.coreRect)) {
        throw new RangeError("核心格坐标不能重叠。");
      }
      if (rectsOverlap(expandedRect, previous.expandedRect)) {
        hasExpandedOverlap = true;
      }
    }

    coveredPixels += coreRect.width * coreRect.height;
    const imageRect = mode === "context" ? expandedRect : coreRect;
    maxTileBytes = Math.max(maxTileBytes, imageRect.width * imageRect.height * 4);
    preparedTiles.push({ tile, coreRect, expandedRect });
  }

  if (coveredPixels !== pixelCount) {
    throw new RangeError("核心格必须完整覆盖源图。");
  }
  if (mode === "context" && !hasExpandedOverlap) {
    throw new RangeError("context 模式要求至少两个 expandedRect 存在面积重叠。");
  }

  const fusionMapBytes = mode === "context" ? pixelCount * 5 * Float32Array.BYTES_PER_ELEMENT : 0;
  const estimatedPeakBytes = outputBytes + fusionMapBytes + maxTileBytes;
  if (estimatedPeakBytes > maxWorkingBytes) {
    throw new RangeError(`预计工作内存 ${estimatedPeakBytes} 字节超过限制 ${maxWorkingBytes} 字节。`);
  }

  const output = new Uint8ClampedArray(outputBytes);
  const sums = mode === "context" ? new Float32Array(pixelCount * 5) : null;

  for (const { tile, coreRect, expandedRect } of preparedTiles) {
    let pixels;
    let data;
    try {
      pixels = loadTilePixels ? await loadTilePixels(tile) : tile.rgba;
      const expectedRect = mode === "context" ? expandedRect : coreRect;
      data = validatePixelData(pixels, expectedRect.width, expectedRect.height, "瓦片");

      if (mode === "context") {
        accumulateContextPixels(sums, sourceWidth, coreRect, expandedRect, data, featherWidth);
      } else {
        copyCorePixels(output, sourceWidth, coreRect, data);
      }
    } finally {
      data = null;
      pixels = null;
    }
  }

  if (mode === "context") {
    finishContextPixels(output, sums);
  }

  return { width: sourceWidth, height: sourceHeight, data: output, mode, estimatedPeakBytes };
}
