(function installSliceTool(global) {
  "use strict";

  const SOURCE_MAX_BYTES = 20 * 1024 * 1024;
  const SOURCE_TIMEOUT_MS = 20000;
  const NODE_WAIT_MS = 10000;
  const TASK_WAIT_MS = 10000;
  const BATCH_TILE_READ_TIMEOUT_MS = 20000;
  const BATCH_TILE_DECODE_TIMEOUT_MS = 60000;
  const BATCH_CANVAS_EXPORT_TIMEOUT_MS = 60000;
  const BATCH_BASE64_TIMEOUT_MS = 60000;
  const BATCH_COMPLETE_TIMEOUT_MS = 120000;
  const IMAGE_SELECTORS = [
    ".media-node__preview img",
    ".task-card__result img",
    ".task-result img",
    "[data-result-image] img",
    ".react-flow__node .result-node img"
  ].join(", ");

  let scanQueued = false;
  const activeBatches = new Map();
  let batchMessagesInstalled = false;
  let batchProjectWatcherInstalled = false;
  let panelSelectionCleanup = null;

  function toast(message, type = "info") {
    global.__jsbToast?.(message, { type, duration: type === "error" ? 8000 : 4200 });
  }

  function textFrom(element) {
    return element?.textContent?.replace(/\s+/g, " ").trim() || "";
  }

  function abortError() {
    const error = new Error("切片处理已取消");
    error.name = "AbortError";
    return error;
  }

  function throwIfAborted(signal) {
    if (signal?.aborted) throw abortError();
  }

  function nodeKey(node) {
    const wrapper = node?.closest?.(".react-flow__node");
    return wrapper?.getAttribute?.("data-id") || wrapper?.getAttribute?.("data-nodeid")
      || node?.getAttribute?.("data-id") || node?.getAttribute?.("data-nodeid") || "";
  }

  function selectedNodes() {
    const nodes = [
      ...global.document.querySelectorAll(".react-flow__node.selected"),
      ...global.document.querySelectorAll(".react-flow__node.react-flow__node-selected")
    ];
    return [...new Set(nodes)];
  }

  function imageInNode(node) {
    const images = [...node.querySelectorAll(IMAGE_SELECTORS)].filter((image) => image.currentSrc || image.src);
    return images.length === 1 ? images[0] : null;
  }

  function readImageName(image, node) {
    return textFrom(node.querySelector(".media-node__label"))
      || textFrom(node.querySelector(".task-title"))
      || image.alt
      || "原图";
  }

  function collectSelectedSource() {
    const nodes = selectedNodes();
    if (nodes.length !== 1) {
      throw new Error(nodes.length ? "请只选择一个图片或结果节点" : "请先选择一个图片或结果节点");
    }
    return sourceFromSelectedNode(nodes[0]);
  }

  function sourceFromSelectedNode(node) {
    const image = imageInNode(node);
    if (!image) throw new Error("选中的节点不是可读取的图片或结果节点");
    const src = image.currentSrc || image.src;
    if (!src) throw new Error("选中的图片没有可读取地址");
    const rect = node.getBoundingClientRect?.() || {};
    return {
      node,
      image,
      src,
      title: readImageName(image, node),
      width: Math.round(Number(image.naturalWidth) || Number(image.width) || 0),
      height: Math.round(Number(image.naturalHeight) || Number(image.height) || 0),
      displayHeight: Math.round(Number(rect.height) || 0),
      x: Number(rect.left) || 0,
      y: Number(rect.top) || 0,
      id: nodeKey(node)
    };
  }

  function collectSelectedImages() {
    const nodes = selectedNodes();
    if (!nodes.length) throw new Error("请先选择图片或结果节点");
    return nodes.map(sourceFromSelectedNode);
  }

  function trackedObjectUrl(url, owner) {
    return global.__jsbMediaPipeline?.trackObjectUrl?.(url, owner) || url;
  }

  function releaseObjectUrl(url) {
    if (!global.__jsbMediaPipeline?.releaseObjectUrl?.(url)) global.URL?.revokeObjectURL?.(url);
  }

  async function readSourceBlob(src, signal) {
    if (typeof global.fetch !== "function") throw new Error("当前浏览器不支持读取源图");
    const controller = typeof global.AbortController === "function" ? new global.AbortController() : null;
    const forwardAbort = () => controller?.abort();
    if (signal?.aborted) throw abortError();
    signal?.addEventListener?.("abort", forwardAbort, { once: true });
    let timedOut = false;
    let timer = 0;
    const timeout = new Promise((_, reject) => {
      timer = global.setTimeout(() => {
        timedOut = true;
        controller?.abort();
        reject(new Error("读取源图超时"));
      }, SOURCE_TIMEOUT_MS);
    });
    try {
      const request = global.fetch(src, { signal: controller?.signal || signal }).then(async (response) => {
        if (response?.ok === false) throw new Error(`读取源图失败（HTTP ${response.status}）`);
        const length = Number(response?.headers?.get?.("content-length"));
        if (Number.isFinite(length) && length > SOURCE_MAX_BYTES) throw new Error("文件大小不能超过 20MB");
        const blob = await response.blob();
        if (!blob?.size) throw new Error("源图内容为空");
        if (blob.size > SOURCE_MAX_BYTES) throw new Error("文件大小不能超过 20MB");
        return blob;
      });
      return await Promise.race([request, timeout]);
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (timedOut) throw new Error("读取源图超时");
      throw error;
    } finally {
      global.clearTimeout(timer);
      signal?.removeEventListener?.("abort", forwardAbort);
    }
  }

  async function decodeImage(blob) {
    if (typeof global.createImageBitmap === "function") return global.createImageBitmap(blob);
    if (typeof global.Image !== "function") throw new Error("当前浏览器无法解码源图");
    const rawUrl = global.URL.createObjectURL(blob);
    const url = trackedObjectUrl(rawUrl, "slice-decode");
    try {
      return await new Promise((resolve, reject) => {
        const image = new global.Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("源图解码失败"));
        image.src = url;
      });
    } finally {
      releaseObjectUrl(url);
    }
  }

  function canvasBlob(canvas, mimeType, timeoutMs = 0, timeoutMessage = "切片编码超时") {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = 0;
      const settle = (callback) => (value) => {
        if (settled) return;
        settled = true;
        if (timer) global.clearTimeout(timer);
        callback(value);
      };
      const resolveOnce = settle(resolve);
      const rejectOnce = settle(reject);
      if (timeoutMs > 0) timer = global.setTimeout(() => rejectOnce(new Error(timeoutMessage)), timeoutMs);
      try {
        canvas.toBlob((blob) => blob ? resolveOnce(blob) : rejectOnce(new Error("切片编码失败")), mimeType, mimeType === "image/jpeg" || mimeType === "image/webp" ? 0.92 : undefined);
      } catch (error) {
        rejectOnce(error);
      }
    });
  }

  function withBoundedTimeout(value, timeoutMs, timeoutMessage, onLateValue, onTimeout) {
    let timer = 0;
    let timedOut = false;
    const operation = Promise.resolve(value).then((result) => {
      if (timedOut) onLateValue?.(result);
      return result;
    });
    const timeout = new Promise((_, reject) => {
      timer = global.setTimeout(() => {
        timedOut = true;
        onTimeout?.();
        reject(new Error(timeoutMessage));
      }, timeoutMs);
    });
    return Promise.race([operation, timeout]).finally(() => global.clearTimeout(timer));
  }

  async function renderSlices(source, rows, cols, signal, overlap = false) {
    throwIfAborted(signal);
    const policy = global.__jsbSlicePolicy;
    if (!policy?.buildSliceRects || !policy?.buildSliceFileNames) throw new Error("切片策略不可用");
    const blob = await readSourceBlob(source.src, signal);
    throwIfAborted(signal);
    let decoded = null;
    try {
      decoded = await decodeImage(blob);
      throwIfAborted(signal);
      const width = Math.round(Number(decoded.width) || Number(decoded.naturalWidth) || 0);
      const height = Math.round(Number(decoded.height) || Number(decoded.naturalHeight) || 0);
      const rects = policy.buildSliceRects(width, height, rows, cols);
      const padding = overlap ? policy.overlapPadding(width, height, rows, cols) : 0;
      const mimeType = padding ? "image/png" : policy.resolveOutputMime(blob.type || source.image?.type || "image/png");
      const names = policy.buildSliceFileNames(source.title, rects, mimeType);
      const canvas = global.document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("当前浏览器不支持 Canvas 裁切");
      const files = [];
      for (let index = 0; index < rects.length; index += 1) {
        throwIfAborted(signal);
        const rect = rects[index];
        const crop = padding ? policy.overlapCrop(rect, width, height, rows, cols, padding) : rect;
        canvas.width = crop.width;
        canvas.height = crop.height;
        context.drawImage(decoded, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
        const piece = await canvasBlob(canvas, mimeType);
        throwIfAborted(signal);
        files.push({
          rect,
          name: names[index],
          blob: piece,
          bytes: new Uint8Array(await piece.arrayBuffer()),
          file: new global.File([piece], names[index], { type: mimeType })
        });
      }
      throwIfAborted(signal);
      canvas.width = canvas.height = 0;
      return { files, width, height, mimeType, padding };
    } finally {
      decoded?.close?.();
    }
  }

  async function renderManualCompose(sources, rows, cols, assignments, signal, options = null) {
    const policy = global.__jsbSlicePolicy;
    if (!policy?.planManualCompose) throw new Error("手动拼接布局策略不可用");
    const opts = options && typeof options === "object" ? options : null;
    const scaleMode = opts?.scaleMode === "fit" ? "fit" : "original";
    const seamMode = opts && ["none", "soften", "overlap"].includes(opts.seamMode) ? opts.seamMode : "none";
    const softenRadius = Math.max(2, Math.min(24, Math.round(Number(opts?.softenRadius) || 6)));
    const overlapPx = Math.round(Number(opts?.overlapPx) || 32);
    const predecodedById = opts?.predecodedById instanceof Map ? opts.predecodedById : null;
    const suffixLabel = typeof opts?.suffixLabel === "string" && opts.suffixLabel.trim() ? opts.suffixLabel.trim() : "";
    const decodedById = new Map();
    const ownedDecoded = [];
    try {
      const images = [];
      for (const source of sources) {
        throwIfAborted(signal);
        let decoded = predecodedById?.get(source.id) || null;
        if (!decoded) {
          const blob = await readSourceBlob(source.src, signal);
          decoded = await decodeImage(blob);
          ownedDecoded.push(decoded);
        }
        const width = Math.round(Number(decoded.width) || Number(decoded.naturalWidth) || 0);
        const height = Math.round(Number(decoded.height) || Number(decoded.naturalHeight) || 0);
        if (!source.id || !width || !height || width !== source.width || height !== source.height) {
          throw new Error("图片解码尺寸无效或已变化，请重新选择图片");
        }
        decodedById.set(source.id, decoded);
        images.push({ id: source.id, x: source.x, y: source.y, width, height });
      }
      throwIfAborted(signal);
      let plan = policy.planManualCompose({
        rows,
        cols,
        images,
        assignments,
        scaleMode,
        allowMinorResize: Boolean(opts?.allowMinorResize)
      });
      if (!plan.ok) throw new Error(plan.reason || "图片网格不完整");
      if (plan.requiresResizeConfirmation) {
        const adjustmentSummary = plan.resizeAdjustments.map((adjustment) =>
          `图片 ${adjustment.id}（第 ${adjustment.row + 1} 行第 ${adjustment.column + 1} 列）：${adjustment.resultWidth}×${adjustment.resultHeight} → ${adjustment.targetWidth}×${adjustment.targetHeight}`
        ).join("\n");
        const prompt = `以下图片与目标格的宽、高差异都不超过 4px。确认后只对清单中的图片轻微拉伸至目标格尺寸；超出 4px 的图片仍按原尺寸左上对齐，空白区域保持透明，原图节点保留。\n\n${adjustmentSummary}\n\n是否继续手动拼接？`;
        if (typeof global.confirm !== "function" || global.confirm(prompt) !== true) return null;
        plan = policy.planManualCompose({ rows, cols, images, assignments, scaleMode, allowMinorResize: true });
        if (!plan.ok) throw new Error(plan.reason || "图片网格不完整");
      }

      const resizeIds = new Set(plan.resizeAdjustments.map((adjustment) => adjustment.id));
      const canvas = global.document.createElement("canvas");
      let outWidth = plan.width;
      let outHeight = plan.height;

      if (seamMode === "overlap") {
        if (!policy.planManualOverlapLayout || !policy.blendOverlapStrip) {
          throw new Error("重叠像素羽化策略不可用");
        }
        const overlapPlan = policy.planManualOverlapLayout(plan, overlapPx);
        if (!overlapPlan.ok) throw new Error(overlapPlan.reason || "重叠像素配置无效");
        outWidth = overlapPlan.width;
        outHeight = overlapPlan.height;
        canvas.width = outWidth;
        canvas.height = outHeight;
        const context = canvas.getContext("2d", { willReadFrequently: true }) || canvas.getContext("2d");
        if (!context) throw new Error("当前浏览器不支持 Canvas 拼接");
        if ("imageSmoothingEnabled" in context) context.imageSmoothingEnabled = true;
        if ("imageSmoothingQuality" in context) context.imageSmoothingQuality = "high";
        context.clearRect(0, 0, outWidth, outHeight);
        for (const cell of overlapPlan.cells) {
          throwIfAborted(signal);
          const image = decodedById.get(cell.id);
          const top = cell.topBand > 0 ? context.getImageData(cell.x, cell.y, cell.width, cell.topBand) : null;
          const left = cell.leftBand > 0 && cell.height > cell.topBand
            ? context.getImageData(cell.x, cell.y + cell.topBand, cell.leftBand, cell.height - cell.topBand)
            : null;
          context.save();
          try {
            context.beginPath();
            context.rect(cell.x, cell.y, cell.width, cell.height);
            context.clip();
            context.clearRect(cell.x, cell.y, cell.width, cell.height);
            if (scaleMode === "fit" || resizeIds.has(cell.id)) {
              context.drawImage(image, cell.x, cell.y, cell.width, cell.height);
            } else {
              context.drawImage(image, cell.x, cell.y);
            }
          } finally {
            context.restore();
          }
          if (top) {
            const pixels = context.getImageData(cell.x, cell.y, top.width, top.height);
            policy.blendOverlapStrip(top, pixels, cell, 0);
            context.putImageData(pixels, cell.x, cell.y);
          }
          if (left) {
            const pixels = context.getImageData(cell.x, cell.y + cell.topBand, left.width, left.height);
            policy.blendOverlapStrip(left, pixels, cell, cell.topBand);
            context.putImageData(pixels, cell.x, cell.y + cell.topBand);
          }
        }
      } else {
        canvas.width = outWidth;
        canvas.height = outHeight;
        const context = seamMode === "soften"
          ? (canvas.getContext("2d", { willReadFrequently: true }) || canvas.getContext("2d"))
          : canvas.getContext("2d");
        if (!context) throw new Error("当前浏览器不支持 Canvas 拼接");
        if (scaleMode === "fit" || resizeIds.size > 0) {
          if ("imageSmoothingEnabled" in context) context.imageSmoothingEnabled = true;
          if ("imageSmoothingQuality" in context) context.imageSmoothingQuality = "high";
        }
        context.clearRect(0, 0, outWidth, outHeight);
        for (const cell of plan.cells) {
          throwIfAborted(signal);
          if (resizeIds.has(cell.id)) {
            context.drawImage(decodedById.get(cell.id), cell.x, cell.y, plan.columnWidths[cell.column], plan.rowHeights[cell.row]);
          } else {
            context.drawImage(decodedById.get(cell.id), cell.x, cell.y);
          }
        }
        if (seamMode === "soften" && policy.softenSeamBands && typeof context.getImageData === "function" && typeof context.putImageData === "function") {
          throwIfAborted(signal);
          const imageData = context.getImageData(0, 0, outWidth, outHeight);
          policy.softenSeamBands(imageData, {
            columnOffsets: plan.columnOffsets,
            rowOffsets: plan.rowOffsets,
            radius: softenRadius
          });
          context.putImageData(imageData, 0, 0);
        }
      }

      const blob = await canvasBlob(canvas, "image/png", BATCH_CANVAS_EXPORT_TIMEOUT_MS, "手动拼接 PNG 导出超时");
      throwIfAborted(signal);
      const safeTitle = global.__jsbPolicyUtils?.sanitizeFilename?.(sources[0]?.title || "图片") || "图片";
      const name = suffixLabel
        ? `${safeTitle}-手动拼接-${suffixLabel}-${timestamp()}.png`
        : `${safeTitle}-手动拼接-${timestamp()}.png`;
      return {
        name,
        blob,
        rect: { row: 0, column: 0, width: outWidth, height: outHeight },
        bytes: new Uint8Array(await blob.arrayBuffer()),
        file: new global.File([blob], name, { type: "image/png" })
      };
    } finally {
      ownedDecoded.forEach((decoded) => decoded?.close?.());
    }
  }

  function triggerDownload(url, filename, signal) {
    throwIfAborted(signal);
    const download = global.chrome?.downloads?.download;
    if (typeof download === "function") {
      return new Promise((resolve, reject) => {
        let settled = false;
        let downloadId = null;
        const cleanup = () => signal?.removeEventListener?.("abort", onAbort);
        const settle = (callback) => (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          callback(value);
        };
        const resolveOnce = settle(resolve);
        const rejectOnce = settle(reject);
        const cancelIfAborted = (id) => {
          downloadId = id;
          if (!signal?.aborted) return false;
          global.chrome?.downloads?.cancel?.(id);
          rejectOnce(abortError());
          return true;
        };
        const onAbort = () => {
          if (downloadId !== null) global.chrome?.downloads?.cancel?.(downloadId);
          rejectOnce(abortError());
        };
        signal?.addEventListener?.("abort", onAbort, { once: true });
        if (signal?.aborted) { onAbort(); return; }
        try {
          const result = download.call(global.chrome.downloads, { url, filename, saveAs: false }, (id) => {
            const runtimeError = global.chrome?.runtime?.lastError;
            if (runtimeError) rejectOnce(new Error(runtimeError.message));
            else if (!cancelIfAborted(id)) resolveOnce(id);
          });
          result?.then?.((id) => {
            if (!cancelIfAborted(id)) resolveOnce(id);
          }, rejectOnce);
        } catch (error) {
          rejectOnce(error);
        }
      });
    }
    const anchor = global.document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    throwIfAborted(signal);
    return Promise.resolve();
  }

  function timestamp() {
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  }

  async function exportZip(source, files, signal) {
    throwIfAborted(signal);
    if (!global.__jsbZipExportPolicy?.buildZip) throw new Error("ZIP 打包策略不可用");
    const bytes = global.__jsbZipExportPolicy.buildZip(files.map((file) => ({ name: file.name, bytes: file.bytes })));
    const rawUrl = global.URL.createObjectURL(new global.Blob([bytes], { type: "application/zip" }));
    const url = trackedObjectUrl(rawUrl, "slice-zip");
    try {
      await triggerDownload(url, `切片-${source.title || "原图"}-${timestamp()}.zip`, signal);
    } finally {
      releaseObjectUrl(url);
    }
  }

  function createDropEvent(stage, transfer, point) {
    try {
      return new global.DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: point.x,
        clientY: point.y,
        dataTransfer: transfer
      });
    } catch {
      const event = new global.Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        clientX: { value: point.x },
        clientY: { value: point.y },
        dataTransfer: { value: transfer }
      });
      return event;
    }
  }

  function waitForNewImageNode(previousNodes, previousIds, timeoutMs = NODE_WAIT_MS, signal) {
    return new Promise((resolve, reject) => {
      let timer = 0;
      let observer = null;
      const onAbort = () => finish(abortError());
      const find = () => [...global.document.querySelectorAll(".media-node:not(.result-node)")].find((node) => {
        const id = nodeKey(node);
        return id && !previousNodes.has(node) && !previousIds.has(id);
      });
      const finish = (error, node) => {
        if (timer) global.clearTimeout(timer);
        observer?.disconnect?.();
        signal?.removeEventListener?.("abort", onAbort);
        if (error) reject(error);
        else resolve(node);
      };
      if (signal?.aborted) { finish(abortError()); return; }
      const immediate = find();
      if (immediate) { finish(null, immediate); return; }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      observer = new global.MutationObserver(() => {
        const node = find();
        if (node) finish(null, node);
      });
      observer.observe(global.document.body || global.document.documentElement, { childList: true, subtree: true });
      timer = global.setTimeout(() => finish(new Error("画布切片节点创建超时")), timeoutMs);
    });
  }

  function viewportTransform() {
    const viewport = global.document.querySelector(".react-flow__viewport");
    const transform = global.getComputedStyle?.(viewport)?.transform || viewport?.style?.transform || "";
    const matrix3d = transform.match(/matrix3d\(([^)]+)\)/);
    if (matrix3d) {
      const values = matrix3d[1].split(",").map(Number);
      if (values.length === 16 && Number.isFinite(values[0]) && Number.isFinite(values[12]) && Number.isFinite(values[13])) {
        return { scale: Math.abs(values[0]) || 1, translateX: values[12], translateY: values[13] };
      }
    }
    const matrix = transform.match(/matrix\(([^)]+)\)/);
    if (matrix) {
      const values = matrix[1].split(",").map(Number);
      if (values.length === 6 && values.every(Number.isFinite)) {
        return { scale: Math.hypot(values[0], values[1]) || 1, translateX: values[4], translateY: values[5] };
      }
    }
    const parts = transform.match(/translate\(\s*(-?[\d.]+)px\s*,?\s*(-?[\d.]+)?px\s*\).*?scale\(\s*([\d.]+)/);
    return parts
      ? { scale: Number(parts[3]) || 1, translateX: Number(parts[1]) || 0, translateY: Number(parts[2]) || 0 }
      : { scale: 1, translateX: 0, translateY: 0 };
  }

  function planSliceLayoutForSource(source, files, refinement = false, sourceWidth, sourceHeight) {
    const policy = global.__jsbSliceLayoutPolicy;
    if (!policy?.planSliceLayout) throw new Error("切片布局策略不可用");
    const transform = viewportTransform();
    const taskHeight = Math.max(0, ...taskNodes().map((node) => Number(node.getBoundingClientRect().height) || 0)) || undefined;
    const layout = policy.planSliceLayout({
      sourceRect: source.node.getBoundingClientRect(),
      occupiedRects: [...global.document.querySelectorAll(".react-flow__node")].map((node) => node.getBoundingClientRect()),
      files,
      refinement,
      sourceWidth,
      sourceHeight,
      scale: transform.scale,
      taskHeight
    });
    const pane = refinement && global.document.querySelector(".react-flow__pane");
    if (pane && policy.clientPointToFlowPoint) {
      const paneRect = pane.getBoundingClientRect();
      layout.tiles = layout.tiles.map((tile) => ({
        ...tile,
        taskFlowPoint: policy.clientPointToFlowPoint(tile.taskPoint, paneRect, transform)
      }));
    }
    return layout;
  }

  function focusSliceLayout(layout) {
    const policy = global.__jsbSliceLayoutPolicy;
    const pane = global.document.querySelector(".react-flow__pane");
    const viewport = global.document.querySelector(".react-flow__viewport");
    if (!policy?.fitViewportToReservation || !pane || !viewport) return;
    const transform = policy.fitViewportToReservation(layout.reservation, pane.getBoundingClientRect(), viewportTransform());
    if (transform) viewport.style.transform = transform.transform;
  }

  async function insertFilesAsNodes(source, files, signal, layout = null, focusAfterCreation = true) {
    const stage = global.document.querySelector(".flow-stage") || global.document.querySelector(".canvas-app");
    if (!stage || typeof global.DataTransfer !== "function") throw new Error("当前画布没有可用的 drop 入口");
    const assertActive = () => {
      if (!signal?.aborted) return;
      const error = new Error("切片处理已取消");
      error.name = "AbortError";
      throw error;
    };
    const plannedLayout = layout || planSliceLayoutForSource(source, files);
    const nodeIds = new Array(files.length);
    for (const tile of plannedLayout.tiles) {
      assertActive();
      const file = files[tile.fileIndex];
      if (!file) throw new Error("切片布局与文件不匹配");
      const previousNodes = new Set([...global.document.querySelectorAll(".media-node:not(.result-node)")]);
      const previousIds = new Set([...previousNodes].map(nodeKey).filter(Boolean));
      const transfer = new DataTransfer();
      transfer.items.add(file.file);
      stage.dispatchEvent(createDropEvent(stage, transfer, tile.slicePoint));
      const node = await waitForNewImageNode(previousNodes, previousIds, NODE_WAIT_MS, signal);
      assertActive();
      const id = nodeKey(node);
      if (!id) throw new Error("画布切片节点缺少节点 ID");
      nodeIds[tile.fileIndex] = id;
    }
    assertActive();
    if (focusAfterCreation) focusSliceLayout(plannedLayout);
    return nodeIds;
  }

  function taskNodes() {
    return [...global.document.querySelectorAll(".react-flow__node")].filter((node) => node.querySelector(".task-card"));
  }

  function waitForNewTaskNode(previousIds, timeoutMs = TASK_WAIT_MS, signal) {
    return new Promise((resolve, reject) => {
      let timer = 0;
      let observer = null;
      const onAbort = () => finish(abortError());
      const find = () => taskNodes().find((node) => {
        const id = nodeKey(node);
        return id && !previousIds.has(id);
      });
      const finish = (error, node) => {
        if (timer) global.clearTimeout(timer);
        observer?.disconnect?.();
        signal?.removeEventListener?.("abort", onAbort);
        if (error) reject(error);
        else resolve(node);
      };
      if (signal?.aborted) { finish(abortError()); return; }
      const immediate = find();
      if (immediate) { finish(null, immediate); return; }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      observer = new global.MutationObserver(() => {
        const node = find();
        if (node) finish(null, node);
      });
      observer.observe(global.document.body || global.document.documentElement, { childList: true, subtree: true });
      timer = global.setTimeout(() => finish(new Error("等待新增精修任务超时")), timeoutMs);
    });
  }

  function waitForElement(selector, timeoutMs = NODE_WAIT_MS, signal, timeoutMessage = "等待画布元素超时") {
    return new Promise((resolve, reject) => {
      let timer = 0;
      let observer = null;
      const onAbort = () => finish(abortError());
      const find = () => global.document.querySelector(selector);
      const finish = (error, element) => {
        if (timer) global.clearTimeout(timer);
        observer?.disconnect?.();
        signal?.removeEventListener?.("abort", onAbort);
        if (error) reject(error);
        else resolve(element);
      };
      if (signal?.aborted) { finish(abortError()); return; }
      const immediate = find();
      if (immediate) { finish(null, immediate); return; }
      signal?.addEventListener?.("abort", onAbort, { once: true });
      observer = new global.MutationObserver(() => {
        const element = find();
        if (element) finish(null, element);
      });
      observer.observe(global.document.body || global.document.documentElement, { childList: true, subtree: true });
      timer = global.setTimeout(() => finish(new Error(timeoutMessage)), timeoutMs);
    });
  }

  function setNativeValue(element, value) {
    const prototype = element instanceof global.HTMLTextAreaElement
      ? global.HTMLTextAreaElement.prototype
      : global.HTMLSelectElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    if (descriptor?.set) descriptor.set.call(element, value);
    else element.value = value;
    element.dispatchEvent(new global.Event("input", { bubbles: true }));
    element.dispatchEvent(new global.Event("change", { bubbles: true }));
  }

  function projectIdFromLocation() {
    const selectedProjectId = global.document?.querySelector(".project-picker select")?.value;
    return global.__jsbSliceBatchPolicy?.resolveProjectId(selectedProjectId, global.location?.search) || "";
  }

  async function sendRuntimeMessage(message) {
    const send = global.chrome?.runtime?.sendMessage;
    if (typeof send !== "function") throw new Error("当前画布无法连接标准任务队列");
    return send.call(global.chrome.runtime, message);
  }

  async function createRefinementTask(tile, batch, projectId, signal, refinementPromptOptions = {}, taskPoint = null, taskFlowPoint = null) {
    throwIfAborted(signal);
    const previousIds = new Set(taskNodes().map(nodeKey).filter(Boolean));
    if (taskPoint) {
      const pane = global.document.querySelector(".react-flow__pane");
      if (!pane || typeof global.MouseEvent !== "function") throw new Error("当前画布无法在预留位置创建精修任务");
      const policy = global.__jsbSliceLayoutPolicy;
      const point = taskFlowPoint && policy?.flowPointToClientPoint
        ? policy.flowPointToClientPoint(taskFlowPoint, pane.getBoundingClientRect(), viewportTransform())
        : taskPoint;
      pane.dispatchEvent(new global.MouseEvent("dblclick", {
        bubbles: true,
        cancelable: true,
        view: global,
        clientX: point.x,
        clientY: point.y
      }));
      const createTaskButton = await waitForElement(
        '.create-node-menu button[aria-label="新建任务"]',
        TASK_WAIT_MS,
        signal,
        "等待新建任务菜单超时"
      );
      throwIfAborted(signal);
      if (createTaskButton.disabled) throw new Error("未找到可用的新建任务菜单项");
      createTaskButton.click();
    } else {
      const addButton = global.document.querySelector('.canvas-toolbar button[aria-label="新增生图节点"]');
      if (!addButton) throw new Error("未找到新增生图节点按钮");
      if (addButton.disabled) throw new Error("新增生图节点按钮暂不可用");
      addButton.click();
    }
    const node = await waitForNewTaskNode(previousIds, TASK_WAIT_MS, signal);
    throwIfAborted(signal);
    const prompt = node.querySelector("textarea.task-prompt");
    const taskId = nodeKey(node);
    if (!prompt || !taskId) throw new Error("新精修任务卡缺少提示词输入框或节点 ID");
    const policy = global.__jsbSlicePolicy;
    const refinementPrompt = policy.buildRefinementPrompt(refinementPromptOptions);
    setNativeValue(prompt, refinementPrompt);
    throwIfAborted(signal);
    const linked = await sendRuntimeMessage({
      type: "LINK_BATCH_IMAGES",
      projectId,
      taskId,
      imageNodeIds: [tile.sliceNodeId],
      preserveInputOrder: true,
      prompt: refinementPrompt
    });
    throwIfAborted(signal);
    if (linked?.accepted !== true) throw new Error(linked?.error || `第 ${tile.rect.row + 1} 行第 ${tile.rect.column + 1} 列引用图片连接失败`);
    if (linked.promptPersisted !== true) throw new Error(`第 ${tile.rect.row + 1} 行第 ${tile.rect.column + 1} 列提示词未确认保存，任务未启动`);
    tile.taskId = taskId;
    return { taskId };
  }

  function blobFromBase64(base64, mimeType) {
    const binary = global.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new global.Blob([bytes], { type: mimeType || "image/png" });
  }

  function flowNodeById(id) {
    return [...global.document.querySelectorAll(".react-flow__node")].find((node) => nodeKey(node) === id) || null;
  }

  function tileLocation(tile) {
    return `第 ${tile.row + 1} 行第 ${tile.column + 1} 列`;
  }

  function tileCandidateImages(snapshot) {
    const images = Array.isArray(snapshot?.images) && snapshot.images.length
      ? snapshot.images
      : (snapshot?.image?.base64 && snapshot?.assetId ? [{ ...snapshot.image, assetId: snapshot.assetId }] : []);
    return images.filter((image) => image?.assetId && typeof image.base64 === "string" && image.base64.length > 0);
  }

  function resolveBatchResults(batch, snapshots, selectedResults = new Map(), cancelled = false, { allowIncomplete = false } = {}) {
    const result = { kind: "ready", chosen: [], choiceTiles: [], ambiguous: [], missing: [], pending: [], failed: [], stale: [] };
    if (cancelled) return { ...result, kind: "cancelled" };
    for (const tile of batch.tiles) {
      const snapshot = snapshots.get(tile.taskId);
      if (!snapshot) {
        result.pending.push(tile);
        continue;
      }
      const candidates = tileCandidateImages(snapshot);
      if (snapshot.status !== "completed" && !allowIncomplete) {
        (snapshot && ["failed", "manual_action", "cancelled"].includes(snapshot.status) ? result.failed : result.pending).push(tile);
        continue;
      }
      if (!candidates.length) {
        if (snapshot.status !== "completed") {
          ( ["failed", "manual_action", "cancelled"].includes(snapshot.status) ? result.failed : result.pending).push(tile);
        } else result.missing.push(tile);
        continue;
      }
      const choiceTile = { tile, snapshot, candidates };
      if (candidates.length > 1) result.choiceTiles.push(choiceTile);
      const selection = selectedResults.get(tile.taskId);
      let candidate;
      if (selection) {
        if (selection.runId !== snapshot.lastRunId || selection.deliveryId !== snapshot.lastDeliveryId) {
          result.stale.push(tile);
          continue;
        }
        candidate = candidates.find((image) => image.assetId === selection.assetId);
        if (!candidate) {
          result.stale.push(tile);
          continue;
        }
      } else if (candidates.length > 1) {
        result.ambiguous.push(choiceTile);
        continue;
      } else {
        candidate = candidates[0];
      }
      result.chosen.push({
        tile,
        snapshot,
        candidate,
        candidateCount: candidates.length,
        identity: {
          taskId: tile.taskId,
          runId: snapshot.lastRunId,
          deliveryId: snapshot.lastDeliveryId,
          assetId: candidate.assetId
        }
      });
    }
    if (result.pending.length) result.kind = "pending";
    else if (result.failed.length) result.kind = "failed";
    else if (result.missing.length) result.kind = "missing";
    else if (result.stale.length) result.kind = "stale";
    else if (result.ambiguous.length) result.kind = "choose";
    result.requiresConfirmation = result.choiceTiles.length > 0;
    return result;
  }

  function batchResultStatus(batch, snapshots, resolution, confirmed = false) {
    const total = batch.tiles.length;
    const completed = batch.tiles.filter((tile) => snapshots.get(tile.taskId)?.status === "completed").length;
    if (resolution.kind === "cancelled") return "AI 精修批次已取消；已创建的切片、任务和结果节点均已保留。";
    if (resolution.missing.length) {
      const detail = `${tileLocation(resolution.missing[0])}任务已完成但没有可用图片结果，无法合成。`;
      return resolution.pending.length
        ? `${detail}已完成 ${completed}/${total} 格，仍有 ${resolution.pending.length} 格未完成；暂不合成。`
        : detail;
    }
    if (resolution.failed.length) return `AI 精修尚未全部成功：已完成 ${completed}/${total} 格，${resolution.failed.length} 格失败或需人工处理；暂不合成。请检查${resolution.failed.map(tileLocation).join("、")}对应任务卡，成功格已保留。`;
    if (resolution.pending.length) return `AI 精修处理中：已完成 ${completed}/${total} 格，${resolution.pending.length} 格仍在等待或运行；暂不合成。`;
    if (resolution.stale.length) return `候选结果已变化，请重新检查选择；暂不合成。`;
    if (resolution.ambiguous.length || (resolution.requiresConfirmation && !confirmed)) {
      return `所有 ${completed}/${total} 格任务已完成，${resolution.choiceTiles.length} 格有多个候选结果，等待逐格选择并确认；暂不合成。`;
    }
    return confirmed && resolution.requiresConfirmation
      ? `所有 ${completed}/${total} 格候选已确认，正在校验并合成。`
      : `所有 ${completed}/${total} 格结果已就绪，正在合成。`;
  }

  function isBatchStitchAllowed(state) {
    return Boolean(state && !state.cancelled && !state.stitching && !state.manualStitching && !state.finalizing && !state.blocked && !state.saveOutcomeUnknown && !state.completed);
  }

  function createBatchState(batch) {
    return {
      batch,
      images: new Map(),
      tileSnapshots: new Map(),
      selectedResults: new Map(),
      choiceUrls: [],
      stitching: false,
      finalizing: false,
      blocked: false,
      saveOutcomeUnknown: false,
      completed: false,
      cancelled: false,
      selectionConfirmed: false,
      reportedFailures: new Set(),
      readErrors: new Map(),
      readRetryAvailable: false,
      readRetryInProgress: false
    };
  }

  function decodeTileImage(blob) {
    return decodeImage(blob).then((image) => ({ image, width: Math.round(Number(image.width) || Number(image.naturalWidth) || 0), height: Math.round(Number(image.height) || Number(image.naturalHeight) || 0) }));
  }

  async function readPersistedTile(batch, tile, timeoutMs = BATCH_TILE_READ_TIMEOUT_MS) {
    const request = sendRuntimeMessage({
      type: "GET_SLICE_REFINEMENT_TILE",
      projectId: batch.projectId,
      batchId: batch.id,
      taskId: tile.taskId
    });
    const response = timeoutMs > 0
      ? await withBoundedTimeout(request, timeoutMs, `读取${tileLocation(tile)}本地结果超时，请点击“重新读取批次结果”后重试`)
      : await request;
    if (response?.accepted !== true || !response.tile) throw new Error(response?.error || `读取${tileLocation(tile)}结果失败`);
    const snapshot = response.tile;
    const candidates = tileCandidateImages(snapshot);
    return { snapshot, candidates };
  }

  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return global.btoa(binary);
  }

  function reportBatchStatus(state, message) {
    state.lastStatus = message;
    state.onStatus?.(message);
  }

  function closeBatchCandidateChooser(state, clearSelection = false) {
    state.choiceElement?.remove?.();
    state.choiceElement = null;
    state.choiceSignature = "";
    (state.choiceUrls || []).forEach(releaseObjectUrl);
    state.choiceUrls = [];
    if (clearSelection) {
      state.selectedResults?.clear?.();
      state.selectionConfirmed = false;
    }
  }

  function invalidateBatchCandidateSelection(state) {
    closeBatchCandidateChooser(state, true);
  }

  function renderBatchCandidateChooser(state, choiceTiles) {
    if (state.cancelled || !choiceTiles.length) return;
    const signature = JSON.stringify(choiceTiles.map(({ tile, snapshot, candidates }) => ({
      taskId: tile.taskId,
      runId: snapshot.lastRunId,
      deliveryId: snapshot.lastDeliveryId,
      assetIds: candidates.map((candidate) => candidate.assetId)
    })));
    if (state.choiceElement?.isConnected && state.choiceSignature === signature) return;
    closeBatchCandidateChooser(state, true);
    state.selectedResults ||= new Map();
    const backdrop = createElement("div", "jsb-slice-result-picker");
    backdrop.setAttribute("role", "presentation");
    const dialog = createElement("section", "jsb-slice-result-picker__dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "选择 AI 精修结果");
    const header = createElement("header", "jsb-slice-result-picker__header");
    header.append(
      createElement("strong", "", "选择每格使用的精修结果"),
      createElement("p", "", "每个多结果切片都需要手动选择一张；确认后才会开始合成。")
    );
    const list = createElement("div", "jsb-slice-result-picker__list");
    const confirm = createElement("button", "jsb-slice-result-picker__confirm", "确认选择并合成");
    confirm.type = "button";
    confirm.disabled = true;
    const cancel = createElement("button", "jsb-slice-result-picker__cancel", "取消精修批次");
    cancel.type = "button";
    const actions = createElement("footer", "jsb-slice-result-picker__actions");
    actions.append(cancel, confirm);
    const updateConfirmState = () => {
      confirm.disabled = choiceTiles.some(({ tile }) => !state.selectedResults.has(tile.taskId));
    };

    choiceTiles.forEach(({ tile, snapshot, candidates }) => {
      const fieldset = createElement("fieldset", "jsb-slice-result-picker__tile");
      fieldset.append(createElement("legend", "", `${tileLocation(tile)}：请选择一张`));
      const candidateList = createElement("div", "jsb-slice-result-picker__candidates");
      candidates.forEach((candidate, index) => {
        const card = createElement("label", "jsb-slice-result-picker__candidate");
        const radio = createElement("input");
        radio.type = "radio";
        radio.name = `jsb-slice-candidate-${state.batch.id}-${tile.taskId}`;
        radio.value = candidate.assetId;
        const previousSelection = state.selectedResults.get(tile.taskId);
        radio.checked = Boolean(previousSelection?.assetId === candidate.assetId
          && previousSelection?.runId === snapshot.lastRunId
          && previousSelection?.deliveryId === snapshot.lastDeliveryId);
        const preview = createElement("img", "jsb-slice-result-picker__preview");
        preview.alt = `${tileLocation(tile)}候选 ${index + 1}`;
        preview.loading = "lazy";
        if (typeof global.URL?.createObjectURL === "function") {
          const previewUrl = trackedObjectUrl(global.URL.createObjectURL(blobFromBase64(candidate.base64, candidate.mimeType)), "slice-refinement-candidate");
          state.choiceUrls.push(previewUrl);
          preview.src = previewUrl;
        }
        card.append(radio, preview, createElement("span", "", `候选 ${index + 1}`));
        radio.addEventListener("change", () => {
          if (state.cancelled || !radio.checked) return;
          state.selectedResults.set(tile.taskId, {
            assetId: candidate.assetId,
            runId: snapshot.lastRunId,
            deliveryId: snapshot.lastDeliveryId
          });
          updateConfirmState();
        });
        candidateList.append(card);
      });
      fieldset.append(candidateList);
      list.append(fieldset);
    });
    cancel.addEventListener("click", () => { void cancelRefinementBatch(state); });
    confirm.addEventListener("click", () => {
      if (confirm.disabled || state.cancelled) return;
      confirm.disabled = true;
      confirm.textContent = "正在校验并合成…";
      const manual = state.manualComposeRequested === true;
      state.manualComposeRequested = false;
      state.runManualCompose = manual;
      state.confirmSelection = true;
      void stitchBatch(state);
    });
    dialog.append(header, list, actions);
    backdrop.append(dialog);
    (global.document.body || global.document.documentElement).append(backdrop);
    state.choiceElement = backdrop;
    state.choiceSignature = signature;
    updateConfirmState();
  }

  async function stitchBatch(state) {
    const manual = state?.runManualCompose === true;
    if (manual) state.runManualCompose = false;
    if (manual) {
      if (!state || state.cancelled || state.finalizing || state.saveOutcomeUnknown || state.completed || state.manualStitching) return;
      state.manualStitching = true;
    } else {
      if (!isBatchStitchAllowed(state)) return;
      state.stitching = true;
    }
    const confirmed = state.confirmSelection === true;
    state.confirmSelection = false;
    const decodedByPosition = new Map();
    const deferred = new Map();
    let retainedPixels = 0;
    let canvas;
    const decodeBounded = blob => withBoundedTimeout(
      decodeTileImage(blob), BATCH_TILE_DECODE_TIMEOUT_MS,
      "图片解码超时（60 秒），请更新该格结果后点击“重新读取批次结果”重试",
      late => late?.image?.close?.()
    );
    let enteredFinalizing = false;
    try {
      const policy = global.__jsbSlicePolicy;
      const tiles = [];
      const taskResultIdentities = [];
      const snapshots = new Map();
      for (let index = 0; index < state.batch.tiles.length; index += 1) {
        const tile = state.batch.tiles[index];
        reportBatchStatus(state, `正在读取${tileLocation(tile)}精修结果（${index + 1}/${state.batch.tiles.length}）…`);
        const { snapshot } = await readPersistedTile(state.batch, tile, BATCH_TILE_READ_TIMEOUT_MS);
        if (state.cancelled) return;
        snapshots.set(tile.taskId, snapshot);
      }
      state.tileSnapshots = snapshots;
      let resolution = resolveBatchResults(state.batch, snapshots, state.selectedResults || new Map(), state.cancelled, { allowIncomplete: manual });
      if (resolution.kind === "stale") {
        closeBatchCandidateChooser(state, true);
        const refreshedResolution = resolveBatchResults(state.batch, snapshots, state.selectedResults, state.cancelled, { allowIncomplete: manual });
        reportBatchStatus(state, batchResultStatus(state.batch, snapshots, refreshedResolution));
        if (refreshedResolution.kind === "choose") {
          if (manual) state.manualComposeRequested = true;
          renderBatchCandidateChooser(state, refreshedResolution.choiceTiles);
          return;
        }
        if (refreshedResolution.kind !== "ready") {
          closeBatchCandidateChooser(state, true);
          return;
        }
        if (refreshedResolution.requiresConfirmation && !confirmed) {
          if (manual) state.manualComposeRequested = true;
          renderBatchCandidateChooser(state, refreshedResolution.choiceTiles);
          return;
        }
        resolution = refreshedResolution;
      } else if (resolution.kind !== "ready") {
        reportBatchStatus(state, batchResultStatus(state.batch, snapshots, resolution));
        if (resolution.kind === "choose") {
          if (manual) state.manualComposeRequested = true;
          renderBatchCandidateChooser(state, resolution.choiceTiles);
        }
        else closeBatchCandidateChooser(state, true);
        return;
      }
      if (resolution.requiresConfirmation && !confirmed) {
        reportBatchStatus(state, batchResultStatus(state.batch, snapshots, resolution));
        if (manual) state.manualComposeRequested = true;
        renderBatchCandidateChooser(state, resolution.choiceTiles);
        return;
      }
      reportBatchStatus(state, batchResultStatus(state.batch, snapshots, resolution, confirmed));
      closeBatchCandidateChooser(state, false);
      state.images.clear();
      for (let index = 0; index < resolution.chosen.length; index += 1) {
        const resolved = resolution.chosen[index];
        if (state.cancelled) return;
        const { tile, snapshot, candidate } = resolved;
        reportBatchStatus(state, `正在解码${tileLocation(tile)}精修结果（${index + 1}/${resolution.chosen.length}）…`);
        const blob = blobFromBase64(candidate.base64, candidate.mimeType);
        let decoded;
        try {
          decoded = await decodeBounded(blob);
          if (state.cancelled) { decoded.image.close?.(); return; }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(`${tileLocation(tile)}结果图片解码失败：${detail}`);
        }
        if (!decoded.width || !decoded.height) {
          decoded.image.close?.();
          throw new Error(`${tileLocation(tile)}结果图片尺寸无效，无法合成`);
        }
        const position = `${tile.row},${tile.column}`;
        const pixels = decoded.width * decoded.height;
        // Keep a small decoded cache. For large batches retain compressed blobs and
        // decode overflow tiles one at a time once the layout has been verified.
        if (retainedPixels + pixels <= 8 * 1024 * 1024) {
          decodedByPosition.set(position, decoded.image);
          retainedPixels += pixels;
        } else {
          decoded.image.close?.();
          deferred.set(position, blob);
        }
        tiles.push({ ...tile, resultWidth: decoded.width, resultHeight: decoded.height });
        if (Array.isArray(snapshot.images) && snapshot.images.length === 1 && snapshot.assetId) {
          taskResultIdentities.push({
            taskId: tile.taskId,
            runId: snapshot.lastRunId,
            deliveryId: snapshot.lastDeliveryId,
            assetId: snapshot.assetId
          });
        } else {
          taskResultIdentities.push({
            taskId: tile.taskId,
            runId: snapshot.lastRunId,
            deliveryId: snapshot.lastDeliveryId,
            assetId: candidate.assetId
          });
        }
      }
      const planLayout = options => state.batch.padding
        ? policy.buildOverlapLayout(tiles, state.batch, options) : policy.buildStitchLayout(tiles, options);
      let layout = planLayout();
      if (layout.code === "minor_resize_confirmation_required") {
        const adjustmentSummary = layout.resizeAdjustments.map((adjustment) =>
          `${tileLocation(adjustment)}：${adjustment.resultWidth}×${adjustment.resultHeight} → ${adjustment.targetWidth}×${adjustment.targetHeight}`
        ).join("\n");
        const prompt = `检测到部分精修回图与目标网格尺寸存在轻微偏差（宽、高分别检查，最大 4px/边）。\n继续后会轻微缩放有偏差的回图，并按宽、高分别拉伸到目标网格尺寸，以避免拼接缝隙；原始切片和结果都会保留。\n\n${adjustmentSummary}\n\n是否继续合成？`;
        const canConfirm = typeof global.confirm === "function";
        const accepted = canConfirm && global.confirm(prompt) === true;
        if (!accepted) {
          state.blocked = true;
          state.readRetryAvailable = false;
          reportBatchStatus(state, canConfirm
            ? `已取消${manual ? "手动" : "自动"}合成；未保存合成结果，原始切片和结果均已保留。`
            : "当前环境无法显示尺寸调整确认；未执行合成，原始切片和结果均已保留。");
          return;
        }
        layout = planLayout({ allowMinorResize: true });
      }
      if (!layout.ok) {
        state.blocked = true;
        state.readRetryAvailable = true;
        const reason = layout.reason || "切片回图尺寸不兼容，无法无损拼接";
        const message = `AI 精修合成受阻：${reason}；切片、任务和结果均已保留。可修改或更新精修结果后，点击“重新读取批次结果”再试。`;
        reportBatchStatus(state, message);
        toast(reason, "error");
        return;
      }
      if (layout.width > 32767 || layout.height > 32767 || layout.width * layout.height > 100000000) {
        throw new Error(`合成尺寸 ${layout.width} × ${layout.height} 过大，请降低回图分辨率后重试。已保留各格结果`);
      }
      canvas = global.document.createElement("canvas");
      canvas.width = layout.width;
      canvas.height = layout.height;
      const context = canvas.getContext("2d", state.batch.padding ? { willReadFrequently: true } : undefined);
      if (!context) throw new Error("当前浏览器不支持 Canvas 拼接");
      context.imageSmoothingQuality = "high";
      if (manual) context.clearRect(0, 0, layout.width, layout.height);
      for (let index = 0; index < layout.tiles.length; index += 1) {
        if (state.cancelled) return;
        const place = layout.tiles[index];
        const key = `${place.row},${place.column}`;
        let image = decodedByPosition.get(key);
        if (!image && deferred.has(key)) image = (await decodeBounded(deferred.get(key))).image;
        if (!image) throw new Error(`${tileLocation(place)}缺少已解码的精修结果`);
        try {
          if (state.cancelled) return;
          reportBatchStatus(state, `正在拼接第 ${index + 1}/${layout.tiles.length} 格精修结果…`);
          if (state.batch.padding) policy.drawOverlapTile(context, image, place, layout.scale);
          else context.drawImage(image, place.x, place.y, place.width, place.height);
        } finally {
          image.close?.();
          decodedByPosition.delete(key);
          deferred.delete(key);
        }
      }
      reportBatchStatus(state, "正在导出合成 PNG…");
      const blob = await canvasBlob(
        canvas,
        "image/png",
        BATCH_CANVAS_EXPORT_TIMEOUT_MS,
        "合成图片导出超时（60 秒），请点击“重新读取批次结果”以重新尝试合成"
      );
      if (state.cancelled) return;
      canvas = null;
      const filename = `${global.__jsbPolicyUtils?.sanitizeFilename?.(state.batch.sourceTitle || "原图") || "原图"}-AI精修合成-${timestamp()}.png`;
      reportBatchStatus(state, "正在编码最终合成图片数据（Base64）…");
      const imageBase64 = await withBoundedTimeout(
        blobToBase64(blob),
        BATCH_BASE64_TIMEOUT_MS,
        "合成图片 Base64 编码超时（60 秒），请点击“重新读取批次结果”后重试"
      );
      if (state.cancelled || state.completed || state.finalizing || state.saveOutcomeUnknown) return;
      state.finalizingCount = (state.finalizingCount || 0) + 1;
      state.finalizing = true;
      enteredFinalizing = true;
      reportBatchStatus(state, "AI 精修合成结果正在保存…");
      const persisted = await withBoundedTimeout(sendRuntimeMessage({
        type: "COMPLETE_SLICE_REFINEMENT_BATCH",
        projectId: state.batch.projectId,
        batchId: state.batch.id,
        tileResults: taskResultIdentities,
        title: filename,
        mimeType: blob.type || "image/png",
        imageBase64
      }), BATCH_COMPLETE_TIMEOUT_MS,
      "合成图保存确认超时；后台可能仍在保存。请刷新画布核实合成结果，确认前不要取消或重复提交。",
      undefined,
      () => { state.saveOutcomeUnknown = true; });
      if (state.cancelled) return;
      if (persisted?.accepted !== true) throw new Error(persisted?.error || "AI 精修合成结果保存失败，批次仍保留，可重试");
      state.completed = true;
      activeBatches.delete(state.batch.id);
      reportBatchStatus(state, manual
        ? "手动拼接完成；已创建的切片、任务和结果节点均已保留。请检查合成结果。"
        : "AI 精修拼接完成；已创建的切片、任务和结果节点均已保留。请检查接缝、轻微位移和颜色差异。");
      state.onSettled?.();
      toast(manual ? "手动拼接完成。" : "AI 精修拼接完成。请检查接缝、轻微位移和颜色差异。", "success");
    } catch (error) {
      if (!state.cancelled) {
        state.readRetryAvailable = !state.saveOutcomeUnknown;
        state.blocked = state.saveOutcomeUnknown || state.blocked;
        const message = state.saveOutcomeUnknown
          ? "合成图保存确认超时；后台可能仍在保存。请刷新画布核实合成结果，确认前不要取消或重复提交。"
          : error instanceof Error ? error.message : String(error);
        reportBatchStatus(state, state.saveOutcomeUnknown ? message : `AI 精修合成失败：${message}；批次结果仍保留。`);
        toast(message, "error");
      }
    } finally {
      decodedByPosition.forEach(image => image.close?.());
      if (canvas) canvas.width = canvas.height = 0;
      if (manual) state.manualStitching = false;
      else state.stitching = false;
      if (enteredFinalizing) state.finalizingCount = Math.max(0, (state.finalizingCount || 1) - 1);
      state.finalizing = (state.finalizingCount || 0) > 0;
      if (manual && !state.choiceElement?.isConnected) state.manualComposeRequested = false;
      state.onStatus?.(state.lastStatus);
    }
  }

  async function refreshBatchTile(state, tile) {
    state.readVersions ||= new Map();
    const token = Symbol();
    state.readVersions.set(tile.taskId, token);
    const obsolete = () => state.readVersions.get(tile.taskId) !== token || state.cancelled
      || state.completed || projectIdFromLocation() !== state.batch.projectId;
    try {
      if (state.cancelled) return;
      if (projectIdFromLocation() !== state.batch.projectId) return;
      const { snapshot, candidates } = await readPersistedTile(state.batch, tile);
      if (obsolete()) return;
      state.tileSnapshots ||= new Map();
      state.tileSnapshots.set(tile.taskId, snapshot);
      state.readErrors?.delete?.(tile.taskId);
      state.readRetryAvailable = Boolean(state.readErrors?.size);
      if (snapshot.status === "completed" && candidates.length) {
        state.images.set(tile.taskId, { candidates });
        state.reportedFailures?.delete(tile.taskId);
      } else {
        state.images.delete(tile.taskId);
        if (["failed", "manual_action", "cancelled"].includes(snapshot.status) && !state.reportedFailures?.has(tile.taskId)) {
          state.reportedFailures ||= new Set();
          state.reportedFailures.add(tile.taskId);
          toast(`${tileLocation(tile)}精修失败，请检查对应任务卡后重试。`, "error");
        } else if (snapshot.status === "completed" && !state.reportedFailures?.has(tile.taskId)) {
          state.reportedFailures ||= new Set();
          state.reportedFailures.add(tile.taskId);
          toast(`${tileLocation(tile)}任务已完成但没有图片结果，无法合成。`, "error");
        }
      }
      const resolution = resolveBatchResults(state.batch, state.tileSnapshots, state.selectedResults || new Map(), state.cancelled);
      const readError = state.readErrors?.values?.().next?.().value;
      reportBatchStatus(state, readError || batchResultStatus(state.batch, state.tileSnapshots, resolution));
      if (resolution.kind === "choose") renderBatchCandidateChooser(state, resolution.choiceTiles);
      else if (resolution.kind === "ready" && resolution.requiresConfirmation) renderBatchCandidateChooser(state, resolution.choiceTiles);
      else if (resolution.kind === "ready") {
        closeBatchCandidateChooser(state, false);
        await stitchBatch(state);
      } else if (state.choiceElement) closeBatchCandidateChooser(state, true);
    } catch (error) {
      if (obsolete()) return;
      const detail = error instanceof Error ? error.message : String(error);
      const message = `${tileLocation(tile)}结果读取或编码失败：${detail}；可点击“重新读取批次结果”重试。`;
      state.readErrors ||= new Map();
      state.readErrors.set(tile.taskId, message);
      state.readRetryAvailable = true;
      reportBatchStatus(state, message);
      toast(message, "error");
    }
  }

  async function retryBatchRead(state) {
    if (!state || state.cancelled || state.completed || state.finalizing || state.saveOutcomeUnknown || state.readRetryInProgress) return;
    if (state.stitching || state.manualStitching) return;
    state.readVersions?.clear();
    state.readRetryInProgress = true;
    state.readRetryAvailable = false;
    state.blocked = false;
    state.readErrors?.clear?.();
    state.tileSnapshots?.clear?.();
    state.images?.clear?.();
    reportBatchStatus(state, `正在重新读取 ${state.batch.tiles.length} 格精修结果…`);
    try {
      for (const tile of state.batch.tiles) {
        if (state.cancelled || state.completed) break;
        await refreshBatchTile(state, tile);
      }
    } finally {
      state.readRetryInProgress = false;
      state.onStatus?.(state.lastStatus);
    }
  }

  function installBatchMessageListener() {
    if (batchMessagesInstalled || !global.chrome?.runtime?.onMessage?.addListener) return;
    batchMessagesInstalled = true;
    global.chrome.runtime.onMessage.addListener((message) => {
      if (!message || !["TASK_STATUS", "TASK_RESULT", "TASK_ERROR"].includes(message.type)) return false;
      for (const state of activeBatches.values()) {
        if (state.cancelled || message.projectId !== state.batch.projectId || message.projectId !== projectIdFromLocation()) continue;
        const tile = state.batch.tiles.find((item) => item.taskId === message.taskId);
        if (tile) {
          if (typeof invalidateBatchCandidateSelection === "function") invalidateBatchCandidateSelection(state);
          state.tileSnapshots?.delete?.(tile.taskId);
          state.images.delete(tile.taskId);
          state.blocked = false;
          void refreshBatchTile(state, tile);
        }
      }
      return false;
    });
  }

  async function restoreRefinementBatches(projectId = projectIdFromLocation()) {
    if (!projectId) return;
    try {
      const response = await sendRuntimeMessage({ type: "GET_SLICE_REFINEMENT_BATCHES", projectId });
      if (response?.accepted !== true || !Array.isArray(response.batches)) return;
      if (projectIdFromLocation() !== projectId) return;
      for (const batch of response.batches) {
        if (batch.projectId !== projectId || activeBatches.has(batch.id)) continue;
        const state = createBatchState(batch);
        activeBatches.set(batch.id, state);
        for (const tile of batch.tiles) await refreshBatchTile(state, tile);
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    }
  }

  function installProjectBatchRestoreWatcher() {
    if (batchProjectWatcherInstalled || !global.document?.addEventListener) return;
    batchProjectWatcherInstalled = true;
    let currentProjectId = "";
    let observedPicker = null;
    const restoreCurrentProject = () => {
      const projectId = projectIdFromLocation();
      if (!projectId || projectId === currentProjectId) return;
      currentProjectId = projectId;
      for (const [batchId, state] of activeBatches) {
        if (state.batch.projectId !== projectId) {
          if (typeof invalidateBatchCandidateSelection === "function") invalidateBatchCandidateSelection(state);
          activeBatches.delete(batchId);
        }
      }
      void restoreRefinementBatches(projectId);
    };
    global.document.addEventListener("change", (event) => {
      const picker = global.document.querySelector(".project-picker select");
      if (event.target === picker || event.target?.matches?.(".project-picker select")) restoreCurrentProject();
    }, true);
    if (typeof global.MutationObserver === "function") {
      const observer = new global.MutationObserver(() => {
        const picker = global.document.querySelector(".project-picker select");
        if (picker && picker !== observedPicker) {
          observedPicker = picker;
          restoreCurrentProject();
        }
      });
      observer.observe(global.document.body || global.document.documentElement, { childList: true, subtree: true });
    }
    restoreCurrentProject();
  }

  async function createRefinementBatch(source, rendered, sliceNodeIds, operation, refinementPromptOptions, layout) {
    const signal = operation?.controller?.signal;
    throwIfAborted(signal);
    const policy = global.__jsbSlicePolicy;
    const projectId = projectIdFromLocation();
    const sourceNodeId = nodeKey(source.node);
    if (!projectId || !sourceNodeId) throw new Error("当前画布缺少项目或原图节点信息，无法创建 AI 精修任务");
    const batch = {
      id: global.crypto.randomUUID(),
      projectId,
      sourceNodeId,
      sourceTitle: source.title,
      sourceWidth: rendered.width,
      sourceHeight: rendered.height,
      ...(rendered.padding ? { padding: rendered.padding } : {}),
      rows: rendered.files.reduce((max, file) => Math.max(max, file.rect.row + 1), 0),
      cols: rendered.files.reduce((max, file) => Math.max(max, file.rect.column + 1), 0),
      tiles: layout.tiles.map(({ fileIndex }) => {
        const file = rendered.files[fileIndex];
        return {
          sliceNodeId: sliceNodeIds[fileIndex],
          row: file.rect.row,
          column: file.rect.column,
          rect: file.rect
        };
      })
    };
    if (operation) operation.batch = batch;
    if (!policy.normalizeRefinementGrid(batch.rows, batch.cols)) throw new Error("AI 精修最多支持 16 格");
    const tasks = [];
    for (let index = 0; index < batch.tiles.length; index += 1) {
      throwIfAborted(signal);
      const tile = batch.tiles[index];
      tasks.push(await createRefinementTask(tile, batch, projectId, signal, refinementPromptOptions, layout.tiles[index].taskPoint, layout.tiles[index].taskFlowPoint));
    }
    throwIfAborted(signal);
    focusSliceLayout(layout);
    const persisted = await sendRuntimeMessage({ type: "SAVE_SLICE_REFINEMENT_BATCH", projectId, batch });
    if (persisted?.accepted !== true) throw new Error(persisted?.error || "AI 精修批次保存失败，任务未启动");
    batch.tiles = batch.tiles.map((tile, index) => ({ ...tile, taskId: tasks[index].taskId }));
    const state = createBatchState(batch);
    activeBatches.set(batch.id, state);
    if (operation) {
      operation.batchState = state;
      state.onSettled = operation.onBatchSettled;
      operation.onBatchCreated?.(state);
    }
    if (signal?.aborted) {
      await cancelRefinementBatch(state);
      throw abortError();
    }
    const runButtons = tasks.map(({ taskId }, index) => {
      const button = flowNodeById(taskId)?.querySelector("button.run-button");
      if (!button || button.disabled) throw new Error(`${tileLocation(batch.tiles[index])}没有可用的标准任务运行按钮`);
      return button;
    });
    throwIfAborted(signal);
    runButtons.forEach((button) => button.click());
    throwIfAborted(signal);
    return tasks.length;
  }

  async function cancelRefinementBatch(state) {
    if (!state || state.completed || state.saveOutcomeUnknown) return;
    if (state.cancelled) return state.cancelPromise;
    if (state.finalizing) {
      reportBatchStatus(state, "AI 精修合成结果正在保存，取消未生效；请等待保存完成。");
      return false;
    }
    state.cancelled = true;
    state.cancelRequested = true;
    invalidateBatchCandidateSelection(state);
    state.tileSnapshots?.clear?.();
    state.images?.clear?.();
    reportBatchStatus(state, "AI 精修批次正在取消；选择器已关闭，已创建的切片、任务和结果节点均会保留。");
    activeBatches.delete(state.batch.id);
    state.cancelPromise = (async () => {
      let removed;
      let removeError;
      try {
        removed = await sendRuntimeMessage({
          type: "REMOVE_SLICE_REFINEMENT_BATCH",
          projectId: state.batch.projectId,
          batchId: state.batch.id
        });
      } catch (error) {
        removeError = error;
      }
      if (!removeError && removed?.accepted === true && (removed.completed === true || removed.cancelled === false)) {
        state.cancelled = false;
        state.cancelRequested = false;
        state.completed = true;
        activeBatches.delete(state.batch.id);
        reportBatchStatus(state, "合成已完成，取消未生效；已保存的合成图片和原有结果均已保留。");
        return false;
      }
      await Promise.allSettled(state.batch.tiles.map((tile) => sendRuntimeMessage({
        type: "CANCEL_TASK",
        projectId: state.batch.projectId,
        taskId: tile.taskId
      })));
      if (removeError) throw removeError;
      if (removed?.accepted !== true) throw new Error(removed?.error || "AI 精修批次记录删除失败");
    })().catch((error) => {
      state.cancelError = error instanceof Error ? error : new Error(String(error));
      toast(state.cancelError.message, "error");
    }).finally(() => {
      state.cancelSettled = true;
      if (state.completed) reportBatchStatus(state, "合成已完成，取消未生效；已保存的合成图片和原有结果均已保留。");
      else reportBatchStatus(state, state.cancelError
        ? `批次已取消，但记录清理失败：${state.cancelError.message}`
        : "AI 精修批次已取消；已创建的切片、任务和结果节点均已保留。");
      state.onSettled?.();
    });
    return state.cancelPromise;
  }

  function createElement(tag, className, text) {
    const element = global.document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function populateManualAssignments(ui, sources, explicitAssignments = null) {
    while (ui.manualAssignments.firstChild) ui.manualAssignments.firstChild.remove();
    const policy = global.__jsbSlicePolicy;
    const grid = policy.normalizeGrid(ui.rows.value, ui.columns.value);
    if (!grid) return false;
    const explicitMap = Array.isArray(explicitAssignments)
      ? new Map(explicitAssignments.map((item) => [item.id, `${item.row}:${item.column}`]))
      : null;
    const ordered = [...sources].sort((left, right) => left.y - right.y || left.x - right.x);
    const defaultCells = explicitMap && explicitMap.size === sources.length
      ? explicitMap
      : new Map(ordered.map((source, index) => [source.id, `${Math.floor(index / grid.cols)}:${index % grid.cols}`]));
    sources.forEach((source) => {
      const label = createElement("label", "jsb-slice-panel__field", source.title || "图片");
      const select = createElement("select");
      select.dataset.imageId = source.id;
      for (let index = 0; index < grid.count; index += 1) {
        const row = Math.floor(index / grid.cols);
        const column = index % grid.cols;
        const option = createElement("option", "", `第 ${row + 1} 行第 ${column + 1} 列`);
        option.value = `${row}:${column}`;
        option.selected = defaultCells.get(source.id) === option.value;
        select.append(option);
      }
      select.value = defaultCells.get(source.id) || "";
      label.append(select);
      ui.manualAssignments.append(label);
    });
    return true;
  }

  function createPanel() {
    panelSelectionCleanup?.();
    panelSelectionCleanup = null;
    global.document.querySelector("[data-jsb-slice-panel]")?.remove?.();
    const panel = createElement("aside", "jsb-slice-panel");
    panel.dataset.jsbSlicePanel = "1";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "网格切片");

    const header = createElement("div", "jsb-slice-panel__header");
    header.append(createElement("strong", "jsb-slice-panel__title", "✂ 网格切片"));
    const close = createElement("button", "jsb-slice-panel__close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭切片面板");
    close.onclick = () => {
      panel.remove();
      panelSelectionCleanup?.();
      panelSelectionCleanup = null;
    };
    header.append(close);

    const hint = createElement("div", "jsb-slice-panel__hint", "选择一个图片/结果节点，按行 × 列均分。原图不会被修改。");
    const grid = createElement("div", "jsb-slice-panel__grid");
    const rowLabel = createElement("label", "jsb-slice-panel__field", "行数");
    const rows = createElement("input");
    rows.type = "number"; rows.min = "1"; rows.max = "10"; rows.step = "1"; rows.value = "2";
    rows.dataset.jsbSliceRows = "1";
    rowLabel.append(rows);
    const columnLabel = createElement("label", "jsb-slice-panel__field", "列数");
    const columns = createElement("input");
    columns.type = "number"; columns.min = "1"; columns.max = "10"; columns.step = "1"; columns.value = "2";
    columns.dataset.jsbSliceColumns = "1";
    columnLabel.append(columns);
    grid.append(rowLabel, columnLabel);

    const manualToolbar = createElement("div", "jsb-slice-panel__manual-toolbar");
    manualToolbar.hidden = true;
    const arrangeByName = createElement("button", "jsb-slice-panel__chip", "按文件名排格");
    arrangeByName.type = "button";
    arrangeByName.dataset.jsbManualArrange = "filename";
    const arrangeByCanvas = createElement("button", "jsb-slice-panel__chip", "按画布位置排格");
    arrangeByCanvas.type = "button";
    arrangeByCanvas.dataset.jsbManualArrange = "canvas";
    const swapAxes = createElement("button", "jsb-slice-panel__chip", "行列互换");
    swapAxes.type = "button";
    swapAxes.dataset.jsbManualArrange = "swap-axes";
    manualToolbar.append(arrangeByName, arrangeByCanvas, swapAxes);

    const manualGrid = createElement("div", "jsb-slice-panel__manual-grid");
    manualGrid.hidden = true;

    const manualAssignments = createElement("div", "jsb-slice-panel__manual-assignments");
    manualAssignments.hidden = true;

    const manualOptions = createElement("div", "jsb-slice-panel__manual-options");
    manualOptions.hidden = true;

    const scaleModeLabel = createElement("label", "jsb-slice-panel__field", "尺寸对齐方式");
    const scaleMode = createElement("select");
    scaleMode.dataset.jsbManualScaleMode = "1";
    [
      ["fit", "自动缩放对齐网格（推荐，消除缝隙）"],
      ["original", "原像素不缩放（左上对齐，保留原尺寸）"]
    ].forEach(([value, labelText]) => {
      const opt = createElement("option", "", labelText);
      opt.value = value;
      scaleMode.append(opt);
    });
    scaleModeLabel.append(scaleMode);

    const seamGroup = createElement("div", "jsb-slice-panel__seam-group");
    seamGroup.append(createElement("div", "jsb-slice-panel__section-label", "接缝处理（可多选，一次出图对比效果）"));

    const seamNoneRow = createElement("div", "jsb-slice-panel__seam-row");
    const seamNoneLabel = createElement("label", "jsb-slice-panel__check");
    const seamNone = createElement("input");
    seamNone.type = "checkbox";
    seamNone.checked = true;
    seamNone.dataset.jsbManualSeam = "none";
    seamNoneLabel.append(seamNone, createElement("span", "", "无缝紧贴（无羽化）"));
    seamNoneRow.append(seamNoneLabel);

    const seamSoftenRow = createElement("div", "jsb-slice-panel__seam-row");
    const seamSoftenLabel = createElement("label", "jsb-slice-panel__check");
    const seamSoften = createElement("input");
    seamSoften.type = "checkbox";
    seamSoften.checked = false;
    seamSoften.dataset.jsbManualSeam = "soften";
    seamSoftenLabel.append(seamSoften, createElement("span", "", "接缝轻微柔化（无重叠）"));
    const softenRadiusWrap = createElement("label", "jsb-slice-panel__inline-num");
    const softenRadius = createElement("input");
    softenRadius.type = "number"; softenRadius.min = "2"; softenRadius.max = "24"; softenRadius.step = "1"; softenRadius.value = "6";
    softenRadius.dataset.jsbManualSoftenRadius = "1";
    softenRadiusWrap.append(createElement("span", "", "宽度"), softenRadius, createElement("span", "", "px"));
    seamSoftenRow.append(seamSoftenLabel, softenRadiusWrap);

    const seamOverlapRow = createElement("div", "jsb-slice-panel__seam-row");
    const seamOverlapLabel = createElement("label", "jsb-slice-panel__check");
    const seamOverlap = createElement("input");
    seamOverlap.type = "checkbox";
    seamOverlap.checked = false;
    seamOverlap.dataset.jsbManualSeam = "overlap";
    seamOverlapLabel.append(seamOverlap, createElement("span", "", "重叠像素羽化（带重叠）"));
    const overlapPxWrap = createElement("label", "jsb-slice-panel__inline-num");
    const overlapPx = createElement("input");
    overlapPx.type = "number"; overlapPx.min = "1"; overlapPx.max = "256"; overlapPx.step = "1"; overlapPx.value = "32";
    overlapPx.dataset.jsbManualOverlapPx = "1";
    overlapPxWrap.append(createElement("span", "", "重叠"), overlapPx, createElement("span", "", "px"));
    seamOverlapRow.append(seamOverlapLabel, overlapPxWrap);

    seamGroup.append(seamNoneRow, seamSoftenRow, seamOverlapRow);
    manualOptions.append(scaleModeLabel, seamGroup);

    const manualWarning = createElement("div", "jsb-slice-panel__manual-warning");
    manualWarning.hidden = true;

    const manualPreview = createElement("div", "jsb-slice-panel__preview");
    manualPreview.hidden = true;
    const previewHeader = createElement("div", "jsb-slice-panel__preview-bar");
    const previewTabs = createElement("div", "jsb-slice-panel__preview-tabs");
    const previewTabButtons = {};
    [
      ["none", "无缝"],
      ["soften", "柔化"],
      ["overlap", "重叠"]
    ].forEach(([mode, labelText]) => {
      const btn = createElement("button", "jsb-slice-panel__tab", labelText);
      btn.type = "button";
      btn.dataset.jsbPreviewMode = mode;
      previewTabButtons[mode] = btn;
      previewTabs.append(btn);
    });
    const previewTools = createElement("div", "jsb-slice-panel__preview-tools");
    const previewZoomFit = createElement("button", "jsb-slice-panel__tab is-active", "适应");
    previewZoomFit.type = "button";
    previewZoomFit.dataset.jsbPreviewZoom = "fit";
    const previewZoom100 = createElement("button", "jsb-slice-panel__tab", "100%");
    previewZoom100.type = "button";
    previewZoom100.dataset.jsbPreviewZoom = "actual";
    const previewGuideLabel = createElement("label", "jsb-slice-panel__guide-check");
    const previewGuide = createElement("input");
    previewGuide.type = "checkbox";
    previewGuide.checked = true;
    previewGuide.dataset.jsbPreviewGuide = "1";
    previewGuideLabel.append(previewGuide, createElement("span", "", "接缝线"));
    previewTools.append(previewZoomFit, previewZoom100, previewGuideLabel);
    previewHeader.append(previewTabs, previewTools);

    const previewViewport = createElement("div", "jsb-slice-panel__preview-viewport");
    const previewCanvas = createElement("canvas", "jsb-slice-panel__preview-canvas");
    previewViewport.append(previewCanvas);
    const previewMeta = createElement("div", "jsb-slice-panel__preview-meta", "正在准备预览…");
    manualPreview.append(previewHeader, previewViewport, previewMeta);

    const manualSelectedHint = createElement("div", "jsb-slice-panel__hint jsb-slice-panel__manual-selected-hint", "请先多选至少 2 张图片或结果节点，再手动分配网格位置。");

    const outputs = createElement("div", "jsb-slice-panel__outputs");
    const zipLabel = createElement("label", "jsb-slice-panel__check");
    const zip = createElement("input"); zip.type = "checkbox"; zip.checked = true; zip.dataset.jsbSliceZip = "1"; zip.setAttribute("data-jsb-slice-zip", "1");
    zipLabel.append(zip, createElement("span", "", "导出切片 ZIP"));
    const nodesLabel = createElement("label", "jsb-slice-panel__check");
    const nodes = createElement("input"); nodes.type = "checkbox"; nodes.checked = true; nodes.dataset.jsbSliceNodes = "1"; nodes.setAttribute("data-jsb-slice-nodes", "1");
    nodesLabel.append(nodes, createElement("span", "", "生成画布切片节点"));
    const aiLabel = createElement("label", "jsb-slice-panel__check jsb-slice-panel__check--ai");
    const ai = createElement("input"); ai.type = "checkbox"; ai.checked = false; ai.dataset.jsbSliceAi = "1"; ai.setAttribute("data-jsb-slice-ai", "1");
    aiLabel.append(ai, createElement("span", "", "逐块 AI 精修并合成"));
    outputs.append(zipLabel, nodesLabel, aiLabel);

    const refinementOptions = createElement("div", "jsb-slice-panel__refinement-options");
    refinementOptions.hidden = true;
    const templateLabel = createElement("label", "jsb-slice-panel__field", "精修用途");
    const promptTemplate = createElement("select");
    promptTemplate.dataset.jsbSliceTemplate = "1";
    [
      ["general", "通用高清精修（默认）"],
      ["commercialProduct", "商业商品摄影精修"],
      ["ecommercePoster", "电商海报整体精修"],
      ["text", "文字清晰修复"],
      ["artifacts", "画面瑕疵修复"],
      ["custom", "自定义"],
    ].forEach(([value, label]) => {
      const option = createElement("option", "", label);
      option.value = value;
      promptTemplate.append(option);
    });
    templateLabel.append(promptTemplate);
    const customGoalLabel = createElement("label", "jsb-slice-panel__field jsb-slice-panel__custom-goal", "自定义精修目标");
    const customGoal = createElement("textarea");
    customGoal.rows = 3;
    customGoal.placeholder = "自定义提示词将原样发送，仅引用当前切片图片";
    customGoal.dataset.jsbSliceCustomGoal = "1";
    customGoalLabel.append(customGoal);
    customGoalLabel.hidden = true;
    const overlapLabel = createElement("label", "jsb-slice-panel__check");
    const overlap = createElement("input");
    overlap.type = "checkbox";
    overlap.dataset.jsbSliceOverlap = "1";
    overlapLabel.append(overlap, createElement("span", "", "重叠切片，柔化接缝"));
    refinementOptions.append(templateLabel, customGoalLabel, overlapLabel);

    const aiHint = createElement("div", "jsb-slice-panel__hint jsb-slice-panel__ai-hint", "AI 会逐块改图，可能有轻微偏移或接缝差异；完成后请检查。AI 模式会自动保留画布切片节点。");
    aiHint.hidden = true;

    const status = createElement("div", "jsb-slice-panel__status", "读取选中图片尺寸中…");
    const actions = createElement("div", "jsb-slice-panel__actions");
    const run = createElement("button", "jsb-slice-panel__run", "开始切片");
    run.type = "button";
    const manualSelected = createElement("button", "jsb-slice-panel__run jsb-slice-panel__manual-selected", "手动合成所选图片");
    manualSelected.type = "button";
    manualSelected.disabled = true;
    const manual = createElement("button", "jsb-slice-panel__run jsb-slice-panel__manual-batch", "手动合成当前批次");
    manual.type = "button";
    manual.hidden = true;
    const retry = createElement("button", "jsb-slice-panel__run jsb-slice-panel__retry", "重新读取批次结果");
    retry.type = "button";
    retry.hidden = true;
    const cancel = createElement("button", "jsb-slice-panel__cancel", "取消当前操作");
    cancel.type = "button";
    cancel.hidden = true;
    actions.append(run, manualSelected, manual, retry, cancel);

    const composeLayout = createElement("div", "jsb-slice-panel__compose-layout");
    const composeControls = createElement("div", "jsb-slice-panel__compose-controls");
    composeControls.append(hint, grid, manualToolbar, manualGrid, manualAssignments, manualOptions, manualWarning, manualSelectedHint, outputs, refinementOptions, aiHint, status);
    composeLayout.append(composeControls, manualPreview);

    panel.append(header, composeLayout, actions);
    (global.document.body || global.document.documentElement).append(panel);
    return {
      panel, close, hint, rows, columns, zip, zipLabel, nodes, ai, nodesLabel, outputs,
      manualAssignments, manualSelectedHint, manualSelected, refinementOptions, overlap,
      promptTemplate, customGoalLabel, customGoal, aiHint, status, run, manual, retry, cancel,
      manualToolbar, arrangeByName, arrangeByCanvas, swapAxes, manualGrid, manualOptions,
      scaleMode, seamNone, seamSoften, softenRadius, seamOverlap, overlapPx, manualWarning,
      manualPreview, previewTabButtons, previewZoomFit, previewZoom100, previewGuide,
      previewViewport, previewCanvas, previewMeta
    };
  }

  function activeBatchForCurrentProject() {
    const projectId = projectIdFromLocation();
    return [...activeBatches.values()].find((state) => state.batch.projectId === projectId && !state.completed && !state.cancelled) || null;
  }

  function connectManualBatchAction(manual, state) {
    if (!manual) return () => {};
    manual.textContent = "手动合成当前批次";
    manual.hidden = false;
    manual.onclick = () => {
      if (manual.disabled || state.stitching || state.manualStitching || state.finalizing || state.saveOutcomeUnknown || state.completed || state.cancelled) return;
      state.manualComposeRequested = true;
      state.runManualCompose = true;
      void stitchBatch(state);
    };
    const update = () => {
      manual.disabled = Boolean(state.stitching || state.manualStitching || state.finalizing || state.saveOutcomeUnknown || state.completed || state.cancelled);
    };
    update();
    return update;
  }

  function connectBatchMonitor(ui, state) {
    const status = ui.status || ui.panel.querySelector(".jsb-slice-panel__status");
    const cancel = ui.cancel || ui.panel.querySelector(".jsb-slice-panel__cancel");
    const run = ui.run || ui.panel.querySelector(".jsb-slice-panel__run");
    const manual = ui.manual || ui.panel.querySelector(".jsb-slice-panel__manual-batch");
    const retry = ui.retry || ui.panel.querySelector(".jsb-slice-panel__retry");
    const hint = ui.panel.querySelector(".jsb-slice-panel__hint");
    ui.panel.classList?.remove?.("jsb-slice-panel--compose");
    [
      ui.panel.querySelector(".jsb-slice-panel__grid"),
      ui.panel.querySelector(".jsb-slice-panel__manual-toolbar"),
      ui.panel.querySelector(".jsb-slice-panel__manual-grid"),
      ui.panel.querySelector(".jsb-slice-panel__manual-assignments"),
      ui.panel.querySelector(".jsb-slice-panel__manual-options"),
      ui.panel.querySelector(".jsb-slice-panel__manual-warning"),
      ui.panel.querySelector(".jsb-slice-panel__preview"),
      ui.panel.querySelector(".jsb-slice-panel__outputs"),
      ui.panel.querySelector(".jsb-slice-panel__refinement-options"),
      ui.panel.querySelector(".jsb-slice-panel__ai-hint"),
      ui.panel.querySelector(".jsb-slice-panel__manual-selected-hint"),
      ui.panel.querySelector(".jsb-slice-panel__manual-selected")
    ].forEach((element) => { if (element) element.hidden = true; });
    if (hint) hint.textContent = "当前项目的逐块 AI 精修批次仍在处理；只要每格已有可用结果，也可以立即手动拼接。多个候选仍需逐格确认。";
    if (run) run.hidden = true;
    const updateManualBatchAction = connectManualBatchAction(manual, state);
    if (status) status.textContent = state.lastStatus || `AI 精修处理中：已完成 0/${state.batch.tiles.length} 格，暂不合成。`;
    const updateBatchControls = () => {
      if (retry) {
        retry.hidden = !state.readRetryAvailable || state.completed || state.cancelled;
        retry.disabled = Boolean(state.readRetryInProgress || state.finalizing || state.saveOutcomeUnknown);
        retry.onclick = () => { void retryBatchRead(state); };
      }
      updateManualBatchAction();
      if (cancel) {
        cancel.hidden = Boolean(state.completed || (state.cancelled && state.cancelSettled));
        cancel.textContent = state.saveOutcomeUnknown ? "请刷新核实结果" : state.finalizing ? "正在保存…" : state.cancelRequested ? "正在取消…" : "取消精修批次";
        cancel.disabled = Boolean(state.saveOutcomeUnknown || state.cancelRequested || state.finalizing || state.completed || state.cancelled);
      }
    };
    if (cancel) {
      cancel.hidden = false;
      updateBatchControls();
      cancel.onclick = async () => {
        if (state.cancelled || state.finalizing || state.saveOutcomeUnknown) return;
        cancel.disabled = true;
        cancel.textContent = "正在取消…";
        if (state.onCancel) await state.onCancel();
        else await cancelRefinementBatch(state);
        if (status) status.textContent = state.completed
          ? "合成已完成，取消未生效；已保存的合成图片和原有结果均已保留。"
          : state.cancelError
            ? `取消请求已发出，但批次记录清理失败：${state.cancelError.message}`
            : "AI 精修批次已取消；已创建的切片、任务和结果节点均已保留。";
      };
    }
    state.onStatus = (message) => {
      if (status) status.textContent = message;
      updateBatchControls();
    };
  }

  function openBatchMonitor(state) {
    let panel = global.document.querySelector("[data-jsb-slice-panel]");
    if (!panel) {
      const ui = createPanel();
      panel = ui.panel;
      connectBatchMonitor(ui, state);
    } else {
      connectBatchMonitor({ panel }, state);
    }
    return panel;
  }

  function openManualComposePanel(sources) {
    const ui = createPanel();
    const policy = global.__jsbSlicePolicy;
    const enhanced = Boolean(
      ui.manualOptions && ui.manualGrid && ui.manualPreview
      && typeof policy?.inferManualComposeGrid === "function"
    );
    ui.outputs.hidden = true;
    ui.refinementOptions.hidden = true;
    ui.aiHint.hidden = true;
    ui.manualSelected.hidden = true;
    ui.manualSelectedHint.hidden = true;
    ui.manualAssignments.hidden = enhanced;
    if (enhanced) {
      ui.panel.classList?.add?.("jsb-slice-panel--compose");
      ui.manualToolbar.hidden = false;
      ui.manualGrid.hidden = false;
      ui.manualOptions.hidden = false;
      ui.manualPreview.hidden = false;
    }

    const inferred = enhanced && typeof policy?.inferManualComposeGrid === "function"
      ? policy.inferManualComposeGrid(sources)
      : null;
    if (inferred) {
      ui.rows.value = String(inferred.rows);
      ui.columns.value = String(inferred.cols);
    }

    let arrangeNote = inferred?.matchedByFilename
      ? `已按文件名自动识别为 ${inferred.rows}×${inferred.cols} 网格`
      : inferred
        ? `已按画布位置排为 ${inferred.rows}×${inferred.cols} 网格`
        : "";
    ui.hint.textContent = enhanced
      ? `已选择 ${sources.length} 张切片（${arrangeNote}）。点击两格或直接拖拽即可互换位置，原节点保留。`
      : `已选择 ${sources.length} 张图片或结果；设置行列后，可逐张指定网格位置。原节点会保留。`;
    ui.run.textContent = "拼接所选图片";

    const sourceById = new Map(sources.map((source) => [source.id, source]));
    let swapSourceId = null;
    let previewMode = "none";
    let previewZoom = "fit";
    let previewTimer = 0;
    let decodeAborted = false;
    const decodeController = enhanced && typeof global.AbortController === "function" ? new global.AbortController() : null;
    const decodedCache = new Map();
    let decodeError = "";
    let decodeDone = false;

    const releaseDecodedCache = () => {
      decodeAborted = true;
      if (previewTimer) {
        global.clearTimeout?.(previewTimer);
        previewTimer = 0;
      }
      decodeController?.abort?.();
      decodedCache.forEach((bitmap) => bitmap?.close?.());
      decodedCache.clear();
    };
    if (enhanced) {
      panelSelectionCleanup = releaseDecodedCache;
    }

    const setCancelButton = (visible, label, disabled = false) => {
      ui.cancel.hidden = !visible;
      ui.cancel.textContent = label;
      ui.cancel.disabled = disabled;
    };
    const assignments = () => [...ui.manualAssignments.querySelectorAll("select")].map((select) => {
      const [row, column] = String(select.value || "").split(":").map(Number);
      return { id: select.dataset.imageId, row, column };
    });
    const currentScaleMode = () => (enhanced && ui.scaleMode?.value === "original" ? "original" : enhanced ? "fit" : "original");
    const currentSoftenRadius = () => Math.max(2, Math.min(24, Math.round(Number(ui.softenRadius?.value) || 6)));
    const currentOverlapPx = () => Math.round(Number(ui.overlapPx?.value) || 32);
    const checkedSeamModes = () => {
      if (!enhanced) return ["none"];
      const modes = [];
      if (ui.seamNone?.checked) modes.push("none");
      if (ui.seamSoften?.checked) modes.push("soften");
      if (ui.seamOverlap?.checked) modes.push("overlap");
      return modes;
    };
    const plan = () => policy.planManualCompose({
      rows: ui.rows.value,
      cols: ui.columns.value,
      images: sources.map(({ id, x, y, width, height }) => ({ id, x, y, width, height })),
      assignments: assignments(),
      scaleMode: currentScaleMode()
    });

    const swapImages = (idA, idB) => {
      if (!idA || !idB || idA === idB) return;
      const selects = [...ui.manualAssignments.querySelectorAll("select")];
      const selectA = selects.find((el) => el.dataset.imageId === idA);
      const selectB = selects.find((el) => el.dataset.imageId === idB);
      if (!selectA || !selectB) return;
      const tmp = selectA.value;
      selectA.value = selectB.value;
      selectB.value = tmp;
      swapSourceId = null;
      update();
    };

    const renderThumbnailGrid = (layout) => {
      if (!enhanced || !ui.manualGrid) return;
      while (ui.manualGrid.firstChild) ui.manualGrid.firstChild.remove();
      const grid = policy.normalizeGrid(ui.rows.value, ui.columns.value);
      if (!grid || grid.count !== sources.length) {
        if (ui.manualGrid.style) ui.manualGrid.style.gridTemplateColumns = "";
        return;
      }
      if (ui.manualGrid.style) ui.manualGrid.style.gridTemplateColumns = `repeat(${Math.min(grid.cols, 5)}, minmax(0, 1fr))`;
      const warningById = new Map((layout?.aspectWarnings || []).map((w) => [w.id, w]));
      const current = assignments().sort((a, b) => a.row - b.row || a.column - b.column);
      current.forEach((entry) => {
        const source = sourceById.get(entry.id);
        if (!source) return;
        const card = createElement("button", "jsb-slice-panel__tile-card");
        card.type = "button";
        card.draggable = true;
        card.dataset.imageId = source.id;
        card.dataset.cell = `${entry.row}:${entry.column}`;
        card.title = `${source.title || "图片"}（${source.width}×${source.height}）— 点击两格或拖拽互换`;
        if (swapSourceId === source.id) card.classList?.add?.("is-swap-source");
        const warn = warningById.get(source.id);
        if (warn) card.classList?.add?.("is-warn");

        const badge = createElement("span", "jsb-slice-panel__tile-badge", `${entry.row + 1}-${entry.column + 1}`);
        const thumbWrap = createElement("span", "jsb-slice-panel__tile-thumb");
        const img = createElement("img");
        img.src = source.src;
        img.alt = source.title || `第${entry.row + 1}行第${entry.column + 1}列`;
        img.draggable = false;
        thumbWrap.append(img);

        const caption = createElement("span", "jsb-slice-panel__tile-caption", source.title || "图片");
        const metaText = warn
          ? `${source.width}×${source.height} · 比例差 ${warn.aspectDeltaPct}%`
          : `${source.width}×${source.height}`;
        const meta = createElement("span", "jsb-slice-panel__tile-meta", metaText);

        card.append(badge, thumbWrap, caption, meta);
        card.addEventListener("click", () => {
          if (!swapSourceId) {
            swapSourceId = source.id;
            renderThumbnailGrid(plan());
            ui.status.textContent = `已选中第 ${entry.row + 1} 行第 ${entry.column + 1} 列，请点击另一格互换位置（再次点击取消）。`;
          } else if (swapSourceId === source.id) {
            swapSourceId = null;
            update();
          } else {
            swapImages(swapSourceId, source.id);
          }
        });
        card.addEventListener("dragstart", (event) => {
          event.dataTransfer?.setData?.("text/plain", source.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
          card.classList?.add?.("is-dragging");
        });
        card.addEventListener("dragend", () => {
          card.classList?.remove?.("is-dragging");
          ui.manualGrid.querySelectorAll?.(".is-drag-over")?.forEach((el) => el.classList?.remove?.("is-drag-over"));
        });
        card.addEventListener("dragover", (event) => {
          event.preventDefault?.();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          card.classList?.add?.("is-drag-over");
        });
        card.addEventListener("dragleave", () => {
          card.classList?.remove?.("is-drag-over");
        });
        card.addEventListener("drop", (event) => {
          event.preventDefault?.();
          card.classList?.remove?.("is-drag-over");
          const fromId = event.dataTransfer?.getData?.("text/plain");
          if (fromId && fromId !== source.id) swapImages(fromId, source.id);
        });
        ui.manualGrid.append(card);
      });
    };

    const drawLivePreview = (centerSeam = false) => {
      if (!enhanced || !ui.previewCanvas) return;
      Object.entries(ui.previewTabButtons || {}).forEach(([mode, btn]) => {
        btn.classList?.toggle?.("is-active", mode === previewMode);
      });
      ui.previewZoomFit?.classList?.toggle?.("is-active", previewZoom === "fit");
      ui.previewZoom100?.classList?.toggle?.("is-active", previewZoom === "actual");
      ui.previewViewport?.classList?.toggle?.("is-zoom-actual", previewZoom === "actual");

      const layout = plan();
      if (!layout.ok) {
        ui.previewMeta.textContent = layout.reason || "请先调整有效网格";
        return;
      }
      if (decodeError) {
        ui.previewMeta.textContent = `预览读取失败：${decodeError}`;
        return;
      }
      if (!decodeDone || decodedCache.size < sources.length) {
        ui.previewMeta.textContent = `正在加载原图预览（${decodedCache.size}/${sources.length}）…`;
        return;
      }
      if (!Array.isArray(layout.cells) || !Array.isArray(layout.columnWidths) || !Array.isArray(layout.rowHeights)
        || !Array.isArray(layout.columnOffsets) || !Array.isArray(layout.rowOffsets)) {
        return;
      }

      let activeMode = previewMode;
      let overlapLayout = null;
      if (activeMode === "overlap") {
        overlapLayout = policy.planManualOverlapLayout?.(layout, currentOverlapPx());
        if (!overlapLayout?.ok) {
          ui.previewMeta.textContent = `重叠预览不可用：${overlapLayout?.reason || "参数无效"}`;
          return;
        }
      }

      const fullW = overlapLayout ? overlapLayout.width : layout.width;
      const fullH = overlapLayout ? overlapLayout.height : layout.height;
      const maxEdge = previewZoom === "actual" ? 4096 : 960;
      const scale = Math.min(1, maxEdge / Math.max(1, fullW, fullH));
      const pW = Math.max(1, Math.round(fullW * scale));
      const pH = Math.max(1, Math.round(fullH * scale));

      const canvas = ui.previewCanvas;
      canvas.width = pW;
      canvas.height = pH;
      const ctx = canvas.getContext?.("2d", { willReadFrequently: true }) || canvas.getContext?.("2d");
      if (!ctx) return;
      if ("imageSmoothingEnabled" in ctx) ctx.imageSmoothingEnabled = true;
      if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
      ctx.clearRect?.(0, 0, pW, pH);

      const resizeIds = new Set((layout.resizeAdjustments || []).map((adj) => adj.id));
      let seamCols = [];
      let seamRows = [];

      if (activeMode === "overlap" && overlapLayout) {
        const canOverlapDraw = typeof ctx.save === "function" && typeof ctx.restore === "function"
          && typeof ctx.beginPath === "function" && typeof ctx.rect === "function"
          && typeof ctx.clip === "function" && typeof ctx.getImageData === "function"
          && typeof ctx.putImageData === "function";
        if (!canOverlapDraw) return;
        const scaledOverlap = Math.max(1, Math.round(overlapLayout.overlapPx * scale));
        const colW = layout.columnWidths.map((w) => Math.max(1, Math.round(w * scale)));
        const rowH = layout.rowHeights.map((h) => Math.max(1, Math.round(h * scale)));
        const scaledColOffsets = [];
        const scaledRowOffsets = [];
        for (let c = 0; c < layout.cols; c += 1) {
          scaledColOffsets[c] = c ? scaledColOffsets[c - 1] + colW[c - 1] - scaledOverlap : 0;
        }
        for (let r = 0; r < layout.rows; r += 1) {
          scaledRowOffsets[r] = r ? scaledRowOffsets[r - 1] + rowH[r - 1] - scaledOverlap : 0;
        }
        const opW = Math.max(1, colW.reduce((a, b) => a + b, 0) - Math.max(0, layout.cols - 1) * scaledOverlap);
        const opH = Math.max(1, rowH.reduce((a, b) => a + b, 0) - Math.max(0, layout.rows - 1) * scaledOverlap);
        canvas.width = opW;
        canvas.height = opH;
        ctx.clearRect?.(0, 0, opW, opH);
        seamCols = scaledColOffsets.slice(1).map((x) => x + Math.round(scaledOverlap / 2));
        seamRows = scaledRowOffsets.slice(1).map((y) => y + Math.round(scaledOverlap / 2));

        for (const cell of layout.cells) {
          const img = decodedCache.get(cell.id);
          if (!img) continue;
          const x = scaledColOffsets[cell.column];
          const y = scaledRowOffsets[cell.row];
          const w = colW[cell.column];
          const h = rowH[cell.row];
          const drawW = layout.scaleMode === "fit" || resizeIds.has(cell.id) ? w : Math.max(1, Math.round(cell.width * scale));
          const drawH = layout.scaleMode === "fit" || resizeIds.has(cell.id) ? h : Math.max(1, Math.round(cell.height * scale));
          const leftBand = cell.column > 0 ? Math.min(scaledOverlap, w) : 0;
          const topBand = cell.row > 0 ? Math.min(scaledOverlap, h) : 0;
          const rightBand = cell.column + 1 < layout.cols ? Math.min(scaledOverlap, w) : 0;
          const top = topBand > 0 ? ctx.getImageData(x, y, w, topBand) : null;
          const left = leftBand > 0 && h > topBand ? ctx.getImageData(x, y + topBand, leftBand, h - topBand) : null;
          ctx.save();
          try {
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
            ctx.clearRect?.(x, y, w, h);
            ctx.drawImage(img, x, y, drawW, drawH);
          } finally {
            ctx.restore();
          }
          const place = { width: w, leftBand, topBand, rightBand };
          if (top && policy.blendOverlapStrip) {
            const pixels = ctx.getImageData(x, y, top.width, top.height);
            policy.blendOverlapStrip(top, pixels, place, 0);
            ctx.putImageData(pixels, x, y);
          }
          if (left && policy.blendOverlapStrip) {
            const pixels = ctx.getImageData(x, y + topBand, left.width, left.height);
            policy.blendOverlapStrip(left, pixels, place, topBand);
            ctx.putImageData(pixels, x, y + topBand);
          }
        }
      } else {
        const scaledColOffsets = layout.columnOffsets.map((x) => Math.round(x * scale));
        const scaledRowOffsets = layout.rowOffsets.map((y) => Math.round(y * scale));
        seamCols = scaledColOffsets.slice(1);
        seamRows = scaledRowOffsets.slice(1);
        for (const cell of layout.cells) {
          const img = decodedCache.get(cell.id);
          if (!img) continue;
          const dx = Math.round(cell.x * scale);
          const dy = Math.round(cell.y * scale);
          const targetW = layout.scaleMode === "fit" || resizeIds.has(cell.id) ? layout.columnWidths[cell.column] : cell.width;
          const targetH = layout.scaleMode === "fit" || resizeIds.has(cell.id) ? layout.rowHeights[cell.row] : cell.height;
          const dw = Math.max(1, Math.round((cell.x + targetW) * scale) - dx);
          const dh = Math.max(1, Math.round((cell.y + targetH) * scale) - dy);
          ctx.drawImage(img, dx, dy, dw, dh);
        }
        if (activeMode === "soften" && policy.softenSeamBands
          && typeof ctx.getImageData === "function" && typeof ctx.putImageData === "function") {
          const scaledRadius = Math.max(2, Math.round(currentSoftenRadius() * scale));
          const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          policy.softenSeamBands(imageData, {
            columnOffsets: scaledColOffsets,
            rowOffsets: scaledRowOffsets,
            radius: scaledRadius
          });
          ctx.putImageData(imageData, 0, 0);
        }
      }

      if (ui.previewGuide?.checked && typeof ctx.beginPath === "function" && typeof ctx.moveTo === "function"
        && typeof ctx.lineTo === "function" && typeof ctx.stroke === "function") {
        ctx.save?.();
        ctx.strokeStyle = "rgba(255, 74, 172, 0.85)";
        ctx.lineWidth = 1;
        ctx.setLineDash?.([5, 4]);
        seamCols.forEach((sx) => {
          ctx.beginPath();
          ctx.moveTo(sx + 0.5, 0);
          ctx.lineTo(sx + 0.5, canvas.height);
          ctx.stroke();
        });
        seamRows.forEach((sy) => {
          ctx.beginPath();
          ctx.moveTo(0, sy + 0.5);
          ctx.lineTo(canvas.width, sy + 0.5);
          ctx.stroke();
        });
        ctx.restore?.();
      }

      if (centerSeam && previewZoom === "actual" && ui.previewViewport) {
        const focusX = seamCols[0] ?? Math.round(canvas.width / 2);
        const focusY = seamRows[0] ?? Math.round(canvas.height / 2);
        ui.previewViewport.scrollLeft = Math.max(0, focusX - Math.round((ui.previewViewport.clientWidth || 0) / 2));
        ui.previewViewport.scrollTop = Math.max(0, focusY - Math.round((ui.previewViewport.clientHeight || 0) / 2));
      }

      const modeName = activeMode === "none"
        ? "无缝紧贴"
        : activeMode === "soften"
          ? `接缝柔化 ${currentSoftenRadius()}px`
          : `重叠羽化 ${currentOverlapPx()}px`;
      const zoomLabel = previewZoom === "actual"
        ? (scale < 1 ? `放大查缝（${Math.round(scale * 100)}%，按住拖曳平移）` : "100% 原像素（按住拖曳平移）")
        : "适应窗口";
      ui.previewMeta.textContent = `${modeName} · 成品 ${fullW} × ${fullH} · ${zoomLabel}`;
    };

    const schedulePreview = (centerSeam = false) => {
      if (!enhanced) return;
      if (typeof global.setTimeout !== "function") {
        drawLivePreview(centerSeam);
        return;
      }
      if (previewTimer) global.clearTimeout?.(previewTimer);
      previewTimer = global.setTimeout(() => {
        previewTimer = 0;
        drawLivePreview(centerSeam);
      }, 30);
    };

    const update = () => {
      const grid = policy.normalizeGrid(ui.rows.value, ui.columns.value);
      if (grid && grid.count !== sources.length) {
        ui.status.textContent = `当前网格为 ${grid.count} 格，已选 ${sources.length} 张；请调整行数或列数。`;
        if (ui.manualWarning) ui.manualWarning.hidden = true;
        renderThumbnailGrid(null);
        ui.run.disabled = true;
        schedulePreview();
        return;
      }
      const layout = plan();
      renderThumbnailGrid(layout);
      if (!layout.ok) {
        ui.run.disabled = true;
        if (ui.manualWarning) ui.manualWarning.hidden = true;
        ui.status.textContent = layout.reason;
        schedulePreview();
        return;
      }

      const modes = checkedSeamModes();
      if (!modes.length) {
        ui.run.disabled = true;
        ui.status.textContent = "请至少勾选一种接缝处理模式。";
        schedulePreview();
        return;
      }

      let overlapError = "";
      let overlapLayout = null;
      if (modes.includes("overlap")) {
        overlapLayout = policy.planManualOverlapLayout?.(layout, currentOverlapPx());
        if (!overlapLayout?.ok) overlapError = overlapLayout?.reason || "重叠像素配置无效";
      }

      if (enhanced && ui.manualWarning) {
        const warningLines = [];
        if (layout.aspectWarnings?.length) {
          const items = layout.aspectWarnings.map((w) => `第${w.row + 1}行第${w.column + 1}列（偏差 ${w.aspectDeltaPct}%）`).join("、");
          warningLines.push(`⚠ 检测到宽高比偏差较大：${items}，请确认是否放错切片位置。`);
        }
        if (overlapError) warningLines.push(`⚠ ${overlapError}`);
        ui.manualWarning.hidden = !warningLines.length;
        ui.manualWarning.textContent = warningLines.join(" ");
      }

      if (overlapError) {
        ui.run.disabled = true;
        ui.status.textContent = overlapError;
        schedulePreview();
        return;
      }

      ui.run.disabled = false;
      if (!enhanced) {
        ui.status.textContent = `原像素拼接：${layout.width} × ${layout.height}，PNG；网格空白区域保持透明。`;
      } else {
        const scaleDesc = layout.scaleMode === "fit"
          ? (layout.resizeAdjustments?.length ? `自动对齐填充（缩放 ${layout.resizeAdjustments.length} 格）` : "尺寸一致，无需缩放")
          : "原像素左上对齐";
        const modeNames = modes.map((m) => (m === "none" ? "无缝" : m === "soften" ? `柔化${currentSoftenRadius()}px` : `重叠${currentOverlapPx()}px`));
        const sizeDesc = modes.length === 1 && overlapLayout
          ? `${overlapLayout.width} × ${overlapLayout.height}`
          : `${layout.width} × ${layout.height}`;
        ui.status.textContent = `将生成 ${modes.length} 张 PNG（${modeNames.join(" + ")}）· ${sizeDesc} · ${scaleDesc}`;
        ui.run.textContent = modes.length > 1 ? `生成 ${modes.length} 张对比图` : "拼接所选图片";
      }
      schedulePreview();
    };

    const updateGrid = (explicit = null) => {
      swapSourceId = null;
      if (!populateManualAssignments(ui, sources, explicit)) {
        ui.run.disabled = true;
        ui.status.textContent = "行数和列数必须是 1 到 10 的整数。";
        renderThumbnailGrid(null);
        return;
      }
      update();
    };

    ui.rows.addEventListener("input", () => updateGrid());
    ui.columns.addEventListener("input", () => updateGrid());
    ui.manualAssignments.addEventListener("change", update);

    if (enhanced) {
      ui.scaleMode.addEventListener("change", update);
      [ui.seamNone, ui.seamSoften, ui.seamOverlap].forEach((checkbox) => {
        checkbox.addEventListener("change", () => {
          if (checkbox.checked && checkbox.dataset.jsbManualSeam) {
            previewMode = checkbox.dataset.jsbManualSeam;
          }
          update();
        });
      });
      ui.softenRadius.addEventListener("input", () => {
        if (ui.seamSoften.checked) previewMode = "soften";
        update();
      });
      ui.overlapPx.addEventListener("input", () => {
        if (ui.seamOverlap.checked) previewMode = "overlap";
        update();
      });
      ui.arrangeByName.addEventListener("click", () => {
        const result = policy.inferManualComposeGrid?.(sources);
        if (!result?.matchedByFilename) {
          ui.status.textContent = "未检测到完整的切片行列命名（如 -01-02 / r1c2 / 第1行第2列），保持当前排列。";
          return;
        }
        ui.rows.value = String(result.rows);
        ui.columns.value = String(result.cols);
        updateGrid(result.assignments);
        ui.status.textContent = `已按文件名排格为 ${result.rows}×${result.cols}。`;
      });
      ui.arrangeByCanvas.addEventListener("click", () => {
        const grid = policy.normalizeGrid(ui.rows.value, ui.columns.value);
        if (!grid || grid.count !== sources.length) {
          const fallback = policy.inferManualComposeGrid?.(sources.map((s) => ({ ...s, title: "" })));
          if (fallback) {
            ui.rows.value = String(fallback.rows);
            ui.columns.value = String(fallback.cols);
            updateGrid(fallback.assignments);
          }
          return;
        }
        const ordered = policy.orderManualComposeByCanvas?.(sources, grid.rows, grid.cols);
        updateGrid(ordered || null);
      });
      ui.swapAxes.addEventListener("click", () => {
        const r = ui.rows.value;
        ui.rows.value = ui.columns.value;
        ui.columns.value = r;
        const grid = policy.normalizeGrid(ui.rows.value, ui.columns.value);
        const ordered = grid && grid.count === sources.length
          ? policy.orderManualComposeByCanvas?.(sources, grid.rows, grid.cols)
          : null;
        updateGrid(ordered || null);
      });
      Object.entries(ui.previewTabButtons || {}).forEach(([mode, btn]) => {
        btn.addEventListener("click", () => {
          previewMode = mode;
          drawLivePreview(false);
        });
      });
      ui.previewZoomFit.addEventListener("click", () => {
        previewZoom = "fit";
        drawLivePreview(false);
      });
      ui.previewZoom100.addEventListener("click", () => {
        previewZoom = "actual";
        drawLivePreview(true);
      });
      ui.previewGuide.addEventListener("change", () => drawLivePreview(false));

      let dragging = false;
      let dragStartX = 0;
      let dragStartY = 0;
      let startScrollLeft = 0;
      let startScrollTop = 0;
      ui.previewViewport.addEventListener("pointerdown", (event) => {
        if (previewZoom !== "actual" || event.button !== 0) return;
        dragging = true;
        dragStartX = event.clientX;
        dragStartY = event.clientY;
        startScrollLeft = ui.previewViewport.scrollLeft || 0;
        startScrollTop = ui.previewViewport.scrollTop || 0;
        ui.previewViewport.classList?.add?.("is-panning");
        ui.previewViewport.setPointerCapture?.(event.pointerId);
      });
      ui.previewViewport.addEventListener("pointermove", (event) => {
        if (!dragging) return;
        ui.previewViewport.scrollLeft = startScrollLeft - (event.clientX - dragStartX);
        ui.previewViewport.scrollTop = startScrollTop - (event.clientY - dragStartY);
      });
      const stopPan = () => {
        dragging = false;
        ui.previewViewport.classList?.remove?.("is-panning");
      };
      ui.previewViewport.addEventListener("pointerup", stopPan);
      ui.previewViewport.addEventListener("pointercancel", stopPan);

      if (typeof global.fetch !== "function") {
        decodeError = "当前浏览器不支持读取源图";
        drawLivePreview(false);
      } else {
        void (async () => {
          try {
            for (const source of sources) {
              if (decodeAborted) return;
              const blob = await readSourceBlob(source.src, decodeController?.signal);
              if (decodeAborted) return;
              const decoded = await decodeImage(blob);
              if (decodeAborted) { decoded?.close?.(); return; }
              decodedCache.set(source.id, decoded);
              drawLivePreview(false);
            }
            decodeDone = true;
            drawLivePreview(false);
          } catch (error) {
            if (!decodeAborted && error?.name !== "AbortError") {
              decodeError = error instanceof Error ? error.message : String(error);
              drawLivePreview(false);
            }
          }
        })();
      }
    }

    ui.run.onclick = async () => {
      if (ui.run.disabled) return;
      const layout = plan();
      if (!layout.ok) { update(); return; }
      const modes = checkedSeamModes();
      if (!modes.length) { update(); return; }
      const controller = new global.AbortController();
      let saving = false;
      let resizeDeclined = false;
      let finalStatus = "";
      ui.run.disabled = true;
      setCancelButton(true, "取消当前操作");
      ui.cancel.onclick = () => {
        if (saving) return;
        controller.abort();
        setCancelButton(true, "正在取消…", true);
      };
      try {
        const outputs = [];
        const currentAssignments = assignments();
        if (!enhanced) {
          const output = await renderManualCompose(sources, ui.rows.value, ui.columns.value, currentAssignments, controller.signal);
          if (!output) {
            resizeDeclined = true;
            return;
          }
          outputs.push(output);
        } else {
          const sMode = currentScaleMode();
          const radius = currentSoftenRadius();
          const overlap = currentOverlapPx();
          let allowMinor = false;
          for (let index = 0; index < modes.length; index += 1) {
            throwIfAborted(controller.signal);
            const seamMode = modes[index];
            const suffixLabel = seamMode === "none"
              ? "无缝"
              : seamMode === "soften"
                ? `柔化${radius}px`
                : `重叠${overlap}px`;
            ui.status.textContent = modes.length > 1
              ? `正在生成第 ${index + 1}/${modes.length} 张对比图（${suffixLabel}）…`
              : `正在生成手动拼接图（${suffixLabel}）…`;
            const output = await renderManualCompose(sources, ui.rows.value, ui.columns.value, currentAssignments, controller.signal, {
              scaleMode: sMode,
              seamMode,
              softenRadius: radius,
              overlapPx: overlap,
              suffixLabel,
              allowMinorResize: allowMinor,
              predecodedById: decodeDone && decodedCache.size === sources.length ? decodedCache : null
            });
            if (!output) {
              resizeDeclined = true;
              return;
            }
            allowMinor = true;
            outputs.push({
              ...output,
              rect: { row: 0, column: index, width: output.rect.width, height: output.rect.height }
            });
          }
        }
        throwIfAborted(controller.signal);
        const anchor = [...sources].sort((left, right) => left.y - right.y || left.x - right.x)[0];
        const insertionLayout = planSliceLayoutForSource(anchor, outputs);
        saving = true;
        setCancelButton(true, "正在保存到画布…", true);
        const created = await insertFilesAsNodes(anchor, outputs, controller.signal, insertionLayout);
        if (created.length !== outputs.length || created.some((id) => !id)) throw new Error("拼接图片未能保存到画布");
        finalStatus = outputs.length === 1
          ? `手动拼接完成：已创建 PNG 节点“${outputs[0].name}”；所有原图片和结果节点均已保留。`
          : `手动拼接完成：已并排创建 ${outputs.length} 张对比图（${outputs.map((o) => o.name).join(" / ")}）；面板保持打开方便继续微调。`;
        ui.status.textContent = finalStatus;
        toast(outputs.length > 1 ? `已生成 ${outputs.length} 张对比拼接图。` : "手动拼接完成。", "success");
      } catch (error) {
        const cancelled = controller.signal.aborted || error?.name === "AbortError";
        if (cancelled) finalStatus = "手动拼接已取消，原图片和结果节点均已保留。";
        else {
          finalStatus = `手动拼接失败：${error instanceof Error ? error.message : String(error)}；原图片和结果节点均已保留。`;
          toast(error instanceof Error ? error.message : String(error), "error");
        }
      } finally {
        setCancelButton(false, "取消当前操作");
        update();
        if (resizeDeclined) ui.status.textContent = "手动拼接已取消；未创建合成图，原图片和结果节点均已保留。";
        else if (finalStatus) ui.status.textContent = finalStatus;
      }
    };
    updateGrid(inferred?.assignments || null);
    return ui.panel;
  }

  function openPanel() {
    const activeBatch = activeBatchForCurrentProject();
    if (activeBatch) return openBatchMonitor(activeBatch);
    let source;
    if (selectedNodes().length > 1) {
      try {
        return openManualComposePanel(collectSelectedImages());
      } catch (error) {
        toast(error.message, "warning");
        return;
      }
    }
    try {
      source = collectSelectedSource();
    } catch (error) {
      toast(error.message, "warning");
      return;
    }
    const ui = createPanel();
    let running = false;
    let operation = null;
    const hasActiveBatch = () => ui.batchState && !ui.batchState.completed && !ui.batchState.cancelled;
    const hasPendingBatchCancellation = () => ui.batchState?.cancelRequested && !ui.batchState.cancelSettled;
    const setCancelButton = (visible, label, disabled = false) => {
      ui.cancel.hidden = !visible;
      ui.cancel.textContent = label;
      ui.cancel.disabled = disabled;
    };
    const selectedManualSources = () => selectedNodes().flatMap((node) => {
      try {
        const source = sourceFromSelectedNode(node);
        return source.id && source.width > 0 && source.height > 0 ? [source] : [];
      } catch {
        return [];
      }
    });
    const updateManualComposeAvailability = () => {
      const sources = selectedManualSources();
      const batchOwnsPanel = Boolean(hasActiveBatch() || hasPendingBatchCancellation());
      ui.manualSelected.hidden = batchOwnsPanel;
      ui.manualSelectedHint.hidden = batchOwnsPanel;
      ui.manualSelected.disabled = sources.length < 2 || running;
      ui.manualSelectedHint.textContent = sources.length < 2
        ? "请先多选至少 2 张图片或结果节点，再手动分配网格位置。"
        : running
          ? "当前切片操作正在进行；完成后可手动合成所选图片。"
          : `已选 ${sources.length} 张可用图片或结果节点，可以手动分配网格位置。`;
      return sources;
    };
    ui.manualSelected.onclick = () => {
      const sources = selectedManualSources();
      if (sources.length < 2) {
        updateManualComposeAvailability();
        return;
      }
      openManualComposePanel(sources);
    };
    const update = () => {
      updateManualComposeAvailability();
      ui.refinementOptions.hidden = !ui.ai.checked;
      ui.customGoalLabel.hidden = !ui.ai.checked || ui.promptTemplate.value !== "custom";
      if (running) {
        if (ui.batchState?.lastStatus) ui.status.textContent = ui.batchState.lastStatus;
        ui.run.textContent = operation?.ai
          ? "正在创建精修任务…"
          : "开始切片";
        ui.run.disabled = true;
        const batchFinalizing = Boolean(operation?.batchState?.finalizing);
        ui.retry.hidden = !operation?.batchState?.readRetryAvailable;
        ui.retry.disabled = Boolean(operation?.batchState?.readRetryInProgress || batchFinalizing);
        setCancelButton(true, batchFinalizing ? "正在保存…" : operation?.cancelRequested ? "正在取消…" : "取消当前操作", Boolean(operation?.cancelRequested || batchFinalizing));
        return null;
      }
      if (hasActiveBatch()) {
        if (ui.batchState.lastStatus) ui.status.textContent = ui.batchState.lastStatus;
        ui.run.textContent = "AI 精修处理中";
        ui.run.disabled = true;
        ui.retry.hidden = !ui.batchState.readRetryAvailable;
        ui.retry.disabled = Boolean(ui.batchState.readRetryInProgress || ui.batchState.finalizing || ui.batchState.saveOutcomeUnknown);
        setCancelButton(true, ui.batchState.saveOutcomeUnknown ? "请刷新核实结果" : ui.batchState.finalizing ? "正在保存…" : ui.batchState.cancelRequested ? "正在取消…" : "取消精修批次", Boolean(ui.batchState.saveOutcomeUnknown || ui.batchState.cancelRequested || ui.batchState.finalizing));
        return null;
      }
      if (hasPendingBatchCancellation()) {
        ui.run.textContent = "AI 精修处理中";
        ui.run.disabled = true;
        setCancelButton(true, "正在取消…", true);
        return null;
      }
      try {
        const current = collectSelectedSource();
        const policy = global.__jsbSlicePolicy;
        const grid = policy.normalizeGrid(ui.rows.value, ui.columns.value);
        const options = policy.normalizeOutputOptions({ exportZip: ui.zip.checked, createNodes: ui.nodes.checked });
        if (!grid) throw new Error("行数和列数必须是 1 到 10 的整数");
        if (ui.ai.checked && !policy.normalizeRefinementGrid(ui.rows.value, ui.columns.value)) throw new Error("AI 精修最多支持 16 格");
        if (!ui.ai.checked && !options.enabled) throw new Error("至少勾选一个输出方式");
        if (!current.width || !current.height) throw new Error("正在读取选中图片尺寸，请稍后重试");
        if (grid.cols > current.width || grid.rows > current.height) throw new Error("网格不能超过图片像素尺寸");
        ui.zipLabel.hidden = ui.ai.checked;
        ui.nodesLabel.hidden = ui.ai.checked;
        ui.aiHint.hidden = !ui.ai.checked;
        ui.run.textContent = ui.ai.checked ? "直接开始 AI 精修" : "开始切片";
        const padding = ui.ai.checked ? policy.overlapPadding(current.width, current.height, grid.rows, grid.cols) : 0;
        ui.overlap.disabled = !padding;
        const overlap = !!padding && ui.overlap.checked;
        if (ui.ai.checked) {
          ui.aiHint.textContent = overlap
            ? `每格带相邻画面，接缝两侧各融合 ${padding} 个原图像素。适合背景和纹理，跨缝小字或线条可能重影。任务数不变。`
            : "每格单独精修，按网格原位拼接。需要平滑背景时可开启重叠切片，完成后请检查接缝。";
        }
        setCancelButton(false, "取消当前操作");
        const outputSummary = ui.ai.checked
          ? `直接使用精修提示词 AI 精修并合成 ${grid.count} 格`
          : `${options.exportZip ? "ZIP" : ""}${options.exportZip && options.createNodes ? " + " : ""}${options.createNodes ? "画布节点" : ""}`;
        ui.status.textContent = `${current.width} × ${current.height}，将生成 ${outputSummary}`;
        ui.run.disabled = running;
        return {
          current,
          grid,
          options,
          ai: ui.ai.checked,
          overlap,
          refinementPromptOptions: ui.ai.checked ? { template: ui.promptTemplate.value, customText: ui.customGoal.value } : null
        };
      } catch (error) {
        ui.status.textContent = error.message;
        ui.run.textContent = ui.ai.checked ? "直接开始 AI 精修" : "开始切片";
        setCancelButton(false, "取消当前操作");
        ui.run.disabled = true;
        return null;
      }
    };
    [ui.rows, ui.columns, ui.zip, ui.nodes, ui.ai].forEach((element) => element.addEventListener("input", update));
    [ui.promptTemplate, ui.customGoal, ui.overlap].forEach((element) => element.addEventListener("input", update));
    [ui.zip, ui.nodes, ui.ai, ui.promptTemplate].forEach((element) => element.addEventListener("change", update));
    const updateAfterCanvasSelection = (event) => {
      if (!event.target?.closest?.(".react-flow__node, .react-flow__pane")) return;
      global.setTimeout(update, 0);
    };
    global.document.addEventListener("pointerup", updateAfterCanvasSelection, true);
    global.document.addEventListener("keyup", updateAfterCanvasSelection, true);
    panelSelectionCleanup = () => {
      global.document.removeEventListener("pointerup", updateAfterCanvasSelection, true);
      global.document.removeEventListener("keyup", updateAfterCanvasSelection, true);
    };
    ui.panel.querySelector(".jsb-slice-panel__close")?.addEventListener("click", () => {
      panelSelectionCleanup?.();
      panelSelectionCleanup = null;
    }, { once: true });
    const cancelCurrent = async () => {
      if (running) {
        if (operation?.batchState?.finalizing) return;
        if (!operation?.cancelRequested) {
          operation.cancelRequested = true;
          ui.cancel.textContent = "正在取消…";
          ui.cancel.disabled = true;
          operation.controller.abort();
          if (operation.batchState) void cancelRefinementBatch(operation.batchState);
        }
        return;
      }
      if (hasActiveBatch()) {
        const batchState = ui.batchState;
        if (batchState.finalizing || batchState.saveOutcomeUnknown) return;
        batchState.cancelRequested = true;
        ui.cancel.textContent = "正在取消…";
        ui.cancel.disabled = true;
        await cancelRefinementBatch(batchState);
        update();
        ui.status.textContent = batchState.completed
          ? "合成已完成，取消未生效；已保存的合成图片和原有结果均已保留。"
          : batchState.cancelError
            ? `取消请求已发出，但批次记录清理失败：${batchState.cancelError.message}`
            : "AI 精修批次已取消，已创建的切片、任务和结果节点均已保留。";
      }
    };
    ui.cancel.onclick = () => { void cancelCurrent(); };
    ui.run.onclick = async () => {
      if (running || hasActiveBatch()) return;
      const plan = update();
      if (!plan) return;
      running = true;
      operation = {
        controller: new global.AbortController(),
        ai: plan.ai,
        cancelRequested: false,
        batchState: null,
        onBatchCreated(state) {
          ui.batchState = state;
          const updateManualBatchAction = connectManualBatchAction(ui.manual, state);
          state.onCancel = cancelCurrent;
          ui.retry.onclick = () => { void retryBatchRead(state); };
          state.onSettled = () => {
            if (ui.batchState === state) ui.batchState = null;
            update();
            if (state.lastStatus) ui.status.textContent = state.lastStatus;
          };
          state.onStatus = (message) => {
            ui.status.textContent = message;
            ui.retry.hidden = !state.readRetryAvailable || state.completed || state.cancelled;
            ui.retry.disabled = Boolean(state.readRetryInProgress || state.finalizing || state.saveOutcomeUnknown);
            updateManualBatchAction();
            ui.cancel.textContent = state.saveOutcomeUnknown ? "请刷新核实结果" : state.finalizing ? "正在保存…" : state.cancelRequested ? "正在取消…" : "取消精修批次";
            ui.cancel.disabled = Boolean(state.saveOutcomeUnknown || state.finalizing || state.cancelRequested || state.completed || state.cancelled);
          };
          update();
        }
      };
      let cancelled = false;
      setCancelButton(true, "取消当前操作");
      update();
      try {
        const signal = operation.controller.signal;
        if (plan.ai) {
          ui.status.textContent = "正在直接使用所选精修提示词裁切原图并创建逐块任务…";
        }
        const rendered = await renderSlices(plan.current, plan.grid.rows, plan.grid.cols, signal, plan.overlap);
        throwIfAborted(signal);
        const refinementLayout = plan.ai
          ? planSliceLayoutForSource(plan.current, rendered.files, true, rendered.width, rendered.height)
          : null;
        const errors = [];
        if (!plan.ai && plan.options.exportZip) {
          try { await exportZip(plan.current, rendered.files, signal); } catch (error) { if (error?.name === "AbortError") throw error; errors.push(`ZIP：${error.message}`); }
          throwIfAborted(signal);
        }
        if (plan.ai) {
          const sliceNodeIds = await insertFilesAsNodes(plan.current, rendered.files, signal, refinementLayout, false);
          throwIfAborted(signal);
          if (sliceNodeIds.length !== rendered.files.length) throw new Error("部分画布切片节点创建失败，AI 任务未启动");
          const taskCount = await createRefinementBatch(plan.current, rendered, sliceNodeIds, operation, plan.refinementPromptOptions, refinementLayout);
          throwIfAborted(signal);
          toast(`AI 精修已排队：${taskCount} 格`, "success");
          ui.status.textContent = operation.batchState?.lastStatus || `AI 精修任务已提交：已完成 0/${taskCount} 格，等待剩余任务；暂不合成。`;
          return;
        }
        let created = 0;
        if (plan.options.createNodes) {
          try { created = (await insertFilesAsNodes(plan.current, rendered.files, signal)).length; } catch (error) { if (error?.name === "AbortError") throw error; errors.push(`节点：${error.message}`); }
        }
        throwIfAborted(signal);
        if (errors.length) throw new Error(errors.join("；"));
        toast(`切片完成：${rendered.files.length} 格${plan.options.createNodes ? `，已生成 ${created} 个画布节点` : ""}`, "success");
        ui.status.textContent = "切片完成，可继续调整后再次执行。";
      } catch (error) {
        cancelled = operation.cancelRequested || error?.name === "AbortError";
        if (!cancelled) {
          ui.status.textContent = error.message;
          toast(error.message, "error");
        }
      } finally {
        running = false;
        operation = null;
        update();
        if (cancelled) ui.status.textContent = "切片处理已取消，已创建的节点和结果均已保留。";
      }
    };
    update();
    return ui.panel;
  }

  function ensureToolbarButton() {
    const actions = global.document.querySelector(".topbar-actions");
    if (!actions || actions.querySelector("#jsb-slice-button")) return;
    const button = createElement("button", "topbar-tool-button", "✂ 切片");
    button.id = "jsb-slice-button";
    button.type = "button";
    button.title = "将选中的图片或结果节点均分为网格切片";
    button.addEventListener("click", openPanel);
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
    if (global.__jsbSliceToolInstalled || !global.document?.body) return;
    global.__jsbSliceToolInstalled = true;
    installBatchMessageListener();
    installProjectBatchRestoreWatcher();
    scan();
    const scheduler = global.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("sliceTool", scheduleScan, { selectors: [".topbar-actions", ".react-flow__node"] });
      return;
    }
    if (typeof global.MutationObserver === "function") {
      const observer = new global.MutationObserver(scheduleScan);
      observer.observe(global.document.body, { childList: true, subtree: true });
    }
  }

  const api = {
    collectSelectedSource,
    collectSelectedImages,
    readSourceBlob,
    renderSlices,
    renderManualCompose,
    insertFilesAsNodes,
    openPanel,
    constants: { SOURCE_MAX_BYTES, SOURCE_TIMEOUT_MS, NODE_WAIT_MS }
  };
  global.__jsbSliceTool = api;
  if (global.document) {
    if (global.document.readyState === "loading") global.document.addEventListener("DOMContentLoaded", init, { once: true });
    else init();
  }
})(globalThis);
