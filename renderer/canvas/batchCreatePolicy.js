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
  const MATRIX_MODES = Object.freeze(["cartesian", "zip"]);
  const VAR_TOKEN_REGEX = /【([^【】\r\n]{1,24})】|\{\{([^{}\r\n]{1,24})\}\}/g;

  const MATRIX_PRESETS = Object.freeze([
    Object.freeze({
      id: "sku-flavors",
      name: "多口味/多SKU同场景套版",
      description: "保持主体构图与光影一致，一键铺开同系列多口味/多款式",
      mode: "cartesian",
      template: "商业棚拍产品主图，【产品】的【口味或款式】版本，保持参考图主体比例、透视与柔光棚拍光影一致，高级质感细节清晰，无水印无乱码文字",
      variables: Object.freeze({
        "产品": "联名礼盒装零食",
        "口味或款式": "原味, 抹茶味, 草莓味, 黑巧味"
      }),
      ratios: Object.freeze(["3:4"])
    }),
    Object.freeze({
      id: "multi-ratio",
      name: "一图多尺寸主图+详情延展",
      description: "同一创意一键同步铺开 1:1 主图、3:4 竖版、9:16 封面与 16:9 横版",
      mode: "cartesian",
      template: "【产品】商业级电商视觉海报，【氛围风格】，主体居中留足安全出血区，自然延展背景与台面光影，产品比例严格不变形",
      variables: Object.freeze({
        "产品": "核心爆款产品",
        "氛围风格": "暖调日光极简家居"
      }),
      ratios: Object.freeze(["1:1", "3:4", "9:16", "16:9"])
    }),
    Object.freeze({
      id: "ecommerce-scenes",
      name: "电商卖点四宫格组图",
      description: "1 个产品自动生成纯净白底、生活场景、微距特写、礼盒陈列 4 张卖点图",
      mode: "zip",
      template: "【产品】电商详情页摄影，【场景类型】，【布光与构图】，高解析度商业广告质感",
      variables: Object.freeze({
        "产品": "主推新品",
        "场景类型": "纯净白底主图, 自然生活使用场景, 材质与工艺微距特写, 高级礼盒氛围陈列",
        "布光与构图": "柔和无影棚拍居中构图, 窗边自然侧逆光景深虚化, 45度微距高光突出纹理, 暖调暗影奢华俯拍构图"
      }),
      ratios: Object.freeze(["3:4"])
    })
  ]);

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

  function extractTemplateVariables(template) {
    const source = String(template ?? "");
    const seen = new Set();
    const list = [];
    VAR_TOKEN_REGEX.lastIndex = 0;
    let match;
    while ((match = VAR_TOKEN_REGEX.exec(source)) !== null) {
      const name = String(match[1] || match[2] || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      list.push(name);
    }
    return list;
  }

  function parseVariableValues(raw) {
    if (Array.isArray(raw)) {
      const seen = new Set();
      const result = [];
      for (const item of raw) {
        const cleaned = String(item ?? "").replace(/\s+/g, " ").trim();
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        result.push(cleaned);
      }
      return result;
    }
    const source = String(raw ?? "");
    if (!source.trim()) return [];
    const parts = source.split(/[\r\n,，;；、]+/);
    const seen = new Set();
    const result = [];
    for (const part of parts) {
      const cleaned = part.replace(/\s+/g, " ").trim();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      result.push(cleaned);
    }
    return result;
  }

  function fillTemplateVariables(template, valueMap) {
    const source = String(template ?? "");
    const map = valueMap && typeof valueMap === "object" ? valueMap : {};
    return source.replace(VAR_TOKEN_REGEX, (full, rawCn, rawBraces) => {
      const name = String(rawCn || rawBraces || "").trim();
      if (!Object.prototype.hasOwnProperty.call(map, name)) return full;
      const replacement = String(map[name] ?? "").trim();
      return replacement || full;
    });
  }

  function sanitizeLineSegment(text) {
    return String(text ?? "").replace(/\|/g, "／").replace(/[\r\n]+/g, " ").trim();
  }

  function normalizeMatrixRatios(ratios) {
    const list = Array.isArray(ratios) ? ratios : (ratios ? [ratios] : []);
    const seen = new Set();
    const valid = [];
    for (const raw of list) {
      const r = normalizedRatio(raw);
      if (!r || !ASPECT_RATIO_SET.has(r) || seen.has(r)) continue;
      seen.add(r);
      valid.push(r);
    }
    return valid.length ? valid : ["auto"];
  }

  function expandVariableMatrix(options = {}) {
    const template = String(options.template ?? "").trim();
    const mode = MATRIX_MODES.includes(options.mode) ? options.mode : "cartesian";
    const maxEntries = Math.max(1, Math.min(MAX_BATCH_SIZE, Math.trunc(Number(options.maxEntries) || MAX_BATCH_SIZE)));
    const ratios = normalizeMatrixRatios(options.ratios);
    const variables = extractTemplateVariables(template);
    const warnings = [];

    if (!template) {
      return {
        entries: [],
        lines: [],
        text: "",
        totalCombinations: 0,
        truncated: false,
        truncatedCount: 0,
        variables,
        missingVariables: variables.slice(),
        warnings: ["请先输入包含【变量】占位符的提示词模板"]
      };
    }

    const rawVars = options.variables && typeof options.variables === "object" ? options.variables : {};
    const parsedVarLists = new Map();
    const missingVariables = [];
    for (const name of variables) {
      const rawValue = Object.prototype.hasOwnProperty.call(rawVars, name) ? rawVars[name] : "";
      const values = parseVariableValues(rawValue);
      if (values.length) {
        parsedVarLists.set(name, values);
      } else {
        missingVariables.push(name);
      }
    }

    if (missingVariables.length) {
      warnings.push(`以下变量尚未填值，将保留原占位符：${missingVariables.join("、")}`);
    }

    const maxCombosNeeded = Math.max(1, Math.ceil(maxEntries / ratios.length));
    let valueCombos = [{}];
    let totalVarCombos = 1;
    const activeNames = [...parsedVarLists.keys()];
    if (activeNames.length) {
      if (mode === "zip") {
        const lengths = activeNames.map((name) => parsedVarLists.get(name).length);
        const maxLen = Math.max(...lengths);
        totalVarCombos = maxLen;
        if (new Set(lengths).size > 1 && lengths.some((len) => len > 1 && len !== maxLen)) {
          warnings.push("按行配对模式下各变量项数不一致，较短列表已按最后一项补齐");
        }
        const rowsToBuild = Math.min(maxLen, maxCombosNeeded);
        valueCombos = [];
        for (let i = 0; i < rowsToBuild; i += 1) {
          const combo = {};
          for (const name of activeNames) {
            const list = parsedVarLists.get(name);
            combo[name] = list[Math.min(i, list.length - 1)];
          }
          valueCombos.push(combo);
        }
      } else {
        for (const name of activeNames) {
          const len = parsedVarLists.get(name).length;
          totalVarCombos = totalVarCombos > Math.floor(Number.MAX_SAFE_INTEGER / len)
            ? Number.MAX_SAFE_INTEGER
            : totalVarCombos * len;
        }
        valueCombos = [{}];
        for (const name of activeNames) {
          const list = parsedVarLists.get(name);
          const next = [];
          outerBuild: for (const existing of valueCombos) {
            for (const value of list) {
              next.push({ ...existing, [name]: value });
              if (next.length >= maxCombosNeeded) break outerBuild;
            }
          }
          valueCombos = next;
        }
      }
    }

    const totalCombinations = totalVarCombos > Math.floor(Number.MAX_SAFE_INTEGER / ratios.length)
      ? Number.MAX_SAFE_INTEGER
      : totalVarCombos * ratios.length;
    const truncated = totalCombinations > maxEntries;
    const truncatedCount = Math.max(0, totalCombinations - maxEntries);
    if (truncated) {
      warnings.push(`共生成 ${totalCombinations} 条组合，已按单批上限截断为前 ${maxEntries} 条`);
    }

    const entries = [];
    const lines = [];
    const multiRatio = ratios.length > 1 || ratios[0] !== "auto";
    outer: for (const combo of valueCombos) {
      const filledPrompt = sanitizeLineSegment(fillTemplateVariables(template, combo));
      const varNoteParts = activeNames
        .filter((name) => parsedVarLists.get(name).length > 1 || activeNames.length === 1)
        .map((name) => combo[name]);
      for (const ratio of ratios) {
        if (entries.length >= maxEntries) break outer;
        const noteParts = [...varNoteParts];
        if (ratios.length > 1) noteParts.push(ratio === "auto" ? "自适应" : ratio);
        const note = sanitizeLineSegment(noteParts.join(" · "));
        entries.push({
          prompt: filledPrompt,
          ratio,
          note,
          values: { ...combo }
        });
        if (note) {
          lines.push(`${filledPrompt} | ${ratio} | ${note}`);
        } else if (multiRatio) {
          lines.push(`${filledPrompt} | ${ratio}`);
        } else {
          lines.push(filledPrompt);
        }
      }
    }

    return {
      entries,
      lines,
      text: lines.join("\n"),
      totalCombinations,
      truncated,
      truncatedCount,
      variables,
      missingVariables,
      warnings
    };
  }

  const api = {
    MAX_BATCH_SIZE,
    ASPECT_RATIO_VALUES,
    MATRIX_MODES,
    MATRIX_PRESETS,
    splitAspectRatioValue,
    parseBatchLines,
    buildSummary,
    selectImageFiles,
    selectClipboardImageFiles,
    extractTemplateVariables,
    parseVariableValues,
    fillTemplateVariables,
    expandVariableMatrix
  };
  globalThis.__jsbBatchCreatePolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
