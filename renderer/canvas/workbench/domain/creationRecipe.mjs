import { applyBrandPaletteToPrompt, normalizeBrandPalette } from "./brandPalette.mjs";

export const RECIPE_FORMAT = "huajing-creation-recipe";
export const RECIPE_FORMAT_VERSION = 1;
export const RECIPE_CATEGORIES = Object.freeze(["食品", "母婴", "包装", "节日大促", "通用"]);
export const RECIPE_WEB_PROVIDERS = Object.freeze(["chatopens", "chatopensWork", "gemini", "chatgpt"]);
export const PROMPT_VARIABLE_SLOTS = Object.freeze(["产品名", "卖点", "背景"]);

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SLOT_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;
const HAS_SLOT_PATTERN = /\{\{\s*[^{}]+?\s*\}\}/;
const FORBIDDEN_KEY_PATTERN = /(?:access|refresh)?token|cookie|authorization|credential|password|secret|session(?:id)?/i;
const FORBIDDEN_PATH_PATTERN = /(?:^[A-Za-z]:[\\/]|^\\\\|^\/(?:Users|home|var|etc|tmp)\/|^blob:|^data:)/i;

function isPlainRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
}

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value.trim();
}

function clampUnitNumber(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(1, Math.max(0, Math.round(num * 1000) / 1000));
}

function optionalDimension(value) {
  if (value === undefined || value === null || value === "") return null;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < 64 || num > 8192) return null;
  return num;
}

export function assertSerializableRecipeValue(value, label = "配方数据", ancestors = new Set()) {
  if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") {
    if (typeof value === "string" && FORBIDDEN_PATH_PATTERN.test(value.trim())) {
      throw new TypeError(`${label}禁止包含本机绝对路径或临时对象地址。`);
    }
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label}只能包含有限数字。`);
    return;
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    throw new TypeError(`${label}不能直接存储二进制 Blob。`);
  }
  if (typeof value !== "object") {
    throw new TypeError(`${label}包含不可序列化的值。`);
  }
  if (ancestors.has(value)) throw new TypeError(`${label}存在循环引用。`);
  ancestors.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertSerializableRecipeValue(value[i], `${label}[${i}]`, ancestors);
    }
  } else {
    if (!isPlainRecord(value)) throw new TypeError(`${label}必须是纯 JSON 对象。`);
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEY_PATTERN.test(key)) {
        throw new TypeError(`${label}禁止包含敏感凭证字段 ${key}。`);
      }
      assertSerializableRecipeValue(item, `${label}.${key}`, ancestors);
    }
  }
  ancestors.delete(value);
}

export function extractPromptVariables(template) {
  const source = String(template ?? "");
  const seen = new Set();
  const list = [];
  for (const match of source.matchAll(SLOT_PATTERN)) {
    const key = String(match[1] || "").trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      list.push(key);
    }
  }
  return list;
}

export function renderRecipePrompt(template, vars = {}) {
  const source = String(template ?? "");
  // Red line: custom prompts without {{...}} variable slots must pass through verbatim.
  if (!HAS_SLOT_PATTERN.test(source)) return source;

  const productValue = vars["产品名"] ?? vars["商品名"] ?? vars.productName ?? "";
  const sellingPointValue = vars["卖点"] ?? vars.sellingPoint ?? "";
  const backgroundValue = vars["背景"] ?? vars.background ?? "";
  const indexValue = vars["序号"] ?? vars.index ?? "";
  const sourceNameValue = vars["原图名"] ?? vars.sourceName ?? "";

  const aliasMap = {
    "产品名": String(productValue),
    "商品名": String(productValue),
    productName: String(productValue),
    "卖点": String(sellingPointValue),
    sellingPoint: String(sellingPointValue),
    "背景": String(backgroundValue),
    background: String(backgroundValue),
    "序号": String(indexValue),
    index: String(indexValue),
    "原图名": String(sourceNameValue),
    sourceName: String(sourceNameValue)
  };

  return source.replace(SLOT_PATTERN, (_, rawKey) => {
    const key = String(rawKey || "").trim();
    if (Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== undefined && vars[key] !== null) {
      return String(vars[key]);
    }
    if (Object.prototype.hasOwnProperty.call(aliasMap, key)) {
      return aliasMap[key];
    }
    return "";
  }).trim();
}

export function renderFinalRecipePrompt(recipe, vars = {}) {
  const rendered = renderRecipePrompt(recipe?.generation?.promptTemplate || "", vars);
  return applyBrandPaletteToPrompt(rendered, recipe?.brandPalette);
}

function normalizeFixedRefs(refs) {
  if (!Array.isArray(refs)) return [];
  return refs.map((entry, index) => {
    if (!isPlainRecord(entry)) throw new TypeError(`固定参考图[${index}]无效。`);
    const favoriteId = requiredText(entry.favoriteId, `固定参考图[${index}].favoriteId`);
    const sha256 = requiredText(entry.sha256, `固定参考图[${index}].sha256`).toLowerCase();
    if (!SHA256_PATTERN.test(sha256)) throw new TypeError(`固定参考图[${index}].sha256 格式无效。`);
    if (entry.strength !== undefined && entry.strength !== null) {
      const strength = clampUnitNumber(entry.strength, 0.7);
      return { favoriteId, sha256, strength };
    }
    return { favoriteId, sha256 };
  });
}

export function validateCreationRecipe(input) {
  if (!isPlainRecord(input)) throw new TypeError("创作配方格式无效。");
  assertSerializableRecipeValue(input, "创作配方");

  const recipeId = requiredText(input.recipeId, "配方编号");
  const name = requiredText(input.name, "配方名称").slice(0, 80);
  const category = RECIPE_CATEGORIES.includes(input.category) ? input.category : "通用";
  const isBuiltInSample = Boolean(input.isBuiltInSample);
  const revision = Number.isSafeInteger(input.revision) && input.revision >= 1 ? input.revision : 1;

  const gen = isPlainRecord(input.generation) ? input.generation : {};
  if (typeof gen.promptTemplate !== "string" || !gen.promptTemplate.trim()) {
    throw new TypeError("提示词模板不能为空。");
  }
  const promptTemplate = gen.promptTemplate;
  const outputsPerItem = Number.isSafeInteger(gen.outputsPerItem) && gen.outputsPerItem >= 1 && gen.outputsPerItem <= 8
    ? gen.outputsPerItem : 1;
  const providerId = typeof gen.providerId === "string" && RECIPE_WEB_PROVIDERS.includes(gen.providerId.trim())
    ? gen.providerId.trim() : "";
  const fallbackProviders = [];
  if (Array.isArray(gen.fallbackProviders)) {
    const seenProviders = new Set(providerId ? [providerId] : []);
    for (const candidate of gen.fallbackProviders) {
      if (typeof candidate !== "string") continue;
      const trimmed = candidate.trim();
      if (RECIPE_WEB_PROVIDERS.includes(trimmed) && !seenProviders.has(trimmed)) {
        seenProviders.add(trimmed);
        fallbackProviders.push(trimmed);
      }
    }
  }

  const ref = isPlainRecord(input.refinement) ? input.refinement : {};
  const refEnabled = Boolean(ref.enabled);
  const refMode = ["off", "grid", "selection"].includes(ref.mode) ? ref.mode : (refEnabled ? "grid" : "off");
  const rows = Number.isSafeInteger(ref.rows) && ref.rows >= 1 && ref.rows <= 4 ? ref.rows : 2;
  const cols = Number.isSafeInteger(ref.cols) && ref.cols >= 1 && ref.cols <= 4 ? ref.cols : 2;
  const overlap = Number.isSafeInteger(ref.overlap) && ref.overlap >= 0 && ref.overlap <= 512 ? ref.overlap : 64;
  const featherWidth = Number.isSafeInteger(ref.featherWidth) && ref.featherWidth >= 0 && ref.featherWidth <= 4096 ? ref.featherWidth : 0;

  const comp = isPlainRecord(input.composition) ? input.composition : {};
  const compositionMode = comp.mode === "context" ? "context" : (comp.mode === "strict" ? "strict" : (ref.compositionMode === "context" ? "context" : "strict"));
  const compFeatherWidth = Number.isSafeInteger(comp.featherWidth) && comp.featherWidth >= 0 && comp.featherWidth <= 4096
    ? comp.featherWidth : featherWidth;

  const exp = isPlainRecord(input.exportPolicy) ? input.exportPolicy : {};
  const exportMode = exp.mode === "zip" ? "zip" : "directory";
  const grouping = exp.grouping === "flat" ? "flat" : "by-product";

  const nowTs = Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : Date.now();
  const createdAt = Number.isFinite(Number(input.createdAt)) ? Number(input.createdAt) : nowTs;

  return Object.freeze({
    recipeId,
    name,
    category,
    isBuiltInSample,
    description: typeof input.description === "string" ? input.description.trim().slice(0, 300) : "",
    revision,
    generation: Object.freeze({
      model: typeof gen.model === "string" ? gen.model.trim().slice(0, 120) : "",
      providerId,
      fallbackProviders: Object.freeze(fallbackProviders),
      promptTemplate,
      negativePrompt: typeof gen.negativePrompt === "string" ? gen.negativePrompt.slice(0, 2000) : "",
      variableMode: typeof gen.variableMode === "string" ? gen.variableMode : "product",
      aspectRatio: typeof gen.aspectRatio === "string" ? gen.aspectRatio : "auto",
      aspectRatioEnabled: Boolean(gen.aspectRatioEnabled),
      width: optionalDimension(gen.width),
      height: optionalDimension(gen.height),
      transparentBackground: Boolean(gen.transparentBackground),
      referenceStrength: clampUnitNumber(gen.referenceStrength, 0.7),
      outputsPerItem,
      fixedFavoriteRefs: Object.freeze(normalizeFixedRefs(gen.fixedFavoriteRefs))
    }),
    refinement: Object.freeze({
      enabled: refEnabled && refMode !== "off",
      mode: refEnabled ? refMode : "off",
      rows,
      cols,
      overlap,
      prompt: typeof ref.prompt === "string" ? ref.prompt.trim() : "",
      compositionMode: ref.compositionMode === "context" ? "context" : "strict",
      featherWidth
    }),
    composition: Object.freeze({
      mode: compositionMode,
      featherWidth: compFeatherWidth,
      blendOpacity: clampUnitNumber(comp.blendOpacity, 1),
      preserveAlpha: comp.preserveAlpha !== undefined ? Boolean(comp.preserveAlpha) : true
    }),
    exportPolicy: Object.freeze({
      mode: exportMode,
      grouping,
      productDirTemplate: typeof exp.productDirTemplate === "string" && exp.productDirTemplate.trim()
        ? exp.productDirTemplate.trim() : "{{商品名}}",
      fileNameTemplate: typeof exp.fileNameTemplate === "string" && exp.fileNameTemplate.trim()
        ? exp.fileNameTemplate.trim() : "{{序号}}-成品",
      includePrompts: Boolean(exp.includePrompts)
    }),
    brandPalette: (() => {
      const bp = normalizeBrandPalette(input.brandPalette);
      return Object.freeze({ enabled: bp.enabled, colors: Object.freeze(bp.colors), sourceName: bp.sourceName });
    })(),
    createdAt,
    updatedAt: nowTs
  });
}

export function extractRecipeFromProject({
  recipeId,
  name,
  category = "通用",
  description = "",
  project = {},
  refinementJob = null,
  exportConfig = {},
  fixedFavoriteRefs = [],
  now = () => Date.now()
} = {}) {
  const ts = now();
  const firstTask = Array.isArray(project?.graph?.nodes)
    ? project.graph.nodes.find((node) => node?.kind === "task")
    : null;
  const promptTemplate = String(firstTask?.prompt || refinementJob?.prompt || "{{产品名}} {{卖点}} {{背景}}").trim();
  const compFeather = Number.isSafeInteger(refinementJob?.featherWidth) ? refinementJob.featherWidth : 0;
  return validateCreationRecipe({
    recipeId: recipeId || `recipe-${ts}`,
    name: name || `${project?.name || "画布"}配方`,
    category,
    isBuiltInSample: false,
    description,
    revision: 1,
    generation: {
      model: typeof firstTask?.model === "string" ? firstTask.model : "",
      promptTemplate,
      negativePrompt: typeof firstTask?.negativePrompt === "string" ? firstTask.negativePrompt : "",
      variableMode: "product",
      aspectRatio: firstTask?.aspectRatio || "auto",
      aspectRatioEnabled: Boolean(firstTask?.aspectRatioEnabled),
      width: optionalDimension(firstTask?.width),
      height: optionalDimension(firstTask?.height),
      transparentBackground: Boolean(firstTask?.transparentBackground),
      referenceStrength: clampUnitNumber(firstTask?.referenceStrength, 0.7),
      outputsPerItem: 1,
      fixedFavoriteRefs
    },
    refinement: refinementJob ? {
      enabled: true,
      mode: refinementJob.kind === "selection" ? "selection" : "grid",
      rows: refinementJob.rows || 2,
      cols: refinementJob.cols || 2,
      overlap: refinementJob.overlap ?? 64,
      prompt: refinementJob.prompt || "",
      compositionMode: refinementJob.compositionMode === "context" ? "context" : "strict",
      featherWidth: compFeather
    } : { enabled: false, mode: "off" },
    composition: {
      mode: refinementJob?.compositionMode === "context" ? "context" : "strict",
      featherWidth: compFeather,
      blendOpacity: 1,
      preserveAlpha: true
    },
    exportPolicy: {
      mode: exportConfig.mode || "directory",
      grouping: "by-product",
      includePrompts: Boolean(exportConfig.includePrompts)
    },
    createdAt: ts,
    updatedAt: ts
  });
}

export function duplicateCreationRecipe(recipe, { newId, now = () => Date.now(), name } = {}) {
  const source = validateCreationRecipe(recipe);
  const ts = now();
  const recipeId = typeof newId === "function" ? newId("recipe") : `recipe-${ts}`;
  const nextName = typeof name === "string" && name.trim()
    ? name.trim().slice(0, 80)
    : `${source.name.slice(0, 75)}（副本）`;
  return validateCreationRecipe({
    ...source,
    recipeId,
    name: nextName,
    isBuiltInSample: false,
    revision: 1,
    createdAt: ts,
    updatedAt: ts
  });
}

export function createBuiltinSampleRecipes() {
  const specs = [
    { recipeId: "sample-food", name: "食品空白示例配方", category: "食品" },
    { recipeId: "sample-maternal", name: "母婴空白示例配方", category: "母婴" },
    { recipeId: "sample-packaging", name: "包装空白示例配方", category: "包装" },
    { recipeId: "sample-promo", name: "节日大促空白示例配方", category: "节日大促" }
  ];
  return Object.freeze(specs.map((spec) => validateCreationRecipe({
    recipeId: spec.recipeId,
    name: spec.name,
    category: spec.category,
    isBuiltInSample: true,
    description: `${spec.category}类目空白模板，请按需填写变量槽位或替换为自己的提示词。`,
    revision: 1,
    generation: {
      model: "",
      promptTemplate: "{{产品名}} {{卖点}} {{背景}}",
      negativePrompt: "",
      aspectRatio: "1:1",
      aspectRatioEnabled: true,
      referenceStrength: 0.7,
      outputsPerItem: 1,
      fixedFavoriteRefs: []
    },
    refinement: { enabled: false, mode: "off", rows: 2, cols: 2, overlap: 64, featherWidth: 0 },
    composition: { mode: "strict", featherWidth: 0, blendOpacity: 1, preserveAlpha: true },
    exportPolicy: { mode: "directory", grouping: "by-product", includePrompts: false },
    createdAt: 0,
    updatedAt: 0
  })));
}

export function exportCreationRecipeJson(recipe) {
  const validated = validateCreationRecipe(recipe);
  return JSON.stringify({
    format: RECIPE_FORMAT,
    formatVersion: RECIPE_FORMAT_VERSION,
    recipe: validated
  }, null, 2);
}

export function importCreationRecipeJson(rawText, { newId, now = () => Date.now() } = {}) {
  if (typeof rawText !== "string" || !rawText.trim()) throw new TypeError("配方文件内容为空。");
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new TypeError("配方文件 JSON 格式无效。");
  }
  if (!isPlainRecord(parsed) || parsed.format !== RECIPE_FORMAT || parsed.formatVersion !== RECIPE_FORMAT_VERSION) {
    throw new TypeError("不支持的配方文件格式或版本。");
  }
  assertSerializableRecipeValue(parsed.recipe, "导入配方");
  const ts = now();
  const recipeId = typeof newId === "function" ? newId("recipe") : (parsed.recipe?.recipeId || `recipe-${ts}`);
  return validateCreationRecipe({
    ...parsed.recipe,
    recipeId,
    isBuiltInSample: false,
    createdAt: ts,
    updatedAt: ts
  });
}
