(function installZipExport(global) {
  "use strict";

  const RESULT_IMAGE_SELECTORS = [
    ".task-card__result img",
    ".task-result img",
    "[data-result-image] img",
    ".react-flow__node .result-node .media-node__preview img"
  ].join(", ");
  const PREFS_KEY = "jsbZipExportPrefs";
  const FETCH_CONCURRENCY = 8;
  const MAX_FETCH_RETRIES = 1;
  const RETRY_DELAY_MS = 220;

  let button;
  let dialog;
  let exporting = false;
  let cancelRequested = false;
  let scanQueued = false;

  function toast(message, type = "info") {
    global.__jsbToast?.(message, { type, duration: 3600 });
  }

  function textFrom(element) {
    return element?.textContent?.replace(/\s+/g, " ").trim() || "";
  }

  function currentProjectName() {
    const select = global.document?.querySelector?.(".project-picker select");
    if (!select) return "";
    const option = select.selectedOptions?.[0] || select.options?.[select.selectedIndex];
    return textFrom(option);
  }

  function loadPrefs() {
    const defaults = {
      namingTemplate: "summary",
      orientation: "all",
      minShortSide: 0,
      includeManifest: true
    };
    try {
      const raw = global.localStorage?.getItem(PREFS_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        namingTemplate: typeof parsed?.namingTemplate === "string" ? parsed.namingTemplate : defaults.namingTemplate,
        orientation: typeof parsed?.orientation === "string" ? parsed.orientation : defaults.orientation,
        minShortSide: Math.max(0, Math.trunc(Number(parsed?.minShortSide) || 0)),
        includeManifest: typeof parsed?.includeManifest === "boolean" ? parsed.includeManifest : defaults.includeManifest
      };
    } catch {
      return defaults;
    }
  }

  function savePrefs(prefs) {
    try {
      global.localStorage?.setItem(PREFS_KEY, JSON.stringify({
        namingTemplate: prefs.namingTemplate,
        orientation: prefs.orientation,
        minShortSide: prefs.minShortSide,
        includeManifest: Boolean(prefs.includeManifest)
      }));
    } catch {
      // ignore storage quota errors
    }
  }

  function readDimensions(image, node) {
    const known = global.__jsbV1Upgrade?.readImageDimensions?.(image);
    if (known) return known;
    return {
      width: Math.round(Number(image.naturalWidth) || Number(image.width) || Number(node?.getBoundingClientRect?.().width) || 0),
      height: Math.round(Number(image.naturalHeight) || Number(image.height) || Number(node?.getBoundingClientRect?.().height) || 0)
    };
  }

  function collectResultEntries(options) {
    const selectedNodes = new Set([...global.document.querySelectorAll(".react-flow__node.selected")]);
    const allImages = [...global.document.querySelectorAll(RESULT_IMAGE_SELECTORS)];
    const selectedImages = allImages.filter((image) => selectedNodes.has(image.closest(".react-flow__node")));
    const requested = typeof options === "boolean" ? options : options?.selectedOnly;
    // [FIX] 用户显式要求「只导出选中项」但选中项里没有图片时，
    // 旧逻辑会让 selectedOnly 回落为 false，反而把整张画布都导出去。
    // 这里拆开「是否要求」与「结果是否为空」两件事。
    const wantsSelectedOnly = requested === undefined ? selectedNodes.size > 0 : requested === true;
    const selectedOnly = wantsSelectedOnly && selectedImages.length > 0;
    if (button) button.title = selectedOnly ? "打包下载选中的结果图（可配置命名与清单）" : "将画布结果图打包下载为 ZIP（可筛选与附带清单）";
    const seen = new Set();
    const sourceImages = requested === true
      ? selectedImages
      : (requested === false ? allImages : (selectedOnly ? selectedImages : allImages));
    return sourceImages.filter((image) => {
      if (seen.has(image)) return false;
      seen.add(image);
      return Boolean(image.currentSrc || image.src);
    }).map((image, index) => {
      const node = image.closest(".react-flow__node");
      const card = image.closest(".task-card") || node?.querySelector(".task-card");
      const promptElement = card?.querySelector(".task-prompt");
      const connectedText = [...(card?.querySelectorAll(".text-input-preview span") || [])].map(textFrom).filter(Boolean).join(" ");
      const title = textFrom(card?.querySelector(".task-title"))
        || textFrom(node?.querySelector(".media-node__label > span"))
        || image.alt
        || "结果图";
      const prompt = promptElement?.value || textFrom(promptElement) || connectedText || title;
      const dimensions = readDimensions(image, node);
      return {
        image,
        src: image.currentSrc || image.src,
        title,
        prompt,
        width: dimensions.width,
        height: dimensions.height,
        index
      };
    });
  }

  function delay(ms) {
    return new Promise((resolve) => global.setTimeout(resolve, ms));
  }

  async function fetchEntryWithRetry(entry, retries = MAX_FETCH_RETRIES) {
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (cancelRequested) throw new Error("已取消打包");
      try {
        const response = await global.fetch(entry.src);
        if (response && response.ok === false) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (!blob?.size) throw new Error("图片内容为空");
        return {
          ...entry,
          bytes: new Uint8Array(await blob.arrayBuffer()),
          mimeType: blob.type || "image/png",
          retried: attempt > 0
        };
      } catch (error) {
        lastError = error;
        if (attempt < retries && !cancelRequested) {
          await delay(RETRY_DELAY_MS * (attempt + 1));
        }
      }
    }
    throw lastError || new Error("图片读取失败");
  }

  async function fetchEntries(entries, onProgress) {
    const results = new Array(entries.length).fill(null);
    let completed = 0;
    let skipped = 0;
    let retried = 0;
    let cursor = 0;

    async function worker() {
      while (cursor < entries.length && !cancelRequested) {
        const idx = cursor;
        cursor += 1;
        try {
          const item = await fetchEntryWithRetry(entries[idx]);
          results[idx] = item;
          if (item.retried) retried += 1;
        } catch {
          if (!cancelRequested) skipped += 1;
        } finally {
          if (!cancelRequested) {
            completed += 1;
            onProgress?.({ completed, total: entries.length, skipped, retried });
          }
        }
      }
    }

    const workers = Array.from({ length: Math.min(FETCH_CONCURRENCY, Math.max(1, entries.length)) }, () => worker());
    await Promise.all(workers);
    return {
      successful: results.filter(Boolean),
      skipped,
      retried,
      cancelled: cancelRequested
    };
  }

  function extensionFor(entry) {
    const mime = String(entry.mimeType || "").toLowerCase();
    const byMime = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
      "image/avif": "avif",
      "image/bmp": "bmp",
      "image/svg+xml": "svg"
    }[mime];
    if (byMime) return byMime;
    return entry.src.match(/\.(png|jpe?g|webp|gif|avif|bmp|svg)(?:[?#]|$)/i)?.[1].toLowerCase() || "png";
  }

  function timestamp() {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  }

  function triggerDownload(url, filename) {
    const download = global.chrome?.downloads?.download;
    if (typeof download === "function") {
      return new Promise((resolve, reject) => {
        let settled = false;
        const settle = (handler) => (value) => {
          if (settled) return;
          settled = true;
          handler(value);
        };
        const resolveOnce = settle(resolve);
        const rejectOnce = settle(reject);
        try {
          const result = download.call(global.chrome.downloads, { url, filename, saveAs: false }, (id) => {
            const runtimeError = global.chrome?.runtime?.lastError;
            if (runtimeError) rejectOnce(new Error(runtimeError.message));
            else resolveOnce(id);
          });
          if (result?.then) result.then(resolveOnce, rejectOnce);
        } catch (error) {
          rejectOnce(error);
        }
      });
    }
    const anchor = global.document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    return Promise.resolve();
  }

  async function exportAll(options = {}) {
    if (exporting) return;
    exporting = true;
    cancelRequested = false;
    const originalText = button?.textContent || "⬇ 打包下载";
    if (button) {
      button.disabled = true;
      button.textContent = "打包中…";
    }
    const onProgress = typeof options?.onProgress === "function" ? options.onProgress : null;
    try {
      const policy = global.__jsbZipExportPolicy;
      if (!policy?.buildEntryNames || !policy?.buildZip) throw new Error("ZIP 打包策略不可用");

      const rawEntries = collectResultEntries(options.selectedOnly);
      if (!rawEntries.length) {
        const selectedCount = global.document.querySelectorAll(".react-flow__node.selected").length;
        toast(selectedCount ? "选中的节点里没有可下载的结果图" : "画布里还没有可下载的结果图", "warning");
        return;
      }

      const filtered = typeof policy.filterResultEntries === "function"
        ? policy.filterResultEntries(rawEntries, {
          orientation: options.orientation || "all",
          minShortSide: options.minShortSide || 0
        })
        : { matched: rawEntries, excludedCount: 0 };

      const targetEntries = filtered.matched;
      if (!targetEntries.length) {
        toast("当前筛选条件下没有符合要求的结果图，请放宽方向或分辨率限制", "warning");
        return;
      }

      onProgress?.({ phase: "fetching", completed: 0, total: targetEntries.length, skipped: 0, retried: 0 });
      const { successful, skipped, retried, cancelled } = await fetchEntries(targetEntries, (progress) => {
        if (button) button.textContent = `打包 ${progress.completed}/${progress.total}`;
        onProgress?.({ phase: "fetching", ...progress });
      });

      if (cancelled) {
        toast("已取消 ZIP 打包下载", "info");
        return;
      }
      if (!successful.length) {
        toast(`0 张成功 / ${skipped} 张跳过`, "warning");
        return;
      }

      onProgress?.({ phase: "packing", completed: successful.length, total: targetEntries.length, skipped, retried });
      const projectName = options.projectName !== undefined ? options.projectName : currentProjectName();
      const namingTemplate = options.namingTemplate || "summary";
      const names = policy.buildEntryNames(successful, {
        namingTemplate,
        projectName
      });
      const files = successful.map((entry, index) => ({
        name: `${names[index]}.${extensionFor(entry)}`,
        bytes: entry.bytes
      }));

      if (options.includeManifest && typeof policy.buildManifestCsv === "function") {
        const csvText = policy.buildManifestCsv(successful.map((entry, index) => ({
          fileName: files[index].name,
          title: entry.title,
          width: entry.width,
          height: entry.height,
          prompt: entry.prompt
        })));
        files.push({
          name: "manifest.csv",
          bytes: new TextEncoder().encode(csvText)
        });
      }

      const bytes = policy.buildZip(files);
      const zipFilename = typeof policy.buildZipFilename === "function"
        ? policy.buildZipFilename({
          projectName,
          selectedOnly: Boolean(options.selectedOnly),
          count: successful.length,
          timestamp: timestamp()
        })
        : `画境结果-${timestamp()}.zip`;

      // [TRI] 登记到媒体管线，便于统一回收；管线不可用时行为与原来完全一致。
      const rawUrl = global.URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const url = global.__jsbMediaPipeline?.trackObjectUrl?.(rawUrl, "zip-export") || rawUrl;
      try {
        await triggerDownload(url, zipFilename);
      } finally {
        if (!global.__jsbMediaPipeline?.releaseObjectUrl?.(url)) global.URL.revokeObjectURL(url);
      }

      const summaryParts = [`${successful.length} 张打包完成`];
      if (options.includeManifest) summaryParts.push("含 manifest.csv");
      if (retried) summaryParts.push(`重试成功 ${retried} 张`);
      if (skipped) summaryParts.push(`跳过 ${skipped} 张`);
      toast(summaryParts.join(" · "), skipped ? "warning" : "success");
      onProgress?.({ phase: "done", completed: successful.length, total: targetEntries.length, skipped, retried, zipFilename });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
      onProgress?.({ phase: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      exporting = false;
      cancelRequested = false;
      if (button) {
        button.disabled = false;
        button.textContent = originalText;
      }
    }
  }

  function make(tag, className, text) {
    const el = global.document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function closeDialog() {
    if (!dialog) return;
    if (exporting) {
      cancelRequested = true;
      return;
    }
    const esc = dialog.__jsbZipEscHandler;
    if (esc) global.document.removeEventListener("keydown", esc, true);
    if (dialog.isConnected) dialog.remove();
    dialog = null;
  }

  function openDialog() {
    if (dialog?.isConnected) {
      closeDialog();
      return;
    }
    const policy = global.__jsbZipExportPolicy;
    const allEntries = collectResultEntries(false);
    const selectedEntries = collectResultEntries(true);
    if (!allEntries.length) {
      toast("画布里还没有可下载的结果图", "warning");
      return;
    }

    const prefs = loadPrefs();
    const projectName = currentProjectName();
    const state = {
      selectedOnly: selectedEntries.length > 0,
      orientation: prefs.orientation,
      minShortSide: prefs.minShortSide,
      namingTemplate: prefs.namingTemplate,
      includeManifest: prefs.includeManifest
    };

    const backdrop = make("div", "jsb-zip-dialog");
    backdrop.id = "jsb-zip-export-dialog";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "画布结果打包下载");

    const card = make("section", "jsb-zip-dialog__card");
    const header = make("header", "jsb-zip-dialog__header");
    const titleWrap = make("div", "jsb-zip-dialog__heading");
    titleWrap.append(
      make("strong", "jsb-zip-dialog__title", "打包下载画布结果（ZIP）"),
      make("span", "jsb-zip-dialog__sub", projectName ? `当前项目：${projectName}` : "支持画幅/分辨率筛选、命名模板与交付清单")
    );
    const closeBtn = make("button", "jsb-zip-dialog__close", "×");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭打包下载窗口");
    closeBtn.addEventListener("click", closeDialog);
    header.append(titleWrap, closeBtn);

    const grid = make("div", "jsb-zip-dialog__grid");

    // Scope
    const scopeLabel = make("label", "jsb-zip-dialog__field");
    scopeLabel.append(make("span", "jsb-zip-dialog__label", "导出范围"));
    const scopeSelect = make("select", "jsb-zip-dialog__select");
    scopeSelect.dataset.jsbZipField = "scope";
    const optAll = make("option", "", `全部结果图（${allEntries.length} 张）`);
    optAll.value = "all";
    const optSel = make("option", "", `仅当前选中（${selectedEntries.length} 张）`);
    optSel.value = "selected";
    optSel.disabled = selectedEntries.length === 0;
    scopeSelect.append(optAll, optSel);
    scopeSelect.value = state.selectedOnly ? "selected" : "all";
    scopeLabel.append(scopeSelect);

    // Orientation
    const orientLabel = make("label", "jsb-zip-dialog__field");
    orientLabel.append(make("span", "jsb-zip-dialog__label", "画幅方向"));
    const orientSelect = make("select", "jsb-zip-dialog__select");
    orientSelect.dataset.jsbZipField = "orientation";
    [
      ["all", "全部方向"],
      ["portrait", "仅竖图（高 > 宽）"],
      ["landscape", "仅横图（宽 > 高）"],
      ["square", "仅方图（1:1）"]
    ].forEach(([val, label]) => {
      const opt = make("option", "", label);
      opt.value = val;
      orientSelect.append(opt);
    });
    orientSelect.value = state.orientation;
    orientLabel.append(orientSelect);

    // Min resolution
    const resLabel = make("label", "jsb-zip-dialog__field");
    resLabel.append(make("span", "jsb-zip-dialog__label", "最小短边过滤"));
    const resSelect = make("select", "jsb-zip-dialog__select");
    resSelect.dataset.jsbZipField = "minShortSide";
    [
      ["0", "不限制分辨率"],
      ["512", "≥ 512 px（过滤缩略草图）"],
      ["1024", "≥ 1024 px（仅高清成品）"]
    ].forEach(([val, label]) => {
      const opt = make("option", "", label);
      opt.value = val;
      resSelect.append(opt);
    });
    resSelect.value = String(state.minShortSide);
    resLabel.append(resSelect);

    // Naming template
    const namingLabel = make("label", "jsb-zip-dialog__field");
    namingLabel.append(make("span", "jsb-zip-dialog__label", "文件命名模板"));
    const namingSelect = make("select", "jsb-zip-dialog__select");
    namingSelect.dataset.jsbZipField = "naming";
    [
      ["summary", "序号-提示词摘要-尺寸（默认）"],
      ["project", "项目名-序号（适合电商交稿）"],
      ["serial", "纯序号 01 / 02 / 03"]
    ].forEach(([val, label]) => {
      const opt = make("option", "", label);
      opt.value = val;
      namingSelect.append(opt);
    });
    namingSelect.value = state.namingTemplate;
    namingLabel.append(namingSelect);

    grid.append(scopeLabel, orientLabel, resLabel, namingLabel);

    const manifestLabel = make("label", "jsb-zip-dialog__check");
    const manifestInput = make("input");
    manifestInput.type = "checkbox";
    manifestInput.checked = state.includeManifest;
    manifestInput.dataset.jsbZipField = "manifest";
    manifestLabel.append(manifestInput, make("span", "", "附带交付清单 manifest.csv（含序号、文件名、尺寸与提示词，Excel 打开不乱码）"));

    const previewBox = make("div", "jsb-zip-dialog__preview");
    previewBox.dataset.jsbZipPreview = "1";

    const progressWrap = make("div", "jsb-zip-dialog__progress-wrap");
    progressWrap.hidden = true;
    const progressBar = make("div", "jsb-zip-dialog__progress-bar");
    const progressFill = make("div", "jsb-zip-dialog__progress-fill");
    progressBar.append(progressFill);
    const progressText = make("div", "jsb-zip-dialog__progress-text", "准备中…");
    progressWrap.append(progressBar, progressText);

    const footer = make("footer", "jsb-zip-dialog__footer");
    const cancelBtn = make("button", "jsb-zip-dialog__btn", "取消");
    cancelBtn.type = "button";
    const startBtn = make("button", "jsb-zip-dialog__btn jsb-zip-dialog__btn--primary", "开始打包下载");
    startBtn.type = "button";
    startBtn.dataset.jsbZipStart = "1";
    footer.append(cancelBtn, startBtn);

    function refreshPreview() {
      const pool = state.selectedOnly ? selectedEntries : allEntries;
      const filtered = typeof policy?.filterResultEntries === "function"
        ? policy.filterResultEntries(pool, {
          orientation: state.orientation,
          minShortSide: state.minShortSide
        })
        : { matched: pool, excludedCount: 0, stats: { portrait: 0, landscape: 0, square: 0 } };
      const count = filtered.matched.length;
      const sampleName = count && typeof policy?.buildEntryNames === "function"
        ? `${policy.buildEntryNames([filtered.matched[0]], { namingTemplate: state.namingTemplate, projectName })[0]}.${extensionFor(filtered.matched[0])}`
        : "—";
      const stats = filtered.stats || {};
      const lines = [
        `命中 ${count} 张${filtered.excludedCount ? `（已过滤 ${filtered.excludedCount} 张）` : ""} · 竖图 ${stats.portrait || 0} / 横图 ${stats.landscape || 0} / 方图 ${stats.square || 0}`,
        `首张命名预览：${sampleName}${state.includeManifest ? " + manifest.csv" : ""}`
      ];
      previewBox.textContent = lines.join("\n");
      startBtn.disabled = count === 0 || exporting;
      startBtn.textContent = count > 0 ? `开始打包下载（${count} 张）` : "没有符合条件的图片";
    }

    scopeSelect.addEventListener("change", () => {
      state.selectedOnly = scopeSelect.value === "selected";
      refreshPreview();
    });
    orientSelect.addEventListener("change", () => {
      state.orientation = orientSelect.value;
      savePrefs(state);
      refreshPreview();
    });
    resSelect.addEventListener("change", () => {
      state.minShortSide = Math.max(0, Math.trunc(Number(resSelect.value) || 0));
      savePrefs(state);
      refreshPreview();
    });
    namingSelect.addEventListener("change", () => {
      state.namingTemplate = namingSelect.value;
      savePrefs(state);
      refreshPreview();
    });
    manifestInput.addEventListener("change", () => {
      state.includeManifest = manifestInput.checked;
      savePrefs(state);
      refreshPreview();
    });

    cancelBtn.addEventListener("click", () => {
      if (exporting) {
        cancelRequested = true;
        cancelBtn.disabled = true;
        progressText.textContent = "正在取消…";
      } else {
        closeDialog();
      }
    });

    startBtn.addEventListener("click", async () => {
      if (exporting) return;
      savePrefs(state);
      progressWrap.hidden = false;
      progressFill.style.width = "0%";
      progressText.textContent = "正在拉取图片…";
      startBtn.disabled = true;
      cancelBtn.textContent = "取消打包";
      await exportAll({
        selectedOnly: state.selectedOnly,
        orientation: state.orientation,
        minShortSide: state.minShortSide,
        namingTemplate: state.namingTemplate,
        includeManifest: state.includeManifest,
        projectName,
        onProgress(info) {
          if (info.phase === "fetching") {
            const pct = info.total ? Math.round((info.completed / info.total) * 100) : 0;
            progressFill.style.width = `${pct}%`;
            progressText.textContent = `正在拉取 ${info.completed}/${info.total} 张${info.retried ? ` · 重试 ${info.retried}` : ""}${info.skipped ? ` · 跳过 ${info.skipped}` : ""}`;
          } else if (info.phase === "packing") {
            progressFill.style.width = "100%";
            progressText.textContent = `正在打包 ${info.completed} 张图片…`;
          } else if (info.phase === "done") {
            progressText.textContent = `已完成：${info.zipFilename}`;
          } else if (info.phase === "error") {
            progressText.textContent = `导出失败：${info.message}`;
          }
        }
      });
      if (dialog?.isConnected) closeDialog();
    });

    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop && !exporting) closeDialog();
    });
    const escHandler = (event) => {
      if (event.key === "Escape" && !exporting) {
        event.preventDefault();
        closeDialog();
      }
    };
    backdrop.__jsbZipEscHandler = escHandler;
    global.document.addEventListener("keydown", escHandler, true);

    card.append(header, grid, manifestLabel, previewBox, progressWrap, footer);
    backdrop.append(card);
    global.document.body.append(backdrop);
    dialog = backdrop;
    refreshPreview();
  }

  function ensureToolbarButton() {
    const actions = global.document.querySelector(".topbar-actions");
    if (!actions || actions.querySelector("#jsb-zip-export-button")) return;
    button = global.document.createElement("button");
    button.id = "jsb-zip-export-button";
    button.type = "button";
    button.className = "topbar-tool-button";
    button.textContent = "⬇ 打包下载";
    button.title = "将画布结果图打包下载为 ZIP（支持筛选、命名模板与交付清单）";
    button.addEventListener("click", () => openDialog());
    actions.prepend(button);
  }

  function scan() {
    scanQueued = false;
    ensureToolbarButton();
  }

  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    global.setTimeout(scan, 0);
  }

  function init() {
    if (global.__jsbZipExportUiInstalled || !global.document?.body) return;
    global.__jsbZipExportUiInstalled = true;
    scan();
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = global.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("zipExport", scan, { selectors: [".topbar-actions", ".task-card", ".task-card__result"] });
      return;
    }
    const observer = new global.MutationObserver(scheduleScan);
    observer.observe(global.document.body, { childList: true, subtree: true });
  }

  global.__jsbZipExport = { collectResultEntries, exportAll, openDialog, closeDialog };
  if (global.document) {
    if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
})(globalThis);
