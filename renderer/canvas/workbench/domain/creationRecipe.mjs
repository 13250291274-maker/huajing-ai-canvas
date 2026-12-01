export const RECIPE_FORMAT = "huajing-creation-recipe";
export const RECIPE_FORMAT_VERSION = 1;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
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

export function renderRecipePrompt(template, vars = {}) {
  const source = String(template || "");
  const map = {
    "商品名": String(vars.productName || ""),
    "序号": String(vars.index ?? ""),
    "原图名": String(vars.sourceName || ""),
    productName: String(vars.productName || ""),
    index: String(vars.index ?? ""),
    sourceName: String(vars.sourceName || "")
  };
  return source.replace(/\{\{\s*(商品名|序号|原图名|productName|index|sourceName)\s*\}\}/g, (_, key) => map[key] ?? "").trim();
}

function normalizeFixedRefs(refs) {
  if (!Array.isArray(refs)) return [];
  return refs.map((entry, index) => {
    if (!isPlainRecord(entry)) throw new TypeError(`固定参考图[${index}]无效。`);
    const favoriteId = requiredText(entry.favoriteId, `固定参考图[${index}].favoriteId`);
    const sha256 = requiredText(entry.sha256, `固定参考图[${index}].sha256`).toLowerCase();
    if (!SHA256_PATTERN.test(sha256)) throw new TypeError(`固定参考图[${index}].sha256 格式无效。`);
    return { favoriteId, sha256 };
  });
}

export function validateCreationRecipe(input) {
  if (!isPlainRecord(input)) throw new TypeError("创作配方格式无效。");
  assertSerializableRecipeValue(input, "创作配方");

  const recipeId = requiredText(input.recipeId, "配方编号");
  const name = requiredText(input.name, "配方名称").slice(0, 80);
  const revision = Number.isSafeInteger(input.revision) && input.revision >= 1 ? input.revision : 1;

  const gen = isPlainRecord(input.generation) ? input.generation : {};
  const promptTemplate = requiredText(gen.promptTemplate, "提示词模板");
  const outputsPerItem = Number.isSafeInteger(gen.outputsPerItem) && gen.outputsPerItem >= 1 && gen.outputsPerItem <= 8
    ? gen.outputsPerItem : 1;

  const ref = isPlainRecord(input.refinement) ? input.refinement : {};
  const refEnabled = Boolean(ref.enabled);
  const refMode = ["off", "grid", "selection"].includes(ref.mode) ? ref.mode : (refEnabled ? "grid" : "off");
  const rows = Number.isSafeInteger(ref.rows) && ref.rows >= 1 && ref.rows <= 4 ? ref.rows : 2;
  const cols = Number.isSafeInteger(ref.cols) && ref.cols >= 1 && ref.cols <= 4 ? ref.cols : 2;
  const overlap = Number.isSafeInteger(ref.overlap) && ref.overlap >= 0 && ref.overlap <= 512 ? ref.overlap : 64;
  const featherWidth = Number.isSafeInteger(ref.featherWidth) && ref.featherWidth >= 0 && ref.featherWidth <= 4096 ? ref.featherWidth : 0;

  const exp = isPlainRecord(input.exportPolicy) ? input.exportPolicy : {};
  const exportMode = exp.mode === "zip" ? "zip" : "directory";
  const grouping = exp.grouping === "flat" ? "flat" : "by-product";

  const nowTs = Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : Date.now();
  const createdAt = Number.isFinite(Number(input.createdAt)) ? Number(input.createdAt) : nowTs;

  return Object.freeze({
    recipeId,
    name,
    description: typeof input.description === "string" ? input.description.trim().slice(0, 300) : "",
    revision,
    generation: Object.freeze({
      promptTemplate,
      variableMode: typeof gen.variableMode === "string" ? gen.variableMode : "product",
      aspectRatio: typeof gen.aspectRatio === "string" ? gen.aspectRatio : "auto",
      aspectRatioEnabled: Boolean(gen.aspectRatioEnabled),
      transparentBackground: Boolean(gen.transparentBackground),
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
    exportPolicy: Object.freeze({
      mode: exportMode,
      grouping,
      productDirTemplate: typeof exp.productDirTemplate === "string" && exp.productDirTemplate.trim()
        ? exp.productDirTemplate.trim() : "{{商品名}}",
      fileNameTemplate: typeof exp.fileNameTemplate === "string" && exp.fileNameTemplate.trim()
        ? exp.fileNameTemplate.trim() : "{{序号}}-成品",
      includePrompts: Boolean(exp.includePrompts)
    }),
    createdAt,
    updatedAt: nowTs
  });
}

export function extractRecipeFromProject({
  recipeId,
  name,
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
  const promptTemplate = String(firstTask?.prompt || refinementJob?.prompt || "为{{商品名}}生成电商精修主图").trim();
  return validateCreationRecipe({
    recipeId: recipeId || `recipe-${ts}`,
    name: name || `${project?.name || "画布"}配方`,
    description,
    revision: 1,
    generation: {
      promptTemplate,
      variableMode: "product",
      aspectRatio: firstTask?.aspectRatio || "auto",
      aspectRatioEnabled: Boolean(firstTask?.aspectRatioEnabled),
      transparentBackground: Boolean(firstTask?.transparentBackground),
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
      compositionMode: "strict",
      featherWidth: 0
    } : { enabled: false, mode: "off" },
    exportPolicy: {
      mode: exportConfig.mode || "directory",
      grouping: "by-product",
      includePrompts: Boolean(exportConfig.includePrompts)
    },
    createdAt: ts,
    updatedAt: ts
  });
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
    createdAt: ts,
    updatedAt: ts
  });
}
