(() => {
  "use strict";

  const bridge = globalThis.jsbDesktop;
  const policy = globalThis.__jsbPhotoshopTransferPolicy;
  if (!bridge || !policy || typeof document === "undefined") return;

  const IMAGE_SELECTORS = [
    ".react-flow__node .media-node__preview img",
    ".react-flow__node .result-node .task-card__result img",
    ".react-flow__node .result-node .task-result img",
    ".react-flow__node .result-node [data-result-image] img"
  ].join(",");
  const CANVAS_IMAGE_NODE_SELECTORS = '.react-flow__node .media-node:not(.result-node), .react-flow__node [data-testid="image-node"]';
  const psContextByFilename = new Map();
  let openMenu = null;

  function notify(message, type = "info") {
    globalThis.__jsbToast?.(message, { type, duration: 3000 });
  }

  function imageBlobAsPng(blob) {
    if (blob.type === "image/png") return Promise.resolve(blob);
    if (typeof createImageBitmap !== "function") return Promise.reject(new Error("当前浏览器无法转换此图片格式"));
    return createImageBitmap(blob).then((bitmap) => {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法读取画布图片");
      context.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      return new Promise((resolve, reject) => {
        canvas.toBlob((png) => png ? resolve(png) : reject(new Error("图片转换为 PNG 失败")), "image/png");
      });
    });
  }

  async function imageToPngBlob(image) {
    const source = image.currentSrc || image.src;
    const response = await fetch(source);
    if (!response.ok) throw new Error("无法读取画布图片");
    const png = await imageBlobAsPng(await response.blob());
    if (png.size > policy.MAX_IMAGE_BYTES) throw new Error("图片超过 50 MB，无法发送到 Photoshop");
    return png;
  }

  function fileNameFor(image) {
    const label = String(image.alt || image.title || "画境图片").trim().replace(/\.[a-z0-9]{2,5}$/i, "");
    return `${label || "画境图片"}.png`;
  }

  function imageNodeFor(image) {
    return image.closest(".react-flow__node");
  }

  function updateConnectionState(status) {
    document.querySelectorAll(".jsb-photoshop-image-action").forEach((button) => {
      button.dataset.connected = status?.connected ? "true" : "false";
      button.title = status?.connected ? "发送图片到 Photoshop" : "Photoshop 未连接；点击查看连接方式与剪贴板备用操作";
    });
    if (openMenu) {
      const indicator = openMenu.querySelector(".jsb-photoshop-menu__status");
      if (indicator) {
        indicator.textContent = status?.connected
          ? "Photoshop 已连接"
          : status?.available === false
            ? status.error || "本机 Photoshop 传输服务不可用"
            : "请在 Photoshop 打开画境插件面板";
      }
      openMenu.querySelectorAll('[data-send-mode]').forEach((button) => {
        const needsV2 = button.dataset.requiresV2 === "1";
        button.disabled = !status?.connected || (needsV2 && (status?.protocolVersion || 1) < 2);
        if (needsV2 && status?.connected && (status?.protocolVersion || 1) < 2) {
          button.textContent = "回填到 PS 原位置（需更新 PS 插件）";
        }
      });
    }
  }

  function closeMenu() {
    openMenu?.remove();
    openMenu = null;
    document.removeEventListener("pointerdown", closeMenuOnOutside, true);
    document.removeEventListener("keydown", closeMenuOnEscape, true);
  }

  function closeMenuOnOutside(event) {
    if (!openMenu?.contains(event.target)) closeMenu();
  }

  function closeMenuOnEscape(event) {
    if (event.key === "Escape") closeMenu();
  }

  function showMenu(button, image) {
    closeMenu();
    const menu = document.createElement("div");
    menu.className = "jsb-photoshop-menu";
    menu.setAttribute("role", "menu");
    const rect = button.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - 252, rect.right - 244))}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - 198, rect.bottom + 6))}px`;
    const status = document.createElement("div");
    status.className = "jsb-photoshop-menu__status";
    status.textContent = "正在检查 Photoshop 连接…";
    menu.append(status);

    const addAction = (label, onClick, mode) => {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "jsb-photoshop-menu__action";
      action.setAttribute("role", "menuitem");
      action.textContent = label;
      if (mode) action.dataset.sendMode = mode;
      action.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        await onClick();
      });
      menu.append(action);
      return action;
    };

    addAction("在 Photoshop 新建文档", () => sendToPhotoshop(image, "new-document"), "new-document");
    addAction("放入当前文档作为新图层", () => sendToPhotoshop(image, "new-layer"), "new-layer");
    const ctx = psContextByFilename.get(fileNameFor(image)) || null;
    if (ctx) {
      const backfillBtn = addAction("回填到 PS 原画布对应位置（新建图层）", () => sendToPhotoshop(image, "layer-backfill", ctx), "layer-backfill");
      backfillBtn.dataset.requiresV2 = "1";
    }
    const divider = document.createElement("div");
    divider.className = "jsb-photoshop-menu__divider";
    menu.append(divider);
    addAction("复制 PNG 到剪贴板", () => copyImageToClipboard(image));

    document.body.append(menu);
    openMenu = menu;
    document.addEventListener("pointerdown", closeMenuOnOutside, true);
    document.addEventListener("keydown", closeMenuOnEscape, true);
    bridge.photoshopStatus().then(updateConnectionState).catch(() => updateConnectionState({ connected: false }));
  }

  async function sendToPhotoshop(image, mode, psContext = null) {
    let requestId = "";
    try {
      const png = await imageToPngBlob(image);
      const chunkCount = policy.getTransferChunkCount(png.size);
      const backfill = mode === "layer-backfill" && psContext ? {
        targetDocumentId: psContext.documentId,
        layerName: `画境回填_${Date.now().toString().slice(-6)}`,
        preserveAlpha: true,
        singleHistoryStep: true,
        placement: psContext.selectionBounds ? {
          left: psContext.selectionBounds.left,
          top: psContext.selectionBounds.top,
          width: psContext.selectionBounds.right - psContext.selectionBounds.left,
          height: psContext.selectionBounds.bottom - psContext.selectionBounds.top,
          docWidth: psContext.docWidth,
          docHeight: psContext.docHeight
        } : {
          left: 0,
          top: 0,
          width: psContext.docWidth,
          height: psContext.docHeight,
          docWidth: psContext.docWidth,
          docHeight: psContext.docHeight
        }
      } : undefined;
      requestId = await bridge.beginPhotoshopImageTransfer({
        filename: fileNameFor(image), mode, mimeType: "image/png", sizeBytes: png.size, chunkCount,
        ...(backfill ? { backfill } : {})
      });
      for await (const chunk of policy.encodePngBlobChunks(png)) {
        await bridge.sendPhotoshopImageChunk({ requestId, index: chunk.index, data: chunk.data });
      }
      await bridge.finishPhotoshopImageTransfer(requestId);
      notify(mode === "new-document" ? "图片已在 Photoshop 新建文档"
        : mode === "layer-backfill" ? "已按原位置非破坏性回填到 Photoshop 新图层"
          : "图片已放入 Photoshop 当前文档", "success");
    } catch (error) {
      if (requestId) {
        try { await bridge.cancelPhotoshopImageTransfer(requestId, String(error?.message || error)); } catch { /* best-effort transfer cleanup */ }
      }
      const message = String(error?.message || error);
      notify(message.includes("未连接") ? `${message}；可用“复制 PNG 到剪贴板”备用` : `发送到 Photoshop 失败：${message}`, "warning");
    }
  }

  async function copyImageToClipboard(image) {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("当前浏览器不支持复制图片");
      const png = await imageBlobAsPng(await fetch(image.currentSrc || image.src).then((response) => {
        if (!response.ok) throw new Error("无法读取画布图片");
        return response.blob();
      }));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      notify("PNG 已复制，可在 Photoshop 中粘贴", "success");
    } catch (error) {
      notify(`复制图片失败：${error?.message || error}`, "warning");
    }
  }

  function addImageButton(image) {
    if (image.dataset.jsbPhotoshopAction === "1") return;
    const parent = image.closest(".media-node__preview") || image.parentElement;
    if (!parent) return;
    image.dataset.jsbPhotoshopAction = "1";
    parent.classList.add("jsb-photoshop-preview");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "jsb-photoshop-image-action nodrag nowheel";
    button.setAttribute("aria-label", "发送图片到 Photoshop");
    button.title = "发送图片到 Photoshop";
    button.textContent = "PS";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      showMenu(button, image);
    });
    parent.append(button);
  }

  function scanImages(root = document) {
    if (root instanceof Element && root.matches(IMAGE_SELECTORS)) addImageButton(root);
    root.querySelectorAll?.(IMAGE_SELECTORS).forEach(addImageButton);
  }

  function waitForCanvasImageNode(container, previousNodes) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error("图片发送成功，但画布没有确认新图片节点"));
      }, 30_000);
      const observer = new MutationObserver(() => {
        const hasNewImageNode = [...container.querySelectorAll(CANVAS_IMAGE_NODE_SELECTORS)]
          .some((node) => !previousNodes.has(node));
        if (!hasNewImageNode) return;
        clearTimeout(timeout);
        observer.disconnect();
        resolve();
      });
      observer.observe(container, { childList: true, subtree: true });
    });
  }

  const incomingTransfers = new Map();

  function clearIncomingTransfer(requestId) {
    const transfer = incomingTransfers.get(requestId);
    if (!transfer) return null;
    clearTimeout(transfer.timer);
    incomingTransfers.delete(requestId);
    return transfer;
  }

  function refreshIncomingTransferTimeout(requestId, transfer) {
    clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => failIncomingTransfer(requestId, new Error("Photoshop 图片传输超时")), 60_000);
  }

  function failIncomingTransfer(requestId, error) {
    clearIncomingTransfer(requestId);
    const message = String(error?.message || error);
    notify(`接收 Photoshop 图片失败：${message}`, "warning");
    bridge.respondPhotoshopImage(requestId, { ok: false, error: message });
  }

  async function importPhotoshopFile(request, file) {
    const canvas = document.querySelector(".canvas-app");
    if (!canvas) throw new Error("画布尚未就绪");
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const previousNodes = new Set(canvas.querySelectorAll(CANVAS_IMAGE_NODE_SELECTORS));
    const inserted = waitForCanvasImageNode(canvas, previousNodes);
    const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer });
    canvas.dispatchEvent(paste);
    await inserted;
  }

  async function receivePhotoshopImage(request) {
    if (request?.phase === "start") {
      try {
        if (incomingTransfers.has(request.requestId)) throw new Error("重复的 Photoshop 图片传输编号");
        const metadata = policy.validateIncomingTransferStart(request);
        const transfer = { metadata, chunks: [], receivedBytes: 0, nextIndex: 0, timer: null };
        incomingTransfers.set(request.requestId, transfer);
        refreshIncomingTransferTimeout(request.requestId, transfer);
      } catch (error) {
        failIncomingTransfer(request?.requestId, error);
      }
      return;
    }
    if (request?.phase === "chunk") {
      const transfer = incomingTransfers.get(request.requestId);
      if (!transfer) return failIncomingTransfer(request?.requestId, new Error("Photoshop 图片传输状态已失效"));
      try {
        policy.appendTransferChunk(transfer, request);
        refreshIncomingTransferTimeout(request.requestId, transfer);
      } catch (error) {
        failIncomingTransfer(request.requestId, error);
      }
      return;
    }
    if (request?.phase === "end") {
      const transfer = clearIncomingTransfer(request.requestId);
      if (!transfer) return failIncomingTransfer(request?.requestId, new Error("Photoshop 图片传输状态已失效"));
      try {
        if (transfer.nextIndex !== transfer.metadata.chunkCount || transfer.receivedBytes !== transfer.metadata.sizeBytes) {
          throw new Error("Photoshop 图片数据未完整传输");
        }
        const file = policy.createPhotoshopFileFromChunks(transfer.metadata, transfer.chunks);
        if (transfer.metadata.psContext) {
          psContextByFilename.set(file.name, transfer.metadata.psContext);
          globalThis.__jsbLastPhotoshopContext = transfer.metadata.psContext;
        }
        await importPhotoshopFile(transfer.metadata, file);
        notify("Photoshop 图片已作为独立节点添加到画布", "success");
        bridge.respondPhotoshopImage(request.requestId, { ok: true });
      } catch (error) {
        failIncomingTransfer(request.requestId, error);
      }
      return;
    }

    try {
      const file = policy.createPhotoshopFile(request);
      await importPhotoshopFile(request, file);
      notify("Photoshop 图片已作为独立节点添加到画布", "success");
      bridge.respondPhotoshopImage(request.requestId, { ok: true });
    } catch (error) {
      notify(`接收 Photoshop 图片失败：${error?.message || error}`, "warning");
      bridge.respondPhotoshopImage(request?.requestId, { ok: false, error: String(error?.message || error) });
    }
  }

  scanImages();
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType === Node.ELEMENT_NODE) scanImages(node);
    }
  });
  observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
  bridge.onPhotoshopImage(receivePhotoshopImage);
  bridge.onPhotoshopStatus(updateConnectionState);
  bridge.photoshopStatus().then(updateConnectionState).catch(() => updateConnectionState({ connected: false }));
  globalThis.__jsbPhotoshopTransfer = { scanImages, receivePhotoshopImage, sendToPhotoshop, closeMenu };
})();
