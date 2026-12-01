(() => {
  "use strict";

  const MAX_BATCH_SIZE = 20;
  const ASPECT_RATIO_VALUES = Object.freeze([
    "auto",
    "1:1",
    "3:4",
    "4:3",
    "4:5",
    "5:4",
    "2:3",
    "3:2",
    "9:16",
    "16:9",
    "21:9"
  ]);
  const ASPECT_RATIO_SET = new Set(ASPECT_RATIO_VALUES);

  function splitAspectRatioValue(value) {
    const normalized = String(value ?? "").trim();
    return normalized ? normalized.split(":").map((part) => part.trim()) : [];
  }

  function normalizedRatio(value) {
    const parts = splitAspectRatioValue(value);
    if (parts.length === 2) return parts.join(":");
    return parts[0] || "";
  }

  function parseBatchLines(text, options = {}) {
    const unified = normalizedRatio(options.unifiedRatio);
    const unifiedRatio = ASPECT_RATIO_SET.has(unified) ? unified : "";
    const parsed = [];
    for (const line of String(text ?? "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const [rawPrompt = "", rawRatio = "", rawNote = ""] = trimmed.split("|");
      const prompt = rawPrompt.trim();
      if (!prompt) continue;
      const candidateRatio = normalizedRatio(rawRatio);
      const warning = !unifiedRatio && candidateRatio && !ASPECT_RATIO_SET.has(candidateRatio)
        ? `比例“${candidateRatio}”不在白名单，已改为 auto`
        : "";
      const entry = {
        prompt,
        ratio: unifiedRatio || (ASPECT_RATIO_SET.has(candidateRatio) ? candidateRatio : "auto"),
        note: rawNote.trim()
      };
      if (warning) entry.warning = warning;
      parsed.push(entry);
      if (parsed.length >= MAX_BATCH_SIZE) break;
    }
    return parsed;
  }

  function buildSummary(parsed) {
    const entries = Array.isArray(parsed) ? parsed : [];
    return {
      count: entries.length,
      warnings: entries.filter((entry) => entry?.warning).length
    };
  }

  function selectImageFiles(files) {
    return [...(files || [])].filter((file) => String(file?.type || "").toLowerCase().startsWith("image/"));
  }

  function selectClipboardImageFiles(items) {
    const files = [...(items || [])].map((item) => {
      if (item?.kind !== "file" || typeof item.getAsFile !== "function") return null;
      try {
        return item.getAsFile();
      } catch {
        return null;
      }
    }).filter(Boolean);
    return selectImageFiles(files);
  }

  const api = {
    MAX_BATCH_SIZE,
    ASPECT_RATIO_VALUES,
    splitAspectRatioValue,
    parseBatchLines,
    buildSummary,
    selectImageFiles,
    selectClipboardImageFiles
  };
  globalThis.__jsbBatchCreatePolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
