(() => {
  "use strict";

  const CLIPBOARD_IMAGE_TYPE = "image/png";

  function isEditableTarget(target) {
    const element = target && typeof target === "object" ? target : null;
    if (!element) return false;
    const tagName = String(element.tagName || "").toLowerCase();
    if (["input", "textarea", "select"].includes(tagName)) return true;
    if (element.isContentEditable === true) return true;
    return Boolean(element.closest?.("input,textarea,select,[contenteditable]:not([contenteditable=\"false\"])") );
  }

  function mediaNodeOf(node) {
    return node?.querySelector?.(".media-node") || null;
  }

  function selectedImageNodes(root) {
    const candidates = [...(root?.querySelectorAll?.(".react-flow__node.selected") || [])];
    return candidates.filter((node) => Boolean(mediaNodeOf(node)?.querySelector?.(".media-node__preview img")));
  }

  function imageSourceOf(node) {
    const image = mediaNodeOf(node)?.querySelector?.(".media-node__preview img");
    return image?.currentSrc || image?.src || "";
  }

  const api = { CLIPBOARD_IMAGE_TYPE, isEditableTarget, selectedImageNodes, imageSourceOf };
  globalThis.__jsbCanvasClipboardPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
