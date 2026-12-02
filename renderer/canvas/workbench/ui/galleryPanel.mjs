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
  return ["failed", "disabled", "rejected"].includes(result?.status);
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

function itemBatchTags(item) {
  const tags = Array.isArray(item?.tags) ? item.tags : [];
  const batchIds = Array.isArray(item?.batchIds) ? item.batchIds : [];
  const combined = [
    ...tags.map((tag) => String(tag || "").trim()).filter((tag) => tag.startsWith("批次:")),
    ...batchIds.map((id) => String(id || "").trim()).filter(Boolean).map((id) => (id.startsWith("批次:") ? id : `批次:${id}`))
  ];
  return [...new Set(combined)];
}

function availableBatchTags(data) {
  const fromItems = galleryItems(data).flatMap(itemBatchTags);
  const fromBatches = (Array.isArray(data?.recipeBatches) ? data.recipeBatches : [])
    .map((batch) => (typeof batch?.batchRunId === "string" && batch.batchRunId.trim() ? `批次:${batch.batchRunId.trim()}` : ""))
    .filter(Boolean);
  return [...new Set([...fromItems, ...fromBatches])];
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
  let batchFilter = "all";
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
  let localExportPlan = null;
  let localExportProgress = null;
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
    let items = galleryItems(data);
    if (filter === "results") items = items.filter(({ origin }) => origin === "project-result");
    else if (filter === "favorites") items = items.filter(({ origin }) => origin === "favorite");
    if (batchFilter !== "all") {
      items = items.filter((item) => itemBatchTags(item).includes(batchFilter));
    }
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
    root?.remove?.();
    root = null;
  }

  function createObjectUrl(blob, scope = "thumbnail") {
    if (!blob || typeof globalThis.URL?.createObjectURL !== "function") return "";
    const url = globalThis.URL.createObjectURL(blob);
    objectUrls.add(url);
    if (scope === "viewer") viewerObjectUrls.add(url);
    return url;
  }

  function valueFromThumbnailMap(item) {
    const map = data.thumbnailUrls;
    for (const key of [itemKey(item), item.assetId, item.resultId]) {
      if (typeof key !== "string" || !key) continue;
      if (thumbnailValues.has(key)) return thumbnailValues.get(key);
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
    if (!root) return;
    const selected = selectedList();
    const actionsBar = root.querySelector(".hj-gallery__selection-actions");
    if (actionsBar) actionsBar.setAttribute("data-has-selection", selected.length > 0 ? "true" : "false");
    const count = root.querySelector("[data-gallery-selection-count]");
    if (count) count.textContent = `已选 ${selected.length} 项`;
    const compare = root.querySelector('[data-action="compare-gallery-selection"]');
    if (compare) compare.disabled = selected.length !== 2;
    const sendToCanvas = root.querySelector('[data-action="send-gallery-selection-to-canvas"]');
    if (sendToCanvas) sendToCanvas.disabled = selected.length === 0;
    const exportButton = root.querySelector('[data-action="prepare-export"]');
    if (exportButton) exportButton.disabled = selected.length === 0;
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
    localExportPlan = null;
    data = { ...data, exportPlan: null };
    root?.querySelector?.("[data-gallery-export-plan]")?.remove?.();
    void Promise.resolve(send("invalidate-export-plan", {})).catch(() => {});
    card.setAttribute("data-selected", checkbox.checked ? "true" : "false");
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
    controls.append(createElement(document, "span", "hj-gallery__page-count", `显示 ${start}-${end} 项，共 ${page.total} 项`));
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
      thumbnailValues.set(id, value);
      if (typeof item.assetId === "string") thumbnailValues.set(item.assetId, value);
      if (typeof item.resultId === "string") thumbnailValues.set(item.resultId, value);
      applyImageValue(image, value, "thumbnail");
    }).catch(() => {
      if (version === renderVersion && root?.contains?.(image)) image.setAttribute("data-state", "error");
    });
  }

  function createCard(item, version) {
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
        openItem(item, visibleItems());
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
    const rawDate = String(item.date || favoriteSource?.savedAt || "");
    const shortDate = rawDate ? rawDate.slice(0, 10) : "";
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

    const controls = createElement(document, "div", "hj-gallery__card-actions");
    const selectLabel = createElement(document, "label", "hj-gallery__select-label", "选择");
    const checkbox = createElement(document, "input", "hj-gallery__select");
    checkbox.type = "checkbox";
    checkbox.checked = selectedIds.has(id);
    checkbox.disabled = !isSelectable(item);
    checkbox.setAttribute("data-gallery-select", id);
    checkbox.addEventListener("change", () => updateSelection(item, checkbox, card));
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
      if (!pan) return;
      scroll.setAttribute("data-panning", "false");
      if (pan.pointerId !== undefined) scroll.releasePointerCapture?.(pan.pointerId);
      pan = null;
    };
    scroll.setAttribute("data-gallery-viewer-scroll", "");
    scroll.addEventListener("pointerdown", (event) => {
      if (activeViewer?.scale !== "actual" || (event.button !== undefined && event.button !== 0)) return;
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
      if (!pan) return;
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

  function updateViewerSlot(slot, item, token) {
    const id = itemKey(item);
    if (item.type !== "image" || item.missing === true) {
      slot.image.setAttribute("data-state", item.missing ? "missing" : "not-image");
      slot.image.removeAttribute("src");
      slot.frame.append(createElement(document, "span", "hj-gallery__placeholder", item.missing ? "原图缺失" : "此结果没有图片预览"));
      return Promise.resolve();
    }
    slot.image.setAttribute("data-state", "loading");
    return Promise.resolve(send("load-gallery-original", { item })).then((value) => {
      if (token !== viewerVersion || !activeViewer) return;
      if (!value) throw new Error("原图暂不可用。");
      if (!applyImageValue(slot.image, value, "viewer")) throw new Error("原图暂不可用。");
      slot.image.setAttribute("data-gallery-original", id);
      slot.image.setAttribute("data-scale", activeViewer.scale);
      slot.image.className = activeViewer.scale === "actual"
        ? "hj-gallery__original hj-gallery__original--actual"
        : "hj-gallery__original hj-gallery__original--fit";
    }).catch(() => {
      if (token === viewerVersion && activeViewer) slot.image.setAttribute("data-state", "error");
    });
  }

  function renderViewer() {
    if (!root || !activeViewer) return [];
    const host = createElement(document, "div", "hj-gallery__viewer-host");
    const viewer = createElement(document, "section", "hj-gallery__viewer");
    viewer.setAttribute("data-gallery-viewer", "");
    viewer.setAttribute("data-backdrop", viewerBackdrop);
    viewer.setAttribute("role", "dialog");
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
    const backdropGroup = createElement(document, "div", "hj-gallery__backdrop-controls");
    for (const [mode, label] of [["dark", "深底"], ["checker", "棋盘格"], ["light", "浅底"]]) {
      const btn = createButton(document, label, "hj-gallery__button hj-gallery__button--quiet hj-gallery__button--compact", { "data-gallery-backdrop": mode });
      btn.setAttribute("aria-pressed", viewerBackdrop === mode ? "true" : "false");
      btn.addEventListener("click", () => {
        viewerBackdrop = mode;
        viewer.setAttribute("data-backdrop", mode);
        for (const el of backdropGroup.querySelectorAll?.("[data-gallery-backdrop]") || []) {
          el.setAttribute("aria-pressed", el.getAttribute("data-gallery-backdrop") === mode ? "true" : "false");
        }
      });
      backdropGroup.append(btn);
    }
    const title = createElement(document, "strong", "hj-gallery__viewer-title", activeViewer.items.map(itemTitle).join(" / "));
    const viewerSendRef = createButton(document, "发到画布做参考图", "hj-gallery__button hj-gallery__button--primary", { "data-action": "send-gallery-to-canvas" });
    viewerSendRef.addEventListener("click", async () => {
      viewerSendRef.disabled = true;
      try {
        requireActionSuccess(await send("send-gallery-to-canvas", { items: activeViewer.items }));
        closeViewer();
      } catch {
        viewerSendRef.disabled = false;
      }
    });
    const close = createButton(document, "关闭", "hj-gallery__button hj-gallery__button--quiet", { "data-gallery-close": "" });
    close.addEventListener("click", closeViewer);
    toolbar.append(previous, next, fit, actual, backdropGroup, title, viewerSendRef, close);
    viewer.append(toolbar);

    const content = createElement(document, "div", activeViewer.compare ? "hj-gallery__comparison" : "hj-gallery__viewer-content");
    const slots = [];
    for (const item of activeViewer.items) {
      const entry = createElement(document, activeViewer.compare ? "article" : "div", "hj-gallery__viewer-entry");
      if (activeViewer.compare) entry.append(createElement(document, "h3", "hj-gallery__viewer-entry-title", itemTitle(item)));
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
      const slot = { item, image, frame, sizeLabel };
      image.addEventListener("load", () => updateNaturalSize(slot));
      const knownSize = pixelSize(item.width, item.height);
      if (knownSize) updateNaturalSize(slot);
      entry.append(scroll, sizeLabel);
      const meta = [item.type, item.projectId, item.date].filter(Boolean).join(" · ");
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
    viewer.append(content);
    host.append(viewer);
    root.append(host);
    viewerHost = host;
    viewer.focus?.();
    return slots;
  }

  function installViewerKeys(viewer) {
    viewerKeyHandler = (event) => {
      const activeElement = document.activeElement;
      if (!activeViewer || (activeElement !== viewer && !viewer.contains?.(activeElement))) return;
      if (event.key === "Escape") {
        event.preventDefault?.();
        closeViewer();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault?.();
        navigateViewer(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault?.();
        navigateViewer(1);
      }
    };
    document.addEventListener?.("keydown", viewerKeyHandler);
  }

  async function openViewer(items, sourceItems = visibleItems(), sourceIndex = 0, compare = false) {
    if (!root || !Array.isArray(items) || !items.length) return;
    clearViewer();
    activeViewer = { items, sourceItems, sourceIndex, compare, scale: "fit" };
    const token = ++viewerVersion;
    const slots = renderViewer();
    const viewer = viewerHost?.querySelector?.("[data-gallery-viewer]");
    if (viewer) installViewerKeys(viewer);
    await Promise.all(slots.map(({ item, image, frame }) => updateViewerSlot({ item, image, frame }, item, token)));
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
    clearViewer();
  }

  function navigateViewer(direction) {
    if (!activeViewer || activeViewer.sourceItems.length < 2) return;
    const items = activeViewer.sourceItems;
    const index = (activeViewer.sourceIndex + direction + items.length) % items.length;
    openViewer([items[index]], items, index, false);
  }

  function appendExportPlan() {
    if (!root) return;
    const plan = localExportPlan || data.exportPlan;
    const progress = localExportProgress || data.exportProgress;
    if (!plan && !progress) return;
    const section = createElement(document, "section", "hj-gallery__export-summary");
    if (plan) {
      section.setAttribute("data-gallery-export-plan", "");
      section.setAttribute("aria-label", "导出清单预览");
      section.append(createElement(document, "h3", "hj-gallery__section-title", "导出清单预览"));
      section.append(createElement(document, "p", "hj-gallery__meta",
        `${plan.itemCount || plan.items?.length || 0} 个文件 · ${plan.totalBytes || 0} 字节 · 缺失 ${plan.missingCount || 0} 项 · ${plan.mode === "zip" ? "ZIP" : "文件夹"}`));
      for (const error of plan.errors || []) section.append(createElement(document, "p", "hj-gallery__error", error.message || String(error)));
      if (plan.fallbackReason) section.append(createElement(document, "p", "hj-gallery__meta", plan.fallbackReason));
      if (plan.valid === true && progress?.active !== true) {
        const run = createButton(document, "选择位置并开始导出", "hj-gallery__button", { "data-action": "run-export" });
        run.addEventListener("click", async () => {
          run.disabled = true;
          run.setAttribute("data-state", "loading");
          try {
            const result = requireActionSuccess(await send("run-export", { plan }));
            if (result?.status === "cancelled") {
              run.disabled = false;
              run.setAttribute("data-state", "cancelled");
              return;
            }
            localExportProgress = result?.status ? { phase: result.status, active: false } : localExportProgress;
            run.setAttribute("data-state", "complete");
          } catch {
            run.disabled = false;
            run.setAttribute("data-state", "error");
          }
        });
        section.append(run);
      }
    }
    if (progress) {
      section.append(createElement(document, "p", "hj-gallery__meta", `导出：${progress.phase || "处理中"} · ${progress.completedItems || 0}/${progress.totalItems || 0} 项`));
      if (progress.active === true) {
        const cancel = createButton(document, "取消导出", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "cancel-export" });
        cancel.addEventListener("click", () => send("cancel-export", {}));
        section.append(cancel);
      }
    }
    root.append(section);
  }

  async function prepareExport(button) {
    const assets = selectedList().filter((item) => typeof item.assetId === "string" && item.assetId).map((item) => ({ ...item }));
    const payload = {
      assetIds: assets.map(({ assetId }) => assetId),
      assets,
      outputName: "画境成品",
      mode: "directory",
      includePrompts: false,
      missingPolicy: "block"
    };
    button.disabled = true;
    button.setAttribute("data-state", "loading");
    localExportPlan = null;
    data = { ...data, exportPlan: null };
    root.querySelector("[data-gallery-export-plan]")?.remove?.();
    try {
      localExportPlan = requireActionSuccess(await send("prepare-export", payload));
      localExportProgress = null;
      button.disabled = selectedIds.size === 0;
      button.setAttribute("data-state", "complete");
      appendExportPlan();
    } catch {
      button.disabled = selectedIds.size === 0;
      button.setAttribute("data-state", "error");
    }
  }

  function renderCurrent() {
    destroyRenderedView();
    const version = renderVersion;
    root = createElement(document, "section", "hj-gallery");
    root.setAttribute("data-hj-gallery", "");
    root.setAttribute("data-layout", layout);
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
    const batchTags = availableBatchTags(data);
    if (batchFilter !== "all" && !batchTags.includes(batchFilter)) batchFilter = "all";
    const allBatchOption = createElement(document, "option", "", "全部批次");
    allBatchOption.value = "all";
    batchSelect.append(allBatchOption);
    for (const tag of batchTags) {
      const opt = createElement(document, "option", "", batchDisplayLabel(tag, data));
      opt.value = tag;
      batchSelect.append(opt);
    }
    batchSelect.value = batchFilter;
    batchSelect.addEventListener("change", () => {
      batchFilter = batchSelect.value || "all";
      renderCurrent();
    });
    filters.append(batchSelect);
    header.append(filters);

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
    header.append(layoutControls);
    root.append(header);

    const unresolvedCount = Number(data.legacyGalleryUnresolvedCount);
    if (Number.isFinite(unresolvedCount) && unresolvedCount > 0) {
      const notice = createElement(document, "p", "hj-gallery__legacy-notice",
        `有 ${Math.floor(unresolvedCount)} 条旧版收藏未能对应到当前结果，已保留`);
      notice.setAttribute("data-gallery-legacy-unresolved", "");
      root.append(notice);
    }

    const actions = createElement(document, "div", "hj-gallery__selection-actions");
    actions.setAttribute("data-has-selection", selectedList().length > 0 ? "true" : "false");
    const selectedCount = createElement(document, "span", "hj-gallery__selection-count", `已选 ${selectedList().length} 项`);
    selectedCount.setAttribute("data-gallery-selection-count", "");
    actions.append(selectedCount);
    const compare = createButton(document, "对比所选", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "compare-gallery-selection" });
    compare.disabled = selectedList().length !== 2;
    compare.addEventListener("click", openComparison);
    const sendSelectedRef = createButton(document, "作为参考图发画布", "hj-gallery__button hj-gallery__button--quiet", { "data-action": "send-gallery-selection-to-canvas" });
    sendSelectedRef.disabled = selectedList().length === 0;
    sendSelectedRef.addEventListener("click", async () => {
      const chosen = selectedList();
      if (!chosen.length) return;
      sendSelectedRef.disabled = true;
      try {
        requireActionSuccess(await send("send-gallery-to-canvas", { items: chosen }));
      } catch {
        // status handled by host
      } finally {
        sendSelectedRef.disabled = selectedList().length === 0;
      }
    });
    const exportButton = createButton(document, "导出所选", "hj-gallery__button hj-gallery__button--primary", { "data-action": "prepare-export" });
    exportButton.disabled = selectedList().length === 0;
    exportButton.addEventListener("click", () => prepareExport(exportButton));
    actions.append(compare, sendSelectedRef, exportButton);
    root.append(actions);

    const sources = galleryItems(data);
    itemsById.clear();
    for (const item of sources) {
      const id = itemKey(item);
      itemsById.set(id, item);
      if (selectedIds.has(id) && isSelectable(item)) selectedItems.set(id, item);
      else if (selectedIds.has(id)) {
        selectedIds.delete(id);
        selectedItems.delete(id);
      }
    }

    const list = visibleItems();
    const section = createElement(document, "section", "hj-gallery__collection");
    section.setAttribute("aria-label", filter === "favorites" ? "已收藏图片" : filter === "results" ? "项目结果" : "项目结果与收藏");
    const grid = createElement(document, "div", "hj-gallery__items");
    grid.setAttribute("data-layout", layout);
    grid.setAttribute("data-thumb-size", thumbSize);
    if (!list.length) {
      const message = filter === "favorites" ? "还没有收藏图片。" : "当前没有可显示的结果。";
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
    for (const item of list) grid.append(createCard(item, version));
    section.append(grid);

    if (filter !== "favorites") {
      const controls = pageControls("results", data.galleryResultPage);
      if (controls) section.append(controls);
    }
    if (filter !== "results") {
      const controls = pageControls("favorites", data.galleryFavoritePage);
      if (controls) section.append(controls);
    }
    root.append(section);
    container.append(root);
    appendExportPlan();
  }

  return Object.freeze({
    render(nextContainer, nextData = {}) {
      if (!nextContainer?.append) throw new TypeError("画廊容器无效。");
      disposed = false;
      container = nextContainer;
      data = nextData || {};
      localExportPlan = data.exportPlan || null;
      localExportProgress = data.exportProgress || null;
      const map = data.thumbnailUrls;
      if (map instanceof Map) for (const [key, value] of map) thumbnailValues.set(key, value);
      else if (map && typeof map === "object") for (const [key, value] of Object.entries(map)) thumbnailValues.set(key, value);
      renderCurrent();
      return root;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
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
