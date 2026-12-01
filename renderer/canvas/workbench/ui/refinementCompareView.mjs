import { buildSeamOverlayGeometry } from "../domain/refinementHitTest.mjs";

function isEditableTarget(target) {
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return true;
  if (target.isContentEditable === true || target.getAttribute?.("contenteditable") === "true") return true;
  return false;
}

function clampSplit(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 50;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function createRefinementCompareView({
  document: doc = globalThis.document,
  window: hostWindow = globalThis.window,
  job,
  tiles = [],
  sourceUrl = "",
  composedUrl = "",
  heatmapUrl = "",
  diffHeatmap = null,
  state = {},
  onStateChange = () => {},
  onRequestHeatmap = () => {},
  onRerunTile = () => {}
} = {}) {
  const compareState = {
    splitPercent: clampSplit(state.splitPercent ?? 50),
    peekingOriginal: false,
    showSeams: Boolean(state.showSeams),
    showHeatmap: Boolean(state.showHeatmap),
    heatmapThreshold: Number.isFinite(Number(state.heatmapThreshold)) ? Number(state.heatmapThreshold) : 16,
    activeTileId: state.activeTileId || null
  };

  const root = doc.createElement("div");
  root.className = "wb-compare-view";
  root.setAttribute("data-refinement-compare-view", "");

  const toolbar = doc.createElement("div");
  toolbar.className = "wb-compare-toolbar";

  const sliderLabel = doc.createElement("label");
  sliderLabel.className = "wb-compare-control";
  sliderLabel.textContent = `卷帘 ${compareState.splitPercent}%`;
  const slider = doc.createElement("input");
  slider.type = "range";
  slider.min = "0";
  slider.max = "100";
  slider.value = String(compareState.splitPercent);
  slider.setAttribute("data-compare-slider", "");
  sliderLabel.append(slider);

  const resetButton = doc.createElement("button");
  resetButton.type = "button";
  resetButton.className = "wb-button wb-button--quiet";
  resetButton.textContent = "居中 50%";
  resetButton.setAttribute("data-compare-reset", "");

  const peekBadge = doc.createElement("button");
  peekBadge.type = "button";
  peekBadge.className = "wb-button wb-button--quiet";
  peekBadge.textContent = "按住空格看原图";
  peekBadge.setAttribute("data-compare-peek", "");
  peekBadge.disabled = !sourceUrl;

  const seamsButton = doc.createElement("button");
  seamsButton.type = "button";
  seamsButton.className = "wb-button wb-button--quiet";
  seamsButton.textContent = compareState.showSeams ? "隐藏接缝与区块" : "接缝与区块";
  seamsButton.setAttribute("data-compare-seams-toggle", "");
  seamsButton.setAttribute("aria-pressed", String(compareState.showSeams));

  const heatmapButton = doc.createElement("button");
  heatmapButton.type = "button";
  heatmapButton.className = "wb-button wb-button--quiet";
  heatmapButton.textContent = compareState.showHeatmap ? "隐藏差异热力图" : "差异热力图";
  heatmapButton.setAttribute("data-compare-heatmap-toggle", "");
  heatmapButton.setAttribute("aria-pressed", String(compareState.showHeatmap));
  heatmapButton.disabled = !sourceUrl;

  const thresholdInput = doc.createElement("input");
  thresholdInput.type = "range";
  thresholdInput.min = "4";
  thresholdInput.max = "64";
  thresholdInput.step = "2";
  thresholdInput.value = String(compareState.heatmapThreshold);
  thresholdInput.setAttribute("data-compare-heatmap-threshold", "");
  thresholdInput.disabled = !sourceUrl;

  toolbar.append(sliderLabel, resetButton, peekBadge, seamsButton, heatmapButton, thresholdInput);
  root.append(toolbar);

  if (!sourceUrl) {
    const notice = doc.createElement("p");
    notice.className = "wb-content__copy";
    notice.setAttribute("data-compare-source-missing", "");
    notice.textContent = "原图资源暂未就绪，已降级为单图预览模式。";
    root.append(notice);
  }

  const stage = doc.createElement("div");
  stage.className = "wb-compare-stage";
  stage.setAttribute("data-compare-stage", "");
  stage.tabIndex = 0;

  if (sourceUrl) {
    const beforeImg = doc.createElement("img");
    beforeImg.className = "wb-compare-img wb-compare-img--before";
    beforeImg.setAttribute("data-compare-before-image", "");
    beforeImg.setAttribute("src", sourceUrl);
    beforeImg.src = sourceUrl;
    beforeImg.alt = "作业原图";
    stage.append(beforeImg);
  }

  const afterWrap = doc.createElement("div");
  afterWrap.className = "wb-compare-after-wrap";
  afterWrap.setAttribute("data-compare-after-wrap", "");

  const afterImg = doc.createElement("img");
  afterImg.className = "wb-compare-img wb-compare-img--after";
  afterImg.setAttribute("data-composition-preview", "");
  afterImg.setAttribute("src", composedUrl);
  afterImg.src = composedUrl;
  afterImg.alt = "精修拼接预览";
  afterImg.setAttribute("loading", "lazy");
  afterImg.style.maxWidth = "100%";
  afterImg.style.maxHeight = "48vh";
  afterImg.style.objectFit = "contain";
  afterWrap.append(afterImg);
  stage.append(afterWrap);

  const divider = doc.createElement("div");
  divider.className = "wb-compare-divider";
  divider.setAttribute("data-compare-divider", "");
  stage.append(divider);

  const heatmapImg = doc.createElement("img");
  heatmapImg.className = "wb-compare-heatmap";
  heatmapImg.setAttribute("data-compare-heatmap-image", "");
  if (heatmapUrl) {
    heatmapImg.setAttribute("src", heatmapUrl);
    heatmapImg.src = heatmapUrl;
  }
  heatmapImg.alt = "像素差异热力图";
  heatmapImg.hidden = !(compareState.showHeatmap && heatmapUrl && !compareState.peekingOriginal);
  stage.append(heatmapImg);

  const overlay = doc.createElement("div");
  overlay.className = "wb-compare-overlay";
  overlay.setAttribute("data-compare-seam-overlay", "");
  overlay.hidden = !compareState.showSeams;

  const geometry = buildSeamOverlayGeometry({
    job,
    tiles,
    diffStats: diffHeatmap?.tileDiffStats || []
  });
  const tileConfirmBox = doc.createElement("div");
  tileConfirmBox.className = "wb-compare-tile-popover";
  tileConfirmBox.setAttribute("data-compare-tile-popover", "");
  tileConfirmBox.hidden = true;

  function renderPopover(block) {
    tileConfirmBox.replaceChildren();
    if (!block) {
      tileConfirmBox.hidden = true;
      return;
    }
    const label = doc.createElement("span");
    const diffText = block.diffStat ? `（最大色差 ${block.diffStat.maxDiff}）` : "";
    label.textContent = `区块 ${block.tileId}${diffText}`;
    const confirmBtn = doc.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "wb-button";
    confirmBtn.setAttribute("data-action", "rerun-refinement-tile");
    confirmBtn.setAttribute("data-tile-id", block.tileId);
    confirmBtn.textContent = "重跑此区块";
    confirmBtn.disabled = !block.rerunAllowed;
    confirmBtn.addEventListener("click", () => {
      onRerunTile(block.tileId);
    });
    tileConfirmBox.append(label, confirmBtn);
    tileConfirmBox.hidden = false;
  }

  if (geometry.sourceWidth > 0 && geometry.sourceHeight > 0) {
    for (const block of geometry.blocks) {
      const box = doc.createElement("button");
      box.type = "button";
      box.className = `wb-compare-tile-box wb-compare-tile-box--${block.status}`;
      box.setAttribute("data-compare-tile-box", block.tileId);
      box.setAttribute("data-rerun-allowed", String(block.rerunAllowed));
      box.style.left = `${(block.coreRect.x / geometry.sourceWidth) * 100}%`;
      box.style.top = `${(block.coreRect.y / geometry.sourceHeight) * 100}%`;
      box.style.width = `${(block.coreRect.width / geometry.sourceWidth) * 100}%`;
      box.style.height = `${(block.coreRect.height / geometry.sourceHeight) * 100}%`;
      box.textContent = block.tileId;
      box.addEventListener("click", () => {
        compareState.activeTileId = block.tileId;
        renderPopover(block);
        onStateChange({ ...compareState });
      });
      overlay.append(box);
    }
  }
  stage.append(overlay);
  root.append(stage, tileConfirmBox);

  if (diffHeatmap && Array.isArray(diffHeatmap.tileDiffStats) && diffHeatmap.tileDiffStats.length) {
    const summary = doc.createElement("p");
    summary.className = "wb-content__copy";
    summary.setAttribute("data-compare-diff-summary", "");
    const top = diffHeatmap.tileDiffStats[0];
    summary.textContent = `热力图已叠加（差异像素占比 ${(diffHeatmap.hotPixelRatio * 100).toFixed(1)}%，最高差异块：${top.tileId} · 最大色差 ${top.maxDiff}）`;
    root.append(summary);
  }

  function applyVisualState() {
    const effectiveSplit = compareState.peekingOriginal ? 0 : compareState.splitPercent;
    slider.value = String(compareState.splitPercent);
    sliderLabel.firstChild && (sliderLabel.firstChild.textContent = compareState.peekingOriginal
      ? "原图对比中 (Space)"
      : `卷帘 ${compareState.splitPercent}%`);
    if (sourceUrl) {
      afterWrap.style.clipPath = `inset(0 0 0 ${effectiveSplit}%)`;
      divider.style.left = `${effectiveSplit}%`;
      divider.hidden = compareState.peekingOriginal;
    } else {
      afterWrap.style.clipPath = "";
      divider.hidden = true;
    }
    overlay.hidden = !compareState.showSeams;
    seamsButton.setAttribute("aria-pressed", String(compareState.showSeams));
    seamsButton.textContent = compareState.showSeams ? "隐藏接缝与区块" : "接缝与区块";
    heatmapButton.setAttribute("aria-pressed", String(compareState.showHeatmap));
    heatmapButton.textContent = compareState.showHeatmap ? "隐藏差异热力图" : "差异热力图";
    heatmapImg.hidden = !(compareState.showHeatmap && heatmapUrl && !compareState.peekingOriginal);
  }

  function setSplit(percent) {
    compareState.splitPercent = clampSplit(percent);
    applyVisualState();
    onStateChange({ ...compareState });
  }

  function setPeeking(active) {
    const next = Boolean(active) && Boolean(sourceUrl);
    if (compareState.peekingOriginal === next) return;
    compareState.peekingOriginal = next;
    applyVisualState();
  }

  slider.addEventListener("input", () => setSplit(slider.value));
  resetButton.addEventListener("click", () => setSplit(50));
  peekBadge.addEventListener("pointerdown", () => setPeeking(true));
  peekBadge.addEventListener("pointerup", () => setPeeking(false));
  peekBadge.addEventListener("pointerleave", () => setPeeking(false));

  seamsButton.addEventListener("click", () => {
    compareState.showSeams = !compareState.showSeams;
    if (!compareState.showSeams) {
      compareState.activeTileId = null;
      renderPopover(null);
    }
    applyVisualState();
    onStateChange({ ...compareState });
  });

  heatmapButton.addEventListener("click", () => {
    compareState.showHeatmap = !compareState.showHeatmap;
    applyVisualState();
    onStateChange({ ...compareState });
    if (compareState.showHeatmap && !heatmapUrl) {
      onRequestHeatmap({ threshold: compareState.heatmapThreshold });
    }
  });

  thresholdInput.addEventListener("change", () => {
    compareState.heatmapThreshold = Number(thresholdInput.value) || 16;
    onStateChange({ ...compareState });
    if (compareState.showHeatmap) {
      onRequestHeatmap({ threshold: compareState.heatmapThreshold });
    }
  });

  const onKeyDown = (event) => {
    if (!event || (event.code !== "Space" && event.key !== " ")) return;
    if (event.repeat || isEditableTarget(event.target) || isEditableTarget(doc.activeElement)) return;
    if (!sourceUrl) return;
    event.preventDefault?.();
    setPeeking(true);
  };
  const onKeyUp = (event) => {
    if (!event || (event.code !== "Space" && event.key !== " ")) return;
    setPeeking(false);
  };
  const onBlur = () => setPeeking(false);
  const onVisibilityChange = () => {
    if (doc.visibilityState === "hidden") setPeeking(false);
  };

  doc.addEventListener?.("keydown", onKeyDown);
  doc.addEventListener?.("keyup", onKeyUp);
  doc.addEventListener?.("visibilitychange", onVisibilityChange);
  hostWindow?.addEventListener?.("blur", onBlur);

  applyVisualState();

  function destroy() {
    doc.removeEventListener?.("keydown", onKeyDown);
    doc.removeEventListener?.("keyup", onKeyUp);
    doc.removeEventListener?.("visibilitychange", onVisibilityChange);
    hostWindow?.removeEventListener?.("blur", onBlur);
  }

  return Object.freeze({
    element: root,
    getState: () => ({ ...compareState }),
    setSplit,
    setPeeking,
    destroy
  });
}
