(function installZipExport(global) {
  "use strict";

  const RESULT_IMAGE_SELECTORS = [
    ".task-card__result img",
    ".task-result img",
    "[data-result-image] img",
    ".react-flow__node .result-node .media-node__preview img"
  ].join(", ");
  const BATCH_SIZE = 40;
  let button;
  let scanQueued = false;

  function toast(message, type = "info") {
    global.__jsbToast?.(message, { type, duration: 3600 });
  }

  function textFrom(element) {
    return element?.textContent?.replace(/\s+/g, " ").trim() || "";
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
    if (button) button.title = selectedOnly ? "将只打包选中的结果图" : "将画布全部结果图打包下载为 ZIP";
    const seen = new Set();
    return (selectedOnly ? selectedImages : allImages).filter((image) => {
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

  async function fetchEntry(entry) {
    const response = await global.fetch(entry.src);
    if (response && response.ok === false) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob?.size) throw new Error("图片内容为空");
    return {
      ...entry,
      bytes: new Uint8Array(await blob.arrayBuffer()),
      mimeType: blob.type || "image/png"
    };
  }

  async function fetchEntries(entries) {
    const successful = [];
    let skipped = 0;
    for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
      const batch = entries.slice(offset, offset + BATCH_SIZE);
      const results = await Promise.all(batch.map(async (entry) => {
        try {
          return await fetchEntry(entry);
        } catch {
          skipped += 1;
          return null;
        }
      }));
      successful.push(...results.filter(Boolean));
    }
    return { successful, skipped };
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

  async function exportAll() {
    if (!button || button.disabled) return;
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = "打包中…";
    try {
      const entries = collectResultEntries();
      if (!entries.length) {
        // 显式「只导出选中项」时给出更准确的提示，避免用户以为选中项真的被导出了。
        const selectedCount = global.document.querySelectorAll(".react-flow__node.selected").length;
        toast(selectedCount ? "选中的节点里没有可下载的结果图" : "画布里还没有可下载的结果图", "warning");
        return;
      }
      if (entries.length > BATCH_SIZE) toast(`检测到 ${entries.length} 张结果图，将分批打包（无进度条）`, "warning");
      const { successful, skipped } = await fetchEntries(entries);
      toast(`${successful.length} 张成功 / ${skipped} 张跳过`, skipped ? "warning" : "success");
      if (!successful.length) return;
      const policy = global.__jsbZipExportPolicy;
      if (!policy?.buildEntryNames || !policy?.buildZip) throw new Error("ZIP 打包策略不可用");
      const names = policy.buildEntryNames(successful);
      const files = successful.map((entry, index) => ({
        name: `${names[index]}.${extensionFor(entry)}`,
        bytes: entry.bytes
      }));
      const bytes = policy.buildZip(files);
      // [TRI] 登记到媒体管线，便于统一回收；管线不可用时行为与原来完全一致。
      const rawUrl = global.URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const url = global.__jsbMediaPipeline?.trackObjectUrl?.(rawUrl, "zip-export") || rawUrl;
      try {
        await triggerDownload(url, `杰视帮画布结果-${timestamp()}.zip`);
      } finally {
        if (!global.__jsbMediaPipeline?.releaseObjectUrl?.(url)) global.URL.revokeObjectURL(url);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  }

  function ensureToolbarButton() {
    const actions = global.document.querySelector(".topbar-actions");
    if (!actions || actions.querySelector("#jsb-zip-export-button")) return;
    button = global.document.createElement("button");
    button.id = "jsb-zip-export-button";
    button.type = "button";
    button.className = "topbar-tool-button";
    button.textContent = "⬇ 打包下载";
    button.title = "将画布全部结果图打包下载为 ZIP";
    button.addEventListener("click", () => void exportAll());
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
      scheduler.register("zipExport", scan, { selectors: [".task-card", ".task-card__result"] });
      return;
    }
    const observer = new global.MutationObserver(scheduleScan);
    observer.observe(global.document.body, { childList: true, subtree: true });
  }

  global.__jsbZipExport = { collectResultEntries, exportAll };
  if (global.document) {
    if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
})(globalThis);
