import { createAssistantPanel } from "./assistantPanel.mjs";
import { WORKBENCH_VIEWS } from "./router.mjs";
import { createBatchPlan } from "../domain/batchPlanner.mjs";
import { createStudioPanels } from "./studioPanels.mjs";
import { createCreativeStudioPanel } from "./creativeStudioPanel.mjs";
import { createCreativeFlowPanel } from "./creativeFlowPanel.mjs";
import { createRefinementPanel } from "./refinementPanel.mjs";
import { createGalleryPanel } from "./galleryPanel.mjs";
import { createRecipePanel } from "./recipePanel.mjs";
import { createTextLayerPanel } from "./textLayerPanel.mjs";

const BATCH_PREVIEW_PAGE_SIZE = 20;
const RESULT_RECOVERY_REASONS = new Set(["image_download_failed", "result_delivery_pending", "result_capture_failed", "submission_unconfirmed"]);
const FEATURE_SWITCH_LABELS = Object.freeze([
  ["workbench", "个人创作工作台总开关"],
  ["batchPlanner", "变量批次预演与创建"],
  ["workflowRunner", "工作流与任务提交"],
  ["assetLibrary", "收藏与素材管理"],
  ["newExporter", "新成品导出"],
  ["refinementRunner", "逐块 AI 精修"],
  ["compositionEngine", "精修合成"]
]);

function createElement(document, tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function createButton(document, action, label, className = "wb-button") {
  const button = createElement(document, "button", className, label);
  button.type = "button";
  button.setAttribute("data-action", action);
  return button;
}

function localDate(value) {
  if (value === null || value === undefined || value === "") return "暂无";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "暂无" : date.toLocaleString();
}

function sameTaskScope(left, right) {
  if (!left || !right || left.scope !== right.scope) return false;
  if (left.scope === "all-projects") return true;
  if (left.projectId !== right.projectId) return false;
  return left.scope !== "batch" || left.batchId === right.batchId;
}

function requestedTaskScope(state) {
  const scope = state.filters.taskScope || "current-project";
  if (scope === "all-projects") return { scope };
  if (scope === "batch") return { scope, projectId: state.filters.batchProjectId, batchId: state.filters.batchId };
  return state.projectId ? { scope: "current-project", projectId: state.projectId } : { scope: "all-projects" };
}

function taskScopeLabel(scope, task) {
  if (scope?.scope === "all-projects") return "全部项目 · " + task.projectName;
  if (scope?.scope === "batch") return "指定批次 " + scope.batchId + " · " + task.projectName;
  if (scope?.scope === "current-project") return "当前画布 · " + task.projectName;
  return "范围待确认";
}

function isTaskResultRecovery(task) {
  return task.resultRecovery === true || [task.resultRecoveryReason, task.recoveryHint, task.waitReason, task.statusDetail]
    .some((reason) => RESULT_RECOVERY_REASONS.has(reason));
}

export function createWorkbenchShell({
  document,
  host,
  canvasRoot,
  router,
  onOpenProject = () => {},
  onCreateProject = () => {},
  onNavigate = () => {},
  onTaskScopeChange = () => {},
  onBatchSelect = () => {},
  onCreateBatch = () => {},
  onRecoverBatch = () => {},
  onStudioAction = () => {},
  onGlobalPause = () => {},
  onCancelTask = null,
  onRetryTask = null,
  featureSwitches = null,
  featureSettingsMessage = "设置保存在本机。",
  onFeatureSwitchChange = async () => {},
  uiPreferences = {},
  onUiPreferenceChange = async () => {},
  onLegacyGalleryOpen = () => {},
  onClose = () => {},
}) {
  const element = createElement(document, "section", "wb-shell");
  element.id = "jsb-workbench";
  element.hidden = true;
  element.setAttribute("aria-label", "个人创作工作台");
  element.setAttribute("role", "region");

  const header = createElement(document, "header", "wb-header");
  const brand = createElement(document, "div", "wb-brand");
  const brandTitle = createElement(document, "strong", "wb-brand__title", "画境工作台");
  const brandProject = createElement(document, "span", "wb-brand__project", "正在读取画布");
  brand.append(brandTitle, brandProject);
  const closeButton = createButton(document, "close", "返回画布", "wb-button wb-button--quiet");
  closeButton.setAttribute("aria-label", "返回原画布");
  const settingsButton = createButton(document, "open-settings", "功能设置", "wb-button wb-button--quiet");
  settingsButton.addEventListener("click", () => openSettings());
  const headerActions = createElement(document, "div", "wb-header__actions");
  headerActions.append(settingsButton, closeButton);
  header.append(brand, headerActions);

  const layout = createElement(document, "div", "wb-layout");
  const navigation = createElement(document, "aside", "wb-navigation");
  navigation.setAttribute("aria-label", "工作台导航");
  const navHeading = createElement(document, "h2", "wb-heading", "工作区");
  const navList = createElement(document, "nav", "wb-nav-list");
  navList.setAttribute("aria-label", "工作台栏目");
  const navButtons = new Map();
  const collapsedViewLabels = { canvas: "画", assistant: "AI", gallery: "图", tasks: "任", batches: "批", workflows: "流", creative: "创", assets: "素", exports: "出", backup: "备", refinement: "精" };
  for (const view of WORKBENCH_VIEWS) {
    const button = createButton(document, "navigate", view.label, "wb-nav-button");
    button.setAttribute("data-view", view.id);
    button.setAttribute("data-collapsed-label", collapsedViewLabels[view.id] || view.label.slice(0, 1));
    button.setAttribute("aria-label", view.label);
    button.addEventListener("click", () => {
      router.navigate(view.id);
      render();
      return onNavigate(view.id);
    });
    navButtons.set(view.id, button);
    navList.append(button);
  }

  const projectHeading = createElement(document, "h2", "wb-heading wb-heading--projects", "画布");
  const projectFilterLabel = createElement(document, "label", "wb-field");
  projectFilterLabel.append(createElement(document, "span", "", "筛选画布"));
  const projectFilter = createElement(document, "input", "wb-input");
  projectFilter.type = "search";
  projectFilter.setAttribute("data-project-filter", "");
  projectFilter.setAttribute("aria-label", "筛选画布");
  projectFilter.addEventListener("input", () => {
    router.setFilter("projects", projectFilter.value);
    renderProjects();
  });
  projectFilterLabel.append(projectFilter);

  const projectList = createElement(document, "div", "wb-project-list");
  projectList.setAttribute("aria-label", "画布列表");
  const projectActions = createElement(document, "div", "wb-project-actions");
  const openButton = createButton(document, "open-project", "打开所选画布", "wb-button");
  projectActions.append(openButton);

  const newProjectForm = createElement(document, "div", "wb-create-project");
  const newProjectName = createElement(document, "input", "wb-input");
  newProjectName.type = "text";
  newProjectName.setAttribute("data-project-name", "");
  newProjectName.setAttribute("aria-label", "新画布名称");
  newProjectName.setAttribute("placeholder", "新画布名称");
  const createButtonElement = createButton(document, "create-project", "新建画布", "wb-button wb-button--quiet");
  newProjectForm.append(newProjectName, createButtonElement);
  navigation.append(navHeading, navList, projectHeading, projectFilterLabel, projectList, projectActions, newProjectForm);

  const main = createElement(document, "main", "wb-main");
  main.setAttribute("aria-live", "polite");
  const mainHeader = createElement(document, "header", "wb-main__header");
  const viewTitle = createElement(document, "h1", "wb-view-title", "画布");
  const status = createElement(document, "p", "wb-status", "正在读取画布");
  status.setAttribute("role", "status");
  mainHeader.append(viewTitle, status);
  const content = createElement(document, "div", "wb-content");
  main.append(mainHeader, content);

  const details = createElement(document, "aside", "wb-details");
  details.setAttribute("aria-label", "当前详情");
  details.append(createElement(document, "h2", "wb-heading", "详情"));
  const detailContent = createElement(document, "div", "wb-detail-content");
  detailContent.setAttribute("data-task-detail", "");
  details.append(detailContent);
  layout.append(navigation, main, details);
  element.append(header, layout);

  const settingsPanel = createElement(document, "section", "wb-feature-settings");
  settingsPanel.id = "jsb-workbench-settings";
  settingsPanel.hidden = true;
  settingsPanel.setAttribute("role", "dialog");
  settingsPanel.setAttribute("aria-modal", "true");
  settingsPanel.setAttribute("aria-label", "工作台功能设置");
  const settingsCard = createElement(document, "div", "wb-feature-settings__card");
  const settingsHeader = createElement(document, "header", "wb-feature-settings__header");
  settingsHeader.append(createElement(document, "h2", "wb-feature-settings__title", "工作台功能设置"));
  const settingsClose = createButton(document, "close-settings", "关闭", "wb-button wb-button--quiet");
  settingsHeader.append(settingsClose);
  const settingsDescription = createElement(document, "p", "wb-feature-settings__description", "停用功能会保留已保存内容；正在进行的本地操作会先收尾。关闭总开关后，原画布仍可使用，也能从这里重新开启。");
  const settingsStatus = createElement(document, "p", "wb-feature-settings__status", featureSettingsMessage);
  settingsStatus.setAttribute("role", "status");
  const settingsList = createElement(document, "div", "wb-feature-settings__list");
  const uiPreferenceHeading = createElement(document, "h3", "wb-feature-settings__section-title", "界面设置");
  const uiPreferenceList = createElement(document, "div", "wb-feature-settings__list");
  settingsCard.append(settingsHeader, settingsDescription, settingsStatus, settingsList, uiPreferenceHeading, uiPreferenceList);
  settingsPanel.append(settingsCard);
  host.append(element, settingsPanel);

  let isOpen = false;
  let savedCanvasState = null;
  let previousFocus = null;
  let settingsPreviousFocus = null;
  let settingsChangePending = false;
  let projects = [];
  let currentProject = null;
  let taskSnapshot = null;
  let workbenchBatches = [];
  let taskError = "";
  let currentStatus = "正在读取画布";
  const batchDraft = {
    promptTemplate: "",
    variablesText: "",
    mode: "pair",
    repeatCount: "1",
    maxItems: "200",
    projectName: "",
    runMode: "create-only",
    referenceAssetIds: new Set()
  };
  let batchPreview = null;
  let batchPreviewKey = "";
  let previewPage = 1;
  let batchCreatePending = false;
  let batchCreationNotice = "";
  let batchCreationNeedsRecovery = false;
  let batchCreationBatchId = "";
  let currentUiPreferences = normalizeUiPreferences(uiPreferences);
  let studioData = {};
  const studioPanels = createStudioPanels({ document, onAction: onStudioAction });
  const creativeStudioPanel = createCreativeStudioPanel({ document, onAction: onStudioAction });
  const creativeFlowPanel = createCreativeFlowPanel({ document, onAction: onStudioAction });
  const refinementPanel = createRefinementPanel({ document, onAction: onStudioAction, onStatus: setStatus });
  const galleryPanel = createGalleryPanel({
    document,
    onAction: (action, payload) => onStudioAction(action, action === "prepare-export" ? { ...payload, fromGallery: true } : payload)
  });
  const assistantPanel = createAssistantPanel({document,onAction:onStudioAction});
  const recipePanel = createRecipePanel({ document, onAction: onStudioAction });
  const textLayerPanel = createTextLayerPanel({ document, onAction: onStudioAction });

  function normalizeUiPreferences(value = {}) {
    return {
      version: 1,
      newGalleryEnabled: value?.version === 1 ? value.newGalleryEnabled !== false : true,
      theme: value?.version === 1 && value.theme === "light" ? "light" : "dark",
      density: value?.version === 1 && value.density === "compact" ? "compact" : "comfortable",
      sidebarCollapsed: value?.version === 1 && value.sidebarCollapsed === true,
      detailsVisible: value?.version === 1 ? value.detailsVisible !== false : true
    };
  }

  function applyUiPreferences() {
    element.dataset.uiVersion = currentUiPreferences.newGalleryEnabled ? "2" : "legacy";
    element.dataset.theme = currentUiPreferences.theme;
    element.dataset.density = currentUiPreferences.density;
    layout.dataset.sidebarCollapsed = String(currentUiPreferences.sidebarCollapsed);
    details.hidden = !currentUiPreferences.detailsVisible;
  }

  async function updateUiPreference(name, value, control) {
    if (settingsChangePending) return;
    settingsChangePending = true;
    if (control) control.disabled = true;
    settingsStatus.textContent = "正在保存界面设置…";
    try {
      const saved = await onUiPreferenceChange(name, value);
      setUiPreferences(saved || { ...currentUiPreferences, [name]: value });
      settingsStatus.textContent = "界面设置已保存。";
    } catch (error) {
      settingsStatus.textContent = error instanceof Error ? `界面设置未能保存：${error.message}` : "界面设置未能保存。";
    } finally {
      settingsChangePending = false;
      renderUiPreferences();
    }
  }

  function renderUiPreferences() {
    uiPreferenceList.replaceChildren();
    const checkboxSettings = [
      ["newGalleryEnabled", "使用新版结果画廊"],
      ["sidebarCollapsed", "折叠工作台侧栏"],
      ["detailsVisible", "显示右侧详情"]
    ];
    for (const [name, labelText] of checkboxSettings) {
      const label = createElement(document, "label", "wb-feature-settings__row");
      const text = createElement(document, "span", "wb-feature-settings__label", labelText);
      const input = createElement(document, "input", "wb-feature-settings__checkbox");
      input.type = "checkbox";
      input.checked = currentUiPreferences[name] === true;
      input.disabled = settingsChangePending;
      input.setAttribute("data-ui-preference", name);
      input.setAttribute("aria-label", labelText);
      input.addEventListener("change", () => updateUiPreference(name, input.checked, input));
      label.append(text, input);
      uiPreferenceList.append(label);
    }
    for (const [name, labelText, choices] of [
      ["theme", "外观", [["dark", "深色"], ["light", "浅色"]]],
      ["density", "画廊密度", [["comfortable", "舒适"], ["compact", "紧凑"]]]
    ]) {
      const label = createElement(document, "label", "wb-feature-settings__row");
      const text = createElement(document, "span", "wb-feature-settings__label", labelText);
      const select = createElement(document, "select", "wb-input");
      select.setAttribute("data-ui-preference", name);
      select.setAttribute("aria-label", labelText);
      for (const [value, optionLabel] of choices) {
        const option = createElement(document, "option", "", optionLabel);
        option.value = value;
        select.append(option);
      }
      select.value = currentUiPreferences[name];
      select.disabled = settingsChangePending;
      select.addEventListener("change", () => updateUiPreference(name, select.value, select));
      label.append(text, select);
      uiPreferenceList.append(label);
    }
  }

  applyUiPreferences();

  function setStatus(message) {
    currentStatus = String(message || "");
    status.textContent = currentStatus;
  }

  function featureSettingsSnapshot() {
    try {
      return featureSwitches?.getSettings?.() || Object.fromEntries(FEATURE_SWITCH_LABELS.map(([feature]) => [feature, true]));
    } catch {
      return Object.fromEntries(FEATURE_SWITCH_LABELS.map(([feature]) => [feature, false]));
    }
  }

  async function changeFeatureSwitch(feature, enabled, control) {
    if (settingsChangePending) return;
    settingsChangePending = true;
    control.disabled = true;
    settingsStatus.textContent = enabled ? "正在启用功能…" : "正在停用并收尾本地操作…";
    try {
      await onFeatureSwitchChange(feature, enabled);
      settingsStatus.textContent = "设置已保存。";
    } catch (error) {
      settingsStatus.textContent = error instanceof Error ? `设置未能保存：${error.message}` : "设置未能保存。";
    } finally {
      settingsChangePending = false;
      renderFeatureSettings();
    }
  }

  function renderFeatureSettings() {
    const settings = featureSettingsSnapshot();
    settingsList.replaceChildren();
    for (const [feature, labelText] of FEATURE_SWITCH_LABELS) {
      const label = createElement(document, "label", "wb-feature-settings__row");
      const text = createElement(document, "span", "wb-feature-settings__label", labelText);
      const input = createElement(document, "input", "wb-feature-settings__checkbox");
      input.type = "checkbox";
      input.checked = settings[feature] === true;
      input.disabled = settingsChangePending;
      input.setAttribute("data-feature-switch", feature);
      input.setAttribute("aria-label", labelText);
      input.addEventListener("change", () => changeFeatureSwitch(feature, input.checked, input));
      label.append(text, input);
      settingsList.append(label);
    }
    renderUiPreferences();
  }

  function settingsKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSettings();
    }
  }

  function openSettings() {
    if (!settingsPanel.hidden) return;
    settingsPreviousFocus = document.activeElement;
    renderFeatureSettings();
    settingsPanel.hidden = false;
    document.addEventListener?.("keydown", settingsKeydown);
    settingsClose.focus();
  }

  function closeSettings() {
    if (settingsPanel.hidden) return;
    settingsPanel.hidden = true;
    document.removeEventListener?.("keydown", settingsKeydown);
    const focusTarget = settingsPreviousFocus;
    settingsPreviousFocus = null;
    if (focusTarget && document.contains(focusTarget)
      && (!element.hidden || !element.contains(focusTarget))) focusTarget.focus?.();
  }

  settingsClose.addEventListener("click", closeSettings);
  featureSwitches?.subscribe?.(() => {
    if (!settingsPanel.hidden) renderFeatureSettings();
    if (!featureSwitches.isEnabled("workbench") && isOpen) close();
  });

  function referenceAssets() {
    const assets = new Map();
    for (const node of currentProject?.graph?.nodes || []) {
      if (["image", "result", "file"].includes(node?.kind)
        && typeof node.assetId === "string" && node.assetId && !assets.has(node.assetId)) {
        assets.set(node.assetId, node);
      }
    }
    return [...assets].map(([assetId, node]) => ({
      assetId,
      label: String(node.title || node.name || assetId) + " · " + ({ image: "图像", result: "结果", file: "文件" }[node.kind] || "素材")
    }));
  }

  function parseBatchVariables(value) {
    return String(value || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
      const separator = line.indexOf("=");
      if (separator < 0) return { name: line, values: [] };
      return {
        name: line.slice(0, separator).trim(),
        values: line.slice(separator + 1).split("|").map((item) => item.trim())
      };
    });
  }

  function batchPlanInput() {
    return {
      promptTemplate: batchDraft.promptTemplate,
      variables: parseBatchVariables(batchDraft.variablesText),
      mode: batchDraft.mode,
      repeatCount: Number(batchDraft.repeatCount),
      maxItems: Number(batchDraft.maxItems),
      referenceAssetIds: [...batchDraft.referenceAssetIds],
      availableReferenceAssetIds: referenceAssets().map(({ assetId }) => assetId)
    };
  }

  function batchInputKey() {
    return JSON.stringify({
      projectId: currentProject?.id || null,
      projectName: batchDraft.projectName,
      ...batchPlanInput(),
      referenceAssetIds: [...batchDraft.referenceAssetIds].sort()
    });
  }

  function invalidateBatchPreview() {
    batchPreview = null;
    batchPreviewKey = "";
    previewPage = 1;
  }

  function canCreateBatch() {
    return Boolean(!batchCreationNeedsRecovery
      && batchDraft.projectName.trim()
      && batchPreview?.valid
      && batchPreview.errors.length === 0
      && batchPreviewKey === batchInputKey());
  }

  function renderProjects() {
    const filter = String(router.getState().filters.projects || "").trim().toLocaleLowerCase();
    const visibleProjects = projects.filter((project) => (project.name + " " + project.id).toLocaleLowerCase().includes(filter));
    projectList.replaceChildren();
    for (const project of visibleProjects) {
      const button = createButton(document, "select-project", project.name, "wb-project-button");
      button.setAttribute("data-project-id", project.id);
      button.setAttribute("aria-pressed", String(router.getState().selectedId === project.id));
      button.addEventListener("click", () => {
        router.select(project.id);
        render();
      });
      projectList.append(button);
    }
    if (projects.length === 0) {
      projectList.append(createElement(document, "p", "wb-empty", "还没有画布。"));
    } else if (visibleProjects.length === 0) {
      projectList.append(createElement(document, "p", "wb-empty", "没有找到符合条件的画布。"));
    }
    openButton.disabled = !router.getState().selectedId && !router.getState().projectId;
  }

  function renderContent() {
    const state = router.getState();
    const view = WORKBENCH_VIEWS.find((entry) => entry.id === state.view) || WORKBENCH_VIEWS[0];
    viewTitle.textContent = view.label;
    if (state.view !== "gallery") galleryPanel.dispose();
    if (state.view !== "creative") creativeStudioPanel.dispose();
    element.dataset.assistant = String(state.view==="assistant");
    if (state.view === "assistant") {
      assistantPanel.mount(content,currentProject,isOpen);
    } else {
      assistantPanel.unmount();
      content.replaceChildren();
    }
    if (state.view === "assistant") {
      // Keep the editor mounted through asynchronous workbench refreshes.
    } else if (state.view === "canvas") {
      content.append(
        createElement(document, "h2", "wb-content__title", currentProject?.name || "尚未打开画布"),
        createElement(document, "p", "wb-content__copy", currentProject
          ? "这里展示当前画布信息。返回画布后可继续编辑。"
          : "选择左侧画布，或新建一张画布。")
      );
      const textLayerHost = createElement(document, "div", "wb-text-layer-host");
      textLayerPanel.render(textLayerHost, { ...studioData, currentProjectId: currentProject?.id || null });
      content.append(textLayerHost);
    } else if (state.view === "tasks" || state.view === "batches") {
      renderTaskControls(state);
      if (state.view === "batches") renderBatches(state);
      renderTasks(state);
    } else if (state.view === "gallery") {
      if (currentUiPreferences.newGalleryEnabled) {
        galleryPanel.render(content, { ...studioData, currentProjectId: currentProject?.id || null });
      } else {
        const fallback = createElement(document, "section", "wb-studio-card");
        fallback.append(
          createElement(document, "h2", "wb-content__title", "已启用旧版结果画廊"),
          createElement(document, "p", "wb-content__copy", "新版结果画廊已关闭；你保存的画布、任务和素材保持不变。")
        );
        const openLegacy = createButton(document, "open-legacy-gallery", "打开旧版结果画廊");
        openLegacy.addEventListener("click", () => {
          close();
          onLegacyGalleryOpen();
        });
        fallback.append(openLegacy);
        content.append(fallback);
      }
    } else if (state.view === "refinement") {
      refinementPanel.render(content, { ...studioData, currentProjectId: currentProject?.id || null });
    } else if (state.view === "creative") {
      creativeStudioPanel.render(content, studioData);
    } else if (state.view === "workflows") {
      studioPanels.render(state.view, content, { ...studioData, currentProjectId: currentProject?.id || null });
      const flowContainer = createElement(document, "div", "wb-creative-flow");
      creativeFlowPanel.render(flowContainer, {
        ...studioData,
        activeProjectId: studioData.activeProjectId === studioData.activeCreativeProjectId
          ? studioData.activeProjectId : null
      });
      content.append(flowContainer);
      const recipeContainer = createElement(document, "div", "wb-recipe-panel");
      recipePanel.render(recipeContainer, studioData);
      content.append(recipeContainer);
    } else if (["assets", "exports"].includes(state.view)) {
      studioPanels.render(state.view, content, { ...studioData, currentProjectId: currentProject?.id || null });
    } else {
      const emptyLabels = {
        tasks: "这里暂时没有任务内容。",
        batches: "这里暂时没有批次内容。",
        workflows: "这里暂时没有工作流内容。",
        assets: "这里暂时没有素材内容。",
        exports: "这里暂时没有导出记录。"
      };
      content.append(createElement(document, "p", "wb-empty-view", emptyLabels[state.view] || "这里暂时没有内容。"));
    }
    renderDetails();
    for (const [id, button] of navButtons) {
      if (id === state.view) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    projectFilter.value = String(state.filters.projects || "");
    renderProjects();
    status.textContent = currentStatus;
  }

  function renderDetails() {
    detailContent.replaceChildren();
    const state = router.getState();
    const selectedTask = taskSnapshot?.tasks?.find((task) => task.key === state.taskSelectedKey);
    if ((state.view === "tasks" || state.view === "batches") && selectedTask) {
      const aspectRatio = selectedTask.parameters.aspectRatioEnabled
        ? selectedTask.parameters.aspectRatio || "自动"
        : "未启用";
      detailContent.append(
        createElement(document, "h3", "wb-detail-title", selectedTask.name),
        createElement(document, "p", "wb-detail-copy", selectedTask.projectName + " · " + selectedTask.taskId),
        createElement(document, "p", "wb-detail-copy", "范围：" + taskScopeLabel(taskSnapshot.actualScope, selectedTask)),
        createElement(document, "p", "wb-detail-copy", "状态：" + taskStatusLabel(selectedTask.displayStatus)),
        createElement(document, "p", "wb-detail-copy", "运行编号：" + (selectedTask.runId || "暂无")),
        createElement(document, "p", "wb-detail-copy", "画布最近更新：" + localDate(selectedTask.updatedAt)),
        createElement(document, "p", "wb-detail-copy", "等待原因：" + (selectedTask.waitReason || "暂无")),
        createElement(document, "p", "wb-detail-copy", "冷却剩余：" + (selectedTask.cooldownRemainingMs ? Math.ceil(selectedTask.cooldownRemainingMs / 1000) + " 秒" : "无")),
        createElement(document, "p", "wb-detail-copy", "站点：" + (selectedTask.site || "暂无")),
        createElement(document, "p", "wb-detail-copy", "恢复提示：" + (selectedTask.recoveryHint || "暂无")),
        createElement(document, "h3", "wb-detail-title", "当前任务参数（不是历史运行参数）"),
        createElement(document, "p", "wb-detail-copy", "提示词：" + (selectedTask.parameters.prompt || "暂无")),
        createElement(document, "p", "wb-detail-copy", "画面比例：" + aspectRatio),
        createElement(document, "p", "wb-detail-copy", "透明背景：" + (selectedTask.parameters.transparentBackground ? "开启" : "关闭")),
        createElement(document, "p", "wb-detail-copy", "结果来源：" + (selectedTask.resultSource.map((entry) => entry.resultId).join("、") || "暂无"))
      );
      renderTaskDetailAction(selectedTask);
      brandProject.textContent = selectedTask.projectName;
      return;
    }
    if (!currentProject) {
      detailContent.append(createElement(document, "p", "wb-empty", "打开画布后，这里会显示画布详情。"));
      brandProject.textContent = "暂未打开画布";
      return;
    }
    const nodes = currentProject.graph?.nodes;
    detailContent.append(
      createElement(document, "h3", "wb-detail-title", currentProject.name || "未命名画布"),
      createElement(document, "p", "wb-detail-copy", String(Array.isArray(nodes) ? nodes.length : 0) + " 项内容")
    );
    brandProject.textContent = currentProject.name || "未命名画布";
  }

  function taskStatusLabel(status) {
    const labels = {
      idle: "未开始", queued: "等待中", waiting: "等待中", running: "进行中", sending: "正在发送", generating: "正在等待结果",
      completed: "已完成", failed: "失败", manual_action: "需要处理", cancelled: "已取消",
      prepared: "待恢复", coreApplied: "画布已创建", created: "已创建", creating: "创建中",
      rejected: "创建失败", not_started: "未开始", "creation-unknown": "创建状态待核实"
    };
    return labels[status] || "状态未知";
  }

  function currentTaskForAction(task, scope) {
    const snapshot = taskSnapshot;
    const state = router.getState();
    const currentTask = snapshot?.tasks?.find((entry) => entry.projectId === task.projectId && entry.taskId === task.taskId && entry.key === task.key);
    if (!currentTask) return null;
    if (state.taskSelectedKey !== task.key
      || snapshot.sequenceAvailable !== true
      || !Number.isSafeInteger(snapshot.sequence)
      || !sameTaskScope(snapshot.actualScope, scope)
      || !sameTaskScope(snapshot.actualScope, requestedTaskScope(state))
      || !["saved-project", "committed-event"].includes(currentTask.source)) return null;
    return currentTask;
  }

  function taskActionEnabled(task, action, scope) {
    const currentTask = currentTaskForAction(task, scope);
    if (!currentTask) return false;
    const queueActive = ["waiting", "running"].includes(currentTask.queueState);
    const visibleActive = ["waiting", "running"].includes(currentTask.displayStatus);
    if (action === "cancel") {
      return typeof onCancelTask === "function" && queueActive && visibleActive;
    }
    return typeof onRetryTask === "function"
      && currentTask.rawStatus === "failed"
      && !queueActive
      && currentTask.queueState !== "retrying"
      && !isTaskResultRecovery(currentTask);
  }

  function taskActionDisabledReason(task, action, scope) {
    const currentTask = currentTaskForAction(task, scope);
    if (!currentTask) return "范围或持久状态已变化，刷新任务后再操作。";
    if (action === "retry" && isTaskResultRecovery(currentTask)) return "正在处理原运行结果恢复，不能重新提交生成。";
    if (typeof (action === "cancel" ? onCancelTask : onRetryTask) !== "function") return "后台任务操作尚未连接。";
    if (action === "cancel") return "仅支持取消当前排队或运行中的任务。";
    if (currentTask.rawStatus !== "failed") return "仅支持重试已保存为失败的任务。";
    if (["waiting", "running", "retrying"].includes(currentTask.queueState)) return "该任务已有队列状态，暂不能重试。";
    return "当前状态暂不支持重试。";
  }

  function retryOutcomeText(result) {
    if (result?.status === "original-result-recovered") return "已恢复原运行结果；没有重新提交生成。";
    if (result?.status === "result-recovery-requested" || result?.resultRecovery) return "正在尝试恢复原运行结果；尚未确认结果已保存。";
    if (result?.status === "retry-queued" || result?.retried === 1) return "已重新排队新的尝试；生成结果尚未确认。";
    return "重试请求未确认入队；请刷新任务状态后确认。";
  }

  async function runTaskDetailAction(action, task, scope, button) {
    if (!taskActionEnabled(task, action, scope)) {
      button.disabled = true;
      setStatus(taskActionDisabledReason(task, action, scope));
      return;
    }
    button.disabled = true;
    setStatus(action === "cancel" ? "正在提交取消请求…" : "正在提交重试请求…");
    try {
      const payload = { scope: { ...scope }, projectId: task.projectId, taskId: task.taskId };
      const result = await (action === "cancel" ? onCancelTask(payload) : onRetryTask(payload));
      if (action === "cancel") {
        setStatus(result?.confirmedCancelled === true ? "取消状态已保存。" : "已请求取消；等待持久任务状态更新。");
      } else {
        setStatus(retryOutcomeText(result));
      }
    } catch {
      setStatus(action === "cancel" ? "取消请求未被接受；请刷新任务状态后重试。" : "重试请求未被接受；请刷新任务状态后重试。");
    } finally {
      button.disabled = !taskActionEnabled(task, action, scope);
    }
  }

  function renderTaskDetailAction(task) {
    const scope = taskSnapshot.actualScope;
    const queueActive = ["waiting", "running"].includes(task.queueState) && ["waiting", "running"].includes(task.displayStatus);
    const retryCandidate = task.rawStatus === "failed";
    if (!queueActive && !retryCandidate) return;
    const action = queueActive ? "cancel" : "retry";
    const button = createButton(document, action === "cancel" ? "cancel-task" : "retry-task", action === "cancel" ? "取消此任务" : "重试失败任务", "wb-button wb-button--quiet");
    button.setAttribute("data-project-id", task.projectId);
    button.setAttribute("data-task-id", task.taskId);
    button.setAttribute("data-action-scope", JSON.stringify(scope));
    button.disabled = !taskActionEnabled(task, action, scope);
    const actions = createElement(document, "div", "wb-task-detail-actions");
    actions.setAttribute("data-task-actions", "");
    actions.append(button);
    if (button.disabled) actions.append(createElement(document, "p", "wb-detail-copy wb-task-action-note", taskActionDisabledReason(task, action, scope)));
    button.addEventListener("click", () => runTaskDetailAction(action, task, scope, button));
    detailContent.append(actions);
  }

  function renderTaskControls(state) {
    const scope = state.filters.taskScope || "current-project";
    const label = createElement(document, "label", "wb-field", "查看范围");
    const selector = createElement(document, "select", "wb-input");
    selector.setAttribute("data-task-scope", "");
    const options = [
      ["current-project", "当前画布"],
      ...(scope === "batch" ? [["batch", "指定批次"]] : []),
      ["all-projects", "全部项目"]
    ];
    for (const [value, text] of options) {
      const option = createElement(document, "option", "", text);
      option.value = value;
      if (value === "current-project" && !state.projectId) option.disabled = true;
      selector.append(option);
    }
    selector.value = scope;
    selector.addEventListener("change", () => {
      router.setFilter("taskScope", selector.value);
      router.setFilter("batchId", null);
      router.setFilter("batchProjectId", null);
      render();
      return onTaskScopeChange(selector.value);
    });
    label.append(selector);
    content.append(label);
    if (state.view === "tasks") {
      const pauseButton = createButton(document, "pause-all", taskSnapshot?.paused ? "恢复全部项目任务" : "暂停全部项目任务", "wb-button wb-button--quiet");
      pauseButton.disabled = taskSnapshot?.operations?.pauseAll?.enabled !== true;
      pauseButton.addEventListener("click", async () => {
        pauseButton.disabled = true;
        try {
          const result = await onGlobalPause(!taskSnapshot?.paused);
          setStatus(result?.paused ? "已暂停全部项目任务。" : "已恢复全部项目任务。");
        } catch {
          setStatus("全局队列状态没有更新，请稍后重试。");
        } finally {
          pauseButton.disabled = false;
        }
      });
      content.append(pauseButton, createElement(document, "p", "wb-content__copy", "暂停或恢复会影响全部项目。"));
    }
    content.append(
      createElement(document, "p", "wb-disabled-action", "批次停止暂不可用：现有方式会移除排队任务，但不会同步保存任务状态。"),
      createElement(document, "p", "wb-disabled-action", "定位暂不可用：请通过画布名称和任务编号核对。")
    );
    if (taskError) content.append(createElement(document, "p", "wb-empty-view", taskError));
    else if (!taskSnapshot) content.append(createElement(document, "p", "wb-empty-view", "正在读取任务…"));
  }

  function updateBatchDraft(key, value, selector, control) {
    const hadFocus = document.activeElement === control;
    const selectionStart = control.selectionStart;
    const selectionEnd = control.selectionEnd;
    batchDraft[key] = value;
    invalidateBatchPreview();
    render();
    if (hadFocus) {
      const replacement = content.querySelector(selector);
      replacement?.focus();
      if (Number.isInteger(selectionStart) && Number.isInteger(selectionEnd)) {
        replacement?.setSelectionRange?.(selectionStart, selectionEnd);
      }
    }
  }

  function renderBatchPreview(container) {
    const preview = createElement(document, "section", "wb-batch-preview");
    preview.setAttribute("aria-label", "批次预览");
    if (!batchPreview) {
      preview.append(createElement(document, "p", "wb-empty-view", "编辑参数后生成预览；修改任一参数都会清除旧预览。"));
      container.append(preview);
      return;
    }

    if (batchPreview.errors.length) {
      const errors = createElement(document, "div", "wb-batch-errors", batchPreview.errors.map(({ message }) => message).join("\n"));
      errors.setAttribute("data-batch-errors", "");
      errors.setAttribute("role", "alert");
      preview.append(errors);
      container.append(preview);
      return;
    }

    const pageCount = Math.max(1, Math.ceil(batchPreview.items.length / BATCH_PREVIEW_PAGE_SIZE));
    preview.append(createElement(document, "p", "wb-content__copy", "共 " + batchPreview.plannedCount + " 项 · 第 " + previewPage + " / " + pageCount + " 页"));
    const list = createElement(document, "div", "wb-batch-preview-list");
    const start = (previewPage - 1) * BATCH_PREVIEW_PAGE_SIZE;
    for (const item of batchPreview.items.slice(start, start + BATCH_PREVIEW_PAGE_SIZE)) {
      const variableSummary = Object.entries(item.variables || {}).map(([name, value]) => name + "=" + value).join(" · ") || "无";
      const ratio = item.aspectRatio === "auto" || !item.aspectRatio ? "自动" : item.aspectRatio;
      const row = createElement(document, "article", "wb-batch-preview-item",
        item.ordinal + ". " + item.prompt
          + "\n比例：" + ratio
          + " · 参考图：" + (item.referenceAssetIds?.length || 0) + " 张"
          + "\n变量：" + variableSummary);
      row.setAttribute("data-preview-item", String(item.ordinal));
      list.append(row);
    }
    preview.append(list);

    const paging = createElement(document, "div", "wb-batch-paging");
    const previous = createButton(document, "previous-preview-page", "上一页", "wb-button wb-button--quiet");
    previous.disabled = previewPage <= 1;
    previous.addEventListener("click", () => {
      if (previewPage <= 1) return;
      previewPage -= 1;
      render();
      content.querySelector('[data-action="previous-preview-page"]')?.focus();
    });
    const page = createElement(document, "span", "wb-batch-page");
    page.setAttribute("data-preview-page", "");
    page.textContent = previewPage + " / " + pageCount;
    const next = createButton(document, "next-preview-page", "下一页", "wb-button wb-button--quiet");
    next.disabled = previewPage >= pageCount;
    next.addEventListener("click", () => {
      if (previewPage >= pageCount) return;
      previewPage += 1;
      render();
      content.querySelector('[data-action="next-preview-page"]')?.focus();
    });
    paging.append(previous, page, next);
    preview.append(paging);
    container.append(preview);
  }

  function renderBatchPlanner() {
    const section = createElement(document, "section", "wb-batch-planner");
    section.setAttribute("data-batch-planner", "");
    section.setAttribute("aria-label", "批次预演");
    section.append(
      createElement(document, "h2", "wb-content__title", "批次预演"),
      createElement(document, "p", "wb-content__copy", "先检查完整计划，再创建批次。创建不会开始运行。")
    );
    if (batchCreationNotice) {
      const notice = createElement(document, "p", "wb-batch-notice", batchCreationNotice);
      notice.setAttribute("data-batch-creation-notice", "");
      section.append(notice);
    }

    const fields = createElement(document, "div", "wb-batch-fields");
    const projectNameLabel = createElement(document, "label", "wb-field", "新画布名称");
    const projectName = createElement(document, "input", "wb-input");
    projectName.type = "text";
    projectName.maxLength = 100;
    projectName.value = batchDraft.projectName;
    projectName.setAttribute("data-batch-project-name", "");
    projectName.setAttribute("placeholder", "输入新画布名称");
    projectNameLabel.append(projectName);
    projectName.addEventListener("input", () => {
      updateBatchDraft("projectName", projectName.value, "[data-batch-project-name]", projectName);
    });

    const templateLabel = createElement(document, "label", "wb-field wb-field--wide", "提示词模板");
    const template = createElement(document, "textarea", "wb-input");
    template.value = batchDraft.promptTemplate;
    template.setAttribute("data-batch-template", "");
    template.setAttribute("placeholder", "例如：{{产品}}，{{风格}}风格");
    templateLabel.append(template);
    template.addEventListener("input", () => updateBatchDraft("promptTemplate", template.value, "[data-batch-template]", template));

    const variablesLabel = createElement(document, "label", "wb-field wb-field--wide", "变量（每行一个：名称=值1|值2）");
    const variables = createElement(document, "textarea", "wb-input");
    variables.value = batchDraft.variablesText;
    variables.setAttribute("data-batch-variables", "");
    variables.setAttribute("placeholder", "产品=茶杯|茶壶\n风格=北欧");
    variablesLabel.append(variables);
    variables.addEventListener("input", () => updateBatchDraft("variablesText", variables.value, "[data-batch-variables]", variables));

    const modeLabel = createElement(document, "label", "wb-field", "组合方式");
    const mode = createElement(document, "select", "wb-input");
    mode.setAttribute("data-batch-mode", "");
    for (const [value, label] of [["pair", "配对"], ["combine", "组合"]]) {
      const option = createElement(document, "option", "", label);
      option.value = value;
      mode.append(option);
    }
    mode.value = batchDraft.mode;
    modeLabel.append(mode);
    mode.addEventListener("change", () => updateBatchDraft("mode", mode.value, "[data-batch-mode]", mode));

    const repeatLabel = createElement(document, "label", "wb-field", "重复次数");
    const repeat = createElement(document, "input", "wb-input");
    repeat.type = "number";
    repeat.min = 1;
    repeat.max = 1000;
    repeat.step = 1;
    repeat.value = batchDraft.repeatCount;
    repeat.setAttribute("data-batch-repeat-count", "");
    repeatLabel.append(repeat);
    repeat.addEventListener("input", () => updateBatchDraft("repeatCount", repeat.value, "[data-batch-repeat-count]", repeat));

    const limitLabel = createElement(document, "label", "wb-field", "单次预览上限");
    const limit = createElement(document, "input", "wb-input");
    limit.type = "number";
    limit.min = 1;
    limit.max = 1000;
    limit.step = 1;
    limit.value = batchDraft.maxItems;
    limit.setAttribute("data-batch-max-items", "");
    limitLabel.append(limit);
    limit.addEventListener("input", () => updateBatchDraft("maxItems", limit.value, "[data-batch-max-items]", limit));

    const runModeLabel = createElement(document, "label", "wb-field", "创建方式");
    const runMode = createElement(document, "select", "wb-input");
    runMode.setAttribute("data-batch-run-mode", "");
    for (const [value, label] of [["create-only", "仅创建"], ["create-and-run", "创建并运行"]]) {
      const option = createElement(document, "option", "", label);
      option.value = value;
      runMode.append(option);
    }
    runMode.value = batchDraft.runMode;
    runModeLabel.append(runMode);
    runMode.addEventListener("change", () => {
      const hadFocus = document.activeElement === runMode;
      batchDraft.runMode = runMode.value === "create-and-run" ? "create-and-run" : "create-only";
      render();
      if (hadFocus) content.querySelector("[data-batch-run-mode]")?.focus();
    });

    const referencesLabel = createElement(document, "fieldset", "wb-batch-references");
    referencesLabel.append(createElement(document, "legend", "", "当前画布参考图"));
    const assets = referenceAssets();
    if (!assets.length) referencesLabel.append(createElement(document, "p", "wb-empty", "当前画布没有可选图像。"));
    for (const asset of assets) {
      const label = createElement(document, "label", "wb-batch-reference");
      const checkbox = createElement(document, "input");
      checkbox.type = "checkbox";
      checkbox.checked = batchDraft.referenceAssetIds.has(asset.assetId);
      checkbox.setAttribute("data-reference-id", asset.assetId);
      checkbox.setAttribute("aria-label", "选择参考图：" + asset.label);
      checkbox.addEventListener("change", () => {
        const selected = new Set(batchDraft.referenceAssetIds);
        if (checkbox.checked) selected.add(asset.assetId);
        else selected.delete(asset.assetId);
        const hadFocus = document.activeElement === checkbox;
        batchDraft.referenceAssetIds = selected;
        invalidateBatchPreview();
        render();
        if (hadFocus) {
          const replacement = content.querySelectorAll("[data-reference-id]")
            .find((entry) => entry.getAttribute("data-reference-id") === asset.assetId);
          replacement?.focus();
        }
      });
      label.append(checkbox, createElement(document, "span", "", asset.label));
      referencesLabel.append(label);
    }

    fields.append(projectNameLabel, templateLabel, variablesLabel, modeLabel, repeatLabel, limitLabel, runModeLabel, referencesLabel);
    section.append(fields);

    const actions = createElement(document, "div", "wb-batch-actions");
    const previewButton = createButton(document, "preview-batch", "生成预览", "wb-button wb-button--quiet");
    previewButton.disabled = featureSwitches?.isEnabled?.("batchPlanner") === false;
    previewButton.addEventListener("click", () => {
      batchPreview = createBatchPlan(batchPlanInput());
      batchPreviewKey = batchInputKey();
      previewPage = 1;
      render();
      content.querySelector('[data-action="preview-batch"]')?.focus();
    });
    const create = createButton(document, "create-batch", batchDraft.runMode === "create-and-run" ? "创建并运行" : "仅创建批次", "wb-button");
    const batchPlannerEnabled = featureSwitches?.isEnabled?.("batchPlanner") !== false;
    const workflowRunnerEnabled = featureSwitches?.isEnabled?.("workflowRunner") !== false;
    create.disabled = !batchPlannerEnabled || !canCreateBatch() || batchCreatePending
      || (batchDraft.runMode === "create-and-run" && !workflowRunnerEnabled);
    create.addEventListener("click", async () => {
      if (!canCreateBatch() || batchCreatePending) return;
      batchCreatePending = true;
      create.disabled = true;
      try {
        const result = await onCreateBatch({ plan: batchPreview, projectName: batchDraft.projectName.trim(), runMode: batchDraft.runMode });
        if (result?.status === "creation-unknown") {
          invalidateBatchPreview();
          batchCreationNeedsRecovery = true;
          batchCreationBatchId = typeof result.batchId === "string" ? result.batchId : "";
          batchCreationNotice = "创建状态待核实。请先从“我的创作批次”恢复原项；当前预演已作废。";
          render();
        }
      } catch {
        setStatus("批次创建没有返回确认，请先检查“我的创作批次”后再重试。");
      } finally {
        batchCreatePending = false;
        const activeCreate = content.querySelector('[data-action="create-batch"]');
        if (activeCreate) activeCreate.disabled = !batchPlannerEnabled || !canCreateBatch()
          || (batchDraft.runMode === "create-and-run" && !workflowRunnerEnabled);
      }
    });
    actions.append(previewButton, create);
    section.append(actions);
    renderBatchPreview(section);
    content.append(section);
  }

  function renderWorkbenchBatches() {
    const section = createElement(document, "section", "wb-my-batches");
    section.setAttribute("aria-label", "我的创作批次");
    section.append(createElement(document, "h2", "wb-content__title", "我的创作批次"));
    if (!workbenchBatches.length) {
      section.append(createElement(document, "p", "wb-empty-view", "创建后的批次会显示在这里。"));
      content.append(section);
      return;
    }

    for (const entry of workbenchBatches) {
      const batch = entry?.batch || entry;
      if (!batch || typeof batch.batchId !== "string") continue;
      const projectName = projects.find((project) => project.id === batch.projectId)?.name || batch.projectId || "未命名画布";
      const card = createElement(document, "article", "wb-my-batch");
      card.setAttribute("data-batch-status", String(batch.status || ""));
      card.append(
        createElement(document, "h3", "wb-my-batch__title", projectName),
        createElement(document, "p", "wb-my-batch__status", "批次 " + batch.batchId + " · " + taskStatusLabel(batch.status))
      );
      const openProject = createButton(document, "open-batch-project", "打开画布", "wb-button wb-button--quiet");
      openProject.setAttribute("data-project-id", String(batch.projectId || ""));
      openProject.setAttribute("data-batch-id", batch.batchId);
      openProject.disabled = typeof batch.projectId !== "string" || !batch.projectId;
      openProject.addEventListener("click", () => {
        if (typeof batch.projectId !== "string" || !batch.projectId) return;
        return onOpenProject(batch.projectId);
      });
      card.append(openProject);

      const items = Array.isArray(entry?.items) ? entry.items : Array.isArray(batch.items) ? batch.items : [];
      for (const item of items) {
        const states = [...new Set([item.status, item.runState].filter(Boolean))].map(taskStatusLabel);
        const itemLabel = createElement(document, "p", "wb-my-batch__item",
          (item.ordinal || "—") + " · " + (item.taskId || item.itemId || "批次项") + " · " + (states.join(" · ") || "状态未知"));
        itemLabel.setAttribute("data-item-status", String(item.status || item.runState || ""));
        card.append(itemLabel);
      }
      const command = entry?.command || batch.command;
      const commandStage = command?.stage || entry?.commandStage || batch.commandStage;
      const commandState = command?.requestState || entry?.requestState || batch.requestState;
      const needsRecovery = batch.status === "creating"
        || batch.status === "creation-unknown"
        || commandStage === "prepared"
        || commandState === "unknown"
        || items.some((item) => item.status === "creation-unknown" || item.runState === "creation-unknown");
      if (needsRecovery) {
        const recover = createButton(document, "recover-batch", "恢复批次", "wb-button wb-button--quiet");
        recover.setAttribute("data-batch-id", batch.batchId);
        recover.addEventListener("click", () => onRecoverBatch(batch.batchId));
        card.append(recover);
      }
      section.append(card);
    }
    content.append(section);
  }

  function renderBatches(state) {
    const batches = taskSnapshot?.batches || [];
    renderBatchPlanner();
    renderWorkbenchBatches();
    content.append(createElement(document, "h2", "wb-content__title", "连续生产记录"));
    if (!batches.length) {
      content.append(createElement(document, "p", "wb-empty-view", taskError || "当前范围没有连续生产记录。"));
      return;
    }
    for (const batch of batches) {
      const projectName = projects.find((project) => project.id === batch.projectId)?.name || batch.projectId;
      const progress = batch.progress || {};
      const completed = Number(progress.completed) || 0;
      const failed = Number(progress.failed) || 0;
      const total = Number(progress.total) || batch.taskIds.length;
      const button = createButton(document, "select-batch", `${projectName} · ${batch.batchId} · ${taskStatusLabel(batch.status)} · 成功 ${completed} · 失败 ${failed} / 共 ${total}`, "wb-task-card");
      button.setAttribute("data-batch-id", batch.batchId);
      button.setAttribute("data-project-id", batch.projectId);
      button.setAttribute("aria-pressed", String(state.filters.batchId === batch.batchId && state.filters.batchProjectId === batch.projectId));
      button.addEventListener("click", () => {
        router.setFilter("taskScope", "batch");
        router.setFilter("batchId", batch.batchId);
        router.setFilter("batchProjectId", batch.projectId);
        render();
        return onBatchSelect(batch);
      });
      content.append(button);
    }
  }

  function renderTasks(state) {
    if (taskError || !taskSnapshot) return;
    const filter = String(state.filters.tasks || "").trim().toLocaleLowerCase();
    const tasks = taskSnapshot.tasks.filter((task) =>
      (task.name + " " + task.projectName + " " + task.taskId).toLocaleLowerCase().includes(filter));
    content.append(createElement(document, "p", "wb-content__copy",
      `共 ${taskSnapshot.stats.total} 项 · 等待 ${taskSnapshot.stats.waiting} · 进行中 ${taskSnapshot.stats.running} · 已完成 ${taskSnapshot.stats.completed} · 失败 ${taskSnapshot.stats.failed}`));
    const filterLabel = createElement(document, "label", "wb-field", "筛选任务");
    const filterInput = createElement(document, "input", "wb-input");
    filterInput.type = "search";
    filterInput.value = state.filters.tasks || "";
    filterInput.setAttribute("data-task-filter", "");
    filterInput.addEventListener("input", () => {
      const hadFocus = document.activeElement === filterInput;
      const selectionStart = filterInput.selectionStart;
      const selectionEnd = filterInput.selectionEnd;
      router.setFilter("tasks", filterInput.value);
      render();
      if (hadFocus) {
        const replacement = content.querySelector("[data-task-filter]");
        replacement?.focus();
        if (Number.isInteger(selectionStart) && Number.isInteger(selectionEnd)) replacement?.setSelectionRange?.(selectionStart, selectionEnd);
      }
    });
    filterLabel.append(filterInput);
    content.append(filterLabel);
    if (!tasks.length) {
      content.append(createElement(document, "p", "wb-empty-view", "没有符合条件的任务。"));
      return;
    }
    for (const task of tasks) {
      const name = taskSnapshot.actualScope.scope === "all-projects" ? `${task.projectName} · ${task.name}` : task.name;
      const summary = [
        task.waitReason ? `原因：${task.waitReason}` : "",
        task.cooldownRemainingMs > 0 ? `冷却：${Math.ceil(task.cooldownRemainingMs / 1000)} 秒` : "",
        task.site ? `站点：${task.site}` : "",
        task.recoveryHint ? `恢复提示：${task.recoveryHint}` : ""
      ].filter(Boolean);
      const label = [name, taskStatusLabel(task.displayStatus), ...summary].join(" · ");
      const button = createButton(document, "select-task", label, "wb-task-card");
      button.setAttribute("data-task-key", task.key);
      button.setAttribute("aria-pressed", String(state.taskSelectedKey === task.key));
      button.addEventListener("click", () => {
        router.selectTask(task.key);
        render();
        content.querySelectorAll("[data-task-key]").find((entry) => entry.getAttribute("data-task-key") === task.key)?.focus();
      });
      content.append(button);
    }
  }

  function render() {
    applyUiPreferences();
    renderContent();
  }

  function setUiPreferences(value) {
    currentUiPreferences = normalizeUiPreferences(value);
    applyUiPreferences();
    if (settingsPanel && !settingsPanel.hidden) renderUiPreferences();
    render();
    return { ...currentUiPreferences };
  }

  function setProjects(nextProjects) {
    projects = Array.isArray(nextProjects)
      ? nextProjects.filter((project) => project && typeof project.id === "string").map(({ id, name, updatedAt }) => ({
        id,
        name: String(name || "未命名画布"),
        updatedAt
      }))
      : [];
    render();
  }

  function setCurrentProject(project) {
    const projectChanged = project?.id !== currentProject?.id;
    currentProject = project || null;
    if (projectChanged) {
      batchDraft.projectName = currentProject?.name ? currentProject.name + " 批次" : "";
    }
    const availableReferences = new Set(referenceAssets().map(({ assetId }) => assetId));
    batchDraft.referenceAssetIds = new Set([...batchDraft.referenceAssetIds].filter((assetId) => availableReferences.has(assetId)));
    invalidateBatchPreview();
    render();
  }

  function setWorkbenchBatches(batches) {
    workbenchBatches = Array.isArray(batches) ? batches : [];
    if (batchCreationNeedsRecovery && batchCreationBatchId) {
      const resolved = workbenchBatches.some((entry) => {
        const batch = entry?.batch || entry;
        return batch?.batchId === batchCreationBatchId && !["creating", "creation-unknown"].includes(batch.status);
      });
      if (resolved) {
        batchCreationNeedsRecovery = false;
        batchCreationBatchId = "";
        batchCreationNotice = "";
      }
    }
    render();
  }

  function setStudioData(data = {}) {
    const wasExporting = studioData.exportProgress?.active;
    studioData = { ...studioData, ...data };
    // Chunk acknowledgements must not unmount the viewer or re-decode the page.
    if (Object.keys(data).every(key => key === "exportProgress" || key === "exportPlan")) {
      const view = router.getState().view;
      if (view === "gallery" && currentUiPreferences.newGalleryEnabled) {
        if ("exportProgress" in data) galleryPanel.updateExportProgress(data.exportProgress);
        return;
      }
      if (view !== "exports") return;
      if (data.exportPlan === null && !wasExporting && !data.exportProgress) {
        // Keep keyboard focus and the caret in the settings field being edited.
        studioPanels.clearExportPreview();
        return;
      }
      if (wasExporting && data.exportProgress?.active && !("exportPlan" in data)) {
        studioPanels.updateExportProgress(data.exportProgress);
        return;
      }
    }
    render();
  }

  function setTaskSnapshot(snapshot) {
    taskSnapshot = snapshot || null;
    taskError = "";
    render();
  }

  function setTaskError(message) {
    taskError = String(message || "");
    taskSnapshot = null;
    render();
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    previousFocus = document.activeElement;
    savedCanvasState = {
      hidden: canvasRoot.hidden,
      inert: canvasRoot.inert,
      ariaHidden: canvasRoot.getAttribute("aria-hidden")
    };
    canvasRoot.hidden = true;
    canvasRoot.inert = true;
    canvasRoot.setAttribute("aria-hidden", "true");
    element.hidden = false;
    render();
    closeButton.focus();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    assistantPanel.unmount();
    galleryPanel.dispose();
    creativeStudioPanel.dispose();
    element.hidden = true;
    canvasRoot.hidden = savedCanvasState.hidden;
    canvasRoot.inert = savedCanvasState.inert;
    if (savedCanvasState.ariaHidden === null) canvasRoot.removeAttribute("aria-hidden");
    else canvasRoot.setAttribute("aria-hidden", savedCanvasState.ariaHidden);
    savedCanvasState = null;
    const focusTarget = previousFocus;
    previousFocus = null;
    if (focusTarget && document.contains(focusTarget)) focusTarget.focus();
    onClose();
  }

  openButton.addEventListener("click", () => {
    const projectId = router.getState().selectedId || router.getState().projectId;
    if (!projectId) {
      setStatus("先选择一张画布。");
      return;
    }
    void Promise.resolve(onOpenProject(projectId)).catch(() => setStatus("画布没有打开，请重试。"));
  });
  createButtonElement.addEventListener("click", () => {
    const name = newProjectName.value.trim();
    if (!name) {
      setStatus("先输入新画布名称。");
      newProjectName.focus();
      return;
    }
    void Promise.resolve(onCreateProject(name)).catch(() => setStatus("新画布没有创建，请重试。"));
  });
  closeButton.addEventListener("click", close);

  render();

  return Object.freeze({
    element,
    openSettings,
    closeSettings,
    isSettingsOpen: () => !settingsPanel.hidden,
    isFeatureEnabled: (feature) => featureSwitches?.isEnabled?.(feature) ?? true,
    open,
    close,
    isOpen: () => isOpen,
    render,
    setProjects,
    setCurrentProject,
    setTaskSnapshot,
    setTaskError,
    setWorkbenchBatches,
    setStudioData,
    setStatus,
    setUiPreferences,
    getUiPreferences: () => ({ ...currentUiPreferences }),
    isNewGalleryEnabled: () => currentUiPreferences.newGalleryEnabled,
    openLegacyGallery: () => {
      close();
      return onLegacyGalleryOpen();
    }
  });
}
