"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const canvasRoot = path.join(__dirname, "..", "renderer", "canvas");
const backgroundPath = path.join(canvasRoot, "background.js");
const backgroundSource = fs.readFileSync(backgroundPath, "utf8");
const handlerPath = pathToFileURL(path.join(canvasRoot, "workbench", "domain", "batchProjectCreate.mjs"));
const graphPath = pathToFileURL(path.join(canvasRoot, "workbench", "domain", "batchProjectGraph.mjs"));
const PROJECT_ID = "project-22222222-2222-4222-8222-222222222222";
const SOURCE_PROJECT_ID = "project-11111111-1111-4111-8111-111111111111";
const BATCH_ID = "batch-33333333-3333-4333-8333-333333333333";
const COMMAND_ID = "command-44444444-4444-4444-8444-444444444444";

function payload(overrides = {}) {
  return {
    batchId: BATCH_ID,
    projectId: PROJECT_ID,
    projectName: "批次项目",
    sourceProjectId: SOURCE_PROJECT_ID,
    items: [{
      itemId: "item-0001",
      taskId: "task-55555555-5555-4555-8555-555555555555",
      ordinal: 1,
      prompt: "白色杯子，海边风格",
      aspectRatio: "16:9",
      transparentBackground: false,
      referenceAssetIds: ["asset-source"]
    }],
    referenceAssets: [{
      sourceNodeId: "image-source",
      sourceAssetId: "asset-source",
      assetId: "asset-66666666-6666-4666-8666-666666666666",
      nodeId: "image-77777777-7777-4777-8777-777777777777",
      title: "原图.png"
    }],
    ...overrides
  };
}

function payloadHash(value) {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

const PLAN_HASH = payloadHash(payload());
const SOURCE_IMAGE = "readable source image";
const FAVORITE_IMAGE = "favorite source image";
const FAVORITE_SHA256 = createHash("sha256").update(FAVORITE_IMAGE).digest("hex");

function favoritePayload(sha256 = FAVORITE_SHA256) {
  const referenceAsset = {
    favoriteId: "favorite-stable",
    sha256,
    assetId: "asset-88888888-8888-4888-8888-888888888888",
    nodeId: "image-99999999-9999-4999-8999-999999999999",
    title: "收藏底图"
  };
  return payload({
    sourceProjectId: null,
    items: [{ ...payload().items[0], referenceAssetIds: [referenceAsset.assetId] }],
    referenceAssets: [],
    favoriteAssets: [referenceAsset]
  });
}

function baselineSourceHashes(value = payload()) {
  const sourceBytes = Buffer.from(SOURCE_IMAGE);
  return Object.fromEntries(value.referenceAssets.map(({ sourceAssetId }) => [sourceAssetId, {
    type: "image/png",
    size: sourceBytes.byteLength,
    sha256: createHash("sha256").update(sourceBytes).digest("hex")
  }]));
}

function createFakeDexie({ projects = [], assets = [], failProjectAdd = false } = {}) {
  const projectRows = new Map(projects.map((project) => [project.id, project]));
  const assetRows = new Map(assets.map((asset) => [asset.id, asset]));
  const transactions = [];
  const projectTable = {
    get: async (id) => projectRows.get(id),
    add: async (project) => {
      if (failProjectAdd) throw new Error("project add failed");
      if (projectRows.has(project.id)) throw new Error("project key collision");
      projectRows.set(project.id, project);
    }
  };
  const assetTable = {
    get: async (id) => assetRows.get(id),
    bulkAdd: async (rows) => {
      for (const row of rows) {
        if (assetRows.has(row.id)) throw new Error("asset key collision");
        assetRows.set(row.id, row);
      }
    }
  };
  const database = {
    projects: projectTable,
    assets: assetTable,
    transaction: async (mode, ...args) => {
      const operation = args.pop();
      transactions.push({ mode, tables: args });
      const beforeProjects = new Map(projectRows);
      const beforeAssets = new Map(assetRows);
      try {
        return await operation();
      } catch (error) {
        projectRows.clear();
        for (const [id, value] of beforeProjects) projectRows.set(id, value);
        assetRows.clear();
        for (const [id, value] of beforeAssets) assetRows.set(id, value);
        throw error;
      }
    }
  };
  return { database, projectRows, assetRows, transactions };
}

async function createHarness({ stage = "prepared", payloadValue = payload(), hash, initialCommand = true, dexieOptions, sourceProject, sourceBlob, prepareError, sourceAssetHashes, favoriteMetadata, favoriteBlob } = {}) {
  const [{ createBatchProjectCommandHandler }, { buildBatchProject }] = await Promise.all([
    import(handlerPath), import(graphPath)
  ]);
  const actualHash = payloadHash(payloadValue);
  const storedHash = hash ?? actualHash;
  const storedSourceHashes = sourceAssetHashes ?? (stage === "coreApplied" ? baselineSourceHashes(payloadValue) : undefined);
  const record = initialCommand ? {
    commandId: COMMAND_ID, batchId: payloadValue.batchId, planHash: storedHash, stage, payload: payloadValue,
    ...(storedSourceHashes === undefined ? {} : { sourceAssetHashes: storedSourceHashes })
  } : null;
  const commands = new Map(record ? [[COMMAND_ID, record]] : []);
  const batches = new Map(record ? [[payloadValue.batchId, {
    batchId: payloadValue.batchId,
    projectId: payloadValue.projectId,
    projectName: payloadValue.projectName,
    sourceProjectId: payloadValue.sourceProjectId,
    commandId: COMMAND_ID,
    planHash: storedHash,
    status: "creating",
    runState: "not_started",
    itemCount: payloadValue.items.length
  }]] : []);
  const batchItems = new Map(record ? [[payloadValue.batchId, payloadValue.items.map((item) => ({ ...item, batchId: payloadValue.batchId, projectId: payloadValue.projectId, status: "creating", runState: "not_started" }))]] : []);
  const commandPatches = [];
  const batchPatches = [];
  const itemPatches = [];
  const prepareCalls = [];
  const favoriteReads = [];
  const workbenchDb = {
    prepareBatch: async (prepared) => {
      prepareCalls.push(structuredClone(prepared));
      if (typeof prepareError === "function") return prepareError(prepared, { commands, batches, batchItems });
      if (prepareError) throw prepareError;
      if (commands.has(prepared.command.commandId) || batches.has(prepared.batch.batchId)) {
        const error = new Error("duplicate key");
        error.name = "ConstraintError";
        throw error;
      }
      batches.set(prepared.batch.batchId, prepared.batch);
      batchItems.set(prepared.batch.batchId, prepared.items);
      commands.set(prepared.command.commandId, prepared.command);
    },
    getCommand: async (commandId) => {
      const command = commands.get(commandId);
      return command ? structuredClone(command) : undefined;
    },
    getBatch: async (batchId) => batches.get(batchId),
    listBatchItems: async (batchId) => batchItems.get(batchId) || [],
    getFavorite: async (favoriteId) => { favoriteReads.push(["metadata", favoriteId]); return favoriteMetadata?.id === favoriteId ? favoriteMetadata : undefined; },
    loadFavoriteBlob: async (favoriteId) => { favoriteReads.push(["blob", favoriteId]); return favoriteMetadata?.id === favoriteId ? favoriteBlob : undefined; },
    patchCommand: async (commandId, patch) => {
      commandPatches.push({ commandId, patch });
      const current = commands.get(commandId);
      if (!current) return undefined;
      Object.assign(current, patch);
      return current;
    },
    patchBatch: async (batchId, patch) => {
      batchPatches.push({ batchId, patch });
      const current = batches.get(batchId);
      if (!current) return undefined;
      Object.assign(current, patch);
      return current;
    },
    patchBatchItem: async (batchId, itemId, patch) => {
      itemPatches.push({ batchId, itemId, patch });
      const rows = batchItems.get(batchId) || [];
      const current = rows.find((item) => item.itemId === itemId);
      if (!current) return undefined;
      Object.assign(current, patch);
      return current;
    }
  };
  const { database, projectRows, assetRows, transactions } = createFakeDexie(dexieOptions);
  const writeCalls = [];
  const projectWrites = {
    run: async (projectId, operation) => {
      writeCalls.push(projectId);
      return operation();
    }
  };
  const source = sourceProject || {
    id: SOURCE_PROJECT_ID,
    graph: {
      nodes: [{ id: "image-source", kind: "image", assetId: "asset-source", title: "源图.png" }],
      edges: []
    }
  };
  const blob = sourceBlob || new Blob([SOURCE_IMAGE], { type: "image/png" });
  const repositoryCalls = { loadProject: 0, loadAsset: 0, openProject: 0 };
  const projectRepository = {
    loadProject: async (projectId) => { repositoryCalls.loadProject += 1; return projectId === source.id ? source : undefined; },
    loadAsset: async (assetId) => { repositoryCalls.loadAsset += 1; return assetId === "asset-source" ? blob : undefined; },
    openProject: async () => { repositoryCalls.openProject += 1; }
  };
  const isTrustedSliceBatchSender = (sender) => sender?.trusted === true;
  const handler = createBatchProjectCommandHandler({
    isTrustedSliceBatchSender,
    workbenchDb,
    database,
    projectWrites,
    projectRepository,
    buildBatchProject,
    aspectRatioValues: ["auto", "1:1", "3:4", "4:3", "4:5", "5:4", "2:3", "3:2", "9:16", "16:9", "21:9"],
    digest: async (bytes) => createHash("sha256").update(bytes).digest()
  });
  const harness = {
    handler, workbenchDb, database, projectRows, assetRows, transactions,
    commandPatches, batchPatches, itemPatches, prepareCalls, batches, batchItems, commands,
    writeCalls, source, blob, repositoryCalls, favoriteReads, payloadValue, planHash: storedHash
  };
  Object.defineProperty(harness, "record", { get: () => commands.get(COMMAND_ID) });
  return harness;
}

test("background batch-project branch gates trust and passes the first payload to the handler", () => {
  assert.match(backgroundSource, /import \{[^}]*createWorkbenchDb[^}]*\} from "\.\/workbench\/storage\/workbenchDb\.mjs"/);
  assert.match(backgroundSource, /import \{ buildBatchProject \} from "\.\/workbench\/domain\/batchProjectGraph\.mjs"/);
  const branch = backgroundSource.match(/if \(raw\?\.type === "WORKBENCH_CREATE_BATCH_PROJECT"\) \{[\s\S]*?\n  \}/)?.[0];

  assert.ok(branch, "background must handle WORKBENCH_CREATE_BATCH_PROJECT");
  assert.match(branch, /isTrustedSliceBatchSender\(sender\)/);
  assert.match(branch, /commandId:\s*raw\.commandId[\s\S]*planHash:\s*raw\.planHash[\s\S]*payload:\s*raw\.payload/);
  assert.doesNotMatch(branch, /enqueue\(|openProject\(/);
  assert.match(branch, /outcomeUnknown === true[\s\S]*\? \{ error: error\.message \}[\s\S]*: \{ accepted: false/);
});

test("first command stores its verified payload and prepared records from the background", async () => {
  const harness = await createHarness({ initialCommand: false });

  const result = await harness.handler({
    sender: { trusted: true },
    commandId: COMMAND_ID,
    planHash: harness.planHash,
    payload: harness.payloadValue
  });

  assert.equal(result.accepted, true);
  assert.equal(harness.prepareCalls.length, 1);
  const prepared = harness.prepareCalls[0];
  assert.deepEqual(prepared.command.payload, harness.payloadValue);
  assert.equal(prepared.command.stage, "prepared");
  assert.equal(prepared.batch.status, "creating");
  assert.equal(prepared.batch.runState, "not_started");
  assert.deepEqual(prepared.batch.taskIds, ["task-55555555-5555-4555-8555-555555555555"]);
  assert.ok(prepared.items.every((item) => item.status === "creating" && item.runState === "not_started"));
  assert.deepEqual(harness.commandPatches[0].patch.sourceAssetHashes, baselineSourceHashes());
  assert.equal(harness.batches.get(BATCH_ID).status, "created");
  assert.ok(harness.batchItems.get(BATCH_ID).every((item) => item.status === "created"));
  assert.equal(harness.record.stage, "coreApplied");
});

test("background accepts and journals opaque workflow metadata without adding it to the project graph", async () => {
  const workflowMetadata = {
    schemaVersion: 1,
    projectName: "批次项目",
    templateSnapshot: { templateId: "template-one", name: "流程", revision: 2, steps: [{ stepId: "stage-one" }] }
  };
  const commandPayload = payload({ workflowMetadata });
  const harness = await createHarness({ initialCommand: false, payloadValue: commandPayload });

  const result = await harness.handler({
    sender: { trusted: true },
    commandId: COMMAND_ID,
    planHash: payloadHash(commandPayload),
    payload: commandPayload
  });

  assert.equal(result.accepted, true);
  assert.deepEqual(harness.record.payload.workflowMetadata, workflowMetadata);
  const nodes = harness.projectRows.get(PROJECT_ID).graph.nodes;
  assert.equal(nodes.some((node) => Object.hasOwn(node, "workflowMetadata")), false);
});

test("rejects a payload whose SHA-256 does not match before preparing any durable records", async () => {
  const harness = await createHarness({ initialCommand: false });

  await assert.rejects(harness.handler({
    sender: { trusted: true },
    commandId: COMMAND_ID,
    planHash: harness.planHash,
    payload: payload({ projectName: "different payload" })
  }), /校验|摘要|hash/i);

  assert.deepEqual(harness.prepareCalls, []);
  assert.equal(harness.commands.size, 0);
  assert.equal(harness.projectRows.size, 0);
});

test("recovers a concurrent prepare when the journal contains the same command payload", async () => {
  const conflict = new Error("duplicate command key");
  conflict.name = "ConstraintError";
  const harness = await createHarness({
    initialCommand: false,
    prepareError(prepared, stores) {
      stores.batches.set(prepared.batch.batchId, prepared.batch);
      stores.batchItems.set(prepared.batch.batchId, prepared.items);
      stores.commands.set(prepared.command.commandId, prepared.command);
      throw conflict;
    }
  });

  const result = await harness.handler({
    sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash, payload: harness.payloadValue
  });

  assert.equal(result.accepted, true);
  assert.equal(result.replayed, false);
  assert.equal(harness.prepareCalls.length, 1);
  assert.equal(harness.projectRows.has(PROJECT_ID), true);
});

test("rejects a concurrent command-key collision whose frozen payload differs", async () => {
  const conflictingPayload = payload({ projectName: "另一命令" });
  const conflict = new Error("duplicate command key");
  conflict.name = "ConstraintError";
  const harness = await createHarness({
    initialCommand: false,
    prepareError(_prepared, stores) {
      stores.commands.set(COMMAND_ID, {
        commandId: COMMAND_ID, batchId: BATCH_ID, stage: "prepared",
        planHash: payloadHash(conflictingPayload), payload: conflictingPayload
      });
      throw conflict;
    }
  });

  await assert.rejects(harness.handler({
    sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash, payload: harness.payloadValue
  }), /占用|不匹配/);

  assert.equal(harness.projectRows.size, 0);
  assert.equal(harness.record.planHash, payloadHash(conflictingPayload));
});

test("rejects an untrusted sender before reading the journal or touching project storage", async () => {
  const harness = await createHarness();
  let journalReads = 0;
  harness.workbenchDb.getCommand = async () => { journalReads += 1; return harness.record; };

  await assert.rejects(harness.handler({ sender: { trusted: false }, commandId: COMMAND_ID, planHash: harness.planHash }), /trusted|来源|无效/i);

  assert.equal(journalReads, 0);
  assert.deepEqual(harness.transactions, []);
  assert.deepEqual(harness.writeCalls, []);
});

test("reports an unknown outcome if the durable journal update fails after project creation", async () => {
  const harness = await createHarness();
  const patchCommand = harness.workbenchDb.patchCommand;
  harness.workbenchDb.patchCommand = async (commandId, patch) => {
    if (patch.stage === "coreApplied") throw new Error("journal update failed");
    return patchCommand(commandId, patch);
  };

  await assert.rejects(
    harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }),
    (error) => error.outcomeUnknown === true
  );

  assert.equal(harness.projectRows.has(PROJECT_ID), true);
  assert.equal(harness.assetRows.has("asset-66666666-6666-4666-8666-666666666666"), true);
  assert.equal(harness.record.stage, "prepared");
  assert.equal(harness.record.requestState, "unknown");
  assert.equal(harness.batches.get(BATCH_ID).status, "creation-unknown");
  assert.ok(harness.batchItems.get(BATCH_ID).every((item) => item.status === "creation-unknown"));
});

test("treats a missing journal patch result as unknown after the project is committed", async () => {
  const harness = await createHarness();
  const patchCommand = harness.workbenchDb.patchCommand;
  harness.workbenchDb.patchCommand = async (commandId, patch) => patch.stage === "coreApplied"
    ? undefined
    : patchCommand(commandId, patch);

  await assert.rejects(
    harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }),
    (error) => error.outcomeUnknown === true
  );

  assert.equal(harness.projectRows.has(PROJECT_ID), true);
  assert.equal(harness.assetRows.size, 1);
  assert.equal(harness.record.requestState, "unknown");
  assert.equal(harness.batches.get(BATCH_ID).status, "creation-unknown");
});

test("rejects a repeated first payload when it differs from the frozen journal payload", async () => {
  const harness = await createHarness();
  await assert.rejects(harness.handler({
    sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash,
    payload: payload({ projectName: "消息伪造项目", items: [] })
  }), /内容|不匹配/);

  assert.equal(harness.projectRows.has(PROJECT_ID), false);
  assert.equal(harness.prepareCalls.length, 0);
});

for (const [name, stage, hash] of [
  ["missing command", "prepared", PLAN_HASH],
  ["wrong stage", "draft", PLAN_HASH],
  ["mismatched hash", "prepared", "b".repeat(64)]
]) {
  test(`rejects a ${name} before creating the project`, async () => {
    const harness = await createHarness({ stage, hash });
    if (name === "missing command") harness.workbenchDb.getCommand = async () => undefined;

    await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: name === "mismatched hash" ? "b".repeat(64) : harness.planHash }));

    assert.equal(harness.projectRows.has(PROJECT_ID), false);
    assert.equal(harness.assetRows.size, 0);
    assert.deepEqual(harness.commandPatches, []);
  });
}

test("creates idle project and copied assets atomically without queueing tasks", async () => {
  const harness = await createHarness();
  let queueCalls = 0;
  const result = await harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash, enqueue: () => { queueCalls += 1; } });

  assert.deepEqual(result, {
    accepted: true,
    batchId: BATCH_ID,
    projectId: PROJECT_ID,
    taskIds: ["task-55555555-5555-4555-8555-555555555555"],
    replayed: false
  });
  assert.equal(queueCalls, 0);
  assert.equal(harness.repositoryCalls.openProject, 0);
  assert.deepEqual(harness.writeCalls, [PROJECT_ID]);
  assert.deepEqual(harness.transactions.map(({ mode }) => mode), ["r", "rw"]);
  assert.deepEqual(harness.transactions[1].tables, [harness.database.projects, harness.database.assets]);
  assert.equal(harness.projectRows.get(PROJECT_ID).graph.nodes.find((node) => node.kind === "task").status, "idle");
  assert.equal(harness.projectRows.get(PROJECT_ID).graph.nodes.find((node) => node.kind === "task").runCount, 0);
  assert.equal(harness.assetRows.get("asset-66666666-6666-4666-8666-666666666666").blob.type, "image/png");
  assert.equal(harness.record.stage, "coreApplied");
  assert.equal(harness.commandPatches.at(-1).patch.stage, "coreApplied");
  assert.equal(harness.commandPatches.at(-1).patch.requestState, "accepted");
});

test("replays an existing core-applied graph only when all copied assets remain readable", async () => {
  const first = await createHarness();
  await first.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: first.planHash });
  const second = await createHarness({ stage: "coreApplied", dexieOptions: {
    projects: [...first.projectRows.values()], assets: [...first.assetRows.values()]
  } });

  const result = await second.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: second.planHash });

  assert.equal(result.replayed, true);
  assert.equal(result.accepted, true);
  assert.equal(second.projectRows.size, 1);
  assert.equal(second.assetRows.size, 1);
  assert.equal(second.repositoryCalls.loadProject, 1);
  assert.equal(second.repositoryCalls.loadAsset, 1);
  assert.deepEqual(second.commandPatches, []);
});

test("replays from intact target copies when the source project has been deleted", async () => {
  const first = await createHarness();
  await first.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: first.planHash });
  const harness = await createHarness({ stage: "coreApplied", dexieOptions: {
    projects: [...first.projectRows.values()], assets: [...first.assetRows.values()]
  }, sourceProject: { id: "deleted-source", graph: { nodes: [] } }, sourceBlob: new Blob([], { type: "text/plain" }) });

  const result = await harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash });

  assert.equal(result.replayed, true);
  assert.equal(harness.repositoryCalls.loadProject, 1);
  assert.equal(harness.repositoryCalls.loadAsset, 0);
  assert.equal(harness.record.stage, "coreApplied");
});

test("copies favorites into independent Core assets and replays after the source favorite is deleted", async () => {
  const blob = new Blob([FAVORITE_IMAGE], { type: "image/png" });
  const favorite = {
    id: "favorite-stable", assetId: "favorite-stable", name: "收藏底图", mimeType: "image/png",
    size: blob.size, sha256: FAVORITE_SHA256, sourceRefs: [], tags: []
  };
  const favoriteCommand = favoritePayload();
  const first = await createHarness({ payloadValue: favoriteCommand, favoriteMetadata: favorite, favoriteBlob: blob });
  const created = await first.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: first.planHash });
  const targetAssetId = favoriteCommand.favoriteAssets[0].assetId;

  assert.equal(created.accepted, true);
  assert.equal(first.projectRows.has(PROJECT_ID), true);
  assert.equal(first.assetRows.get(targetAssetId).blob.size, blob.size);
  assert.deepEqual(Buffer.from(await first.assetRows.get(targetAssetId).blob.arrayBuffer()), Buffer.from(await blob.arrayBuffer()));
  assert.equal(Object.keys(first.record.sourceAssetHashes).some((key) => key.includes("favorite-stable")), true);
  assert.equal(first.favoriteReads.filter(([kind]) => kind === "blob").length, 1);

  const replay = await createHarness({
    stage: "coreApplied",
    payloadValue: favoriteCommand,
    sourceAssetHashes: first.record.sourceAssetHashes,
    dexieOptions: { projects: [...first.projectRows.values()], assets: [...first.assetRows.values()] }
  });
  const replayed = await replay.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: replay.planHash });

  assert.equal(replayed.replayed, true);
  assert.equal(replay.favoriteReads.length, 0, "the target copy remains usable after the saved favorite is removed");
  assert.equal(replay.assetRows.size, 1);
});

test("a lost creation receipt retries the frozen favorite copy without rereading or duplicating it", async () => {
  const blob = new Blob([FAVORITE_IMAGE], { type: "image/png" });
  const favorite = {
    id: "favorite-stable", assetId: "favorite-stable", name: "收藏底图", mimeType: "image/png",
    size: blob.size, sha256: FAVORITE_SHA256, sourceRefs: [], tags: []
  };
  const favoriteCommand = favoritePayload();
  const harness = await createHarness({ payloadValue: favoriteCommand, favoriteMetadata: favorite, favoriteBlob: blob });
  const patchCommand = harness.workbenchDb.patchCommand;
  harness.workbenchDb.patchCommand = async (commandId, patch) => patch.stage === "coreApplied"
    ? (() => { throw new Error("receipt lost"); })()
    : patchCommand(commandId, patch);

  await assert.rejects(
    harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }),
    (error) => error.outcomeUnknown === true
  );
  harness.workbenchDb.getFavorite = async () => undefined;
  harness.workbenchDb.loadFavoriteBlob = async () => undefined;
  harness.workbenchDb.patchCommand = patchCommand;
  const retried = await harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash });

  assert.equal(retried.replayed, true);
  assert.equal(harness.favoriteReads.filter(([kind]) => kind === "blob").length, 1);
  assert.equal(harness.projectRows.size, 1);
  assert.equal(harness.assetRows.size, 1);
});

test("rejects a favorite whose frozen SHA no longer matches its stored metadata before project creation", async () => {
  const blob = new Blob([FAVORITE_IMAGE], { type: "image/png" });
  const favoriteCommand = favoritePayload("b".repeat(64));
  const favorite = {
    id: "favorite-stable", assetId: "favorite-stable", name: "收藏底图", mimeType: "image/png",
    size: blob.size, sha256: FAVORITE_SHA256, sourceRefs: [], tags: []
  };
  const harness = await createHarness({ payloadValue: favoriteCommand, favoriteMetadata: favorite, favoriteBlob: blob });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /摘要|收藏|变化/);
  assert.equal(harness.projectRows.size, 0);
  assert.equal(harness.assetRows.size, 0);
  assert.equal(harness.record.stage, "rejected");
});

test("rejects replay when the frozen source reference still exists but its bytes differ from the copied asset", async () => {
  const first = await createHarness();
  await first.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: first.planHash });
  const harness = await createHarness({ stage: "coreApplied", dexieOptions: {
    projects: [...first.projectRows.values()], assets: [...first.assetRows.values()]
  }, sourceBlob: new Blob(["changed source image"], { type: "image/png" }) });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /冲突|恢复/);
  assert.equal(harness.record.stage, "rejected");
});

test("rejects replay when readable target bytes differ from the persisted source hash", async () => {
  const original = await createHarness();
  await original.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: original.planHash });
  const harness = await createHarness({ stage: "coreApplied", dexieOptions: {
    projects: [...original.projectRows.values()],
    assets: [{ id: "asset-66666666-6666-4666-8666-666666666666", blob: new Blob(["different but readable"], { type: "image/png" }) }]
  } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /冲突|恢复/);
  assert.equal(harness.record.stage, "rejected");
});

test("rejects replay when the target Blob MIME type differs from the source copy metadata", async () => {
  const original = await createHarness();
  await original.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: original.planHash });
  const harness = await createHarness({ stage: "coreApplied", dexieOptions: {
    projects: [...original.projectRows.values()],
    assets: [{ id: "asset-66666666-6666-4666-8666-666666666666", blob: new Blob([SOURCE_IMAGE], { type: "image/jpeg" }) }]
  } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /冲突|恢复/);
});

test("does not create the core project when source hashes cannot be durably recorded", async () => {
  const harness = await createHarness();
  const patchCommand = harness.workbenchDb.patchCommand;
  harness.workbenchDb.patchCommand = async (commandId, patch) => patch.sourceAssetHashes
    ? undefined
    : patchCommand(commandId, patch);

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /摘要|保存/);

  assert.equal(harness.projectRows.size, 0);
  assert.equal(harness.assetRows.size, 0);
  assert.equal(harness.transactions.some(({ mode }) => mode === "rw"), false);
  assert.equal(harness.record.stage, "rejected");
});

test("rejects replay when the prepared journal has no source hash metadata", async () => {
  const original = await createHarness();
  await original.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: original.planHash });
  const harness = await createHarness({ stage: "coreApplied", sourceAssetHashes: {}, dexieOptions: {
    projects: [...original.projectRows.values()], assets: [...original.assetRows.values()]
  } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /摘要|完整/);
  assert.equal(harness.record.stage, "rejected");
});

test("creates a reference-free batch without requiring a source project", async () => {
  const harness = await createHarness({ payloadValue: payload({
    sourceProjectId: null,
    items: [{ ...payload().items[0], referenceAssetIds: [] }],
    referenceAssets: []
  }) });

  const result = await harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash });

  assert.equal(result.accepted, true);
  assert.equal(harness.repositoryCalls.loadProject, 0);
  assert.deepEqual(harness.projectRows.get(PROJECT_ID).graph.nodes.map(({ kind }) => kind), ["task"]);
  assert.equal(harness.assetRows.size, 0);
  assert.deepEqual(harness.record.sourceAssetHashes, {});
});

test("rejects a project-ID collision when the existing graph differs from the frozen command", async () => {
  const { buildBatchProject } = await import(graphPath);
  const otherGraph = buildBatchProject({
    projectId: PROJECT_ID,
    projectName: "其他项目",
    items: [{ itemId: "item-0001", taskId: "task-55555555-5555-4555-8555-555555555555", prompt: "不同提示词", aspectRatio: "16:9", referenceAssetIds: ["asset-source"] }],
    referenceAssets: [{ sourceAssetId: "asset-source", assetId: "asset-66666666-6666-4666-8666-666666666666", nodeId: "image-77777777-7777-4777-8777-777777777777", title: "原图.png", blob: new Blob(["x"], { type: "image/png" }) }]
  });
  const harness = await createHarness({ stage: "prepared", dexieOptions: {
    projects: [otherGraph],
    assets: [{ id: "asset-66666666-6666-4666-8666-666666666666", blob: new Blob(["x"], { type: "image/png" }) }]
  } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /collision|冲突|占用/i);
  assert.equal(harness.record.stage, "rejected");
});

test("rolls back copied assets when atomic project insertion fails", async () => {
  const harness = await createHarness({ dexieOptions: { failProjectAdd: true } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /project add failed/);

  assert.equal(harness.projectRows.size, 0);
  assert.equal(harness.assetRows.size, 0);
  assert.equal(harness.record.stage, "rejected");
});

test("rejects an incomplete or unreadable copied asset during replay", async () => {
  const first = await createHarness();
  await first.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: first.planHash });
  const harness = await createHarness({ stage: "coreApplied", dexieOptions: {
    projects: [...first.projectRows.values()],
    assets: [{ id: "asset-66666666-6666-4666-8666-666666666666", blob: new Blob([], { type: "image/png" }) }]
  } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /无法读取|占用|恢复/);
  assert.equal(harness.record.stage, "rejected");
});

test("does not recreate a project for a core-applied command when the target is missing", async () => {
  const harness = await createHarness({ stage: "coreApplied" });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /缺失|恢复/);

  assert.equal(harness.projectRows.size, 0);
  assert.equal(harness.assetRows.size, 0);
  assert.equal(harness.repositoryCalls.loadProject, 0);
});

test("rejects empty, non-image, and unreadable source blobs before writing", async (t) => {
  const invalidBlobs = [
    ["empty", new Blob([], { type: "image/png" })],
    ["non-image", new Blob(["bytes"], { type: "text/plain" })],
    ["unreadable", { size: 1, type: "image/png", slice() {}, arrayBuffer: async () => { throw new Error("private read error"); } }]
  ];
  for (const [name, blob] of invalidBlobs) await t.test(name, async () => {
    const harness = await createHarness({ sourceBlob: blob });

    await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }), /无法读取/);

    assert.equal(harness.projectRows.size, 0);
    assert.equal(harness.assetRows.size, 0);
    assert.equal(harness.record.stage, "rejected");
  });
});

test("rejects a source node that is not an image, result, or file node", async () => {
  const harness = await createHarness({ sourceProject: {
    id: SOURCE_PROJECT_ID,
    graph: { nodes: [{ id: "image-source", kind: "task", assetId: "asset-source" }], edges: [] }
  } });

  await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }));

  assert.equal(harness.projectRows.size, 0);
  assert.equal(harness.assetRows.size, 0);
  assert.equal(harness.repositoryCalls.loadAsset, 0);
  assert.equal(harness.record.stage, "rejected");
  assert.equal(harness.batches.get(BATCH_ID).status, "rejected");
  assert.ok(harness.batchItems.get(BATCH_ID).every((item) => item.status === "rejected"));
});

for (const [name, changes] of [
  ["invalid target project ID", { projectId: "project-not-a-uuid" }],
  ["invalid batch ID", { batchId: "batch contains spaces" }],
  ["invalid item ID", { items: [{ ...payload().items[0], itemId: "not-an-item" }] }],
  ["invalid task ID", { items: [{ ...payload().items[0], taskId: "not-a-task" }] }],
  ["empty prompt", { items: [{ ...payload().items[0], prompt: "   " }] }],
  ["unknown ratio", { items: [{ ...payload().items[0], aspectRatio: "12:1" }] }],
  ["non-boolean transparency", { items: [{ ...payload().items[0], transparentBackground: "false" }] }],
  ["invalid reference asset ID", { referenceAssets: [{ ...payload().referenceAssets[0], assetId: "bad id" }] }],
  ["copy reuses source asset ID", { referenceAssets: [{ ...payload().referenceAssets[0], assetId: "asset-source" }] }],
  ["missing referenced asset mapping", { referenceAssets: [] }],
  ["same source and target project", { sourceProjectId: PROJECT_ID }],
  ["missing required item ordinal", { items: [{ ...payload().items[0], ordinal: 0 }] }],
  ["invalid source node", { referenceAssets: [{ ...payload().referenceAssets[0], sourceNodeId: "image-missing" }] }],
  ["mismatched source asset", { referenceAssets: [{ ...payload().referenceAssets[0], sourceAssetId: "asset-other" }] }]
]) {
  test(`rejects a journal payload with ${name}`, async () => {
    const harness = await createHarness({ payloadValue: payload(changes) });

    await assert.rejects(harness.handler({ sender: { trusted: true }, commandId: COMMAND_ID, planHash: harness.planHash }));

    assert.equal(harness.projectRows.has(PROJECT_ID), false);
    assert.equal(harness.assetRows.size, 0);
    assert.equal(harness.record.stage, "rejected");
  });
}
