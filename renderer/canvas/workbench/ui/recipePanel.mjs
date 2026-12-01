import {
  RECIPE_CATEGORIES,
  PROMPT_VARIABLE_SLOTS,
  createBuiltinSampleRecipes,
  extractPromptVariables,
  renderRecipePrompt
} from "../domain/creationRecipe.mjs";

const ENHANCED_STORAGE_KEY = "jsb.workbench.recipe-enhanced.v1";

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

function readEnhancedPreference(storage) {
  try {
    const raw = storage?.getItem?.(ENHANCED_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {}
  return true;
}

function writeEnhancedPreference(storage, value) {
  try {
    storage?.setItem?.(ENHANCED_STORAGE_KEY, value ? "true" : "false");
  } catch {}
}

export function createRecipePanel({
  document = globalThis.document,
  storage = globalThis.localStorage,
  onAction = () => {}
} = {}) {
  const builtinSamples = createBuiltinSampleRecipes();
  const draft = {
    enhancedMode: readEnhancedPreference(storage),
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
    batchItems: []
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
      }
    };
  }

  function render(container, data = {}) {
    if (!container?.replaceChildren) return;
    if (typeof data.recipeEnhancedEnabled === "boolean") {
      draft.enhancedMode = data.recipeEnhancedEnabled;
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
      writeEnhancedPreference(storage, draft.enhancedMode);
      render(container, data);
    });
    toggleLabel.append(createEl(document, "span", "wb-feature-settings__label", "配方增强模式（分类/完整参数/变量预览/示例）"), toggleInput);
    headerRow.append(toggleLabel);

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

      captureCard.append(
        grid,
        createField(document, "提示词模板（支持 {{产品名}} / {{卖点}} / {{背景}}，无变量则原样发送）", promptInput),
        slotBar,
        createField(document, "负面提示词", negInput),
        refBox,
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
      const previewBox = createEl(document, "div", "wb-studio-card");
      previewBox.append(createEl(document, "h4", "wb-studio-card__title", `当前选中配方运行时变量：${selectedRecipe.name}`));
      if (!slots.length) {
        const notice = createEl(document, "p", "wb-content__copy", `纯自定义提示词（原样发送，不替换）：${selectedTemplate}`);
        notice.setAttribute("data-recipe-passthrough-notice", "");
        previewBox.append(notice);
      } else {
        const previewEl = createEl(document, "p", "wb-content__copy", "");
        previewEl.setAttribute("data-recipe-prompt-preview", "");
        const updatePreview = () => {
          previewEl.textContent = `最终发送提示词预览：${renderRecipePrompt(selectedTemplate, draft.variableValues)}`;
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

    const fileInput = createEl(document, "input", "wb-input");
    fileInput.type = "file";
    fileInput.multiple = true;
    fileInput.accept = "image/*";
    fileInput.setAttribute("data-recipe-batch-files", "");
    fileInput.addEventListener("change", () => {
      draft.batchItems = Array.from(fileInput.files || []).map((file, idx) => ({
        itemId: `prod-${idx + 1}`,
        sourceName: file.name,
        productName: file.name,
        file
      }));
      render(container, data);
    });

    const startBatchBtn = createEl(document, "button", "wb-button", `套用配方批量生成 (${draft.batchItems.length} 张商品图)`);
    startBatchBtn.type = "button";
    startBatchBtn.setAttribute("data-action", "start-recipe-batch");
    startBatchBtn.disabled = !draft.selectedRecipeId || draft.batchItems.length === 0;
    startBatchBtn.addEventListener("click", () => void onAction("start-recipe-batch", {
      recipeId: draft.selectedRecipeId,
      items: draft.batchItems,
      variableValues: { ...draft.variableValues }
    }));

    listCard.append(fileInput, startBatchBtn);
    section.append(listCard);

    if (batches.length) {
      const batchCard = createEl(document, "section", "wb-studio-card");
      batchCard.append(createEl(document, "h4", "wb-studio-card__title", `批量套娃任务 (${batches.length})`));
      for (const batch of batches) {
        const row = createEl(document, "article", "wb-studio-item");
        const items = Array.isArray(batch.items) ? batch.items : [];
        const completed = items.filter((i) => i.stage === "completed").length;
        const failed = items.filter((i) => i.stage === "failed").length;
        row.append(createEl(document, "strong", "", `${batch.recipeSnapshot?.name || "配方"} · ${batch.status} (${completed}/${items.length})`));

        const actRow = createEl(document, "div", "wb-studio-actions");
        const resumeBtn = createEl(document, "button", "wb-button wb-button--quiet", "断点续跑");
        resumeBtn.type = "button";
        resumeBtn.setAttribute("data-action", "resume-recipe-batch");
        resumeBtn.addEventListener("click", () => void onAction("resume-recipe-batch", { batchRunId: batch.batchRunId }));
        actRow.append(resumeBtn);

        if (failed > 0) {
          const retryBtn = createEl(document, "button", "wb-button wb-button--quiet", `仅重试失败商品 (${failed})`);
          retryBtn.type = "button";
          retryBtn.setAttribute("data-action", "retry-failed-recipe-batch");
          retryBtn.addEventListener("click", () => void onAction("retry-failed-recipe-batch", { batchRunId: batch.batchRunId }));
          actRow.append(retryBtn);
        }

        if (completed > 0) {
          const exportBtn = createEl(document, "button", "wb-button", "按商品目录归档交付");
          exportBtn.type = "button";
          exportBtn.setAttribute("data-action", "export-recipe-batch");
          exportBtn.addEventListener("click", () => void onAction("export-recipe-batch", { batchRunId: batch.batchRunId }));
          actRow.append(exportBtn);
        }
        row.append(actRow);
        batchCard.append(row);
      }
      section.append(batchCard);
    }

    container.replaceChildren(section);
  }

  return Object.freeze({ render });
}
