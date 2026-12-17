const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const contentScriptPath = path.resolve(__dirname, "../renderer/canvas/contentScript.js");

function extractFunction(source, marker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `${marker} should exist in contentScript.js`);
  const openingBrace = source.indexOf("{", start);
  let depth = 0;
  let mode = "code";
  let escaped = false;

  for (let index = openingBrace; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];

    if (mode === "line-comment") {
      if (character === "\n") mode = "code";
      continue;
    }
    if (mode === "block-comment") {
      if (character === "*" && next === "/") {
        mode = "code";
        index += 1;
      }
      continue;
    }
    if (mode === "single" || mode === "double" || mode === "template") {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if ((mode === "single" && character === "'")
        || (mode === "double" && character === '"')
        || (mode === "template" && character === "`")) {
        mode = "code";
      }
      continue;
    }

    if (character === "/" && next === "/") {
      mode = "line-comment";
      index += 1;
    } else if (character === "/" && next === "*") {
      mode = "block-comment";
      index += 1;
    } else if (character === "'") {
      mode = "single";
    } else if (character === '"') {
      mode = "double";
    } else if (character === "`") {
      mode = "template";
    } else if (character === "{") {
      depth += 1;
    } else if (character === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }

  assert.fail(`${marker} should have a balanced function body`);
}

function createRuntime(options = {}) {
  const state = {
    composer: {
      isConnected: true,
      textContent: options.initialDraft || "",
      innerText: options.initialDraft || ""
    },
    attachments: options.initialAttachments || 0,
    delivered: 0,
    uploading: Boolean(options.initialUploading),
    uploadCalls: 0,
    promptWrites: 0,
    sends: 0,
    events: []
  };

  class AdapterError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  const source = fs.readFileSync(contentScriptPath, "utf8");
  const submitTaskSource = extractFunction(source, "async function submitTask(input) {");
  const submitTask = vm.runInNewContext(`(${submitTaskSource})`, {
    AdapterError,
    CURRENT_PROVIDER: "chatopens",
    __jsbAiProviderPolicy: {
      hasTaskContent: (prompt, imageCount) => Boolean((prompt || "").trim() || imageCount > 0)
    },
    __jsbChatOpensPolicy: { requiresEnabledSend: () => false },
    normalizeTurnText: (text) => text.replace(/\s+/g, " ").trim(),
    location: { href: "https://chatopens.ai/chat/1" },
    document: { querySelector: () => null },
    stopSelector: "stop",
    activeDeliveries: new Map(),
    chrome: {runtime: {sendMessage: async () => ({accepted:true})}},
    deliveryPolicy: { expectsImage: () => false, sourceKey: (value) => value },
    jsbDiagWrite: () => {},
    jsbDiagSnapshot: () => ({}),
    waitForReadyPage: async () => ({ composer: state.composer, fileInput: null }),
    userTurns: () => [],
    assistantTurns: () => [],
    turnIdentity: () => "turn-id",
    conversationTurnCount: () => 0,
    assertExpectedConversation: () => {},
    ensureChatOpensWorkMode: async () => {},
    createUploadDeliveryLedger: () => ({ deliveredCount: () => state.delivered }),
    uploadImages: async (_fileInput, images, ledger) => {
      state.uploadCalls += 1;
      if (!images.length) return;
      state.attachments = options.attachmentsAfterUpload ?? images.length;
      state.delivered = options.deliveredAfterUpload ?? images.length;
      state.uploading = Boolean(options.uploadingAfterUpload);
      void ledger;
    },
    captureGeneratedImageCandidateUrls: () => [],
    findComposer: () => state.composer,
    composerText: (composer) => composer?.textContent || "",
    setComposerText: (composer, text) => {
      state.promptWrites += 1;
      if (!options.failPromptWrite) {
        composer.textContent = text;
        composer.innerText = text;
      }
    },
    countComposerAttachments: () => state.attachments,
    composerIsUploading: () => state.uploading,
    findSendButton: () => ({ disabled: false, getAttribute: () => null }),
    waitUntil: async (check, _timeout, failure) => {
      if (!check()) throw failure;
    },
    sendComposer: async () => {
      state.sends += 1;
      state.events.push("send-confirmed");
      return { confirmed: true };
    },
    resultBoundary: () => null,
    providerIdForUrl: () => "chatopens",
    report: async (payload) => { state.events.push(payload.type); },
    createCompletionConversationCheck: () => () => true,
    waitForCompletion: async () => ({ images: [] }),
    setTimeout: (cb,ms) => { options.beforeClick?.(state); cb(); },
    Date
  });

  return { submitTask, state };
}

function task(images = []) {
  return {
    prompt: "Draw a quiet blue garden",
    images,
    taskId: "task-1",
    runId: "run-1",
    deliveryId: "delivery-1",
    expectedConversationUrl: "https://chatopens.ai/chat/1"
  };
}

test("ordinary ChatOpens leaves an unrelated draft untouched and requires manual action", async () => {
  const { submitTask, state } = createRuntime({ initialDraft: "Keep my notes here" });

  await assert.rejects(submitTask(task([{}])), (error) => error.code === "manual_action_required");

  assert.equal(state.composer.textContent, "Keep my notes here");
  assert.equal(state.uploadCalls, 0);
  assert.equal(state.promptWrites, 0);
  assert.equal(state.sends, 0);
});

test("ordinary ChatOpens refuses to use a pre-existing attachment", async () => {
  const { submitTask, state } = createRuntime({
    initialDraft: "Draw a quiet blue garden",
    initialAttachments: 1
  });

  await assert.rejects(submitTask(task([{}])), (error) => error.code === "manual_action_required");

  assert.equal(state.uploadCalls, 0);
  assert.equal(state.sends, 0);
});

test("ordinary ChatOpens does not send when the prompt update fails", async () => {
  const { submitTask, state } = createRuntime({ failPromptWrite: true });

  await assert.rejects(submitTask(task()), (error) => error.code === "composer_not_ready");

  assert.equal(state.sends, 0);
});

test("ordinary ChatOpens does not send when an uploaded attachment is missing", async () => {
  const { submitTask, state } = createRuntime({ attachmentsAfterUpload: 3 });

  await assert.rejects(submitTask(task([{}, {}, {}, {}])), (error) => error.code === "upload_failed");

  assert.equal(state.sends, 0);
});

test("ordinary ChatOpens does not send when an extra attachment is present", async () => {
  const { submitTask, state } = createRuntime({ attachmentsAfterUpload: 5 });

  await assert.rejects(submitTask(task([{}, {}, {}, {}])), (error) => error.code === "manual_action_required");

  assert.equal(state.sends, 0);
});

test("ordinary ChatOpens requires the upload ledger to confirm all requested attachments", async () => {
  const { submitTask, state } = createRuntime({ deliveredAfterUpload: 3 });

  await assert.rejects(submitTask(task([{}, {}, {}, {}])), (error) => error.code === "upload_failed");

  assert.equal(state.sends, 0);
});

test("ordinary ChatOpens sends four completed attachments once before reporting generation", async () => {
  const { submitTask, state } = createRuntime();

  await submitTask(task([{}, {}, {}, {}]));

  assert.equal(state.attachments, 4);
  assert.equal(state.delivered, 4);
  assert.equal(state.sends, 1);
  assert.ok(state.events.indexOf("send-confirmed") < state.events.indexOf("TASK_MONITOR_STARTED"));
});

for (const profile of ['chatopens','geminiMirror','chatopensWork']) {
  test(profile + ' stops when a late attachment appears during the settle interval',async()=>{
    const {submitTask,state} = createRuntime({beforeClick: s=>s.attachments++});
    await assert.rejects(submitTask({...task([{}]),uiAdapterProfile:profile}), {code:'manual_action_required'});
    assert.equal(state.sends,0);
  });
  test(profile + ' stops on draft replacement immediately before send',async()=>{
    const {submitTask,state} = createRuntime({beforeClick: s=>s.composer.textContent='new draft'});
    await assert.rejects(submitTask({...task([{}]),uiAdapterProfile:profile}), {code:'manual_action_required'});
    assert.equal(state.sends,0);
    assert.equal(state.composer.textContent,'new draft');
  });
  test(profile + ' accepts a complete batch once', async()=>{
    const {submitTask,state}=createRuntime();
    await submitTask({...task([{},{}]),uiAdapterProfile:profile});
    assert.equal(state.sends,1);
  });
}

test("strict transfer accepts restored text matching this task without writing it twice", async () => {
  const input = {...task([{}, {}, {}]), projectId:"project", transfer:true};
  const {submitTask,state}=createRuntime({initialDraft:input.prompt});
  await submitTask(input);
  assert.equal(state.promptWrites,0);
  assert.equal(state.delivered,3);
  assert.equal(state.sends,1);
});

test("strict transfer refuses old files even with a matching prompt", async () => {
  const input = {...task([{}, {}, {}]), projectId:"project", transfer:true};
  const {submitTask,state}=createRuntime({initialDraft:input.prompt,initialAttachments:1});
  await assert.rejects(submitTask(input), {code:"manual_action_required"});
  assert.equal(state.uploadCalls,0);
  assert.equal(state.sends,0);
});

test("strict transfer does not send a prompt after losing a reference", async () => {
  const {submitTask,state}=createRuntime({beforeClick: current=>current.attachments--});
  await assert.rejects(submitTask({...task([{}, {}, {}]),projectId:"project", transfer:true}),{code:"manual_action_required"});
  assert.equal(state.sends,0);
});
