const MAX_DIMENSION = 16_384;
const MAX_PIXELS = 16_777_216;

function pixelCount(width, height) {
  if (!Number.isSafeInteger(width) || width < 1 || width > MAX_DIMENSION
    || !Number.isSafeInteger(height) || height < 1 || height > MAX_DIMENSION) {
    throw new RangeError("选区图片尺寸无效。");
  }
  const count = BigInt(width) * BigInt(height);
  if (count > BigInt(MAX_PIXELS)) throw new RangeError("选区图片像素超过限制。");
  return Number(count);
}

export function alphaMaskToRgba(mask, width, height) {
  const count = pixelCount(width, height);
  if (!(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray) || mask.length !== count) {
    throw new RangeError("选区掩码长度与图片尺寸不匹配。");
  }
  const rgba = new Uint8ClampedArray(count * 4);
  for (let pixel = 0; pixel < count; pixel += 1) {
    const offset = pixel * 4;
    rgba[offset] = 255;
    rgba[offset + 1] = 255;
    rgba[offset + 2] = 255;
    rgba[offset + 3] = mask[pixel];
  }
  return rgba;
}

export function rgbaToAlphaMask(rgba, width, height) {
  const count = pixelCount(width, height);
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.length !== count * 4) {
    throw new RangeError("选区图片像素长度与尺寸不匹配。");
  }
  const mask = new Uint8Array(count);
  for (let pixel = 0; pixel < count; pixel += 1) mask[pixel] = rgba[pixel * 4 + 3];
  return mask;
}

function canvasFor(width, height, OffscreenCanvasClass, document) {
  if (typeof OffscreenCanvasClass === "function") return new OffscreenCanvasClass(width, height);
  const canvas = document?.createElement?.("canvas");
  if (!canvas) throw new Error("当前环境无法创建选区掩码画布。");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encodeCanvas(canvas) {
  if (typeof canvas.convertToBlob === "function") return canvas.convertToBlob({ type: "image/png" });
  if (typeof canvas.toBlob !== "function") throw new Error("当前环境无法保存选区掩码 PNG。");
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("选区掩码 PNG 编码失败。")), "image/png");
    } catch (error) {
      reject(error);
    }
  });
}

export async function encodeSelectionMaskPng(mask, width, height, {
  OffscreenCanvasClass = globalThis.OffscreenCanvas,
  document = globalThis.document
} = {}) {
  const rgba = alphaMaskToRgba(mask, width, height);
  const canvas = canvasFor(width, height, OffscreenCanvasClass, document);
  try {
    const context = canvas.getContext?.("2d", { willReadFrequently: true });
    if (!context?.putImageData) throw new Error("当前环境无法写入选区掩码像素。");
    const imageData = typeof context.createImageData === "function"
      ? context.createImageData(width, height)
      : new ImageData(width, height);
    imageData.data.set(rgba);
    context.putImageData(imageData, 0, 0);
    const blob = await encodeCanvas(canvas);
    if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1) {
      throw new Error("选区掩码 PNG 编码结果无效。");
    }
    return blob;
  } finally {
    try { canvas.width = 0; canvas.height = 0; } catch {}
  }
}

export async function decodeSelectionMaskPng(blob, width, height, {
  createImageBitmap = globalThis.createImageBitmap,
  OffscreenCanvasClass = globalThis.OffscreenCanvas,
  document = globalThis.document
} = {}) {
  const count = pixelCount(width, height);
  if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1) {
    throw new TypeError("已保存的选区掩码 PNG 无效。");
  }
  if (typeof createImageBitmap !== "function") throw new Error("当前环境无法读取选区掩码 PNG。");
  const bitmap = await createImageBitmap(blob);
  const canvas = canvasFor(width, height, OffscreenCanvasClass, document);
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new RangeError("选区掩码尺寸与源图不一致。");
    const context = canvas.getContext?.("2d", { willReadFrequently: true });
    if (!context?.drawImage || !context?.getImageData) throw new Error("当前环境无法读取选区掩码像素。");
    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, width, height);
    const mask = rgbaToAlphaMask(imageData.data, width, height);
    if (mask.length !== count) throw new Error("选区掩码读取长度无效。");
    return mask;
  } finally {
    try { bitmap.close?.(); } catch {}
    try { canvas.width = 0; canvas.height = 0; } catch {}
  }
}

export async function decodeRgbaPng(blob, width, height, {
  createImageBitmap = globalThis.createImageBitmap,
  OffscreenCanvasClass = globalThis.OffscreenCanvas,
  document = globalThis.document
} = {}) {
  pixelCount(width, height);
  if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1) {
    throw new TypeError("合成 PNG 图片无效。");
  }
  if (typeof createImageBitmap !== "function") throw new Error("当前环境无法读取合成 PNG 图片。");
  const bitmap = await createImageBitmap(blob);
  const canvas = canvasFor(width, height, OffscreenCanvasClass, document);
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new RangeError("合成 PNG 尺寸与源图不一致。");
    const context = canvas.getContext?.("2d", { willReadFrequently: true });
    if (!context?.drawImage || !context?.getImageData) throw new Error("当前环境无法读取合成 PNG 像素。");
    context.drawImage(bitmap, 0, 0);
    const imageData = context.getImageData(0, 0, width, height);
    if (!(imageData.data instanceof Uint8ClampedArray) || imageData.data.length !== width * height * 4) {
      throw new Error("合成 PNG 像素长度无效。");
    }
    return { width, height, data: new Uint8ClampedArray(imageData.data) };
  } finally {
    try { bitmap.close?.(); } catch {}
    try { canvas.width = 0; canvas.height = 0; } catch {}
  }
}

export async function encodeRgbaPng(pixels, {
  OffscreenCanvasClass = globalThis.OffscreenCanvas,
  document = globalThis.document
} = {}) {
  const count = pixelCount(pixels?.width, pixels?.height);
  const { width, height, data } = pixels;
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== count * 4) {
    throw new RangeError("合成像素长度与图片尺寸不匹配。");
  }
  const canvas = canvasFor(width, height, OffscreenCanvasClass, document);
  try {
    const context = canvas.getContext?.("2d", { willReadFrequently: true });
    if (!context?.putImageData) throw new Error("当前环境无法写入合成图片像素。");
    const imageData = typeof context.createImageData === "function"
      ? context.createImageData(width, height)
      : new ImageData(width, height);
    imageData.data.set(data);
    context.putImageData(imageData, 0, 0);
    const blob = await encodeCanvas(canvas);
    if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1) {
      throw new Error("合成图片 PNG 编码结果无效。");
    }
    return blob;
  } finally {
    try { canvas.width = 0; canvas.height = 0; } catch {}
  }
}
