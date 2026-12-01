const MAX_WORKFLOW_ITEMS = 1000;
const EPHEMERAL_KEYS = /^(bloburl|objecturl|session(?:id|key)?|tab(?:id|index|number)?|(?:temporary)?site(?:id|key|token)?|cookie|credentials?|accessToken|authToken|loginState)$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

function assertSerializableTemplateValue(value, keyPath = "template", ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    if (typeof value === "string" && /^blob:/i.test(value)) throw new TypeError("模板不能保存临时 Blob URL。");
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("模板字段必须是有限数字。");
    return;
  }
  if (typeof value !== "object") throw new TypeError("模板必须只包含可保存的数据。");
  if (typeof Blob !== "undefined" && value instanceof Blob) throw new TypeError("模板不能保存图片 Blob。");
  if (typeof File !== "undefined" && value instanceof File) throw new TypeError("模板不能保存临时文件对象。");
  if (value instanceof URL) throw new TypeError("模板不能保存临时 URL。");
  if (ancestors.has(value)) throw new TypeError("模板数据不能包含循环引用。");
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError("模板必须只包含普通对象数据。");
  }

  ancestors.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (EPHEMERAL_KEYS.test(key)) throw new TypeError("模板不能保存会话、临时标签或本地引用信息。");
    assertSerializableTemplateValue(child, `${keyPath}.${key}`, ancestors);
  }
  ancestors.delete(value);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function normalizeVariables(variables) {
  if (!Array.isArray(variables)) throw new TypeError("工作流变量必须是列表。");
  const names = new Set();
  return variables.map((entry) => {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (!name || names.has(name)) throw new RangeError("工作流变量名称不能为空或重复。");
    names.add(name);
    if (!Array.isArray(entry.values) || entry.values.length === 0 || entry.values.some((value) => typeof value !== "string")) {
      throw new RangeError(`工作流变量“${name}”需要至少一个文字值。`);
    }
    return { name, values: [...entry.values] };
  });
}

export function normalizeWorkflowReferenceInputs(referenceInputs = []) {
  if (!Array.isArray(referenceInputs)) throw new TypeError("工作流收藏参考图必须是列表。");
  const ids = new Set();
  return referenceInputs.map((entry) => {
    const favoriteId = typeof entry?.favoriteId === "string" ? entry.favoriteId.trim() : "";
    const sha256 = typeof entry?.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
    if (!/^favorite-[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(favoriteId)) throw new RangeError("工作流收藏编号无效。");
    if (!SHA256_PATTERN.test(sha256)) throw new RangeError("工作流收藏摘要无效。");
    if (ids.has(favoriteId)) throw new RangeError("工作流收藏参考图不能重复。");
    ids.add(favoriteId);
    const normalized = { favoriteId, sha256 };
    if (entry.name !== undefined) {
      if (typeof entry.name !== "string") throw new TypeError("工作流收藏名称无效。");
      const name = entry.name.trim();
      if (/^blob:/i.test(name)) throw new TypeError("工作流收藏名称不能包含临时 Blob URL。");
      if (name) normalized.name = name;
    }
    return normalized;
  });
}

function normalizeStep(step, index) {
  if (!step || typeof step !== "object" || Array.isArray(step)) throw new TypeError("工作流阶段定义无效。");
  const stepId = typeof step.stepId === "string" ? step.stepId.trim() : "";
  const promptTemplate = typeof step.promptTemplate === "string" ? step.promptTemplate : "";
  const mode = step.mode || "pair";
  const repeatCount = step.repeatCount ?? 1;
  const maxItems = step.maxItems ?? 200;
  const aspectRatio = step.aspectRatio ?? "auto";
  const transparentBackground = step.transparentBackground ?? false;
  if (!stepId || !promptTemplate.trim()) throw new RangeError("每个工作流阶段都需要编号和提示词模板。");
  if (mode !== "pair" && mode !== "combine") throw new RangeError("工作流阶段组合方式无效。");
  if (!Number.isSafeInteger(repeatCount) || repeatCount < 1) throw new RangeError("阶段重复次数必须是正整数。");
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > MAX_WORKFLOW_ITEMS) {
    throw new RangeError(`阶段任务上限必须在 1 到 ${MAX_WORKFLOW_ITEMS} 之间。`);
  }
  if (typeof aspectRatio !== "string" || !aspectRatio.trim()) throw new RangeError("阶段画布比例无效。");
  if (typeof transparentBackground !== "boolean") throw new RangeError("阶段透明背景选项无效。");
  return {
    stepId,
    name: String(step.name || `阶段 ${index + 1}`),
    promptTemplate,
    mode,
    repeatCount,
    maxItems,
    aspectRatio: aspectRatio.trim(),
    transparentBackground
  };
}

function normalizeResultRule(rule) {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new TypeError("两阶段工作流需要结果选择规则。");
  if (rule.mode === "ordinal") {
    if (!Number.isSafeInteger(rule.ordinal) || rule.ordinal < 1) throw new RangeError("固定结果序号必须是正整数。");
    return { mode: "ordinal", ordinal: rule.ordinal };
  }
  if (rule.mode === "all") {
    if (!Number.isSafeInteger(rule.maxResultsPerItem) || rule.maxResultsPerItem < 1 || rule.maxResultsPerItem > MAX_WORKFLOW_ITEMS) {
      throw new RangeError(`全部结果的每项上限必须在 1 到 ${MAX_WORKFLOW_ITEMS} 之间。`);
    }
    return { mode: "all", maxResultsPerItem: rule.maxResultsPerItem };
  }
  throw new RangeError("结果选择方式必须是固定序号或全部结果。");
}

function normalizeSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) throw new TypeError("工作流来源快照无效。");
  const normalized = {};
  if (source.recipeId !== undefined) {
    if (typeof source.recipeId !== "string") throw new TypeError("来源配方编号无效。");
    normalized.recipeId = source.recipeId;
  }
  if (source.recipeRevision !== undefined) {
    if (typeof source.recipeRevision !== "string" && typeof source.recipeRevision !== "number") {
      throw new TypeError("来源配方修订号无效。");
    }
    normalized.recipeRevision = source.recipeRevision;
  }
  if (source.expandedText !== undefined) {
    if (typeof source.expandedText !== "string") throw new TypeError("来源配方文本无效。");
    normalized.expandedText = source.expandedText;
  }
  return normalized;
}

export function createWorkflowTemplate(input = {}) {
  assertSerializableTemplateValue(input);
  const templateId = typeof input.templateId === "string" ? input.templateId.trim() : "";
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const revision = input.revision ?? 1;
  if (!templateId || !name) throw new RangeError("工作流模板需要编号和名称。");
  if (!Number.isSafeInteger(revision) || revision < 1) throw new RangeError("模板修订号必须是正整数。");
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 2) {
    throw new RangeError("首版工作流只支持一个或两个阶段。");
  }

  const steps = input.steps.map(normalizeStep);
  if (new Set(steps.map(({ stepId }) => stepId)).size !== steps.length) throw new RangeError("工作流阶段编号不能重复。");
  const variables = normalizeVariables(input.variables ?? []);
  if (!Array.isArray(input.bindings ?? [])) throw new TypeError("工作流阶段绑定必须是列表。");
  const bindings = (input.bindings ?? []).map((binding) => ({
    fromStepId: binding.fromStepId,
    toStepId: binding.toStepId,
    type: binding.type
  }));
  let resultRule = null;
  if (steps.length === 2) {
    if (bindings.length !== 1
      || bindings[0]?.fromStepId !== steps[0].stepId
      || bindings[0]?.toStepId !== steps[1].stepId
      || bindings[0]?.type !== "image") {
      throw new RangeError("两阶段工作流必须把第一阶段图像结果绑定到第二阶段。");
    }
    resultRule = normalizeResultRule(input.resultRule);
  } else if (bindings.length > 0 || input.resultRule != null) {
    throw new RangeError("单阶段工作流不能声明下游绑定或结果选择规则。");
  }

  return deepFreeze({
    templateId,
    name,
    revision,
    variables,
    steps,
    ...(input.referenceInputs === undefined ? {} : { referenceInputs: normalizeWorkflowReferenceInputs(input.referenceInputs) }),
    bindings,
    resultRule,
    source: normalizeSource(input.source ?? {})
  });
}

export function reviseWorkflowTemplate(template, patch = {}) {
  const current = createWorkflowTemplate(template);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new TypeError("模板修订内容无效。");
  return createWorkflowTemplate({
    ...current,
    ...patch,
    templateId: current.templateId,
    revision: current.revision + 1
  });
}
