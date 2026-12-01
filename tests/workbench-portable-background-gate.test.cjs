"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const backgroundPath = path.join(__dirname, "..", "renderer", "canvas", "background.js");
const backgroundSource = fs.readFileSync(backgroundPath, "utf8");

const expectedGuardedMessageTypes = [
  "WORKBENCH_CREATE_BATCH_PROJECT",
  "WORKBENCH_CREATE_REFINEMENT_PROJECT",
  "WORKBENCH_SAVE_REFINEMENT_COMPOSITION",
  "IMPORT_CANVAS_IMAGE",
  "CANVAS_VARIANT_NODE_RENAMED",
  "RUN_ASPECT_VARIANTS",
  "START_SEQUENTIAL_BATCH",
  "SAVE_SLICE_REFINEMENT_BATCH",
  "REMOVE_SLICE_REFINEMENT_BATCH",
  "COMPLETE_SLICE_REFINEMENT_BATCH",
  "LINK_BATCH_IMAGES",
  "AGENT_TEST_CREATE_DETAIL_PROJECT",
  "RETRY_TASKS",
  "RESET_QUEUE",
  "CANCEL_ACTIVE_TASKS",
  "CANCEL_TASK",
  "STOP_SEQUENTIAL_BATCH",
  "TASK_STATUS",
  "TASK_RESULT",
  "TASK_ERROR",
  "RUN_TASK"
];

function loadGateRuntime() {
  const gateStart = backgroundSource.indexOf("const PORTABLE_TRANSFER_GATED_MESSAGE_TYPES = new Set(");
  const handlerStart = backgroundSource.indexOf("function handleCanvasBackgroundMessage(", gateStart);
  assert.ok(gateStart >= 0 && handlerStart > gateStart, "background.js must define the transfer gate before the message handler");
  const gateSource = backgroundSource.slice(gateStart, handlerStart);
  const context = { retryStates: new Map() };
  vm.runInNewContext(`${gateSource}\nglobalThis.__gateTypes = [...PORTABLE_TRANSFER_GATED_MESSAGE_TYPES];\nglobalThis.__gate = dispatchBackgroundMessageWithPortableTransferGate;\nglobalThis.__beginPortableTransfer = handlePortableTransferBeginMessage;\nglobalThis.__transferState = () => ({ pending: portableTransferPending, committing: portableTransferCommitting, inFlight: portableTransferGatedRequestCount });`, context);
  return { types: Array.from(context.__gateTypes), gate: context.__gate, begin: context.__beginPortableTransfer, state: context.__transferState, context };
}

async function dispatchThroughGate(message, getActivePortableTransfer) {
  const runtime = loadGateRuntime();
  runtime.context.getWorkbenchDb = () => ({ getActivePortableTransfer });
  let coreProductionCalls = 0;
  let responseResolve;
  let responseReject;
  const responsePromise = new Promise((resolve, reject) => {
    responseResolve = resolve;
    responseReject = reject;
  });
  const timeout = setTimeout(() => responseReject(new Error("background route did not respond")), 500);
  try {
    const returned = runtime.gate(message, {}, responseResolve, (_message, _sender, sendResponse) => {
      coreProductionCalls += 1;
      sendResponse({ accepted: true });
      return true;
    });
    const response = await responsePromise;
    return { response, returned, coreProductionCalls };
  } finally {
    clearTimeout(timeout);
  }
}

function activeTransferReader(status) {
  let reads = 0;
  return {
    get reads() { return reads; },
    increment() { reads += 1; },
    async read() {
      reads += 1;
      return { transferId: "transfer-one", status };
    }
  };
}

test("the registered router gates exactly Core mutations, task submissions, and task write-backs", () => {
  const { types } = loadGateRuntime();
  assert.deepEqual(types, expectedGuardedMessageTypes);
  assert.match(backgroundSource, /chrome\.runtime\.onMessage\.addListener\(\(raw, sender, sendResponse\) => \{/);
  assert.match(backgroundSource, /raw\?\.type === "WORKBENCH_PORTABLE_TRANSFER_BEGIN"[\s\S]*?handleCanvasBackgroundMessage\(raw, sender, sendResponse\)/);
  assert.match(backgroundSource, /return dispatchBackgroundMessageWithPortableTransferGate\(raw, sender, sendResponse, handleCanvasBackgroundMessage\);/);
  assert.match(backgroundSource, /operation === "beginPortableTransfer"[\s\S]*?E_TRANSFER_BEGIN_REQUIRED/);
});

test("every guarded route is rejected before dispatch during in-progress and blocked transfers", async (t) => {
  for (const messageType of expectedGuardedMessageTypes) {
    for (const status of ["in_progress", "blocked"]) {
      await t.test(`${messageType} is rejected for ${status}`, async () => {
        const journal = activeTransferReader(status);
        const message = messageType === "WORKBENCH_CREATE_BATCH_PROJECT"
          ? {
            type: messageType,
            payload: {
              favoriteAssets: [{ favoriteId: "favorite-stable", sha256: "a".repeat(64), assetId: "asset-new", nodeId: "image-new", title: "收藏参考" }]
            }
          }
          : { type: messageType };
        const { response, returned, coreProductionCalls } = await dispatchThroughGate(
          message,
          journal.read.bind(journal)
        );
        assert.equal(returned, true);
        assert.equal(response.accepted, false);
        assert.equal(response.ok, false);
        assert.equal(response.code, "E_TRANSFER_ACTIVE");
        assert.match(response.error, /便携数据转移进行中/);
        assert.equal(coreProductionCalls, 0);
        assert.equal(journal.reads, 1);
      });
    }
  }
});

test("every guarded route is released after complete and abandoned journal records", async (t) => {
  for (const messageType of expectedGuardedMessageTypes) {
    for (const status of ["complete", "abandoned"]) {
      await t.test(`${messageType} proceeds after ${status}`, async () => {
        const journal = activeTransferReader(status);
        const { response, returned, coreProductionCalls } = await dispatchThroughGate({ type: messageType }, async () => {
          journal.increment();
          return null;
        });
        assert.equal(returned, true);
        assert.deepEqual(response, { accepted: true });
        assert.equal(coreProductionCalls, 1);
        assert.equal(journal.reads, 1);
      });
    }
  }
});

test("a journal read failure or conflict fails closed before production", async (t) => {
  for (const [label, error] of [
    ["read failure", new Error("IndexedDB read failed")],
    ["conflicting active journals", new Error("备份恢复记录冲突，工作台写入保持暂停。")]
  ]) {
    await t.test(label, async () => {
      let reads = 0;
      const { response, returned, coreProductionCalls } = await dispatchThroughGate(
        { type: "RUN_TASK" },
        async () => {
          reads += 1;
          throw error;
        }
      );
      assert.equal(returned, true);
      assert.equal(response.accepted, false);
      assert.equal(response.ok, false);
      assert.equal(response.code, "E_TRANSFER_STATE_UNAVAILABLE");
      assert.match(response.error, /状态无法读取/);
      assert.equal(coreProductionCalls, 0);
      assert.equal(reads, 1);
    });
  }
});

test("read-only and workbench database messages bypass the Core transfer gate", async (t) => {
  const allowedMessages = [
    { type: "WORKBENCH_DB_READ" },
    { type: "WORKBENCH_TASK_RUN_QUERY" },
    { type: "WORKBENCH_ASSET_READ" },
    { type: "GET_QUEUE_SNAPSHOT" },
    { type: "GET_DIAGNOSTICS" },
    { type: "WORKBENCH_STUDIO_DB", operation: "getActivePortableTransfer" },
    { type: "WORKBENCH_STUDIO_DB", operation: "writePortableStore" }
  ];
  for (const message of allowedMessages) {
    await t.test(`${message.type}${message.operation ? `:${message.operation}` : ""}`, async () => {
      let reads = 0;
      const { response, returned, coreProductionCalls } = await dispatchThroughGate(message, async () => {
        reads += 1;
        return { transferId: "transfer-one", status: "in_progress" };
      });
      assert.equal(returned, true);
      assert.deepEqual(response, { accepted: true });
      assert.equal(coreProductionCalls, 1);
      assert.equal(reads, 0);
    });
  }
});

test("an unexpected journal result is treated as active", async () => {
  let reads = 0;
  const { response, returned, coreProductionCalls } = await dispatchThroughGate(
    { type: "RUN_TASK" },
    async () => {
      reads += 1;
      return undefined;
    }
  );
  assert.equal(returned, true);
  assert.equal(response.accepted, false);
  assert.equal(response.code, "E_TRANSFER_ACTIVE");
  assert.equal(coreProductionCalls, 0);
  assert.equal(reads, 1);
});

test("the dedicated begin request is trusted, waits for producers, checks queue state, and persists before releasing", async () => {
  const runtime = loadGateRuntime();
  const events = [];
  runtime.context.isTrustedWorkbenchDbReader = (sender) => sender?.trusted === true;
  runtime.context.schedulerReady = Promise.resolve();
  runtime.context.queue = { waiting: [], running: [] };
  runtime.context.updateScheduler = async (operation) => operation();
  runtime.context.getWorkbenchDb = () => ({
    async beginPortableTransfer(transfer, options) {
      events.push("journal");
      assert.equal(options.requireEmptyTarget, true);
      return transfer;
    }
  });
  const transfer = { transferId: "transfer-one", status: "in_progress" };
  let response;
  await runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer, requireEmptyTarget: true }, { trusted: true }, (value) => { response = value; });
  assert.deepEqual(JSON.parse(JSON.stringify(response)), { accepted: true, result: transfer });
  assert.deepEqual(events, ["journal"]);
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.state())), { pending: false, committing: false, inFlight: 0 });
});

test("the dedicated begin request rejects an empty queue while an automatic retry is pending", async () => {
  const runtime = loadGateRuntime();
  let journalWrites = 0;
  runtime.context.isTrustedWorkbenchDbReader = (sender) => sender?.trusted === true;
  runtime.context.schedulerReady = Promise.resolve();
  runtime.context.queue = { waiting: [], running: [] };
  runtime.context.retryStates = new Map([[
    JSON.stringify(["project-1", "task-1"]),
    { pending: true, retryAt: Date.now() + 30_000, retryCount: 1 }
  ]]);
  runtime.context.updateScheduler = async (operation) => operation();
  runtime.context.getWorkbenchDb = () => ({
    async beginPortableTransfer(transfer) {
      journalWrites += 1;
      return transfer;
    }
  });
  let response;
  await runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer: { transferId: "retry-busy" } }, { trusted: true }, (value) => { response = value; });

  assert.equal(response.accepted, false);
  assert.equal(response.code, "E_TRANSFER_BUSY");
  assert.match(response.error, /自动重试/);
  assert.equal(journalWrites, 0);
  assert.equal(runtime.context.retryStates.get(JSON.stringify(["project-1", "task-1"])).pending, true);
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.state())), { pending: false, committing: false, inFlight: 0 });
});

test("export begin defaults requireEmptyTarget to false", async () => {
  const runtime = loadGateRuntime();
  runtime.context.isTrustedWorkbenchDbReader = (sender) => sender?.trusted === true;
  runtime.context.schedulerReady = Promise.resolve();
  runtime.context.queue = { waiting: [], running: [] };
  runtime.context.updateScheduler = async (operation) => operation();
  let requireEmptyTarget;
  runtime.context.getWorkbenchDb = () => ({
    async beginPortableTransfer(transfer, options) {
      requireEmptyTarget = options.requireEmptyTarget;
      return transfer;
    }
  });
  let response;
  await runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer: { transferId: "transfer-export" } }, { trusted: true }, (value) => { response = value; });
  assert.equal(response.accepted, true);
  assert.equal(requireEmptyTarget, false);
});

test("the dedicated begin request rejects an untrusted sender without setting pending", async () => {
  const runtime = loadGateRuntime();
  let journalWrites = 0;
  runtime.context.isTrustedWorkbenchDbReader = () => false;
  runtime.context.getWorkbenchDb = () => ({ beginPortableTransfer: async () => { journalWrites += 1; } });
  let response;
  await runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer: { transferId: "transfer-one" } }, { trusted: false }, (value) => { response = value; });
  assert.equal(response.accepted, false);
  assert.equal(response.code, "E_UNTRUSTED_SENDER");
  assert.equal(journalWrites, 0);
  assert.equal(runtime.state().pending, false);
});

test("a busy queue or a failed queue/journal check clears begin-pending without creating a journal", async (t) => {
  for (const scenario of ["busy", "queue error", "journal error"]) {
    await t.test(scenario, async () => {
      const runtime = loadGateRuntime();
      let journalWrites = 0;
      runtime.context.isTrustedWorkbenchDbReader = (sender) => sender?.trusted === true;
      runtime.context.schedulerReady = Promise.resolve();
      runtime.context.queue = { waiting: scenario === "busy" ? ["task-1"] : [], running: [] };
      runtime.context.updateScheduler = async (operation) => {
        if (scenario === "queue error") throw new Error("queue unavailable");
        return operation();
      };
      runtime.context.getWorkbenchDb = () => ({
        async beginPortableTransfer(transfer) {
          journalWrites += 1;
          if (scenario === "journal error") throw new Error("IndexedDB write failed");
          return transfer;
        }
      });
      let response;
      await runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer: { transferId: "transfer-one" } }, { trusted: true }, (value) => { response = value; });
      assert.equal(response.accepted, false);
      assert.equal(response.code, scenario === "busy" ? "E_TRANSFER_BUSY" : "E_TRANSFER_BEGIN_FAILED");
      assert.equal(journalWrites, scenario === "journal error" ? 1 : 0);
      assert.deepEqual(JSON.parse(JSON.stringify(runtime.state())), { pending: false, committing: false, inFlight: 0 });
    });
  }
});

test("an already-admitted Core write drains before the begin request writes the journal", async () => {
  const runtime = loadGateRuntime();
  const events = [];
  let finishJournalRead;
  let journalReadStartedResolve;
  const journalReadStarted = new Promise((resolve) => { journalReadStartedResolve = resolve; });
  const journalRead = new Promise((resolve) => { finishJournalRead = resolve; });
  runtime.context.isTrustedWorkbenchDbReader = (sender) => sender?.trusted === true;
  runtime.context.schedulerReady = Promise.resolve();
  runtime.context.queue = { waiting: [], running: [] };
  runtime.context.updateScheduler = async (operation) => operation();
  runtime.context.getWorkbenchDb = () => ({
    getActivePortableTransfer() {
      events.push("journal-read");
      journalReadStartedResolve();
      return journalRead;
    },
    async beginPortableTransfer(transfer) {
      events.push("journal-begin");
      return transfer;
    }
  });
  let producerResponse;
  const producer = new Promise((resolve) => { producerResponse = resolve; });
  runtime.gate({ type: "LINK_BATCH_IMAGES" }, {}, producerResponse, (_message, _sender, sendResponse) => {
    events.push("core-write");
    sendResponse({ accepted: true });
    return true;
  });
  await journalReadStarted;
  let beginResponse;
  const begin = runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer: { transferId: "transfer-one" } }, { trusted: true }, (value) => { beginResponse = value; });
  assert.equal(runtime.state().pending, true);
  assert.equal(runtime.state().inFlight, 1);
  finishJournalRead(null);
  await producer;
  await begin;
  assert.equal(beginResponse.accepted, true);
  assert.ok(events.indexOf("core-write") < events.indexOf("journal-begin"));
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.state())), { pending: false, committing: false, inFlight: 0 });
});

test("pending rejects new producers but lets already-running reports and cancellation routes drain", async () => {
  const runtime = loadGateRuntime();
  const events = [];
  let finishJournalRead;
  let journalReadStartedResolve;
  let firstRead = true;
  const journalReadStarted = new Promise((resolve) => { journalReadStartedResolve = resolve; });
  const journalRead = new Promise((resolve) => { finishJournalRead = resolve; });
  runtime.context.isTrustedWorkbenchDbReader = (sender) => sender?.trusted === true;
  runtime.context.schedulerReady = Promise.resolve();
  runtime.context.queue = { waiting: [], running: [] };
  runtime.context.updateScheduler = async (operation) => operation();
  runtime.context.getWorkbenchDb = () => ({
    getActivePortableTransfer() {
      if (firstRead) {
        firstRead = false;
        journalReadStartedResolve();
        return journalRead;
      }
      return Promise.resolve(null);
    },
    async beginPortableTransfer(transfer) {
      events.push("journal-begin");
      return transfer;
    }
  });
  const invoke = (type) => new Promise((resolve) => {
    runtime.gate({ type }, {}, resolve, (_message, _sender, sendResponse) => {
      events.push(`core-write:${type}`);
      sendResponse({ accepted: true });
      return true;
    });
  });

  const alreadyAdmittedWrite = invoke("LINK_BATCH_IMAGES");
  await journalReadStarted;
  let beginResponse;
  const begin = runtime.begin({ type: "WORKBENCH_PORTABLE_TRANSFER_BEGIN", transfer: { transferId: "transfer-one" } }, { trusted: true }, (value) => { beginResponse = value; });
  assert.equal(runtime.state().pending, true);

  const rejectedProducer = await invoke("RUN_TASK");
  assert.equal(rejectedProducer.accepted, false);
  assert.equal(rejectedProducer.code, "E_TRANSFER_ACTIVE");
  for (const type of ["TASK_STATUS", "TASK_RESULT", "TASK_ERROR", "CANCEL_TASK", "CANCEL_ACTIVE_TASKS", "RESET_QUEUE", "STOP_SEQUENTIAL_BATCH"]) {
    assert.deepEqual(await invoke(type), { accepted: true });
  }

  finishJournalRead(null);
  await alreadyAdmittedWrite;
  await begin;
  assert.equal(beginResponse.accepted, true);
  assert.equal(events.filter((event) => event === "core-write:RUN_TASK").length, 0);
  assert.ok(events.indexOf("journal-begin") > events.lastIndexOf("core-write:TASK_ERROR"));
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.state())), { pending: false, committing: false, inFlight: 0 });
});
