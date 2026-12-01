import { listCreativeProjectVersionIndex } from "../domain/creativeVersionIndex.mjs";

const MAX_SUMMARY_LENGTH = 4_000;

function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requiredText(value, label, maxLength = Infinity) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new TypeError(`${label}无效。`);
  }
  return value;
}

function cloneAndFreezeJson(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("交付快照只能包含有限数字。");
    return value;
  }
  if (!value || typeof value !== "object" || (!Array.isArray(value) && !isRecord(value))) {
    throw new TypeError("交付快照必须是普通 JSON 数据。");
  }
  if (ancestors.has(value)) throw new TypeError("交付快照不能包含循环引用。");
  ancestors.add(value);

  let copy;
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1 || keys.some((key) => key !== "length"
      && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))) {
      throw new TypeError("交付快照数组无效。");
    }
    copy = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) throw new TypeError("交付快照不能包含空项。");
      copy.push(cloneAndFreezeJson(value[index], ancestors));
    }
  } else {
    copy = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string" || ["__proto__", "prototype", "constructor"].includes(key)) {
        throw new TypeError("交付快照包含无效字段。");
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        throw new TypeError("交付快照字段必须是普通数据。");
      }
      Object.defineProperty(copy, key, {
        value: cloneAndFreezeJson(descriptor.value, ancestors),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
  }
  ancestors.delete(value);
  return Object.freeze(copy);
}

function copyIds(value, label) {
  if (!Array.isArray(value) || value.length === 0) throw new TypeError(`${label}必须至少包含一个版本。`);
  const ids = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new TypeError(`${label}不能包含空项。`);
    ids.push(requiredText(value[index], "版本编号"));
  }
  if (new Set(ids).size !== ids.length) throw new TypeError(`${label}不能包含重复版本。`);
  return ids;
}

export function createCreativeDeliverySetService({ projects, versionService, deliverySets, uuid, now } = {}) {
  if (typeof deliverySets?.createDeliverySet !== "function"
    || typeof uuid !== "function" || typeof now !== "function") {
    throw new TypeError("交付集存储或编号服务无效。");
  }

  async function freezeDeliverySet(input = {}) {
    if (!isRecord(input)) throw new TypeError("交付集数据无效。");
    const projectId = requiredText(input.projectId, "项目编号");
    const versionIds = copyIds(input.versionIds, "交付版本");
    if (Object.hasOwn(input, "summary")) throw new TypeError("素材摘要由版本快照生成。");
    let deliveryNote;
    if (input.deliveryNote !== undefined) {
      if (typeof input.deliveryNote !== "string" || input.deliveryNote.length > MAX_SUMMARY_LENGTH) {
        throw new TypeError("交付说明无效。");
      }
      deliveryNote = input.deliveryNote;
    }
    const versionIndex = await listCreativeProjectVersionIndex({ projects, versionService, projectId });
    for (const id of versionIds) {
      if (!versionIndex.has(id)) throw new Error("交付版本不属于该项目。");
    }

    const outputOrder = input.outputOrder === undefined ? [...versionIds] : copyIds(input.outputOrder, "输出顺序");
    if (outputOrder.length !== versionIds.length || outputOrder.some((id) => !versionIds.includes(id))) {
      throw new TypeError("输出顺序必须是交付版本的完整排列。");
    }

    const privacyInput = input.privacy === undefined ? {} : input.privacy;
    if (!isRecord(privacyInput)) throw new TypeError("隐私设置无效。");
    const includePrompts = privacyInput.includePrompts === undefined ? false : privacyInput.includePrompts;
    if (typeof includePrompts !== "boolean") throw new TypeError("提示词隐私设置无效。");
    const privacy = cloneAndFreezeJson({ ...privacyInput, includePrompts });

    const summary = outputOrder.map((versionId) => {
      const version = versionIndex.get(versionId);
      const sha256 = version.assetSha256;
      if (typeof sha256 !== "string" || !/^[a-f\d]{64}$/i.test(sha256)) {
        throw new TypeError("素材摘要 SHA-256 格式无效。");
      }
      if (!Number.isSafeInteger(version.assetSize) || version.assetSize <= 0) {
        throw new TypeError("素材摘要大小无效。");
      }
      if (typeof version.assetMimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(version.assetMimeType)) {
        throw new TypeError("素材摘要 MIME 类型无效。");
      }
      return {
        versionId,
        assetId: requiredText(version.assetId, "素材编号"),
        sha256,
        size: version.assetSize,
        mimeType: version.assetMimeType
      };
    });
    const snapshotInput = { versionIds, summary, outputOrder, privacy };
    if (deliveryNote !== undefined) snapshotInput.deliveryNote = deliveryNote;
    if (includePrompts) {
      snapshotInput.prompts = outputOrder.map((id) => ({
        versionId: id,
        prompt: typeof versionIndex.get(id).recipeSnapshot?.prompt === "string"
          ? versionIndex.get(id).recipeSnapshot.prompt
          : ""
      }));
    }
    const snapshot = cloneAndFreezeJson(snapshotInput);
    const id = requiredText(uuid(), "交付集编号");
    const createdAt = now();
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) throw new TypeError("交付时间无效。");
    const saved = await deliverySets.createDeliverySet({
      id: `delivery-${id}`,
      projectId,
      status: "frozen",
      frozen: true,
      snapshot,
      createdAt
    });
    if (!isRecord(saved) || saved.id !== `delivery-${id}` || saved.frozen !== true) {
      throw new Error("交付集保存回执无效。");
    }
    return { ...saved, snapshot: cloneAndFreezeJson(saved.snapshot) };
  }

  return Object.freeze({ freezeDeliverySet });
}
