(() => {
  "use strict";

  const policy = globalThis.__jsbCanvasClipboardPolicy;
  if (!policy || typeof document === "undefined") return;
  if (globalThis.__jsbCanvasClipboardInstalled) return;
  globalThis.__jsbCanvasClipboardInstalled = true;

  function notify(message, type) {
    globalThis.__jsbToast?.(message, { type });
  }

  function imageBlobToPng(blob) {
    if (!blob || !String(blob.type || "").startsWith("image/")) {
      return Promise.reject(new Error("当前节点不是可复制的图片"));
    }
    if (blob.type === policy.CLIPBOARD_IMAGE_TYPE) return Promise.resolve(blob);
    if (typeof createImageBitmap !== "function") return Promise.reject(new Error("当前浏览器不支持图片格式转换"));
    return createImageBitmap(blob).then((bitmap) => {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("浏览器无法读取这张图片");
      context.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      return new Promise((resolve, reject) => {
        canvas.toBlob((png) => png ? resolve(png) : reject(new Error("图片转换失败")), policy.CLIPBOARD_IMAGE_TYPE);
      });
    });
  }

  function loadPng(source) {
    return fetch(source).then((response) => {
      if (!response.ok) throw new Error("图片读取失败");
      return response.blob();
    }).then(imageBlobToPng);
  }

  function copySelectedImage(event) {
    const key = String(event?.key || "").toLowerCase();
    if (key !== "c" || (!event.ctrlKey && !event.metaKey) || event.altKey || event.defaultPrevented) return;
    if (policy.isEditableTarget(event.target)) return;
    const node = policy.selectedImageNodes(document)[0];
    const source = policy.imageSourceOf(node);
    if (!source) return;

    event.preventDefault();
    event.stopPropagation();
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      notify("当前浏览器不支持复制图片", "warning");
      return;
    }

    try {
      // ClipboardItem accepts a Promise<Blob>; calling write synchronously keeps the keyboard gesture active.
      const imagePromise = loadPng(source);
      const item = new ClipboardItem({ [policy.CLIPBOARD_IMAGE_TYPE]: imagePromise });
      navigator.clipboard.write([item]).then(
        () => notify("图片已复制，可粘贴到画布或其他应用", "success"),
        (error) => notify(`复制图片失败：${error instanceof Error ? error.message : String(error)}`, "warning")
      );
    } catch (error) {
      notify(`复制图片失败：${error instanceof Error ? error.message : String(error)}`, "warning");
    }
  }

  document.addEventListener("keydown", copySelectedImage, true);
  globalThis.__jsbCanvasClipboard = { copySelectedImage, imageBlobToPng };
})();
