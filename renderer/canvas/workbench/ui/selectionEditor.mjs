import { SelectionMask, viewportToPixel } from "../domain/selectionMask.mjs";
import { encodeSelectionMaskPng } from "../domain/selectionMaskCodec.mjs";

function createElement(document, tag, className = "", text = undefined) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function button(document, action, label) {
  const element = createElement(document, "button", "wb-button wb-button--quiet", label);
  element.type = "button";
  element.setAttribute("data-selection-action", action);
  return element;
}

function field(document, labelText, control) {
  const label = createElement(document, "label", "wb-field");
  label.append(createElement(document, "span", "", labelText), control);
  return label;
}

function input(document, value, { min, max, step = "1" } = {}) {
  const element = createElement(document, "input", "wb-input");
  element.type = "number";
  element.value = String(value);
  element.min = String(min);
  element.max = String(max);
  element.step = String(step);
  return element;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function createSelectionEditor({
  document,
  sourceUrl,
  width,
  height,
  mask,
  encodeMask = encodeSelectionMaskPng,
  getBoundingClientRect = (element) => element.getBoundingClientRect(),
  createObjectURL = (blob) => globalThis.URL?.createObjectURL?.(blob),
  revokeObjectURL = (url) => globalThis.URL?.revokeObjectURL?.(url),
  onMaskChange = () => {}
} = {}) {
  if (!document?.createElement || typeof sourceUrl !== "string" || !sourceUrl
    || !Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1
    || !(mask instanceof SelectionMask) || mask.width !== width || mask.height !== height
    || typeof encodeMask !== "function" || typeof getBoundingClientRect !== "function"
    || typeof createObjectURL !== "function" || typeof revokeObjectURL !== "function" || typeof onMaskChange !== "function") {
    throw new TypeError("选区编辑器参数无效。");
  }

  const root = createElement(document, "section", "wb-selection-editor");
  const toolbar = createElement(document, "div", "wb-selection-editor__toolbar");
  const tools = new Map();
  let activeTool = "brush";
  let brushSize = 32;
  let hardness = 0.85;
  let rectangleFeather = 0;
  let drawing = false;
  let strokePoints = [];
  let rectangleStart = null;
  let previewUrl = null;
  let previewSequence = 0;

  for (const [tool, label] of [["brush", "画笔"], ["eraser", "橡皮"], ["rectangle", "矩形"]]) {
    const control = button(document, tool, label);
    control.setAttribute("data-selection-tool", tool);
    control.setAttribute("aria-pressed", String(tool === activeTool));
    control.addEventListener("click", () => {
      activeTool = tool;
      for (const [name, item] of tools) item.setAttribute("aria-pressed", String(name === activeTool));
      surface.style.cursor = activeTool === "rectangle" ? "crosshair" : "pointer";
    });
    tools.set(tool, control);
    toolbar.append(control);
  }

  const brushSizeInput = input(document, brushSize, { min: 1, max: 4096 });
  brushSizeInput.setAttribute("data-selection-brush-size", "");
  brushSizeInput.addEventListener("input", () => {
    const value = Number(brushSizeInput.value);
    if (Number.isFinite(value)) brushSize = clamp(value, 1, 4096);
  });
  const hardnessInput = input(document, hardness, { min: 0, max: 1, step: "0.05" });
  hardnessInput.setAttribute("data-selection-hardness", "");
  hardnessInput.addEventListener("input", () => {
    const value = Number(hardnessInput.value);
    if (Number.isFinite(value)) hardness = clamp(value, 0, 1);
  });
  const featherInput = input(document, rectangleFeather, { min: 0, max: 4096 });
  featherInput.setAttribute("data-selection-feather", "");
  featherInput.addEventListener("input", () => {
    const value = Number(featherInput.value);
    if (Number.isFinite(value)) rectangleFeather = clamp(value, 0, 4096);
  });
  toolbar.append(
    field(document, "画笔大小（像素）", brushSizeInput),
    field(document, "边缘硬度", hardnessInput),
    field(document, "矩形边缘羽化（像素）", featherInput)
  );

  const stage = createElement(document, "div", "wb-selection-editor__stage");
  const image = createElement(document, "img", "wb-selection-editor__image");
  image.setAttribute("src", sourceUrl);
  image.src = sourceUrl;
  image.alt = "局部精修原图";
  image.setAttribute("draggable", "false");
  const overlay = createElement(document, "div", "wb-selection-editor__mask");
  const preview = createElement(document, "div", "wb-selection-editor__rectangle");
  const surface = createElement(document, "div", "wb-selection-editor__surface");
  surface.setAttribute("data-selection-surface", "");
  surface.setAttribute("role", "application");
  surface.setAttribute("aria-label", "画笔或矩形选择图片区域");
  stage.style.position = "relative";
  stage.style.display = "inline-block";
  stage.style.maxWidth = "100%";
  stage.style.maxHeight = "52vh";
  image.style.display = "block";
  image.style.maxWidth = "100%";
  image.style.maxHeight = "52vh";
  image.style.width = "auto";
  image.style.height = "auto";
  overlay.style.position = "absolute";
  overlay.style.inset = "0";
  overlay.style.backgroundColor = "rgba(46, 139, 255, 0.5)";
  overlay.style.pointerEvents = "none";
  overlay.style.maskRepeat = "no-repeat";
  overlay.style.webkitMaskRepeat = "no-repeat";
  overlay.style.maskSize = "100% 100%";
  overlay.style.webkitMaskSize = "100% 100%";
  preview.style.display = "none";
  preview.style.position = "absolute";
  preview.style.border = "2px solid #f4c542";
  preview.style.backgroundColor = "rgba(244, 197, 66, 0.15)";
  preview.style.pointerEvents = "none";
  surface.style.position = "absolute";
  surface.style.inset = "0";
  surface.style.cursor = "pointer";
  surface.style.touchAction = "none";
  stage.append(image, overlay, preview, surface);
  const footer = createElement(document, "div", "wb-selection-editor__footer");
  const undo = button(document, "undo", "撤销");
  const redo = button(document, "redo", "重做");
  const clear = button(document, "clear", "清空选区");
  const help = createElement(document, "p", "wb-content__copy", "已选区域用蓝色显示；画笔、橡皮和矩形都按原图像素保存。按住鼠标拖动完成一次操作。");
  footer.append(undo, redo, clear);
  root.append(toolbar, stage, footer, help);

  function pointFromEvent(event) {
    const rect = getBoundingClientRect(surface);
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) throw new Error("选区画布尺寸暂不可用。");
    const scale = rect.width / width;
    const mapped = viewportToPixel({ x: event.clientX - rect.left, y: event.clientY - rect.top }, {
      scale,
      offsetX: 0,
      offsetY: 0
    });
    return {
      x: clamp(mapped.x, 0.5, width - 0.5),
      y: clamp(mapped.y, 0.5, height - 0.5)
    };
  }

  function showRectangle(from, to) {
    const left = Math.min(from.x, to.x) - 0.5;
    const top = Math.min(from.y, to.y) - 0.5;
    const rectWidth = Math.abs(to.x - from.x) + 1;
    const rectHeight = Math.abs(to.y - from.y) + 1;
    preview.style.display = "block";
    preview.style.left = `${left / width * 100}%`;
    preview.style.top = `${top / height * 100}%`;
    preview.style.width = `${rectWidth / width * 100}%`;
    preview.style.height = `${rectHeight / height * 100}%`;
  }

  async function updatePreview() {
    const sequence = ++previewSequence;
    const blob = await encodeMask(mask.toAlphaMask(), width, height);
    if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1) throw new TypeError("选区预览 PNG 无效。");
    const url = createObjectURL(blob);
    if (typeof url !== "string" || !url) throw new Error("选区预览无法显示。");
    if (sequence !== previewSequence) {
      revokeObjectURL(url);
      return;
    }
    const previous = previewUrl;
    previewUrl = url;
    overlay.style.maskImage = `url("${url}")`;
    overlay.style.webkitMaskImage = `url("${url}")`;
    if (previous) revokeObjectURL(previous);
  }

  function notifyMaskChange() {
    try { onMaskChange(mask.toAlphaMask()); } catch {}
    void updatePreview().catch(() => {});
  }

  function onPointerDown(event) {
    if (event.button !== 0 || drawing) return;
    drawing = true;
    const point = pointFromEvent(event);
    if (activeTool === "rectangle") {
      rectangleStart = point;
      showRectangle(point, point);
    } else {
      strokePoints = [point];
    }
    try { surface.setPointerCapture?.(event.pointerId); } catch {}
    event.preventDefault?.();
  }

  function onPointerMove(event) {
    if (!drawing) return;
    const point = pointFromEvent(event);
    if (activeTool === "rectangle") showRectangle(rectangleStart, point);
    else strokePoints.push(point);
    event.preventDefault?.();
  }

  function onPointerUp(event) {
    if (!drawing) return;
    drawing = false;
    const point = pointFromEvent(event);
    if (activeTool === "rectangle") {
      const left = Math.min(rectangleStart.x, point.x) - 0.5;
      const top = Math.min(rectangleStart.y, point.y) - 0.5;
      mask.paintRectangle({
        x: left,
        y: top,
        width: Math.abs(point.x - rectangleStart.x) + 1,
        height: Math.abs(point.y - rectangleStart.y) + 1
      }, { mode: "add", feather: rectangleFeather });
      preview.style.display = "none";
      rectangleStart = null;
    } else {
      strokePoints.push(point);
      mask.paintStroke(strokePoints, {
        size: brushSize,
        hardness,
        mode: activeTool === "eraser" ? "erase" : "add"
      });
      strokePoints = [];
    }
    notifyMaskChange();
    event.preventDefault?.();
  }

  function cancelPointer() {
    drawing = false;
    strokePoints = [];
    rectangleStart = null;
    preview.style.display = "none";
  }

  surface.addEventListener("pointerdown", onPointerDown);
  surface.addEventListener("pointermove", onPointerMove);
  surface.addEventListener("pointerup", onPointerUp);
  surface.addEventListener("pointercancel", cancelPointer);
  undo.addEventListener("click", () => { if (mask.undo()) notifyMaskChange(); });
  redo.addEventListener("click", () => { if (mask.redo()) notifyMaskChange(); });
  clear.addEventListener("click", () => {
    if (mask.paintRectangle({ x: 0, y: 0, width, height }, { mode: "erase" })) notifyMaskChange();
  });
  void updatePreview().catch(() => {});

  return Object.freeze({
    root,
    surface,
    toAlphaMask: () => mask.toAlphaMask(),
    dispose() {
      previewSequence += 1;
      if (previewUrl) revokeObjectURL(previewUrl);
      previewUrl = null;
    }
  });
}
