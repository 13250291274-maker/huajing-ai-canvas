import {
  SYSTEM_FONT_PRESETS,
  TEXT_ALIGN_OPTIONS,
  TEXT_FONT_WEIGHTS,
  TEXT_LAYER_TOGGLE_STORAGE_KEY,
  buildTextLayerTargetKey,
  computeTextRenderMetrics,
  createTextLayer,
  isTextCompositeItem,
  normalizeTextLayer
} from "../domain/textLayer.mjs";

function createEl(document, tag, className = "", text = undefined) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function readBoolPref(storage, key, fallback = true) {
  try {
    const raw = storage?.getItem?.(key);
    if (raw === null || raw === undefined) return fallback;
    return raw !== "false" && raw !== "0";
  } catch {
    return fallback;
  }
}

function writeBoolPref(storage, key, value) {
  try {
    storage?.setItem?.(key, value ? "true" : "false");
  } catch {}
}

function itemDisplayName(item) {
  return String(item?.title || item?.name || item?.resultId || item?.assetId || item?.id || "未命名底图").trim();
}

function candidateBaseItems(data = {}) {
  const currentProjectId = data.currentProjectId || null;
  const projectResults = (Array.isArray(data.galleryResults) ? data.galleryResults : [])
    .filter((item) => item && item.type !== "text" && item.missing !== true && !isTextCompositeItem(item))
    .filter((item) => !currentProjectId || !item.projectId || item.projectId === currentProjectId)
    .map((item) => ({ ...item, origin: "project-result" }));
  const favorites = (Array.isArray(data.galleryFavorites) ? data.galleryFavorites : [])
    .filter((item) => item && item.type !== "text" && !isTextCompositeItem(item))
    .map((item) => ({ ...item, origin: "favorite" }));
  return [...projectResults, ...favorites];
}

export function createTextLayerPanel({
  document = globalThis.document,
  storage = globalThis.localStorage,
  onAction = () => {}
} = {}) {
  if (!document?.createElement || typeof onAction !== "function") {
    throw new TypeError("文字层面板初始化依赖无效。");
  }

  let enabled = readBoolPref(storage, TEXT_LAYER_TOGGLE_STORAGE_KEY, true);
  let lastContainer = null;
  let lastData = {};
  let selectedTargetKey = "";
  let lastPreferredKey = "";
  let selectedLayerId = "";
  let draftLayer = null;
  let exportTitle = "";
  let statusNotice = "";

  function resolveBaseAndLayers(data) {
    const bases = candidateBaseItems(data);
    const preferred = data.textLayerBaseItem && !isTextCompositeItem(data.textLayerBaseItem) ? data.textLayerBaseItem : null;
    if (preferred) {
      const preferredKey = buildTextLayerTargetKey(preferred);
      if (!bases.some((b) => buildTextLayerTargetKey(b) === preferredKey)) {
        bases.unshift(preferred);
      }
      if (!selectedTargetKey || preferredKey !== lastPreferredKey) {
        selectedTargetKey = preferredKey;
        lastPreferredKey = preferredKey;
      }
    }
    const activeBase = bases.find((b) => buildTextLayerTargetKey(b) === selectedTargetKey) || bases[0] || null;
    if (activeBase) selectedTargetKey = buildTextLayerTargetKey(activeBase);

    const allLayers = (Array.isArray(data.textLayers) ? data.textLayers : [])
      .map((entry) => {
        try { return normalizeTextLayer(entry); } catch { return null; }
      })
      .filter(Boolean);

    const targetLayers = activeBase
      ? allLayers.filter((layer) => layer.targetKey === selectedTargetKey)
      : [];

    if (draftLayer && draftLayer.targetKey !== selectedTargetKey) {
      draftLayer = null;
    }
    const activeLayer = (draftLayer && (!selectedLayerId || draftLayer.layerId === selectedLayerId))
      ? draftLayer
      : (targetLayers.find((l) => l.layerId === selectedLayerId) || targetLayers[0] || null);
    if (activeLayer) {
      selectedLayerId = activeLayer.layerId;
      draftLayer = structuredClone(activeLayer);
    } else {
      selectedLayerId = "";
    }

    return { bases, activeBase, targetLayers, activeLayer: draftLayer };
  }

  function makeNewDraftForBase(baseItem, existingCount = 0) {
    if (!baseItem) return null;
    const baseOrigin = baseItem.origin === "favorite" ? "favorite" : "project-result";
    const layer = createTextLayer({
      projectId: baseItem.projectId || lastData.currentProjectId || null,
      targetKey: buildTextLayerTargetKey(baseItem),
      baseOrigin,
      baseResultId: baseItem.resultId || null,
      baseAssetId: baseItem.assetId || null,
      baseFavoriteId: baseOrigin === "favorite" ? (baseItem.id || baseItem.favoriteId || null) : null,
      baseName: itemDisplayName(baseItem),
      text: "双十一爆款直降\n限时礼遇",
      fontFamily: SYSTEM_FONT_PRESETS[0].id,
      fontSize: Math.max(24, Math.round((Number(baseItem.height) || 1080) * 0.055)),
      fontWeight: "bold",
      color: "#FFFFFF",
      align: "center",
      stroke: { enabled: true, color: "#111111", width: 4 },
      shadow: { enabled: true, color: "rgba(0,0,0,0.45)", blur: 10, offsetX: 0, offsetY: 4 },
      x: 0.1,
      y: Math.min(0.7, 0.1 + existingCount * 0.16),
      width: 0.8,
      height: 0.2,
      zIndex: existingCount
    });
    selectedLayerId = layer.layerId;
    draftLayer = layer;
    return layer;
  }

  function effectiveBaseDimensions(baseItem, data) {
    const dimMap = data?.baseDimensionsByKey && typeof data.baseDimensionsByKey === "object" ? data.baseDimensionsByKey : {};
    const dims = selectedTargetKey ? dimMap[selectedTargetKey] : null;
    const width = Math.max(1, Number(dims?.width || baseItem?.width || 1080));
    const height = Math.max(1, Number(dims?.height || baseItem?.height || 1080));
    return { width, height };
  }

  function updateDraft(patch) {
    if (!draftLayer) return;
    draftLayer = normalizeTextLayer({
      ...draftLayer,
      ...patch,
      stroke: { ...draftLayer.stroke, ...(patch.stroke || {}) },
      shadow: { ...draftLayer.shadow, ...(patch.shadow || {}) },
      updatedAt: Date.now()
    });
  }

  function render(container, data = {}) {
    if (!container) return;
    lastContainer = container;
    lastData = data;
    if (typeof data.textLayersEnabled === "boolean") {
      enabled = data.textLayersEnabled;
    }
    container.replaceChildren();

    const root = createEl(document, "section", "wb-text-layer-section");
    root.setAttribute("data-text-layer-panel", "true");

    const header = createEl(document, "div", "wb-text-layer__header");
    header.append(createEl(document, "h3", "wb-text-layer__title", "文字层排版与原图合成（画面与文案分离）"));
    const toggleLabel = createEl(document, "label", "wb-text-layer__toggle");
    const toggleInput = document.createElement("input");
    toggleInput.type = "checkbox";
    toggleInput.checked = enabled;
    toggleInput.setAttribute("data-text-layer-toggle", "true");
    toggleInput.addEventListener("change", () => {
      enabled = Boolean(toggleInput.checked);
      writeBoolPref(storage, TEXT_LAYER_TOGGLE_STORAGE_KEY, enabled);
      void onAction("toggle-text-layers", { enabled });
      render(lastContainer, { ...lastData, textLayersEnabled: enabled });
    });
    toggleLabel.append(toggleInput, createEl(document, "span", "", "启用文字层（画面与文案分离）"));
    header.append(toggleLabel);
    root.append(header);

    if (!enabled) {
      root.append(createEl(document, "p", "wb-text-layer__disabled", "文字层功能已关闭，画布与画廊按原有默认行为运行。"));
      container.append(root);
      return;
    }

    root.append(createEl(document, "p", "wb-text-layer__hint", "硬性边界：文字层只作排版导出，永不拼入 AI 提示词，也不会回喂给 AI 生图/精修/裂变。"));

    const { bases, activeBase, targetLayers, activeLayer } = resolveBaseAndLayers(data);

    // Base selector
    const baseRow = createEl(document, "div", "wb-text-layer__row");
    baseRow.append(createEl(document, "label", "wb-text-layer__label", "选择排版底图（已自动排除文字合成成品）"));
    const baseSelect = document.createElement("select");
    baseSelect.setAttribute("data-text-base-select", "true");
    if (!bases.length) {
      const opt = createEl(document, "option", "", "当前画布暂无可排版图片结果，请先生成或收藏图片");
      opt.value = "";
      baseSelect.append(opt);
    } else {
      for (const base of bases) {
        const key = buildTextLayerTargetKey(base);
        const opt = createEl(document, "option", "", `${itemDisplayName(base)}${base.width && base.height ? ` (${base.width}×${base.height})` : ""}`);
        opt.value = key;
        if (key === selectedTargetKey) opt.selected = true;
        baseSelect.append(opt);
      }
    }
    baseSelect.addEventListener("change", () => {
      selectedTargetKey = baseSelect.value;
      selectedLayerId = "";
      draftLayer = null;
      const picked = bases.find((b) => buildTextLayerTargetKey(b) === selectedTargetKey) || null;
      if (picked) void onAction("select-text-layer-base", { item: picked });
      render(lastContainer, lastData);
    });
    baseRow.append(baseSelect);
    root.append(baseRow);

    if (!activeBase) {
      container.append(root);
      return;
    }

    const baseDims = effectiveBaseDimensions(activeBase, data);
    root.append(createEl(document, "div", "wb-text-layer__dims", `底图原始导出分辨率：${baseDims.width} × ${baseDims.height} px（导出时按此原尺寸等比渲染）`));

    // Layer toolbar
    const layerBar = createEl(document, "div", "wb-text-layer__toolbar");
    const addBtn = createEl(document, "button", "wb-button", "新建文字层");
    addBtn.type = "button";
    addBtn.setAttribute("data-action", "new-text-layer");
    addBtn.addEventListener("click", () => {
      makeNewDraftForBase(activeBase, targetLayers.length);
      statusNotice = "已创建新文字层，可调整文案、系统字体、描边与阴影后保存或导出。";
      render(lastContainer, lastData);
    });
    layerBar.append(addBtn);

    for (const layer of targetLayers) {
      const chip = createEl(document, "button", "wb-button", `${layer.text.trim().slice(0, 10) || "空文案"} (${layer.visible ? "显示" : "隐藏"})`);
      chip.type = "button";
      chip.setAttribute("data-action", "select-text-layer");
      chip.setAttribute("data-layer-id", layer.layerId);
      chip.addEventListener("click", () => {
        selectedLayerId = layer.layerId;
        draftLayer = structuredClone(layer);
        render(lastContainer, lastData);
      });
      layerBar.append(chip);
    }
    root.append(layerBar);

    if (!activeLayer) {
      const emptyBox = createEl(document, "p", "wb-text-layer__empty", "当前底图尚无文字层，点击「新建文字层」开始排版。");
      root.append(emptyBox);
      container.append(root);
      return;
    }

    // Preview stage (proportional screen viewport; export uses full baseDims!)
    const previewWidth = 420;
    const previewHeight = Math.max(120, Math.round(previewWidth * (baseDims.height / baseDims.width)));
    const stage = createEl(document, "div", "wb-text-layer__stage");
    stage.setAttribute("data-text-stage", "true");
    stage.setAttribute("data-base-width", String(baseDims.width));
    stage.setAttribute("data-base-height", String(baseDims.height));
    stage.setAttribute("data-preview-width", String(previewWidth));
    stage.setAttribute("data-preview-height", String(previewHeight));
    stage.style.position = "relative";
    stage.style.width = `${previewWidth}px`;
    stage.style.height = `${previewHeight}px`;
    stage.style.border = "1px solid var(--hj-border, #3a404d)";
    stage.style.background = "#181b20";
    stage.style.overflow = "hidden";

    const layersToPreview = targetLayers.some((l) => l.layerId === activeLayer.layerId)
      ? targetLayers.map((l) => (l.layerId === activeLayer.layerId ? activeLayer : l))
      : [...targetLayers, activeLayer];

    for (const layer of layersToPreview.filter((l) => l.visible)) {
      const m = computeTextRenderMetrics(layer, {
        baseWidth: baseDims.width,
        baseHeight: baseDims.height,
        renderWidth: previewWidth,
        renderHeight: previewHeight
      });
      const isSelected = layer.layerId === activeLayer.layerId;
      const box = createEl(document, "div", "wb-text-layer__box", layer.text || "（输入文案）");
      box.setAttribute("data-text-layer-box", layer.layerId);
      box.setAttribute("data-selected", isSelected ? "true" : "false");
      box.style.position = "absolute";
      box.style.left = `${m.boxX.toFixed(1)}px`;
      box.style.top = `${m.boxY.toFixed(1)}px`;
      box.style.width = `${m.boxWidth.toFixed(1)}px`;
      box.style.height = `${m.boxHeight.toFixed(1)}px`;
      box.style.fontFamily = `"${layer.fontFamily}", sans-serif`;
      box.style.fontSize = `${m.fontSizePx.toFixed(1)}px`;
      box.style.fontWeight = layer.fontWeight;
      box.style.color = layer.color;
      box.style.textAlign = layer.align;
      box.style.border = isSelected ? "2px dashed #4ea1ff" : "1px dotted rgba(255,255,255,0.35)";
      box.style.cursor = "move";
      box.style.userSelect = "none";
      if (layer.shadow.enabled) {
        box.style.textShadow = `${m.shadowOffsetXPx.toFixed(1)}px ${m.shadowOffsetYPx.toFixed(1)}px ${m.shadowBlurPx.toFixed(1)}px ${layer.shadow.color}`;
      }
      if (layer.stroke.enabled && m.strokeWidthPx > 0) {
        box.style.webkitTextStroke = `${m.strokeWidthPx.toFixed(1)}px ${layer.stroke.color}`;
      }

      if (isSelected) {
        box.addEventListener("pointerdown", (startEvt) => {
          if (startEvt?.target?.getAttribute?.("data-text-layer-resize") === "true") return;
          const startX = Number(startEvt?.clientX || 0);
          const startY = Number(startEvt?.clientY || 0);
          const origX = activeLayer.x;
          const origY = activeLayer.y;
          const onMove = (moveEvt) => {
            const dx = (Number(moveEvt?.clientX || 0) - startX) / previewWidth;
            const dy = (Number(moveEvt?.clientY || 0) - startY) / previewHeight;
            updateDraft({
              x: Math.min(Math.max(0, origX + dx), Math.max(0, 1 - draftLayer.width)),
              y: Math.min(Math.max(0, origY + dy), Math.max(0, 1 - draftLayer.height))
            });
            box.style.left = `${(draftLayer.x * previewWidth).toFixed(1)}px`;
            box.style.top = `${(draftLayer.y * previewHeight).toFixed(1)}px`;
          };
          const onUp = () => {
            document.removeEventListener?.("pointermove", onMove);
            document.removeEventListener?.("pointerup", onUp);
            render(lastContainer, lastData);
          };
          document.addEventListener?.("pointermove", onMove);
          document.addEventListener?.("pointerup", onUp);
        });

        const handle = createEl(document, "span", "wb-text-layer__resize", "◢");
        handle.setAttribute("data-text-layer-resize", "true");
        handle.style.position = "absolute";
        handle.style.right = "0px";
        handle.style.bottom = "0px";
        handle.style.cursor = "nwse-resize";
        handle.addEventListener("pointerdown", (startEvt) => {
          startEvt?.stopPropagation?.();
          const startX = Number(startEvt?.clientX || 0);
          const startY = Number(startEvt?.clientY || 0);
          const origW = activeLayer.width;
          const origH = activeLayer.height;
          const onMove = (moveEvt) => {
            const dw = (Number(moveEvt?.clientX || 0) - startX) / previewWidth;
            const dh = (Number(moveEvt?.clientY || 0) - startY) / previewHeight;
            updateDraft({
              width: Math.min(Math.max(0.05, origW + dw), 1 - draftLayer.x),
              height: Math.min(Math.max(0.05, origH + dh), 1 - draftLayer.y)
            });
            box.style.width = `${(draftLayer.width * previewWidth).toFixed(1)}px`;
            box.style.height = `${(draftLayer.height * previewHeight).toFixed(1)}px`;
          };
          const onUp = () => {
            document.removeEventListener?.("pointermove", onMove);
            document.removeEventListener?.("pointerup", onUp);
            render(lastContainer, lastData);
          };
          document.addEventListener?.("pointermove", onMove);
          document.addEventListener?.("pointerup", onUp);
        });
        box.append(handle);
      }
      stage.append(box);
    }
    root.append(stage);

    // Inspector form
    const form = createEl(document, "div", "wb-text-layer__form");

    const textArea = document.createElement("textarea");
    textArea.rows = 3;
    textArea.value = activeLayer.text;
    textArea.setAttribute("data-field", "text");
    textArea.addEventListener("input", () => updateDraft({ text: textArea.value }));
    form.append(createEl(document, "label", "", "文案内容"), textArea);

    const fontSelect = document.createElement("select");
    fontSelect.setAttribute("data-field", "fontFamily");
    const hasPreset = SYSTEM_FONT_PRESETS.some((p) => p.id === activeLayer.fontFamily);
    for (const preset of SYSTEM_FONT_PRESETS) {
      const opt = createEl(document, "option", "", preset.label);
      opt.value = preset.id;
      if (preset.id === activeLayer.fontFamily) opt.selected = true;
      fontSelect.append(opt);
    }
    if (!hasPreset) {
      const customOpt = createEl(document, "option", "", activeLayer.fontFamily);
      customOpt.value = activeLayer.fontFamily;
      customOpt.selected = true;
      fontSelect.append(customOpt);
    }
    fontSelect.addEventListener("change", () => {
      updateDraft({ fontFamily: fontSelect.value });
      render(lastContainer, lastData);
    });
    form.append(createEl(document, "label", "", "系统字体"), fontSelect);

    const customFontInput = document.createElement("input");
    customFontInput.type = "text";
    customFontInput.value = activeLayer.fontFamily;
    customFontInput.placeholder = "或输入本地已安装系统字体名称";
    customFontInput.setAttribute("data-field", "customFontFamily");
    customFontInput.addEventListener("change", () => {
      if (customFontInput.value.trim()) {
        updateDraft({ fontFamily: customFontInput.value.trim() });
        render(lastContainer, lastData);
      }
    });
    form.append(createEl(document, "label", "", "自定义系统字体名"), customFontInput);

    const fontSizeInput = document.createElement("input");
    fontSizeInput.type = "number";
    fontSizeInput.min = "8";
    fontSizeInput.max = "1000";
    fontSizeInput.value = String(activeLayer.fontSize);
    fontSizeInput.setAttribute("data-field", "fontSize");
    fontSizeInput.addEventListener("change", () => {
      updateDraft({ fontSize: Number(fontSizeInput.value) || 64 });
      render(lastContainer, lastData);
    });
    form.append(createEl(document, "label", "", "字号（底图原像素）"), fontSizeInput);

    const weightSelect = document.createElement("select");
    weightSelect.setAttribute("data-field", "fontWeight");
    for (const weight of TEXT_FONT_WEIGHTS) {
      const opt = createEl(document, "option", "", weight === "bold" ? "加粗" : "常规");
      opt.value = weight;
      if (weight === activeLayer.fontWeight) opt.selected = true;
      weightSelect.append(opt);
    }
    weightSelect.addEventListener("change", () => {
      updateDraft({ fontWeight: weightSelect.value });
      render(lastContainer, lastData);
    });
    form.append(createEl(document, "label", "", "字重"), weightSelect);

    const colorInput = document.createElement("input");
    colorInput.type = "color";
    colorInput.value = activeLayer.color;
    colorInput.setAttribute("data-field", "color");
    colorInput.addEventListener("change", () => {
      updateDraft({ color: colorInput.value });
      render(lastContainer, lastData);
    });
    form.append(createEl(document, "label", "", "文字颜色"), colorInput);

    const alignSelect = document.createElement("select");
    alignSelect.setAttribute("data-field", "align");
    for (const align of TEXT_ALIGN_OPTIONS) {
      const label = align === "left" ? "左对齐" : align === "center" ? "居中对齐" : "右对齐";
      const opt = createEl(document, "option", "", label);
      opt.value = align;
      if (align === activeLayer.align) opt.selected = true;
      alignSelect.append(opt);
    }
    alignSelect.addEventListener("change", () => {
      updateDraft({ align: alignSelect.value });
      render(lastContainer, lastData);
    });
    form.append(createEl(document, "label", "", "对齐方式"), alignSelect);

    // Position & Size numeric inputs (synced with drag/resize)
    const xInput = document.createElement("input");
    xInput.type = "number";
    xInput.step = "0.01";
    xInput.value = String(Number(activeLayer.x.toFixed(3)));
    xInput.setAttribute("data-field", "x");
    xInput.addEventListener("change", () => { updateDraft({ x: Number(xInput.value) }); render(lastContainer, lastData); });

    const yInput = document.createElement("input");
    yInput.type = "number";
    yInput.step = "0.01";
    yInput.value = String(Number(activeLayer.y.toFixed(3)));
    yInput.setAttribute("data-field", "y");
    yInput.addEventListener("change", () => { updateDraft({ y: Number(yInput.value) }); render(lastContainer, lastData); });

    const wInput = document.createElement("input");
    wInput.type = "number";
    wInput.step = "0.01";
    wInput.value = String(Number(activeLayer.width.toFixed(3)));
    wInput.setAttribute("data-field", "width");
    wInput.addEventListener("change", () => { updateDraft({ width: Number(wInput.value) }); render(lastContainer, lastData); });

    const hInput = document.createElement("input");
    hInput.type = "number";
    hInput.step = "0.01";
    hInput.value = String(Number(activeLayer.height.toFixed(3)));
    hInput.setAttribute("data-field", "height");
    hInput.addEventListener("change", () => { updateDraft({ height: Number(hInput.value) }); render(lastContainer, lastData); });

    form.append(
      createEl(document, "label", "", "水平位置 X (0~1)"), xInput,
      createEl(document, "label", "", "垂直位置 Y (0~1)"), yInput,
      createEl(document, "label", "", "文本框宽 (0.05~1)"), wInput,
      createEl(document, "label", "", "文本框高 (0.05~1)"), hInput
    );

    // Stroke
    const strokeToggle = document.createElement("input");
    strokeToggle.type = "checkbox";
    strokeToggle.checked = activeLayer.stroke.enabled;
    strokeToggle.setAttribute("data-field", "strokeEnabled");
    strokeToggle.addEventListener("change", () => {
      updateDraft({ stroke: { enabled: Boolean(strokeToggle.checked) } });
      render(lastContainer, lastData);
    });
    const strokeColor = document.createElement("input");
    strokeColor.type = "color";
    strokeColor.value = activeLayer.stroke.color;
    strokeColor.setAttribute("data-field", "strokeColor");
    strokeColor.addEventListener("change", () => {
      updateDraft({ stroke: { color: strokeColor.value } });
      render(lastContainer, lastData);
    });
    const strokeWidth = document.createElement("input");
    strokeWidth.type = "number";
    strokeWidth.value = String(activeLayer.stroke.width);
    strokeWidth.setAttribute("data-field", "strokeWidth");
    strokeWidth.addEventListener("change", () => {
      updateDraft({ stroke: { width: Number(strokeWidth.value) || 0 } });
      render(lastContainer, lastData);
    });
    form.append(
      createEl(document, "label", "", "启用描边"), strokeToggle,
      createEl(document, "label", "", "描边颜色"), strokeColor,
      createEl(document, "label", "", "描边宽度（原像素）"), strokeWidth
    );

    // Shadow
    const shadowToggle = document.createElement("input");
    shadowToggle.type = "checkbox";
    shadowToggle.checked = activeLayer.shadow.enabled;
    shadowToggle.setAttribute("data-field", "shadowEnabled");
    shadowToggle.addEventListener("change", () => {
      updateDraft({ shadow: { enabled: Boolean(shadowToggle.checked) } });
      render(lastContainer, lastData);
    });
    const shadowColor = document.createElement("input");
    shadowColor.type = "text";
    shadowColor.value = activeLayer.shadow.color;
    shadowColor.setAttribute("data-field", "shadowColor");
    shadowColor.addEventListener("change", () => {
      updateDraft({ shadow: { color: shadowColor.value } });
      render(lastContainer, lastData);
    });
    const shadowBlur = document.createElement("input");
    shadowBlur.type = "number";
    shadowBlur.value = String(activeLayer.shadow.blur);
    shadowBlur.setAttribute("data-field", "shadowBlur");
    shadowBlur.addEventListener("change", () => {
      updateDraft({ shadow: { blur: Number(shadowBlur.value) || 0 } });
      render(lastContainer, lastData);
    });
    form.append(
      createEl(document, "label", "", "启用阴影"), shadowToggle,
      createEl(document, "label", "", "阴影颜色"), shadowColor,
      createEl(document, "label", "", "阴影模糊（原像素）"), shadowBlur
    );

    const exportTitleInput = document.createElement("input");
    exportTitleInput.type = "text";
    exportTitleInput.placeholder = "导出成品名称（可选，留空自动按底图+文案命名）";
    exportTitleInput.value = exportTitle;
    exportTitleInput.setAttribute("data-field", "exportTitle");
    exportTitleInput.addEventListener("input", () => { exportTitle = exportTitleInput.value; });
    form.append(createEl(document, "label", "", "导出版本名称"), exportTitleInput);

    root.append(form);

    // Actions
    const actions = createEl(document, "div", "wb-text-layer__actions");
    const saveBtn = createEl(document, "button", "wb-button", "保存文字层到项目");
    saveBtn.type = "button";
    saveBtn.setAttribute("data-action", "save-text-layer");
    saveBtn.addEventListener("click", () => {
      void onAction("save-text-layer", { layer: structuredClone(draftLayer) });
    });

    const deleteBtn = createEl(document, "button", "wb-button", "删除当前文字层");
    deleteBtn.type = "button";
    deleteBtn.setAttribute("data-action", "delete-text-layer");
    deleteBtn.addEventListener("click", () => {
      const idToDelete = draftLayer.layerId;
      draftLayer = null;
      selectedLayerId = "";
      void onAction("delete-text-layer", { layerId: idToDelete });
    });

    const exportBtn = createEl(document, "button", "wb-button", "按原图分辨率导出合成图到画廊");
    exportBtn.type = "button";
    exportBtn.setAttribute("data-action", "export-text-composite");
    exportBtn.addEventListener("click", () => {
      const composedLayers = targetLayers.some((l) => l.layerId === draftLayer.layerId)
        ? targetLayers.map((l) => (l.layerId === draftLayer.layerId ? draftLayer : l))
        : [...targetLayers, draftLayer];
      void onAction("export-text-composite", {
        baseItem: activeBase,
        layers: composedLayers.map((l) => structuredClone(l)),
        title: exportTitle.trim() || undefined
      });
    });

    actions.append(saveBtn, deleteBtn, exportBtn);
    root.append(actions);

    if (statusNotice) {
      root.append(createEl(document, "p", "wb-text-layer__status", statusNotice));
    }

    container.append(root);
  }

  return Object.freeze({
    render,
    isEnabled: () => enabled,
    setEnabled(next) {
      enabled = Boolean(next);
      writeBoolPref(storage, TEXT_LAYER_TOGGLE_STORAGE_KEY, enabled);
    }
  });
}
