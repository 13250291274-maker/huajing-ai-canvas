import { buildRefinementGeometry } from "../domain/refinementGeometry.mjs";
import { SelectionMask } from "../domain/selectionMask.mjs";
import { createSelectionRefinementPlan } from "../domain/selectionRefinementPlan.mjs";
import { createSelectionEditor } from "./selectionEditor.mjs";
import { createRefinementCompareView } from "./refinementCompareView.mjs";

const STATUS_LABELS = Object.freeze({
  preparing: "准备中",
  ready: "待开始",
  running: "进行中",
  waiting: "等待中",
  "submission-pending": "正在提交",
  "submission-unknown": "提交状态待核实",
  "not-selected": "未选择",
  completed: "已完成",
  failed: "失败",
  paused: "已暂停",
  "waiting-results": "等待结果",
  queued: "等待中"
});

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

function createField(document, labelText, control, className = "wb-field") {
  const label = createElement(document, "label", className);
  label.append(createElement(document, "span", "", labelText), control);
  return label;
}

function appendMoving(parent, child) {
  const previousParent = child?.parentElement;
  if (previousParent && previousParent !== parent) {
    if (typeof previousParent.removeChild === "function") previousParent.removeChild(child);
    else if (Array.isArray(previousParent.children)) {
      const index = previousParent.children.indexOf(child);
      if (index >= 0) previousParent.children.splice(index, 1);
      child.parentElement = null;
    }
  }
  parent.append(child);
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
    const option = document.createElement("option");
    option.value = optionValue;
    option.textContent = label;
    option.selected = optionValue === value;
    select.append(option);
  }
  select.value = value;
  return select;
}

function statusLabel(value) {
  return STATUS_LABELS[value] || value || "状态未知";
}

function validSize(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isUsableSelection(alphaMask, width, height, contextPixels) {
  if (typeof contextPixels === "string") contextPixels = Number.parseInt(contextPixels, 10);
  try {
    createSelectionRefinementPlan({ sourceWidth: width, sourceHeight: height, alphaMask, contextPixels });
    return true;
  } catch {
    return false;
  }
}

function sourceEntries(data) {
  const entries = Array.isArray(data.sourceAssets) ? data.sourceAssets
    : Array.isArray(data.sources) ? data.sources : [];
  const sources = entries.filter((entry) => entry && (entry.blob instanceof Blob
    || typeof (entry.favoriteId || entry.id || entry.assetId) === "string")
    && (!entry.mimeType || String(entry.mimeType).toLowerCase().startsWith("image/"))).map((entry, index) => {
    const favoriteId = entry.favoriteId || entry.id || null;
    return {
      kind: "asset",
      key: String(entry.assetId || entry.id || `source-${index + 1}`),
      favoriteId: typeof favoriteId === "string" ? favoriteId : null,
      blob: entry.blob instanceof Blob ? entry.blob : null,
      name: String(entry.sourceName || entry.name || entry.title || entry.label || "来源素材"),
      width: validSize(entry.width) ? entry.width : null,
      height: validSize(entry.height) ? entry.height : null,
      sourceRef: entry.sourceRef || (entry.projectId && entry.assetId ? { projectId: entry.projectId, assetId: entry.assetId }
        : favoriteId && typeof entry.sha256 === "string" ? { favoriteId, sha256: entry.sha256 } : null)
    };
  });
  if (!sources.length && data.sourceBlob instanceof Blob) {
    sources.push({
      kind: "asset",
      key: String(data.sourceRef?.assetId || data.sourceRef?.id || "provided-source"),
      blob: data.sourceBlob,
      name: String(data.sourceName || "传入素材"),
      width: validSize(data.sourceWidth) ? data.sourceWidth : null,
      height: validSize(data.sourceHeight) ? data.sourceHeight : null,
      sourceRef: data.sourceRef || null
    });
  }
  return sources;
}

function jobTiles(job, data) {
  if (Array.isArray(data.refinementTiles)) return data.refinementTiles.filter((tile) => tile?.jobId === job.jobId);
  if (Array.isArray(data.tiles)) return data.tiles.filter((tile) => tile?.jobId === job.jobId);
  if (Array.isArray(job?.tiles)) return job.tiles;
  return [];
}

async function bitmapSize(blob) {
  if (typeof globalThis.createImageBitmap !== "function") throw new Error("当前环境无法读取图片尺寸。");
  const bitmap = await globalThis.createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close?.();
  }
}

export function createRefinementPanel({
  document,
  onAction = () => {},
  onStatus = () => {},
  getImageSize = bitmapSize,
  encodeMask,
  getSelectionBoundingClientRect
} = {}) {
  if (!document?.createElement || typeof onAction !== "function" || typeof onStatus !== "function" || typeof getImageSize !== "function") {
    throw new TypeError("精修面板依赖无效。");
  }

  const draft = {
    source: null,
    sourceName: "",
    sourceWidth: null,
    sourceHeight: null,
    sourceError: "",
    sizePending: false,
    rows: "2",
    cols: "2",
    overlap: "0",
    mode: "grid",
    contextPixels: "128",
    selectionMask: null,
    selectionMaskKey: null,
    selectionEditor: null,
    selectionMaskChanged: null,
    selectionEditorError: "",
    prompt: "",
    selectedTileIds: null,
    selectionTouched: false,
    selectedJobId: null,
    sourcePreferenceKey: null,
    compositionMode: "strict",
    featherWidth: "0",
    compareViewState: {
      splitPercent: 50,
      showSeams: false,
      showHeatmap: false,
      heatmapThreshold: 16
    }
  };
  let currentContainer = null;
  let currentData = {};
  let fileSourceSequence = 0;
  let pendingCandidate = null;
  let activeCompareView = null;
  const objectUrlCache = new Map();
  let activeObjectUrls = new Set();

  function blobUrl(blob) {
    if (!(blob instanceof Blob) || typeof globalThis.URL?.createObjectURL !== "function") return "";
    let url = objectUrlCache.get(blob);
    if (!url) {
      url = globalThis.URL.createObjectURL(blob);
      objectUrlCache.set(blob, url);
    }
    activeObjectUrls.add(url);
    return url;
  }

  function imageSource(preview) {
    const direct = preview?.previewUrl || preview?.imageUrl || preview?.src || "";
    if (typeof direct === "string" && direct) return direct;
    return blobUrl(preview?.blob || preview?.previewBlob || preview?.asset?.blob);
  }

  function candidatePreviewFor(data, jobId, tileId, assetId) {
    const preview = data.candidatePreview;
    if (!assetId || !preview || preview.jobId !== jobId || preview.tileId !== tileId || preview.assetId !== assetId) return null;
    const blob = preview.blob || preview.previewBlob || preview.asset?.blob;
    return blob instanceof Blob ? preview : null;
  }

  function send(action, payload) {
    return onAction(action, payload);
  }

  function report(message) {
    onStatus(message);
    const status = currentContainer?.querySelector?.("[data-refinement-status]");
    if (status) status.textContent = message;
  }

  function selectSources(data) {
    const sources = sourceEntries(data);
    if (draft.source?.kind === "asset") {
      const current = sources.find((source) => source.key === draft.source.key);
      if (current) draft.source = { ...current, ...draft.source };
      else sources.push(draft.source);
    } else if (!draft.source && sources.length) {
      const firstLoaded = sources.find((source) => source.blob);
      if (firstLoaded) {
        draft.source = firstLoaded;
        draft.sourceName = firstLoaded.name;
        draft.sourceWidth = firstLoaded.width;
        draft.sourceHeight = firstLoaded.height;
      }
    }
    const preference = data.preferredRefinementSource;
    const preferenceKey = preference?.favoriteId && preference?.requestId !== undefined
      ? `${preference.favoriteId}:${preference.requestId}` : null;
    if (preferenceKey && preferenceKey !== draft.sourcePreferenceKey) {
      draft.sourcePreferenceKey = preferenceKey;
      const preferred = sources.find((source) => source.favoriteId === preference.favoriteId);
      if (preferred) {
        draft.source = preferred;
        draft.sourceName = preferred.name;
        draft.sourceWidth = preferred.width;
        draft.sourceHeight = preferred.height;
        draft.sourceError = "";
        draft.sizePending = false;
      }
    }
    if (draft.source?.kind === "asset" && validSize(draft.source.width) && validSize(draft.source.height)) {
      draft.sourceWidth = draft.source.width;
      draft.sourceHeight = draft.source.height;
      draft.sourceName = draft.source.name;
      draft.sourceError = "";
    }
    return sources;
  }

  function geometry() {
    if (!draft.source || !validSize(draft.sourceWidth) || !validSize(draft.sourceHeight) || draft.sizePending || draft.sourceError) return null;
    try {
      return buildRefinementGeometry({
        sourceWidth: draft.sourceWidth,
        sourceHeight: draft.sourceHeight,
        rows: Number(draft.rows),
        cols: Number(draft.cols),
        overlap: Number(draft.overlap)
      });
    } catch {
      return null;
    }
  }

  function selectionEditorForSource() {
    if (!draft.source?.blob || !validSize(draft.sourceWidth) || !validSize(draft.sourceHeight)) return null;
    const key = `${draft.source.key}:${draft.sourceWidth}x${draft.sourceHeight}`;
    if (draft.selectionMaskKey !== key) {
      draft.selectionEditor?.dispose?.();
      draft.selectionMaskKey = key;
      try {
        draft.selectionMask = new SelectionMask(draft.sourceWidth, draft.sourceHeight);
        draft.selectionEditor = createSelectionEditor({
          document,
          sourceUrl: blobUrl(draft.source.blob),
          width: draft.sourceWidth,
          height: draft.sourceHeight,
          mask: draft.selectionMask,
          ...(encodeMask ? { encodeMask } : {}),
          ...(getSelectionBoundingClientRect ? { getBoundingClientRect: getSelectionBoundingClientRect } : {}),
          onMaskChange: (alphaMask) => draft.selectionMaskChanged?.(alphaMask)
        });
        draft.selectionEditorError = "";
      } catch (error) {
        draft.selectionMask = null;
        draft.selectionEditor = null;
        draft.selectionEditorError = error instanceof Error ? error.message : "选区工具暂不可用。";
      }
    }
    return draft.selectionEditor;
  }

  function selectedIdsFor(plan) {
    if (!plan) return [];
    const tileIds = plan.tiles.map((tile) => tile.tileId);
    if (draft.selectedTileIds === null || !draft.selectionTouched) return tileIds;
    const valid = new Set(tileIds);
    return tileIds.filter((tileId) => valid.has(tileId) && draft.selectedTileIds.has(tileId));
  }

  function renderGeometry(target) {
    target.replaceChildren();
    const plan = geometry();
    if (!draft.source) {
      target.append(createElement(document, "p", "wb-empty-view", "选择一张图片后，会按实际像素显示每格范围。"));
      return;
    }
    if (draft.sourceError) {
      target.append(createElement(document, "p", "wb-empty-view", draft.sourceError));
      return;
    }
    if (draft.sizePending) {
      target.append(createElement(document, "p", "wb-content__copy", "正在读取图片尺寸…"));
      return;
    }
    if (!plan) {
      target.append(createElement(document, "p", "wb-empty-view", "请检查图片尺寸、行列数和重叠像素。"));
      return;
    }
    const svg = document.createElementNS?.("http://www.w3.org/2000/svg", "svg") || document.createElement("svg");
    svg.setAttribute("data-refinement-grid", "");
    svg.setAttribute("viewBox", `0 0 ${plan.sourceWidth} ${plan.sourceHeight}`);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", `${plan.rows} 行 ${plan.cols} 列精确分块预演`);
    svg.setAttribute("width", "100%");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.style.maxWidth = "100%";
    svg.style.height = "auto";
    const active = new Set(selectedIdsFor(plan));
    for (const tile of plan.tiles) {
      const expanded = document.createElementNS?.("http://www.w3.org/2000/svg", "rect") || document.createElement("rect");
      expanded.setAttribute("data-tile-expanded", tile.tileId);
      expanded.setAttribute("x", String(tile.expandedRect.x));
      expanded.setAttribute("y", String(tile.expandedRect.y));
      expanded.setAttribute("width", String(tile.expandedRect.width));
      expanded.setAttribute("height", String(tile.expandedRect.height));
      expanded.setAttribute("fill", "none");
      expanded.setAttribute("stroke", "#7f8792");
      expanded.setAttribute("stroke-dasharray", "8 7");
      const core = document.createElementNS?.("http://www.w3.org/2000/svg", "rect") || document.createElement("rect");
      core.setAttribute("data-tile-core", tile.tileId);
      core.setAttribute("x", String(tile.coreRect.x));
      core.setAttribute("y", String(tile.coreRect.y));
      core.setAttribute("width", String(tile.coreRect.width));
      core.setAttribute("height", String(tile.coreRect.height));
      core.setAttribute("fill", active.has(tile.tileId) ? "#4f8a81" : "#b9bec5");
      core.setAttribute("fill-opacity", active.has(tile.tileId) ? "0.2" : "0.12");
      core.setAttribute("stroke", active.has(tile.tileId) ? "#1f766c" : "#747b84");
      core.setAttribute("stroke-width", "8");
      svg.append(expanded, core);
    }
    target.append(svg);
    const choices = createElement(document, "div", "wb-studio-choices");
    for (const tile of plan.tiles) {
      const checkbox = createInput(document, "checkbox");
      checkbox.checked = active.has(tile.tileId);
      checkbox.value = tile.tileId;
      checkbox.setAttribute("data-tile-select", tile.tileId);
      checkbox.setAttribute("aria-label", `选择 ${tile.tileId} 参与精修`);
      checkbox.addEventListener("change", () => {
        if (draft.selectedTileIds === null) draft.selectedTileIds = new Set(plan.tiles.map((entry) => entry.tileId));
        draft.selectionTouched = true;
        if (checkbox.checked) draft.selectedTileIds.add(tile.tileId);
        else draft.selectedTileIds.delete(tile.tileId);
        renderGeometry(target);
      });
      choices.append(createField(document, `${tile.tileId} · 核心 ${tile.coreRect.width} × ${tile.coreRect.height}`, checkbox, "wb-field wb-tile-choice"));
    }
    target.append(choices);
  }

  async function measureSource(source, { force = false } = {}) {
    if (!(source?.blob instanceof Blob)) return;
    if (!force && validSize(source.width) && validSize(source.height)) {
      draft.sourceWidth = source.width;
      draft.sourceHeight = source.height;
      draft.sourceName = source.name;
      draft.sourceError = "";
      render(currentContainer, currentData);
      return;
    }
    draft.sizePending = true;
    draft.sourceError = "";
    report("正在读取图片尺寸…");
    render(currentContainer, currentData);
    try {
      const size = await getImageSize(source.blob);
      if (!validSize(size?.width) || !validSize(size?.height)) throw new Error("无法读取有效的图片尺寸。");
      if (draft.source?.key !== source.key || draft.source?.kind !== source.kind) return;
      draft.sourceWidth = size.width;
      draft.sourceHeight = size.height;
      draft.sourceName = source.name;
      draft.sourceError = "";
      if (source.kind === "asset") draft.source = { ...source, width: size.width, height: size.height };
      report("图片尺寸已读取。");
    } catch (error) {
      if (draft.source?.key === source.key && draft.source?.kind === source.kind) {
        draft.sourceWidth = null;
        draft.sourceHeight = null;
        draft.sourceError = error instanceof Error ? error.message : "图片尺寸读取失败。";
        report(draft.sourceError);
      }
    } finally {
      if (draft.source?.key === source.key && draft.source?.kind === source.kind) {
        draft.sizePending = false;
        render(currentContainer, currentData);
      }
    }
  }

  async function loadFavoriteSource(source) {
    if (!source?.favoriteId) return;
    draft.sizePending = true;
    draft.sourceError = "";
    report("正在读取并校验独立收藏原图…");
    render(currentContainer, currentData);
    try {
      const loaded = await send("load-refinement-source", { favoriteId: source.favoriteId });
      if (!(loaded?.blob instanceof Blob) || loaded.favoriteId !== source.favoriteId) {
        throw new Error("独立收藏原图读取回执无效。");
      }
      if (draft.source?.key !== source.key || draft.source?.favoriteId !== source.favoriteId) return;
      const loadedSource = { ...source, ...loaded, kind: "asset", key: source.key, favoriteId: source.favoriteId };
      draft.source = loadedSource;
      draft.sourceName = loadedSource.name || source.name;
      draft.sourceError = "";
      draft.sizePending = false;
      if (validSize(loadedSource.width) && validSize(loadedSource.height)) {
        draft.sourceWidth = loadedSource.width;
        draft.sourceHeight = loadedSource.height;
        render(currentContainer, currentData);
      } else {
        await measureSource(loadedSource, { force: true });
      }
    } catch (error) {
      if (draft.source?.key === source.key && draft.source?.favoriteId === source.favoriteId) {
        draft.sizePending = false;
        draft.sourceWidth = null;
        draft.sourceHeight = null;
        draft.sourceError = error instanceof Error ? error.message : "独立收藏原图读取失败。";
        report(draft.sourceError);
        render(currentContainer, currentData);
      }
    }
  }

  function renderPageControls(parent, action, page, label) {
    if (!page || !Number.isSafeInteger(page.total) || !Number.isSafeInteger(page.offset) || !Number.isSafeInteger(page.limit)) return;
    const controls = createElement(document, "div", "wb-studio-actions");
    const first = page.total ? page.offset + 1 : 0;
    const last = Math.min(page.total, page.offset + page.items.length);
    controls.append(createElement(document, "span", "wb-content__copy", `${label} ${first}–${last} / ${page.total}`));
    if (page.offset > 0) {
      const previous = createButton(document, action, "上一页", "wb-button wb-button--quiet");
      previous.setAttribute("data-offset", String(Math.max(0, page.offset - page.limit)));
      previous.addEventListener("click", () => send(action, { offset: Math.max(0, page.offset - page.limit) }));
      controls.append(previous);
    }
    if (page.nextOffset !== null && page.nextOffset !== undefined) {
      const next = createButton(document, action, "下一页", "wb-button wb-button--quiet");
      next.setAttribute("data-offset", String(page.nextOffset));
      next.addEventListener("click", () => send(action, { offset: page.nextOffset }));
      controls.append(next);
    }
    parent.append(controls);
  }

  function renderJobList(section, jobs, page) {
    const list = createElement(document, "section", "wb-studio-list");
    list.setAttribute("aria-label", "精修作业列表");
    list.append(createElement(document, "h3", "wb-studio-card__title", "精修作业"));
    const restore = createButton(document, "restore-refinements", "恢复与核对", "wb-button wb-button--quiet");
    restore.addEventListener("click", () => send("restore-refinements", { jobId: draft.selectedJobId }));
    list.append(restore);
    if (!jobs.length) list.append(createElement(document, "p", "wb-empty-view", "创建后，精修作业和每格状态会显示在这里。"));
    for (const job of jobs) {
      if (typeof job?.jobId !== "string") continue;
      const card = createElement(document, "article", "wb-studio-card");
      const select = createButton(document, "select-refinement-job", `${job.sourceName || "精修画布"} · ${statusLabel(job.status)}`);
      select.setAttribute("data-job-id", job.jobId);
      select.setAttribute("aria-pressed", String(job.jobId === draft.selectedJobId));
      select.addEventListener("click", () => {
        draft.selectedJobId = job.jobId;
        send("select-refinement-job", { jobId: job.jobId });
        render(currentContainer, currentData);
      });
      card.append(select, createElement(document, "p", "wb-content__copy", `${job.rows || 0} 行 × ${job.cols || 0} 列 · ${job.sourceWidth || 0} × ${job.sourceHeight || 0}`));
      list.append(card);
    }
    renderPageControls(list, "load-refinement-job-page", page, "精修作业");
    section.append(list);
  }

  function renderSelectedJob(section, job, data) {
    if (!job) return;
    const card = createElement(document, "section", "wb-studio-card");
    card.setAttribute("aria-label", "所选精修作业");
    card.append(createElement(document, "h3", "wb-studio-card__title", `当前作业 · ${statusLabel(job.status)}`));
    const actions = createElement(document, "div", "wb-studio-actions");
    if (job.status === "preparing") {
      const prepare = createButton(document, "resume-refinement-preparation", "恢复准备");
      prepare.addEventListener("click", () => send("resume-refinement-preparation", { jobId: job.jobId }));
      actions.append(prepare);
    } else if (job.status === "ready") {
      const start = createButton(document, "start-refinement-job", "开始精修");
      start.addEventListener("click", () => send("start-refinement-job", { jobId: job.jobId }));
      actions.append(start);
    } else if (["paused", "submission-unknown", "failed"].includes(job.status)) {
      const resume = createButton(document, "resume-refinement-job", "继续精修");
      resume.addEventListener("click", () => send("resume-refinement-job", { jobId: job.jobId }));
      actions.append(resume);
    } else if (job.status === "running") {
      const pause = createButton(document, "pause-refinement-job", "暂停后续格");
      pause.addEventListener("click", () => send("pause-refinement-job", { jobId: job.jobId }));
      actions.append(pause);
    }
    const tiles = jobTiles(job, data);
    const failedCount = tiles.filter((tile) => tile?.selectedForRun && tile.status === "failed").length;
    if (failedCount > 0 && job.status !== "running") {
      const retryFailed = createButton(document, "retry-failed-refinement-tiles", `一键仅重试失败格 (${failedCount})`);
      retryFailed.addEventListener("click", () => send("retry-failed-refinement-tiles", { jobId: job.jobId }));
      actions.append(retryFailed);
    }
    card.append(actions);
    const timedTiles = tiles.filter((tile) => Number.isFinite(Number(tile?.lastDurationMs)) && Number(tile.lastDurationMs) > 0);
    const completedCount = tiles.filter((tile) => tile?.selectedForRun && tile.status === "completed").length;
    const selectedCount = tiles.filter((tile) => tile?.selectedForRun).length;
    if (selectedCount > 0 && (timedTiles.length > 0 || failedCount > 0)) {
      const avgSec = timedTiles.length
        ? (timedTiles.reduce((sum, tile) => sum + Number(tile.lastDurationMs), 0) / timedTiles.length / 1000).toFixed(1)
        : "--";
      const rate = ((completedCount / selectedCount) * 100).toFixed(0);
      card.append(createElement(document, "p", "wb-content__copy", `进度与耗时：已完成 ${completedCount}/${selectedCount}（成功率 ${rate}%）· 单格平均耗时 ${avgSec}s`));
    }
    const tileList = createElement(document, "div", "wb-studio-list");
    tileList.setAttribute("aria-label", "精修切片状态");
    for (const tile of tiles) {
      if (typeof tile?.tileId !== "string") continue;
      const tileCard = createElement(document, "article", "wb-studio-item");
      tileCard.setAttribute("data-refinement-tile", tile.tileId);
      tileCard.append(createElement(document, "strong", "wb-studio-card__title", `${tile.tileId} · ${statusLabel(tile.status)}`));
      tileCard.setAttribute("data-tile-status", tile.status || "unknown");
      const candidateSelect = document.createElement("select");
      candidateSelect.className = "wb-input";
      candidateSelect.setAttribute("data-candidate-select", tile.tileId);
      const emptyOption = document.createElement("option");
      emptyOption.value = "";
      emptyOption.textContent = tile.candidates?.length ? "选择候选图" : "暂无候选图";
      candidateSelect.append(emptyOption);
      for (const candidate of tile.candidates || []) {
        const option = document.createElement("option");
        option.value = candidate.assetId;
        option.textContent = candidate.title || `候选 · ${String(candidate.sha256 || "").slice(0, 8)}`;
        option.selected = candidate.assetId === tile.selection?.candidateAssetId;
        candidateSelect.append(option);
      }
      candidateSelect.value = pendingCandidate?.jobId === job.jobId && pendingCandidate?.tileId === tile.tileId
        ? pendingCandidate.assetId : tile.selection?.candidateAssetId || "";
      candidateSelect.addEventListener("change", () => {
        if (!candidateSelect.value) {
          if (pendingCandidate?.jobId === job.jobId && pendingCandidate?.tileId === tile.tileId) pendingCandidate = null;
          render(currentContainer, currentData);
          return;
        }
        pendingCandidate = { jobId: job.jobId, tileId: tile.tileId, assetId: candidateSelect.value };
        send("load-refinement-candidate-preview", pendingCandidate);
        render(currentContainer, currentData);
      });
      tileCard.append(createField(document, "本格候选", candidateSelect));
      const selectedAssetId = pendingCandidate?.jobId === job.jobId && pendingCandidate?.tileId === tile.tileId
        ? pendingCandidate.assetId : tile.selection?.candidateAssetId;
      const candidatePreview = candidatePreviewFor(data, job.jobId, tile.tileId, selectedAssetId);
      if (selectedAssetId && pendingCandidate?.jobId === job.jobId && pendingCandidate?.tileId === tile.tileId) {
        const candidatePreviewSrc = imageSource(candidatePreview);
        if (candidatePreviewSrc) {
          const candidateImage = document.createElement("img");
          candidateImage.setAttribute("data-candidate-preview", tile.tileId);
          candidateImage.setAttribute("src", candidatePreviewSrc);
          candidateImage.src = candidatePreviewSrc;
          candidateImage.alt = `${tile.tileId} 候选预览`;
          candidateImage.style.maxWidth = "100%";
          candidateImage.style.maxHeight = "32vh";
          candidateImage.style.objectFit = "contain";
          tileCard.append(candidateImage);
          const chooseCandidate = createButton(document, "select-refinement-candidate", "选用这张候选图", "wb-button");
          chooseCandidate.setAttribute("data-tile-id", tile.tileId);
          chooseCandidate.setAttribute("data-asset-id", selectedAssetId);
          chooseCandidate.addEventListener("click", () => {
            if (candidatePreviewFor(currentData, job.jobId, tile.tileId, selectedAssetId)) {
              send("select-refinement-candidate", { jobId: job.jobId, tileId: tile.tileId, assetId: selectedAssetId });
            }
          });
          tileCard.append(chooseCandidate);
        } else {
          tileCard.append(createElement(document, "p", "wb-content__copy", "正在读取所选候选图…"));
        }
      }
      const keep = createInput(document, "checkbox");
      keep.checked = tile.selection?.keepOriginal === true;
      keep.setAttribute("data-keep-original", tile.tileId);
      keep.addEventListener("change", () => send("keep-refinement-original", {
        jobId: job.jobId, tileId: tile.tileId, enabled: keep.checked === true
      }));
      tileCard.append(createField(document, "明确保留原块", keep));
      const retry = createButton(document, "retry-refinement-tile", "重试此格");
      retry.setAttribute("data-tile-id", tile.tileId);
      retry.disabled = tile.status !== "failed";
      retry.addEventListener("click", () => tile.status === "failed"
        && send("retry-refinement-tile", { jobId: job.jobId, tileId: tile.tileId }));
      tileCard.append(retry);
      tileList.append(tileCard);
    }
    if (!tiles.length) tileList.append(createElement(document, "p", "wb-empty-view", "精修格准备完成后，会显示各格运行与候选状态。"));
    card.append(tileList);
    renderComposition(card, job, data);
    section.append(card);
  }

  function renderComposition(parent, job, data) {
    const composition = createElement(document, "section", "wb-studio-card");
    composition.setAttribute("aria-label", "精修合成预览");
    const isSelectionJob = job.kind === "selection";
    composition.append(createElement(document, "h4", "wb-studio-card__title", isSelectionJob ? "选区合成预览" : "拼接预览"));
    if (isSelectionJob) {
      composition.append(createElement(document, "p", "wb-content__copy", "按已保存的选区蒙版融合；选区外保持原图像素。"));
    } else {
      const mode = document.createElement("select");
      mode.className = "wb-input";
      mode.setAttribute("data-composition-mode", "");
      for (const [value, label] of [["strict", "严格拼接"], ["context", "保留上下文"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        mode.append(option);
      }
      mode.value = draft.compositionMode;
      mode.addEventListener("change", () => { draft.compositionMode = mode.value === "context" ? "context" : "strict"; });
      const feather = createInput(document, "number", draft.featherWidth);
      feather.min = "0";
      feather.max = "4096";
      feather.step = "1";
      feather.setAttribute("data-composition-feather", "");
      feather.addEventListener("input", () => { draft.featherWidth = feather.value; });
      composition.append(
        createField(document, "拼接方式", mode),
        createField(document, "边缘羽化（像素）", feather)
      );
    }
    const recovery = data.compositionRecovery;
    if (isSelectionJob && recovery?.compositionId && ["preparing", "failed"].includes(recovery.status)) {
      const resume = createButton(document, "resume-selection-refinement-composition", "恢复选区合成", "wb-button");
      resume.addEventListener("click", () => send("resume-selection-refinement-composition", {
        jobId: job.jobId, compositionId: recovery.compositionId
      }));
      composition.append(resume);
    }
    const preview = data.compositionPreview || data.composition || null;
    const previewButton = createButton(document, "preview-refinement-composition", "生成拼接预览");
    previewButton.addEventListener("click", () => send("preview-refinement-composition", isSelectionJob ? { jobId: job.jobId } : {
      jobId: job.jobId,
      mode: draft.compositionMode,
      featherWidth: Math.max(0, Number.parseInt(draft.featherWidth, 10) || 0)
    }));
    composition.append(previewButton);
    const previewSrc = imageSource(preview);
    if (previewSrc) {
      const sourceUrl = imageSource(
        data.compositionSourceBlob instanceof Blob
          ? { blob: data.compositionSourceBlob }
          : (data.compositionSource || null)
      );
      const matchingHeatmap = (data.compositionDiffHeatmap?.jobId === job.jobId
        && data.compositionDiffHeatmap?.compositionId === preview?.compositionId)
        ? data.compositionDiffHeatmap
        : null;
      const heatmapUrl = matchingHeatmap ? imageSource(matchingHeatmap) : "";
      const tiles = Array.isArray(data.refinementTiles) ? data.refinementTiles
        : (Array.isArray(job.tiles) ? job.tiles : []);
      activeCompareView = createRefinementCompareView({
        document,
        window: globalThis.window,
        job,
        tiles,
        sourceUrl,
        composedUrl: previewSrc,
        heatmapUrl,
        diffHeatmap: matchingHeatmap,
        state: draft.compareViewState,
        onStateChange: (nextState) => {
          draft.compareViewState = { ...draft.compareViewState, ...nextState };
        },
        onRequestHeatmap: ({ threshold }) => send("compute-refinement-diff-heatmap", {
          jobId: job.jobId,
          compositionId: preview?.compositionId,
          threshold
        }),
        onRerunTile: (tileId) => send("rerun-refinement-tile", {
          jobId: job.jobId,
          tileId
        })
      });
      composition.append(activeCompareView.element);
    }
    if (preview?.compositionId) {
      const save = createButton(document, "save-refinement-composition", "保存成品", "wb-button");
      save.addEventListener("click", () => send("save-refinement-composition", {
        jobId: job.jobId, compositionId: preview.compositionId
      }));
      composition.append(save);
      if (isSelectionJob) {
        const backfillBtn = createButton(document, "backfill-selection-to-photoshop", "带透明通道回填至 PS", "wb-button wb-button--quiet");
        backfillBtn.addEventListener("click", () => send("backfill-selection-to-photoshop", {
          jobId: job.jobId,
          compositionId: preview.compositionId
        }));
        composition.append(backfillBtn);
      }
    }
    parent.append(composition);
  }

  function render(container, data = {}) {
    if (!container?.replaceChildren) throw new TypeError("精修面板容器无效。");
    activeCompareView?.destroy?.();
    activeCompareView = null;
    activeObjectUrls = new Set();
    currentContainer = container;
    currentData = data || {};
    const sources = selectSources(currentData);
    const jobs = Array.isArray(currentData.refinementJobPage?.items) ? currentData.refinementJobPage.items
      : Array.isArray(currentData.refinementJobs) ? currentData.refinementJobs
      : Array.isArray(currentData.jobs) ? currentData.jobs : [];
    if (!jobs.some((job) => job?.jobId === draft.selectedJobId)) {
      draft.selectedJobId = currentData.currentRefinementJobId || currentData.selectedJobId || jobs[0]?.jobId || null;
    }
    const section = createElement(document, "section", "wb-studio-section");
    section.setAttribute("aria-label", "逐块 AI 精修");
    section.append(createElement(document, "h2", "wb-content__title", "逐块 AI 精修"));
    section.append(createElement(document, "p", "wb-content__copy", "按源图像素拆格、逐格运行，再预览拼接结果。"));

    const form = createElement(document, "section", "wb-studio-card");
    form.append(createElement(document, "h3", "wb-studio-card__title", "新建精修作业"));
    const sourceSelect = document.createElement("select");
    sourceSelect.className = "wb-input";
    sourceSelect.setAttribute("data-refinement-source", "");
    const noAsset = document.createElement("option");
    noAsset.value = "";
    noAsset.textContent = "选择工作台素材";
    sourceSelect.append(noAsset);
    for (const source of sources) {
      const option = document.createElement("option");
      option.value = source.key;
      option.textContent = `${source.name} · ${source.width && source.height ? `${source.width} × ${source.height}` : "待读取尺寸"}`;
      option.selected = draft.source?.kind === "asset" && draft.source.key === source.key;
      sourceSelect.append(option);
    }
    sourceSelect.value = draft.source?.kind === "asset" ? draft.source.key : "";
    sourceSelect.addEventListener("change", () => {
      const source = sources.find((entry) => entry.key === sourceSelect.value) || null;
      draft.source = source;
      draft.sourceName = source?.name || "";
      draft.sourceWidth = source?.width || null;
      draft.sourceHeight = source?.height || null;
      draft.sourceError = "";
      draft.sizePending = false;
      if (source && !source.blob && source.favoriteId) return loadFavoriteSource(source);
      else if (source && (!validSize(source.width) || !validSize(source.height))) void measureSource(source, { force: true });
      else render(currentContainer, currentData);
    });
    const file = createInput(document, "file");
    file.accept = "image/*";
    file.setAttribute("data-refinement-file", "");
    file.addEventListener("change", async () => {
      const selectedFile = file.files?.[0];
      if (!selectedFile) return;
      if (!/^image\//i.test(selectedFile.type || "")) {
        draft.source = null;
        draft.sourceError = "请选择图片文件。";
        report(draft.sourceError);
        render(currentContainer, currentData);
        return;
      }
      const source = {
        kind: "file",
        key: `file:${++fileSourceSequence}`,
        blob: selectedFile,
        name: String(selectedFile.name || "上传图片"),
        width: null,
        height: null
      };
      draft.source = source;
      draft.sourceName = source.name;
      draft.sourceWidth = null;
      draft.sourceHeight = null;
      draft.sourceError = "";
      draft.sizePending = false;
      await measureSource(source, { force: true });
    });
    form.append(
      createField(document, "来源素材", sourceSelect),
      createField(document, "或选择图片文件", file)
    );
    renderPageControls(form, "load-refinement-favorite-page", currentData.refinementFavoritePage, "收藏素材");
    if (draft.source) form.append(createElement(document, "p", "wb-content__copy", `${draft.sourceName || draft.source.name} · ${draft.sourceWidth || "?"} × ${draft.sourceHeight || "?"}`));

    const modeSelect = createSelect(document, [["grid", "逐块分格"], ["selection", "画笔 / 矩形选区"]], draft.mode);
    modeSelect.setAttribute("data-refinement-mode", "");
    modeSelect.addEventListener("change", () => {
      draft.mode = modeSelect.value === "selection" ? "selection" : "grid";
      render(currentContainer, currentData);
    });
    form.append(createField(document, "精修方式", modeSelect));

    let selectionDetails = null;
    let selectionEditor = null;
    let selectionContextInput = null;
    let create = null;
    const refreshSelectionDetails = (alphaMask = draft.selectionMask?.toAlphaMask()) => {
      if (!selectionDetails) return;
      if (!alphaMask || !validSize(draft.sourceWidth) || !validSize(draft.sourceHeight)) {
        selectionDetails.textContent = draft.selectionEditorError || "选择图片后，用画笔或矩形标出要精修的区域。";
        return;
      }
      const contextPixels = Number.parseInt(selectionContextInput?.value ?? draft.contextPixels, 10);
      try {
        const plan = createSelectionRefinementPlan({
          sourceWidth: draft.sourceWidth,
          sourceHeight: draft.sourceHeight,
          alphaMask,
          contextPixels
        });
        selectionDetails.textContent = `选区 ${plan.selectionRect.x}, ${plan.selectionRect.y} · ${plan.selectionRect.width} × ${plan.selectionRect.height}；发送给 AI 的输入范围 ${plan.expandedRect.x}, ${plan.expandedRect.y} · ${plan.expandedRect.width} × ${plan.expandedRect.height}。`;
      } catch (error) {
        selectionDetails.textContent = error instanceof Error ? error.message : "选区还没有完成。";
      }
    };
    const selectionBlock = createElement(document, "section", "wb-studio-card");
    selectionBlock.setAttribute("aria-label", "画笔与矩形局部选区");
    selectionBlock.append(createElement(document, "h4", "wb-studio-card__title", "局部选区预演"));
    selectionEditor = draft.mode === "selection" ? selectionEditorForSource() : draft.selectionEditor;
    if (selectionEditor) appendMoving(selectionBlock, selectionEditor.root);
    else selectionBlock.append(createElement(document, "p", "wb-empty-view", draft.selectionEditorError || "选择图片并读取尺寸后，可绘制局部选区。"));
    selectionContextInput = createInput(document, "number", draft.contextPixels);
    selectionContextInput.min = "0";
    selectionContextInput.max = "4096";
    selectionContextInput.setAttribute("data-selection-context", "");
    selectionContextInput.addEventListener("input", () => {
      draft.contextPixels = selectionContextInput.value;
      refreshSelectionDetails();
      updateCreateButton();
    });
    selectionBlock.append(createField(document, "选区外额外发送的上下文（像素）", selectionContextInput));
    selectionDetails = createElement(document, "p", "wb-content__copy");
    selectionDetails.setAttribute("data-selection-details", "");
    selectionBlock.append(selectionDetails);
    refreshSelectionDetails();

    let gridPreview = null;
    if (draft.mode === "grid") {
      const rowInput = createInput(document, "number", draft.rows);
      rowInput.min = "1";
      rowInput.max = "10";
      rowInput.setAttribute("data-refinement-rows", "");
      rowInput.addEventListener("input", () => { draft.rows = rowInput.value; renderGeometry(gridPreview); updateCreateButton(); });
      const colInput = createInput(document, "number", draft.cols);
      colInput.min = "1";
      colInput.max = "10";
      colInput.setAttribute("data-refinement-cols", "");
      colInput.addEventListener("input", () => { draft.cols = colInput.value; renderGeometry(gridPreview); updateCreateButton(); });
      const overlapInput = createInput(document, "number", draft.overlap);
      overlapInput.min = "0";
      overlapInput.max = "4096";
      overlapInput.setAttribute("data-refinement-overlap", "");
      overlapInput.addEventListener("input", () => { draft.overlap = overlapInput.value; renderGeometry(gridPreview); updateCreateButton(); });
      const grid = createElement(document, "div", "wb-studio-grid");
      grid.append(
        createField(document, "行数", rowInput),
        createField(document, "列数", colInput),
        createField(document, "相邻格重叠（像素）", overlapInput)
      );
      form.append(grid);
      gridPreview = createElement(document, "section", "wb-studio-card");
      gridPreview.setAttribute("aria-label", "真实分块预演");
      gridPreview.append(createElement(document, "h4", "wb-studio-card__title", "真实分块预演"));
      const previewBody = createElement(document, "div", "wb-refinement-preview");
      gridPreview.append(previewBody);
      renderGeometry(previewBody);
      form.append(gridPreview);
    } else {
      form.append(selectionBlock);
    }

    const prompt = createElement(document, "textarea", "wb-input wb-textarea", draft.prompt);
    prompt.value = draft.prompt;
    prompt.setAttribute("data-refinement-prompt", "");
    prompt.setAttribute("placeholder", "所有已选格共用这段提示词");
    prompt.addEventListener("input", () => { draft.prompt = prompt.value; });
    form.append(createField(document, "全局提示词", prompt));

    const status = createElement(document, "p", "wb-content__copy", draft.sourceError || "");
    status.setAttribute("data-refinement-status", "");
    form.append(status);
    create = createButton(document, draft.mode === "selection" ? "create-selection-refinement-job" : "create-refinement-job", "创建精修作业", "wb-button");
    const updateCreateButton = () => {
      const invalidSource = !draft.source?.blob || !validSize(draft.sourceWidth) || !validSize(draft.sourceHeight)
        || draft.sizePending || Boolean(draft.sourceError);
      if (draft.mode === "selection") {
        const alphaMask = selectionEditor?.toAlphaMask?.();
        create.disabled = invalidSource || !isUsableSelection(alphaMask, draft.sourceWidth, draft.sourceHeight, selectionContextInput?.value);
      } else {
        create.disabled = invalidSource || !geometry();
      }
    };
    create.addEventListener("click", () => {
      if (draft.mode === "selection") {
        const alphaMask = selectionEditor?.toAlphaMask?.();
        const contextPixels = Number.parseInt(selectionContextInput?.value ?? draft.contextPixels, 10);
        if (!draft.source?.blob || draft.sizePending || draft.sourceError || !alphaMask
          || !isUsableSelection(alphaMask, draft.sourceWidth, draft.sourceHeight, contextPixels)) return;
        return send("create-selection-refinement-job", {
          sourceBlob: draft.source.blob,
          sourceName: draft.sourceName || draft.source.name,
          sourceWidth: draft.sourceWidth,
          sourceHeight: draft.sourceHeight,
          sourceRef: draft.source.sourceRef || null,
          alphaMask,
          contextPixels,
          prompt: draft.prompt
        });
      }
      const plan = geometry();
      if (!plan || !draft.source?.blob || draft.sizePending || draft.sourceError) return;
      const selectedTileIds = selectedIdsFor(plan);
      return send("create-refinement-job", {
        sourceBlob: draft.source.blob,
        sourceName: draft.sourceName || draft.source.name,
        sourceWidth: plan.sourceWidth,
        sourceHeight: plan.sourceHeight,
        sourceRef: draft.source.sourceRef || null,
        rows: plan.rows,
        cols: plan.cols,
        overlap: plan.overlap,
        prompt: draft.prompt,
        selectedTileIds
      });
    });
    draft.selectionMaskChanged = (alphaMask) => {
      refreshSelectionDetails(alphaMask);
      if (create && draft.mode === "selection") {
        const invalidSource = !draft.source?.blob || !validSize(draft.sourceWidth) || !validSize(draft.sourceHeight)
          || draft.sizePending || Boolean(draft.sourceError);
        create.disabled = invalidSource || !isUsableSelection(alphaMask, draft.sourceWidth, draft.sourceHeight, selectionContextInput?.value);
      }
    };
    form.append(create);
    updateCreateButton();
    section.append(form);

    renderJobList(section, jobs, currentData.refinementJobPage);
    const selectedJob = currentData.refinementJob?.jobId === draft.selectedJobId
      ? currentData.refinementJob : jobs.find((job) => job?.jobId === draft.selectedJobId) || null;
    renderSelectedJob(section, selectedJob, currentData);
    container.replaceChildren(section);
    for (const [blob, url] of objectUrlCache) {
      if (activeObjectUrls.has(url)) continue;
      globalThis.URL.revokeObjectURL?.(url);
      objectUrlCache.delete(blob);
    }
    if (draft.source?.favoriteId && !draft.source.blob && draft.sourcePreferenceKey
      && !draft.sizePending && !draft.sourceError) {
      void loadFavoriteSource(draft.source);
    } else if (draft.source?.blob && (!validSize(draft.sourceWidth) || !validSize(draft.sourceHeight))
      && !draft.sizePending && !draft.sourceError) {
      void measureSource(draft.source, { force: true });
    }
  }

  return Object.freeze({ render });
}
