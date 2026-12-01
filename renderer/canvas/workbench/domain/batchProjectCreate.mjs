const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_ID_SUFFIX = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
const SOURCE_IMAGE_KINDS = new Set(["image", "result", "file"]);
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function requireId(value, prefix, label) {
  if (typeof value !== "string" || !value.startsWith(`${prefix}-`) || !SAFE_ID_SUFFIX.test(value.slice(prefix.length + 1))) {
    throw new TypeError(`${label}编号无效。`);
  }
  return value;
}

function requireProjectId(value, label) {
  if (typeof value !== "string" || !value.startsWith("project-") || !UUID_PATTERN.test(value.slice("project-".length))) {
    throw new TypeError(`${label}编号无效。`);
  }
  return value;
}

function requireSafeId(value, label) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) throw new TypeError(`${label}编号无效。`);
  return value;
}

function allReferenceAssets(payload) {
  return [...payload.referenceAssets, ...(payload.favoriteAssets || [])];
}

function normalizePayload(payload, aspectRatioValues) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError("批次命令内容无效。");
  const batchId = requireId(payload.batchId, "batch", "批次");
  const projectId = requireProjectId(payload.projectId, "新画布");
  const sourceProjectId = payload.sourceProjectId == null ? null : requireSafeId(payload.sourceProjectId, "源画布");
  if (projectId === sourceProjectId) throw new Error("新画布编号必须与源画布不同。");
  if (typeof payload.projectName !== "string" || !payload.projectName.trim() || payload.projectName.trim().length > 100) {
    throw new TypeError("批次画布名称无效。");
  }
  if (!Array.isArray(payload.items) || payload.items.length < 1 || payload.items.length > 1000) {
    throw new RangeError("批次任务数量无效。");
  }
  if (!Array.isArray(payload.referenceAssets)) throw new TypeError("批次参考图列表无效。");
  if (!Array.isArray(aspectRatioValues) || aspectRatioValues.length === 0) throw new Error("画布比例白名单不可用。");
  const ratios = new Set(aspectRatioValues);

  const itemIds = new Set();
  const taskIds = new Set();
  const items = payload.items.map((rawItem, index) => {
    const itemId = requireId(rawItem?.itemId, "item", "批次项");
    const taskId = requireId(rawItem?.taskId, "task", "任务");
    if (itemIds.has(itemId) || taskIds.has(taskId)) throw new RangeError("批次项或任务编号重复。");
    itemIds.add(itemId);
    taskIds.add(taskId);
    if (rawItem.ordinal !== index + 1) throw new RangeError("批次顺序无效。");
    if (typeof rawItem.prompt !== "string" || !rawItem.prompt.trim()) throw new TypeError("批次提示词不能为空。");
    if (typeof rawItem.aspectRatio !== "string" || !ratios.has(rawItem.aspectRatio)) throw new TypeError("批次画布比例无效。");
    if (typeof rawItem.transparentBackground !== "boolean") throw new TypeError("批次透明背景选项无效。");
    if (!Array.isArray(rawItem.referenceAssetIds)) throw new TypeError("批次参考图编号列表无效。");
    const referenceAssetIds = rawItem.referenceAssetIds.map((assetId) => requireId(assetId, "asset", "参考图"));
    if (new Set(referenceAssetIds).size !== referenceAssetIds.length) throw new RangeError("任务参考图编号重复。");
    return { itemId, taskId, ordinal: rawItem.ordinal, prompt: rawItem.prompt, aspectRatio: rawItem.aspectRatio, transparentBackground: rawItem.transparentBackground, referenceAssetIds };
  });

  const sourceAssetIds = new Set();
  const sourceNodeIds = new Set();
  const copyAssetIds = new Set();
  const copyNodeIds = new Set();
  const referenceAssets = payload.referenceAssets.map((rawAsset) => {
    const sourceNodeId = requireSafeId(rawAsset?.sourceNodeId, "源参考图节点");
    const sourceAssetId = requireSafeId(rawAsset?.sourceAssetId, "源参考素材");
    const assetId = requireId(rawAsset?.assetId, "asset", "副本素材");
    const nodeId = requireId(rawAsset?.nodeId, "image", "副本参考图节点");
    if (sourceAssetId === assetId || sourceNodeId === nodeId) throw new RangeError("参考图副本必须使用新的编号。");
    if (sourceAssetIds.has(sourceAssetId) || sourceNodeIds.has(sourceNodeId) || copyAssetIds.has(assetId) || copyNodeIds.has(nodeId)) {
      throw new RangeError("批次参考图编号重复。");
    }
    if (typeof rawAsset.title !== "string") throw new TypeError("参考图名称无效。");
    sourceAssetIds.add(sourceAssetId);
    sourceNodeIds.add(sourceNodeId);
    copyAssetIds.add(assetId);
    copyNodeIds.add(nodeId);
    return { sourceType: "project", sourceNodeId, sourceAssetId, assetId, nodeId, title: rawAsset.title };
  });
  const favoriteAssets = payload.favoriteAssets === undefined ? [] : payload.favoriteAssets;
  if (!Array.isArray(favoriteAssets)) throw new TypeError("批次收藏参考图列表无效。");
  const normalizedFavorites = favoriteAssets.map((rawAsset) => {
    const favoriteId = requireSafeId(rawAsset?.favoriteId, "收藏参考图");
    if (!favoriteId.startsWith("favorite-")) throw new TypeError("收藏参考图编号无效。");
    const sha256 = typeof rawAsset?.sha256 === "string" ? rawAsset.sha256.toLowerCase() : "";
    if (!SHA256_PATTERN.test(sha256)) throw new TypeError("收藏参考图摘要无效。");
    const sourceAssetId = `favorite:${favoriteId}`;
    const assetId = requireId(rawAsset?.assetId, "asset", "副本素材");
    const nodeId = requireId(rawAsset?.nodeId, "image", "参考图节点");
    if (copyAssetIds.has(assetId) || copyNodeIds.has(nodeId) || sourceAssetIds.has(sourceAssetId)) {
      throw new RangeError("批次收藏参考图编号重复。");
    }
    if (typeof rawAsset.title !== "string") throw new TypeError("收藏参考图名称无效。");
    sourceAssetIds.add(sourceAssetId);
    copyAssetIds.add(assetId);
    copyNodeIds.add(nodeId);
    return { sourceType: "favorite", favoriteId, sha256, sourceAssetId, assetId, nodeId, title: rawAsset.title };
  });
  const referenceByInputId = new Map();
  for (const reference of [...referenceAssets, ...normalizedFavorites]) {
    referenceByInputId.set(reference.sourceAssetId, reference.sourceAssetId);
    referenceByInputId.set(reference.assetId, reference.sourceAssetId);
  }
  const referencedSourceAssetIds = new Set();
  for (const item of items) {
    item.referenceAssetIds = item.referenceAssetIds.map((assetId) => {
      const sourceAssetId = referenceByInputId.get(assetId);
      if (!sourceAssetId) throw new Error("批次参考图与任务引用不匹配。");
      referencedSourceAssetIds.add(sourceAssetId);
      return sourceAssetId;
    });
  }
  if (referencedSourceAssetIds.size !== sourceAssetIds.size
    || [...sourceAssetIds].some((id) => !referencedSourceAssetIds.has(id))) throw new Error("批次参考图与任务引用不匹配。");
  if (referenceAssets.length > 0 && sourceProjectId === null) throw new TypeError("选择了参考图时需要指定来源画布。");

  return {
    batchId,
    projectId,
    projectName: payload.projectName.trim(),
    sourceProjectId,
    items,
    referenceAssets,
    favoriteAssets: normalizedFavorites
  };
}

function isReadableImageBlob(blob) {
  return blob
    && Number.isFinite(blob.size)
    && blob.size > 0
    && typeof blob.arrayBuffer === "function"
    && typeof blob.slice === "function"
    && typeof blob.type === "string"
    && blob.type.toLowerCase().startsWith("image/");
}

async function readImageBytes(blob) {
  if (!isReadableImageBlob(blob)) throw new Error("参考图无法读取，请重新选择原图。");
  let bytes;
  try {
    bytes = await blob.arrayBuffer();
  } catch {
    throw new Error("参考图无法读取，请重新选择原图。");
  }
  if (!bytes || bytes.byteLength <= 0 || bytes.byteLength !== blob.size) throw new Error("参考图无法读取，请重新选择原图。");
  return bytes;
}

function sameGraph(left, right) {
  const normalize = (value) => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
  };
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

function sameBytes(left, right) {
  if (left.byteLength !== right.byteLength) return false;
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  return leftBytes.every((byte, index) => byte === rightBytes[index]);
}

function safeError(error) {
  return error instanceof Error && error.message ? error.message : "批次画布创建失败。";
}

function projectFromPayload(buildBatchProject, payload, referenceAssets) {
  return buildBatchProject({
    projectId: payload.projectId,
    projectName: payload.projectName,
    items: payload.items,
    referenceAssets
  });
}

function defaultDigest(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") throw new Error("当前环境不支持安全的摘要计算。");
  return subtle.digest("SHA-256", bytes);
}

async function hashPayload(payload, digest) {
  let serialized;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    throw new TypeError("批次命令内容无法校验。");
  }
  if (typeof serialized !== "string") throw new TypeError("批次命令内容无效。");
  return digestBytes(new TextEncoder().encode(serialized), digest);
}

async function digestBytes(input, digest) {
  const result = await digest(input);
  if (typeof result === "string") return result.toLowerCase();
  const bytes = result instanceof ArrayBuffer
    ? new Uint8Array(result)
    : ArrayBuffer.isView(result)
      ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
      : null;
  if (!bytes) throw new TypeError("批次命令摘要无效。");
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function normalizeSourceAssetHashes(value, referenceAssets) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("批次参考图摘要记录缺失。");
  const expectedIds = referenceAssets.map(({ sourceAssetId }) => sourceAssetId).sort();
  const actualIds = Object.keys(value).sort();
  if (actualIds.length !== expectedIds.length || actualIds.some((id, index) => id !== expectedIds[index])) {
    throw new Error("批次参考图摘要记录不完整。");
  }
  for (const id of expectedIds) {
    const metadata = value[id];
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)
      || typeof metadata.type !== "string" || !metadata.type.toLowerCase().startsWith("image/")
      || !Number.isSafeInteger(metadata.size) || metadata.size <= 0
      || typeof metadata.sha256 !== "string" || !SHA256_PATTERN.test(metadata.sha256)) {
      throw new Error("批次参考图摘要记录无效。");
    }
  }
  return value;
}

async function persistSourceAssetHashes(workbenchDb, command, payload, sourceAssetHashes) {
  const references = allReferenceAssets(payload);
  const normalized = normalizeSourceAssetHashes(sourceAssetHashes, references);
  if (command.sourceAssetHashes !== undefined) {
    const existing = normalizeSourceAssetHashes(command.sourceAssetHashes, references);
    if (!sameSerializedPayload(existing, normalized)) throw new Error("批次源参考图内容已变化，不能继续创建。");
    return command;
  }
  const updated = await workbenchDb.patchCommand(command.commandId, { sourceAssetHashes: normalized });
  if (!updated
    || updated.commandId !== command.commandId
    || updated.batchId !== payload.batchId
    || updated.planHash !== command.planHash
    || updated.stage !== "prepared"
    || !sameSerializedPayload(updated.payload, command.payload)
    || !sameSerializedPayload(updated.sourceAssetHashes, normalized)) {
    throw new Error("批次参考图摘要未能安全保存。");
  }
  return updated;
}

function makePreparedRecords({ commandId, planHash, rawPayload, payload, now }) {
  const timestamp = now();
  const taskIds = payload.items.map(({ taskId }) => taskId);
  return {
    batch: {
      batchId: payload.batchId,
      projectId: payload.projectId,
      projectName: payload.projectName,
      sourceProjectId: payload.sourceProjectId,
      commandId,
      planHash,
      taskIds,
      status: "creating",
      runState: "not_started",
      itemCount: payload.items.length,
      createdAt: timestamp,
      updatedAt: timestamp
    },
    items: payload.items.map((item) => ({
      ...item,
      batchId: payload.batchId,
      projectId: payload.projectId,
      status: "creating",
      runState: "not_started",
      createdAt: timestamp,
      updatedAt: timestamp
    })),
    command: {
      commandId,
      batchId: payload.batchId,
      stage: "prepared",
      planHash,
      payload: rawPayload,
      createdAt: timestamp,
      updatedAt: timestamp
    }
  };
}

async function patchBatchItems(workbenchDb, batchId, items, patch) {
  for (const item of items) {
    const updated = await workbenchDb.patchBatchItem(batchId, item.itemId, patch);
    if (!updated) throw new Error("批次任务记录未能更新。");
  }
}

async function markAccepted(workbenchDb, commandId, payload, taskIds) {
  const updatedAt = Date.now();
  await patchBatchItems(workbenchDb, payload.batchId, payload.items, { status: "created", updatedAt });
  const batch = await workbenchDb.patchBatch(payload.batchId, { status: "created", updatedAt });
  if (!batch || batch.status !== "created") throw new Error("批次记录未能更新。");
  const command = await workbenchDb.patchCommand(commandId, {
    stage: "coreApplied",
    requestState: "accepted",
    projectId: payload.projectId,
    taskIds,
    updatedAt
  });
  if (!command || command.stage !== "coreApplied" || command.requestState !== "accepted") {
    throw new Error("批次确认记录未能更新。");
  }
}

async function markRejected(workbenchDb, commandId, payload, error) {
  const updatedAt = Date.now();
  const requestError = safeError(error);
  try {
    await workbenchDb.patchCommand(commandId, { stage: "rejected", requestState: "rejected", requestError, updatedAt });
  } catch { /* Preserve the explicit pre-commit rejection response. */ }
  try {
    await workbenchDb.patchBatch(payload.batchId, { status: "rejected", error: requestError, updatedAt });
  } catch { /* Preserve the explicit pre-commit rejection response. */ }
  for (const item of payload.items) {
    try {
      await workbenchDb.patchBatchItem(payload.batchId, item.itemId, { status: "rejected", updatedAt });
    } catch { /* Preserve the explicit pre-commit rejection response. */ }
  }
}

async function markStoredCommandRejected(workbenchDb, command, error) {
  const updatedAt = Date.now();
  const requestError = safeError(error);
  try {
    await workbenchDb.patchCommand(command.commandId, { stage: "rejected", requestState: "rejected", requestError, updatedAt });
  } catch { /* Preserve the explicit pre-commit rejection response. */ }
  try {
    const batch = await workbenchDb.getBatch(command.batchId);
    if (batch?.batchId === command.batchId) {
      await workbenchDb.patchBatch(command.batchId, { status: "rejected", error: requestError, updatedAt });
      const items = await workbenchDb.listBatchItems(command.batchId);
      for (const item of items) {
        try {
          await workbenchDb.patchBatchItem(command.batchId, item.itemId, { status: "rejected", updatedAt });
        } catch { /* Preserve the explicit pre-commit rejection response. */ }
      }
    }
  } catch { /* Preserve the explicit pre-commit rejection response. */ }
}

async function markUnknown(workbenchDb, commandId, payload, taskIds) {
  const updatedAt = Date.now();
  try {
    await workbenchDb.patchCommand(commandId, {
      stage: "prepared",
      requestState: "unknown",
      requestError: "批次项目已写入，确认状态待恢复。",
      projectId: payload.projectId,
      taskIds,
      updatedAt
    });
  } catch { /* The caller still returns an unknown outcome. */ }
  try {
    await workbenchDb.patchBatch(payload.batchId, { status: "creation-unknown", updatedAt });
  } catch { /* The caller still returns an unknown outcome. */ }
  for (const item of payload.items) {
    try {
      await workbenchDb.patchBatchItem(payload.batchId, item.itemId, { status: "creation-unknown", updatedAt });
    } catch { /* The caller still returns an unknown outcome. */ }
  }
}

function unknownOutcomeError() {
  const error = new Error("批次项目已写入，确认状态待恢复。");
  error.outcomeUnknown = true;
  return error;
}

function isConstraintError(error) {
  return error?.name === "ConstraintError" || error?.cause?.name === "ConstraintError";
}

function sameSerializedPayload(left, right) {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

export function createBatchProjectCommandHandler({
  isTrustedSliceBatchSender,
  workbenchDb,
  database,
  projectWrites,
  projectRepository,
  buildBatchProject,
  aspectRatioValues,
  digest = defaultDigest,
  now = Date.now
} = {}) {
  if (typeof isTrustedSliceBatchSender !== "function"
    || typeof workbenchDb?.prepareBatch !== "function"
    || typeof workbenchDb?.getCommand !== "function"
    || typeof workbenchDb?.getBatch !== "function"
    || typeof workbenchDb?.listBatchItems !== "function"
    || typeof workbenchDb?.patchCommand !== "function"
    || typeof workbenchDb?.patchBatch !== "function"
    || typeof workbenchDb?.patchBatchItem !== "function"
    || typeof database?.transaction !== "function"
    || !database.projects || !database.assets
    || typeof projectWrites?.run !== "function"
    || typeof projectRepository?.loadProject !== "function"
    || typeof projectRepository?.loadAsset !== "function"
    || typeof buildBatchProject !== "function"
    || typeof digest !== "function"
    || typeof now !== "function") {
    throw new TypeError("批次画布创建服务尚未准备好。");
  }

  return async function createBatchProjectCommand({ sender, commandId, planHash, payload: incomingPayload } = {}) {
    if (!isTrustedSliceBatchSender(sender)) throw new Error("批次画布创建请求来源无效。");
    requireId(commandId, "command", "命令");
    if (typeof planHash !== "string" || !SHA256_PATTERN.test(planHash)) throw new TypeError("批次命令校验值无效。");

    let command = await workbenchDb.getCommand(commandId);
    let rawPayload = command?.payload;
    if (!command) {
      if (incomingPayload === undefined) throw new Error("批次命令不存在或状态不可恢复。");
      if (await hashPayload(incomingPayload, digest) !== planHash) throw new Error("批次命令摘要不匹配。");
      const initialPayload = normalizePayload(incomingPayload, aspectRatioValues);
      const records = makePreparedRecords({ commandId, planHash, rawPayload: incomingPayload, payload: initialPayload, now });
      try {
        await workbenchDb.prepareBatch(records);
        command = records.command;
      } catch (error) {
        if (!isConstraintError(error)) throw error;
        command = await workbenchDb.getCommand(commandId);
        if (!command || command.commandId !== commandId || !sameSerializedPayload(command.payload, incomingPayload)) {
          throw new Error("批次命令编号已占用，且内容不匹配。");
        }
      }
      rawPayload = incomingPayload;
    } else if (incomingPayload !== undefined) {
      if (await hashPayload(incomingPayload, digest) !== planHash || !sameSerializedPayload(command.payload, incomingPayload)) {
        throw new Error("批次命令内容与已准备记录不匹配。");
      }
    }

    if (command.commandId !== commandId || !["prepared", "coreApplied"].includes(command.stage)) {
      throw new Error("批次命令不存在或状态不可恢复。");
    }
    if (command.planHash !== planHash || await hashPayload(rawPayload, digest) !== planHash) {
      throw new Error("批次命令校验值不匹配。");
    }
    let payload;
    try {
      payload = normalizePayload(rawPayload, aspectRatioValues);
    } catch (error) {
      await markStoredCommandRejected(workbenchDb, command, error);
      throw error;
    }
    if (command.batchId !== payload.batchId) throw new Error("批次命令编号不匹配。");
    const taskIds = payload.items.map(({ taskId }) => taskId);

    return projectWrites.run(payload.projectId, async () => {
      let coreCommitted = false;
      try {
        const currentCommand = await workbenchDb.getCommand(commandId);
        if (!currentCommand
          || currentCommand.commandId !== commandId
          || currentCommand.batchId !== payload.batchId
          || currentCommand.planHash !== planHash
          || !["prepared", "coreApplied"].includes(currentCommand.stage)
          || !sameSerializedPayload(currentCommand.payload, rawPayload)
          || await hashPayload(currentCommand.payload, digest) !== planHash) {
          throw new Error("批次命令在等待期间已变化，不能继续创建。");
        }
        command = currentCommand;
        let existing;
        let existingAssets;
        const references = allReferenceAssets(payload);
        await database.transaction("r", database.projects, database.assets, async () => {
          existing = await database.projects.get(payload.projectId);
          if (existing) existingAssets = await Promise.all(references.map(({ assetId }) => database.assets.get(assetId)));
        });

        if (existing) {
          await verifyReplay({ existing, existingAssets, payload, sourceAssetHashes: command.sourceAssetHashes, buildBatchProject, projectRepository, digest });
          coreCommitted = true;
          if (command.stage === "prepared") await markAccepted(workbenchDb, commandId, payload, taskIds);
          return { accepted: true, batchId: payload.batchId, projectId: payload.projectId, taskIds, replayed: true };
        }
        if (command.stage === "coreApplied") throw new Error("已应用的批次项目缺失，无法恢复。");

        const copyAssets = [];
        const sourceAssetHashes = {};
        let sourceProject = null;
        if (payload.referenceAssets.length > 0) {
          sourceProject = await projectRepository.loadProject(payload.sourceProjectId);
          if (!sourceProject || sourceProject.id !== payload.sourceProjectId || !Array.isArray(sourceProject.graph?.nodes)) {
            throw new Error("找不到批次源画布。");
          }
        }
        for (const reference of references) {
          let sourceBlob;
          let favoriteSize = null;
          let favoriteMimeType = null;
          if (reference.sourceType === "project") {
            const sourceNode = sourceProject.graph.nodes.find((node) => node?.id === reference.sourceNodeId);
            if (!sourceNode || !SOURCE_IMAGE_KINDS.has(sourceNode.kind) || sourceNode.assetId !== reference.sourceAssetId) {
              throw new Error("批次源参考图与源画布不匹配。");
            }
            sourceBlob = await projectRepository.loadAsset(reference.sourceAssetId);
          } else {
            if (typeof workbenchDb.getFavorite !== "function" || typeof workbenchDb.loadFavoriteBlob !== "function") {
              throw new Error("收藏参考图读取服务尚未准备好。");
            }
            const favorite = await workbenchDb.getFavorite(reference.favoriteId);
            if (!favorite || favorite.id !== reference.favoriteId || favorite.sha256 !== reference.sha256
              || !Number.isSafeInteger(favorite.size) || favorite.size <= 0
              || typeof favorite.mimeType !== "string" || !favorite.mimeType.toLowerCase().startsWith("image/")) {
              throw new Error("收藏参考图元数据与冻结摘要不匹配。");
            }
            favoriteSize = favorite.size;
            favoriteMimeType = favorite.mimeType;
            sourceBlob = await workbenchDb.loadFavoriteBlob(reference.favoriteId);
          }
          const bytes = await readImageBytes(sourceBlob);
          const sha256 = await digestBytes(new Uint8Array(bytes), digest);
          if (reference.sourceType === "favorite"
            && (sourceBlob.type !== sourceBlob.type.toLowerCase() || sourceBlob.type !== favoriteMimeType
              || sourceBlob.size !== favoriteSize || sha256 !== reference.sha256)) {
            throw new Error("收藏参考图原图与冻结摘要不匹配。");
          }
          sourceAssetHashes[reference.sourceAssetId] = {
            type: sourceBlob.type,
            size: sourceBlob.size,
            sha256
          };
          const blob = new Blob([bytes], { type: sourceBlob.type });
          copyAssets.push({ id: reference.assetId, blob, createdAt: now() });
        }
        command = await persistSourceAssetHashes(workbenchDb, command, payload, sourceAssetHashes);
        const projectReferences = references.map((reference, index) => ({
          ...reference,
          blob: copyAssets[index].blob
        }));
        const project = projectFromPayload(buildBatchProject, payload, projectReferences);
        let concurrentProject;
        let concurrentAssets;
        await database.transaction("rw", database.projects, database.assets, async () => {
          concurrentProject = await database.projects.get(payload.projectId);
          if (concurrentProject) {
            concurrentAssets = await Promise.all(references.map(({ assetId }) => database.assets.get(assetId)));
            return;
          }
          if (copyAssets.length) await database.assets.bulkAdd(copyAssets);
          await database.projects.add(project);
        });

        if (concurrentProject) {
          await verifyReplay({ existing: concurrentProject, existingAssets: concurrentAssets, payload, sourceAssetHashes: command.sourceAssetHashes, buildBatchProject, projectRepository, digest });
          coreCommitted = true;
          await markAccepted(workbenchDb, commandId, payload, taskIds);
          return { accepted: true, batchId: payload.batchId, projectId: payload.projectId, taskIds, replayed: true };
        }

        coreCommitted = true;
        await markAccepted(workbenchDb, commandId, payload, taskIds);
        return { accepted: true, batchId: payload.batchId, projectId: payload.projectId, taskIds, replayed: false };
      } catch (error) {
        if (coreCommitted) {
          await markUnknown(workbenchDb, commandId, payload, taskIds);
          throw unknownOutcomeError();
        }
        await markRejected(workbenchDb, commandId, payload, error);
        throw error;
      }
    });
  };
}

async function verifyReplay({ existing, existingAssets, payload, sourceAssetHashes, buildBatchProject, projectRepository, digest }) {
  const references = allReferenceAssets(payload);
  if (!existing || existing.id !== payload.projectId || !Array.isArray(existingAssets)
    || existingAssets.length !== references.length) {
    throw new Error("批次目标编号已被占用，且无法安全恢复。");
  }
  const assetById = new Map();
  const targetBytesBySource = new Map();
  for (let index = 0; index < references.length; index += 1) {
    const reference = references[index];
    const row = existingAssets[index];
    if (!row || row.id !== reference.assetId) throw new Error("批次目标编号已被占用，且无法安全恢复。");
    const targetBytes = await readImageBytes(row.blob);
    targetBytesBySource.set(reference.sourceAssetId, targetBytes);
    assetById.set(reference.sourceAssetId, row.blob);
  }
  const expected = projectFromPayload(buildBatchProject, payload, references.map((reference) => ({
    ...reference,
    blob: assetById.get(reference.sourceAssetId)
  })));
  if (!sameGraph(existing.graph, expected.graph)) throw new Error("批次目标编号已被占用，且无法安全恢复。");
  const sourceMetadata = normalizeSourceAssetHashes(sourceAssetHashes, references);
  for (const reference of references) {
    const metadata = sourceMetadata[reference.sourceAssetId];
    const blob = assetById.get(reference.sourceAssetId);
    if (blob.type !== metadata.type || blob.size !== metadata.size
      || await digestBytes(new Uint8Array(targetBytesBySource.get(reference.sourceAssetId)), digest) !== metadata.sha256) {
      throw new Error("批次目标编号已被占用，且无法安全恢复。");
    }
  }

  if (payload.sourceProjectId) {
    const sourceProject = await projectRepository.loadProject(payload.sourceProjectId);
    if (sourceProject?.id === payload.sourceProjectId && Array.isArray(sourceProject.graph?.nodes)) {
      for (const reference of payload.referenceAssets) {
        const sourceNode = sourceProject.graph.nodes.find((node) => node?.id === reference.sourceNodeId);
        if (!sourceNode || !SOURCE_IMAGE_KINDS.has(sourceNode.kind) || sourceNode.assetId !== reference.sourceAssetId) continue;
        const sourceBlob = await projectRepository.loadAsset(reference.sourceAssetId);
        if (!sourceBlob) continue;
        const metadata = sourceMetadata[reference.sourceAssetId];
        if (sourceBlob.type !== metadata.type || sourceBlob.size !== metadata.size) {
          throw new Error("批次目标编号已被占用，且无法安全恢复。");
        }
        const sourceBytes = await readImageBytes(sourceBlob);
        if (await digestBytes(new Uint8Array(sourceBytes), digest) !== metadata.sha256
          || !sameBytes(sourceBytes, targetBytesBySource.get(reference.sourceAssetId))) {
          throw new Error("批次目标编号已被占用，且无法安全恢复。");
        }
      }
    }
  }
}
