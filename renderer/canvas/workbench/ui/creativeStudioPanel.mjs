function createElement(document, tag, className = "", text = undefined) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function createButton(document, action, label, className = "wb-button wb-button--quiet") {
  const button = createElement(document, "button", className, label);
  button.type = "button";
  button.setAttribute("data-action", action);
  return button;
}

function createField(document, labelText, control) {
  const label = createElement(document, "label", "wb-field");
  label.append(createElement(document, "span", "", labelText), control);
  return label;
}

function createInput(document, type, value = "") {
  const input = createElement(document, "input", "wb-input");
  input.type = type;
  input.value = String(value ?? "");
  return input;
}

function createSelect(document, options, value) {
  const select = document.createElement("select");
  select.className = "wb-input";
  for (const [optionValue, label] of options) {
    const option = createElement(document, "option", "", label);
    option.value = optionValue;
    select.append(option);
  }
  select.value = value;
  return select;
}

function flattenVersionTree(nodes, depth = 0, output = []) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node?.version || typeof node.version.id !== "string") continue;
    output.push({ ...node.version, depth });
    flattenVersionTree(node.children, depth + 1, output);
  }
  return output;
}

function versionsFor(data) {
  if (Array.isArray(data.creativeVersions)) return data.creativeVersions;
  return flattenVersionTree(data.creativeVersionTree);
}

function previewSource(preview, objectUrls) {
  if (typeof preview === "string") return preview;
  if (typeof Blob === "undefined" || !(preview instanceof Blob) || typeof URL?.createObjectURL !== "function") return "";
  const url = URL.createObjectURL(preview);
  objectUrls.add(url);
  return url;
}

function activityLabel(project) {
  const value = project?.updatedAt ?? project?.createdAt;
  if (typeof value === "number" && Number.isFinite(value)) {
    try { return new Date(value).toLocaleString(); } catch { return "时间未知"; }
  }
  return typeof value === "string" && value.trim() ? value : "暂无记录";
}

export function createCreativeStudioPanel({ document, onAction = () => {} } = {}) {
  if (!document?.createElement || typeof onAction !== "function") throw new TypeError("个人工作室界面依赖无效。");
  let container = null;
  let currentData = {};
  let projectName = "";
  let selectedFile = null;
  let selectedSourceCanvasIds = new Set();
  let selectedComparisonIds = new Set();
  let selectedDeliveryIds = new Set();
  let branchVersionId = "";
  let branchTitle = "";
  let branchNotes = "";
  let reviewVersionId = "";
  let reviewDecision = "approved";
  let reviewScore = "5";
  let reviewBoardStatus = "pending";
  let reviewBoardFilter = "all";
  let reviewTags = "";
  let reviewNotes = "";
  let deliveryName = "";
  let deliveryIncludePrompts = false;
  let deliveryMode = "directory";
  let previewUrls = new Set();

  function send(action, payload) {
    try { return Promise.resolve(onAction(action, payload)); }
    catch (error) { return Promise.reject(error); }
  }

  function disposePreviews() {
    for (const url of previewUrls) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    previewUrls = new Set();
  }

  function render(containerElement, data = {}) {
    if (!containerElement?.replaceChildren) throw new TypeError("个人工作室容器无效。");
    disposePreviews();
    container = containerElement;
    currentData = data || {};
    const projects = Array.isArray(currentData.creativeProjects) ? currentData.creativeProjects : [];
    const sourceCanvasProjects = Array.isArray(currentData.sourceCanvasProjects) ? currentData.sourceCanvasProjects : [];
    const activeProjectId = currentData.activeCreativeProjectId || null;
    const project = projects.find((entry) => entry.id === activeProjectId) || null;
    const assets = Array.isArray(currentData.creativeAssets) ? currentData.creativeAssets : [];
    const versions = versionsFor(currentData);
    const assetById = new Map(assets.map((asset) => [asset.id, asset]));
    if (!versions.some((version) => version.id === reviewVersionId)) reviewVersionId = versions[0]?.id || "";
    if (!versions.some((version) => version.id === branchVersionId)) branchVersionId = project?.currentVersionId || versions[0]?.id || "";

    const root = createElement(document, "section", "wb-studio-section");
    root.setAttribute("aria-label", "个人创作工作室");
    root.append(createElement(document, "h2", "wb-content__title", "个人创作工作室"));
    root.append(createElement(document, "p", "wb-content__copy", "按项目保存素材和版本，集中比较、评审并冻结交付内容。"));

    const projectsCard = createElement(document, "section", "wb-studio-card");
    projectsCard.append(createElement(document, "h3", "wb-studio-card__title", "创作项目"));
    const projectNameInput = createInput(document, "text", projectName);
    projectNameInput.setAttribute("data-creative-project-name", "");
    projectNameInput.setAttribute("aria-label", "新创作项目名称");
    projectNameInput.addEventListener("input", () => { projectName = projectNameInput.value; });
    const createProject = createButton(document, "creative:create-project", "新建项目", "wb-button");
    createProject.addEventListener("click", () => projectName.trim() && send("creative:create-project", {
      name: projectName.trim(),
      ...(selectedSourceCanvasIds.size ? { sourceCanvasIds: [...selectedSourceCanvasIds] } : {})
    }));
    projectsCard.append(createField(document, "项目名称", projectNameInput));
    const sourceCanvasList = createElement(document, "div", "wb-studio-list");
    sourceCanvasList.setAttribute("data-source-canvases", "create-project");
    for (const sourceProject of sourceCanvasProjects) {
      if (typeof sourceProject?.id !== "string") continue;
      const check = createInput(document, "checkbox");
      check.setAttribute("data-source-canvas-id", sourceProject.id);
      check.checked = selectedSourceCanvasIds.has(sourceProject.id);
      check.addEventListener("change", () => {
        if (check.checked) selectedSourceCanvasIds.add(sourceProject.id);
        else selectedSourceCanvasIds.delete(sourceProject.id);
      });
      sourceCanvasList.append(createField(document, sourceProject.name || sourceProject.id, check));
    }
    if (!sourceCanvasProjects.length) sourceCanvasList.append(createElement(document, "p", "wb-content__copy", "未读取到可关联的旧画布；稍后也可以再关联。"));
    projectsCard.append(createElement(document, "p", "wb-content__copy", "可选择已有画布作为来源；这里只建立关联，不改动旧画布。"), sourceCanvasList, createProject);
    const projectList = createElement(document, "div", "wb-studio-list");
    for (const entry of projects) {
      if (typeof entry?.id !== "string") continue;
      const row = createElement(document, "article", "wb-studio-item");
      row.setAttribute("data-project-card", entry.id);
      const select = createButton(document, "creative:select-project", `${entry.name || "未命名项目"}${entry.archived ? " · 已归档" : ""}`);
      select.setAttribute("data-project-id", entry.id);
      select.setAttribute("aria-pressed", String(entry.id === activeProjectId));
      select.disabled = entry.archived === true;
      select.addEventListener("click", () => send("creative:select-project", { projectId: entry.id }));
      row.append(select);
      if (entry.archived === true) {
        const restore = createButton(document, "creative:restore-project", "恢复归档", "wb-button wb-button--quiet");
        restore.setAttribute("data-project-id", entry.id);
        restore.addEventListener("click", () => send("creative:restore-project", { projectId: entry.id }));
        row.append(restore);
      } else {
        const copy = createButton(document, "creative:copy-project-settings", "复制工程设置", "wb-button wb-button--quiet");
        copy.setAttribute("data-project-id", entry.id);
        copy.addEventListener("click", () => send("creative:copy-project-settings", { projectId: entry.id }));
        const archive = createButton(document, "creative:archive-project", "归档工程", "wb-button wb-button--quiet");
        archive.setAttribute("data-project-id", entry.id);
        archive.addEventListener("click", () => send("creative:archive-project", { projectId: entry.id }));
        row.append(copy, archive);
      }
      projectList.append(row);
    }
    if (!projects.length) projectList.append(createElement(document, "p", "wb-empty-view", "创建项目后，可把图片素材和版本集中保存在这里。"));
    projectsCard.append(projectList);
    root.append(projectsCard);

    if (project) {
      const projectSummary = createElement(document, "section", "wb-studio-card");
      projectSummary.setAttribute("data-project-summary", project.id);
      projectSummary.append(createElement(document, "h3", "wb-studio-card__title", `继续创作 · ${project.name}`));
      projectSummary.append(createElement(document, "p", "wb-content__copy",
        `${assets.length} 个素材 · ${versions.length} 个版本 · ${Array.isArray(project.sourceCanvasIds) ? project.sourceCanvasIds.length : 0} 个关联旧画布 · 最近活动 ${activityLabel(project)}`));
      const currentVersion = versions.find((version) => version.id === project.currentVersionId);
      if (currentVersion) projectSummary.append(createElement(document, "p", "wb-content__copy", `当前版本：${currentVersion.title || currentVersion.id}`));
      else if (project.currentVersionId) projectSummary.append(createElement(document, "p", "wb-status", "当前版本原图暂时无法读取；原版本记录仍保留。"));
      const currentPreview = previewSource(currentData.currentVersionPreview, previewUrls);
      if (currentPreview) {
        const cover = document.createElement("img");
        cover.setAttribute("data-project-cover", project.id);
        cover.setAttribute("src", currentPreview);
        cover.src = currentPreview;
        cover.alt = currentVersion?.title || "当前作品封面";
        cover.style.maxWidth = "100%";
        cover.style.maxHeight = "30vh";
        cover.style.objectFit = "contain";
        projectSummary.append(cover);
      }
      const pendingBoardCount = (Array.isArray(currentData.creativeReviewBoard) ? currentData.creativeReviewBoard : [])
        .filter((entry) => entry.status === "pending").length;
      const flowRuns = Array.isArray(currentData.creativeFlowRuns) ? currentData.creativeFlowRuns : [];
      const openRunCount = flowRuns.filter((run) => !["completed", "failed", "cancelled"].includes(run.status)).length;
      const activitySummary = createElement(document, "p", "wb-content__copy",
        `待选作品 ${pendingBoardCount} 项 · 未完成流程 ${openRunCount} 个`);
      activitySummary.setAttribute("data-project-pending-count", String(pendingBoardCount));
      activitySummary.setAttribute("data-project-open-run-count", String(openRunCount));
      projectSummary.append(activitySummary);
      const recentFlows = (Array.isArray(currentData.creativeFlows) ? currentData.creativeFlows : [])
        .filter((flow) => flow.projectId === project.id)
        .sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0))
        .slice(0, 3);
      for (const flow of recentFlows) {
        const continueFlow = createButton(document, "creative:continue-flow", `继续流程 · ${flow.name || flow.id}`, "wb-button wb-button--quiet");
        continueFlow.setAttribute("data-project-flow", flow.id);
        continueFlow.addEventListener("click", () => send("creative:continue-flow", { projectId: project.id, flowId: flow.id }));
        projectSummary.append(continueFlow);
      }
      const sourceIds = Array.isArray(project.sourceCanvasIds) ? new Set(project.sourceCanvasIds) : new Set();
      const sourceCard = createElement(document, "div", "wb-studio-list");
      sourceCard.setAttribute("data-source-canvases", project.id);
      for (const sourceProject of sourceCanvasProjects) {
        if (typeof sourceProject?.id !== "string") continue;
        const check = createInput(document, "checkbox");
        check.checked = sourceIds.has(sourceProject.id);
        check.setAttribute("data-linked-source-canvas", sourceProject.id);
        check.addEventListener("change", () => {
          const nextIds = new Set(sourceIds);
          if (check.checked) nextIds.add(sourceProject.id);
          else nextIds.delete(sourceProject.id);
          send("creative:update-source-canvases", { projectId: project.id, sourceCanvasIds: [...nextIds] });
        });
        sourceCard.append(createField(document, sourceProject.name || sourceProject.id, check));
        if (sourceIds.has(sourceProject.id)) {
          const openSource = createButton(document, "creative:open-source-canvas", "继续旧画布", "wb-button wb-button--quiet");
          openSource.setAttribute("data-source-canvas-id", sourceProject.id);
          openSource.addEventListener("click", () => send("creative:open-source-canvas", { projectId: sourceProject.id }));
          sourceCard.append(openSource);
        }
      }
      for (const sourceCanvasId of project.sourceCanvasIds || []) {
        if (sourceCanvasProjects.some((entry) => entry.id === sourceCanvasId)) continue;
        const missingRow = createElement(document, "article", "wb-studio-item");
        missingRow.append(createElement(document, "p", "wb-status", `旧画布无法读取：${sourceCanvasId}`));
        const detach = createButton(document, "creative:update-source-canvases", "解除关联", "wb-button wb-button--quiet");
        detach.addEventListener("click", () => send("creative:update-source-canvases", {
          projectId: project.id, sourceCanvasIds: (project.sourceCanvasIds || []).filter((id) => id !== sourceCanvasId)
        }));
        missingRow.append(detach);
        sourceCard.append(missingRow);
      }
      if (!sourceCanvasProjects.length) sourceCard.append(createElement(document, "p", "wb-content__copy", "未读取到可关联的旧画布。"));
      projectSummary.append(createElement(document, "h4", "wb-studio-card__title", "关联旧画布"), sourceCard);
      root.append(projectSummary);

      const assetsCard = createElement(document, "section", "wb-studio-card");
      assetsCard.append(createElement(document, "h3", "wb-studio-card__title", `项目素材 · ${project.name}`));
      const fileInput = createInput(document, "file");
      fileInput.accept = "image/*";
      fileInput.setAttribute("data-creative-asset-file", "");
      fileInput.addEventListener("change", () => {
        selectedFile = fileInput.files?.[0] || null;
        importAsset.disabled = project.archived === true || !selectedFile;
      });
      const importAsset = createButton(document, "creative:import-asset", "导入图片素材", "wb-button");
      importAsset.disabled = project.archived === true || !selectedFile;
      importAsset.addEventListener("click", () => selectedFile && send("creative:import-asset", {
        projectId: project.id,
        blob: selectedFile,
        name: selectedFile.name || "导入图片"
      }));
      assetsCard.append(createField(document, "选择图片（单张不超过 64 MB）", fileInput), importAsset);
      const assetList = createElement(document, "div", "wb-studio-list");
      for (const asset of assets) {
        if (typeof asset?.id !== "string") continue;
        const row = createElement(document, "article", "wb-studio-item");
        row.setAttribute("data-creative-asset", asset.id);
        row.append(createElement(document, "strong", "wb-studio-card__title", asset.name || "未命名素材"));
        row.append(createElement(document, "p", "wb-content__copy", `${asset.mimeType || "图片"} · ${asset.size || 0} 字节 · ${String(asset.sha256 || "").slice(0, 12)}`));
        const saveVersion = createButton(document, "creative:create-version", "保存为正式版本");
        saveVersion.setAttribute("data-asset-id", asset.id);
        saveVersion.disabled = project.archived === true;
        saveVersion.addEventListener("click", () => send("creative:create-version", {
          projectId: project.id, assetId: asset.id, title: asset.name || "新版本"
        }));
        row.append(saveVersion);
        assetList.append(row);
      }
      if (!assets.length) assetList.append(createElement(document, "p", "wb-empty-view", "还没有素材；导入的图片会按内容摘要复用。"));
      assetsCard.append(assetList);
      root.append(assetsCard);

      const versionsCard = createElement(document, "section", "wb-studio-card");
      versionsCard.append(createElement(document, "h3", "wb-studio-card__title", "版本树与比较"));
      const versionList = createElement(document, "div", "wb-studio-list");
      for (const version of versions) {
        if (typeof version?.id !== "string") continue;
        const row = createElement(document, "article", "wb-studio-item");
        row.setAttribute("data-creative-version", version.id);
        row.append(createElement(document, "strong", "wb-studio-card__title", `${"　".repeat(Math.min(8, version.depth || 0))}${version.title || version.id}`));
        if (version.notes) row.append(createElement(document, "p", "wb-content__copy", version.notes));
        if (project.currentVersionId === version.id) row.append(createElement(document, "p", "wb-status", "当前版本"));
        row.append(createElement(document, "p", "wb-content__copy", `来源素材：${assetById.get(version.assetId)?.name || version.assetId} · ${String(version.assetSha256 || "").slice(0, 12)}`));
        const setCurrent = createButton(document, "creative:set-current-version", "设为当前版本", "wb-button wb-button--quiet");
        setCurrent.setAttribute("data-version-current", version.id);
        setCurrent.disabled = project.archived === true || project.currentVersionId === version.id;
        setCurrent.addEventListener("click", () => send("creative:set-current-version", { projectId: project.id, versionId: version.id }));
        row.append(setCurrent);
        const compare = createInput(document, "checkbox");
        compare.checked = selectedComparisonIds.has(version.id);
        compare.setAttribute("data-comparison-version", version.id);
        compare.addEventListener("change", () => {
          if (compare.checked) selectedComparisonIds.add(version.id);
          else selectedComparisonIds.delete(version.id);
        });
        row.append(createField(document, "用于多图比较", compare));
        const delivery = createInput(document, "checkbox");
        delivery.checked = selectedDeliveryIds.has(version.id);
        delivery.setAttribute("data-delivery-version", version.id);
        delivery.addEventListener("change", () => {
          if (delivery.checked) selectedDeliveryIds.add(version.id);
          else selectedDeliveryIds.delete(version.id);
        });
        row.append(createField(document, "加入交付内容", delivery));
        versionList.append(row);
      }
      if (!versions.length) versionList.append(createElement(document, "p", "wb-empty-view", "把素材保存为正式版本后，会出现在版本树中。"));
      versionsCard.append(versionList);
      const compareButton = createButton(document, "creative:compare-versions", "比较所选版本（2–4 张）");
      compareButton.addEventListener("click", () => {
        const versionIds = [...selectedComparisonIds];
        if (versionIds.length >= 2 && versionIds.length <= 4) send("creative:compare-versions", { projectId: project.id, versionIds });
      });
      versionsCard.append(compareButton);
      const branchSelect = createSelect(document, versions.map((version) => [version.id, version.title || version.id]), branchVersionId);
      branchSelect.setAttribute("data-branch-version", "");
      branchSelect.addEventListener("change", () => {
        branchVersionId = branchSelect.value;
        branchTitle = versions.find((version) => version.id === branchVersionId)?.title || "";
      });
      const branchTitleInput = createInput(document, "text", branchTitle);
      branchTitleInput.setAttribute("data-branch-title", "");
      branchTitleInput.addEventListener("input", () => { branchTitle = branchTitleInput.value; });
      const branchNotesInput = document.createElement("textarea");
      branchNotesInput.className = "wb-input";
      branchNotesInput.setAttribute("data-branch-notes", "");
      branchNotesInput.value = branchNotes;
      branchNotesInput.addEventListener("input", () => { branchNotes = branchNotesInput.value; });
      const branchButton = createButton(document, "creative:branch-version", "从此版本开新分支", "wb-button");
      branchButton.disabled = project.archived === true || !versions.length;
      branchButton.addEventListener("click", () => branchVersionId && send("creative:branch-version", {
        projectId: project.id, versionId: branchVersionId, title: branchTitle.trim(), notes: branchNotes
      }));
      versionsCard.append(createElement(document, "h4", "wb-studio-card__title", "从旧版本继续"),
        createField(document, "分支起点", branchSelect), createField(document, "新版本名称", branchTitleInput),
        createField(document, "版本备注", branchNotesInput), branchButton);
      const comparisonPreviews = currentData.comparisonPreviews;
      const previewGrid = createElement(document, "div", "wb-studio-list");
      const selectedPreviewIds = [...selectedComparisonIds].slice(0, 4);
      for (const versionId of selectedPreviewIds) {
        const preview = comparisonPreviews instanceof Map ? comparisonPreviews.get(versionId) : comparisonPreviews?.[versionId];
        const src = previewSource(preview, previewUrls);
        if (!src) continue;
        const image = document.createElement("img");
        image.setAttribute("data-comparison-preview", versionId);
        image.setAttribute("src", src);
        image.src = src;
        image.alt = versions.find((item) => item.id === versionId)?.title || "版本比较预览";
        image.style.maxWidth = "48%";
        image.style.maxHeight = "36vh";
        image.style.objectFit = "contain";
        previewGrid.append(image);
      }
      if (previewGrid.children.length) versionsCard.append(previewGrid);
      const reviewVersion = document.createElement("select");
      reviewVersion.className = "wb-input";
      reviewVersion.setAttribute("data-review-version", "");
      for (const version of versions) {
        const option = document.createElement("option");
        option.value = version.id;
        option.textContent = version.title || version.id;
        reviewVersion.append(option);
      }
      reviewVersion.value = reviewVersionId;
      reviewVersion.addEventListener("change", () => { reviewVersionId = reviewVersion.value; });
      const decision = document.createElement("select");
      decision.className = "wb-input";
      decision.setAttribute("data-review-decision", "");
      for (const [value, label] of [["approved", "通过"], ["revise", "需要修改"], ["rejected", "不采用"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        decision.append(option);
      }
      decision.value = reviewDecision;
      decision.addEventListener("change", () => { reviewDecision = decision.value; });
      const score = createInput(document, "number", reviewScore);
      score.min = "0";
      score.max = "5";
      score.step = "1";
      score.setAttribute("data-review-score", "");
      score.addEventListener("input", () => { reviewScore = score.value; });
      const tags = createInput(document, "text", reviewTags);
      tags.setAttribute("data-review-tags", "");
      tags.addEventListener("input", () => { reviewTags = tags.value; });
      const notes = document.createElement("textarea");
      notes.className = "wb-input";
      notes.setAttribute("data-review-notes", "");
      notes.value = reviewNotes;
      notes.addEventListener("input", () => { reviewNotes = notes.value; });
      const saveReview = createButton(document, "creative:save-review", "保存评审");
      saveReview.disabled = !versions.length;
      saveReview.addEventListener("click", () => {
        const scoreValue = Number.parseInt(reviewScore, 10);
        const candidateVersionIds = [...selectedComparisonIds];
        if (reviewVersionId && candidateVersionIds.length >= 2 && candidateVersionIds.length <= 4
          && candidateVersionIds.includes(reviewVersionId)
          && Number.isSafeInteger(scoreValue) && scoreValue >= 0 && scoreValue <= 5) {
          send("creative:save-review", { projectId: project.id, versionId: reviewVersionId, decision: reviewDecision,
            candidateVersionIds, score: scoreValue, tags: reviewTags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean), notes: reviewNotes });
        }
      });
      const boardStatus = createSelect(document, [["pending", "待选"], ["selected", "入选"], ["rejected", "淘汰"]], reviewBoardStatus);
      boardStatus.setAttribute("data-board-status", "");
      boardStatus.addEventListener("change", () => { reviewBoardStatus = boardStatus.value; });
      const saveBoardRecord = createButton(document, "creative:save-board-record", "保存选片状态", "wb-button");
      saveBoardRecord.disabled = !versions.length;
      saveBoardRecord.addEventListener("click", () => {
        const scoreValue = Number.parseFloat(reviewScore);
        if (reviewVersionId && Number.isFinite(scoreValue) && scoreValue >= 0 && scoreValue <= 5) {
          send("creative:save-board-record", { projectId: project.id, versionId: reviewVersionId, status: reviewBoardStatus,
            score: scoreValue, tags: reviewTags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean), notes: reviewNotes });
        }
      });
      const boardFilter = createSelect(document, [["all", "全部状态"], ["pending", "待选"], ["selected", "入选"], ["rejected", "淘汰"]], reviewBoardFilter);
      boardFilter.setAttribute("data-board-filter", "");
      boardFilter.addEventListener("change", () => {
        reviewBoardFilter = boardFilter.value;
        render(container, currentData);
      });
      const boardEntries = Array.isArray(currentData.creativeReviewBoard) ? currentData.creativeReviewBoard : [];
      const boardList = createElement(document, "div", "wb-studio-list");
      const visibleBoardEntries = boardEntries.filter((entry) => reviewBoardFilter === "all" || entry.status === reviewBoardFilter);
      for (const entry of visibleBoardEntries) {
        const row = createElement(document, "article", "wb-studio-item");
        row.setAttribute("data-board-entry", entry.versionId);
        const version = versions.find((candidate) => candidate.id === entry.versionId);
        const statusName = ({ pending: "待选", selected: "入选", rejected: "淘汰" })[entry.status] || "状态未知";
        row.append(createElement(document, "strong", "wb-studio-card__title", version?.title || entry.versionId));
        row.append(createElement(document, "p", "wb-content__copy", `${statusName} · ${entry.score}/5 星${entry.tags?.length ? ` · ${entry.tags.join("、")}` : ""}`));
        if (entry.note) row.append(createElement(document, "p", "wb-content__copy", entry.note));
        boardList.append(row);
      }
      if (!visibleBoardEntries.length) boardList.append(createElement(document, "p", "wb-empty-view", "此筛选下暂无选片记录。"));
      versionsCard.append(
        createElement(document, "h4", "wb-studio-card__title", "评审记录"),
        createElement(document, "p", "wb-content__copy", "比较评审需要 2–4 个候选；选片板可独立记录单张作品的状态。"),
        createField(document, "评审版本", reviewVersion),
        createField(document, "结论", decision),
        createField(document, "评分（0–5）", score),
        createField(document, "标签（逗号分隔）", tags),
        createField(document, "备注", notes),
        saveReview,
        createElement(document, "h4", "wb-studio-card__title", "持久选片板"),
        createField(document, "选片状态", boardStatus), saveBoardRecord, createField(document, "筛选", boardFilter), boardList
      );
      root.append(versionsCard);

      const deliveryCard = createElement(document, "section", "wb-studio-card");
      deliveryCard.append(createElement(document, "h3", "wb-studio-card__title", "交付台"));
      const nameInput = createInput(document, "text", deliveryName);
      nameInput.setAttribute("data-delivery-name", "");
      nameInput.addEventListener("input", () => { deliveryName = nameInput.value; });
      const includePrompts = createInput(document, "checkbox");
      includePrompts.checked = deliveryIncludePrompts;
      includePrompts.setAttribute("data-delivery-include-prompts", "");
      includePrompts.addEventListener("change", () => { deliveryIncludePrompts = includePrompts.checked === true; });
      const exportMode = createSelect(document, [["directory", "成品文件夹"], ["zip", "分卷 ZIP"]], deliveryMode);
      exportMode.setAttribute("data-delivery-export-mode", "");
      exportMode.addEventListener("change", () => { deliveryMode = exportMode.value; });
      const freeze = createButton(document, "creative:create-delivery", "冻结交付清单", "wb-button");
      freeze.disabled = !versions.length || project.archived === true;
      freeze.addEventListener("click", () => {
        const versionIds = [...selectedDeliveryIds];
        if (versionIds.length && deliveryName.trim()) send("creative:create-delivery", {
          projectId: project.id, name: deliveryName.trim(), versionIds, includePrompts: deliveryIncludePrompts
        });
      });
      deliveryCard.append(createField(document, "交付名称", nameInput),
        createField(document, "在交付清单中包含提示词（默认关闭）", includePrompts),
        createField(document, "导出格式", exportMode),
        createElement(document, "p", "wb-content__copy", "交付内容按当前选择顺序冻结；开启后提示词会写入交付清单。"), freeze);
      const deliverySets = Array.isArray(currentData.deliverySets) ? currentData.deliverySets : [];
      for (const deliverySet of deliverySets) {
        const row = createElement(document, "article", "wb-studio-item");
        row.append(createElement(document, "strong", "wb-studio-card__title", deliverySet.name || deliverySet.snapshot?.deliveryNote || deliverySet.id));
        row.append(createElement(document, "p", "wb-content__copy", deliverySet.frozen ? "已冻结" : "草稿"));
        if (deliverySet.frozen) {
          const exportButton = createButton(document, "creative:export-delivery", "导出交付包", "wb-button");
          exportButton.addEventListener("click", () => send("creative:export-delivery", {
            projectId: project.id, deliveryId: deliverySet.id, mode: deliveryMode
          }));
          row.append(exportButton);
        }
        deliveryCard.append(row);
      }
      root.append(deliveryCard);
    }
    container.replaceChildren(root);
  }

  function dispose() { disposePreviews(); }

  return Object.freeze({ render, dispose });
}
