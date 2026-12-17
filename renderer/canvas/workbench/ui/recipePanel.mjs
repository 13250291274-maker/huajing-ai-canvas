import {
  RECIPE_CATEGORIES,
  PROMPT_VARIABLE_SLOTS,
  createBuiltinSampleRecipes,
  extractPromptVariables,
  renderFinalRecipePrompt,
  renderRecipePrompt
} from "../domain/creationRecipe.mjs";
import {
  BRAND_PALETTE_TOGGLE_STORAGE_KEY,
  DEFAULT_PALETTE_COLORS,
  MAX_PALETTE_COLORS,
  MIN_PALETTE_COLORS,
  extractPaletteFromBlob,
  normalizeBrandPalette,
  normalizeHexColor
} from "../domain/brandPalette.mjs";
import { summarizeRecipeBatch } from "../services/recipeBatchService.mjs";
import { FISSION_PRESETS, planSizeFission } from "../domain/sizeFissionPlanner.mjs";

const ENHANCED_STORAGE_KEY = "jsb.workbench.recipe-enhanced.v1";
const SIZE_FISSION_STORAGE_KEY = "jsb.workbench.size-fission.v1";

const STAGE_LABELS = Object.freeze({
  pending: "排队中",
  "image-imported": "已导入",
  generating: "生成中",
  refining: "精修中",
  composing: "合成中",
  archiving: "归档中",
  completed: "已完成",
  failed: "失败",
  paused: "已暂停",
  "submission-unknown": "待确认（上游可能已提交，不自动重提）",
  cancelled: "已取消"
});

function createEl(document, tag, className = "", text = undefined) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  return el;
}

function createField(document, labelText, control) {
  const wrap = createEl(document, "label", "wb-field");
  wrap.append(createEl(document, "span", "wb-field__label", labelText), control);
  return wrap;
}

function readBooleanPreference(storage, key, fallback = true) {
  try {
    const raw = storage?.getItem?.(key);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {}
  return fallback;
}

function writeBooleanPreference(storage, key, value) {
  try {
    storage?.setItem?.(key, value ? "true" : "false");
  } catch {}
}

export function createRecipePanel({
  document = globalThis.document,
  storage = globalThis.localStorage,
  onAction = () => {},
  extractPalette = extractPaletteFromBlob
} = {}) {
  const builtinSamples = createBuiltinSampleRecipes();
  const draft = {
    enhancedMode: readBooleanPreference(storage, ENHANCED_STORAGE_KEY, true),
    sizeFissionEnabled: readBooleanPreference(storage, SIZE_FISSION_STORAGE_KEY, true),
    brandPaletteEnabled: readBooleanPreference(storage, BRAND_PALETTE_TOGGLE_STORAGE_KEY, true),
    editingRecipeId: null,
    selectedRecipeId: null,
    categoryFilter: "全部",
    recipeName: "新配方",
    category: "通用",
    model: "",
    promptTemplate: "{{产品名}} {{卖点}} {{背景}}",
    negativePrompt: "",
    aspectRatio: "auto",
    width: "",
    height: "",
    referenceStrength: "0.7",
    enableRefinement: false,
    refinementRows: "2",
    refinementCols: "2",
    refinementOverlap: "64",
    refinementPrompt: "",
    compositionMode: "strict",
    compositionFeather: "0",
    compositionOpacity: "1",
    variableValues: {},
    pendingCancelKey: null,
    selectedCanvasGroupId: "",
    batchItems: [],
    fissionPresets: new Set(["1:1", "3:4", "16:9"]),
    fissionCustomWidth: "",
    fissionCustomHeight: "",
    fissionFillMode: "",
    fissionAllowScaleDown: true,
    fissionSafeZone: { x: 15, y: 15, width: 70, height: 70 },
    paletteConstraintEnabled: false,
    paletteColors: [],
    paletteSourceName: "",
    paletteColorCount: String(DEFAULT_PALETTE_COLORS),
    paletteFile: null,
    paletteStatus: ""
  };

  function loadRecipeIntoForm(recipe) {
    if (!recipe) return;
    draft.editingRecipeId = recipe.isBuiltInSample ? null : recipe.recipeId;
    draft.recipeName = recipe.isBuiltInSample ? `${recipe.name}-自定义` : (recipe.name || "");
    draft.category = RECIPE_CATEGORIES.includes(recipe.category) ? recipe.category : "通用";
    draft.model = recipe.generation?.model || "";
    draft.promptTemplate = recipe.generation?.promptTemplate || "";
    draft.negativePrompt = recipe.generation?.negativePrompt || "";
    draft.aspectRatio = recipe.generation?.aspectRatio || "auto";
    draft.width = recipe.generation?.width ? String(recipe.generation.width) : "";
    draft.height = recipe.generation?.height ? String(recipe.generation.height) : "";
    draft.referenceStrength = String(recipe.generation?.referenceStrength ?? 0.7);
    draft.enableRefinement = Boolean(recipe.refinement?.enabled);
    draft.refinementRows = String(recipe.refinement?.rows ?? 2);
    draft.refinementCols = String(recipe.refinement?.cols ?? 2);
    draft.refinementOverlap = String(recipe.refinement?.overlap ?? 64);
    draft.refinementPrompt = recipe.refinement?.prompt || "";
    draft.compositionMode = recipe.composition?.mode || recipe.refinement?.compositionMode || "strict";
    draft.compositionFeather = String(recipe.composition?.featherWidth ?? recipe.refinement?.featherWidth ?? 0);
    draft.compositionOpacity = String(recipe.composition?.blendOpacity ?? 1);
    const bp = normalizeBrandPalette(recipe.brandPalette);
    draft.paletteConstraintEnabled = bp.enabled;
    draft.paletteColors = bp.colors.slice();
    draft.paletteSourceName = bp.sourceName || "";
    draft.paletteStatus = bp.colors.length ? `已加载 ${bp.colors.length} 个品牌主色` : "";
  }

  function buildSavePayload() {
    const parsedWidth = Number(draft.width);
    const parsedHeight = Number(draft.height);
    const parsedStrength = Number(draft.referenceStrength);
    const parsedRows = Number(draft.refinementRows);
    const parsedCols = Number(draft.refinementCols);
    const parsedOverlap = Number(draft.refinementOverlap);
    const parsedFeather = Number(draft.compositionFeather);
    const parsedOpacity = Number(draft.compositionOpacity);

    return {
      name: draft.recipeName,
      category: draft.category,
      generation: {
        model: draft.model,
        promptTemplate: draft.promptTemplate,
        negativePrompt: draft.negativePrompt,
        aspectRatio: draft.aspectRatio,
        aspectRatioEnabled: draft.aspectRatio !== "auto",
        width: Number.isSafeInteger(parsedWidth) && parsedWidth >= 64 ? parsedWidth : null,
        height: Number.isSafeInteger(parsedHeight) && parsedHeight >= 64 ? parsedHeight : null,
        referenceStrength: Number.isFinite(parsedStrength) ? Math.min(1, Math.max(0, parsedStrength)) : 0.7
      },
      refinement: {
        enabled: draft.enableRefinement,
        mode: draft.enableRefinement ? "grid" : "off",
        rows: Number.isSafeInteger(parsedRows) && parsedRows >= 1 && parsedRows <= 4 ? parsedRows : 2,
        cols: Number.isSafeInteger(parsedCols) && parsedCols >= 1 && parsedCols <= 4 ? parsedCols : 2,
        overlap: Number.isSafeInteger(parsedOverlap) && parsedOverlap >= 0 ? parsedOverlap : 64,
        prompt: draft.refinementPrompt,
        compositionMode: draft.compositionMode === "context" ? "context" : "strict",
        featherWidth: Number.isSafeInteger(parsedFeather) && parsedFeather >= 0 ? parsedFeather : 0
      },
      composition: {
        mode: draft.compositionMode === "context" ? "context" : "strict",
        featherWidth: Number.isSafeInteger(parsedFeather) && parsedFeather >= 0 ? parsedFeather : 0,
        blendOpacity: Number.isFinite(parsedOpacity) ? Math.min(1, Math.max(0, parsedOpacity)) : 1,
        preserveAlpha: true
      },
      brandPalette: normalizeBrandPalette({
        enabled: draft.paletteConstraintEnabled,
        colors: draft.paletteColors,
        sourceName: draft.paletteSourceName
      })
    };
  }

  function render(container, data = {}) {
    if (!container?.replaceChildren) return;
    if (typeof data.recipeEnhancedEnabled === "boolean") {
      draft.enhancedMode = data.recipeEnhancedEnabled;
    }
    if (typeof data.sizeFissionEnabled === "boolean") {
      draft.sizeFissionEnabled = data.sizeFissionEnabled;
    }
    if (typeof data.brandPaletteEnabled === "boolean") {
      draft.brandPaletteEnabled = data.brandPaletteEnabled;
    }
    const userRecipes = Array.isArray(data.creationRecipes) ? data.creationRecipes : [];
    const sampleRecipes = Array.isArray(data.builtinSampleRecipes) ? data.builtinSampleRecipes : builtinSamples;
    const allRecipes = draft.enhancedMode ? [...userRecipes, ...sampleRecipes] : userRecipes;
    const batches = Array.isArray(data.recipeBatches) ? data.recipeBatches : [];

    if (!allRecipes.some((r) => r?.recipeId === draft.selectedRecipeId)) {
      draft.selectedRecipeId = allRecipes[0]?.recipeId || null;
    }
    const selectedRecipe = allRecipes.find((r) => r?.recipeId === draft.selectedRecipeId) || null;

    const section = createEl(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "创作配方与批量套娃");

    const headerRow = createEl(document, "div", "wb-studio-actions");
    const toggleLabel = createEl(document, "label", "wb-feature-settings__row");
    const toggleInput = createEl(document, "input", "wb-feature-settings__checkbox");
    toggleInput.type = "checkbox";
    toggleInput.checked = draft.enhancedMode;
    toggleInput.setAttribute("data-recipe-enhanced-toggle", "");
    toggleInput.addEventListener("change", () => {
      draft.enhancedMode = toggleInput.checked;
      writeBooleanPreference(storage, ENHANCED_STORAGE_KEY, draft.enhancedMode);
      render(container, data);
    });
    toggleLabel.append(createEl(document, "span", "wb-feature-settings__label", "配方增强模式（分类/完整参数/变量预览/示例）"), toggleInput);

    const fissionToggleLabel = createEl(document, "label", "wb-feature-settings__row");
    const fissionToggleInput = createEl(document, "input", "wb-feature-settings__checkbox");
    fissionToggleInput.type = "checkbox";
    fissionToggleInput.checked = draft.sizeFissionEnabled;
    fissionToggleInput.setAttribute("data-size-fission-toggle", "");
    fissionToggleInput.addEventListener("change", () => {
      draft.sizeFissionEnabled = fissionToggleInput.checked;
      writeBooleanPreference(storage, SIZE_FISSION_STORAGE_KEY, draft.sizeFissionEnabled);
      render(container, data);
    });
    fissionToggleLabel.append(createEl(document, "span", "wb-feature-settings__label", "开启一键尺寸裂变"), fissionToggleInput);

    const paletteToggleLabel = createEl(document, "label", "wb-feature-settings__row");
    const paletteToggleInput = createEl(document, "input", "wb-feature-settings__checkbox");
    paletteToggleInput.type = "checkbox";
    paletteToggleInput.checked = draft.brandPaletteEnabled;
    paletteToggleInput.setAttribute("data-brand-palette-toggle", "");
    paletteToggleInput.addEventListener("change", () => {
      draft.brandPaletteEnabled = paletteToggleInput.checked;
      writeBooleanPreference(storage, BRAND_PALETTE_TOGGLE_STORAGE_KEY, draft.brandPaletteEnabled);
      render(container, data);
    });
    paletteToggleLabel.append(createEl(document, "span", "wb-feature-settings__label", "开启品牌风格锁定（轻量色板）"), paletteToggleInput);
    headerRow.append(toggleLabel, fissionToggleLabel, paletteToggleLabel);

    section.append(
      createEl(document, "h3", "wb-content__title", "创作配方（一键复用配置）"),
      createEl(document, "p", "wb-content__copy", "将模型、提示词模板、尺寸、参考强度及精修合成参数保存为配方，支持变量槽位与 JSON 导入导出。"),
      headerRow
    );

    const captureCard = createEl(document, "section", "wb-studio-card");
    captureCard.append(createEl(
      document,
      "h4",
      "wb-studio-card__title",
      draft.editingRecipeId ? `编辑配方：${draft.recipeName}` : "新建 / 提取当前项目为配方"
    ));

    const nameInput = createEl(document, "input", "wb-input");
    nameInput.type = "text";
    nameInput.value = draft.recipeName;
    nameInput.setAttribute("data-recipe-name", "");
    nameInput.addEventListener("input", () => { draft.recipeName = nameInput.value; });

    const promptInput = createEl(document, "textarea", "wb-input");
    promptInput.rows = 3;
    promptInput.value = draft.promptTemplate;
    promptInput.setAttribute("data-recipe-prompt", "");
    promptInput.addEventListener("input", () => { draft.promptTemplate = promptInput.value; });

    if (!draft.enhancedMode) {
      const saveBtn = createEl(document, "button", "wb-button", "保存为新配方");
      saveBtn.type = "button";
      saveBtn.setAttribute("data-action", "save-creation-recipe");
      saveBtn.addEventListener("click", () => void onAction("save-creation-recipe", {
        name: draft.recipeName,
        promptTemplate: draft.promptTemplate,
        enableRefinement: draft.enableRefinement
      }));
      const extractBtn = createEl(document, "button", "wb-button wb-button--quiet", "从当前画布提取配方");
      extractBtn.type = "button";
      extractBtn.setAttribute("data-action", "extract-creation-recipe");
      extractBtn.addEventListener("click", () => void onAction("extract-creation-recipe", { name: draft.recipeName }));
      const btnRow = createEl(document, "div", "wb-studio-actions");
      btnRow.append(saveBtn, extractBtn);
      captureCard.append(nameInput, promptInput, btnRow);
      section.append(captureCard);
    } else {
      const catSelect = createEl(document, "select", "wb-input");
      catSelect.setAttribute("data-recipe-category", "");
      for (const cat of RECIPE_CATEGORIES) {
        const opt = createEl(document, "option", "", cat);
        opt.value = cat;
        catSelect.append(opt);
      }
      catSelect.value = draft.category;
      catSelect.addEventListener("change", () => { draft.category = catSelect.value; });

      const modelInput = createEl(document, "input", "wb-input");
      modelInput.type = "text";
      modelInput.placeholder = "留空沿用当前默认模型";
      modelInput.value = draft.model;
      modelInput.setAttribute("data-recipe-model", "");
      modelInput.addEventListener("input", () => { draft.model = modelInput.value; });

      const slotBar = createEl(document, "div", "wb-studio-actions");
      slotBar.append(createEl(document, "span", "wb-content__copy", "插入变量槽位："));
      for (const slot of PROMPT_VARIABLE_SLOTS) {
        const chip = createEl(document, "button", "wb-button wb-button--quiet", `{{${slot}}}`);
        chip.type = "button";
        chip.setAttribute("data-insert-slot", slot);
        chip.addEventListener("click", () => {
          const token = `{{${slot}}}`;
          draft.promptTemplate = draft.promptTemplate ? `${draft.promptTemplate} ${token}` : token;
          promptInput.value = draft.promptTemplate;
        });
        slotBar.append(chip);
      }

      const negInput = createEl(document, "input", "wb-input");
      negInput.type = "text";
      negInput.placeholder = "负面提示词（可选）";
      negInput.value = draft.negativePrompt;
      negInput.setAttribute("data-recipe-negative-prompt", "");
      negInput.addEventListener("input", () => { draft.negativePrompt = negInput.value; });

      const ratioSelect = createEl(document, "select", "wb-input");
      ratioSelect.setAttribute("data-recipe-aspect-ratio", "");
      for (const ratio of ["auto", "1:1", "3:4", "4:3", "16:9", "9:16"]) {
        const opt = createEl(document, "option", "", ratio === "auto" ? "沿用原比例 (auto)" : ratio);
        opt.value = ratio;
        ratioSelect.append(opt);
      }
      ratioSelect.value = draft.aspectRatio;
      ratioSelect.addEventListener("change", () => { draft.aspectRatio = ratioSelect.value; });

      const widthInput = createEl(document, "input", "wb-input");
      widthInput.type = "number";
      widthInput.placeholder = "宽 (可选)";
      widthInput.value = draft.width;
      widthInput.setAttribute("data-recipe-width", "");
      widthInput.addEventListener("input", () => { draft.width = widthInput.value; });

      const heightInput = createEl(document, "input", "wb-input");
      heightInput.type = "number";
      heightInput.placeholder = "高 (可选)";
      heightInput.value = draft.height;
      heightInput.setAttribute("data-recipe-height", "");
      heightInput.addEventListener("input", () => { draft.height = heightInput.value; });

      const strengthInput = createEl(document, "input", "wb-input");
      strengthInput.type = "number";
      strengthInput.step = "0.05";
      strengthInput.min = "0";
      strengthInput.max = "1";
      strengthInput.value = draft.referenceStrength;
      strengthInput.setAttribute("data-recipe-ref-strength", "");
      strengthInput.addEventListener("input", () => { draft.referenceStrength = strengthInput.value; });

      const refToggle = createEl(document, "input", "wb-feature-settings__checkbox");
      refToggle.type = "checkbox";
      refToggle.checked = draft.enableRefinement;
      refToggle.setAttribute("data-recipe-refinement-enabled", "");
      refToggle.addEventListener("change", () => {
        draft.enableRefinement = refToggle.checked;
        render(container, data);
      });

      const refRows = createEl(document, "input", "wb-input");
      refRows.type = "number";
      refRows.min = "1";
      refRows.max = "4";
      refRows.value = draft.refinementRows;
      refRows.setAttribute("data-recipe-refinement-rows", "");
      refRows.addEventListener("input", () => { draft.refinementRows = refRows.value; });

      const refCols = createEl(document, "input", "wb-input");
      refCols.type = "number";
      refCols.min = "1";
      refCols.max = "4";
      refCols.value = draft.refinementCols;
      refCols.setAttribute("data-recipe-refinement-cols", "");
      refCols.addEventListener("input", () => { draft.refinementCols = refCols.value; });

      const refOverlap = createEl(document, "input", "wb-input");
      refOverlap.type = "number";
      refOverlap.min = "0";
      refOverlap.max = "512";
      refOverlap.value = draft.refinementOverlap;
      refOverlap.setAttribute("data-recipe-refinement-overlap", "");
      refOverlap.addEventListener("input", () => { draft.refinementOverlap = refOverlap.value; });

      const refPrompt = createEl(document, "input", "wb-input");
      refPrompt.type = "text";
      refPrompt.placeholder = "切片精修提示词（可选）";
      refPrompt.value = draft.refinementPrompt;
      refPrompt.setAttribute("data-recipe-refinement-prompt", "");
      refPrompt.addEventListener("input", () => { draft.refinementPrompt = refPrompt.value; });

      const compModeSelect = createEl(document, "select", "wb-input");
      compModeSelect.setAttribute("data-recipe-comp-mode", "");
      for (const [val, txt] of [["strict", "严格像素贴合 (strict)"], ["context", "上下文融合 (context)"]]) {
        const opt = createEl(document, "option", "", txt);
        opt.value = val;
        compModeSelect.append(opt);
      }
      compModeSelect.value = draft.compositionMode;
      compModeSelect.addEventListener("change", () => { draft.compositionMode = compModeSelect.value; });

      const compFeather = createEl(document, "input", "wb-input");
      compFeather.type = "number";
      compFeather.min = "0";
      compFeather.max = "4096";
      compFeather.value = draft.compositionFeather;
      compFeather.setAttribute("data-recipe-comp-feather", "");
      compFeather.addEventListener("input", () => { draft.compositionFeather = compFeather.value; });

      const compOpacity = createEl(document, "input", "wb-input");
      compOpacity.type = "number";
      compOpacity.step = "0.05";
      compOpacity.min = "0";
      compOpacity.max = "1";
      compOpacity.value = draft.compositionOpacity;
      compOpacity.setAttribute("data-recipe-comp-opacity", "");
      compOpacity.addEventListener("input", () => { draft.compositionOpacity = compOpacity.value; });

      const grid = createEl(document, "div", "wb-studio-grid");
      grid.append(
        createField(document, "配方名称", nameInput),
        createField(document, "分类", catSelect),
        createField(document, "模型", modelInput),
        createField(document, "参考图强度 (0–1)", strengthInput),
        createField(document, "比例", ratioSelect),
        createField(document, "自定义宽", widthInput),
        createField(document, "自定义高", heightInput),
        createField(document, "合成模式", compModeSelect),
        createField(document, "羽化宽度 (px)", compFeather),
        createField(document, "合成透明度 (0–1)", compOpacity)
      );

      const refBox = createEl(document, "div", "wb-studio-actions");
      const refToggleWrap = createEl(document, "label", "wb-feature-settings__row");
      refToggleWrap.append(createEl(document, "span", "wb-feature-settings__label", "启用切片精修"), refToggle);
      refBox.append(refToggleWrap);
      if (draft.enableRefinement) {
        refBox.append(
          createField(document, "行", refRows),
          createField(document, "列", refCols),
          createField(document, "重叠(px)", refOverlap),
          createField(document, "精修提示词", refPrompt)
        );
      }

      const btnRow = createEl(document, "div", "wb-studio-actions");
      if (draft.editingRecipeId) {
        const updateBtn = createEl(document, "button", "wb-button", "保存修改");
        updateBtn.type = "button";
        updateBtn.setAttribute("data-action", "update-creation-recipe");
        updateBtn.addEventListener("click", () => {
          const recipeId = draft.editingRecipeId;
          draft.editingRecipeId = null;
          void onAction("update-creation-recipe", { recipeId, patch: buildSavePayload() });
        });
        const cancelEditBtn = createEl(document, "button", "wb-button wb-button--quiet", "取消编辑");
        cancelEditBtn.type = "button";
        cancelEditBtn.addEventListener("click", () => {
          draft.editingRecipeId = null;
          render(container, data);
        });
        btnRow.append(updateBtn, cancelEditBtn);
      }
      const saveBtn = createEl(document, "button", "wb-button", "保存为新配方");
      saveBtn.type = "button";
      saveBtn.setAttribute("data-action", "save-creation-recipe");
      saveBtn.addEventListener("click", () => void onAction("save-creation-recipe", buildSavePayload()));

      const extractBtn = createEl(document, "button", "wb-button wb-button--quiet", "从当前画布提取配方");
      extractBtn.type = "button";
      extractBtn.setAttribute("data-action", "extract-creation-recipe");
      extractBtn.addEventListener("click", () => void onAction("extract-creation-recipe", {
        name: draft.recipeName,
        category: draft.category
      }));
      btnRow.append(saveBtn, extractBtn);

      const finalPromptPreviewEl = createEl(document, "p", "wb-content__copy", "");
      finalPromptPreviewEl.setAttribute("data-recipe-final-prompt-preview", "");
      const refreshFinalPromptPreview = () => {
        const previewPalette = normalizeBrandPalette({
          enabled: draft.paletteConstraintEnabled,
          colors: draft.paletteColors,
          sourceName: draft.paletteSourceName
        });
        const finalText = renderFinalRecipePrompt({
          generation: { promptTemplate: draft.promptTemplate },
          brandPalette: previewPalette
        }, draft.variableValues);
        if (previewPalette.enabled && previewPalette.colors.length > 0) {
          finalPromptPreviewEl.textContent = `最终发送完整提示词预览（含色板约束）：${finalText}`;
        } else {
          finalPromptPreviewEl.textContent = `未勾选色板约束（提示词原样发送，不附加色板文字）：${finalText}`;
        }
      };
      promptInput.addEventListener("input", () => { refreshFinalPromptPreview(); });

      let paletteSection = null;
      if (draft.brandPaletteEnabled) {
        paletteSection = createEl(document, "div", "wb-studio-card");
        paletteSection.setAttribute("data-brand-palette-section", "");
        paletteSection.append(createEl(document, "h5", "wb-studio-card__title", "品牌风格锁定（轻量版 · 本地色板提取，不调 AI、不做自动校色）"));

        const paletteFileInput = createEl(document, "input", "wb-input");
        paletteFileInput.type = "file";
        paletteFileInput.accept = "image/*";
        paletteFileInput.setAttribute("data-palette-file", "");
        paletteFileInput.addEventListener("change", () => {
          const picked = paletteFileInput.files?.[0] || null;
          draft.paletteFile = picked;
          if (picked?.name) draft.paletteSourceName = picked.name;
        });

        const countSelect = createEl(document, "select", "wb-input");
        countSelect.setAttribute("data-palette-count", "");
        for (let count = MIN_PALETTE_COLORS; count <= MAX_PALETTE_COLORS; count += 1) {
          const opt = createEl(document, "option", "", `${count} 色`);
          opt.value = String(count);
          countSelect.append(opt);
        }
        countSelect.value = draft.paletteColorCount;
        countSelect.addEventListener("change", () => {
          draft.paletteColorCount = countSelect.value;
        });

        const extractPaletteBtn = createEl(document, "button", "wb-button wb-button--quiet", "本地提取主色板");
        extractPaletteBtn.type = "button";
        extractPaletteBtn.setAttribute("data-action", "extract-brand-palette");
        extractPaletteBtn.addEventListener("click", async () => {
          if (!draft.paletteFile) {
            draft.paletteStatus = "请先选择一张本地参考图，再提取主色板。";
            render(container, data);
            return;
          }
          try {
            const res = await extractPalette(draft.paletteFile, { colorCount: Number(draft.paletteColorCount) || DEFAULT_PALETTE_COLORS });
            draft.paletteColors = Array.isArray(res?.colors) ? res.colors.slice(0, MAX_PALETTE_COLORS) : [];
            draft.paletteSourceName = draft.paletteFile?.name || draft.paletteSourceName;
            draft.paletteStatus = draft.paletteColors.length
              ? `已在本地提取 ${draft.paletteColors.length} 个主色（不调用 AI）。`
              : "未能从图片中提取到主色。";
          } catch (error) {
            draft.paletteStatus = error instanceof Error ? error.message : "本地色板提取失败。";
          }
          render(container, data);
        });

        const clearPaletteBtn = createEl(document, "button", "wb-button wb-button--quiet", "清空色板");
        clearPaletteBtn.type = "button";
        clearPaletteBtn.setAttribute("data-action", "clear-brand-palette");
        clearPaletteBtn.addEventListener("click", () => {
          draft.paletteColors = [];
          draft.paletteConstraintEnabled = false;
          draft.paletteSourceName = "";
          draft.paletteStatus = "已清空色板。";
          render(container, data);
        });

        const addHexInput = createEl(document, "input", "wb-input");
        addHexInput.type = "text";
        addHexInput.placeholder = "#RRGGBB";
        addHexInput.setAttribute("data-palette-hex-input", "");
        const addHexBtn = createEl(document, "button", "wb-button wb-button--quiet", "添加 HEX");
        addHexBtn.type = "button";
        addHexBtn.setAttribute("data-action", "add-palette-hex");
        addHexBtn.addEventListener("click", () => {
          const normalized = normalizeHexColor(addHexInput.value);
          if (!normalized) {
            draft.paletteStatus = "请输入有效 HEX 颜色，例如 #D94E28。";
          } else if (!draft.paletteColors.includes(normalized) && draft.paletteColors.length < MAX_PALETTE_COLORS) {
            draft.paletteColors.push(normalized);
            draft.paletteStatus = `已添加色值 ${normalized}`;
          }
          render(container, data);
        });

        const extractControls = createEl(document, "div", "wb-studio-actions");
        extractControls.append(
          createField(document, "参考图", paletteFileInput),
          createField(document, "主色数量", countSelect),
          extractPaletteBtn,
          clearPaletteBtn,
          addHexInput,
          addHexBtn
        );
        paletteSection.append(extractControls);

        const swatchesWrap = createEl(document, "div", "wb-studio-actions");
        swatchesWrap.setAttribute("data-palette-swatches", "");
        if (draft.paletteColors.length) {
          for (const hex of draft.paletteColors) {
            const chip = createEl(document, "span", "wb-palette-chip", "");
            chip.setAttribute("data-palette-swatch", hex);
            const block = createEl(document, "span", "wb-palette-swatch", "  ");
            if (block.style) {
              block.style.display = "inline-block";
              block.style.width = "14px";
              block.style.height = "14px";
              block.style.backgroundColor = hex;
              block.style.marginRight = "4px";
            }
            const copyBtn = createEl(document, "button", "wb-button wb-button--quiet", `复制 ${hex}`);
            copyBtn.type = "button";
            copyBtn.setAttribute("data-palette-copy", hex);
            copyBtn.addEventListener("click", () => {
              try { void globalThis.navigator?.clipboard?.writeText?.(hex); } catch {}
              draft.paletteStatus = `已复制色值 ${hex}`;
              render(container, data);
            });
            chip.append(block, copyBtn);
            swatchesWrap.append(chip);
          }
        } else {
          swatchesWrap.append(createEl(document, "span", "wb-content__copy", "暂无主色板（可选参考图本地提取 5-8 色）"));
        }
        paletteSection.append(swatchesWrap);

        const constraintToggleWrap = createEl(document, "label", "wb-feature-settings__row");
        const constraintCheckbox = createEl(document, "input", "wb-feature-settings__checkbox");
        constraintCheckbox.type = "checkbox";
        constraintCheckbox.checked = draft.paletteConstraintEnabled;
        constraintCheckbox.setAttribute("data-recipe-palette-enabled", "");
        constraintCheckbox.addEventListener("change", () => {
          draft.paletteConstraintEnabled = Boolean(constraintCheckbox.checked);
          refreshFinalPromptPreview();
          render(container, data);
        });
        constraintToggleWrap.append(
          createEl(document, "span", "wb-feature-settings__label", "色板约束（勾选后将主色板文字附在提示词末尾发送；不勾选时原样发送）"),
          constraintCheckbox
        );
        paletteSection.append(constraintToggleWrap);
        if (draft.paletteStatus) {
          const st = createEl(document, "p", "wb-content__copy", draft.paletteStatus);
          st.setAttribute("data-palette-status", "");
          paletteSection.append(st);
        }
      }

      refreshFinalPromptPreview();

      captureCard.append(
        grid,
        createField(document, "提示词模板（支持 {{产品名}} / {{卖点}} / {{背景}}，无变量则原样发送）", promptInput),
        slotBar,
        createField(document, "负面提示词", negInput),
        refBox,
        ...(paletteSection ? [paletteSection] : []),
        finalPromptPreviewEl,
        btnRow
      );
      section.append(captureCard);
    }

    const listCard = createEl(document, "section", "wb-studio-card");
    listCard.append(createEl(document, "h4", "wb-studio-card__title", `配方库 (${allRecipes.length})`));

    if (draft.enhancedMode) {
      const filterRow = createEl(document, "div", "wb-studio-actions");
      for (const cat of ["全部", ...RECIPE_CATEGORIES]) {
        const filterBtn = createEl(document, "button", "wb-button wb-button--quiet", cat);
        filterBtn.type = "button";
        filterBtn.setAttribute("data-recipe-filter", cat);
        filterBtn.setAttribute("aria-pressed", String(draft.categoryFilter === cat));
        filterBtn.addEventListener("click", () => {
          draft.categoryFilter = cat;
          render(container, data);
        });
        filterRow.append(filterBtn);
      }

      const importInput = createEl(document, "input", "wb-input");
      importInput.type = "file";
      importInput.accept = ".json,application/json";
      importInput.setAttribute("data-recipe-import-file", "");
      importInput.addEventListener("change", () => {
        const file = importInput.files?.[0];
        if (!file || typeof file.text !== "function") return;
        void file.text().then((rawText) => onAction("import-creation-recipe", { rawText }));
      });
      filterRow.append(createField(document, "导入配方 JSON", importInput));
      listCard.append(filterRow);
    }

    const filteredRecipes = draft.enhancedMode && draft.categoryFilter !== "全部"
      ? allRecipes.filter((r) => (r.category || "通用") === draft.categoryFilter)
      : allRecipes;

    if (!filteredRecipes.length) {
      listCard.append(createEl(document, "p", "wb-empty-view", "当前分类暂无创作配方，请先保存、从画布提取或导入 JSON。"));
    } else {
      for (const recipe of filteredRecipes) {
        const item = createEl(document, "article", "wb-studio-item");
        const tag = recipe.isBuiltInSample ? "空白示例" : `v${recipe.revision || 1}`;
        const catText = draft.enhancedMode ? `[${recipe.category || "通用"}] ` : "";
        const selectBtn = createEl(document, "button", "wb-button wb-button--quiet", `${catText}${recipe.name} · ${tag}`);
        selectBtn.type = "button";
        selectBtn.setAttribute("data-action", "select-creation-recipe");
        selectBtn.setAttribute("data-recipe-id", recipe.recipeId);
        selectBtn.setAttribute("aria-pressed", String(recipe.recipeId === draft.selectedRecipeId));
        selectBtn.addEventListener("click", () => {
          draft.selectedRecipeId = recipe.recipeId;
          render(container, data);
        });
        item.append(selectBtn, createEl(document, "p", "wb-content__copy", recipe.generation?.promptTemplate || ""));

        if (draft.enhancedMode) {
          const itemActions = createEl(document, "div", "wb-studio-actions");
          if (!recipe.isBuiltInSample) {
            const editBtn = createEl(document, "button", "wb-button wb-button--quiet", "编辑");
            editBtn.type = "button";
            editBtn.setAttribute("data-action", "edit-creation-recipe");
            editBtn.setAttribute("data-recipe-id", recipe.recipeId);
            editBtn.addEventListener("click", () => {
              loadRecipeIntoForm(recipe);
              render(container, data);
            });
            itemActions.append(editBtn);
          }

          const dupBtn = createEl(document, "button", "wb-button wb-button--quiet", "复制");
          dupBtn.type = "button";
          dupBtn.setAttribute("data-action", "duplicate-creation-recipe");
          dupBtn.setAttribute("data-recipe-id", recipe.recipeId);
          dupBtn.addEventListener("click", () => void onAction("duplicate-creation-recipe", { recipeId: recipe.recipeId }));
          itemActions.append(dupBtn);

          const exportBtn = createEl(document, "button", "wb-button wb-button--quiet", "导出 JSON");
          exportBtn.type = "button";
          exportBtn.setAttribute("data-action", "export-creation-recipe");
          exportBtn.setAttribute("data-recipe-id", recipe.recipeId);
          exportBtn.addEventListener("click", () => void onAction("export-creation-recipe", { recipeId: recipe.recipeId }));
          itemActions.append(exportBtn);

          if (!recipe.isBuiltInSample) {
            const delBtn = createEl(document, "button", "wb-button wb-button--quiet", "删除");
            delBtn.type = "button";
            delBtn.setAttribute("data-action", "delete-creation-recipe");
            delBtn.setAttribute("data-recipe-id", recipe.recipeId);
            delBtn.addEventListener("click", () => void onAction("delete-creation-recipe", { recipeId: recipe.recipeId }));
            itemActions.append(delBtn);
          }
          item.append(itemActions);
        }
        listCard.append(item);
      }
    }

    if (draft.enhancedMode && selectedRecipe) {
      const selectedTemplate = selectedRecipe.generation?.promptTemplate || "";
      const slots = extractPromptVariables(selectedTemplate);
      const selectedPalette = normalizeBrandPalette(selectedRecipe.brandPalette);
      const hasPaletteClause = selectedPalette.enabled && selectedPalette.colors.length > 0;
      const previewBox = createEl(document, "div", "wb-studio-card");
      previewBox.append(createEl(document, "h4", "wb-studio-card__title", `当前选中配方运行时变量：${selectedRecipe.name}`));
      if (!slots.length && !hasPaletteClause) {
        const notice = createEl(document, "p", "wb-content__copy", `纯自定义提示词（原样发送，不替换）：${selectedTemplate}`);
        notice.setAttribute("data-recipe-passthrough-notice", "");
        previewBox.append(notice);
      } else {
        const previewEl = createEl(document, "p", "wb-content__copy", "");
        previewEl.setAttribute("data-recipe-prompt-preview", "");
        const updatePreview = () => {
          previewEl.textContent = `最终发送提示词预览：${renderFinalRecipePrompt(selectedRecipe, draft.variableValues)}`;
        };
        for (const slot of slots) {
          const input = createEl(document, "input", "wb-input");
          input.type = "text";
          input.placeholder = `填写 {{${slot}}}`;
          input.value = draft.variableValues[slot] ?? "";
          input.setAttribute("data-recipe-var", slot);
          input.addEventListener("input", () => {
            draft.variableValues[slot] = input.value;
            updatePreview();
          });
          previewBox.append(createField(document, `变量 {{${slot}}}`, input));
        }
        updatePreview();
        previewBox.append(previewEl);
      }
      listCard.append(previewBox);
    }

    function ingestFiles(fileList) {
      const files = Array.from(fileList || []).filter((file) => file && typeof file.name === "string");
      if (!files.length) return;
      for (const entry of draft.batchItems) if (entry.file && entry.thumbnailUrl) globalThis.URL?.revokeObjectURL?.(entry.thumbnailUrl);
      draft.batchItems = files.map((file, idx) => {
        let thumbnailUrl = null;
        try {
          if (typeof globalThis.URL?.createObjectURL === "function" && typeof Blob !== "undefined" && file instanceof Blob) {
            thumbnailUrl = globalThis.URL.createObjectURL(file);
          }
        } catch {}
        return {
          itemId: `prod-${idx + 1}`,
          sourceName: file.name,
          productName: file.name,
          thumbnailUrl,
          file
        };
      });
      render(container, data);
    }

    const dropZone = createEl(document, "div", "wb-studio-card");
    dropZone.setAttribute("data-recipe-dropzone", "");
    dropZone.append(createEl(document, "p", "wb-content__copy", "拖拽多张商品原图到此处，或通过下方文件选择器加入批量队列："));
    dropZone.addEventListener("dragover", (event) => {
      event?.preventDefault?.();
    });
    dropZone.addEventListener("drop", (event) => {
      event?.preventDefault?.();
      ingestFiles(event?.dataTransfer?.files);
    });

    const fileInput = createEl(document, "input", "wb-input");
    fileInput.type = "file";
    fileInput.multiple = true;
    fileInput.accept = "image/*";
    fileInput.setAttribute("data-recipe-batch-files", "");
    fileInput.addEventListener("change", () => ingestFiles(fileInput.files));
    dropZone.append(fileInput);

    const canvasGroups = Array.isArray(data.canvasGroups) ? data.canvasGroups : [];
    if (canvasGroups.length) {
      if (!canvasGroups.some((g) => g.id === draft.selectedCanvasGroupId)) {
        draft.selectedCanvasGroupId = canvasGroups[0].id;
      }
      const groupSelect = createEl(document, "select", "wb-input");
      groupSelect.setAttribute("data-recipe-canvas-group", "");
      for (const group of canvasGroups) {
        const opt = createEl(document, "option", "", `${group.name || group.id} (${(group.items || []).length} 张)`);
        opt.value = group.id;
        groupSelect.append(opt);
      }
      groupSelect.value = draft.selectedCanvasGroupId;
      groupSelect.addEventListener("change", () => { draft.selectedCanvasGroupId = groupSelect.value; });
      const importGroupBtn = createEl(document, "button", "wb-button wb-button--quiet", "从画布分组导入原图");
      importGroupBtn.type = "button";
      importGroupBtn.setAttribute("data-action", "import-canvas-group-to-batch");
      importGroupBtn.addEventListener("click", () => {
        const chosen = canvasGroups.find((g) => g.id === draft.selectedCanvasGroupId);
        if (chosen && Array.isArray(chosen.items) && chosen.items.length) {
          draft.batchItems = chosen.items.map((item, idx) => ({
            itemId: item.itemId || `group-${idx + 1}`,
            sourceName: item.sourceName || item.title || `画布原图-${idx + 1}`,
            productName: item.productName || item.title || `画布原图-${idx + 1}`,
            projectId:item.projectId, nodeId:item.nodeId,
            sourceAssetId: item.sourceAssetId || item.assetId || null,
            thumbnailUrl: item.thumbnailUrl || null
          }));
          render(container, data);
        }
      });
      dropZone.append(groupSelect, importGroupBtn);
    }

    dropZone.append(createEl(document,"p","wb-content__copy","批量上传的原图将保存在本地收藏中，重复素材会复用。"));
    const startBatchBtn = createEl(document, "button", "wb-button", `套用配方批量生成 (${draft.batchItems.length} 张商品图)`);
    startBatchBtn.type = "button";
    startBatchBtn.setAttribute("data-action", "start-recipe-batch");
    startBatchBtn.disabled = !draft.selectedRecipeId || draft.batchItems.length === 0;
    startBatchBtn.addEventListener("click", () => void onAction("start-recipe-batch", {
      recipeId: draft.selectedRecipeId,
      items: draft.batchItems,
      variableValues: { ...draft.variableValues }
    }));

    dropZone.append(startBatchBtn);
    listCard.append(dropZone);
    section.append(listCard);

    if (batches.length) {
      const batchCard = createEl(document, "section", "wb-studio-card");
      batchCard.append(createEl(document, "h4", "wb-studio-card__title", `批量队列 (${batches.length})`));
      for (const batch of batches) {
        const row = createEl(document, "article", "wb-studio-item");
        row.setAttribute("data-recipe-batch", batch.batchRunId);
        const items = Array.isArray(batch.items) ? batch.items : [];
        const summary = summarizeRecipeBatch(items);

        row.append(createEl(document, "strong", "", `${batch.recipeSnapshot?.name || "配方"} · ${batch.status}`));
        const summaryEl = createEl(
          document,
          "p",
          "wb-content__copy",
          `总数 ${summary.total} · 已完成 ${summary.completed} · 失败 ${summary.failed} · 进行中 ${summary.running} · 待确认 ${summary.submissionUnknown} · 已取消 ${summary.cancelled}`
        );
        summaryEl.setAttribute("data-recipe-batch-summary", batch.batchRunId);
        row.append(summaryEl);

        const actRow = createEl(document, "div", "wb-studio-actions");
        if (batch.status === "running") {
          const pauseBtn = createEl(document, "button", "wb-button wb-button--quiet", "暂停批次");
          pauseBtn.type = "button";
          pauseBtn.setAttribute("data-action", "pause-recipe-batch");
          pauseBtn.addEventListener("click", () => void onAction("pause-recipe-batch", { batchRunId: batch.batchRunId }));
          actRow.append(pauseBtn);
        } else if (summary.pending + summary.paused + summary.running > 0) {
          const resumeBtn = createEl(document, "button", "wb-button wb-button--quiet", "继续 / 断点续跑");
          resumeBtn.type = "button";
          resumeBtn.setAttribute("data-action", "resume-recipe-batch");
          resumeBtn.addEventListener("click", () => void onAction("resume-recipe-batch", { batchRunId: batch.batchRunId }));
          actRow.append(resumeBtn);
        }

        if (summary.failed > 0) {
          const retryBtn = createEl(document, "button", "wb-button wb-button--quiet", `重试全部失败项 (${summary.failed})`);
          retryBtn.type = "button";
          retryBtn.setAttribute("data-action", "retry-failed-recipe-batch");
          retryBtn.addEventListener("click", () => void onAction("retry-failed-recipe-batch", { batchRunId: batch.batchRunId }));
          actRow.append(retryBtn);
        }

        if (summary.completed > 0) {
          const exportBtn = createEl(document, "button", "wb-button", "按商品目录归档交付");
          exportBtn.type = "button";
          exportBtn.setAttribute("data-action", "export-recipe-batch");
          exportBtn.addEventListener("click", () => void onAction("export-recipe-batch", { batchRunId: batch.batchRunId }));
          actRow.append(exportBtn);
        }
        row.append(actRow);

        const itemList = createEl(document, "div", "wb-studio-list");
        for (const item of items) {
          const itemRow = createEl(document, "div", "wb-studio-item");
          itemRow.setAttribute("data-recipe-batch-item", item.itemId);
          const cancelConfirmKey = `${batch.batchRunId}::${item.itemId}`;

          if (item.thumbnailUrl) {
            const thumb = createEl(document, "img", "wb-thumb");
            thumb.src = item.thumbnailUrl;
            thumb.alt = item.sourceName || item.itemId;
            thumb.setAttribute("data-item-thumb", item.itemId);
            itemRow.append(thumb);
          } else {
            const thumbPh = createEl(document, "span", "wb-content__copy", "[缩略图]");
            thumbPh.setAttribute("data-item-thumb", item.itemId);
            itemRow.append(thumbPh);
          }

          const stageLabel = STAGE_LABELS[item.stage] || item.stage;
          const badge = createEl(document, "span", "wb-content__copy", `[${stageLabel}]`);
          badge.setAttribute("data-item-stage", item.stage);
          itemRow.append(
            createEl(document, "strong", "", `#${item.order || ""} ${item.sourceName || item.productDir || item.itemId} `),
            badge
          );
          if (item.error) {
            itemRow.append(createEl(document, "p", "wb-content__copy", item.error));
          }

          const itemActions = createEl(document, "div", "wb-studio-actions");
          if (item.stage === "failed") {
            const retryOneBtn = createEl(document, "button", "wb-button wb-button--quiet", "重试此项");
            retryOneBtn.type = "button";
            retryOneBtn.setAttribute("data-action", "retry-recipe-batch-item");
            retryOneBtn.setAttribute("data-item-id", item.itemId);
            retryOneBtn.addEventListener("click", () => void onAction("retry-recipe-batch-item", {
              batchRunId: batch.batchRunId,
              itemId: item.itemId
            }));
            itemActions.append(retryOneBtn);
          }

          if (item.stage === "submission-unknown") {
            const confirmRetryBtn = createEl(document, "button", "wb-button wb-button--quiet", "确认未提交，重试");
            confirmRetryBtn.type = "button";
            confirmRetryBtn.setAttribute("data-action", "confirm-unsubmitted-retry-recipe-item");
            confirmRetryBtn.setAttribute("data-item-id", item.itemId);
            confirmRetryBtn.addEventListener("click", () => void onAction("confirm-unsubmitted-retry-recipe-item", {
              batchRunId: batch.batchRunId,
              itemId: item.itemId
            }));

            const markFailBtn = createEl(document, "button", "wb-button wb-button--quiet", "标记失败");
            markFailBtn.type = "button";
            markFailBtn.setAttribute("data-action", "mark-failed-recipe-item");
            markFailBtn.setAttribute("data-item-id", item.itemId);
            markFailBtn.addEventListener("click", () => void onAction("mark-failed-recipe-item", {
              batchRunId: batch.batchRunId,
              itemId: item.itemId
            }));
            itemActions.append(confirmRetryBtn, markFailBtn);
          }

          if (!["completed", "cancelled"].includes(item.stage)) {
            const inFlight = ["generating", "submission-unknown"].includes(item.stage);
            const cancelBtn = createEl(document, "button", "wb-button wb-button--quiet", "取消此项");
            cancelBtn.type = "button";
            cancelBtn.setAttribute("data-action", "cancel-recipe-batch-item");
            cancelBtn.setAttribute("data-item-id", item.itemId);
            cancelBtn.addEventListener("click", () => {
              if (inFlight) {
                draft.pendingCancelKey = cancelConfirmKey;
                render(container, data);
                return;
              }
              void onAction("cancel-recipe-batch-item", {
                batchRunId: batch.batchRunId,
                itemId: item.itemId,
                confirmedMayHaveCharged: false
              });
            });
            itemActions.append(cancelBtn);
          }

          itemRow.append(itemActions);

          if (draft.pendingCancelKey === cancelConfirmKey) {
            const confirmBox = createEl(document, "div", "wb-studio-card");
            confirmBox.setAttribute("data-cancel-confirm-box", item.itemId);
            confirmBox.append(createEl(
              document,
              "p",
              "wb-content__copy",
              "上游可能已提交、可能已产生扣费。取消只表示不再续跑、不再纳入结果，不会删除已有记录。"
            ));
            const confirmBtn = createEl(document, "button", "wb-button", "确认取消");
            confirmBtn.type = "button";
            confirmBtn.setAttribute("data-action", "confirm-cancel-recipe-batch-item");
            confirmBtn.setAttribute("data-item-id", item.itemId);
            confirmBtn.addEventListener("click", () => {
              draft.pendingCancelKey = null;
              void onAction("cancel-recipe-batch-item", {
                batchRunId: batch.batchRunId,
                itemId: item.itemId,
                confirmedMayHaveCharged: true
              });
            });
            const keepBtn = createEl(document, "button", "wb-button wb-button--quiet", "暂不取消");
            keepBtn.type = "button";
            keepBtn.addEventListener("click", () => {
              draft.pendingCancelKey = null;
              render(container, data);
            });
            confirmBox.append(confirmBtn, keepBtn);
            itemRow.append(confirmBox);
          }

          itemList.append(itemRow);
        }
        row.append(itemList);
        batchCard.append(row);
      }
      section.append(batchCard);
    }

    if (draft.sizeFissionEnabled) {
      const fissionSource = data.fissionSource || (Array.isArray(data.galleryResults) ? data.galleryResults[0] : null);
      const fissionCard = createEl(document, "section", "wb-studio-card");
      fissionCard.setAttribute("data-size-fission-panel", "");
      fissionCard.append(createEl(document, "h4", "wb-studio-card__title", "一键尺寸裂变（主体安全区保护）"));

      if (!fissionSource) {
        fissionCard.append(createEl(document, "p", "wb-empty-view", "请先在「结果画廊」任意图片卡片点击“尺寸裂变”选择来源原图。"));
      } else {
        const srcW = Number(fissionSource.width) || 1080;
        const srcH = Number(fissionSource.height) || 1080;
        const srcTitle = fissionSource.title || fissionSource.name || fissionSource.resultId || fissionSource.assetId || "所选原图";
        fissionCard.append(createEl(document, "p", "wb-content__copy", `来源原图：${srcTitle}（${srcW}×${srcH} px）`));

        const safeZoneVis = createEl(document, "div", "wb-studio-card");
        safeZoneVis.setAttribute("data-safe-zone-visualizer", "");
        const safeBox = createEl(document, "div", "wb-safe-zone-box", "主体安全区");
        safeBox.setAttribute("data-safe-zone-box", "");
        if (safeBox.style) {
          safeBox.style.left = `${draft.fissionSafeZone.x}%`;
          safeBox.style.top = `${draft.fissionSafeZone.y}%`;
          safeBox.style.width = `${draft.fissionSafeZone.width}%`;
          safeBox.style.height = `${draft.fissionSafeZone.height}%`;
        }
        safeZoneVis.append(safeBox);

        const zoneControls = createEl(document, "div", "wb-studio-grid");
        for (const [axis, label] of [["x", "安全区左距 (%)"], ["y", "安全区顶距 (%)"], ["width", "安全区宽 (%)"], ["height", "安全区高 (%)"]]) {
          const inp = createEl(document, "input", "wb-input");
          inp.type = "number";
          inp.min = "1";
          inp.max = "100";
          inp.value = String(draft.fissionSafeZone[axis]);
          inp.setAttribute("data-safe-zone-input", axis);
          inp.addEventListener("input", () => {
            const val = Number(inp.value);
            if (Number.isFinite(val)) {
              draft.fissionSafeZone[axis] = Math.min(100, Math.max(0, val));
              render(container, data);
            }
          });
          zoneControls.append(createField(document, label, inp));
        }

        const scaleToggle = createEl(document, "input", "wb-feature-settings__checkbox");
        scaleToggle.type = "checkbox";
        scaleToggle.checked = draft.fissionAllowScaleDown;
        scaleToggle.setAttribute("data-fission-allow-scale", "");
        scaleToggle.addEventListener("change", () => {
          draft.fissionAllowScaleDown = scaleToggle.checked;
          render(container, data);
        });
        const scaleWrap = createEl(document, "label", "wb-feature-settings__row");
        scaleWrap.append(createEl(document, "span", "wb-feature-settings__label", "允许等比缩放主体以适配小画幅（关闭则放不下时阻断提示）"), scaleToggle);

        const presetRow = createEl(document, "div", "wb-studio-actions");
        for (const preset of FISSION_PRESETS) {
          const cb = createEl(document, "input", "wb-feature-settings__checkbox");
          cb.type = "checkbox";
          cb.checked = draft.fissionPresets.has(preset.id);
          cb.setAttribute("data-fission-preset", preset.id);
          cb.addEventListener("change", () => {
            if (cb.checked) draft.fissionPresets.add(preset.id);
            else draft.fissionPresets.delete(preset.id);
            render(container, data);
          });
          const lbl = createEl(document, "label", "wb-feature-settings__row");
          lbl.append(createEl(document, "span", "wb-feature-settings__label", `${preset.label} (${preset.width}×${preset.height})`), cb);
          presetRow.append(lbl);
        }

        const customW = createEl(document, "input", "wb-input");
        customW.type = "number";
        customW.placeholder = "自定义宽 (px)";
        customW.value = draft.fissionCustomWidth;
        customW.setAttribute("data-fission-custom-width", "");
        customW.addEventListener("input", () => { draft.fissionCustomWidth = customW.value; });

        const customH = createEl(document, "input", "wb-input");
        customH.type = "number";
        customH.placeholder = "自定义高 (px)";
        customH.value = draft.fissionCustomHeight;
        customH.setAttribute("data-fission-custom-height", "");
        customH.addEventListener("input", () => { draft.fissionCustomHeight = customH.value; });

        const fillSelect = createEl(document, "select", "wb-input");
        fillSelect.setAttribute("data-fission-fill-mode", "");
        for (const [val, text] of [
          ["", "请选择扩展填充方式（必须显式选择）"],
          ["ai-outpaint", "AI 扩图补齐超出区域"],
          ["smart-pad", "本地白底留白（不消耗生成额度）"]
        ]) {
          const opt = createEl(document, "option", "", text);
          opt.value = val;
          fillSelect.append(opt);
        }
        fillSelect.value = draft.fissionFillMode;
        fillSelect.addEventListener("change", () => {
          draft.fissionFillMode = fillSelect.value;
          render(container, data);
        });

        const normalizedZone = {
          x: draft.fissionSafeZone.x / 100,
          y: draft.fissionSafeZone.y / 100,
          width: draft.fissionSafeZone.width / 100,
          height: draft.fissionSafeZone.height / 100
        };
        const customSpec = draft.fissionCustomWidth && draft.fissionCustomHeight
          ? { width: Number(draft.fissionCustomWidth), height: Number(draft.fissionCustomHeight) }
          : null;

        let previewPlan = null;
        let previewError = "";
        try {
          if (draft.fissionFillMode) {
            previewPlan = planSizeFission({
              source: { ...fissionSource, width: srcW, height: srcH },
              specs: [...draft.fissionPresets],
              safeZone: normalizedZone,
              fillMode: draft.fissionFillMode,
              allowScaleDown: draft.fissionAllowScaleDown,
              customSpec
            });
          }
        } catch (error) {
          previewError = error instanceof Error ? error.message : "裂变参数无效。";
        }

        const banner = createEl(
          document,
          "p",
          "wb-content__copy",
          !draft.fissionFillMode
            ? "提示：请先明确选择「AI 扩图补齐」或「本地白底留白（不消耗生成额度）」，系统不会静默替您决定。"
            : previewError
              ? previewError
              : previewPlan?.hasOverflow
                ? previewPlan.warnings.join("；")
                : `安全区检查通过：共 ${previewPlan?.specs?.length || 0} 个规格，主体不会被裁切。`
        );
        banner.setAttribute("data-fission-status-banner", "");

        const startFissionBtn = createEl(document, "button", "wb-button", "生成裂变批量队列");
        startFissionBtn.type = "button";
        startFissionBtn.setAttribute("data-action", "start-size-fission-batch");
        startFissionBtn.disabled = !draft.fissionFillMode || Boolean(previewError) || Boolean(previewPlan?.hasOverflow);
        startFissionBtn.addEventListener("click", () => void onAction("start-size-fission-batch", {
          source: { ...fissionSource, width: srcW, height: srcH },
          specs: [...draft.fissionPresets],
          safeZone: normalizedZone,
          fillMode: draft.fissionFillMode,
          allowScaleDown: draft.fissionAllowScaleDown,
          customSpec
        }));

        fissionCard.append(
          safeZoneVis,
          zoneControls,
          scaleWrap,
          presetRow,
          createField(document, "自定义宽", customW),
          createField(document, "自定义高", customH),
          createField(document, "扩展/不足填充方式（必选）", fillSelect),
          banner,
          startFissionBtn
        );
      }
      section.append(fissionCard);
    }

    container.replaceChildren(section);
  }

  return Object.freeze({ render });
}
