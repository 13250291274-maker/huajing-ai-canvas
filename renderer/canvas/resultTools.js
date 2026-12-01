/**
 * 杰视帮画布｜结果工作台
 * 对选中的结果节点提供对比、复制和继续对话，不改变原有结果数据。
 * v1.5.0：新增全屏结果画廊（总览全部完成结果：大图翻阅 / 空格收藏 / 批量下载）。
 * Esc 关闭优先级：画廊大图 > 画廊总览。
 */
(() => {
  "use strict";

  const STAR_KEY = "jsbGalleryStars";
  const RESULT_IMAGE_SELECTORS = ".task-card__result img, .task-result img, [data-result-image] img, .media-node__preview img";
  let toolbar;
  let toolbarResults = [];
  let gallery;
  let galleryGrid;
  let galleryStage;
  let galleryFooter;
  let galleryCountLabel;
  let galleryStarButton;
  let galleryNavPrev;
  let galleryNavNext;
  let galleryOpenButton;
  let galleryItems = [];
  let galleryIndex = -1; // -1 = 网格总览；>=0 = 大图模式
  let scanQueued = false;

  // P0 图片治理：画廊只解码接近视口的图片，并在超出上限时释放最远的已解码图片。
  const GALLERY_MAX_LOADED = 48;
  const GALLERY_THUMB_WIDTH = 192;
  const GALLERY_THUMB_HEIGHT = 240;
  const GALLERY_DOWNLOAD_CONCURRENCY = 3;
  let galleryObserver = null;

  function attachGalleryImage(image) {
    if (image.src) return;
    const src = image.dataset.jsbSrc;
    if (src) image.src = src;
  }

  function releaseGalleryImage(image) {
    if (image.src) image.removeAttribute("src");
  }

  /** 已解码图片超过上限时，按「离网格中心最远」优先释放，控制内存峰值。 */
  function trimGalleryImages() {
    if (!galleryGrid) return;
    const images = [...galleryGrid.querySelectorAll("img")].filter((image) => image.src);
    if (images.length <= GALLERY_MAX_LOADED) return;
    const rect = galleryGrid.getBoundingClientRect ? galleryGrid.getBoundingClientRect() : null;
    const center = rect ? rect.top + rect.height / 2 : 0;
    const distanceOf = (image) => {
      if (!rect) return 0;
      const box = image.getBoundingClientRect ? image.getBoundingClientRect() : null;
      return box ? Math.abs(box.top - center) : 0;
    };
    images
      .map((image) => ({ image, distance: distanceOf(image) }))
      .sort((a, b) => b.distance - a.distance)
      .slice(0, images.length - GALLERY_MAX_LOADED)
      .forEach(({ image }) => releaseGalleryImage(image));
  }

  function ensureGalleryObserver() {
    if (galleryObserver || typeof IntersectionObserver !== "function") return galleryObserver;
    galleryObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const image = entry.target.querySelector?.("img");
        if (image) attachGalleryImage(image);
      }
      trimGalleryImages();
    }, { root: galleryGrid || null, rootMargin: "300px 0px" });
    return galleryObserver;
  }

  function resetGalleryObserver() {
    if (galleryObserver) {
      galleryObserver.disconnect();
      galleryObserver = null; // root 会随 DOM 重建，下一轮重新创建
    }
  }

  function selectedResults() {
    return [...document.querySelectorAll(".react-flow__node.selected .result-node")];
  }

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function notify(message, type = "info") {
    globalThis.__jsbToast?.(message, { type, duration: 2600 });
  }

  function openCompare(results) {
    const sourceNodeIds = results.slice(0, 2).map((result) => {
      const wrapper = result.closest(".react-flow__node");
      return wrapper?.getAttribute("data-id") || wrapper?.getAttribute("data-nodeid") || "";
    }).filter(Boolean);
    if (sourceNodeIds.length < 2) {
      notify("请选择两张已加载的结果图片再对比", "warning");
      return;
    }
    globalThis.dispatchEvent(new CustomEvent("jsb:create-image-compare", {
      detail: { sourceNodeIds }
    }));
    notify("已在画布创建图像对比节点", "success");
  }

  function copySelected(results) {
    const buttons = results.flatMap((result) => [...result.querySelectorAll('button[aria-label^="复制"]')]);
    if (!buttons.length) {
      notify("选中的结果没有可复制的图片", "warning");
      return;
    }
    buttons.forEach((button) => button.click());
    notify(`已提交 ${buttons.length} 个结果复制操作`, "success");
  }

  function continueSelected(results) {
    const button = results[0]?.querySelector("button.result-continue-button");
    if (!button) {
      notify("该结果没有可继续的原对话", "warning");
      return;
    }
    button.click();
  }

  // ---------- v1.5.0 结果画廊 ----------

  function readStars() {
    try {
      const raw = globalThis.localStorage?.getItem(STAR_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(list) ? list : []);
    } catch {
      return new Set();
    }
  }

  function writeStars(stars) {
    try {
      globalThis.localStorage?.setItem(STAR_KEY, JSON.stringify([...stars].slice(-500)));
    } catch {
      // 隐私模式下无法持久化时仍允许本次收藏。
    }
  }

  function collectGalleryItems() {
    const items = [];
    const seen = new Set();
    const completedCards = [...document.querySelectorAll(".task-card")].filter((card) => {
      const status = card.querySelector(".task-status")?.getAttribute("data-status");
      return !status || status === "completed";
    });
    [...completedCards, ...document.querySelectorAll(".result-node")].forEach((node) => {
      const image = node.querySelector(RESULT_IMAGE_SELECTORS);
      const src = image?.currentSrc || image?.src;
      if (!src || seen.has(src)) return;
      seen.add(src);
      items.push({ src, alt: image.alt || "" });
    });
    return items;
  }

  function ensureGallery() {
    if (gallery?.isConnected) return;
    gallery = make("section", "jsb-gallery");
    gallery.hidden = true;
    gallery.setAttribute("role", "dialog");
    gallery.setAttribute("aria-modal", "true");
    gallery.setAttribute("aria-label", "结果画廊");

    const panel = make("div", "jsb-gallery__panel");
    const header = make("header", "jsb-gallery__header");
    header.append(make("strong", "jsb-gallery__title", "结果画廊"));
    galleryCountLabel = make("span", "jsb-gallery__count", "");
    const spacer = make("span", "jsb-gallery__spacer");
    const download = make("button", "jsb-gallery__button", "⬇ 下载收藏");
    download.type = "button";
    download.addEventListener("click", downloadStarred);
    galleryStarButton = make("button", "jsb-gallery__button", "☆ 收藏本图");
    galleryStarButton.type = "button";
    galleryStarButton.hidden = true;
    galleryStarButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      toggleStarAt(galleryIndex);
    });
    const close = make("button", "jsb-gallery__button jsb-gallery__close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭画廊");
    close.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeGallery();
    });
    header.append(galleryCountLabel, spacer, download, galleryStarButton, close);

    galleryGrid = make("div", "jsb-gallery__grid");
    galleryStage = make("div", "jsb-gallery__stage");
    galleryStage.hidden = true;
    galleryNavPrev = make("button", "jsb-gallery__nav jsb-gallery__nav--prev", "‹");
    galleryNavPrev.type = "button";
    galleryNavPrev.setAttribute("aria-label", "上一张");
    galleryNavPrev.addEventListener("click", () => stepGallery(-1));
    galleryNavNext = make("button", "jsb-gallery__nav jsb-gallery__nav--next", "›");
    galleryNavNext.type = "button";
    galleryNavNext.setAttribute("aria-label", "下一张");
    galleryNavNext.addEventListener("click", () => stepGallery(1));
    galleryStage.append(galleryNavPrev, galleryNavNext);

    galleryFooter = make("footer", "jsb-gallery__footer", "← → 翻阅 · 空格 收藏 · Esc 关闭");
    panel.append(header, galleryGrid, galleryStage, galleryFooter);
    gallery.append(panel);
    document.body?.append(gallery);
  }

  function renderGallery() {
    const stars = readStars();
    const starCount = galleryItems.filter((item) => stars.has(item.src)).length;
    galleryCountLabel.textContent = `共 ${galleryItems.length} 张 · 收藏 ${starCount} 张`;
    if (galleryIndex < 0) {
      galleryStarButton.hidden = true;
      galleryGrid.hidden = false;
      galleryStage.hidden = true;
      galleryGrid.replaceChildren();
      resetGalleryObserver();
      if (!galleryItems.length) {
        galleryGrid.append(make("div", "jsb-gallery__empty", "画布上还没有完成的结果，先去跑几个任务吧"));
        return;
      }
      // 数量在上限内时直接加载（浏览器的 loading=lazy 已足够）；超出才启用观察器按需解码 + 回收。
      const observer = galleryItems.length > GALLERY_MAX_LOADED ? ensureGalleryObserver() : null;
      galleryItems.forEach((item, index) => {
        const figure = make("figure", "jsb-gallery__item");
        const image = document.createElement("img");
        image.loading = "lazy";
        image.decoding = "async";
        // 固定宽高占位：图片未解码时按 4:5 预留空间，避免逐张加载引发重排。
        image.width = GALLERY_THUMB_WIDTH;
        image.height = GALLERY_THUMB_HEIGHT;
        image.dataset.jsbSrc = item.src;
        image.alt = item.alt || `结果 ${index + 1}`;
        const star = make("button", "jsb-gallery__star", stars.has(item.src) ? "★" : "☆");
        star.type = "button";
        star.setAttribute("aria-label", stars.has(item.src) ? "取消收藏" : "收藏");
        star.setAttribute("aria-pressed", stars.has(item.src) ? "true" : "false");
        star.addEventListener("click", (event) => {
          event.stopPropagation();
          toggleStarAt(index);
        });
        const caption = make("figcaption", "jsb-gallery__caption", item.alt || `结果 ${index + 1}`);
        figure.append(image, star, caption);
        figure.addEventListener("click", () => {
          galleryIndex = index;
          renderGallery();
        });
        galleryGrid.append(figure);
        if (observer) observer.observe(figure);
        else attachGalleryImage(image); // 无 IntersectionObserver 时退化为直接加载
      });
      galleryFooter.textContent = "点击图片进入大图 · ← → 翻阅 · 空格 收藏 · Esc 关闭";
      return;
    }

    const item = galleryItems[galleryIndex];
    if (!item) {
      galleryIndex = -1;
      renderGallery();
      return;
    }
    galleryStarButton.hidden = false;
    galleryGrid.hidden = true;
    galleryStage.hidden = false;
    galleryStage.querySelectorAll("img").forEach((image) => image.remove());
    const image = document.createElement("img");
    image.decoding = "async";
    image.src = item.src;
    image.alt = item.alt || `结果 ${galleryIndex + 1}`;
    galleryStage.append(image);
    galleryStarButton.textContent = stars.has(item.src) ? "★ 已收藏" : "☆ 收藏";
    galleryStarButton.setAttribute("aria-pressed", stars.has(item.src) ? "true" : "false");
    galleryNavPrev.disabled = galleryIndex <= 0;
    galleryNavNext.disabled = galleryIndex >= galleryItems.length - 1;
    galleryFooter.textContent = `${galleryIndex + 1} / ${galleryItems.length} · ${item.alt || "未命名结果"} · ← → 翻阅 · 空格 收藏 · Esc 返回总览`;
  }

  function toggleStarAt(index) {
    const item = galleryItems[index];
    if (!item) return;
    const stars = readStars();
    if (stars.has(item.src)) stars.delete(item.src);
    else stars.add(item.src);
    writeStars(stars);
    renderGallery();
    notify(stars.has(item.src) ? "已收藏当前图片" : "已取消收藏", "success");
  }

  function stepGallery(delta) {
    if (galleryIndex < 0) return;
    const next = galleryIndex + delta;
    if (next < 0 || next >= galleryItems.length) return;
    galleryIndex = next;
    renderGallery();
  }

  function downloadStarred() {
    const stars = readStars();
    const targets = galleryItems.filter((item) => stars.has(item.src));
    if (!targets.length) {
      notify("还没有收藏任何图片，先按空格收藏几张", "warning");
      return;
    }
    const extensionDownloads = globalThis.chrome?.downloads?.download;
    if (typeof extensionDownloads === "function") {
      const downloadOne = (item, index) => new Promise((resolve) => {
        let settled = false;
        const settle = (failed) => {
          if (settled) return;
          settled = true;
          resolve(!failed);
        };
        try {
          const result = extensionDownloads.call(globalThis.chrome.downloads, {
            url: item.src,
            filename: `GPT节点画布/jsb-gallery-${String(index + 1).padStart(2, "0")}.png`,
            saveAs: false
          }, () => settle(Boolean(globalThis.chrome.runtime?.lastError)));
          if (result?.then) result.then(() => settle(false), () => settle(true));
        } catch {
          settle(true);
        }
      });
      let nextIndex = 0;
      const worker = async () => {
        while (nextIndex < targets.length) {
          const index = nextIndex++;
          const succeeded = await downloadOne(targets[index], index);
          if (succeeded) completed += 1;
          else failed += 1;
        }
      };
      let completed = 0;
      let failed = 0;
      return Promise.all(Array.from({ length: Math.min(GALLERY_DOWNLOAD_CONCURRENCY, targets.length) }, worker))
        .then(() => notify(failed ? `已提交 ${completed} 张，${failed} 张下载失败` : `已开始下载 ${completed} 张收藏`, failed ? "warning" : "success"));
    }
    targets.forEach((item, index) => {
      const anchor = document.createElement("a");
      anchor.href = item.src;
      anchor.download = `jsb-gallery-${String(index + 1).padStart(2, "0")}.png`;
      anchor.rel = "noopener";
      anchor.click();
    });
    notify(`已开始下载 ${targets.length} 张收藏`, "success");
  }

  function openLegacyGallery() {
    ensureGallery();
    galleryItems = collectGalleryItems();
    galleryIndex = -1;
    gallery.hidden = false;
    renderGallery();
  }

  function openGallery() {
    const workbench = globalThis.__jsbCanvasWorkbenchUI;
    if (workbench?.isNewGalleryEnabled?.()) {
      if (isGalleryOpen()) closeGallery();
      workbench.open();
      workbench.navigate("gallery");
      return;
    }
    openLegacyGallery();
  }

  globalThis.__jsbOpenLegacyGallery = openLegacyGallery;

  function closeGallery() {
    if (gallery) {
      gallery.hidden = true;
      galleryIndex = -1;
      // 关闭画廊即释放全部解码中的缩略图与大图，避免长期占用内存。
      resetGalleryObserver();
      gallery.querySelectorAll?.("img").forEach(releaseGalleryImage);
      galleryOpenButton?.focus({ preventScroll: true });
    }
  }

  function isGalleryOpen() {
    return Boolean(gallery && !gallery.hidden);
  }

  function ensureGalleryButton() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions || document.getElementById("jsb-gallery-open")) return;
    const button = make("button", "topbar-tool-button", "🖼 画廊");
    galleryOpenButton = button;
    button.id = "jsb-gallery-open";
    button.type = "button";
    button.title = "总览全部完成结果（← → 翻阅，空格收藏）";
    button.setAttribute("aria-label", "打开结果画廊");
    button.addEventListener("click", openGallery);
    actions.append(button);
  }

  function ensureToolbar() {
    if (!toolbar?.isConnected) {
      toolbar = make("div", "jsb-result-toolbar");
      toolbar.setAttribute("role", "toolbar");
      toolbar.setAttribute("aria-label", "结果工具");
      // 工具条自身是本模块产出，标记静态后可避免"写入 -> 重扫 -> 再写入"的自激循环。
      globalThis.__jsbDomScheduler?.markStatic?.(toolbar);
      document.body?.append(toolbar);
    }
    const results = selectedResults();
    toolbar.hidden = results.length === 0;
    if (!results.length) {
      ensureGalleryButton();
      return;
    }
    if (toolbar.childElementCount && results.length === toolbarResults.length
      && results.every((node, index) => node === toolbarResults[index])) return;
    toolbarResults = results;
    toolbar.replaceChildren();
    toolbar.append(make("span", "jsb-result-toolbar__title", `已选 ${results.length} 个结果`));
    const compare = make("button", "jsb-result-toolbar__button", "对比");
    compare.type = "button";
    compare.disabled = results.length < 2;
    compare.addEventListener("click", () => openCompare(results));
    const copy = make("button", "jsb-result-toolbar__button", "复制");
    copy.type = "button";
    copy.addEventListener("click", () => copySelected(results));
    const continueButton = make("button", "jsb-result-toolbar__button", "继续对话");
    continueButton.type = "button";
    continueButton.addEventListener("click", () => continueSelected(results));
    toolbar.append(compare, copy, continueButton);
    ensureGalleryButton();
  }

  function scheduleScan() {
    if (scanQueued || document.hidden) return;
    scanQueued = true;
    window.setTimeout(() => {
      scanQueued = false;
      ensureToolbar();
    }, 0);
  }

  function init() {
    ensureToolbar();
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("resultTools", ensureToolbar, { selectors: [".react-flow__node--selected", ".task-card"] });
    } else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    }
    document.addEventListener("visibilitychange", scheduleScan);
    document.addEventListener("keydown", (event) => {
      // Esc 优先级：画廊大图 > 画廊总览。
      if (!isGalleryOpen()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (galleryIndex >= 0) {
          galleryIndex = -1;
          renderGallery();
        } else closeGallery();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepGallery(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepGallery(-1);
      } else if (event.key === " " || event.code === "Space") {
        event.preventDefault();
        toggleStarAt(galleryIndex);
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
