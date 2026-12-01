function createEl(document, tag, className = "", text = undefined) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  return el;
}

export function createRecipePanel({
  document = globalThis.document,
  onAction = () => {}
} = {}) {
  const draft = {
    selectedRecipeId: null,
    recipeName: "电商主图精修配方",
    promptTemplate: "为{{商品名}}生成高品质电商主图，保留主体细节",
    enableRefinement: false,
    batchItems: []
  };

  function render(container, data = {}) {
    if (!container?.replaceChildren) return;
    const recipes = Array.isArray(data.creationRecipes) ? data.creationRecipes : [];
    const batches = Array.isArray(data.recipeBatches) ? data.recipeBatches : [];
    if (!recipes.some((r) => r?.recipeId === draft.selectedRecipeId)) {
      draft.selectedRecipeId = recipes[0]?.recipeId || null;
    }

    const section = createEl(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "创作配方与批量套娃");
    section.append(
      createEl(document, "h3", "wb-content__title", "创作配方（一键套娃复用）"),
      createEl(document, "p", "wb-content__copy", "保存完整提示词、精修与按商品目录归档配置，拖入多张商品图一键批量套用并支持断点续跑。")
    );

    const captureCard = createEl(document, "section", "wb-studio-card");
    captureCard.append(createEl(document, "h4", "wb-studio-card__title", "新建 / 提取当前项目为配方"));

    const nameInput = createEl(document, "input", "wb-input");
    nameInput.type = "text";
    nameInput.value = draft.recipeName;
    nameInput.setAttribute("data-recipe-name", "");
    nameInput.addEventListener("input", () => { draft.recipeName = nameInput.value; });

    const promptInput = createEl(document, "textarea", "wb-input");
    promptInput.rows = 2;
    promptInput.value = draft.promptTemplate;
    promptInput.setAttribute("data-recipe-prompt", "");
    promptInput.addEventListener("input", () => { draft.promptTemplate = promptInput.value; });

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

    const listCard = createEl(document, "section", "wb-studio-card");
    listCard.append(createEl(document, "h4", "wb-studio-card__title", `已保存配方 (${recipes.length})`));
    if (!recipes.length) {
      listCard.append(createEl(document, "p", "wb-empty-view", "暂无创作配方，请先保存或从当前画布提取。"));
    } else {
      for (const recipe of recipes) {
        const item = createEl(document, "article", "wb-studio-item");
        const selectBtn = createEl(document, "button", "wb-button wb-button--quiet", `${recipe.name} · v${recipe.revision || 1}`);
        selectBtn.type = "button";
        selectBtn.setAttribute("data-action", "select-creation-recipe");
        selectBtn.setAttribute("data-recipe-id", recipe.recipeId);
        selectBtn.setAttribute("aria-pressed", String(recipe.recipeId === draft.selectedRecipeId));
        selectBtn.addEventListener("click", () => {
          draft.selectedRecipeId = recipe.recipeId;
          render(container, data);
        });
        item.append(selectBtn, createEl(document, "p", "wb-content__copy", recipe.generation?.promptTemplate || ""));
        listCard.append(item);
      }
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
      items: draft.batchItems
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
