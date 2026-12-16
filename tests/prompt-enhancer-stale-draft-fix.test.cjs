const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const contentScriptPath = path.join(root, "renderer", "canvas", "contentScript.js");
const backgroundPath = path.join(root, "renderer", "canvas", "background.js");
const contentSource = fs.readFileSync(contentScriptPath, "utf8");
const backgroundSource = fs.readFileSync(backgroundPath, "utf8");

function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test("setComposerText uses execCommand('delete') and deleteContentBackward when clearing contenteditable", () => {
  const fnSource = extractBetween(
    contentSource,
    "  function isStalePromptEnhancerDraft(",
    "\n  function imageElementSources(",
  );

  const calls = [];
  const events = [];
  class FakeInputEvent {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init || {});
    }
  }
  class FakeEvent {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init || {});
    }
  }
  const composer = {
    textContent: "old text",
    focus() { calls.push(["focus"]); },
    dispatchEvent(evt) { events.push(evt); },
  };
  const ctx = {
    CURRENT_PROVIDER: "chatopens",
    HTMLTextAreaElement: function HTMLTextAreaElement() {},
    HTMLInputElement: function HTMLInputElement() {},
    InputEvent: FakeInputEvent,
    Event: FakeEvent,
    normalizeTurnText: (t) => String(t || "").replace(/\s+/g, " ").trim(),
    composerText: (el) => el.textContent,
    selectComposerContents: () => { calls.push(["selectAll"]); },
    document: {
      execCommand(cmd, showUi, arg) {
        calls.push(["execCommand", cmd, showUi, arg]);
        if (cmd === "delete") composer.textContent = "";
        return true;
      },
    },
  };

  vm.runInNewContext(
    `${fnSource}\nglobalThis.__exported = { isStalePromptEnhancerDraft, setComposerText };`,
    (() => { ctx.globalThis = ctx; return ctx; })(),
    { filename: contentScriptPath },
  );

  const { isStalePromptEnhancerDraft, setComposerText } = ctx.__exported;
  assert.equal(isStalePromptEnhancerDraft("你是专业的 AI 生图提示词编辑器。xxx\n--- 待改写原始提示词开始 ---\nabc"), true);
  assert.equal(isStalePromptEnhancerDraft("用户自己写的普通草稿"), false);

  setComposerText(composer, "");
  assert.deepEqual(calls, [
    ["focus"],
    ["selectAll"],
    ["execCommand", "delete", false, undefined],
  ]);
  assert.equal(composer.textContent, "");
  assert.equal(events[0].type, "beforeinput");
  assert.equal(events[0].inputType, "deleteContentBackward");
  assert.equal(events[1].type, "input");
  assert.equal(events[1].inputType, "deleteContentBackward");
  assert.equal(events[2].type, "change");
});

test("enhancePromptInPage auto-clears stale enhancer draft, protects user drafts, and aborts on cancel", async () => {
  const enhancerSource = extractBetween(
    contentSource,
    "  async function enhancePromptInPage(",
    "\n\n  const PROMPT_ENHANCER_CONTENT_VERSION",
  );

  function runWithDraft(initialDraft, cancelRequestId = "") {
    let sendCalls = 0;
    const composer = { isConnected: true, value: initialDraft };
    const ctx = {
      setTimeout,
      promptEnhancerInFlight: false,
      promptEnhancerCancelledRequestId: cancelRequestId,
      PROMPT_ENHANCE_PRE_SEND_DELAY_MS: 5,
      PROMPT_ENHANCE_RETRY_DELAY_MS: 5,
      PROMPT_ENHANCE_MAX_ATTEMPTS: 3,
      jsbDiagWrite: () => {},
      buildPromptEnhancementInstruction: () => "new instruction",
      waitForReadyPage: async () => ({ composer }),
      findComposer: () => composer,
      document: { querySelector: () => null },
      stopSelector: "[data-stop]",
      normalizeTurnText: (t) => String(t || "").replace(/\s+/g, " ").trim(),
      composerText: (el) => el.value,
      userTurns: () => [],
      assistantTurns: () => [],
      conversationTurnCount: () => 0,
      setComposerText: (el, text) => { el.value = text; },
      findSendButton: () => ({ disabled: false, getAttribute: () => null }),
      waitUntil: async (check) => { if (!check()) throw new Error("not ready"); },
      AdapterError: class AdapterError extends Error {
        constructor(reason, message) {
          super(message);
          this.reason = reason;
        }
      },
      sendComposer: async () => { sendCalls += 1; },
      waitForCompletion: async () => {},
      extractResultsAfter: () => ({ responseText: "optimized text", images: [] }),
      __jsbPromptEnhancerPolicy: {
        cleanEnhancedPrompt: (t) => t,
        isEnhancementFailureText: () => false,
        isUnusableEnhancementResult: () => false,
      },
    };
    ctx.globalThis = ctx;
    const fn = vm.runInNewContext(`(${enhancerSource})`, ctx, { filename: contentScriptPath });
    return fn("hello", "https://www.chatopens.ai/c/test", { requestId: "req-1" }).then((res) => ({
      ...res,
      sendCalls,
      finalComposer: composer.value,
    }));
  }

  const staleDraft = "你是专业的 AI 生图提示词编辑器。请把用户的原始提示词改写\n--- 待改写原始提示词开始 ---\n旧草稿";
  const healed = await runWithDraft(staleDraft);
  assert.equal(healed.ok, true);
  assert.equal(healed.sendCalls, 1);

  const userBlocked = await runWithDraft("我手写了一段还没有发送的草稿");
  assert.equal(userBlocked.ok, false);
  assert.equal(userBlocked.code, "prompt_enhance_draft_present");
  assert.equal(userBlocked.sendCalls, 0);

  const cancelled = await runWithDraft("", "req-1");
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.code, "prompt_enhance_cancelled");
  assert.equal(cancelled.sendCalls, 0);
});

test("submitTask auto-clears stale enhancer draft and background notifies page on cancel", () => {
  assert.match(
    contentSource,
    /isStalePromptEnhancerDraft\(existingPrompt\)[\s\S]*?setComposerText\(initialComposer,\s*""\)/,
  );
  assert.match(
    contentSource,
    /raw\.type === "CANCEL_PROMPT_ENHANCEMENT_IN_PAGE"/,
  );
  assert.match(backgroundSource, /let activePromptEnhancerTabId = null;/);
  assert.match(
    backgroundSource,
    /CANCEL_PROMPT_ENHANCEMENT[\s\S]*?CANCEL_PROMPT_ENHANCEMENT_IN_PAGE/,
  );
});
