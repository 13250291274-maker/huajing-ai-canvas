import { newExportDraft, createExportControls, renderExportFiles, progressText } from "./exportControls.mjs";

function createElement(document, tagName, className = "", text = undefined) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function createButton(document, action, label, attributes = {}) {
  const button = createElement(document, "button", "wb-button wb-button--quiet", label);
  button.type = "button";
  button.setAttribute("data-action", action);
  for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value);
  return button;
}

function createField(document, labelText, control, className = "wb-field") {
  const label = createElement(document, "label", className);
  label.append(createElement(document, "span", "", labelText), control);
  return label;
}

function createInput(document, type = "text", value = "") {
  const input = createElement(document, "input", "wb-input");
  input.type = type;
  input.value = String(value ?? "");
  return input;
}

function createSelect(document, options, value) {
  const select = createElement(document, "select", "wb-input");
  for (const [optionValue, label] of options) {
    const option = createElement(document, "option", "", label);
    option.value = optionValue;
    select.append(option);
  }
  select.value = value;
  return select;
}

function parseVariables(value) {
  return String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf("=");
    if (separator < 0) return { name: line, values: [] };
    return {
      name: line.slice(0, separator).trim(),
      values: line.slice(separator + 1).split("|").map((item) => item.trim()).filter(Boolean)
    };
  });
}

function emptyWorkflowDraft() {
  return {
    name: "",
    variablesText: "",
    referenceInputs: [],
    stageCount: "1",
    steps: [{
      stepId: "stage-1", name: "阶段 1", promptTemplate: "", mode: "pair", repeatCount: "1", maxItems: "200",
      aspectRatio: "auto", transparentBackground: false
    }],
    resultMode: "ordinal",
    resultOrdinal: "1",
    maxResultsPerItem: "4"
  };
}

function workflowDraftFromTemplate(template) {
  return {
    name: String(template?.name || ""),
    variablesText: (template?.variables || []).map(({ name, values }) => `${name}=${values.join("|")}`).join("\n"),
    referenceInputs: Array.isArray(template?.referenceInputs) ? template.referenceInputs.map((entry) => ({ ...entry })) : [],
    stageCount: String(template?.steps?.length || 1),
    steps: (template?.steps || []).map((step, index) => ({
      ...step,
      stepId: `stage-${index + 1}`,
      repeatCount: String(step.repeatCount ?? 1),
      maxItems: String(step.maxItems ?? 200)
    })),
    resultMode: template?.resultRule?.mode || "ordinal",
    resultOrdinal: String(template?.resultRule?.ordinal ?? 1),
    maxResultsPerItem: String(template?.resultRule?.maxResultsPerItem ?? 4)
  };
}

function stepFromForm(fields, index) {
  return {
    stepId: `stage-${index + 1}`,
    name: `阶段 ${index + 1}`,
    promptTemplate: fields.prompt.value,
    mode: fields.mode.value,
    repeatCount: Number(fields.repeat.value),
    maxItems: Number(fields.limit.value),
    aspectRatio: fields.ratio.value,
    transparentBackground: fields.transparent.checked === true
  };
}

function statusLabel(value) {
  const labels = {
    ready: "待开始", running: "进行中", paused: "已暂停", completed: "已完成", failed: "失败",
    queued: "等待中", submitting: "正在提交", "submission-unknown": "提交状态待核实",
    "creation-unknown": "批次创建待核实", "awaiting-selection": "需要选择结果",
    "waiting-assets": "等待结果文件", "dependency-failed": "上游失败", created: "已创建",
    "waiting-upstream": "等待上游", "awaiting-branch-confirmation": "等待确认新分支"
  };
  return labels[value] || value || "状态未知";
}

export function createStudioPanels({ document, onAction = () => {}, uuid = () => globalThis.crypto?.randomUUID?.() } = {}) {
  if (!document?.createElement || typeof onAction !== "function" || typeof uuid !== "function") throw new TypeError("工作台栏目界面依赖无效。");

  let workflowDraft = emptyWorkflowDraft();
  let editingTemplateId = null;
  let currentView = "";
  let currentContainer = null;
  let currentData = {};
  const workflowStartKeys = new Map();
  const workflowStartUnknown = new Set();
  const workflowRuntimeInputs = new Map();
  const workflowPreviews = new Map();
  const workflowFavoriteEntries = new Map();
  let exportSelection = new Set();
  const exportAssetsById = new Map();
  const exportDraft = newExportDraft();
  let exportProgressLabel = null;
  let preparingExport = null;
  const thumbnailBlobUrls = new Map();
  const managedThumbnailUrls = new Set();
  let activeThumbnailUrls = new Set();

  function send(action, payload) {
    return onAction(action, payload);
  }

  function thumbnailValue(data, item, keys) {
    for (const value of [item.thumbnailUrl, item.thumbnail, item.thumbnailBlob]) {
      if (typeof value === "string" && value) return value;
      if (typeof Blob !== "undefined" && value instanceof Blob) return value;
      if (value && (typeof value.url === "string" || value.blob instanceof Blob || value.previewBlob instanceof Blob)) return value;
    }
    const urls = data.thumbnailUrls;
    for (const key of keys.filter(Boolean)) {
      const value = urls instanceof Map ? urls.get(key) : urls?.[key];
      if (value !== undefined) return value;
    }
    return null;
  }

  function thumbnailUrl(value) {
    const direct = typeof value === "string" ? value : value?.url || value?.src;
    if (typeof direct === "string" && direct) {
      if (direct.startsWith("blob:")) {
        managedThumbnailUrls.add(direct);
        activeThumbnailUrls.add(direct);
      }
      return direct;
    }
    const blob = typeof Blob !== "undefined" && value instanceof Blob
      ? value : value?.blob || value?.previewBlob;
    if (!(typeof Blob !== "undefined" && blob instanceof Blob) || typeof globalThis.URL?.createObjectURL !== "function") return "";
    let url = thumbnailBlobUrls.get(blob);
    if (!url) {
      url = globalThis.URL.createObjectURL(blob);
      thumbnailBlobUrls.set(blob, url);
      managedThumbnailUrls.add(url);
    }
    activeThumbnailUrls.add(url);
    return url;
  }

  function appendAssetThumbnail(card, data, item, assetId, label) {
    const value = thumbnailValue(data, item, [item.id, assetId, item.resultId]);
    const src = thumbnailUrl(value);
    if (!src) return;
    const image = createElement(document, "img", "wb-asset-thumbnail");
    image.setAttribute("data-asset-thumbnail", assetId);
    image.setAttribute("src", src);
    image.src = src;
    image.setAttribute("loading", "lazy");
    image.setAttribute("decoding", "async");
    image.alt = label || "素材缩略图";
    image.style.maxWidth = "100%";
    image.style.maxHeight = "220px";
    image.style.objectFit = "contain";
    card.append(image);
  }

  function releaseInactiveThumbnailUrls() {
    for (const url of managedThumbnailUrls) {
      if (activeThumbnailUrls.has(url)) continue;
      globalThis.URL?.revokeObjectURL?.(url);
      managedThumbnailUrls.delete(url);
      for (const [blob, cachedUrl] of thumbnailBlobUrls) if (cachedUrl === url) thumbnailBlobUrls.delete(blob);
    }
  }

  function renderWorkflow(container, data) {
    const section = createElement(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "工作流模板");
    section.append(createElement(document, "h2", "wb-content__title", "工作流模板"));
    section.append(createElement(document, "p", "wb-content__copy", "先保存模板，再从模板启动独立批次。两阶段流程会等第一阶段结果可读取后再继续。"));

    const form = createElement(document, "section", "wb-studio-card");
    form.append(createElement(document, "h3", "wb-studio-card__title", editingTemplateId ? "保存为新修订" : "新建模板"));
    const nameInput = createInput(document, "text", workflowDraft.name);
    nameInput.setAttribute("data-workflow-name", "");
    form.append(createField(document, "模板名称", nameInput));

    const variablesInput = createElement(document, "textarea", "wb-input wb-textarea", workflowDraft.variablesText);
    variablesInput.value = workflowDraft.variablesText;
    variablesInput.setAttribute("data-workflow-variables", "");
    variablesInput.setAttribute("placeholder", "每行一个变量，例如：产品=杯子|水壶");
    form.append(createField(document, "变量（每行一个，多个取值用 | 分隔）", variablesInput));

    const fixedReferences = createElement(document, "section", "wb-studio-card");
    fixedReferences.append(createElement(document, "h3", "wb-studio-card__title", "模板固定收藏参考图"));
    fixedReferences.append(createElement(document, "p", "wb-content__copy", "固定参考图会保存在模板修订中；可勾选收藏添加或取消。"));
    const favoritePage = data.workflowFavoritePage;
    let favorites;
    if (favoritePage && Array.isArray(favoritePage.items)) {
      const pageOffset = Number.isSafeInteger(favoritePage.offset)
        ? favoritePage.offset
        : Math.max(0, Number(favoritePage.nextOffset || 0) - favoritePage.items.length);
      if (pageOffset === 0) workflowFavoriteEntries.clear();
      for (const favorite of favoritePage.items) if (typeof favorite?.id === "string") workflowFavoriteEntries.set(favorite.id, favorite);
      favorites = [...workflowFavoriteEntries.values()];
    } else {
      workflowFavoriteEntries.clear();
      favorites = Array.isArray(data.favorites) ? data.favorites.filter((favorite) => typeof favorite?.id === "string") : [];
      for (const favorite of favorites) workflowFavoriteEntries.set(favorite.id, favorite);
    }
    const favoriteById = new Map(favorites.map((favorite) => [favorite.id, favorite]));
    const fixedFavoriteChoices = [];
    for (const favorite of favorites) {
      const checkbox = createInput(document, "checkbox");
      checkbox.checked = workflowDraft.referenceInputs.some(({ favoriteId }) => favoriteId === favorite.id);
      checkbox.setAttribute("data-workflow-fixed-favorite", favorite.id);
      const favoriteName = typeof favorite.name === "string" && favorite.name.trim() ? favorite.name.trim() : favorite.id;
      fixedReferences.append(createField(document, favoriteName, checkbox, "wb-field wb-field--inline"));
      fixedFavoriteChoices.push({ favorite, checkbox });
    }
    const unavailableFixed = workflowDraft.referenceInputs.filter(({ favoriteId }) => !favoriteById.has(favoriteId));
    for (const reference of unavailableFixed) {
      const row = createElement(document, "div", "wb-studio-actions");
      const label = reference.name || reference.favoriteId;
      row.append(createElement(document, "p", "wb-content__copy", `模板中引用的收藏暂不可用：${label}`));
      const remove = createButton(document, "remove-workflow-fixed-favorite", "移除固定引用", { "data-favorite-id": reference.favoriteId });
      remove.addEventListener("click", () => {
        workflowDraft.referenceInputs = workflowDraft.referenceInputs.filter(({ favoriteId }) => favoriteId !== reference.favoriteId);
        render(currentView, currentContainer, currentData);
      });
      row.append(remove);
      fixedReferences.append(row);
    }
    if (favoritePage && Number.isSafeInteger(favoritePage.nextOffset)
      && Number.isSafeInteger(favoritePage.total) && favoritePage.nextOffset < favoritePage.total) {
      const loadMore = createButton(document, "load-workflow-favorite-page", "加载更多收藏");
      loadMore.addEventListener("click", async () => {
        const page = await send("load-workflow-favorite-page", { offset: favoritePage.nextOffset });
        if (page && Array.isArray(page.items)) {
          for (const favorite of page.items) if (typeof favorite?.id === "string") workflowFavoriteEntries.set(favorite.id, favorite);
          render(currentView, currentContainer, {
            ...currentData,
            workflowFavoritePage: {
              items: [...workflowFavoriteEntries.values()],
              nextOffset: page.nextOffset,
              total: page.total
            }
          });
        }
        return page;
      });
      fixedReferences.append(loadMore);
    }
    const selectedFixedInputs = () => {
      const selected = fixedFavoriteChoices.filter(({ checkbox }) => checkbox.checked).map(({ favorite }) => ({
        favoriteId: favorite.id,
        sha256: favorite.sha256,
        ...(typeof favorite.name === "string" && favorite.name.trim() ? { name: favorite.name.trim() } : {})
      }));
      const unavailable = workflowDraft.referenceInputs.filter(({ favoriteId }) => !favoriteById.has(favoriteId));
      return [...selected, ...unavailable];
    };
    form.append(fixedReferences);

    const stageCount = createSelect(document, [["1", "一个阶段"], ["2", "两个阶段"]], workflowDraft.stageCount);
    stageCount.setAttribute("data-workflow-stage-count", "");
    form.append(createField(document, "工作流阶段", stageCount));

    const stepFields = [];
    const stepContainer = createElement(document, "div", "wb-studio-grid");
    const stepCount = Number(workflowDraft.stageCount) === 2 ? 2 : 1;
    for (let index = 0; index < stepCount; index += 1) {
      const saved = workflowDraft.steps[index] || {
        stepId: `stage-${index + 1}`, name: `阶段 ${index + 1}`, promptTemplate: "", mode: "pair",
        repeatCount: "1", maxItems: "200", aspectRatio: "auto", transparentBackground: false
      };
      const card = createElement(document, "section", "wb-studio-card wb-studio-card--stage");
      card.append(createElement(document, "h3", "wb-studio-card__title", `阶段 ${index + 1}`));
      const prompt = createElement(document, "textarea", "wb-input wb-textarea", saved.promptTemplate);
      prompt.value = saved.promptTemplate;
      prompt.setAttribute("data-workflow-step-" + (index + 1) + "-prompt", "");
      prompt.setAttribute("placeholder", "可在提示词中使用 {{变量名}}");
      card.append(createField(document, "提示词模板", prompt));
      const mode = createSelect(document, [["pair", "每个组合单独生成"], ["combine", "合并变量组合"]], saved.mode);
      mode.setAttribute("data-workflow-step-" + (index + 1) + "-mode", "");
      const ratio = createInput(document, "text", saved.aspectRatio || "auto");
      ratio.setAttribute("data-workflow-step-" + (index + 1) + "-ratio", "");
      const repeat = createInput(document, "number", saved.repeatCount);
      repeat.min = "1";
      repeat.setAttribute("data-workflow-step-" + (index + 1) + "-repeat", "");
      const limit = createInput(document, "number", saved.maxItems);
      limit.min = "1";
      limit.max = "1000";
      limit.setAttribute("data-workflow-step-" + (index + 1) + "-limit", "");
      const transparent = createInput(document, "checkbox");
      transparent.checked = saved.transparentBackground === true;
      transparent.setAttribute("data-workflow-step-" + (index + 1) + "-transparent", "");
      card.append(
        createField(document, "组合方式", mode),
        createField(document, "画面比例（auto 或 1:1、16:9 等）", ratio),
        createField(document, "每项重复次数", repeat),
        createField(document, "任务上限（最多 1000）", limit),
        createField(document, "透明背景", transparent)
      );
      stepContainer.append(card);
      stepFields.push({ prompt, mode, ratio, repeat, limit, transparent });
    }
    form.append(stepContainer);

    let ruleMode = null;
    let ruleOrdinal = null;
    let maxResults = null;
    if (stepCount === 2) {
      const rule = createElement(document, "section", "wb-studio-card");
      rule.append(createElement(document, "h3", "wb-studio-card__title", "第一阶段结果怎么进入下一阶段"));
      ruleMode = createSelect(document, [["ordinal", "固定取第几张"], ["all", "使用全部结果（设上限）"]], workflowDraft.resultMode);
      ruleMode.setAttribute("data-workflow-result-mode", "");
      ruleOrdinal = createInput(document, "number", workflowDraft.resultOrdinal);
      ruleOrdinal.min = "1";
      ruleOrdinal.setAttribute("data-workflow-result-ordinal", "");
      maxResults = createInput(document, "number", workflowDraft.maxResultsPerItem);
      maxResults.min = "1";
      maxResults.max = "1000";
      maxResults.setAttribute("data-workflow-max-results", "");
      rule.append(
        createField(document, "结果选择", ruleMode),
        createField(document, "固定结果序号", ruleOrdinal),
        createField(document, "全部结果上限", maxResults)
      );
      form.append(rule);
    }

    const actions = createElement(document, "div", "wb-studio-actions");
    const save = createButton(document, "save-template", editingTemplateId ? "保存新修订" : "保存模板");
    const syncDraftFromFields = () => {
      workflowDraft = {
        name: nameInput.value,
        variablesText: variablesInput.value,
        referenceInputs: selectedFixedInputs(),
        stageCount: stageCount.value,
        steps: stepFields.map(stepFromForm).map((step) => ({ ...step, repeatCount: String(step.repeatCount), maxItems: String(step.maxItems) })),
        resultMode: ruleMode?.value || workflowDraft.resultMode,
        resultOrdinal: ruleOrdinal?.value || workflowDraft.resultOrdinal,
        maxResultsPerItem: maxResults?.value || workflowDraft.maxResultsPerItem
      };
    };
    stageCount.addEventListener("change", () => {
      syncDraftFromFields();
      render(currentView, currentContainer, currentData);
    });
    save.addEventListener("click", () => {
      const steps = stepFields.map(stepFromForm);
      const template = {
        name: nameInput.value.trim(),
        variables: parseVariables(variablesInput.value),
        referenceInputs: selectedFixedInputs(),
        steps,
        bindings: steps.length === 2 ? [{ fromStepId: "stage-1", toStepId: "stage-2", type: "image" }] : [],
        resultRule: steps.length === 2
          ? ruleMode.value === "all"
            ? { mode: "all", maxResultsPerItem: Number(maxResults.value) }
            : { mode: "ordinal", ordinal: Number(ruleOrdinal.value) }
          : null
      };
      workflowDraft = {
        name: template.name,
        variablesText: variablesInput.value,
        referenceInputs: template.referenceInputs,
        stageCount: String(steps.length),
        steps: steps.map((step) => ({ ...step, repeatCount: String(step.repeatCount), maxItems: String(step.maxItems) })),
        resultMode: template.resultRule?.mode || "ordinal",
        resultOrdinal: String(template.resultRule?.ordinal ?? 1),
        maxResultsPerItem: String(template.resultRule?.maxResultsPerItem ?? 4)
      };
      return send("save-template", { templateId: editingTemplateId, template });
    });
    const newTemplate = createButton(document, "new-template", "清空并新建");
    newTemplate.addEventListener("click", () => {
      workflowDraft = emptyWorkflowDraft();
      editingTemplateId = null;
      render(currentView, currentContainer, currentData);
    });
    actions.append(save, newTemplate);
    form.append(actions);
    section.append(form);

    const templates = Array.isArray(data.templates) ? data.templates : [];
    const templateList = createElement(document, "section", "wb-studio-list");
    templateList.append(createElement(document, "h3", "wb-studio-card__title", "已保存模板"));
    if (!templates.length) templateList.append(createElement(document, "p", "wb-empty-view", "保存模板后，可从这里启动独立批次。"));
    for (const template of templates) {
      if (!template || typeof template.templateId !== "string") continue;
      const card = createElement(document, "article", "wb-studio-card");
      const fixedInputs = Array.isArray(template.referenceInputs) ? template.referenceInputs : [];
      const fixedFavoriteIds = new Set(fixedInputs.map(({ favoriteId }) => favoriteId).filter((id) => typeof id === "string"));
      const runtimeChoices = [];
      const savedRuntimeInputs = workflowRuntimeInputs.get(template.templateId) || [];
      const selectedRuntimeInputs = () => runtimeChoices.filter(({ checkbox }) => checkbox.checked).map(({ favorite }) => ({
        favoriteId: favorite.id,
        sha256: favorite.sha256,
        ...(typeof favorite.name === "string" && favorite.name.trim() ? { name: favorite.name.trim() } : {})
      }));
      card.append(
        createElement(document, "h4", "wb-studio-card__title", `${template.name || "未命名模板"} · 修订 ${template.revision}`),
        createElement(document, "p", "wb-content__copy", `${template.steps?.length || 0} 个阶段 · ${template.variables?.length || 0} 个变量`)
      );
      const fixedNames = fixedInputs.map(({ favoriteId, name }) => name || favoriteById.get(favoriteId)?.name || favoriteId).filter(Boolean);
      card.append(createElement(document, "p", "wb-content__copy", `模板固定参考：${fixedNames.join("、") || "无"}`));
      const runtimeReferences = createElement(document, "section", "wb-studio-card");
      runtimeReferences.append(createElement(document, "h5", "wb-studio-card__title", "本次运行参考图"));
      runtimeReferences.append(createElement(document, "p", "wb-content__copy", "这些收藏只用于本次预演或启动，不写入模板。"));
      for (const favorite of favorites) {
        const checkbox = createInput(document, "checkbox");
        checkbox.checked = savedRuntimeInputs.some(({ favoriteId }) => favoriteId === favorite.id);
        checkbox.disabled = fixedFavoriteIds.has(favorite.id);
        checkbox.setAttribute("data-workflow-runtime-favorite", favorite.id);
        const favoriteName = typeof favorite.name === "string" && favorite.name.trim() ? favorite.name.trim() : favorite.id;
        checkbox.addEventListener("change", () => {
          workflowPreviews.delete(template.templateId);
          workflowRuntimeInputs.set(template.templateId, selectedRuntimeInputs());
          render(currentView, currentContainer, currentData);
        });
        runtimeReferences.append(createField(document, favoriteName, checkbox, "wb-field wb-field--inline"));
        runtimeChoices.push({ favorite, checkbox });
      }
      const initialRuntimeInputs = savedRuntimeInputs.filter(({ favoriteId }) => !fixedFavoriteIds.has(favoriteId));
      const runtimePreview = workflowPreviews.get(template.templateId);
      const currentPreview = runtimePreview?.revision === template.revision ? runtimePreview.result : null;
      const runtimeNames = currentPreview?.referenceSnapshot?.runtime
        || initialRuntimeInputs.map((entry) => ({ ...entry, name: entry.name || entry.favoriteId }));
      const runtimeNameList = runtimeNames.map(({ favoriteId, name }) => name || favoriteId).filter(Boolean);
      runtimeReferences.append(createElement(document, "p", "wb-content__copy", `本次参考：${runtimeNameList.join("、") || "无"}`));
      card.append(runtimeReferences);

      const previewButton = createButton(document, "preview-template", "预演工作流", {
        "data-template-id": template.templateId
      });
      previewButton.addEventListener("click", async () => {
        const runtimeReferenceInputs = selectedRuntimeInputs();
        workflowRuntimeInputs.set(template.templateId, runtimeReferenceInputs);
        const result = await send("preview-template", {
          templateId: template.templateId,
          revision: template.revision,
          runtimeReferenceInputs
        });
        workflowPreviews.set(template.templateId, { revision: template.revision, result });
        render(currentView, currentContainer, currentData);
        return result;
      });
      if (currentPreview) {
        const previewCard = createElement(document, "section", "wb-studio-card");
        previewCard.setAttribute("aria-label", "工作流预演");
        const fixedSnapshot = currentPreview.referenceSnapshot?.fixed || fixedInputs;
        const runtimeSnapshot = currentPreview.referenceSnapshot?.runtime || initialRuntimeInputs;
        const namesFor = (items) => items.map(({ favoriteId, name }) => name || favoriteId).filter(Boolean).join("、") || "无";
        const plannedCount = currentPreview.plan?.plannedCount ?? currentPreview.plannedCount;
        previewCard.append(
          createElement(document, "h5", "wb-studio-card__title", `预演${currentPreview.status ? ` · ${statusLabel(currentPreview.status)}` : ""}`),
          createElement(document, "p", "wb-content__copy", `${Number.isFinite(plannedCount) ? `${plannedCount} 项` : "计划已生成"} · 固定参考：${namesFor(fixedSnapshot)} · 本次参考：${namesFor(runtimeSnapshot)}`)
        );
        card.append(previewCard);
      }
      const edit = createButton(document, "edit-template", "编辑为新修订", { "data-template-id": template.templateId });
      edit.addEventListener("click", () => {
        editingTemplateId = template.templateId;
        workflowDraft = workflowDraftFromTemplate(template);
        render(currentView, currentContainer, currentData);
      });
      const operationIsUnknown = workflowStartUnknown.has(template.templateId);
      const start = createButton(
        document,
        operationIsUnknown ? "recover-template-start" : "start-template",
        operationIsUnknown ? "核对上次启动" : "从模板启动",
        { "data-template-id": template.templateId }
      );
      start.addEventListener("click", async () => {
        let operationKey = workflowStartKeys.get(template.templateId);
        if (!operationKey) {
          const id = uuid();
          if (typeof id !== "string" || !id.trim()) throw new Error("无法创建工作流启动编号。");
          operationKey = `workflow-start:${id}`;
          workflowStartKeys.set(template.templateId, operationKey);
        }
        const action = workflowStartUnknown.has(template.templateId) ? "recover-template-start" : "start-template";
        const runtimeReferenceInputs = selectedRuntimeInputs();
        workflowRuntimeInputs.set(template.templateId, runtimeReferenceInputs);
        const result = await send(action, { templateId: template.templateId, revision: template.revision, operationKey, ...(action === "start-template" ? { runtimeReferenceInputs } : {}) });
        if (result?.status === "creation-unknown") workflowStartUnknown.add(template.templateId);
        else {
          workflowStartUnknown.delete(template.templateId);
          workflowStartKeys.delete(template.templateId);
        }
        return result;
      });
      const history = createButton(document, "template-history", "查看版本记录", { "data-template-id": template.templateId });
      history.addEventListener("click", () => send("template-history", { templateId: template.templateId }));
      card.append(previewButton, edit, start, history);
      templateList.append(card);
    }
    section.append(templateList);

    const history = data.templateHistory;
    if (history && Array.isArray(history.revisions) && history.revisions.length) {
      const historyList = createElement(document, "section", "wb-studio-list");
      historyList.setAttribute("aria-label", "模板历史版本");
      historyList.append(createElement(document, "h3", "wb-studio-card__title", "模板历史版本"));
      for (const revision of history.revisions) {
        historyList.append(createElement(document, "p", "wb-content__copy", `${revision.name || "未命名模板"} · 修订 ${revision.revision} · ${revision.steps?.length || 0} 个阶段`));
      }
      section.append(historyList);
    }

    const runs = Array.isArray(data.runs) ? data.runs : [];
    const runList = createElement(document, "section", "wb-studio-list");
    runList.append(createElement(document, "h3", "wb-studio-card__title", "工作流运行记录"));
    if (!runs.length) runList.append(createElement(document, "p", "wb-empty-view", "启动模板后，运行记录会显示在这里。"));
    for (const run of runs) {
      const card = createElement(document, "article", "wb-studio-card");
      card.setAttribute("data-workflow-id", String(run.workflowId || ""));
      card.append(
        createElement(document, "h4", "wb-studio-card__title", `${run.projectName || run.templateSnapshot?.name || "工作流"} · ${statusLabel(run.status)}`),
        createElement(document, "p", "wb-content__copy", `模板修订 ${run.templateRevision || "—"} · 批次 ${run.upstreamBatchId || "—"}`)
      );
      const runAction = createButton(document, run.paused ? "resume-workflow" : "pause-workflow", run.paused ? "继续工作流" : "暂停工作流", { "data-workflow-id": run.workflowId });
      runAction.addEventListener("click", () => send(run.paused ? "resume-workflow" : "pause-workflow", { workflowId: run.workflowId }));
      card.append(runAction);
      for (const item of run.items || []) {
        const itemCard = createElement(document, "section", "wb-studio-item");
        itemCard.append(createElement(document, "strong", "", `${item.ordinal}. ${statusLabel(item.stage1State)}`));
        itemCard.append(createElement(document, "p", "wb-content__copy", `第二阶段：${statusLabel(item.downstream?.status)}`));
        if (item.downstream?.status === "awaiting-selection") {
          const checks = [];
          const choices = createElement(document, "div", "wb-studio-choices");
          for (const assetId of item.downstream.candidateAssetIds || []) {
            const checkbox = createInput(document, "checkbox");
            checkbox.value = assetId;
            checkbox.checked = (item.downstream.selectedAssetIds || []).includes(assetId);
            checkbox.setAttribute("data-result-id", assetId);
            choices.append(createField(document, assetId, checkbox));
            checks.push(checkbox);
          }
          const selectResults = createButton(document, "select-workflow-results", "确认结果", { "data-workflow-id": run.workflowId, "data-item-id": item.itemId });
          selectResults.addEventListener("click", () => send("select-workflow-results", {
            workflowId: run.workflowId,
            itemId: item.itemId,
            assetIds: checks.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value)
          }));
          itemCard.append(choices, selectResults);
        }
        if (["submission-unknown", "creating", "creation-unknown"].includes(item.stage1State) || ["creating", "creation-unknown"].includes(item.downstream?.status)
          || (item.downstream?.items || []).some((child) => child.submitState === "submission-unknown")) {
          const recover = createButton(document, "recover-workflow-item", "核对未决操作", { "data-workflow-id": run.workflowId, "data-item-id": item.itemId });
          recover.addEventListener("click", () => send("recover-workflow-item", { workflowId: run.workflowId, itemId: item.itemId }));
          itemCard.append(recover);
        }
        if (item.downstream?.status === "awaiting-branch-confirmation") {
          const continueButton = createButton(document, "continue-workflow-item", "沿用新结果继续", { "data-workflow-id": run.workflowId, "data-item-id": item.itemId });
          continueButton.addEventListener("click", () => send("continue-workflow-item", {
            workflowId: run.workflowId, itemId: item.itemId, runId: item.downstream.sourceRunId
          }));
          itemCard.append(continueButton);
        }
        if (["failed", "completed"].includes(item.stage1State) && !["submission-unknown", "creating", "creation-unknown"].includes(item.downstream?.status)) {
          const retry = createButton(document, "retry-workflow-item", "新运行重试", { "data-workflow-id": run.workflowId, "data-item-id": item.itemId });
          retry.addEventListener("click", () => send("retry-workflow-item", { workflowId: run.workflowId, itemId: item.itemId }));
          itemCard.append(retry);
        }
        card.append(itemCard);
      }
      runList.append(card);
    }
    section.append(runList);
    container.append(section);
  }

  function renderAssets(container, data) {
    const section = createElement(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "素材库");
    section.append(createElement(document, "h2", "wb-content__title", "素材库"));
    section.append(createElement(document, "p", "wb-content__copy", "项目结果保留在原画布；收藏会另存独立副本。"));

    const collectionForm = createElement(document, "section", "wb-studio-card");
    collectionForm.append(createElement(document, "h3", "wb-studio-card__title", "素材集合"));
    const collectionName = createInput(document, "text");
    collectionName.setAttribute("data-collection-name", "");
    const createCollection = createButton(document, "create-collection", "新建集合");
    createCollection.addEventListener("click", () => send("create-collection", { name: collectionName.value.trim() }));
    collectionForm.append(createField(document, "集合名称", collectionName), createCollection);
    const collections = Array.isArray(data.collections) ? data.collections : [];
    const favoritesById = new Map((data.favorites || []).map((favorite) => [favorite.id, favorite]));
    for (const [index, collection] of collections.entries()) {
      const row = createElement(document, "article", "wb-studio-collection");
      row.append(createElement(document, "strong", "", collection.name || "未命名集合"));
      const favoriteIds = Array.isArray(collection.favoriteIds) ? collection.favoriteIds : [];
      const count = createElement(document, "span", "wb-content__copy", ` ${favoriteIds.length} 个素材`);
      count.setAttribute("data-collection-count", collection.id);
      row.append(count);
      const nameInput = createInput(document, "text", collection.name || "");
      nameInput.setAttribute("data-collection-name", collection.id);
      const tagsInput = createInput(document, "text", (collection.tags || []).join(", "));
      tagsInput.setAttribute("data-collection-tags", collection.id);
      const save = createButton(document, "save-collection", "保存名称和标签", { "data-collection-id": collection.id });
      save.addEventListener("click", () => {
        send("rename-collection", { collectionId: collection.id, name: nameInput.value.trim() });
        send("set-collection-tags", { collectionId: collection.id, tags: tagsInput.value.split(",").map((tag) => tag.trim()).filter(Boolean) });
      });
      row.append(createField(document, "集合名称", nameInput), createField(document, "集合标签（逗号分隔）", tagsInput), save);
      if (index > 0) {
        const moveUp = createButton(document, "move-collection-up", "上移", { "data-collection-id": collection.id });
        moveUp.addEventListener("click", () => {
          const collectionIds = collections.map(({ id }) => id);
          [collectionIds[index - 1], collectionIds[index]] = [collectionIds[index], collectionIds[index - 1]];
          send("reorder-collections", { collectionIds });
        });
        row.append(moveUp);
      }
      if (index < collections.length - 1) {
        const moveDown = createButton(document, "move-collection-down", "下移", { "data-collection-id": collection.id });
        moveDown.addEventListener("click", () => {
          const collectionIds = collections.map(({ id }) => id);
          [collectionIds[index], collectionIds[index + 1]] = [collectionIds[index + 1], collectionIds[index]];
          send("reorder-collections", { collectionIds });
        });
        row.append(moveDown);
      }
      if (favoriteIds.length) {
        const members = favoriteIds.map((id) => favoritesById.get(id)?.name || id).join("、");
        row.append(createElement(document, "p", "wb-content__copy", `已加入：${members}`));
      }
      collectionForm.append(row);
    }
    section.append(collectionForm);

    const appendPageControls = (list, page, kind, label) => {
      if (!page || !Number.isSafeInteger(page.offset) || !Number.isSafeInteger(page.limit) || page.limit < 1
        || !Number.isSafeInteger(page.total) || page.total < 0
        || (page.nextOffset !== null && !Number.isSafeInteger(page.nextOffset))) return;
      const controls = createElement(document, "div", "wb-studio-actions");
      controls.setAttribute("aria-label", label);
      const shownStart = page.total === 0 ? 0 : page.offset + 1;
      const shownEnd = Math.min(page.offset + page.limit, page.total);
      controls.append(createElement(document, "p", "wb-content__copy", `显示 ${shownStart}-${shownEnd} 项，共 ${page.total} 项`));
      if (page.offset > 0) {
        const previous = createButton(document, "load-asset-page", "上一页", { "data-page-kind": kind, "data-page-direction": "previous" });
        previous.addEventListener("click", () => send("load-asset-page", { kind, offset: Math.max(0, page.offset - page.limit) }));
        controls.append(previous);
      }
      if (Number.isSafeInteger(page.nextOffset) && page.nextOffset < page.total) {
        const next = createButton(document, "load-asset-page", "下一页", { "data-page-kind": kind, "data-page-direction": "next" });
        next.addEventListener("click", () => send("load-asset-page", { kind, offset: page.nextOffset }));
        controls.append(next);
      }
      list.append(controls);
    };

    const results = createElement(document, "section", "wb-studio-list");
    results.append(createElement(document, "h3", "wb-studio-card__title", "项目结果"));
    if (!(data.projectResults || []).length) results.append(createElement(document, "p", "wb-empty-view", "暂时没有可索引的项目结果。"));
    for (const result of data.projectResults || []) {
      const card = createElement(document, "article", "wb-studio-card");
      if (result.type === "image" && !result.missing) {
        appendAssetThumbnail(card, data, result, result.assetId || result.id || result.resultId, result.title || "项目结果缩略图");
      }
      card.append(createElement(document, "strong", "wb-studio-card__title", result.title || result.resultId || "项目结果"));
      card.append(createElement(document, "p", "wb-content__copy", `${result.projectName || result.projectId} · ${result.type || "文件"} · ${result.tags?.join("、") || "无标签"}`));
      if (result.type === "image" && !result.missing) {
        const tags = createInput(document, "text", (result.tags || []).join(", "));
        tags.setAttribute("data-result-tags", result.id);
        const saveTags = createButton(document, "set-result-tags", "保存标签", { "data-result-id": result.resultId, "data-project-id": result.projectId });
        saveTags.addEventListener("click", () => send("set-result-tags", {
          projectId: result.projectId, resultId: result.resultId, tags: tags.value.split(",").map((tag) => tag.trim()).filter(Boolean)
        }));
        const favorite = createButton(document, "favorite-result", "另存到收藏", { "data-result-id": result.resultId, "data-project-id": result.projectId });
        favorite.addEventListener("click", () => send("favorite-result", { projectId: result.projectId, resultId: result.resultId, tags: tags.value.split(",").map((tag) => tag.trim()).filter(Boolean) }));
        card.append(createField(document, "结果标签（逗号分隔）", tags), saveTags, favorite);
      }
      results.append(card);
    }
    appendPageControls(results, data.projectResultPage, "results", "项目结果分页");
    section.append(results);

    const favorites = createElement(document, "section", "wb-studio-list");
    favorites.append(createElement(document, "h3", "wb-studio-card__title", "独立收藏"));
    if (!(data.favorites || []).length) favorites.append(createElement(document, "p", "wb-empty-view", "另存结果后，会在这里显示收藏副本。"));
    for (const favorite of data.favorites || []) {
      const card = createElement(document, "article", "wb-studio-card");
      if (String(favorite.mimeType || "").toLowerCase().startsWith("image/")) {
        appendAssetThumbnail(card, data, favorite, favorite.assetId || favorite.id, favorite.name || "收藏素材缩略图");
      }
      card.append(createElement(document, "strong", "wb-studio-card__title", favorite.name || favorite.id));
      card.append(createElement(document, "p", "wb-content__copy", `${favorite.mimeType || "素材"} · ${favorite.size || 0} 字节 · ${favorite.tags?.join("、") || "无标签"}`));
      const tags = createInput(document, "text", (favorite.tags || []).join(", "));
      const saveTags = createButton(document, "set-favorite-tags", "保存收藏标签", { "data-favorite-id": favorite.id });
      saveTags.addEventListener("click", () => send("set-favorite-tags", { favoriteId: favorite.id, tags: tags.value.split(",").map((tag) => tag.trim()).filter(Boolean) }));
      const collectionSelect = createSelect(document, [["", "选择集合"], ...(data.collections || []).map(({ id, name }) => [id, name])], "");
      const move = createButton(document, "move-favorite", "放入集合", { "data-favorite-id": favorite.id });
      move.addEventListener("click", () => collectionSelect.value && send("move-favorite", { favoriteId: favorite.id, collectionId: collectionSelect.value }));
      const apply = createButton(document, "apply-favorite", "准备加入当前画布", { "data-favorite-id": favorite.id });
      apply.addEventListener("click", () => send("apply-favorite", { favoriteId: favorite.id, projectId: data.currentProjectId || null }));
      const refine = createButton(document, "refinement-favorite-source", "作为精修原图", { "data-favorite-id": favorite.id });
      refine.addEventListener("click", () => send("refinement-favorite-source", { favoriteId: favorite.id }));
      const remove = createButton(document, "delete-favorite", "清理收藏副本", { "data-favorite-id": favorite.id });
      remove.addEventListener("click", () => send("delete-favorite", { favoriteId: favorite.id }));
      card.append(createField(document, "收藏标签", tags), saveTags, createField(document, "目标集合", collectionSelect), move, apply, refine, remove);
      favorites.append(card);
    }
    appendPageControls(favorites, data.favoritePage, "favorites", "独立收藏分页");
    section.append(favorites);
    container.append(section);
  }

  function renderExports(container, data) {
    const section = createElement(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "成品导出");
    section.append(createElement(document, "h2", "wb-content__title", "成品导出"));
    section.append(createElement(document, "p", "wb-content__copy", "先选结果并生成冻结清单，再选择输出位置。导出完成前会校验文件大小和 SHA-256。"));
    const form = createElement(document, "section", "wb-studio-card");
    let plan = data.exportPlan?.selection?.scope === "gallery" ? null : data.exportPlan;
    const error = createElement(document, "p", "wb-export-warning");
    error.setAttribute("role", "alert");
    error.hidden = true;
    function invalidate() {
      error.hidden = true;
      if (plan || preparingExport) {
        preparingExport = null;
        plan = null;
        prepare.disabled = !exportSelection.size || data.exportProgress?.active === true;
        void send("invalidate-export-plan", {});
      }
    }
    const controls = createExportControls(document, exportDraft, invalidate);
    form.append(controls.fields);
    const assets = Array.isArray(data.exportAssets) ? data.exportAssets : [];
    for (const asset of assets) if (typeof asset?.assetId === "string") exportAssetsById.set(asset.assetId, asset);
    const choices = createElement(document, "div", "wb-studio-choices wb-export-choices");
    for (const asset of assets) {
      if (typeof asset?.assetId !== "string") continue;
      const checkbox = createInput(document, "checkbox");
      checkbox.value = asset.assetId;
      checkbox.checked = exportSelection.has(asset.assetId);
      checkbox.setAttribute("data-export-asset", asset.assetId);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) exportSelection.add(asset.assetId);
        else exportSelection.delete(asset.assetId);
        prepare.disabled = !exportSelection.size || data.exportProgress?.active === true;
        invalidate();
      });
      choices.append(createField(document, `${asset.title || asset.name || asset.assetId} · ${asset.origin === "favorite" ? "收藏" : "项目结果"}`, checkbox));
    }
    if (!assets.length) choices.append(createElement(document, "p", "wb-empty-view", "暂时没有可导出的项目结果或收藏。"));
    form.append(choices);
    const appendExportPageControls = (page, kind, label) => {
      if (!page || !Number.isSafeInteger(page.offset) || page.offset < 0 || !Number.isSafeInteger(page.limit) || page.limit < 1
        || !Number.isSafeInteger(page.total) || page.total < 0) return;
      const controls = createElement(document, "div", "wb-studio-actions");
      controls.setAttribute("aria-label", label);
      const shownStart = page.total === 0 ? 0 : page.offset + 1;
      const shownEnd = Math.min(page.offset + page.limit, page.total);
      controls.append(createElement(document, "p", "wb-content__copy", `显示 ${shownStart}-${shownEnd} 项，共 ${page.total} 项`));
      if (page.offset > 0) {
        const previous = createButton(document, "load-export-asset-page", "上一页", { "data-page-kind": kind, "data-page-direction": "previous" });
        previous.addEventListener("click", () => send("load-export-asset-page", {
          kind, offset: Math.max(0, page.offset - page.limit)
        }));
        controls.append(previous);
      }
      if (Number.isSafeInteger(page.nextOffset) && page.nextOffset > page.offset && page.nextOffset < page.total) {
        const next = createButton(document, "load-export-asset-page", "下一页", { "data-page-kind": kind, "data-page-direction": "next" });
        next.addEventListener("click", () => send("load-export-asset-page", { kind, offset: page.nextOffset }));
        controls.append(next);
      }
      form.append(controls);
    };
    appendExportPageControls(data.exportResultPage, "results", "导出结果分页");
    appendExportPageControls(data.exportFavoritePage, "favorites", "导出收藏分页");
    const prepare = createButton(document, "prepare-export", "预览导出清单");
    prepare.disabled = !exportSelection.size || data.exportProgress?.active === true;
    prepare.addEventListener("click", async () => {
      const assetIds = [...exportSelection];
      if (!assetIds.length) return;
      error.hidden = true;
      prepare.disabled = true;
      const request = {};
      preparingExport = request;
      try {
        const options = controls.read();
        const result = await send("prepare-export", {
          assetIds,
          assets: assetIds.map(id => exportAssetsById.get(id)).filter(Boolean).map(asset => ({ ...asset })),
          ...options
        });
        if (result?.error) throw new Error(result.error);
      } catch (reason) {
        if (preparingExport !== request) return;
        error.hidden = false;
        error.textContent = reason.message;
      } finally {
        if (preparingExport === request) {
          preparingExport = null;
          prepare.disabled = !exportSelection.size || data.exportProgress?.active === true;
        }
      }
    });
    form.append(error, prepare);
    section.append(form);

    if (plan) {
      const preview = createElement(document, "section", "wb-studio-card");
      preview.setAttribute("aria-label", "导出清单预览");
      preview.setAttribute("data-studio-export-plan", "");
      preview.append(createElement(document, "h3", "wb-studio-card__title", "导出清单预览"));
      const titles = new Map([...exportSelection].map(id => {
        const item = exportAssetsById.get(id);
        return [id, item?.title || item?.name || id];
      }));
      renderExportFiles(document, preview, plan, titles);
      if (plan.valid && plan.itemCount > 0 && !data.exportProgress?.active) {
        const start = createButton(document, "run-export", "选择位置并开始导出");
        start.addEventListener("click", () => send("run-export", { plan }));
        preview.append(start);
      }
      section.append(preview);
    }
    exportProgressLabel = null;
    if (data.exportProgress) {
      exportProgressLabel = createElement(document, "p", "wb-content__copy", progressText(data.exportProgress));
      exportProgressLabel.setAttribute("role", "status");
      section.append(exportProgressLabel);
      if (data.exportProgress.active === true) {
        const cancel = createButton(document, "cancel-export", "取消导出");
        cancel.addEventListener("click", () => send("cancel-export", {}));
        section.append(cancel);
      }
    }
    container.append(section);
  }

  function renderBackup(container, data) {
    const section = createElement(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "备份与恢复");
    section.append(createElement(document, "h2", "wb-content__title", "备份与恢复"));
    section.append(createElement(document, "p", "wb-content__copy",
      "开始前请等待任务队列全部结束，也确认图片导入和保存已经完成。备份包含画布、工作台资料和收藏原图，不包含登录状态或云端任务队列。"));
    section.append(createElement(document, "p", "wb-content__copy",
      "恢复只能写入空白资料副本。恢复期间会暂停新任务和资料写入；恢复后，材料库文件夹需要重新授权。"));
    const active = data.backupTransfer && ["in_progress", "blocked"].includes(data.backupTransfer.status);
    const gateError = typeof data.backupGateError === "string" && data.backupGateError.trim();
    const busy = data.backupBusy === true;
    const card = createElement(document, "section", "wb-studio-card");
    if (gateError && !active) {
      card.append(createElement(document, "h3", "wb-studio-card__title", "画布资料锁仍开启"));
      card.append(createElement(document, "p", "wb-content__copy", gateError));
      card.append(createElement(document, "p", "wb-content__copy", "为保护资料，已暂停画布写入。请修复或核实转移日志后再继续。"));
    } else if (active) {
      const transfer = data.backupTransfer;
      card.append(createElement(document, "h3", "wb-studio-card__title",
        transfer.direction === "restore" ? "恢复尚未完成" : "备份尚未完成"));
      card.append(createElement(document, "p", "wb-content__copy",
        transfer.status === "blocked" ? "上次操作已暂停，资料锁仍有效。请继续原操作，或明确放弃。" : "操作已锁定资料，重新打开工作台后可以继续。"));
      const resume = transfer.direction === "restore"
        ? createButton(document, "restore-portable-backup", "选择原备份并继续恢复")
        : createButton(document, "abandon-portable-backup", "放弃这次导出");
      const abandon = transfer.direction === "restore"
        ? createButton(document, "abandon-portable-backup", "放弃并清空本次恢复资料")
        : null;
      resume.addEventListener("click", () => send(resume.getAttribute("data-action"), {}));
      abandon?.addEventListener("click", () => send("abandon-portable-backup", {}));
      resume.disabled = busy;
      if (abandon) abandon.disabled = busy;
      card.append(resume);
      if (abandon) card.append(abandon);
    } else {
      const exportButton = createButton(document, "export-portable-backup", "导出便携备份");
      const restoreButton = createButton(document, "restore-portable-backup", "选择备份并恢复");
      exportButton.addEventListener("click", () => send("export-portable-backup", {}));
      restoreButton.addEventListener("click", () => send("restore-portable-backup", {}));
      exportButton.disabled = busy;
      restoreButton.disabled = busy;
      card.append(exportButton, restoreButton);
    }
    const progress = data.backupProgress;
    if (progress) {
      const phaseLabels = {
        verifying: "正在逐项校验备份文件",
        "snapshot-core-assets": "正在读取画布图片",
        "snapshot-workbench": "正在读取工作台资料",
        "snapshot-workbench-assets": "正在读取收藏原图",
        "export-writing": "正在写入备份文件",
        "restore-core": "正在恢复画布资料",
        "restore-workbench": "正在恢复工作台资料",
        "restore-workbench-assets": "正在逐张恢复收藏原图",
        complete: "操作完成",
        blocked: "操作已暂停"
      };
      card.append(createElement(document, "p", "wb-content__copy",
        `${phaseLabels[progress.phase] || "正在处理备份"}${progress.path ? ` · ${progress.path}` : ""}`));
    }
    if (busy) card.append(createElement(document, "p", "wb-content__copy", "正在处理，请保持程序打开，完成前不要新建画布或提交任务。"));
    section.append(card);

    if (gateError || active) {
      container.append(section);
      return;
    }

    // Phase 4: 自动增量冷备份卡片
    const autoCard = createElement(document, "section", "wb-studio-card");
    autoCard.setAttribute("aria-label", "定时增量冷备份");
    autoCard.append(createElement(document, "h3", "wb-studio-card__title", "自动增量冷备份"));
    const cfg = data.autoBackupConfig || { enabled: false, targetDir: "", intervalHours: 12, keepN: 5 };
    autoCard.append(createElement(document, "p", "wb-content__copy",
      `外部目标目录：${cfg.targetDir || "尚未选择（严禁选在安装目录或 data 内）"} · 周期：每 ${cfg.intervalHours || 12} 小时 · 保留最近 ${cfg.keepN || 5} 份`));
    const autoActions = createElement(document, "div", "wb-studio-actions");
    const chooseDirBtn = createButton(document, "select-auto-backup-dir", "选择外部冷备目录");
    chooseDirBtn.addEventListener("click", () => send("select-auto-backup-dir", {}));
    const toggleBtn = createButton(document, "toggle-auto-backup", cfg.enabled ? "停用定时冷备" : "启用定时冷备", "wb-button wb-button--quiet");
    toggleBtn.disabled = !cfg.targetDir;
    toggleBtn.addEventListener("click", () => send("toggle-auto-backup", { enabled: !cfg.enabled }));
    const runNowBtn = createButton(document, "run-auto-backup-now", "立即增量冷备");
    runNowBtn.disabled = !cfg.targetDir || busy;
    runNowBtn.addEventListener("click", () => send("run-auto-backup-now", {}));
    autoActions.append(chooseDirBtn, toggleBtn, runNowBtn);
    autoCard.append(autoActions);
    const autoRuns = Array.isArray(data.autoBackupRuns) ? data.autoBackupRuns : [];
    if (autoRuns.length) {
      const latest = autoRuns[0];
      autoCard.append(createElement(document, "p", "wb-content__copy",
        latest.status === "completed"
          ? `最近冷备：${latest.snapshotId} · 上传新增 ${latest.uploadedObjects} 项，跳过重复 ${latest.skippedObjects} 项`
          : `最近冷备失败：${latest.error || "未知原因"}`));
    }
    section.append(autoCard);

    // Phase 4 / v3.11.0: 磁盘瘦身管家卡片（已用空间、受保护资产与可安全清理体积）
    const cleanerCard = createElement(document, "section", "wb-studio-card");
    cleanerCard.setAttribute("aria-label", "磁盘瘦身管家");
    cleanerCard.append(createElement(document, "h3", "wb-studio-card__title", "磁盘瘦身管家"));
    cleanerCard.append(createElement(document, "p", "wb-content__copy",
      "严格保护所有项目、收藏、已交付成品、当前选中候选、原图与 huajing-ai-canvas-agent-test 目录，仅清理未选中过期候选、废弃合成预览、缩略图缓存与过期临时文件。"));
    const cleanerActions = createElement(document, "div", "wb-studio-actions");
    const scanBtn = createButton(document, "scan-reclaimable-storage", "扫描空间占用");
    scanBtn.addEventListener("click", () => send("scan-reclaimable-storage", {}));
    cleanerActions.append(scanBtn);
    const scan = data.storageCleanupScan;
    if (scan) {
      const formatMb = (bytes) => `${(Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(2)} MB`;
      const cleanBtn = createButton(document, "execute-storage-cleanup", "一键安全瘦身", "wb-button");
      cleanBtn.disabled = (scan.totalReclaimableBytes || 0) === 0;
      cleanBtn.addEventListener("click", () => send("execute-storage-cleanup", { scanToken: scan.scanToken }));
      cleanerActions.append(cleanBtn);
      cleanerCard.append(cleanerActions);

      const statsGrid = createElement(document, "div", "wb-storage-stats");
      const usedDisplay = scan.browserUsageBytes != null && scan.browserUsageBytes > (scan.usedBytes || 0)
        ? `${formatMb(scan.usedBytes)}（总缓存 ${formatMb(scan.browserUsageBytes)}）`
        : formatMb(scan.usedBytes);
      [
        ["已统计占用", usedDisplay],
        ["已保护资产", `${scan.protectedCount || 0} 项（${formatMb(scan.protectedBytes)}）`],
        ["可安全清理", formatMb(scan.totalReclaimableBytes)]
      ].forEach(([label, value]) => {
        const box = createElement(document, "div", "wb-storage-stat");
        box.append(
          createElement(document, "span", "wb-storage-stat__label", label),
          createElement(document, "strong", "wb-storage-stat__value", value)
        );
        statsGrid.append(box);
      });
      cleanerCard.append(statsGrid);

      const mb = ((scan.totalReclaimableBytes || 0) / (1024 * 1024)).toFixed(2);
      cleanerCard.append(createElement(document, "p", "wb-content__copy",
        `可安全释放 ${mb} MB（未选中候选 ${scan.counts?.unselectedCandidates || 0} 项 · 废弃预览 ${scan.counts?.staleCompositions || 0} 项 · 缩略图 ${scan.counts?.thumbnails || 0} 项 · 临时文件 ${scan.counts?.tempFiles || 0} 项；已安全豁免 ${scan.protectedCount || 0} 项受保护资产）`));
    } else {
      cleanerCard.append(cleanerActions);
    }
    const cleanupLogs = Array.isArray(data.storageCleanupLogs) ? data.storageCleanupLogs : [];
    if (cleanupLogs.length) {
      const latestLog = cleanupLogs[0];
      const freedMb = ((latestLog.freedBytes || 0) / (1024 * 1024)).toFixed(2);
      cleanerCard.append(createElement(document, "p", "wb-content__copy",
        `最近清理：释放 ${freedMb} MB（候选/预览 ${latestLog.deletedAssets || 0} 项 · 缩略图 ${latestLog.deletedThumbnails || 0} 项 · 临时文件 ${latestLog.deletedTempFiles || 0} 项）`));
    }
    section.append(cleanerCard);

    // P2 / v3.13.0: 应用内增量更新（稳定版/预览版双通道，无静默下载/安装，安装前强制冷备）
    const updaterCard = createElement(document, "section", "wb-studio-card");
    updaterCard.setAttribute("aria-label", "应用更新与发布通道");
    updaterCard.append(createElement(document, "h3", "wb-studio-card__title", "应用更新（稳定版 / 预览版通道）"));
    const upd = data.updaterStatus || { status: "idle", channel: "stable", currentVersion: "", signatureMode: "unsigned-sha512" };
    const updStatusText = (() => {
      if (upd.status === "checking") return "正在检查 GitHub Releases 更新…";
      if (upd.status === "available") return `发现新版本 v${upd.availableVersion || "?"}（等待确认下载）`;
      if (upd.status === "not-available") return "当前已是该通道最新版本。";
      if (upd.status === "downloading") return `正在下载更新包：${Math.round(upd.progress?.percent || 0)}%`;
      if (upd.status === "downloaded") return `新版本 v${upd.availableVersion || "?"} 已下载就绪，点击下方按钮将先自动冷备再重启安装。`;
      if (upd.status === "installing") return "正在启动升级安装程序…";
      if (upd.status === "unsupported-unpackaged") return "当前为本地源码开发运行，仅安装包支持应用内增量更新。";
      if (upd.status === "error") return `更新检查/下载失败：${upd.error || "未知原因"}`;
      return "尚未检查更新（不会在后台自动下载或安装）。";
    })();
    updaterCard.append(createElement(document, "p", "wb-content__copy",
      `当前版本：${upd.currentVersion || "本地"} · 通道：${upd.channel === "preview" ? "预览版 (preview)" : "稳定版 (stable)"} · 校验模式：无签名 sha512`));
    updaterCard.append(createElement(document, "p", "wb-content__copy", updStatusText));
    const updActions = createElement(document, "div", "wb-studio-actions");
    const channelSelect = createElement(document, "select", "wb-input");
    channelSelect.setAttribute("aria-label", "更新发布通道");
    channelSelect.setAttribute("data-updater-channel", "1");
    [
      { value: "stable", label: "稳定版通道 (stable)" },
      { value: "preview", label: "预览版通道 (preview)" }
    ].forEach((optDef) => {
      const opt = createElement(document, "option", "", optDef.label);
      opt.value = optDef.value;
      if ((upd.channel || "stable") === optDef.value) opt.selected = true;
      channelSelect.append(opt);
    });
    channelSelect.disabled = upd.status === "downloading" || upd.status === "installing";
    channelSelect.addEventListener("change", () => send("updater-set-channel", { channel: channelSelect.value }));
    const checkUpdBtn = createButton(document, "updater-check", "检查更新");
    checkUpdBtn.disabled = upd.status === "checking" || upd.status === "downloading" || upd.status === "installing";
    checkUpdBtn.addEventListener("click", () => send("updater-check", {}));
    const downloadUpdBtn = createButton(document, "updater-download", "确认下载更新", "wb-button wb-button--quiet");
    downloadUpdBtn.disabled = upd.status !== "available";
    downloadUpdBtn.addEventListener("click", () => send("updater-download", {}));
    const installUpdBtn = createButton(document, "updater-install", "冷备并重启安装");
    installUpdBtn.disabled = upd.status !== "downloaded" || busy;
    installUpdBtn.addEventListener("click", () => send("updater-install", {}));
    updActions.append(channelSelect, checkUpdBtn, downloadUpdBtn, installUpdBtn);
    updaterCard.append(updActions);
    section.append(updaterCard);

    // P2 / v3.13.0: 本地诊断包导出（脱敏、绝不自动上传）
    const diagCard = createElement(document, "section", "wb-studio-card");
    diagCard.setAttribute("aria-label", "本地诊断包");
    diagCard.append(createElement(document, "h3", "wb-studio-card__title", "本地诊断包与崩溃日志"));
    diagCard.append(createElement(document, "p", "wb-content__copy",
      "一键打包运行日志、失败诊断、回传追踪、版本环境与本地崩溃转储清单为脱敏 ZIP。默认仅保存到本地，绝不自动上传，也不包含 Cookie、密钥或作品原图。"));
    const diagActions = createElement(document, "div", "wb-studio-actions");
    const exportDiagBtn = createButton(document, "export-diagnostic-bundle", "导出本地诊断包 (.zip)");
    exportDiagBtn.addEventListener("click", () => send("export-diagnostic-bundle", {}));
    diagActions.append(exportDiagBtn);
    diagCard.append(diagActions);
    section.append(diagCard);

    // P3 / v4.0.0-beta.1: 网页生图通道健康度卡片（纯网页通道，不接入付费 API）
    const providerCard = createElement(document, "section", "wb-studio-card");
    providerCard.setAttribute("aria-label", "网页生图通道健康度");
    providerCard.append(createElement(document, "h3", "wb-studio-card__title", "网页生图通道健康度（主备降级路由）"));
    providerCard.append(createElement(document, "p", "wb-content__copy",
      "统一监控 ChatOpens / ChatOpens 工作版 / Gemini 网页 / ChatGPT 网页四条通道的成功率、平均耗时与冷却状态；配方配置备用通道后，单通道限流或页面异常将自动切换。"));
    const providerList = Array.isArray(data.providerHealth) ? data.providerHealth : [];
    if (providerList.length) {
      const listEl = createElement(document, "ul", "wb-list");
      providerList.forEach((item) => {
        const statusLabel = item.status === "cooling"
          ? "冷却中"
          : (item.status === "degraded" ? "降级预警" : "健康");
        const avgText = item.avgDurationMs ? ` · 均耗时 ${(item.avgDurationMs / 1000).toFixed(1)}s` : "";
        const errText = item.lastErrorReason ? ` · 最近异常：${item.lastErrorReason}` : "";
        listEl.append(createElement(document, "li", "wb-list__item",
          `${item.label || item.id}：${statusLabel}（成功 ${item.totalSuccess || 0} / 失败 ${item.totalFailure || 0}${avgText}${errText}）`));
      });
      providerCard.append(listEl);
    }
    const providerActions = createElement(document, "div", "wb-studio-actions");
    const refreshHealthBtn = createButton(document, "refresh-provider-health", "刷新通道状态", "wb-button wb-button--quiet");
    refreshHealthBtn.addEventListener("click", () => send("refresh-provider-health", {}));
    const resetHealthBtn = createButton(document, "reset-provider-health", "解除全部通道冷却", "wb-button wb-button--quiet");
    resetHealthBtn.addEventListener("click", () => send("reset-provider-health", {}));
    providerActions.append(refreshHealthBtn, resetHealthBtn);
    providerCard.append(providerActions);
    section.append(providerCard);

    // P4 / v4.0.0-beta.2: 画布内核绞杀者切换开关（零顶部按钮侵入）
    const engineCard = createElement(document, "section", "wb-studio-card");
    engineCard.setAttribute("aria-label", "画布内核引擎切换");
    engineCard.append(createElement(document, "h3", "wb-studio-card__title", "画布内核引擎（Strangler 渐进切换）"));
    const currentEngine = data.canvasEngine === "next" ? "next" : "legacy";
    engineCard.append(createElement(document, "p", "wb-content__copy",
      `当前运行内核：${currentEngine === "next" ? "4.0 源码化新内核 (next · React 19 + XYFlow v13 · 零 DOM 外挂)" : "3.x 经典稳定内核 (legacy)"}。两套内核共用同一份本地 gpt-node-canvas v20 数据库，随时可无损互切。`));
    const engineActions = createElement(document, "div", "wb-studio-actions");
    const engineSelect = createElement(document, "select", "wb-input");
    engineSelect.setAttribute("aria-label", "选择画布内核引擎");
    engineSelect.setAttribute("data-canvas-engine-select", "1");
    [
      { value: "legacy", label: "经典稳定内核 (legacy · 默认)" },
      { value: "next", label: "4.0 新内核预览 (next · 源码化)" }
    ].forEach((optDef) => {
      const opt = createElement(document, "option", "", optDef.label);
      opt.value = optDef.value;
      if (currentEngine === optDef.value) opt.selected = true;
      engineSelect.append(opt);
    });
    const applyEngineBtn = createButton(document, "set-canvas-engine", "切换并重新加载", "wb-button wb-button--quiet");
    applyEngineBtn.addEventListener("click", () => send("set-canvas-engine", { engine: engineSelect.value }));
    engineActions.append(engineSelect, applyEngineBtn);
    engineCard.append(engineActions);
    section.append(engineCard);

    container.append(section);
  }

  function render(view, container, data = {}) {
    if (!container?.replaceChildren) throw new TypeError("工作台栏目容器无效。");
    activeThumbnailUrls = new Set();
    currentView = view;
    currentContainer = container;
    currentData = data || {};
    container.replaceChildren();
    if (view === "workflows") renderWorkflow(container, currentData);
    else if (view === "assets") renderAssets(container, currentData);
    else if (view === "exports") renderExports(container, currentData);
    else if (view === "backup") renderBackup(container, currentData);
    releaseInactiveThumbnailUrls();
  }

  function updateExportProgress(progress) {
    if (exportProgressLabel) exportProgressLabel.textContent = progressText(progress);
  }

  function clearExportPreview() {
    currentContainer?.querySelector?.("[data-studio-export-plan]")?.remove();
    exportProgressLabel?.remove();
    exportProgressLabel = null;
  }

  return Object.freeze({ render, updateExportProgress, clearExportPreview });
}
