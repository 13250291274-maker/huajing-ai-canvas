const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const servicePath = path.join(root, "renderer", "canvas", "workbench", "services", "batchCreateService.mjs");
const plannerPath = path.join(root, "renderer", "canvas", "workbench", "domain", "batchPlanner.mjs");
require(path.join(root, "renderer", "canvas", "batchCreatePolicy.js"));

async function loadCreateBatch() {
  const { createBatchCreateService } = await import(pathToFileURL(servicePath));
  return createBatchCreateService;
}

async function makePlan({ referenceAssetIds = ["source-asset"] } = {}) {
  const { createBatchPlan } = await import(pathToFileURL(plannerPath));
  return createBatchPlan({
    promptTemplate: "{{产品}}",
    variables: [{ name: "产品", values: ["杯子", "茶壶"] }],
    mode: "pair",
    referenceAssetIds,
    availableReferenceAssetIds: ["source-asset"]
  });
}

function createFakeStorage() {
  const batches = new Map();
  const items = new Map();
  const commands = new Map();
  const writeCalls = [];
  return {
    batches,
    items,
    commands,
    writeCalls,
    async getBatch(batchId) { return batches.get(batchId); },
    async getCommand(commandId) { return commands.get(commandId); },
    async listBatches() { return [...batches.values()]; },
    async listBatchItems(batchId) { return items.get(batchId) || []; },
  };
}

function backgroundPrepare(storage, message) {
  const payload = message.payload;
  const createdAt = 1234;
  storage.batches.set(payload.batchId, {
    batchId: payload.batchId,
    projectId: payload.projectId,
    projectName: payload.projectName,
    sourceProjectId: payload.sourceProjectId,
    commandId: message.commandId,
    planHash: message.planHash,
    status: "creating",
    runState: "not_started",
    itemCount: payload.items.length,
    createdAt,
    updatedAt: createdAt
  });
  storage.items.set(payload.batchId, payload.items.map((item) => ({
    ...item,
    batchId: payload.batchId,
    projectId: payload.projectId,
    status: "creating",
    runState: "not_started",
    createdAt,
    updatedAt: createdAt
  })));
  storage.commands.set(message.commandId, {
    commandId: message.commandId,
    batchId: payload.batchId,
    stage: "prepared",
    planHash: message.planHash,
    payload,
    createdAt,
    updatedAt: createdAt
  });
}

function backgroundAccept(storage, commandId) {
  const command = storage.commands.get(commandId);
  const batch = storage.batches.get(command.batchId);
  batch.status = "created";
  command.stage = "coreApplied";
  command.requestState = "accepted";
  for (const item of storage.items.get(command.batchId)) item.status = "created";
}

function backgroundReject(storage, commandId) {
  const command = storage.commands.get(commandId);
  const batch = storage.batches.get(command.batchId);
  batch.status = "rejected";
  command.stage = "rejected";
  command.requestState = "rejected";
  for (const item of storage.items.get(command.batchId)) item.status = "rejected";
}

function createUuid() {
  let sequence = 0;
  const uuid = () => `uuid-${++sequence}`;
  uuid.calls = () => sequence;
  return uuid;
}

const referenceNodes = [{ id: "source-node", assetId: "source-asset", title: "   " }];

test("sends the complete project-create payload without renderer writes or task runs", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  assert.equal("prepareBatch" in storage, false);
  assert.equal("patchBatch" in storage, false);
  const uuid = createUuid();
  const messages = [];
  let digestInput = "";
  const sendMessage = async (message) => {
    messages.push(message);
    assert.deepEqual(storage.writeCalls, [], "renderer storage has no write calls");
    assert.equal(storage.batches.size, 0);
    assert.equal(storage.commands.size, 0);
    assert.deepEqual(Object.keys(message), ["type", "commandId", "planHash", "payload"]);
    assert.equal(message.type, "WORKBENCH_CREATE_BATCH_PROJECT");
    assert.equal(Object.isFrozen(message.payload), true);
    backgroundPrepare(storage, message);
    backgroundAccept(storage, message.commandId);
    return { accepted: true, batchId: message.payload.batchId, projectId: message.payload.projectId };
  };
  const service = createBatchCreateService({
    storage,
    sendMessage,
    uuid,
    now: () => 1234,
    digest: async (bytes) => {
      digestInput = new TextDecoder().decode(bytes);
      return new Uint8Array([0xde, 0xad]);
    }
  });

  const result = await service.createBatch({
    plan: await makePlan(),
    projectName: " 杯子批次 ",
    sourceProjectId: "source-project",
    referenceNodes
  });

  assert.equal(result.status, "created");
  assert.deepEqual(storage.writeCalls, []);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages.map(({ type }) => type), ["WORKBENCH_CREATE_BATCH_PROJECT"]);
  assert.equal(messages[0].payload.projectId, result.projectId);
  const [command] = storage.commands.values();
  const [batch] = storage.batches.values();
  const batchItems = storage.items.get(batch.batchId);
  assert.equal(command.stage, "coreApplied");
  assert.equal(uuid.calls(), 9);
  assert.equal(command.planHash, "dead");
  assert.equal(digestInput, JSON.stringify(command.payload));
  assert.equal(Object.isFrozen(command.payload), true);
  assert.equal(Object.isFrozen(command.payload.items), true);
  assert.equal(command.payload.batchId, batch.batchId);
  assert.equal(command.payload.projectId, batch.projectId);
  assert.equal(command.payload.projectName, "杯子批次");
  assert.equal(command.payload.sourceProjectId, "source-project");
  assert.deepEqual(Object.keys(command.payload), ["batchId", "projectId", "projectName", "sourceProjectId", "items", "referenceAssets"]);
  assert.deepEqual(Object.keys(command.payload.items[0]), ["itemId", "taskId", "ordinal", "prompt", "aspectRatio", "transparentBackground", "referenceAssetIds"]);
  assert.deepEqual(command.payload.items.map(({ ordinal, prompt, aspectRatio, transparentBackground }) => ({
    ordinal, prompt, aspectRatio, transparentBackground
  })), [
    { ordinal: 1, prompt: "杯子", aspectRatio: "auto", transparentBackground: false },
    { ordinal: 2, prompt: "茶壶", aspectRatio: "auto", transparentBackground: false }
  ]);
  const [referenceAsset] = command.payload.referenceAssets;
  assert.deepEqual(referenceAsset, {
    sourceNodeId: "source-node",
    sourceAssetId: "source-asset",
    assetId: referenceAsset.assetId,
    nodeId: referenceAsset.nodeId,
    title: "参考图"
  });
  assert.match(referenceAsset.assetId, /^asset-uuid-\d+$/);
  assert.match(referenceAsset.nodeId, /^image-uuid-\d+$/);
  assert.deepEqual(Object.keys(referenceAsset), ["sourceNodeId", "sourceAssetId", "assetId", "nodeId", "title"]);
  assert.ok(command.payload.items.every(({ itemId, taskId, referenceAssetIds }) => {
    assert.match(itemId, /^item-uuid-\d+$/);
    assert.match(taskId, /^task-uuid-\d+$/);
    assert.deepEqual(referenceAssetIds, [referenceAsset.assetId]);
    return true;
  }));
  assert.equal(command.payload.items.some(({ referenceAssetIds }) => referenceAssetIds.includes("source-asset")), false);
  assert.equal(batch.status, "created");
  assert.equal(batch.runState, "not_started");
  assert.ok(batchItems.every((item) => item.status === "created" && item.runState === "not_started"));
  assert.deepEqual(await service.listBatches(), [batch]);
  assert.deepEqual(await service.listBatchItems(batch.batchId), batchItems);
});

test("favorite inputs travel as stable hashes with newly allocated Core IDs and no Blob payload", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const messages = [];
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      messages.push(message);
      backgroundPrepare(storage, message);
      backgroundAccept(storage, message.commandId);
      return { accepted: true, batchId: message.payload.batchId, projectId: message.payload.projectId };
    },
    uuid: createUuid(),
    now: () => 1234,
    digest: async (bytes) => createHash("sha256").update(bytes).digest()
  });
  const { createBatchPlan } = await import(pathToFileURL(plannerPath));
  const favoriteRef = "favorite:favorite-stable";
  const plan = createBatchPlan({
    promptTemplate: "杯子",
    variables: [],
    mode: "pair",
    referenceAssetIds: [favoriteRef],
    availableReferenceAssetIds: [favoriteRef]
  });

  const result = await service.createBatch({
    plan,
    projectName: "收藏参考",
    favoriteInputs: [{ favoriteId: "favorite-stable", sha256: "a".repeat(64), name: "白底参考" }]
  });

  const payload = messages[0].payload;
  assert.equal(result.status, "created");
  assert.equal(payload.sourceProjectId, null);
  assert.deepEqual(payload.favoriteAssets.map(({ favoriteId, sha256, title }) => ({ favoriteId, sha256, title })), [
    { favoriteId: "favorite-stable", sha256: "a".repeat(64), title: "白底参考" }
  ]);
  assert.match(payload.favoriteAssets[0].assetId, /^asset-/);
  assert.match(payload.favoriteAssets[0].nodeId, /^image-/);
  assert.deepEqual(payload.items[0].referenceAssetIds, [payload.favoriteAssets[0].assetId]);
  assert.equal(Object.hasOwn(payload.favoriteAssets[0], "blob"), false);
  assert.doesNotMatch(JSON.stringify(payload), /blob:/i);
});

test("unknown creation recovery reuses the journaled command, hash, and allocated IDs", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const messages = [];
  let calls = 0;
  const sendMessage = async (message) => {
    messages.push(message);
    calls += 1;
    if (calls === 1) {
      assert.equal(Object.hasOwn(message, "payload"), true);
      backgroundPrepare(storage, message);
      throw new Error("reply channel closed");
    }
    assert.deepEqual(Object.keys(message), ["type", "commandId", "planHash"]);
    assert.equal(message.commandId, storedCommand.commandId);
    assert.equal(message.planHash, storedCommand.planHash);
    backgroundAccept(storage, message.commandId);
    return { accepted: true, batchId: storedBatch.batchId, projectId: storedBatch.projectId };
  };
  const uuid = createUuid();
  const service = createBatchCreateService({
    storage,
    sendMessage,
    uuid,
    now: () => 4321,
    digest: async () => "stable-hash"
  });

  const first = await service.createBatch({
    plan: await makePlan(), projectName: "待确认批次", sourceProjectId: "source-project", referenceNodes
  });
  const [storedBatch] = storage.batches.values();
  const [storedCommand] = storage.commands.values();
  const journaledPayload = storedCommand.payload;
  const journaledIds = [
    storedBatch.batchId,
    storedBatch.projectId,
    storedCommand.commandId,
    ...storage.items.get(storedBatch.batchId).flatMap(({ itemId, taskId }) => [itemId, taskId])
  ];
  const allocatedCount = uuid.calls();

  assert.equal(first.status, "creation-unknown");
  assert.equal(storedBatch.status, "creating", "unknown responses must not change background-owned state");
  assert.equal(storedCommand.stage, "prepared");
  assert.equal(storedCommand.requestState, undefined);
  assert.deepEqual(storedCommand.payload, journaledPayload);
  assert.deepEqual(storage.writeCalls, []);

  const recovered = await service.recoverCreate(storedBatch.batchId);

  assert.equal(recovered.status, "created");
  assert.equal(calls, 2);
  assert.equal(messages[1].type, messages[0].type);
  assert.deepEqual(messages.map(({ type }) => type), ["WORKBENCH_CREATE_BATCH_PROJECT", "WORKBENCH_CREATE_BATCH_PROJECT"]);
  assert.equal(messages[1].commandId, messages[0].commandId);
  assert.equal(messages[1].planHash, messages[0].planHash);
  assert.equal(Object.hasOwn(messages[1], "payload"), false);
  assert.deepEqual(storage.commands.get(storedCommand.commandId).payload, journaledPayload);
  assert.equal(uuid.calls(), allocatedCount, "recovery must not allocate replacement IDs");
  assert.deepEqual(storage.writeCalls, []);
  assert.deepEqual([
    storedBatch.batchId,
    storedBatch.projectId,
    storedCommand.commandId,
    ...storage.items.get(storedBatch.batchId).flatMap(({ itemId, taskId }) => [itemId, taskId])
  ], journaledIds);
  await service.recoverCreate(storedBatch.batchId);
  assert.equal(calls, 2, "a resolved command must not be sent again");
});

test("unknown creation with no background journal stays in memory and retries the original payload", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const messages = [];
  let calls = 0;
  const uuid = createUuid();
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      messages.push(message);
      calls += 1;
      if (calls === 1) throw new Error("background did not journal before the reply was lost");
      assert.equal(Object.hasOwn(message, "payload"), true);
      assert.deepEqual(message.payload, messages[0].payload);
      assert.equal(message.commandId, messages[0].commandId);
      assert.equal(message.planHash, messages[0].planHash);
      backgroundPrepare(storage, message);
      backgroundAccept(storage, message.commandId);
      return { accepted: true, batchId: message.payload.batchId, projectId: message.payload.projectId };
    },
    uuid,
    now: () => 555,
    digest: async () => "memory-hash"
  });

  const first = await service.createBatch({
    plan: await makePlan(), projectName: "内存待确认", sourceProjectId: "source-project", referenceNodes
  });
  assert.equal(first.status, "creation-unknown");
  assert.equal(storage.batches.size, 0);
  assert.equal(storage.commands.size, 0);
  assert.deepEqual(storage.writeCalls, []);

  const pendingBatches = await service.listBatches();
  const pendingItems = await service.listBatchItems(first.batchId);
  assert.equal(pendingBatches[0].batchId, first.batchId);
  assert.equal(pendingBatches[0].status, "creation-unknown");
  assert.ok(pendingItems.length > 0 && pendingItems.every((item) => item.status === "creation-unknown"));
  const allocatedCount = uuid.calls();

  const recovered = await service.recoverCreate(first.batchId);

  assert.equal(recovered.status, "created");
  assert.equal(calls, 2);
  assert.deepEqual(storage.writeCalls, []);
  assert.equal(uuid.calls(), allocatedCount);
  assert.equal((await service.listBatches())[0].status, "created");
  await service.recoverCreate(first.batchId);
  assert.equal(calls, 2);
});

test("an operation key returns the same persisted batch without sending a second create", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const operationKey = "workflow:run-1:item-1:run-1:asset-1";
  const plan = await makePlan();
  const digest = async (bytes) => createHash("sha256").update(bytes).digest("hex");
  let sends = 0;
  const firstService = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      sends += 1;
      backgroundPrepare(storage, message);
      backgroundAccept(storage, message.commandId);
      return { accepted: true };
    },
    uuid: createUuid(),
    now: () => 100,
    digest
  });
  const first = await firstService.createBatch({
    operationKey, plan, projectName: "工作流批次", sourceProjectId: "source-project", referenceNodes
  });
  const uuid = createUuid();
  const restartedService = createBatchCreateService({
    storage,
    sendMessage: async () => { sends += 1; throw new Error("must not create again"); },
    uuid,
    now: () => 200,
    digest
  });

  const duplicate = await restartedService.createBatch({
    operationKey, plan, projectName: "工作流批次", sourceProjectId: "source-project", referenceNodes
  });

  assert.equal(duplicate.status, "created");
  assert.equal(duplicate.batchId, first.batchId);
  assert.equal(duplicate.projectId, first.projectId);
  assert.equal(duplicate.commandId, first.commandId);
  assert.equal(sends, 1);
  assert.equal(uuid.calls(), 0, "stable-key IDs must not depend on a new random UUID sequence");
});

test("concurrent creates with the same operation key share one command", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  let sends = 0;
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      sends += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      backgroundPrepare(storage, message);
      backgroundAccept(storage, message.commandId);
      return { accepted: true };
    },
    uuid: createUuid(),
    now: () => 100,
    digest: async (bytes) => createHash("sha256").update(bytes).digest("hex")
  });
  const input = {
    operationKey: "workflow:run-concurrent:item-1:run-1:asset-1",
    plan: await makePlan(),
    projectName: "并发工作流批次",
    sourceProjectId: "source-project",
    referenceNodes
  };

  const [first, duplicate] = await Promise.all([service.createBatch(input), service.createBatch(input)]);

  assert.equal(sends, 1);
  assert.equal(first.status, "created");
  assert.equal(duplicate.status, "created");
  assert.equal(duplicate.batchId, first.batchId);
  assert.equal(duplicate.commandId, first.commandId);
});

test("reusing an operation key with a different payload is rejected before sending", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const operationKey = "workflow:run-2:item-1:run-1:asset-1";
  const digest = async (bytes) => createHash("sha256").update(bytes).digest("hex");
  let sends = 0;
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      sends += 1;
      backgroundPrepare(storage, message);
      backgroundAccept(storage, message.commandId);
      return { accepted: true };
    },
    uuid: createUuid(),
    now: () => 100,
    digest
  });
  const plan = await makePlan();
  await service.createBatch({ operationKey, plan, projectName: "原始名称", sourceProjectId: "source-project", referenceNodes });

  await assert.rejects(service.createBatch({ operationKey, plan, projectName: "不同名称", sourceProjectId: "source-project", referenceNodes }), /同一 operation key.*不同批次内容/i);
  assert.equal(sends, 1);
  assert.equal(storage.batches.size, 1);
});

test("operation-key recovery after restart reuses an unknown journaled command only on explicit recovery", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const operationKey = "workflow:run-3:item-1:run-1:asset-1";
  const digest = async (bytes) => createHash("sha256").update(bytes).digest("hex");
  const messages = [];
  const firstService = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      messages.push(message);
      backgroundPrepare(storage, message);
      throw new Error("reply lost");
    },
    uuid: createUuid(),
    now: () => 100,
    digest
  });
  const input = { operationKey, plan: await makePlan(), projectName: "未知提交", sourceProjectId: "source-project", referenceNodes };
  const first = await firstService.createBatch(input);
  const [storedBatch] = storage.batches.values();
  const [storedCommand] = storage.commands.values();
  let recoverySends = 0;
  const restartedService = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      recoverySends += 1;
      assert.deepEqual(Object.keys(message), ["type", "commandId", "planHash"]);
      assert.equal(message.commandId, storedCommand.commandId);
      backgroundAccept(storage, message.commandId);
      return { accepted: true };
    },
    uuid: createUuid(),
    now: () => 200,
    digest
  });

  const duplicate = await restartedService.createBatch(input);
  assert.equal(duplicate.status, "creation-unknown");
  assert.equal(duplicate.batchId, first.batchId);
  assert.equal(recoverySends, 0, "createBatch must not resend a persisted unknown command");

  const recovered = await restartedService.recoverCreateByOperationKey(operationKey);

  assert.equal(recovered.status, "created");
  assert.equal(recovered.batchId, storedBatch.batchId);
  assert.equal(recovered.commandId, storedCommand.commandId);
  assert.equal(recoverySends, 1);
  assert.equal(messages.length, 1);
});

test("workflow command metadata is journaled and included in the batch idempotency hash", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const metadata = {
    schemaVersion: 1,
    projectName: "批次名称",
    templateSnapshot: {
      templateId: "template-one", name: "流程", revision: 3,
      variables: [{ name: "产品", values: ["杯子"] }],
      steps: [{ stepId: "stage-one", name: "第一阶段", promptTemplate: "{{产品}}", mode: "pair", repeatCount: 1, maxItems: 20, aspectRatio: "auto", transparentBackground: false }],
      bindings: [], resultRule: null, source: {}
    }
  };
  const messages = [];
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      messages.push(message);
      backgroundPrepare(storage, message);
      backgroundAccept(storage, message.commandId);
      return { accepted: true };
    },
    uuid: createUuid(),
    now: () => 100,
    digest: async (bytes) => createHash("sha256").update(bytes).digest("hex")
  });

  await service.createBatch({ operationKey: "workflow-start:metadata-test", plan: await makePlan(), projectName: "批次名称", sourceProjectId: "source-project", referenceNodes, workflowMetadata: metadata });
  const command = [...storage.commands.values()][0];

  assert.deepEqual(command.payload.workflowMetadata, metadata);
  assert.equal(command.planHash, createHash("sha256").update(JSON.stringify(messages[0].payload)).digest("hex"));
  await assert.rejects(service.createBatch({
    operationKey: "workflow-start:metadata-test",
    plan: await makePlan(),
    projectName: "批次名称",
    sourceProjectId: "source-project",
    referenceNodes,
    workflowMetadata: { ...metadata, templateSnapshot: { ...metadata.templateSnapshot, revision: 4 } }
  }), /同一 operation key.*不同批次内容/i);
  assert.equal(messages.length, 1);
});

test("workflow command metadata rejects non-JSON values and oversized snapshots before sending", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const messages = [];
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => { messages.push(message); return { accepted: true }; },
    uuid: createUuid(),
    now: () => 100,
    digest: async (bytes) => createHash("sha256").update(bytes).digest("hex")
  });
  const metadata = {
    schemaVersion: 1,
    projectName: "批次名称",
    templateSnapshot: { templateId: "template-one", name: "流程", revision: 1, source: { blob: new Blob(["not json"]) } }
  };

  await assert.rejects(service.createBatch({ plan: await makePlan(), projectName: "批次名称", workflowMetadata: metadata }), /纯 JSON/i);
  assert.equal(messages.length, 0);
  await assert.rejects(service.createBatch({
    plan: await makePlan(), projectName: "批次名称",
    workflowMetadata: { schemaVersion: 1, projectName: "批次名称", templateSnapshot: { text: "x".repeat(70 * 1024) } }
  }), /安全上限/i);
  assert.equal(messages.length, 0);
});

test("explicit rejection is journaled and does not create or run tasks", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const messages = [];
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      messages.push(message);
      assert.equal(Object.hasOwn(message, "payload"), true);
      backgroundPrepare(storage, message);
      backgroundReject(storage, message.commandId);
      return { accepted: false, error: "project rejected" };
    },
    uuid: createUuid(),
    now: () => 99,
    digest: async () => "reject-hash"
  });

  const result = await service.createBatch({
    plan: await makePlan({ referenceAssetIds: [] }), projectName: "拒绝批次", referenceNodes: []
  });
  const [batch] = storage.batches.values();
  const [command] = storage.commands.values();

  assert.equal(result.status, "rejected");
  assert.equal(command.stage, "rejected");
  assert.equal(command.requestState, "rejected");
  assert.equal(batch.status, "rejected");
  assert.ok([...storage.items.values()][0].every((item) => item.status === "rejected" && item.runState === "not_started"));
  assert.deepEqual(storage.writeCalls, []);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, "WORKBENCH_CREATE_BATCH_PROJECT");
});

test("the default hash is WebCrypto SHA-256 over the complete payload", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  let sentMessage;
  const service = createBatchCreateService({
    storage,
    sendMessage: async (message) => {
      sentMessage = message;
      backgroundPrepare(storage, message);
      backgroundReject(storage, message.commandId);
      return { accepted: false };
    },
    uuid: createUuid(),
    now: () => 100
  });

  await service.createBatch({ plan: await makePlan({ referenceAssetIds: [] }), projectName: "摘要验证" });

  const [command] = storage.commands.values();
  assert.equal(command.planHash, createHash("sha256").update(JSON.stringify(command.payload), "utf8").digest("hex"));
  assert.equal(sentMessage.planHash, command.planHash);
  assert.deepEqual(storage.writeCalls, []);
});

test("invalid or empty plans and missing source project for selected references write nothing", async () => {
  const createBatchCreateService = await loadCreateBatch();
  const storage = createFakeStorage();
  const service = createBatchCreateService({
    storage,
    sendMessage: async () => { throw new Error("must not send"); },
    uuid: createUuid(),
    now: () => 1,
    digest: async () => "no-write-hash"
  });

  await assert.rejects(service.createBatch({
    plan: { valid: false, items: [{ ordinal: 1 }] }, projectName: "无效计划"
  }), /有效的预演计划/);
  await assert.rejects(service.createBatch({
    plan: { valid: true, items: [] }, projectName: "空计划"
  }), /至少包含一项/);
  await assert.rejects(service.createBatch({
    plan: await makePlan(), projectName: "缺少源画布", referenceNodes
  }), /来源画布/);

  assert.equal(storage.batches.size, 0);
  assert.equal(storage.items.size, 0);
  assert.equal(storage.commands.size, 0);
});
