import { normalizeWorkflowReferenceInputs } from "../domain/workflowTemplate.mjs";

const CREATE_MESSAGE_TYPE = "WORKBENCH_CREATE_BATCH_PROJECT";
const MAX_WORKFLOW_METADATA_BYTES = 64 * 1024;

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function bytesToHex(value) {
  let bytes;
  if (value instanceof ArrayBuffer) {
    bytes = new Uint8Array(value);
  } else if (ArrayBuffer.isView(value)) {
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  } else {
    throw new TypeError("SHA-256 返回值无效。");
  }
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function webCryptoDigest(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") throw new Error("当前环境不支持安全的摘要计算。");
  return subtle.digest("SHA-256", bytes);
}

function assertPureJson(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("工作流命令元数据必须是纯 JSON。");
    return;
  }
  const isArray = Array.isArray(value);
  if (!value || typeof value !== "object"
    || (isArray && (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1))
    || (!isArray && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || ancestors.has(value)) {
    throw new TypeError("工作流命令元数据必须是纯 JSON。");
  }
  ancestors.add(value);
  const keys = isArray ? Array.from({ length: value.length }, (_, index) => String(index)) : Reflect.ownKeys(value);
  for (const key of keys) {
    if (typeof key !== "string" || (isArray && !Object.hasOwn(value, key))) throw new TypeError("工作流命令元数据必须是纯 JSON。");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError("工作流命令元数据必须是纯 JSON。");
    }
    assertPureJson(descriptor.value, ancestors);
  }
  ancestors.delete(value);
}

function normalizeWorkflowMetadata(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !["schemaVersion", "projectName", "templateSnapshot", "referenceSnapshot"].includes(key))
    || value.schemaVersion !== 1
    || typeof value.projectName !== "string" || !value.projectName.trim() || value.projectName.trim().length > 100
    || !value.templateSnapshot || typeof value.templateSnapshot !== "object" || Array.isArray(value.templateSnapshot)) {
    throw new TypeError("工作流命令元数据格式无效。");
  }
  let normalizedValue = value;
  if (value.referenceSnapshot !== undefined) {
    if (!value.referenceSnapshot || typeof value.referenceSnapshot !== "object" || Array.isArray(value.referenceSnapshot)
      || Object.keys(value.referenceSnapshot).some((key) => !["fixed", "runtime"].includes(key))) {
      throw new TypeError("工作流参考图快照格式无效。");
    }
    const fixed = normalizeWorkflowReferenceInputs(value.referenceSnapshot.fixed ?? []);
    const runtime = normalizeWorkflowReferenceInputs(value.referenceSnapshot.runtime ?? []);
    const templateInputs = normalizeWorkflowReferenceInputs(value.templateSnapshot.referenceInputs ?? []);
    if (JSON.stringify(fixed) !== JSON.stringify(templateInputs)) throw new TypeError("工作流参考图快照与模板修订不匹配。");
    normalizedValue = { ...value, referenceSnapshot: { fixed, runtime } };
  }
  assertPureJson(normalizedValue);
  const serialized = JSON.stringify(normalizedValue);
  if (new TextEncoder().encode(serialized).byteLength > MAX_WORKFLOW_METADATA_BYTES) {
    throw new RangeError("工作流命令元数据超出安全上限。");
  }
  return JSON.parse(serialized);
}

function assertStorage(storage) {
  const methods = ["getBatch", "getCommand", "listBatches", "listBatchItems"];
  if (!storage || methods.some((method) => typeof storage[method] !== "function")) {
    throw new TypeError("批次本地记录服务尚未准备好。");
  }
}

function projectUuidFromHash(hash) {
  const chars = hash.slice(0, 32).split("");
  chars[12] = "4";
  chars[16] = (Number.parseInt(chars[16], 16) & 0x3 | 0x8).toString(16);
  const value = chars.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function assertPlan(plan) {
  if (plan?.valid !== true) throw new RangeError("请先完成有效的预演计划。");
  if (!Array.isArray(plan.items) || plan.items.length === 0) throw new RangeError("预演计划至少包含一项。");
  for (let index = 0; index < plan.items.length; index += 1) {
    const item = plan.items[index];
    if (!item || !Number.isSafeInteger(item.ordinal) || item.ordinal < 1 || typeof item.prompt !== "string" || !item.prompt.trim() || typeof item.aspectRatio !== "string" || !Array.isArray(item.referenceAssetIds)) {
      throw new RangeError("预演计划内容不完整。");
    }
  }
}

function selectedReferenceNodes(plan, sourceProjectId, referenceNodes) {
  const selectedIds = [];
  const selectedSet = new Set();
  for (const item of plan.items) {
    for (const assetId of item.referenceAssetIds) {
      if (typeof assetId !== "string" || !assetId.trim()) throw new RangeError("参考素材编号无效。");
      if (!selectedSet.has(assetId)) {
        selectedSet.add(assetId);
        selectedIds.push(assetId);
      }
    }
  }
  if (selectedIds.length === 0) return [];
  if (typeof sourceProjectId !== "string" || !sourceProjectId.trim()) throw new RangeError("选择了参考素材时需要指定来源画布。");
  if (!Array.isArray(referenceNodes)) throw new RangeError("无法读取所选参考素材。");

  return selectedIds.map((assetId) => {
    const matches = referenceNodes.filter((node) => node?.assetId === assetId);
    if (matches.length !== 1 || typeof matches[0]?.id !== "string" || !matches[0].id.trim()) {
      throw new RangeError(`找不到唯一的参考素材“${assetId}”。`);
    }
    return matches[0];
  });
}

function normalizeFavoriteInputs(value) {
  if (!Array.isArray(value ?? [])) throw new TypeError("收藏参考图必须是列表。");
  const ids = new Set();
  return (value ?? []).map((entry) => {
    const favoriteId = typeof entry?.favoriteId === "string" ? entry.favoriteId.trim() : "";
    const sha256 = typeof entry?.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "";
    if (!/^favorite-[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(favoriteId)) throw new RangeError("收藏参考图编号无效。");
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new RangeError("收藏参考图摘要无效。");
    if (ids.has(favoriteId)) throw new RangeError("收藏参考图不能重复。");
    ids.add(favoriteId);
    const normalized = { favoriteId, sha256 };
    if (entry.name !== undefined && typeof entry.name !== "string") throw new TypeError("收藏参考图名称无效。");
    if (typeof entry.name === "string" && entry.name.trim()) normalized.name = entry.name.trim();
    return normalized;
  });
}

export function createBatchCreateService({
  storage,
  sendMessage,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = Date.now,
  digest = webCryptoDigest
} = {}) {
  assertStorage(storage);
  if (typeof sendMessage !== "function") throw new TypeError("后台通信服务尚未准备好。");
  if (typeof uuid !== "function" || typeof now !== "function" || typeof digest !== "function") {
    throw new TypeError("批次创建所需的本地服务尚未准备好。");
  }

  const pendingCreates = new Map();
  const inFlightCreates = new Map();

  function allocateId(prefix, usedIds) {
    const value = uuid();
    if (typeof value !== "string" || !value.trim()) throw new Error("无法分配批次编号。");
    const id = `${prefix}-${value}`;
    if (usedIds.has(id)) throw new Error("编号服务返回了重复编号。");
    usedIds.add(id);
    return id;
  }

  async function hashPayload(payload) {
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const result = await digest(bytes);
    if (typeof result === "string" && result) return result;
    return bytesToHex(result);
  }

  async function hashOperationKey(operationKey) {
    const bytes = new TextEncoder().encode(JSON.stringify(["workbench-operation", operationKey]));
    const result = await digest(bytes);
    const hash = (typeof result === "string" ? result : bytesToHex(result)).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new TypeError("稳定操作键需要 SHA-256 摘要服务。");
    return hash;
  }

  function resultFor(batch, command, status = batch.status) {
    return {
      batchId: batch.batchId,
      projectId: batch.projectId,
      commandId: command.commandId,
      planHash: command.planHash,
      status
    };
  }

  async function findExistingOperation(batchId, planHash) {
    const batch = await storage.getBatch(batchId);
    if (!batch) {
      const pending = pendingCreates.get(batchId);
      if (!pending) return null;
      if (pending.command.planHash !== planHash) throw new RangeError("同一 operation key 不能用于不同批次内容。");
      return resultFor(pending.batch, pending.command, pending.batch.status === "creating" ? "creation-unknown" : pending.batch.status);
    }
    if (batch.batchId !== batchId || batch.planHash !== planHash) {
      throw new RangeError("同一 operation key 不能用于不同批次内容。");
    }
    const command = await storage.getCommand(batch.commandId);
    if (command && (command.batchId !== batch.batchId || command.planHash !== planHash)) {
      throw new Error("operation key 对应的批次命令记录不一致。");
    }
    const storedCommand = command || { commandId: batch.commandId, planHash };
    const status = command?.stage === "coreApplied" || command?.requestState === "accepted" ? "created"
      : command?.stage === "rejected" || command?.requestState === "rejected" ? "rejected"
        : batch.status === "created" || batch.status === "rejected" ? batch.status
          : "creation-unknown";
    return resultFor(batch, storedCommand, status);
  }

  function responseStatus(response) {
    if (response?.accepted === true) return "created";
    if (response?.accepted === false) return "rejected";
    return "creation-unknown";
  }

  function markPendingUnknown(batchId) {
    const pending = pendingCreates.get(batchId);
    if (!pending) return;
    const updatedAt = now();
    pending.batch = { ...pending.batch, status: "creation-unknown", updatedAt };
    pending.items = pending.items.map((item) => ({ ...item, status: "creation-unknown", updatedAt }));
  }

  async function sendCreateCommand(batch, command, payload) {
    let response;
    try {
      const message = {
        type: CREATE_MESSAGE_TYPE,
        commandId: command.commandId,
        planHash: command.planHash
      };
      if (payload !== undefined) message.payload = payload;
      response = await sendMessage(message);
    } catch {
      markPendingUnknown(batch.batchId);
      return resultFor(batch, command, "creation-unknown");
    }
    const status = responseStatus(response);
    if (status === "creation-unknown") markPendingUnknown(batch.batchId);
    else pendingCreates.delete(batch.batchId);
    return resultFor(batch, command, status);
  }

  async function createBatch({ plan, projectName, sourceProjectId, referenceNodes = [], favoriteInputs = [], operationKey, workflowMetadata } = {}) {
    assertPlan(plan);
    if (typeof projectName !== "string" || !projectName.trim()) throw new RangeError("请输入新画布名称。");
    if (operationKey !== undefined && (typeof operationKey !== "string" || !operationKey.trim())) {
      throw new RangeError("稳定 operation key 无效。");
    }
    const normalizedProjectName = projectName.trim();
    const normalizedWorkflowMetadata = normalizeWorkflowMetadata(workflowMetadata);
    const normalizedFavoriteInputs = normalizeFavoriteInputs(favoriteInputs);
    const favoriteByKey = new Map(normalizedFavoriteInputs.map((entry) => [`favorite:${entry.favoriteId}`, entry]));
    const projectPlan = {
      ...plan,
      items: plan.items.map((item) => ({
        ...item,
        referenceAssetIds: item.referenceAssetIds.filter((referenceId) => !favoriteByKey.has(referenceId))
      }))
    };
    for (const item of plan.items) {
      for (const referenceId of item.referenceAssetIds) {
        if (referenceId.startsWith("favorite:") && !favoriteByKey.has(referenceId)) {
          throw new RangeError(`找不到收藏参考图“${referenceId.slice("favorite:".length)}”。`);
        }
      }
    }
    const selectedNodes = selectedReferenceNodes(projectPlan, sourceProjectId, referenceNodes);
    const selectedFavoriteInputs = [];
    const selectedFavoriteIds = new Set();
    for (const item of plan.items) {
      for (const referenceId of item.referenceAssetIds) {
        const favorite = favoriteByKey.get(referenceId);
        if (favorite && !selectedFavoriteIds.has(favorite.favoriteId)) {
          selectedFavoriteIds.add(favorite.favoriteId);
          selectedFavoriteInputs.push(favorite);
        }
      }
    }
    if (sourceProjectId !== undefined && sourceProjectId !== null && (typeof sourceProjectId !== "string" || !sourceProjectId.trim())) {
      throw new RangeError("来源画布编号无效。");
    }

    const operationHash = operationKey === undefined ? null : await hashOperationKey(operationKey);
    const usedIds = new Set();
    const counters = new Map();
    const allocate = (prefix) => {
      if (!operationHash) return allocateId(prefix, usedIds);
      const index = counters.get(prefix) || 0;
      counters.set(prefix, index + 1);
      const id = prefix === "project"
        ? `project-${projectUuidFromHash(operationHash)}`
        : `${prefix}-${operationHash}${index === 0 ? "" : `-${index.toString(36)}`}`;
      if (usedIds.has(id)) throw new Error("稳定操作键生成了重复编号。");
      usedIds.add(id);
      return id;
    };
    const batchId = allocate("batch");
    const projectId = allocate("project");
    const commandId = allocate("command");
    const idBySourceAsset = new Map();
    const referenceAssets = selectedNodes.map((node) => {
      const assetId = allocate("asset");
      const nodeId = allocate("image");
      idBySourceAsset.set(node.assetId, assetId);
      return {
        sourceNodeId: node.id,
        sourceAssetId: node.assetId,
        assetId,
        nodeId,
        title: typeof node.title === "string" && node.title.trim() ? node.title.trim() : "参考图"
      };
    });
    const favoriteAssets = selectedFavoriteInputs.map((favorite) => {
      const assetId = allocate("asset");
      const nodeId = allocate("image");
      idBySourceAsset.set(`favorite:${favorite.favoriteId}`, assetId);
      return {
        favoriteId: favorite.favoriteId,
        sha256: favorite.sha256,
        assetId,
        nodeId,
        title: favorite.name || "收藏参考图"
      };
    });
    const items = plan.items.map((item) => ({
      itemId: allocate("item"),
      taskId: allocate("task"),
      ordinal: item.ordinal,
      prompt: item.prompt,
      aspectRatio: item.aspectRatio,
      transparentBackground: item.transparentBackground === true,
      referenceAssetIds: item.referenceAssetIds.map((assetId) => idBySourceAsset.get(assetId))
    }));
    const rawPayload = {
      batchId,
      projectId,
      projectName: normalizedProjectName,
      sourceProjectId: sourceProjectId ?? null,
      items,
      referenceAssets
    };
    if (favoriteAssets.length > 0) rawPayload.favoriteAssets = favoriteAssets;
    if (normalizedWorkflowMetadata !== undefined) rawPayload.workflowMetadata = normalizedWorkflowMetadata;
    const payload = deepFreeze(rawPayload);
    const planHash = await hashPayload(payload);
    const createOrFind = async () => {
      if (operationHash) {
        const existing = await findExistingOperation(batchId, planHash);
        if (existing) return existing;
      }
      const createdAt = now();
      const batch = {
        batchId,
        projectId,
        projectName: normalizedProjectName,
        sourceProjectId: sourceProjectId ?? null,
        commandId,
        planHash,
        status: "creating",
        runState: "not_started",
        itemCount: items.length,
        createdAt,
        updatedAt: createdAt
      };
      const batchItems = items.map((item) => ({
        ...item,
        batchId,
        projectId,
        status: "creating",
        runState: "not_started",
        createdAt,
        updatedAt: createdAt
      }));
      const command = {
        commandId,
        batchId,
        stage: "prepared",
        planHash
      };
      pendingCreates.set(batchId, { batch, items: batchItems, command, payload });
      return sendCreateCommand(batch, command, payload);
    };
    if (!operationHash) return createOrFind();

    const inFlight = inFlightCreates.get(batchId);
    if (inFlight) {
      if (inFlight.planHash !== planHash) throw new RangeError("同一 operation key 不能用于不同批次内容。");
      return inFlight.promise;
    }
    const promise = createOrFind();
    const entry = { planHash, promise };
    inFlightCreates.set(batchId, entry);
    try {
      return await promise;
    } finally {
      if (inFlightCreates.get(batchId) === entry) inFlightCreates.delete(batchId);
    }
  }

  async function recoverCreate(batchId) {
    const batch = await storage.getBatch(batchId);
    if (!batch) {
      const pending = pendingCreates.get(batchId);
      if (!pending) return null;
      return sendCreateCommand(pending.batch, pending.command, pending.payload);
    }
    const command = await storage.getCommand(batch.commandId);
    if (!command || command.batchId !== batch.batchId) return null;
    const unresolved = command.stage === "prepared"
      && !["accepted", "rejected"].includes(command.requestState)
      && command.planHash === batch.planHash;
    if (!unresolved) {
      pendingCreates.delete(batchId);
      const status = command.stage === "coreApplied" || command.requestState === "accepted" ? "created"
        : command.stage === "rejected" || command.requestState === "rejected" ? "rejected"
          : batch.status;
      return resultFor(batch, command, status);
    }
    if (typeof command.planHash !== "string" || !command.planHash) return null;
    return sendCreateCommand(batch, command);
  }

  async function recoverCreateByOperationKey(operationKey) {
    if (typeof operationKey !== "string" || !operationKey.trim()) throw new RangeError("稳定 operation key 无效。");
    const operationHash = await hashOperationKey(operationKey);
    return recoverCreate(`batch-${operationHash}`);
  }

  async function listBatches(...args) {
    const storedBatches = await storage.listBatches(...args);
    const batches = new Map(storedBatches.map((batch) => [batch.batchId, batch]));
    for (const [batchId, pending] of pendingCreates) {
      if (!batches.has(batchId)) batches.set(batchId, pending.batch);
    }
    const limit = Number.isSafeInteger(args[0]) && args[0] >= 0 ? args[0] : 100;
    return [...batches.values()]
      .sort((left, right) => Number(right.updatedAt) - Number(left.updatedAt))
      .slice(0, limit);
  }

  async function listBatchItems(batchId) {
    const storedItems = await storage.listBatchItems(batchId);
    if (storedItems.length > 0) return storedItems;
    return pendingCreates.get(batchId)?.items || storedItems;
  }

  return {
    createBatch,
    recoverCreate,
    recoverCreateByOperationKey,
    getCommand(commandId) {
      return storage.getCommand(commandId);
    },
    listBatches,
    listBatchItems
  };
}
