const DEFAULT_MAX_OUTPUT_PIXELS = 16_000_000;
const DEFAULT_MAX_WORKING_BYTES = 256 * 1024 * 1024;

function requirePositiveSafeInteger(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${label} 必须是正安全整数。`);
}

function readPixels(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError(`${label}像素对象无效。`);
  const { width, height, data } = value;
  requirePositiveSafeInteger(width, `${label}宽度`);
  requirePositiveSafeInteger(height, `${label}高度`);
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)
    || BigInt(data.length) !== BigInt(width) * BigInt(height) * 4n) {
    throw new RangeError(`${label} RGBA 字节数与尺寸不匹配。`);
  }
  return { width, height, data };
}

function readRect(rect, sourceWidth, sourceHeight) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) throw new TypeError("候选图位置无效。");
  const { x, y, width, height } = rect;
  for (const [value, label] of [[x, "x"], [y, "y"], [width, "width"], [height, "height"]]) {
    if (!Number.isSafeInteger(value)) throw new TypeError(`候选图位置 ${label} 必须是安全整数。`);
  }
  if (x < 0 || y < 0 || width < 1 || height < 1 || x + width > sourceWidth || y + height > sourceHeight) {
    throw new RangeError("候选图位置必须在源图范围内。");
  }
  return { x, y, width, height };
}

export function composeMaskedCandidatePixels({
  source,
  candidate,
  candidateRect,
  mask,
  maxOutputPixels = DEFAULT_MAX_OUTPUT_PIXELS,
  maxWorkingBytes = DEFAULT_MAX_WORKING_BYTES
} = {}) {
  const original = readPixels(source, "源图");
  const replacement = readPixels(candidate, "候选图");
  requirePositiveSafeInteger(maxOutputPixels, "最大输出像素数");
  requirePositiveSafeInteger(maxWorkingBytes, "最大工作内存");
  const rect = readRect(candidateRect, original.width, original.height);

  if (replacement.width !== rect.width || replacement.height !== rect.height) {
    throw new RangeError("候选图尺寸必须与选区预览尺寸完全一致，不自动缩放。");
  }
  const pixelCountBig = BigInt(original.width) * BigInt(original.height);
  if (pixelCountBig > BigInt(maxOutputPixels)) throw new RangeError(`输出像素数超过限制 ${maxOutputPixels}。`);
  if (!(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray)
    || BigInt(mask.length) !== pixelCountBig) {
    throw new RangeError("选区掩码长度必须与源图像素数一致。");
  }

  const outputBytes = pixelCountBig * 4n;
  const estimatedPeakBytes = outputBytes + BigInt(original.data.byteLength)
    + BigInt(replacement.data.byteLength) + BigInt(mask.byteLength);
  if (estimatedPeakBytes > BigInt(maxWorkingBytes)) {
    throw new RangeError(`预计工作内存超过限制 ${maxWorkingBytes} 字节。`);
  }

  const output = new Uint8ClampedArray(original.data);
  for (let y = 0; y < rect.height; y += 1) {
    for (let x = 0; x < rect.width; x += 1) {
      const sourceX = rect.x + x;
      const sourceY = rect.y + y;
      const sourcePixel = sourceY * original.width + sourceX;
      const selectionAlpha = mask[sourcePixel] / 255;
      if (selectionAlpha === 0) continue;

      const sourceOffset = sourcePixel * 4;
      const candidateOffset = (y * rect.width + x) * 4;
      const candidateAlpha = replacement.data[candidateOffset + 3] / 255;
      const foregroundAlpha = selectionAlpha * candidateAlpha;
      if (foregroundAlpha === 0) continue;

      const backgroundAlpha = original.data[sourceOffset + 3] / 255;
      const outputAlpha = foregroundAlpha + backgroundAlpha * (1 - foregroundAlpha);
      if (outputAlpha === 0) {
        output.fill(0, sourceOffset, sourceOffset + 4);
        continue;
      }

      for (let channel = 0; channel < 3; channel += 1) {
        const foreground = replacement.data[candidateOffset + channel] * foregroundAlpha;
        const background = original.data[sourceOffset + channel] * backgroundAlpha * (1 - foregroundAlpha);
        output[sourceOffset + channel] = (foreground + background) / outputAlpha;
      }
      output[sourceOffset + 3] = outputAlpha * 255;
    }
  }

  return {
    width: original.width,
    height: original.height,
    data: output,
    estimatedPeakBytes: Number(estimatedPeakBytes)
  };
}
