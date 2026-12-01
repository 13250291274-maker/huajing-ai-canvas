function validateBlob(blob) {
  if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.size < 1
    || typeof blob.type !== "string" || !/^image\//i.test(blob.type)) {
    throw new TypeError("请选择可读取的图片文件。");
  }
}

function validateRect(rect) {
  if (!rect || typeof rect !== "object" || Array.isArray(rect)) throw new TypeError("切片坐标无效。");
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1) {
    throw new RangeError("切片坐标必须是有效像素范围。");
  }
}

function dimension(bitmap) {
  const width = Number(bitmap?.width);
  const height = Number(bitmap?.height);
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error("图片像素尺寸无法读取。");
  }
  return { width, height };
}

function canvasToBlob(canvas) {
  if (typeof canvas.convertToBlob === "function") return canvas.convertToBlob({ type: "image/png" });
  if (typeof canvas.toBlob !== "function") throw new Error("当前环境不支持输出切片图片。");
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("切片图片编码失败。")), "image/png");
    } catch (error) {
      reject(error);
    }
  });
}

export async function readImageDimensions(blob, { createImageBitmap = globalThis.createImageBitmap } = {}) {
  validateBlob(blob);
  if (typeof createImageBitmap !== "function") throw new Error("当前环境不支持读取图片尺寸。");
  const bitmap = await createImageBitmap(blob);
  try {
    return dimension(bitmap);
  } finally {
    try { bitmap.close?.(); } catch {}
  }
}

export function createImageTileCropper({
  createImageBitmap = globalThis.createImageBitmap,
  OffscreenCanvasClass = globalThis.OffscreenCanvas,
  document = globalThis.document
} = {}) {
  if (typeof createImageBitmap !== "function") throw new Error("当前环境不支持读取切片图片。");

  return async function cropTile(blob, rect) {
    validateBlob(blob);
    validateRect(rect);
    const bitmap = await createImageBitmap(blob);
    let canvas = null;
    try {
      const { width, height } = dimension(bitmap);
      if (rect.x + rect.width > width || rect.y + rect.height > height) {
        throw new RangeError("切片坐标超出原图范围。");
      }
      canvas = typeof OffscreenCanvasClass === "function"
        ? new OffscreenCanvasClass(rect.width, rect.height)
        : document?.createElement?.("canvas");
      if (!canvas) throw new Error("当前环境无法创建切片画布。");
      canvas.width = rect.width;
      canvas.height = rect.height;
      const context = canvas.getContext("2d");
      if (!context || typeof context.drawImage !== "function") throw new Error("当前环境无法裁切图片。");
      context.drawImage(bitmap, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
      const cropped = await canvasToBlob(canvas);
      if (!(typeof Blob !== "undefined" && cropped instanceof Blob) || cropped.size < 1 || cropped.type !== "image/png") {
        throw new Error("切片图片编码结果无效。");
      }
      return cropped;
    } finally {
      try { bitmap.close?.(); } catch {}
      if (canvas) {
        try { canvas.width = 0; canvas.height = 0; } catch {}
      }
    }
  };
}
