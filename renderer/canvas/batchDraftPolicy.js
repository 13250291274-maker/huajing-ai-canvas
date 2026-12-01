(() => {
  "use strict";

  const VERSION = 1;

  function emptyDraft() {
    return {
      version: VERSION,
      batchText: "",
      unifiedRatio: "",
      autoRun: false,
      directPrompt: "",
      sequentialRatio: "auto",
      quantity: "3"
    };
  }

  function normalizeDraft(value) {
    // [FIX] 原写法用 `value.version !== VERSION` 严格比较：
    // 版本号被存成字符串 "1" 时不等于数字 1，用户的草稿会被静默清空。
    if (value?.version != null && Number(value.version) !== VERSION) return emptyDraft();
    const source = value && typeof value === "object" ? value : {};
    return {
      version: VERSION,
      batchText: String(source.batchText ?? ""),
      unifiedRatio: String(source.unifiedRatio ?? ""),
      autoRun: source.autoRun === true,
      directPrompt: String(source.directPrompt ?? ""),
      sequentialRatio: String(source.sequentialRatio ?? "auto") || "auto",
      quantity: String(source.quantity ?? "3")
    };
  }

  function draftKey(projectId) {
    return `jsbBatchDraft:${String(projectId ?? "")}`;
  }

  function shouldClearDraft(outcome) {
    return outcome === "success";
  }

  const api = { VERSION, emptyDraft, normalizeDraft, draftKey, shouldClearDraft };
  globalThis.__jsbBatchDraftPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
