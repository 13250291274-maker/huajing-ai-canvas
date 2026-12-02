import { parentTagForResult } from "./sizeFissionPlanner.mjs";

export const TEXT_COMPOSITE_ORIGIN_TAG = "文字合成";
export const TEXT_LAYER_TOGGLE_STORAGE_KEY = "jsb.workbench.text-layers.v1";

export const SYSTEM_FONT_PRESETS = Object.freeze([
  Object.freeze({ id: "Microsoft YaHei", label: "微软雅黑 (Microsoft YaHei)" }),
  Object.freeze({ id: "PingFang SC", label: "苹方 (PingFang SC)" }),
  Object.freeze({ id: "SimHei", label: "黑体 (SimHei)" }),
  Object.freeze({ id: "SimSun", label: "宋体 (SimSun)" }),
  Object.freeze({ id: "KaiTi", label: "楷体 (KaiTi)" }),
  Object.freeze({ id: "Source Han Sans SC", label: "思源黑体 (Source Han Sans SC)" }),
  Object.freeze({ id: "Arial", label: "Arial" }),
  Object.freeze({ id: "Helvetica Neue", label: "Helvetica Neue" }),
  Object.freeze({ id: "Georgia", label: "Georgia" }),
  Object.freeze({ id: "Impact", label: "Impact" })
]);

export const TEXT_ALIGN_OPTIONS = Object.freeze(["left", "center", "right"]);
export const TEXT_FONT_WEIGHTS = Object.freeze(["normal", "bold"]);

function clampNumber(value, min, max, label) {
  const num = Number(value);
  if (!Number.isFinite(num)) throw new TypeError(`${label}必须是有效数字。`);
  return Math.min(max, Math.max(min, num));
}

function cleanText(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

export function copyGroupTag(copyGroupId) {
  const id = String(copyGroupId || "").trim();
  if (!id) throw new TypeError("文案组编号不能为空。");
  return `文案组:${id}`;
}

export function buildTextLayerTargetKey(source = {}) {
  const origin = source?.origin === "favorite" || source?.baseOrigin === "favorite" ? "favorite" : "project-result";
  const resultId = typeof source?.resultId === "string" && source.resultId.trim()
    ? source.resultId.trim()
    : (typeof source?.baseResultId === "string" && source.baseResultId.trim() ? source.baseResultId.trim() : "");
  const favoriteId = typeof source?.favoriteId === "string" && source.favoriteId.trim()
    ? source.favoriteId.trim()
    : (typeof source?.baseFavoriteId === "string" && source.baseFavoriteId.trim()
      ? source.baseFavoriteId.trim()
      : (origin === "favorite" && typeof source?.id === "string" ? source.id.trim() : ""));
  const projectId = typeof source?.projectId === "string" && source.projectId.trim() ? source.projectId.trim() : "global";
  const assetId = typeof source?.assetId === "string" && source.assetId.trim()
    ? source.assetId.trim()
    : (typeof source?.baseAssetId === "string" && source.baseAssetId.trim() ? source.baseAssetId.trim() : "");

  if (origin === "favorite" && favoriteId) return `favorite:${favoriteId}`;
  if (resultId) return `project:${projectId}:result:${resultId}`;
  if (favoriteId) return `favorite:${favoriteId}`;
  if (assetId) return `asset:${assetId}`;
  throw new TypeError("文字层必须关联有效的非合成底图。");
}

export function isTextCompositeItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.isTextComposite === true || item.kind === "text-composite") return true;
  const tags = Array.isArray(item.tags) ? item.tags : [];
  if (tags.some((tag) => typeof tag === "string" && (tag.trim() === TEXT_COMPOSITE_ORIGIN_TAG || tag.trim().startsWith("文案组:")))) {
    return true;
  }
  const sourceRefs = Array.isArray(item.sourceRefs) ? item.sourceRefs : [];
  return sourceRefs.some((ref) => ref && ref.kind === "text-composite");
}

export function assertNotTextCompositeForAI(item) {
  if (isTextCompositeItem(item)) {
    throw new TypeError("文字合成成品仅用于交付展示，不能作为 AI 生图、精修或裂变的输入原图。");
  }
}

export function stripTextLayersFromAiPayload(payload) {
  if (!payload || typeof payload !== "object") return payload;
  if (Array.isArray(payload)) return payload.map((entry) => stripTextLayersFromAiPayload(entry));
  const forbidden = new Set(["textLayers", "textLayerIds", "textLayersSnapshot", "hasTextLayers"]);
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    if (forbidden.has(key)) continue;
    out[key] = value && typeof value === "object" ? stripTextLayersFromAiPayload(value) : value;
  }
  return out;
}

export function normalizeTextLayer(raw = {}, defaults = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new TypeError("文字层配置必须是对象。");
  }
  const layerId = String(raw.layerId || defaults.layerId || "").trim();
  if (!layerId) throw new TypeError("文字层编号不能为空。");
  const baseOrigin = (raw.baseOrigin || defaults.baseOrigin) === "favorite" ? "favorite" : "project-result";
  const projectId = typeof (raw.projectId ?? defaults.projectId) === "string" && (raw.projectId ?? defaults.projectId).trim()
    ? (raw.projectId ?? defaults.projectId).trim()
    : null;
  const baseResultId = typeof (raw.baseResultId ?? defaults.baseResultId) === "string" && (raw.baseResultId ?? defaults.baseResultId).trim()
    ? (raw.baseResultId ?? defaults.baseResultId).trim()
    : null;
  const baseAssetId = typeof (raw.baseAssetId ?? defaults.baseAssetId) === "string" && (raw.baseAssetId ?? defaults.baseAssetId).trim()
    ? (raw.baseAssetId ?? defaults.baseAssetId).trim()
    : null;
  const baseFavoriteId = typeof (raw.baseFavoriteId ?? defaults.baseFavoriteId) === "string" && (raw.baseFavoriteId ?? defaults.baseFavoriteId).trim()
    ? (raw.baseFavoriteId ?? defaults.baseFavoriteId).trim()
    : null;
  const targetKey = String(raw.targetKey || defaults.targetKey || buildTextLayerTargetKey({
    baseOrigin, projectId, baseResultId, baseAssetId, baseFavoriteId
  })).trim();
  const baseName = String(raw.baseName ?? defaults.baseName ?? (baseResultId || baseFavoriteId || baseAssetId || "底图")).trim();

  const fontFamily = String(raw.fontFamily || defaults.fontFamily || SYSTEM_FONT_PRESETS[0].id).trim() || SYSTEM_FONT_PRESETS[0].id;
  const fontSize = clampNumber(raw.fontSize ?? defaults.fontSize ?? 64, 8, 1000, "字号");
  const fontWeight = TEXT_FONT_WEIGHTS.includes(raw.fontWeight) ? raw.fontWeight : (TEXT_FONT_WEIGHTS.includes(defaults.fontWeight) ? defaults.fontWeight : "bold");
  const color = String(raw.color || defaults.color || "#FFFFFF").trim() || "#FFFFFF";
  const align = TEXT_ALIGN_OPTIONS.includes(raw.align) ? raw.align : (TEXT_ALIGN_OPTIONS.includes(defaults.align) ? defaults.align : "center");

  const rawStroke = raw.stroke && typeof raw.stroke === "object" ? raw.stroke : {};
  const defStroke = defaults.stroke && typeof defaults.stroke === "object" ? defaults.stroke : {};
  const stroke = {
    enabled: rawStroke.enabled !== undefined ? rawStroke.enabled === true : defStroke.enabled === true,
    color: String(rawStroke.color || defStroke.color || "#000000").trim() || "#000000",
    width: clampNumber(rawStroke.width ?? defStroke.width ?? 4, 0, 120, "描边宽度")
  };

  const rawShadow = raw.shadow && typeof raw.shadow === "object" ? raw.shadow : {};
  const defShadow = defaults.shadow && typeof defaults.shadow === "object" ? defaults.shadow : {};
  const shadow = {
    enabled: rawShadow.enabled !== undefined ? rawShadow.enabled === true : defShadow.enabled === true,
    color: String(rawShadow.color || defShadow.color || "rgba(0,0,0,0.55)").trim() || "rgba(0,0,0,0.55)",
    blur: clampNumber(rawShadow.blur ?? defShadow.blur ?? 8, 0, 200, "阴影模糊"),
    offsetX: clampNumber(rawShadow.offsetX ?? defShadow.offsetX ?? 0, -500, 500, "阴影水平偏移"),
    offsetY: clampNumber(rawShadow.offsetY ?? defShadow.offsetY ?? 4, -500, 500, "阴影垂直偏移")
  };

  const width = clampNumber(raw.width ?? defaults.width ?? 0.8, 0.05, 1, "文字框宽度");
  const height = clampNumber(raw.height ?? defaults.height ?? 0.22, 0.05, 1, "文字框高度");
  const x = clampNumber(raw.x ?? defaults.x ?? 0.1, 0, Math.max(0, 1 - width), "文字框水平位置");
  const y = clampNumber(raw.y ?? defaults.y ?? 0.1, 0, Math.max(0, 1 - height), "文字框垂直位置");
  const zIndex = Math.max(0, Math.trunc(clampNumber(raw.zIndex ?? defaults.zIndex ?? 0, 0, 10000, "图层顺序")));
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : (Number.isFinite(Number(defaults.createdAt)) ? Number(defaults.createdAt) : Date.now());
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt;

  return {
    layerId,
    projectId,
    targetKey,
    baseOrigin,
    baseResultId,
    baseAssetId,
    baseFavoriteId,
    baseName,
    text: cleanText(raw.text, cleanText(defaults.text, "")),
    fontFamily,
    fontSize,
    fontWeight,
    color,
    align,
    stroke,
    shadow,
    x,
    y,
    width,
    height,
    visible: raw.visible !== undefined ? raw.visible !== false : (defaults.visible !== false),
    zIndex,
    createdAt,
    updatedAt
  };
}

export function createTextLayer(input = {}, { uuid = () => globalThis.crypto?.randomUUID?.(), now = Date.now } = {}) {
  const timestamp = now();
  const generatedId = `tlayer_${String(uuid?.() || `${timestamp}-${Math.random().toString(16).slice(2, 8)}`).replace(/[^A-Za-z0-9_-]/g, "")}`;
  return normalizeTextLayer({
    layerId: input.layerId || generatedId,
    createdAt: input.createdAt ?? timestamp,
    updatedAt: input.updatedAt ?? timestamp,
    ...input
  });
}

export function computeTextRenderMetrics(layer, {
  baseWidth,
  baseHeight,
  renderWidth = baseWidth,
  renderHeight = baseHeight
} = {}) {
  const bw = Number(baseWidth);
  const bh = Number(baseHeight);
  const rw = Number(renderWidth);
  const rh = Number(renderHeight);
  if (!Number.isFinite(bw) || bw <= 0 || !Number.isFinite(bh) || bh <= 0) {
    throw new RangeError("底图原始宽高必须为正数。");
  }
  if (!Number.isFinite(rw) || rw <= 0 || !Number.isFinite(rh) || rh <= 0) {
    throw new RangeError("目标渲染宽高必须为正数。");
  }
  const normalized = normalizeTextLayer(layer);
  const scaleX = rw / bw;
  const scaleY = rh / bh;
  const scale = Math.min(scaleX, scaleY);
  const fontSizePx = normalized.fontSize * scale;
  return {
    scale,
    scaleX,
    scaleY,
    boxX: normalized.x * rw,
    boxY: normalized.y * rh,
    boxWidth: normalized.width * rw,
    boxHeight: normalized.height * rh,
    fontSizePx,
    lineHeightPx: fontSizePx * 1.28,
    strokeWidthPx: normalized.stroke.enabled ? normalized.stroke.width * scale : 0,
    shadowBlurPx: normalized.shadow.enabled ? normalized.shadow.blur * scale : 0,
    shadowOffsetXPx: normalized.shadow.enabled ? normalized.shadow.offsetX * scale : 0,
    shadowOffsetYPx: normalized.shadow.enabled ? normalized.shadow.offsetY * scale : 0
  };
}

export function buildTextCompositeLineage({ baseItem, copyGroupId, width, height } = {}) {
  const parentResultId = typeof baseItem?.resultId === "string" && baseItem.resultId.trim() ? baseItem.resultId.trim() : null;
  const parentAssetId = typeof baseItem?.assetId === "string" && baseItem.assetId.trim() ? baseItem.assetId.trim() : null;
  const parentFavoriteId = baseItem?.origin === "favorite" && typeof baseItem?.id === "string" && baseItem.id.trim()
    ? baseItem.id.trim()
    : null;
  const parentId = parentResultId || parentFavoriteId || parentAssetId;
  if (!parentId) throw new TypeError("文字合成导出必须关联来源底图编号。");
  const tags = [parentTagForResult(parentId), TEXT_COMPOSITE_ORIGIN_TAG];
  if (copyGroupId) tags.push(copyGroupTag(copyGroupId));
  return {
    parentId,
    parentResultId,
    parentAssetId,
    parentFavoriteId,
    parentName: String(baseItem?.title || baseItem?.name || parentId).trim(),
    copyGroupId: String(copyGroupId || "").trim() || null,
    width: Number.isFinite(Number(width)) ? Number(width) : null,
    height: Number.isFinite(Number(height)) ? Number(height) : null,
    tags
  };
}
