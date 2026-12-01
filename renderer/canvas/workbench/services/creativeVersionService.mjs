function isRecord(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空`);
  return value;
}

function cloneAndFreeze(value, seen = new WeakMap()) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      throw new TypeError("快照必须是普通数据");
    }
    return value;
  }
  if (seen.has(value)) return seen.get(value);
  if (!Array.isArray(value) && !isRecord(value)) throw new TypeError("快照必须是普通数据");

  const copy = Array.isArray(value) ? new Array(value.length) : Object.create(Object.getPrototypeOf(value));
  seen.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") continue;
    if (typeof key !== "string") throw new TypeError("快照不能包含符号字段");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("快照字段必须是可枚举的数据字段");
    }
    Object.defineProperty(copy, key, {
      value: cloneAndFreeze(descriptor.value, seen),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return Object.freeze(copy);
}

function requireDependency(value, method, label) {
  if (!value || typeof value[method] !== "function") {
    throw new TypeError(`${label}.${method} is required`);
  }
}

export function createCreativeVersionService({ projects, assets, versions, uuid, now } = {}) {
  requireDependency(projects, "getProject", "projects");
  requireDependency(assets, "getAsset", "assets");
  requireDependency(versions, "createVersion", "versions");
  requireDependency(versions, "getVersion", "versions");
  requireDependency(versions, "listVersionsByProject", "versions");
  if (typeof uuid !== "function") throw new TypeError("uuid is required");
  if (typeof now !== "function") throw new TypeError("now is required");

  async function requireProject(projectId) {
    requiredText(projectId, "项目编号");
    const project = await projects.getProject(projectId);
    if (!project || project.id !== projectId) throw new Error("项目不存在");
    return project;
  }

  async function requireAsset(projectId, assetId) {
    requiredText(assetId, "素材编号");
    const asset = await assets.getAsset(assetId);
    if (!asset || asset.id !== assetId) throw new Error("素材不存在");
    if (asset.projectId !== projectId) throw new Error("素材不属于该项目");
    return asset;
  }

  async function createVersion(input = {}) {
    if (!isRecord(input)) throw new TypeError("版本数据必须是对象");
    const { projectId, assetId, parentVersionId, recipeSnapshot, sourceTask, title, notes } = input;
    await requireProject(projectId);
    const asset = await requireAsset(projectId, assetId);
    if (typeof asset.sha256 !== "string" || !/^[a-f\d]{64}$/i.test(asset.sha256)
      || !Number.isSafeInteger(asset.size) || asset.size < 1
      || typeof asset.mimeType !== "string" || !/^image\/[a-z0-9][a-z0-9.+-]*$/i.test(asset.mimeType)) {
      throw new TypeError("素材摘要、大小或图片格式无效");
    }

    let parent = null;
    if (parentVersionId !== undefined && parentVersionId !== null) {
      requiredText(parentVersionId, "父版本编号");
      parent = await versions.getVersion(parentVersionId);
      if (!parent || parent.id !== parentVersionId) throw new Error("父版本不存在");
      if (parent.projectId !== projectId) throw new Error("父版本不属于该项目");
    }

    if (!isRecord(recipeSnapshot) && !Array.isArray(recipeSnapshot)) {
      throw new TypeError("版本快照必须是对象或数组");
    }
    const frozenSnapshot = cloneAndFreeze(recipeSnapshot);
    let frozenSourceTask;
    if (sourceTask !== undefined) {
      if (!isRecord(sourceTask)) throw new TypeError("任务信息必须是对象");
      requiredText(sourceTask.taskId, "任务编号");
      frozenSourceTask = cloneAndFreeze(sourceTask);
    }

    const id = `version-${requiredText(uuid(), "版本编号")}`;
    const createdAt = now();
    if (typeof createdAt !== "number" || !Number.isFinite(createdAt)) throw new TypeError("版本时间无效");
    if (title !== undefined && (typeof title !== "string" || title.length > 512)) throw new TypeError("版本标题无效");
    if (notes !== undefined && (typeof notes !== "string" || notes.length > 4000)) throw new TypeError("版本备注无效");
    const record = {
      id,
      projectId,
      assetId,
      assetSha256: asset.sha256,
      assetSize: asset.size,
      assetMimeType: asset.mimeType,
      parentVersionId: parent ? parent.id : null,
      recipeSnapshot: frozenSnapshot,
      createdAt
    };
    if (title !== undefined) record.title = title;
    if (notes !== undefined) record.notes = notes;
    if (frozenSourceTask !== undefined) record.sourceTask = frozenSourceTask;

    const saved = await versions.createVersion(record);
    if (!isRecord(saved)) throw new Error("版本保存失败");
    return { ...saved, recipeSnapshot: cloneAndFreeze(saved.recipeSnapshot) };
  }

  async function listVersionTree(projectId) {
    await requireProject(projectId);
    const listed = await versions.listVersionsByProject(projectId);
    if (!Array.isArray(listed)) throw new TypeError("版本列表无效");

    const nodes = new Map();
    const assetsById = new Map();
    for (const version of listed) {
      if (!isRecord(version)) throw new TypeError("版本记录无效");
      requiredText(version.id, "版本编号");
      if (nodes.has(version.id)) throw new Error("版本编号重复");
      if (version.projectId !== projectId) throw new Error("版本关系跨项目");
      requiredText(version.assetId, "素材编号");
      if (!assetsById.has(version.assetId)) {
        assetsById.set(version.assetId, await requireAsset(projectId, version.assetId));
      }
      const sourceAsset = assetsById.get(version.assetId);
      if (version.assetSha256 !== sourceAsset.sha256 || version.assetSize !== sourceAsset.size
        || version.assetMimeType !== sourceAsset.mimeType) {
        throw new Error("版本素材摘要与冻结记录不一致");
      }
      const safeVersion = {
        ...version,
        recipeSnapshot: cloneAndFreeze(version.recipeSnapshot)
      };
      nodes.set(version.id, { version: safeVersion, children: [] });
    }

    const roots = [];
    for (const node of nodes.values()) {
      const parentId = node.version.parentVersionId;
      if (parentId === undefined || parentId === null) {
        roots.push(node);
        continue;
      }
      requiredText(parentId, "父版本编号");
      const parent = nodes.get(parentId);
      if (!parent) throw new Error("父版本不存在");
      if (parent.version.projectId !== node.version.projectId) throw new Error("父子版本关系跨项目");
      parent.children.push(node);
    }

    const visited = new Set();
    const pending = [...roots];
    while (pending.length) {
      const node = pending.pop();
      if (visited.has(node.version.id)) throw new Error("版本关系存在循环");
      visited.add(node.version.id);
      pending.push(...node.children);
    }
    if (visited.size !== nodes.size) throw new Error("版本关系存在循环");
    return roots;
  }

  return Object.freeze({ createVersion, listVersionTree });
}
