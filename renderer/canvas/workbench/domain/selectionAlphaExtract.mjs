function assertPositiveInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label}必须是大于 0 的整数。`);
  }
  return value;
}

function assertSelectionRect(rect, sourceWidth, sourceHeight) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) {
    throw new TypeError("选区矩形无效。");
  }
  const { x, y, width, height } = rect;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)
    || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
    || x < 0 || y < 0 || width < 1 || height < 1
    || x + width > sourceWidth || y + height > sourceHeight) {
    throw new RangeError("选区矩形超出源图像素边界。");
  }
  return { x, y, width, height };
}

export function extractStraightAlphaSelection({
  sourceRgba,
  sourceWidth,
  sourceHeight,
  selectionRect,
  alphaMask
} = {}) {
  assertPositiveInt(sourceWidth, "源图宽度");
  assertPositiveInt(sourceHeight, "源图高度");
  const rect = assertSelectionRect(selectionRect, sourceWidth, sourceHeight);

  const totalSourcePixels = sourceWidth * sourceHeight;
  if (!sourceRgba || sourceRgba.length !== totalSourcePixels * 4) {
    throw new TypeError("源图 RGBA 缓冲区长度不匹配。");
  }
  if (!alphaMask || alphaMask.length !== totalSourcePixels) {
    throw new TypeError("选区 Alpha 掩码缓冲区长度不匹配。");
  }

  const outRgba = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let row = 0; row < rect.height; row += 1) {
    const srcRow = rect.y + row;
    for (let col = 0; col < rect.width; col += 1) {
      const srcCol = rect.x + col;
      const maskAlpha = alphaMask[srcRow * sourceWidth + srcCol];
      const outOffset = (row * rect.width + col) * 4;
      if (maskAlpha <= 0) {
        outRgba[outOffset] = 0;
        outRgba[outOffset + 1] = 0;
        outRgba[outOffset + 2] = 0;
        outRgba[outOffset + 3] = 0;
        continue;
      }
      const srcOffset = (srcRow * sourceWidth + srcCol) * 4;
      // Preserve Straight Alpha RGB directly without premultiplication to prevent dark haloing.
      outRgba[outOffset] = sourceRgba[srcOffset];
      outRgba[outOffset + 1] = sourceRgba[srcOffset + 1];
      outRgba[outOffset + 2] = sourceRgba[srcOffset + 2];
      const srcAlpha = sourceRgba[srcOffset + 3];
      outRgba[outOffset + 3] = Math.min(srcAlpha, maskAlpha);
    }
  }

  return {
    width: rect.width,
    height: rect.height,
    placement: {
      left: rect.x,
      top: rect.y,
      width: rect.width,
      height: rect.height,
      docWidth: sourceWidth,
      docHeight: sourceHeight
    },
    rgba: outRgba
  };
}
