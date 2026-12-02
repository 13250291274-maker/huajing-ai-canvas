export const FISSION_PRESETS = Object.freeze([
  Object.freeze({ id: "1:1", label: "1:1 主图", width: 1080, height: 1080 }),
  Object.freeze({ id: "3:4", label: "3:4 竖版", width: 1080, height: 1440 }),
  Object.freeze({ id: "16:9", label: "16:9 横版", width: 1920, height: 1080 })
]);

export const FISSION_FILL_MODES = Object.freeze(["ai-outpaint", "smart-pad"]);

export function parentTagForResult(parentId) {
  const id = String(parentId || "").trim();
  if (!id) throw new TypeError("来源原图编号不能为空。");
  return `来源:${id}`;
}

export function fissionSpecTag(label) {
  const text = String(label || "").trim();
  if (!text) throw new TypeError("裂变规格标签不能为空。");
  return `裂变:${text}`;
}

export function normalizeSafeZone(safeZone) {
  if (!safeZone || typeof safeZone !== "object") {
    return Object.freeze({ x: 0.15, y: 0.15, width: 0.7, height: 0.7 });
  }
  const x = Number(safeZone.x);
  const y = Number(safeZone.y);
  const width = Number(safeZone.width);
  const height = Number(safeZone.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new TypeError("主体安全区坐标必须是有限数字。");
  }
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1.0001 || y + height > 1.0001) {
    throw new RangeError("主体安全区必须在 0～1 归一化画幅范围内且宽高大于 0。");
  }
  const nx = Math.round(x * 10000) / 10000;
  const ny = Math.round(y * 10000) / 10000;
  const nw = Math.min(Math.round(width * 10000) / 10000, 1 - nx);
  const nh = Math.min(Math.round(height * 10000) / 10000, 1 - ny);
  return Object.freeze({ x: nx, y: ny, width: nw, height: nh });
}

function validateDimension(value, label) {
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 64 || num > 8192) {
    throw new RangeError(`${label}必须是 64～8192 之间的整数像素。`);
  }
  return num;
}

export function evaluateSpecFit({
  sourceWidth,
  sourceHeight,
  targetWidth,
  targetHeight,
  safeZone,
  fillMode,
  allowScaleDown = true
} = {}) {
  const sw = validateDimension(sourceWidth, "原图宽");
  const sh = validateDimension(sourceHeight, "原图高");
  const tw = validateDimension(targetWidth, "目标宽");
  const th = validateDimension(targetHeight, "目标高");
  const zone = normalizeSafeZone(safeZone);

  const zonePxW = zone.width * sw;
  const zonePxH = zone.height * sh;
  const fitScale = Math.min(tw / zonePxW, th / zonePxH);
  const scale = allowScaleDown ? Math.min(1, fitScale) : 1;

  const placedSafeW = zonePxW * scale;
  const placedSafeH = zonePxH * scale;
  const overflowByNoScale = !allowScaleDown && (zonePxW > tw || zonePxH > th);
  const overflowByExtremeShrink = scale < 0.15;
  const safeZoneOverflow = overflowByNoScale || overflowByExtremeShrink;

  const placedSourceW = Math.round(sw * scale);
  const placedSourceH = Math.round(sh * scale);
  const safeCenterX = (zone.x + zone.width / 2) * sw * scale;
  const safeCenterY = (zone.y + zone.height / 2) * sh * scale;

  let offsetX = Math.round(tw / 2 - safeCenterX);
  let offsetY = Math.round(th / 2 - safeCenterY);
  const minSafeLeft = Math.round(zone.x * sw * scale);
  const minSafeTop = Math.round(zone.y * sh * scale);
  if (offsetX + minSafeLeft < 0) offsetX = -minSafeLeft;
  if (offsetX + minSafeLeft + placedSafeW > tw) offsetX = Math.floor(tw - minSafeLeft - placedSafeW);
  if (offsetY + minSafeTop < 0) offsetY = -minSafeTop;
  if (offsetY + minSafeTop + placedSafeH > th) offsetY = Math.floor(th - minSafeTop - placedSafeH);

  const margins = {
    left: Math.max(0, offsetX),
    top: Math.max(0, offsetY),
    right: Math.max(0, tw - (offsetX + placedSourceW)),
    bottom: Math.max(0, th - (offsetY + placedSourceH))
  };

  return {
    width: tw,
    height: th,
    fillMode,
    scale: Math.round(scale * 10000) / 10000,
    placedSourceWidth: placedSourceW,
    placedSourceHeight: placedSourceH,
    margins,
    needsExpansion: margins.left > 0 || margins.top > 0 || margins.right > 0 || margins.bottom > 0,
    subjectCropped: false,
    fits: !safeZoneOverflow,
    safeZoneOverflow,
    warning: safeZoneOverflow
      ? `目标规格 ${tw}×${th} 无法在不裁切主体的前提下容纳主体安全区，请调小主体框选或增大目标尺寸。`
      : ""
  };
}

export function planSizeFission({
  source = {},
  specs = [],
  safeZone,
  fillMode,
  allowScaleDown = true,
  customSpec = null
} = {}) {
  if (!FISSION_FILL_MODES.includes(fillMode)) {
    throw new TypeError("请明确选择尺寸扩展方式（ai-outpaint AI 扩图补齐 或 smart-pad 智能留白/延展背景）。");
  }
  const parentResultId = typeof source?.resultId === "string" && source.resultId.trim()
    ? source.resultId.trim()
    : (typeof source?.parentResultId === "string" && source.parentResultId.trim() ? source.parentResultId.trim() : null);
  const parentAssetId = typeof source?.assetId === "string" && source.assetId.trim()
    ? source.assetId.trim()
    : (typeof source?.parentAssetId === "string" && source.parentAssetId.trim() ? source.parentAssetId.trim() : null);
  if (!parentResultId && !parentAssetId) {
    throw new TypeError("裂变来源必须包含原图 resultId 或 assetId。");
  }

  const parentName = String(source?.title || source?.name || source?.sourceName || parentResultId || parentAssetId).trim();
  const sourceWidth = validateDimension(source?.width || 1080, "原图宽");
  const sourceHeight = validateDimension(source?.height || 1080, "原图高");
  const normalizedZone = normalizeSafeZone(safeZone);

  const requestedSpecs = [];
  for (const entry of Array.isArray(specs) ? specs : []) {
    if (typeof entry === "string") {
      const preset = FISSION_PRESETS.find((p) => p.id === entry || p.label === entry);
      if (!preset) throw new RangeError(`未知裂变预设规格：${entry}`);
      requestedSpecs.push({ ...preset });
    } else if (entry && typeof entry === "object") {
      requestedSpecs.push({
        id: String(entry.id || `${entry.width}x${entry.height}`),
        label: String(entry.label || `${entry.width}×${entry.height}`),
        width: validateDimension(entry.width, "规格宽"),
        height: validateDimension(entry.height, "规格高")
      });
    }
  }
  if (customSpec && (customSpec.width || customSpec.height)) {
    const cw = validateDimension(customSpec.width, "自定义宽");
    const ch = validateDimension(customSpec.height, "自定义高");
    requestedSpecs.push({
      id: `custom-${cw}x${ch}`,
      label: String(customSpec.label || `自定义 ${cw}×${ch}`),
      width: cw,
      height: ch
    });
  }
  if (!requestedSpecs.length) {
    throw new RangeError("请至少选择一个裂变规格或填写自定义宽高。");
  }

  const evaluatedSpecs = requestedSpecs.map((spec) => {
    const fit = evaluateSpecFit({
      sourceWidth,
      sourceHeight,
      targetWidth: spec.width,
      targetHeight: spec.height,
      safeZone: normalizedZone,
      fillMode,
      allowScaleDown
    });
    return {
      id: spec.id,
      label: spec.label,
      ...fit
    };
  });

  const warnings = evaluatedSpecs.filter((s) => s.warning).map((s) => s.warning);
  return {
    parentResultId,
    parentAssetId,
    parentName,
    sourceWidth,
    sourceHeight,
    fillMode,
    safeZone: normalizedZone,
    specs: evaluatedSpecs,
    hasOverflow: evaluatedSpecs.some((s) => s.safeZoneOverflow),
    warnings
  };
}

export function buildFissionBatchItems(plan) {
  if (!plan || !Array.isArray(plan.specs) || !plan.specs.length) {
    throw new TypeError("裂变方案无效。");
  }
  const fillLabel = plan.fillMode === "ai-outpaint" ? "AI扩图补齐超出区域" : "智能留白延展背景";
  return plan.specs.map((spec, idx) => ({
    itemId: `fission-${idx + 1}-${String(spec.id).replace(/[^A-Za-z0-9_-]/g, "_")}`,
    sourceName: `${plan.parentName}-${spec.label}`,
    productName: `${plan.parentName}-${spec.label}`,
    sourceAssetId: plan.parentAssetId,
    parentResultId: plan.parentResultId,
    parentAssetId: plan.parentAssetId,
    parentName: plan.parentName,
    fissionSpec: {
      id: spec.id,
      label: spec.label,
      width: spec.width,
      height: spec.height,
      scale: spec.scale,
      margins: spec.margins,
      subjectCropped: false
    },
    fillMode: plan.fillMode,
    safeZone: plan.safeZone,
    variables: {
      "产品名": plan.parentName,
      "卖点": `规格 ${spec.label} (${spec.width}x${spec.height})，保持主体安全区完整`,
      "背景": fillLabel
    }
  }));
}
