export const MIN_PALETTE_COLORS = 5;
export const MAX_PALETTE_COLORS = 8;
export const DEFAULT_PALETTE_COLORS = 6;
export const PALETTE_TAG_PREFIX = "色板:";
export const BRAND_PALETTE_TOGGLE_STORAGE_KEY = "jsb.workbench.brand-palette.v1";

const HEX3_PATTERN = /^#([0-9a-f]{3})$/i;
const HEX6_PATTERN = /^#([0-9a-f]{6})$/i;

export function normalizeHexColor(value) {
  const raw = String(value ?? "").trim();
  const hex3 = HEX3_PATTERN.exec(raw);
  if (hex3) {
    const [r, g, b] = hex3[1].toUpperCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const hex6 = HEX6_PATTERN.exec(raw);
  if (hex6) return `#${hex6[1].toUpperCase()}`;
  return null;
}

function rgbToHex(r, g, b) {
  const clamp = (n) => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function sanitizeSourceName(raw) {
  const str = String(raw ?? "").trim();
  if (!str) return "";
  const base = str.split(/[\\/]/).pop() || "";
  return base.slice(0, 80);
}

export function normalizeBrandPalette(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { enabled: false, colors: [], sourceName: "" };
  }
  const seen = new Set();
  const colors = [];
  for (const entry of Array.isArray(raw.colors) ? raw.colors : []) {
    const hex = normalizeHexColor(entry);
    if (hex && !seen.has(hex)) {
      seen.add(hex);
      colors.push(hex);
      if (colors.length >= MAX_PALETTE_COLORS) break;
    }
  }
  return {
    enabled: Boolean(raw.enabled),
    colors,
    sourceName: sanitizeSourceName(raw.sourceName)
  };
}

export function extractPaletteFromRgba(rgbaBytes, width, height, {
  colorCount = DEFAULT_PALETTE_COLORS,
  maxSamples = 4096
} = {}) {
  const w = Math.trunc(Number(width));
  const h = Math.trunc(Number(height));
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) {
    throw new RangeError("参考图宽高必须为正整数。");
  }
  const bytes = rgbaBytes instanceof Uint8ClampedArray || rgbaBytes instanceof Uint8Array
    ? rgbaBytes
    : new Uint8Array(rgbaBytes || 0);
  if (bytes.length < w * h * 4) {
    throw new TypeError("参考图像素缓冲区长度不足。");
  }

  const targetCount = Math.min(MAX_PALETTE_COLORS, Math.max(MIN_PALETTE_COLORS, Math.trunc(Number(colorCount) || DEFAULT_PALETTE_COLORS)));
  const totalPixels = w * h;
  const stride = Math.max(1, Math.floor(totalPixels / Math.max(1, maxSamples)));
  const buckets = new Map();
  let sampledCount = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const off = p * 4;
    if (bytes[off + 3] < 32) continue;
    const r = bytes[off];
    const g = bytes[off + 1];
    const b = bytes[off + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { count: 0, sumR: 0, sumG: 0, sumB: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    bucket.sumR += r;
    bucket.sumG += g;
    bucket.sumB += b;
    sampledCount += 1;
  }

  if (!sampledCount) {
    throw new TypeError("参考图中没有可读的不透明像素。");
  }

  const candidates = [...buckets.values()]
    .map((b) => {
      const r = Math.round(b.sumR / b.count);
      const g = Math.round(b.sumG / b.count);
      const bVal = Math.round(b.sumB / b.count);
      return { r, g, b: bVal, hex: rgbToHex(r, g, bVal), count: b.count };
    })
    .sort((a, b) => b.count - a.count);

  const selected = [];
  const usedHex = new Set();
  const thresholds = [2400, 900, 225, 0];
  for (const minDistSq of thresholds) {
    for (const cand of candidates) {
      if (selected.length >= targetCount) break;
      if (usedHex.has(cand.hex)) continue;
      const tooClose = minDistSq > 0 && selected.some((picked) => {
        const dr = picked.r - cand.r;
        const dg = picked.g - cand.g;
        const db = picked.b - cand.b;
        return (dr * dr + dg * dg + db * db) < minDistSq;
      });
      if (tooClose) continue;
      usedHex.add(cand.hex);
      selected.push(cand);
    }
    if (selected.length >= targetCount) break;
  }

  return {
    colors: selected.map((c) => c.hex),
    entries: selected.map((c) => ({
      hex: c.hex,
      ratio: Math.round((c.count / sampledCount) * 1000) / 1000
    }))
  };
}

async function defaultDecodeImage(blob) {
  if (!(blob instanceof Blob)) throw new TypeError("请选择可读取的图片文件。");
  if (typeof globalThis.createImageBitmap === "function") {
    const bitmap = await globalThis.createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close?.() };
  }
  if (typeof globalThis.Image === "function" && typeof globalThis.URL?.createObjectURL === "function") {
    const url = globalThis.URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const image = new globalThis.Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("参考图解码失败。"));
        image.src = url;
      });
      return { image: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, close: () => {} };
    } finally {
      globalThis.URL.revokeObjectURL?.(url);
    }
  }
  throw new Error("当前环境缺少本地图片解码接口。");
}

function defaultCreateCanvas(width, height) {
  if (typeof globalThis.OffscreenCanvas === "function") {
    return new globalThis.OffscreenCanvas(width, height);
  }
  if (globalThis.document?.createElement) {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error("当前环境缺少本地画布读取像素接口。");
}

export async function extractPaletteFromBlob(blob, {
  colorCount = DEFAULT_PALETTE_COLORS,
  decodeImage = defaultDecodeImage,
  createCanvas = defaultCreateCanvas
} = {}) {
  if (!(blob instanceof Blob) || blob.size <= 0) {
    throw new TypeError("参考图为空或不可读。");
  }
  let decoded = null;
  try {
    decoded = await decodeImage(blob);
    const srcW = Math.max(1, Number(decoded?.naturalWidth || decoded?.width || 0));
    const srcH = Math.max(1, Number(decoded?.naturalHeight || decoded?.height || 0));
    if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
      throw new RangeError("无法读取参考图尺寸。");
    }
    const scale = Math.min(1, 128 / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));
    const canvas = createCanvas(targetW, targetH);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    const ctx = canvas.getContext?.("2d");
    if (!ctx || typeof ctx.getImageData !== "function") {
      throw new Error("画布像素读取上下文不可用。");
    }
    ctx.drawImage(decoded.image ?? decoded, 0, 0, targetW, targetH);
    const imageData = ctx.getImageData(0, 0, targetW, targetH);
    return extractPaletteFromRgba(imageData.data, targetW, targetH, { colorCount });
  } finally {
    try { decoded?.close?.(); } catch {}
  }
}

export function formatPalettePromptClause(brandPalette) {
  const palette = normalizeBrandPalette(brandPalette);
  if (!palette.enabled || palette.colors.length === 0) return "";
  return `配色约束：画面主色调参考以下品牌色板 ${palette.colors.join("、")}。`;
}

export function applyBrandPaletteToPrompt(basePrompt, brandPalette) {
  const promptText = String(basePrompt ?? "");
  const clause = formatPalettePromptClause(brandPalette);
  // Red line: when palette constraint is not enabled, keep prompt verbatim with zero changes.
  if (!clause) return promptText;
  return promptText ? `${promptText}\n${clause}` : clause;
}

export function paletteTagForColors(colors = []) {
  const normalized = normalizeBrandPalette({ enabled: true, colors }).colors;
  if (!normalized.length) return "";
  return `${PALETTE_TAG_PREFIX}${normalized.join(",")}`;
}

export function parsePaletteFromItem(item, data = {}) {
  const direct = normalizeBrandPalette(item?.brandPalette);
  if (direct.colors.length > 0 && item?.brandPalette?.enabled !== false) {
    return direct.colors;
  }
  const tags = Array.isArray(item?.tags) ? item.tags : [];
  const tagEntry = tags.find((tag) => typeof tag === "string" && tag.trim().startsWith(PALETTE_TAG_PREFIX));
  if (tagEntry) {
    const rawColors = tagEntry.trim().slice(PALETTE_TAG_PREFIX.length).split(/[,\s、]+/);
    const parsed = normalizeBrandPalette({ enabled: true, colors: rawColors }).colors;
    if (parsed.length > 0) return parsed;
  }
  const batchTags = tags
    .map((t) => String(t || "").trim())
    .filter((t) => t.startsWith("批次:"))
    .map((t) => t.slice("批次:".length).trim())
    .filter(Boolean);
  const batches = Array.isArray(data?.recipeBatches) ? data.recipeBatches : [];
  for (const batchRunId of batchTags) {
    const batch = batches.find((b) => b?.batchRunId === batchRunId);
    const snapPalette = normalizeBrandPalette(batch?.recipeSnapshot?.brandPalette);
    if (snapPalette.enabled && snapPalette.colors.length > 0) return snapPalette.colors;
  }
  return [];
}
