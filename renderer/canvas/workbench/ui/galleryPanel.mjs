import { MATCH_LIMIT } from "../domain/galleryLists.mjs";
import { createListControls } from "./galleryLists.mjs";
import { itemBatchTags, filterAssetMetadata } from "../domain/assetCatalog.mjs";
import { createGallerySearch, localDay } from "./gallerySearch.mjs";
import { newExportDraft, createExportControls, renderExportFiles, progressText } from "./exportControls.mjs";
import { installGalleryComparison } from "./galleryComparison.mjs";
import { isTextCompositeItem } from "../domain/textLayer.mjs";
import { parsePaletteFromItem } from "../domain/brandPalette.mjs";

function createElement(document, tagName, className = "", text = undefined) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = String(text);
  return element;
}

function createButton(document, label, className = "hj-gallery__button", attributes = {}) {
  const button = createElement(document, "button", className, label);
  button.type = "button";
  for (const [name, value] of Object.entries(attributes)) button.setAttribute(name, value);
  return button;
}

function itemKey(item) {
  if (typeof item?.id === "string" && item.id) return item.id;
  return JSON.stringify([item?.origin || "unknown", item?.projectId || null, item?.resultId || item?.assetId || item?.id || null]);
}

function itemTitle(item) {
  return String(item?.title || item?.name || item?.resultId || item?.assetId || "未命名图片");
}

function isSelectable(item) {
  return item?.type === "image" && item.missing !== true
    && typeof item.assetId === "string" && item.assetId.trim().length > 0;
}

function isActionFailure(result) {
  return ["failed", "disabled", "rejected", "unavailable", "shutting-down"].includes(result?.status);
}

function requireActionSuccess(result) {
  if (isActionFailure(result)) throw new Error(result.error || "操作未能完成。");
  return result;
}

function pixelSize(width, height) {
  const numericWidth = Number(width);
  const numericHeight = Number(height);
  if (!Number.isFinite(numericWidth) || numericWidth <= 0 || !Number.isFinite(numericHeight) || numericHeight <= 0) return "";
  return `${Math.round(numericWidth)} × ${Math.round(numericHeight)} px`;
}

function itemDimensions(item) {
  return pixelSize(item?.width, item?.height) || (item?.aspectRatio ? `比例 ${item.aspectRatio}` : "");
}

function galleryItems(data) {
  const results = Array.isArray(data?.galleryResults) ? data.galleryResults : [];
  const favorites = Array.isArray(data?.galleryFavorites) ? data.galleryFavorites : [];
  return [
    ...results.map((item) => ({ ...item, origin: "project-result" })),
    ...favorites.map((item) => ({ ...item, origin: "favorite" }))
  ];
}

function mediaBlob(value) {
  if (typeof Blob !== "undefined" && value instanceof Blob) return value;
  if (typeof Blob !== "undefined" && value?.blob instanceof Blob) return value.blob;
  if (typeof Blob !== "undefined" && value?.previewBlob instanceof Blob) return value.previewBlob;
  return null;
}

function availableBatchTags(data) {
  const fromItems = galleryItems(data).flatMap(itemBatchTags);
  const fromBatches = (Array.isArray(data?.recipeBatches) ? data.recipeBatches : [])
    .map((batch) => (typeof batch?.batchRunId === "string" && batch.batchRunId.trim() ? `批次:${batch.batchRunId.trim()}` : ""))
    .filter(Boolean);
  return [...new Set([...(data.galleryBatchTags || []), ...fromItems, ...fromBatches])];
}

function batchDisplayLabel(tag, data) {
  const raw = String(tag || "").trim();
  if (!raw.startsWith("批次:")) return raw;
  const batchRunId = raw.slice("批次:".length).trim();
  if (!batchRunId) return raw;
  const fromMap = data?.batchNameMap && typeof data.batchNameMap[batchRunId] === "string"
    ? data.batchNameMap[batchRunId].trim()
    : "";
  const batch = (Array.isArray(data?.recipeBatches) ? data.recipeBatches : []).find((entry) => entry?.batchRunId === batchRunId);
  const fromBatch = typeof batch?.name === "string" && batch.name.trim()
    ? batch.name.trim()
    : (typeof batch?.recipeSnapshot?.name === "string" ? batch.recipeSnapshot.name.trim() : "");
  const displayName = fromMap || fromBatch;
  return displayName ? `批次:${displayName}` : raw;
}

function itemParentLineage(item, data) {
  const tags = Array.isArray(item?.tags) ? item.tags.map((t) => String(t || "").trim()) : [];
  const sourceTag = tags.find((t) => t.startsWith("来源:"));
  const parentId = (typeof item?.parentResultId === "string" && item.parentResultId.trim())
    || (typeof item?.parentFavoriteId === "string" && item.parentFavoriteId.trim())
    || (typeof item?.parentAssetId === "string" && item.parentAssetId.trim())
    || (sourceTag ? sourceTag.slice("来源:".length).trim() : "");
  if (!parentId) return "";
  const parentItem = galleryItems(data).find((entry) => entry?.resultId === parentId || entry?.id === parentId || entry?.assetId === parentId);
  const parentLabel = parentItem ? itemTitle(parentItem) : String(item?.parentName || parentId);
  if (isTextCompositeItem(item)) {
    const copyTag = tags.find((t) => t.startsWith("文案组:"));
    const copyGroupText = (typeof item?.copyGroupId === "string" && item.copyGroupId.trim())
      || (copyTag ? copyTag.slice("文案组:".length).trim() : "");
    const dims = itemDimensions(item);
    const parts = [`文案合成自 ${parentLabel}`];
    if (copyGroupText) parts.push(`文案组 ${copyGroupText}`);
    if (dims) parts.push(dims);
    return parts.join(" · ");
  }
  const specTag = tags.find((t) => t.startsWith("裂变:"));
  const specText = specTag ? specTag.slice("裂变:".length).trim() : "";
  return specText ? `裂变自 ${parentLabel} (${specText})` : `裂变自 ${parentLabel}`;
}

function mediaUrl(value) {
  if (typeof value === "string" && value) return value;
  if (typeof value?.url === "string" && value.url) return value.url;
  if (typeof value?.src === "string" && value.src) return value.src;
  return "";
}

export function createGalleryPanel({ document, onAction = () => {} } = {}) {
  if (!document?.createElement || typeof onAction !== "function") throw new TypeError("结果画廊界面依赖无效。");

  let container = null;
  let root = null;
  let data = {};
  let filter = "all";
  let localQuery = {};
  let reviewing = false;
  let reviewOffset = 0;
  const reviewSize = 24;
  let layout = "masonry";
  let thumbSize = "md";
  let viewerBackdrop = "dark";
  let observer = null;
  let viewerHost = null;
  let activeViewer = null;
  let viewerKeyHandler = null;
  let renderVersion = 0;
  let viewerVersion = 0;
  let disposed = false;
  let selectionControls = null;
  let selectionRevision = 0;
  let listState = {};
  let selectionRequest = 0;
  let draft = newExportDraft();
  let optionsOpen = false;
  let preparing = false;
  let exportUi = null;
  let localExportPlan = null;
  let localExportProgress = null;
  let lastSelectionAnchorId = null;
  let draggedReviewIndex = null;
  const selectedIds = new Set();
  const selectedItems = new Map();
  const itemsById = new Map();
  const thumbnailValues = new Map();
  const thumbnailRequests = new Set();
  const objectUrls = new Set();
  const viewerObjectUrls = new Set();

  function send(action, payload) {
    return onAction(action, payload);
  }

  function visibleItems() {
    if (reviewing) return selectedList().slice(reviewOffset, reviewOffset + reviewSize);
    const itemsOnPage = galleryItems(data);
    let items = data.galleryQuery ? itemsOnPage : filterAssetMetadata(itemsOnPage, localQuery);
    if (filter === "results") items = items.filter(({ origin }) => origin === "project-result");
    else if (filter === "favorites") items = items.filter(({ origin }) => origin === "favorite");
    return items;
  }

  function selectedList() {
    return [...selectedIds].map((id) => selectedItems.get(id)).filter(isSelectable);
  }

  function revokeUrls(urls) {
    for (const url of urls) {
      globalThis.URL?.revokeObjectURL?.(url);
      objectUrls.delete(url);
      viewerObjectUrls.delete(url);
    }
    urls.clear();
  }

  function clearObjectUrls() {
    revokeUrls(objectUrls);
    viewerObjectUrls.clear();
  }

  function clearViewer() {
    viewerVersion += 1;
    if (viewerKeyHandler) document.removeEventListener?.("keydown", viewerKeyHandler);
    viewerKeyHandler = null;
    viewerHost?.remove?.();
    viewerHost = null;
    activeViewer = null;
    revokeUrls(viewerObjectUrls);
  }

  function destroyRenderedView() {
    renderVersion += 1;
    observer?.disconnect?.();
    observer = null;
    clearViewer();
    clearObjectUrls();
    thumbnailRequests.clear();
    selectionControls?.lists?.dispose();
    root?.remove?.();
    root = null;
    selectionControls = null;
    exportUi = null;
  }

  function createObjectUrl(blob, scope = "thumbnail") {
    if (!blob || typeof globalThis.URL?.createObjectURL !== "function") return "";
    const url = globalThis.URL.createObjectURL(blob);
    objectUrls.add(url);
    if (scope === "viewer") viewerObjectUrls.add(url);
    return url;
  }

  function valueFromThumbnailMap(item) {
    if (thumbnailValues.has(item.assetId)) return thumbnailValues.get(item.assetId);
    const map = data.thumbnailUrls;
    for (const key of [itemKey(item), item.assetId, item.resultId]) {
      if (typeof key !== "string" || !key) continue;
      if (map instanceof Map && map.has(key)) return map.get(key);
      if (map && !(map instanceof Map) && map[key] !== undefined) return map[key];
    }
    return null;
  }

  function applyImageValue(image, value, scope) {
    const directUrl = mediaUrl(value);
    const url = directUrl || createObjectUrl(mediaBlob(value), scope);
    if (!url) {
      image.setAttribute("data-state", "error");
      return false;
    }
    image.setAttribute("src", url);
    image.src = url;
    image.setAttribute("data-state", "ready");
    return true;
  }

  function updateSelectionControls() {
    if (!selectionControls) return;
    const { actions, selectedCount, compare, clear, exportButton, sendSelectedRef } = selectionControls;
    const selected = selectedList();
    selectionControls.lists?.update(selected.length);
    const restricted = selected.some(isTextCompositeItem);
    actions.setAttribute("data-has-selection", String(selected.length > 0));
    selectedCount.textContent = `已选 ${selected.length} 项`;
    compare.disabled = selected.length !== 2;
    sendSelectedRef.disabled = !selected.length || restricted;
    sendSelectedRef.title = restricted ? "文字合成成品仅用于交付" : "";
    clear.disabled = !selected.length;
    selectionControls.review.disabled = !selected.length;
    exportButton.disabled = preparing || !selected.length || localExportProgress?.active === true;
    exportButton.textContent = preparing ? "正在核对…" : "预览导出";
    const hidden = selected.length - selectionControls.page.filter(item => selectedIds.has(itemKey(item))).length;
    selectionControls.hiddenCount.textContent = hidden > 0 ? `页外 ${hidden} 项` : "";
    selectionControls.hiddenCount.hidden = reviewing || !hidden;
  }

  function updateSelection(item, checkbox, card) {
    if (!isSelectable(item)) {
      checkbox.checked = false;
      card.setAttribute("data-selected", "false");
      return;
    }
    const id = itemKey(item);
    if (checkbox.checked) {
      selectedIds.add(id);
      selectedItems.set(id, item);
    } else {
      selectedIds.delete(id);
      selectedItems.delete(id);
    }
    card.setAttribute("data-selected", checkbox.checked ? "true" : "false");
    selectionChanged();
  }

  function applyRangeSelection(anchorId, targetItem, checked) {
    const visible = visibleItems();
    const start = visible.findIndex((entry) => itemKey(entry) === anchorId);
    const end = visible.findIndex((entry) => itemKey(entry) === itemKey(targetItem));
    if (start < 0 || end < 0) return false;
    const [from, to] = start <= end ? [start, end] : [end, start];
    for (let index = from; index <= to; index += 1) {
      const entry = visible[index];
      if (!isSelectable(entry)) continue;
      const entryId = itemKey(entry);
      if (checked) {
        selectedIds.add(entryId);
        selectedItems.set(entryId, entry);
      } else {
        selectedIds.delete(entryId);
        selectedItems.delete(entryId);
      }
    }
    syncSelection();
    return true;
  }

  function replaceSelection(item) {
    lastSelectionAnchorId = null;
    selectedItems.clear();
    selectedIds.clear();
    if (item) {
      selectedItems.set(itemKey(item), item);
      selectedIds.add(itemKey(item));
    }
    syncSelection();
  }

  function notice(message) {
    const label = selectionControls?.notice;
    if (!label) return;
    label.hidden = !message;
    label.textContent = message;
  }

  async function collectSelection(action, payload, append) {
    const request = ++selectionRequest;
    const revision = selectionRevision;
    const version = renderVersion;
    const result = await send(action, { ...payload, projectId: data.galleryProjectId });
    if (disposed || version !== renderVersion) return;
    if (request !== selectionRequest || revision !== selectionRevision) {
      throw new Error("选择已更改，未应用此前的请求。");
    }
    requireActionSuccess(result);
    if (!Array.isArray(result?.items)) throw new Error("读取选图清单失败。");
    const items = result.items.filter(item => {
      const visible = itemsById.get(itemKey(item));
      return isSelectable(item) && (!visible || (isSelectable(visible) && visible.assetId === item.assetId));
    });
    const skipped = (result.skipped || 0) + result.items.length - items.length;
    if (!items.length) throw new Error(`没有可用图片，跳过 ${skipped} 项。已保留当前选择。`);
    const next = new Map(append ? selectedList().map(item => [itemKey(item), item]) : []);
    let duplicates = 0;
    for (const item of items) {
      const key = itemKey(item);
      if (next.has(key)) {
        if (next.get(key).assetId !== item.assetId) throw new Error("已选素材发生变化，请刷新后重试。");
        duplicates++;
      } else next.set(key, item);
    }
    const added = items.length - duplicates;
    if (added) {
      selectedIds.clear();
      selectedItems.clear();
      for (const [key, item] of next) {
        selectedIds.add(key);
        selectedItems.set(key, item);
      }
      if (!append) { reviewing = true; reviewOffset = 0; }
      syncSelection();
    }
    notice([`${append ? "新增" : "已恢复"} ${added} 项`, duplicates && `已选 ${duplicates} 项未重复添加`,
      skipped && `跳过 ${skipped} 项（记录缺失、素材变更或非图片）`].filter(Boolean).join(" · "));
  }

  function selectPage(invert) {
    for (const item of selectionControls.page) {
      const id = itemKey(item);
      if (invert && selectedIds.has(id)) {
        selectedIds.delete(id);
        selectedItems.delete(id);
      } else {
        selectedIds.add(id);
        selectedItems.set(id, item);
      }
    }
    syncSelection();
  }

  function syncSelection() {
    if (reviewing) {
      selectionChanged();
      renderCurrent();
      return;
    }
    for (const card of root.querySelectorAll("[data-gallery-item]")) {
      const checked = selectedIds.has(card.getAttribute("data-gallery-item"));
      card.setAttribute("data-selected", String(checked));
      card.querySelector("[data-gallery-select]").checked = checked;
    }
    selectionChanged();
  }

  function selectionChanged() {
    notice("");
    selectionRevision += 1;
    preparing = false;
    localExportPlan = null;
    if (!localExportProgress?.active) localExportProgress = null;
    if (exportUi) {
      exportUi.error.hidden = true;
      appendExportPlan();
      paintProgress();
    }
    void Promise.resolve(send("invalidate-export-plan", {})).catch(() => {});
    updateSelectionControls();
  }

  function pageControls(kind, page) {
    if (!page || !Number.isSafeInteger(page.offset) || page.offset < 0
      || !Number.isSafeInteger(page.limit) || page.limit < 1
      || !Number.isSafeInteger(page.total) || page.total < 0) return null;
    const controls = createElement(document, "nav", "hj-gallery__pagination");
    controls.setAttribute("aria-label", kind === "results" ? "项目结果分页" : "收藏分页");
    const start = page.total === 0 ? 0 : page.offset + 1;
    const end = Math.min(page.offset + page.limit, page.total);
    const source = kind === "results" ? "项目结果" : "收藏";
    controls.append(createElement(document, "span", "hj-gallery__page-count", `${source} ${start}–${end} / ${page.total} 项`));
    if (page.offset > 0) {
      const previous = createButton(document, "上一页", "hj-gallery__button hj-gallery__button--quiet", {
        "data-action": "load-gallery-page", "data-page-kind": kind, "data-page-offset": Math.max(0, page.offset - page.limit)
      });
      previous.addEventListener("click", () => send("load-gallery-page", { kind, offset: Math.max(0, page.offset - page.limit) }));
      controls.append(previous);
    }
    if (Number.isSafeInteger(page.nextOffset) && page.nextOffset > page.offset && page.nextOffset < page.total) {
      const next = createButton(document, "下一页", "hj-gallery__button hj-gallery__button--quiet", {
        "data-action": "load-gallery-page", "data-page-kind": kind, "data-page-offset": page.nextOffset
      });
      next.addEventListener("click", () => send("load-gallery-page", { kind, offset: page.nextOffset }));
      controls.append(next);
    }
    return controls;
  }

  function updateThumbnail(image, item, version) {
    const id = itemKey(item);
    const cached = valueFromThumbnailMap(item);
    if (cached) {
      thumbnailRequests.add(id);
      return Promise.resolve(applyImageValue(image, cached, "thumbnail"));
    }
    if (thumbnailRequests.has(id)) return Promise.resolve();
    thumbnailRequests.add(id);
    image.setAttribute("data-state", "loading");
    return Promise.resolve(send("load-gallery-thumbnail", { item })).then((value) => {
      if (version !== renderVersion || !root?.contains?.(image)) return;
      if (!value) throw new Error("缩略图暂不可用。");
      if (item.assetId && (mediaBlob(value) || mediaUrl(value))) {
        thumbnailValues.set(item.assetId, value);
        if (thumbnailValues.size > 150) thumbnailValues.delete(thumbnailValues.keys().next().value);
      }
      applyImageValue(image, value, "thumbnail");
    }).catch(() => {
      if (version === renderVersion && root?.contains?.(image)) image.setAttribute("data-state", "error");
    });
  }

  function itemSortTimestamp(item) {
    const favoriteSource = Array.isArray(item?.sourceRefs) ? item.sourceRefs[0] : null;
    const raw = item?.date ?? item?.createdAt ?? item?.updatedAt ?? favoriteSource?.savedAt ?? 0;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    const parsed = Date.parse(String(raw || ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function moveSelectedItem(fromIndex, toIndex) {
    const ids = [...selectedIds];
    if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return false;
    if (fromIndex < 0 || fromIndex >= ids.length || toIndex < 0 || toIndex >= ids.length || fromIndex === toIndex) {
      return false;
    }
    const [movedId] = ids.splice(fromIndex, 1);
    ids.splice(toIndex, 0, movedId);
    selectedIds.clear();
    for (const key of ids) selectedIds.add(key);
    reviewOffset = Math.max(0, Math.floor(toIndex / reviewSize) * reviewSize);
    syncSelection();
    return true;
  }

  function sortSelectedItems(mode) {
    const ids = [...selectedIds];
    if (ids.length < 2) return false;
    if (mode === "reverse") {
      ids.reverse();
    } else if (mode === "name") {
      ids.sort((a, b) => itemTitle(selectedItems.get(a)).localeCompare(
        itemTitle(selectedItems.get(b)), "zh-CN", { numeric: true, sensitivity: "base" }
      ));
    } else if (mode === "newest") {
      ids.sort((a, b) => itemSortTimestamp(selectedItems.get(b)) - itemSortTimestamp(selectedItems.get(a)));
    } else if (mode === "oldest") {
      ids.sort((a, b) => itemSortTimestamp(selectedItems.get(a)) - itemSortTimestamp(selectedItems.get(b)));
    } else {
      return false;
    }
    selectedIds.clear();
    for (const key of ids) selectedIds.add(key);
    reviewOffset = 0;
    syncSelection();
    return true;
  }

  function reviewControls(item, index) {
    const row = createElement(document, "div", "hj-gallery__order");
    row.setAttribute("data-gallery-position", index + 1);
    const open = createButton(document, "查看", "hj-gallery__button", { "data-gallery-open": itemKey(item) });
    open.addEventListener("click", () => openItem(item, selectedList()));
    row.append(createElement(document, "strong", "", "#" + (index + 1)), open);
    for (const [action, text, target] of [
      ["first", "置顶", 0], ["up", "前移", index - 1], ["down", "后移", index + 1], ["last", "置底", selectedIds.size - 1], ["remove", "移除", null]
    ]) {
      const button = createButton(document, text, "hj-gallery__button", { "data-gallery-order": action });
      button.setAttribute("aria-label", `${text}第 ${index + 1} 项`);
      button.disabled = target !== null && (index === target || target < 0 || target >= selectedIds.size);
      button.addEventListener("click", () => {
        const ids = [...selectedIds];
        if (ids[index] !== itemKey(item)) return;
        const [id] = ids.splice(index, 1);
        if (target === null) selectedItems.delete(id);
        else ids.splice(target, 0, id);
        selectedIds.clear();
        for (const key of ids) selectedIds.add(key);
        const next = Math.min(target ?? index, ids.length - 1);
        reviewOffset = Math.max(0, Math.floor(next / reviewSize) * reviewSize);
        syncSelection();
        const moved = root.querySelector(`[data-gallery-position="${next + 1}"]`);
        const control = moved?.querySelector(`[data-gallery-order="${action}"]`);
        (control && !control.disabled ? control : moved?.querySelector("[data-gallery-open]"))?.focus?.();
      });
      row.append(button);
    }
    return row;
  }

  function reviewPages() {
    const pages = createElement(document, "nav", "hj-gallery__pagination");
    pages.setAttribute("aria-label", "已选清单分页");
    const end = Math.min(reviewOffset + reviewSize, selectedIds.size);
    pages.append(createElement(document, "span", "", `已选 ${reviewOffset + 1}–${end} / ${selectedIds.size} 项`));
    for (const [label, offset] of [["上一页", reviewOffset - reviewSize], ["下一页", end]]) {
      if (offset < 0 || offset >= selectedIds.size) continue;
      const button = createButton(document, label, "hj-gallery__button", { "data-review-offset": offset });
      button.addEventListener("click", () => {
        reviewOffset = offset;
        renderCurrent();
        root.querySelector("[data-gallery-position]")?.scrollIntoView?.({ block: "center" });
      });
      pages.append(button);
    }
    return pages;
  }

  function createCard(item, version, index) {
    const id = itemKey(item);
    const card = createElement(document, "article", "hj-gallery__card");
    card.setAttribute("data-gallery-item", id);
    card.setAttribute("data-origin", item.origin || "unknown");
    card.setAttribute("data-selected", selectedIds.has(id) ? "true" : "false");

    const frame = createElement(document, "div", "hj-gallery__image-frame");
    frame.setAttribute("data-aspect-ratio", "4:3");
    if (item.type === "image" && item.missing !== true) {
      const image = createElement(document, "img", "hj-gallery__thumbnail");
      image.setAttribute("data-gallery-thumbnail", id);
      image.setAttribute("data-item-id", id);
      image.setAttribute("data-fit", "contain");
      image.setAttribute("data-state", "idle");
      image.setAttribute("loading", "lazy");
      image.setAttribute("decoding", "async");
      image.alt = itemTitle(item);
      frame.setAttribute("data-clickable", "true");
      frame.title = "点击查看大图";
      frame.addEventListener("click", (event) => {
        if (event?.target?.closest?.("button, input, label")) return;
        openItem(item, reviewing ? selectedList() : visibleItems());
      });
      frame.append(image);
      observer?.observe?.(image);
    } else {
      frame.setAttribute("data-state", item.missing ? "missing" : "not-image");
      frame.append(createElement(document, "span", "hj-gallery__placeholder", item.missing ? "原图缺失" : "非图片结果"));
    }
    card.append(frame);

    const title = createElement(document, "strong", "hj-gallery__title", itemTitle(item));
    title.title = itemTitle(item);
    card.append(title);
    const favoriteSource = Array.isArray(item.sourceRefs) ? item.sourceRefs[0] : null;
    const shortDate = localDay(item.date ?? favoriteSource?.savedAt);
    const originTag = item.origin === "favorite" ? "已收藏" : "项目成果";
    const batchTags = itemBatchTags(item).map((tag) => batchDisplayLabel(tag, data));
    const meta = [originTag, ...batchTags, shortDate].filter(Boolean).join(" · ");
    if (meta) card.append(createElement(document, "p", "hj-gallery__meta", meta));
    const lineage = itemParentLineage(item, data);
    if (lineage) {
      const lineageEl = createElement(document, "p", "hj-gallery__meta", lineage);
      lineageEl.setAttribute("data-gallery-parent-lineage", lineage);
      card.append(lineageEl);
    }
    const dimensions = itemDimensions(item);
    if (dimensions) {
      const size = createElement(document, "p", "hj-gallery__dimensions", dimensions);
      size.setAttribute("data-gallery-dimensions", "");
      card.append(size);
    }

    if (reviewing) {
      const absIndex = reviewOffset + index;
      card.draggable = true;
      card.setAttribute("data-review-index", String(absIndex));
      card.addEventListener("dragstart", (event) => {
        draggedReviewIndex = absIndex;
        card.classList?.add?.("is-dragging");
        try {
          if (event?.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", String(absIndex));
          }
        } catch {}
      });
      card.addEventListener("dragover", (event) => {
        event?.preventDefault?.();
        if (draggedReviewIndex !== null && draggedReviewIndex !== absIndex) {
          card.classList?.add?.("is-drag-over");
        }
      });
      card.addEventListener("dragleave", () => {
        card.classList?.remove?.("is-drag-over");
      });
      card.addEventListener("drop", (event) => {
        event?.preventDefault?.();
        card.classList?.remove?.("is-drag-over");
        let fromIndex = draggedReviewIndex;
        if (fromIndex === null) {
          const raw = event?.dataTransfer?.getData?.("text/plain");
          const parsed = Number.parseInt(String(raw ?? ""), 10);
          if (Number.isInteger(parsed)) fromIndex = parsed;
        }
        draggedReviewIndex = null;
        if (fromIndex !== null) moveSelectedItem(fromIndex, absIndex);
      });
      card.addEventListener("dragend", () => {
        draggedReviewIndex = null;
        card.classList?.remove?.("is-dragging");
        root?.querySelectorAll?.(".hj-gallery__card.is-drag-over")?.forEach?.((el) => el.classList?.remove?.("is-drag-over"));
      });
      card.append(reviewControls(item, absIndex));
      return card;
    }
    const controls = createElement(document, "div", "hj-gallery__card-actions");
    const selectLabel = createElement(document, "label", "hj-gallery__select-label", "选择");
    const checkbox = createElement(document, "input", "hj-gallery__select");
    checkbox.type = "checkbox";
    checkbox.checked = selectedIds.has(id);
    checkbox.disabled = !isSelectable(item);
    checkbox.setAttribute("data-gallery-select", id);
    let pendingShiftClick = false;
    checkbox.addEventListener("click", (event) => {
      pendingShiftClick = Boolean(event?.shiftKey);
    });
    checkbox.addEventListener("change", () => {
      const useRange = pendingShiftClick;
      pendingShiftClick = false;
      if (!useRange || !lastSelectionAnchorId || reviewing || !applyRangeSelection(lastSelectionAnchorId, item, checkbox.checked)) {
        updateSelection(item, checkbox, card);
      }
      lastSelectionAnchorId = id;
    });
    selectLabel.prepend?.(checkbox);
    if (!selectLabel.prepend) selectLabel.append(checkbox);
    controls.append(selectLabel);

    const open = createButton(document, "查看", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-open": id });
    open.addEventListener("click", () => openItem(item, visibleItems()));
    controls.append(open);
    const isTextComposite = isTextCompositeItem(item);
    if (isTextComposite) {
      const badge = createElement(document, "span", "hj-gallery__meta", "文字合成成品（仅交付，不回喂 AI）");
      badge.setAttribute("data-text-composite-badge", "true");
      controls.append(badge);
    } else {
      const sendRef = createButton(document, "作为参考图", "hj-gallery__button hj-gallery__button--primary", { "data-action": "send-gallery-to-canvas" });
      sendRef.addEventListener("click", async () => {
        sendRef.disabled = true;
        sendRef.setAttribute("data-state", "loading");
        try {
          requireActionSuccess(await send("send-gallery-to-canvas", { items: [item] }));
          sendRef.setAttribute("data-state", "complete");
        } catch {
          sendRef.setAttribute("data-state", "error");
        } finally {
          sendRef.disabled = false;
        }
      });
      controls.append(sendRef);
      if (item.origin === "project-result") {
        const save = createButton(document, "收藏", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "favorite-gallery-item" });
        save.addEventListener("click", async () => {
          save.disabled = true;
          save.setAttribute("data-state", "loading");
          try {
            requireActionSuccess(await send("favorite-result", { projectId: item.projectId, resultId: item.resultId }));
            save.setAttribute("data-state", "complete");
          } catch {
            save.setAttribute("data-state", "error");
            save.disabled = false;
          }
        });
        controls.append(save);
        const refine = createButton(document, "作为精修原图", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "refine-gallery-item" });
        refine.addEventListener("click", async () => {
          refine.disabled = true;
          refine.setAttribute("data-state", "loading");
          try {
            const saved = requireActionSuccess(await send("favorite-result", { projectId: item.projectId, resultId: item.resultId }));
            const favoriteId = saved?.favorite?.id || saved?.id || saved?.favoriteId;
            if (!favoriteId) throw new Error("收藏原图未返回编号。");
            requireActionSuccess(await send("refinement-favorite-source", { favoriteId }));
            refine.setAttribute("data-state", "complete");
          } catch {
            refine.setAttribute("data-state", "error");
            refine.disabled = false;
          }
        });
        controls.append(refine);
      } else {
        const refine = createButton(document, "作为精修原图", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "refine-favorite-item" });
        refine.addEventListener("click", async () => {
          refine.disabled = true;
          refine.setAttribute("data-state", "loading");
          try {
            requireActionSuccess(await send("refinement-favorite-source", { favoriteId: item.id }));
            refine.setAttribute("data-state", "complete");
          } catch {
            refine.disabled = false;
            refine.setAttribute("data-state", "error");
          }
        });
        controls.append(refine);
      }
      if (isSelectable(item) && data.sizeFissionEnabled !== false) {
        const fissionBtn = createButton(document, "尺寸裂变", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "open-size-fission" });
        fissionBtn.addEventListener("click", () => {
          void send("open-size-fission", { item });
        });
        controls.append(fissionBtn);
      }
      if (isSelectable(item) && data.textLayersEnabled !== false) {
        const textLayerBtn = createButton(document, "添加文字层", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "open-text-layer-editor" });
        textLayerBtn.addEventListener("click", () => {
          void send("open-text-layer-editor", { item });
        });
        controls.append(textLayerBtn);
      }
    }
    card.append(controls);
    return card;
  }

  function currentOriginalImages() {
    return viewerHost?.querySelectorAll?.("[data-gallery-original]") || [];
  }

  function setViewerScale(scale) {
    if (!activeViewer) return;
    activeViewer.scale = scale;
    for (const frame of viewerHost?.querySelectorAll?.(".hj-gallery__viewer-frame") || []) {
      frame.setAttribute("data-scale", scale);
    }
    for (const image of currentOriginalImages()) {
      image.setAttribute("data-scale", scale);
      image.className = scale === "actual"
        ? "hj-gallery__original hj-gallery__original--actual"
        : "hj-gallery__original hj-gallery__original--fit";
    }
    const viewer = viewerHost?.querySelector?.("[data-gallery-viewer]");
    viewer?.setAttribute?.("data-scale", scale);
    viewer?.querySelector?.("[data-gallery-fit]")?.setAttribute("aria-pressed", String(scale === "fit"));
    viewer?.querySelector?.("[data-gallery-actual]")?.setAttribute("aria-pressed", String(scale === "actual"));
    activeViewer.comparison?.refresh();
  }

  function appendPrompt(details, item) {
    details.open = false;
    details.setAttribute("data-gallery-prompt", "");
    const summary = createElement(document, "summary", "hj-gallery__prompt-title", "提示词");
    const prompt = item?.parameters?.prompt || item?.prompt || "";
    details.append(summary, createElement(document, "pre", "hj-gallery__prompt", prompt));
  }

  function installPan(scroll) {
    let pan = null;
    const finishPan = (event) => {
      if (!pan || event.pointerId !== pan.pointerId) return;
      scroll.setAttribute("data-panning", "false");
      if (scroll.hasPointerCapture?.(pan.pointerId)) scroll.releasePointerCapture(pan.pointerId);
      pan = null;
    };
    scroll.setAttribute("data-gallery-viewer-scroll", "");
    scroll.addEventListener("pointerdown", (event) => {
      if (event.target?.closest?.("button")) return;
      if (pan || activeViewer?.scale !== "actual" || (event.button !== undefined && event.button !== 0)) return;
      pan = {
        x: Number(event.clientX) || 0,
        y: Number(event.clientY) || 0,
        scrollLeft: scroll.scrollLeft || 0,
        scrollTop: scroll.scrollTop || 0,
        pointerId: event.pointerId
      };
      scroll.setAttribute("data-panning", "true");
      if (event.pointerId !== undefined) scroll.setPointerCapture?.(event.pointerId);
      event.preventDefault?.();
    });
    scroll.addEventListener("pointermove", (event) => {
      if (!pan || event.pointerId !== pan.pointerId) return;
      scroll.scrollLeft = pan.scrollLeft - ((Number(event.clientX) || 0) - pan.x);
      scroll.scrollTop = pan.scrollTop - ((Number(event.clientY) || 0) - pan.y);
      event.preventDefault?.();
    });
    scroll.addEventListener("pointerup", finishPan);
    scroll.addEventListener("pointercancel", finishPan);
    scroll.addEventListener("lostpointercapture", finishPan);
  }

  function updateNaturalSize(slot) {
    const width = Number(slot.image.naturalWidth) || Number(slot.item.width);
    const height = Number(slot.image.naturalHeight) || Number(slot.item.height);
    const label = pixelSize(width, height);
    if (!label) return;
    slot.image.setAttribute("width", String(Math.round(width)));
    slot.image.setAttribute("height", String(Math.round(height)));
    slot.sizeLabel.textContent = label;
  }

  function failOriginal(slot, token) {
    if (token !== viewerVersion || slot.failed) return;
    slot.failed = true;
    slot.loaded = false;
    const src = slot.image.getAttribute("src");
    if (viewerObjectUrls.has(src)) revokeUrls(new Set([src]));
    slot.image.removeAttribute("src");
    slot.image.setAttribute("data-state", "error");
    slot.retry.hidden = false;
    slot.sizeLabel.textContent = "原图读取失败，请检查素材后重试。";
    activeViewer.comparison?.refresh();
  }

  async function updateViewerSlot(slot, token) {
    if (token !== viewerVersion) return;
    const { item, image } = slot;
    if (item.type !== "image" || item.missing === true) {
      image.setAttribute("data-state", item.missing ? "missing" : "not-image");
      slot.sizeLabel.textContent = item.missing ? "原图缺失" : "此结果没有图片预览";
      return;
    }
    slot.retry.hidden = true;
    slot.failed = false;
    image.setAttribute("data-state", "loading");
    slot.sizeLabel.textContent = itemDimensions(item) || "正在读取原图像素尺寸";
    activeViewer.comparison?.refresh();
    try {
      const value = await send("load-gallery-original", { item });
      if (token !== viewerVersion) return;
      if (!applyImageValue(image, value, "viewer")) throw new Error("原图暂不可用。");
      image.setAttribute("data-gallery-original", itemKey(item));
      image.setAttribute("data-scale", activeViewer.scale);
      image.className = "hj-gallery__original hj-gallery__original--" + activeViewer.scale;
    } catch {
      failOriginal(slot, token);
    }
  }

  function renderViewer(token) {
    if (!root || !activeViewer) return [];
    const host = createElement(document, "div", "hj-gallery__viewer-host");
    const viewer = createElement(document, "section", "hj-gallery__viewer");
    viewer.setAttribute("data-gallery-viewer", "");
    viewer.setAttribute("data-backdrop", viewerBackdrop);
    viewer.setAttribute("role", "dialog");
    viewer.setAttribute("aria-label", activeViewer.compare ? "对比所选图片" : "查看原图");
    viewer.setAttribute("aria-modal", "true");
    viewer.setAttribute("tabindex", "0");
    viewer.tabIndex = 0;

    const toolbar = createElement(document, "header", "hj-gallery__viewer-toolbar");
    const previous = createButton(document, "上一张", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-previous": "" });
    previous.disabled = activeViewer.sourceItems.length < 2;
    previous.addEventListener("click", () => navigateViewer(-1));
    const next = createButton(document, "下一张", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-next": "" });
    next.disabled = activeViewer.sourceItems.length < 2;
    next.addEventListener("click", () => navigateViewer(1));
    const fit = createButton(document, "适应窗口", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-fit": "" });
    fit.addEventListener("click", () => setViewerScale("fit"));
    const actual = createButton(document, "100%", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-actual": "" });
    actual.addEventListener("click", () => setViewerScale("actual"));
    const backdropModes = ["dark", "checker", "light"];
    const backdropGroup = createElement(document, "div", "hj-gallery__backdrop-controls");
    function applyViewerBackdrop(mode) {
      viewerBackdrop = mode;
      viewer.setAttribute("data-backdrop", mode);
      for (const el of backdropGroup.querySelectorAll?.("[data-gallery-backdrop]") || []) {
        el.setAttribute("aria-pressed", el.getAttribute("data-gallery-backdrop") === mode ? "true" : "false");
      }
    }
    activeViewer.cycleBackdrop = () => {
      const nextIndex = (backdropModes.indexOf(viewerBackdrop) + 1) % backdropModes.length;
      applyViewerBackdrop(backdropModes[nextIndex]);
    };
    for (const [mode, label] of [["dark", "深底"], ["checker", "棋盘格"], ["light", "浅底"]]) {
      const btn = createButton(document, label, "hj-gallery__button hj-gallery__button--quiet hj-gallery__button--compact", { "data-gallery-backdrop": mode });
      btn.setAttribute("aria-pressed", viewerBackdrop === mode ? "true" : "false");
      btn.addEventListener("click", () => applyViewerBackdrop(mode));
      backdropGroup.append(btn);
    }
    const title = createElement(document, "strong", "hj-gallery__viewer-title", activeViewer.items.map(itemTitle).join(" / "));
    let viewerCounter = null;
    let viewerSelect = null;
    let viewerFavorite = null;
    if (!activeViewer.compare) {
      const currentItem = activeViewer.items[0];
      const totalCount = Math.max(1, activeViewer.sourceItems.length);
      viewerCounter = createElement(document, "span", "hj-gallery__viewer-counter", `${activeViewer.sourceIndex + 1} / ${totalCount}`);
      viewerCounter.setAttribute("data-gallery-viewer-counter", "");
      viewerSelect = createButton(document, "勾选", "hj-gallery__button hj-gallery__button--quiet hj-gallery__button--compact", { "data-gallery-viewer-select": "" });
      viewerSelect.title = "快捷键 Space 或 X 勾选/取消勾选";
      viewerSelect.disabled = !isSelectable(currentItem);
      const syncViewerSelect = () => {
        const currentId = itemKey(currentItem);
        const isChecked = selectedIds.has(currentId);
        const orderIndex = isChecked ? [...selectedIds].indexOf(currentId) : -1;
        viewerSelect.setAttribute("aria-pressed", String(isChecked));
        viewerSelect.textContent = isChecked ? `已选 #${orderIndex + 1}` : "勾选";
      };
      const toggleViewerSelect = () => {
        if (!isSelectable(currentItem)) return;
        const currentId = itemKey(currentItem);
        const nextChecked = !selectedIds.has(currentId);
        if (nextChecked) {
          selectedIds.add(currentId);
          selectedItems.set(currentId, currentItem);
        } else {
          selectedIds.delete(currentId);
          selectedItems.delete(currentId);
        }
        if (reviewing) {
          activeViewer.dirtyReview = true;
        } else {
          for (const card of root?.querySelectorAll?.("[data-gallery-item]") || []) {
            if (card.getAttribute("data-gallery-item") !== currentId) continue;
            card.setAttribute("data-selected", String(nextChecked));
            const box = card.querySelector?.("[data-gallery-select]");
            if (box) box.checked = nextChecked;
          }
        }
        selectionChanged();
        syncViewerSelect();
      };
      viewerSelect.addEventListener("click", toggleViewerSelect);
      activeViewer.toggleSelect = toggleViewerSelect;
      syncViewerSelect();
      if (currentItem.origin === "project-result" && !isTextCompositeItem(currentItem)) {
        viewerFavorite = createButton(document, "收藏", "hj-gallery__button hj-gallery__button--quiet hj-gallery__button--compact", { "data-gallery-viewer-favorite": "" });
        viewerFavorite.title = "快捷键 F 收藏当前结果";
        viewerFavorite.addEventListener("click", async () => {
          if (viewerFavorite.disabled) return;
          viewerFavorite.disabled = true;
          viewerFavorite.setAttribute("data-state", "loading");
          try {
            requireActionSuccess(await send("favorite-result", { projectId: currentItem.projectId, resultId: currentItem.resultId }));
            viewerFavorite.setAttribute("data-state", "complete");
            viewerFavorite.textContent = "已收藏";
          } catch {
            viewerFavorite.setAttribute("data-state", "error");
            viewerFavorite.disabled = false;
          }
        });
        activeViewer.favoriteButton = viewerFavorite;
      }
    }
    const viewerSendRef = createButton(document, "发到画布做参考图", "hj-gallery__button hj-gallery__button--primary", { "data-action": "send-gallery-to-canvas" });
    viewerSendRef.addEventListener("click", async () => {
      viewerSendRef.disabled = true;
      try {
        const items = activeViewer.comparison?.items() || activeViewer.items;
        requireActionSuccess(await send("send-gallery-to-canvas", { items }));
        if (token === viewerVersion) closeViewer();
      } catch {
        viewerSendRef.disabled = false;
      }
    });
    const close = createButton(document, "关闭", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-close": "" });
    close.addEventListener("click", closeViewer);
    const modes = createElement(document, "div", "hj-gallery__backdrop-controls");
    if (activeViewer.compare) toolbar.append(modes);
    else toolbar.append(previous, next, viewerCounter);
    const zoom = createElement(document, "div", "hj-gallery__backdrop-controls");
    zoom.append(fit, actual);
    toolbar.append(zoom, backdropGroup);
    if (viewerSelect) toolbar.append(viewerSelect);
    if (viewerFavorite) toolbar.append(viewerFavorite);
    if (!activeViewer.compare) toolbar.append(title);
    if (activeViewer.items.every(item => isSelectable(item) && !isTextCompositeItem(item))) toolbar.append(viewerSendRef);
    toolbar.append(close);
    viewer.append(toolbar);

    const content = createElement(document, "div", activeViewer.compare ? "hj-gallery__comparison" : "hj-gallery__viewer-content");
    const slots = [];
    for (const item of activeViewer.items) {
      const entry = createElement(document, activeViewer.compare ? "article" : "div", "hj-gallery__viewer-entry");
      const heading = createElement(document, "h3", "hj-gallery__viewer-entry-title");
      if (activeViewer.compare) entry.append(heading);
      const scroll = createElement(document, "div", "hj-gallery__viewer-scroll");
      const frame = createElement(document, "div", "hj-gallery__viewer-frame");
      frame.setAttribute("data-aspect-ratio", "4:3");
      frame.setAttribute("data-scale", activeViewer.scale);
      const image = createElement(document, "img", "hj-gallery__original hj-gallery__original--fit");
      image.setAttribute("data-scale", "fit");
      image.setAttribute("data-state", "idle");
      image.setAttribute("draggable", "false");
      image.alt = itemTitle(item);
      frame.append(image);
      scroll.append(frame);
      installPan(scroll);
      const sizeLabel = createElement(document, "p", "hj-gallery__natural-size", itemDimensions(item) || "正在读取原图像素尺寸");
      sizeLabel.setAttribute("data-gallery-natural-size", "");
      const retry = createButton(document, "重新读取原图", "hj-gallery__button", { "data-gallery-retry": "" });
      retry.hidden = true;
      frame.append(retry);
      const slot = { item, image, frame, sizeLabel, scroll, entry, heading, retry };
      retry.addEventListener("click", () => {
        if (!slot.failed) return;
        viewer.focus?.();
        return updateViewerSlot(slot, token);
      });
      image.addEventListener("error", () => failOriginal(slot, token));
      image.addEventListener("load", () => {
        if (token !== viewerVersion || slot.failed) return;
        slot.loaded = true;
        updateNaturalSize(slot);
        activeViewer.comparison?.refresh();
      });
      const knownSize = pixelSize(item.width, item.height);
      if (knownSize) updateNaturalSize(slot);
      if (!activeViewer.compare) entry.append(scroll);
      entry.append(sizeLabel);
      const meta = [item.projectId, item.date].filter(Boolean).join(" · ");
      if (meta) entry.append(createElement(document, "p", "hj-gallery__meta", meta));
      const details = createElement(document, "details", "hj-gallery__prompt-details");
      appendPrompt(details, item);
      entry.append(details);
      const paletteSection = createElement(document, "div", "hj-gallery__palette");
      paletteSection.setAttribute("data-gallery-palette", "");
      const paletteColors = parsePaletteFromItem(item, data);
      if (paletteColors.length > 0) {
        paletteSection.append(createElement(document, "p", "hj-gallery__meta", "生成色板（仅供人工比对）："));
        const swatchRow = createElement(document, "div", "hj-gallery__palette-swatches");
        for (const hex of paletteColors) {
          const chip = createElement(document, "span", "hj-gallery__palette-chip");
          chip.setAttribute("data-gallery-palette-swatch", hex);
          const colorBox = createElement(document, "span", "hj-gallery__palette-color", " ");
          if (colorBox.style) {
            colorBox.style.display = "inline-block";
            colorBox.style.width = "14px";
            colorBox.style.height = "14px";
            colorBox.style.backgroundColor = hex;
            colorBox.style.marginRight = "4px";
          }
          const copyBtn = createButton(document, hex, "hj-gallery__button hj-gallery__button--quiet hj-gallery__button--compact", { "data-gallery-palette-copy": hex });
          copyBtn.addEventListener("click", () => {
            try { void globalThis.navigator?.clipboard?.writeText?.(hex); } catch {}
          });
          chip.append(colorBox, copyBtn);
          swatchRow.append(chip);
        }
        paletteSection.append(swatchRow);
      } else {
        const emptyPalette = createElement(document, "p", "hj-gallery__meta", "生成色板：无");
        emptyPalette.setAttribute("data-gallery-palette-empty", "true");
        paletteSection.append(emptyPalette);
      }
      entry.append(paletteSection);
      content.append(entry);
      slots.push(slot);
    }
    if (activeViewer.compare) {
      activeViewer.comparison = installGalleryComparison({
        document, content, slots, toolbar: modes,
        button: (label, action) => createButton(document, label, "hj-gallery__button hj-gallery__button--compact", { "data-gallery-compare": action }),
        onPick(item) {
          if (token !== viewerVersion) return;
          closeViewer();
          replaceSelection(item);
          selectionControls?.exportButton.focus?.({ preventScroll: true });
        }
      });
    }
    viewer.append(content);
    host.append(viewer);
    root.append(host);
    viewerHost = host;
    setViewerScale("fit");
    viewer.focus?.();
    return slots;
  }

  function installViewerKeys(viewer) {
    viewerKeyHandler = (event) => {
      const activeElement = document.activeElement;
      if (!activeViewer || (activeElement !== viewer && !viewer.contains?.(activeElement))) return;
      if (event.key === "Tab") {
        const controls = [...viewer.querySelectorAll('button:enabled, summary, [role="slider"]')]
          .filter(el => !el.hidden && el.getClientRects().length);
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (controls.length && (activeElement === edge || (activeElement === viewer && event.shiftKey))) {
          event.preventDefault();
          (event.shiftKey ? controls.at(-1) : controls[0]).focus();
        }
      } else if (event.key === "Escape") {
        event.preventDefault?.();
        closeViewer();
      } else if (!event.altKey && !event.ctrlKey && !event.metaKey && !["INPUT", "TEXTAREA", "SELECT"].includes(activeElement?.tagName)) {
        const lower = typeof event.key === "string" ? event.key.toLowerCase() : "";
        if (lower === "z") {
          event.preventDefault?.();
          setViewerScale(activeViewer.scale === "actual" ? "fit" : "actual");
        } else if (event.key === "1") {
          event.preventDefault?.();
          setViewerScale("actual");
        } else if (event.key === "0") {
          event.preventDefault?.();
          setViewerScale("fit");
        } else if (lower === "b") {
          event.preventDefault?.();
          activeViewer.cycleBackdrop?.();
        } else if (activeViewer.compare) {
          activeViewer.comparison.handleKey(event);
        } else if (event.key === "ArrowLeft") {
          event.preventDefault?.();
          navigateViewer(-1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault?.();
          navigateViewer(1);
        } else if (event.key === "Home") {
          event.preventDefault?.();
          jumpViewer(0);
        } else if (event.key === "End") {
          event.preventDefault?.();
          jumpViewer(activeViewer.sourceItems.length - 1);
        } else if (lower === "x" || (event.key === " " && activeElement?.tagName !== "BUTTON" && activeElement?.tagName !== "SUMMARY")) {
          event.preventDefault?.();
          activeViewer.toggleSelect?.();
        } else if (lower === "f" && activeViewer.favoriteButton && !activeViewer.favoriteButton.disabled) {
          event.preventDefault?.();
          activeViewer.favoriteButton.click();
        }
      } else if (activeViewer.compare) {
        activeViewer.comparison.handleKey(event);
      }
    };
    document.addEventListener?.("keydown", viewerKeyHandler);
  }

  async function openViewer(items, sourceItems = visibleItems(), sourceIndex = 0, compare = false) {
    if (!root || !Array.isArray(items) || !items.length) return;
    const returnFocus = activeViewer?.returnFocus || document.activeElement;
    clearViewer();
    activeViewer = { items, sourceItems, sourceIndex, compare, scale: "fit", returnFocus };
    const token = ++viewerVersion;
    const slots = renderViewer(token);
    const viewer = viewerHost?.querySelector?.("[data-gallery-viewer]");
    if (viewer) installViewerKeys(viewer);
    await Promise.all(slots.map(slot => updateViewerSlot(slot, token)));
  }

  async function openItem(item, sourceItems = visibleItems()) {
    const index = Math.max(0, sourceItems.findIndex((entry) => itemKey(entry) === itemKey(item)));
    return openViewer([item], sourceItems, index, false);
  }

  async function openComparison() {
    const selected = selectedList();
    if (selected.length !== 2) return;
    return openViewer(selected, selected, 0, true);
  }

  function closeViewer() {
    const target = activeViewer?.returnFocus;
    const dirtyReview = Boolean(activeViewer?.dirtyReview);
    clearViewer();
    if (dirtyReview && reviewing) renderCurrent();
    target?.focus?.({ preventScroll: true });
  }

  function jumpViewer(index) {
    if (!activeViewer || activeViewer.compare || activeViewer.sourceItems.length < 2) return;
    const items = activeViewer.sourceItems;
    const bounded = Math.max(0, Math.min(items.length - 1, index));
    if (bounded === activeViewer.sourceIndex) return;
    const dirtyReview = Boolean(activeViewer.dirtyReview);
    openViewer([items[bounded]], items, bounded, false);
    if (dirtyReview && activeViewer) activeViewer.dirtyReview = true;
  }

  function navigateViewer(direction) {
    if (!activeViewer || activeViewer.compare || activeViewer.sourceItems.length < 2) return;
    const items = activeViewer.sourceItems;
    const index = (activeViewer.sourceIndex + direction + items.length) % items.length;
    const dirtyReview = Boolean(activeViewer.dirtyReview);
    openViewer([items[index]], items, index, false);
    if (dirtyReview && activeViewer) activeViewer.dirtyReview = true;
  }

  function paintProgress() {
    if (!exportUi) return;
    const { progress, status, bar, cancel, preview } = exportUi;
    const state = localExportProgress;
    progress.hidden = !state;
    const active = state?.active === true;
    const run = preview.querySelector?.('[data-action="run-export"]');
    if (run) run.disabled = active;
    cancel.hidden = !active;
    if (!state) return;
    status.textContent = progressText(state);
    bar.max = state.totalBytes || state.totalItems || 1;
    bar.value = state.totalBytes ? state.completedBytes || 0 : state.completedItems || 0;
  }

  function showExportError(message) {
    exportUi.error.textContent = message || "导出未完成，请检查选项后重试。";
    exportUi.error.hidden = false;
  }

  function appendExportPlan() {
    const plan = localExportPlan;
    const { preview } = exportUi;
    preview.replaceChildren();
    preview.hidden = !plan;
    if (!plan) return;
    const section = createElement(document, "section", "hj-gallery__export-summary");
    section.setAttribute("data-gallery-export-plan", "");
    section.setAttribute("aria-label", "导出清单预览");
    section.append(createElement(document, "h3", "hj-gallery__section-title", "导出清单预览"));
    const chosen = selectedList();
    const titles = new Map();
    for (const item of chosen) if (!titles.has(item.assetId)) titles.set(item.assetId, itemTitle(item));
    if (titles.size < chosen.length) section.append(createElement(document, "p", "wb-export-warning",
      `合并了 ${chosen.length - titles.size} 个相同素材编号，采用首次勾选的来源。`));
    renderExportFiles(document, section, plan, titles);
    if (plan.valid === true && (plan.itemCount ?? plan.items?.length) > 0) {
      const run = createButton(document, "选择位置并开始导出", "hj-gallery__button hj-gallery__button--primary", { "data-action": "run-export" });
      run.disabled = localExportProgress?.active === true;
      run.addEventListener("click", async () => {
        if (localExportPlan !== plan || run.disabled) return;
        run.disabled = true;
        exportUi.error.hidden = true;
        run.setAttribute("data-state", "loading");
        try {
          const result = requireActionSuccess(await send("run-export", { plan }));
          if (localExportPlan !== plan) return;
          run.setAttribute("data-state", result?.status === "cancelled" ? "cancelled" : "complete");
        } catch (error) {
          if (localExportPlan !== plan) return;
          run.setAttribute("data-state", "error");
          if (!localExportProgress?.error) showExportError(error.message);
        } finally {
          run.disabled = localExportProgress?.active === true;
        }
      });
      section.append(run);
    }
    preview.append(section);
  }

  function mountExport() {
    const settings = createElement(document, "details", "hj-gallery__export-settings");
    settings.open = optionsOpen;
    settings.addEventListener("toggle", () => { if (exportUi?.settings === settings) optionsOpen = settings.open; });
    const controls = createExportControls(document, draft, () => {
      if (localExportPlan || preparing) selectionChanged();
      else exportUi.error.hidden = true;
    });
    settings.append(createElement(document, "summary", "hj-gallery__prompt-title", "导出设置"), controls.fields);
    const preview = createElement(document, "div", "hj-gallery__export-preview");
    const error = createElement(document, "p", "wb-export-warning");
    error.hidden = true;
    error.setAttribute("role", "alert");
    const progress = createElement(document, "div", "hj-gallery__progress");
    const status = createElement(document, "span", "hj-gallery__meta");
    status.setAttribute("role", "status");
    const bar = createElement(document, "progress", "hj-gallery__progress-bar");
    bar.setAttribute("aria-label", "导出进度");
    const cancel = createButton(document, "取消导出", "hj-gallery__button", { "data-action": "cancel-export" });
    cancel.addEventListener("click", () => send("cancel-export", {}));
    progress.append(status, bar, cancel);
    exportUi = { controls, settings, preview, error, progress, status, bar, cancel };
    root.append(settings, error, progress, preview);
  }

  async function prepareExport(button) {
    if (preparing || localExportProgress?.active) return;
    const revision = ++selectionRevision;
    const unique = new Map();
    for (const item of selectedList()) if (!unique.has(item.assetId)) unique.set(item.assetId, { ...item });
    if (!unique.size) return;
    preparing = true;
    button.setAttribute("data-state", "loading");
    exportUi.error.hidden = true;
    localExportPlan = null;
    localExportProgress = null;
    updateSelectionControls();
    appendExportPlan();
    paintProgress();
    try {
      const payload = { assetIds: [...unique.keys()], assets: [...unique.values()], ...exportUi.controls.read() };
      const plan = requireActionSuccess(await send("prepare-export", payload));
      if (revision !== selectionRevision) return;
      if (!plan || typeof plan.valid !== "boolean") throw new Error("无法生成导出清单。");
      localExportPlan = plan;
      button.setAttribute("data-state", "complete");
      appendExportPlan();
      exportUi.preview.scrollIntoView?.({ block: "nearest" });
    } catch (error) {
      if (revision !== selectionRevision) return;
      button.setAttribute("data-state", "error");
      showExportError(error.message);
    } finally {
      if (revision === selectionRevision) {
        preparing = false;
        updateSelectionControls();
      }
    }
  }

  function renderCurrent() {
    destroyRenderedView();
    const version = renderVersion;
    const sources = galleryItems(data);
    let selectionStale = false;
    itemsById.clear();
    for (const item of sources) {
      const id = itemKey(item);
      itemsById.set(id, item);
      if (!selectedIds.has(id)) continue;
      const previous = selectedItems.get(id);
      if (!isSelectable(item) || previous?.assetId !== item.assetId) {
        selectionStale = true;
        selectedIds.delete(id);
        selectedItems.delete(id);
      } else selectedItems.set(id, item);
    }
    if (!selectedIds.size) reviewing = false;
    if (reviewing) {
      reviewOffset = Math.min(reviewOffset, Math.floor((selectedIds.size - 1) / reviewSize) * reviewSize);
      for (const item of selectedItems.values()) itemsById.set(itemKey(item), item);
    }
    root = createElement(document, "section", "hj-gallery");
    root.setAttribute("data-hj-gallery", "");
    root.setAttribute("data-layout", reviewing ? "grid" : layout);
    root.setAttribute("data-reviewing", String(reviewing));
    root.setAttribute("data-filter", filter);
    root.setAttribute("data-thumb-size", thumbSize);

    const header = createElement(document, "header", "hj-gallery__header");
    const filters = createElement(document, "div", "hj-gallery__filters");
    for (const [value, label] of [["all", "全部"], ["results", "项目结果"], ["favorites", "已收藏"]]) {
      const button = createButton(document, label, "hj-gallery__button hj-gallery__button--filter", { "data-gallery-filter": value });
      button.setAttribute("aria-pressed", filter === value ? "true" : "false");
      button.addEventListener("click", () => {
        filter = value;
        renderCurrent();
      });
      filters.append(button);
    }
    const batchSelect = createElement(document, "select", "wb-input hj-gallery__batch-filter");
    batchSelect.setAttribute("data-gallery-batch-filter", "");
    batchSelect.setAttribute("aria-label", "按批次筛选");
    const query = data.galleryQuery || localQuery;
    const batchFilter = query.batchTag || "all";
    const batchTags = availableBatchTags(data);
    if (batchFilter !== "all" && !batchTags.includes(batchFilter)) batchTags.push(batchFilter);
    const allBatchOption = createElement(document, "option", "", "全部批次");
    allBatchOption.value = "all";
    batchSelect.append(allBatchOption);
    for (const tag of batchTags) {
      const opt = createElement(document, "option", "", batchDisplayLabel(tag, data));
      opt.value = tag;
      batchSelect.append(opt);
    }
    batchSelect.value = batchFilter;
    if (reviewing) {
      header.append(createElement(document, "strong", "", "已选清单"),
        createElement(document, "span", "hj-gallery__meta", "按清单顺序导出，支持拖拽卡片或一键排序。同一素材只取首次出现的记录，移除不会删除原图。"));
      const sortBar = createElement(document, "div", "hj-gallery__review-sort");
      sortBar.setAttribute("role", "group");
      sortBar.setAttribute("aria-label", "已选清单快捷排序");
      for (const [mode, label] of [
        ["name", "按名称"],
        ["newest", "按时间最新"],
        ["oldest", "按时间最早"],
        ["reverse", "反转顺序"]
      ]) {
        const btn = createButton(document, label, "hj-gallery__button hj-gallery__button--quiet", { "data-review-sort": mode });
        btn.disabled = selectedIds.size < 2;
        btn.addEventListener("click", () => sortSelectedItems(mode));
        sortBar.append(btn);
      }
      header.append(sortBar);
    } else header.append(filters);

    const layoutControls = createElement(document, "div", "hj-gallery__layout-controls");
    for (const [value, label] of [["masonry", "瀑布流"], ["grid", "网格"], ["list", "列表"]]) {
      const button = createButton(document, label, "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-layout": value });
      button.setAttribute("aria-pressed", layout === value ? "true" : "false");
      button.addEventListener("click", () => {
        layout = value;
        renderCurrent();
      });
      layoutControls.append(button);
    }
    const sizeControls = createElement(document, "div", "hj-gallery__size-controls");
    for (const [value, label] of [["sm", "小"], ["md", "中"], ["lg", "大"]]) {
      const button = createButton(document, label, "hj-gallery__button hj-gallery__button--quiet hj-gallery__button--compact", { "data-gallery-thumb-size": value });
      button.setAttribute("aria-pressed", thumbSize === value ? "true" : "false");
      button.addEventListener("click", () => {
        thumbSize = value;
        renderCurrent();
      });
      sizeControls.append(button);
    }
    layoutControls.append(sizeControls);
    if (!reviewing) header.append(layoutControls);
    root.append(header);
    if (!reviewing) {
      const matches = data.galleryQuery ? sources : filterAssetMetadata(sources, query);
      const count = (page, origin) => data.galleryQuery && Number.isSafeInteger(page?.total)
        ? page.total : matches.filter(item => item.origin === origin).length;
      root.append(createGallerySearch({
        document, query, batchSelect, filter,
        resultCount: count(data.galleryResultPage, "project-result"),
        favoriteCount: count(data.galleryFavoritePage, "favorite"),
        async onSearch(next) {
          if (data.galleryQuery) requireActionSuccess(await send("search-gallery", next));
          else {
            localQuery = next;
            renderCurrent();
          }
        }
      }));
    }

    const unresolvedCount = Number(data.legacyGalleryUnresolvedCount);
    if (Number.isFinite(unresolvedCount) && unresolvedCount > 0) {
      const notice = createElement(document, "p", "hj-gallery__legacy-notice",
        `有 ${Math.floor(unresolvedCount)} 条旧版收藏未能对应到当前结果，已保留`);
      notice.setAttribute("data-gallery-legacy-unresolved", "");
      root.append(notice);
    }

    const actions = createElement(document, "div", "hj-gallery__selection-actions");
    const selectedCount = createElement(document, "span", "hj-gallery__selection-count");
    selectedCount.setAttribute("aria-live", "polite");
    selectedCount.setAttribute("data-gallery-selection-count", "");
    const hiddenCount = createElement(document, "span", "hj-gallery__meta");
    const all = createButton(document, "全选本页", "hj-gallery__button", { "data-action": "select-gallery-page" });
    const invert = createButton(document, "反选本页", "hj-gallery__button", { "data-action": "invert-gallery-page" });
    all.addEventListener("click", () => selectPage(false));
    invert.addEventListener("click", () => selectPage(true));
    const review = createButton(document, reviewing ? "返回画廊" : "查看已选", "hj-gallery__button", { "data-action": "review-gallery-selection" });
    review.setAttribute("aria-pressed", String(reviewing));
    review.addEventListener("click", () => {
      reviewing = !reviewing;
      reviewOffset = 0;
      lastSelectionAnchorId = null;
      renderCurrent();
    });
    const list = visibleItems();
    if (!reviewing) actions.append(all, invert);
    const ready = data.galleryQuery && data.galleryProjectId === data.currentProjectId;
    const resultCount = data.galleryResultPage?.total || 0;
    const favoriteCount = data.galleryFavoritePage?.total || 0;
    const total = (filter === "favorites" ? 0 : resultCount) + (filter === "results" ? 0 : favoriteCount);
    if (ready && !reviewing && total > list.length) {
      const across = createButton(document, "跨页全选", "hj-gallery__button", { "data-action": "select-gallery-matches" });
      across.title = `按已应用的筛选条件追加全部结果，一次最多 ${MATCH_LIMIT} 条记录`;
      across.addEventListener("click", async () => {
        if (root.querySelector(".hj-gallery__search")?.getAttribute("data-unapplied") === "true") {
          return notice("筛选条件已修改，请先点击「搜索」再跨页全选。");
        }
        if (total > MATCH_LIMIT) return notice(`共 ${total} 条记录，一次最多跨页选择 ${MATCH_LIMIT} 条，请缩小筛选范围。`);
        across.disabled = true;
        const current = renderVersion;
        try {
          await collectSelection("collect-gallery-matches", { filter, resultCount, favoriteCount }, true);
        } catch (error) { if (current === renderVersion) notice(error.message); }
        finally { across.disabled = false; }
      });
      actions.append(across);
    }
    const lists = ready && typeof data.galleryProjectId === "string" && data.galleryProjectId.trim() ? createListControls({
      document, projectId: data.galleryProjectId, state: listState, selected: selectedList, send,
      restore: (refs, append) => collectSelection("resolve-gallery-list", { refs }, append)
    }) : null;
    actions.append(review);
    if (lists) actions.append(lists.toggle);
    actions.append(selectedCount, hiddenCount);
    const compare = createButton(document, "对比所选", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "compare-gallery-selection" });
    compare.addEventListener("click", openComparison);
    const sendSelectedRef = createButton(document, "作为参考图发画布", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "send-gallery-selection-to-canvas" });
    sendSelectedRef.addEventListener("click", async () => {
      const chosen = selectedList();
      if (!chosen.length) return;
      sendSelectedRef.disabled = true;
      try {
        requireActionSuccess(await send("send-gallery-to-canvas", { items: chosen }));
      } catch {
        // status handled by host
      } finally {
        updateSelectionControls();
      }
    });
    const exportButton = createButton(document, "预览导出", "hj-gallery__button hj-gallery__button--primary", { "data-action": "prepare-export" });
    exportButton.addEventListener("click", () => prepareExport(exportButton));
    const clear = createButton(document, "清空选择", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "clear-gallery-selection" });
    clear.addEventListener("click", () => replaceSelection(null));
    const page = list.filter(isSelectable);
    all.disabled = invert.disabled = page.length === 0;
    const message = createElement(document, "p", "hj-gallery__notice");
    message.setAttribute("role", "status");
    message.hidden = true;
    selectionControls = { lists, notice: message, actions, review, selectedCount, hiddenCount, page, compare, clear, exportButton, sendSelectedRef };
    const tools = createElement(document, "div", "hj-gallery__selection-tools");
    tools.append(compare, sendSelectedRef, exportButton, clear);
    actions.append(tools);
    root.append(actions);
    if (lists) root.append(lists.panel);
    root.append(message);

    if (selectionStale) selectionChanged();
    mountExport();
    const section = createElement(document, "section", "hj-gallery__collection");
    section.setAttribute("aria-label", reviewing ? "已选清单" : filter === "favorites" ? "已收藏图片" : filter === "results" ? "项目结果" : "项目结果与收藏");
    const grid = createElement(document, "div", "hj-gallery__items");
    grid.setAttribute("data-layout", reviewing ? "grid" : layout);
    grid.setAttribute("data-thumb-size", reviewing ? "md" : thumbSize);
    if (!list.length) {
      const message = Object.keys(query).length ? "没有符合条件的结果，请调整关键词或重置筛选。" : filter === "favorites" ? "还没有收藏图片。" : "当前没有可显示的结果。";
      grid.append(createElement(document, "p", "hj-gallery__empty", message));
    }
    observer = typeof globalThis.IntersectionObserver === "function"
      ? new globalThis.IntersectionObserver((entries = []) => Promise.all(entries.filter((entry) => entry.isIntersecting)
        .map((entry) => {
          observer?.unobserve?.(entry.target);
          const id = entry.target.getAttribute("data-item-id");
          const item = itemsById.get(id);
          return item ? updateThumbnail(entry.target, item, version) : undefined;
        })))
      : null;
    list.forEach((item, index) => grid.append(createCard(item, version, index)));
    section.append(grid);

    if (reviewing) section.append(reviewPages());
    else if (filter !== "favorites") {
      const controls = pageControls("results", data.galleryResultPage);
      if (controls) section.append(controls);
    }
    if (!reviewing && filter !== "results") {
      const controls = pageControls("favorites", data.galleryFavoritePage);
      if (controls) section.append(controls);
    }
    root.append(section);
    container.append(root);
    updateSelectionControls();
    appendExportPlan();
    paintProgress();
  }

  return Object.freeze({
    updateExportProgress(progress) {
      const activeChanged = localExportProgress?.active !== progress?.active;
      localExportProgress = progress;
      paintProgress();
      if (activeChanged) updateSelectionControls();
    },
    render(nextContainer, nextData = {}) {
      if (!nextContainer?.append) throw new TypeError("画廊容器无效。");
      disposed = false;
      container = nextContainer;
      const scopeChanged = data.currentProjectId !== nextData?.currentProjectId
        || data.galleryProjectId !== nextData?.galleryProjectId;
      if (scopeChanged) {
        listState = {};
        thumbnailValues.clear();
        localQuery = {};
        lastSelectionAnchorId = null;
      }
      if (scopeChanged && selectedIds.size) {
        selectedIds.clear();
        selectedItems.clear();
        selectionChanged();
      }
      data = nextData || {};
      // The gallery only owns plans returned to its own preview request.
      if (localExportPlan && data.exportPlan !== localExportPlan) localExportPlan = null;
      localExportProgress = data.exportProgress || null;
      renderCurrent();
      return root;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listState = {};
      selectionRevision += 1;
      preparing = false;
      localQuery = {};
      reviewing = false;
      reviewOffset = 0;
      draft = newExportDraft();
      optionsOpen = false;
      destroyRenderedView();
      thumbnailValues.clear();
      thumbnailRequests.clear();
      selectedIds.clear();
      selectedItems.clear();
      itemsById.clear();
      localExportPlan = null;
      localExportProgress = null;
      container = null;
    }
  });
}
