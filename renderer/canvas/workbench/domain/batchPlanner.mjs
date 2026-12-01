const DEFAULT_MAX_ITEMS = 200;
const HARD_MAX_ITEMS = 1000;

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function countForPlan(mode, variables, repeatCount) {
  if (!Number.isSafeInteger(repeatCount) || repeatCount < 1) return 0n;

  let combinations = 1n;
  if (mode === "pair") {
    const lengths = variables.map(({ values }) => values.length).filter((length) => length > 1);
    if (lengths.some((length) => length !== lengths[0])) return 0n;
    combinations = BigInt(lengths[0] || 1);
  } else if (mode === "combine") {
    for (const { values } of variables) combinations *= BigInt(values.length);
  } else {
    return 0n;
  }
  return combinations * BigInt(repeatCount);
}

function expandCombinations(mode, variables) {
  if (mode === "pair") {
    const length = Math.max(1, ...variables.map(({ values }) => values.length));
    return Array.from({ length }, (_, index) =>
      variables.map(({ name, values }) => [name, values[values.length === 1 ? 0 : index]])
    );
  }

  const combinations = [];
  const current = [];
  function visit(index) {
    if (index === variables.length) {
      combinations.push([...current]);
      return;
    }
    const { name, values } = variables[index];
    for (const value of values) {
      current.push([name, value]);
      visit(index + 1);
      current.pop();
    }
  }
  visit(0);
  return combinations;
}

function serializableCount(count) {
  return count <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(count) : count.toString();
}

export function createBatchPlan({
  promptTemplate,
  variables = [],
  mode,
  repeatCount = 1,
  referenceAssetIds = [],
  availableReferenceAssetIds = [],
  maxItems = DEFAULT_MAX_ITEMS
} = {}) {
  const errors = [];
  const addError = (code, message, details = {}) => errors.push({ code, message, ...details });

  if (typeof promptTemplate !== "string" || !promptTemplate.trim()) {
    addError("INVALID_PROMPT_TEMPLATE", "请输入提示词模板。");
  }
  if (mode !== "pair" && mode !== "combine") {
    addError("INVALID_MODE", "请选择配对或组合方式。");
  }
  if (!Number.isSafeInteger(repeatCount) || repeatCount < 1) {
    addError("INVALID_REPEAT_COUNT", "重复次数必须是正整数。");
  }
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > HARD_MAX_ITEMS) {
    addError("INVALID_MAX_ITEMS", `单次计划上限必须在 1 到 ${HARD_MAX_ITEMS} 之间。`);
  }

  const normalizedVariables = [];
  const seenNames = new Set();
  if (!Array.isArray(variables)) {
    addError("INVALID_VARIABLES", "变量列表格式无效。");
  } else {
    for (const variable of variables) {
      const name = typeof variable?.name === "string" ? variable.name.trim() : "";
      if (!name || /[{}]/.test(name)) {
        addError("INVALID_VARIABLE_NAME", "变量名称不能为空或包含花括号。");
        continue;
      }
      if (seenNames.has(name)) {
        addError("DUPLICATE_VARIABLE_NAME", `变量“${name}”重复。`, { name });
        continue;
      }
      seenNames.add(name);
      if (!Array.isArray(variable.values) || variable.values.length === 0) {
        addError("INVALID_VARIABLE_VALUES", `变量“${name}”需要至少一个值。`, { name });
        normalizedVariables.push({ name, values: [] });
        continue;
      }
      const values = [];
      for (const value of variable.values) {
        if (typeof value !== "string") {
          addError("INVALID_VARIABLE_VALUE", `变量“${name}”的值必须是文字。`, { name });
          values.push("");
          continue;
        }
        if (!value.trim()) addError("EMPTY_REQUIRED_VALUE", `变量“${name}”有空值。`, { name });
        values.push(value);
      }
      normalizedVariables.push({ name, values });
    }
  }

  const template = typeof promptTemplate === "string" ? promptTemplate : "";
  const placeholderPattern = /{{([^{}]*)}}/g;
  let placeholderMatch;
  while ((placeholderMatch = placeholderPattern.exec(template))) {
    const name = placeholderMatch[1].trim();
    if (!name || !seenNames.has(name)) {
      addError("UNKNOWN_PLACEHOLDER", `模板中的变量“${name}”没有对应值。`, { name });
    }
  }
  if (template.replace(placeholderPattern, "").includes("{") || template.replace(placeholderPattern, "").includes("}")) {
    addError("UNMATCHED_PLACEHOLDER", "模板中有未配对的花括号。");
  }

  if (mode === "pair") {
    const lengths = normalizedVariables.map(({ values }) => values.length).filter((length) => length > 1);
    if (lengths.some((length) => length !== lengths[0])) {
      addError("PAIR_LENGTH_MISMATCH", "配对方式下，多值变量的数量必须一致。");
    }
  }

  const referenceIds = [];
  const seenReferenceIds = new Set();
  if (!Array.isArray(referenceAssetIds)) {
    addError("INVALID_REFERENCE_ASSET_ID", "参考素材编号列表无效。");
  } else {
    for (const assetId of referenceAssetIds) {
      if (typeof assetId !== "string" || !assetId.trim() || seenReferenceIds.has(assetId)) {
        addError("INVALID_REFERENCE_ASSET_ID", "参考素材编号无效或重复。", { assetId });
        continue;
      }
      seenReferenceIds.add(assetId);
      referenceIds.push(assetId);
    }
  }
  if (!Array.isArray(availableReferenceAssetIds)) {
    addError("INVALID_AVAILABLE_REFERENCES", "可用参考素材列表无效。");
  }
  const availableReferences = new Set(Array.isArray(availableReferenceAssetIds)
    ? availableReferenceAssetIds.filter((assetId) => typeof assetId === "string")
    : []);
  for (const assetId of referenceIds) {
    if (!availableReferences.has(assetId)) {
      addError("MISSING_REFERENCE_ASSET", `找不到参考素材“${assetId}”。`, { assetId });
    }
  }

  const ratioVariable = normalizedVariables.find(({ name }) => name === "比例");
  if (ratioVariable) {
    const allowlist = globalThis.__jsbBatchCreatePolicy?.ASPECT_RATIO_VALUES;
    if (!Array.isArray(allowlist)) {
      addError("RATIO_POLICY_UNAVAILABLE", "画布比例选项暂时不可用。");
    } else {
      ratioVariable.values.forEach((rawValue) => {
        const value = rawValue.trim();
        if (!allowlist.includes(value)) {
          addError("INVALID_ASPECT_RATIO", `比例“${value}”不受支持。`, { value });
        }
      });
    }
  }

  const plannedBigInt = countForPlan(mode, normalizedVariables, repeatCount);
  const plannedCount = serializableCount(plannedBigInt);
  if (Number.isSafeInteger(maxItems) && maxItems >= 1 && maxItems <= HARD_MAX_ITEMS && plannedBigInt > BigInt(maxItems)) {
    addError("MAX_ITEMS_EXCEEDED", `计划包含 ${plannedCount} 项，超过上限 ${maxItems} 项。`, { plannedCount, maxItems });
  }

  const items = [];
  if (errors.length === 0 && plannedBigInt > 0n) {
    const combinations = expandCombinations(mode, normalizedVariables);
    combinations.forEach((combination, combinationIndex) => {
      const selectedValues = Object.fromEntries(combination);
      const prompt = template.replace(placeholderPattern, (_match, rawName) => String(selectedValues[rawName.trim()]));
      const aspectRatio = ratioVariable ? String(selectedValues["比例"]).trim() : "auto";
      for (let repeatOrdinal = 1; repeatOrdinal <= repeatCount; repeatOrdinal += 1) {
        items.push({
          ordinal: items.length + 1,
          combinationOrdinal: combinationIndex + 1,
          repeatOrdinal,
          prompt,
          variables: selectedValues,
          aspectRatio,
          referenceAssetIds: [...referenceIds]
        });
      }
    });
  }

  return deepFreeze({
    valid: errors.length === 0,
    mode: mode === "pair" || mode === "combine" ? mode : null,
    repeatCount: Number.isSafeInteger(repeatCount) && repeatCount > 0 ? repeatCount : null,
    maxItems: Number.isSafeInteger(maxItems) && maxItems >= 1 && maxItems <= HARD_MAX_ITEMS ? maxItems : null,
    plannedCount,
    items,
    errors
  });
}
