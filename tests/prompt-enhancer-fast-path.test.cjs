const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const contentScriptPath = path.join(
  __dirname,
  "..",
  "renderer",
  "canvas",
  "contentScript.js",
);
const source = fs.readFileSync(contentScriptPath, "utf8");
const enhancerSource = source.slice(
  source.indexOf("  async function enhancePromptInPage("),
  source.indexOf("\n\n  const PROMPT_ENHANCER_CONTENT_VERSION", source.indexOf("  async function enhancePromptInPage(")),
);

test("prompt enhancement waits for the send control after text appears", async () => {
  assert.ok(enhancerSource.startsWith("  async function enhancePromptInPage("));

  let sendButtonChecks = 0;
  let sendCalls = 0;
  let sentWithEnabledButton = false;
  const composer = { isConnected: true, value: "" };
  const context = {
    // vm 沙箱里没有宿主定时器，函数体内的发送前冷却与重试等待需要它。
    setTimeout,
    promptEnhancerInFlight: false,
    globalThis: null,
    // 发送前的冷却窗与重试次数由函数外部定义，这里用小值保证测试跑得快。
    PROMPT_ENHANCE_PRE_SEND_DELAY_MS: 5,
    PROMPT_ENHANCE_RETRY_DELAY_MS: 5,
    PROMPT_ENHANCE_MAX_ATTEMPTS: 3,
    jsbDiagWrite: () => {},
    buildPromptEnhancementInstruction: () => "enhancement instruction",
    waitForReadyPage: async () => ({ composer }),
    findComposer: () => composer,
    document: { querySelector: () => null },
    stopSelector: "[data-stop]",
    normalizeTurnText: (text) => String(text || "").replace(/\s+/g, " ").trim(),
    composerText: (element) => element.value,
    userTurns: () => [],
    assistantTurns: () => [],
    conversationTurnCount: () => 0,
    setComposerText: (element, text) => { element.value = text; },
    findSendButton: () => {
      const disabled = sendButtonChecks++ < 2;
      return { disabled, getAttribute: () => null };
    },
    waitUntil: async (check, timeoutMs, failure) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      throw failure;
    },
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) {
        super(message);
        this.reason = reason;
      }
    },
    sendComposer: async () => {
      sendCalls += 1;
      sentWithEnabledButton = sendButtonChecks >= 3;
    },
    waitForCompletion: async () => {},
    extractResultsAfter: () => ({ responseText: "enhanced prompt", images: [] }),
    __jsbPromptEnhancerPolicy: {
      cleanEnhancedPrompt: (text) => text,
      isEnhancementFailureText: () => false,
      isUnusableEnhancementResult: () => false,
    },
  };
  context.globalThis = context;

  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, {
    filename: contentScriptPath,
  });
  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test");

  assert.equal(result.ok, true);
  assert.equal(sendCalls, 1);
  assert.equal(sentWithEnabledButton, true);
});

/**
 * 站点在首次发送时返回「验证失败，请刷新页面后重试」是暂时性的
 * （用户手动点网页上的「重试」按钮就能成功），因此程序应自动重发而不是直接报错。
 */
function makeEnhancerContext(overrides = {}) {
  const state = { sendCalls: 0, attempts: [], uploads: [] };
  const composer = { isConnected: true, value: "" };
  const replies = overrides.replies || ["enhanced prompt"];
  const context = {
    // vm 沙箱里没有宿主定时器，函数体内的发送前冷却与重试等待需要它。
    setTimeout,
    promptEnhancerInFlight: false,
    globalThis: null,
    PROMPT_ENHANCE_PRE_SEND_DELAY_MS: 5,
    PROMPT_ENHANCE_RETRY_DELAY_MS: 5,
    PROMPT_ENHANCE_MAX_ATTEMPTS: 3,
    jsbDiagWrite: () => {},
    buildPromptEnhancementInstruction: () => "enhancement instruction",
    waitForReadyPage: async () => ({ composer, fileInput: { tagName: "INPUT" } }),
    findComposer: () => composer,
    // 参考图上传桩：记录每次上传的张数
    uploadImages: async (_fileInput, images) => { state.uploads.push(images.length); },
    assertExpectedConversation: () => true,
    document: { querySelector: () => null },
    stopSelector: "[data-stop]",
    normalizeTurnText: (text) => String(text || "").replace(/\s+/g, " ").trim(),
    composerText: (element) => element.value,
    // 每次尝试都会重新采集基线：失败留下的错误提示也算一轮回复，
    // 这里让 assistantTurns 随尝试次数增长，模拟「错误条已进入对话流」。
    userTurns: () => [],
    assistantTurns: () => new Array(state.sendCalls).fill({}),
    conversationTurnCount: () => state.sendCalls,
    setComposerText: (element, text) => { element.value = text; },
    findSendButton: () => ({ disabled: false, getAttribute: () => null }),
    waitUntil: async (check) => { check(); },
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) {
        super(message);
        this.reason = reason;
      }
    },
    sendComposer: async () => {
      state.sendCalls += 1;
      state.attempts.push(state.sendCalls);
    },
    waitForCompletion: async () => {},
    extractResultsAfter: () => ({ responseText: replies[Math.min(state.sendCalls - 1, replies.length - 1)] }),
    __jsbPromptEnhancerPolicy: {
      cleanEnhancedPrompt: (text) => text,
      isEnhancementFailureText: (text) => /验证失败|请刷新页面后重试/.test(String(text || "")),
      isUnusableEnhancementResult: (text) => /^(收到|好嘞|好的|ok|okay|done|完成|明白|了解|没问题|got it|sure)[\s!！.。~～,，]*$/i.test(String(text || "").trim()) || String(text || "").trim().length < 6,
    },
  };
  context.globalThis = context;
  return { context, state, options: { images: overrides.images || [] } };
}

const TWO_IMAGES = [
  { name: "图片1.png", mimeType: "image/png", base64: "AAAA" },
  { name: "图片2.png", mimeType: "image/png", base64: "BBBB" }
];

test("plain enhancement uploads no reference images", async () => {
  const { context, state, options } = makeEnhancerContext({ replies: ["enhanced prompt"], images: [] });
  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, { filename: contentScriptPath });

  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test", options);

  assert.equal(result.ok, true);
  assert.deepEqual(state.uploads, [], "提示词增强必须保持纯文本，不上传任何图片");
  assert.equal(state.sendCalls, 1);
});

test("send-with-images enhancement uploads every reference image", async () => {
  const { context, state, options } = makeEnhancerContext({ replies: ["enhanced prompt"], images: TWO_IMAGES });
  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, { filename: contentScriptPath });

  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test", options);

  assert.equal(result.ok, true);
  assert.deepEqual(state.uploads, [2], "带参考图发送应在发送前上传全部参考图");
  assert.equal(state.sendCalls, 1);
});

test("send-with-images does not retry when the model returns an unusable reply", async () => {
  // 图片附件已随首次发送发出，重试无法可靠恢复，因此带图增强失败即报错。
  const { context, state, options } = makeEnhancerContext({ replies: ["收到~"], images: TWO_IMAGES });
  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, { filename: contentScriptPath });

  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test", options);

  assert.equal(result.ok, false);
  assert.equal(result.code, "prompt_enhance_invalid_result");
  assert.equal(state.sendCalls, 1, "带图增强不做自动重试");
});

test("prompt enhancement treats an unusable acknowledgement reply as failure and retries", async () => {
  // 模型无视改写要求、只回「收到~」并直接生图 —— 这类回复不能当成增强结果。
  const { context, state } = makeEnhancerContext({
    replies: ["收到~"],
  });

  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, {
    filename: contentScriptPath,
  });
  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test");

  assert.equal(result.ok, false);
  assert.equal(result.code, "prompt_enhance_invalid_result");
  assert.match(result.error, /收到/);
  assert.equal(state.sendCalls, 3, "无图增强对无效结果同样自动重试");
});

test("prompt enhancement retries automatically when the site reports verification failure", async () => {
  // 第一次返回站点的验证失败提示，第二次返回正常结果。
  const { context, state } = makeEnhancerContext({
    replies: ["验证失败，请刷新页面后重试", "enhanced prompt"],
  });

  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, {
    filename: contentScriptPath,
  });
  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test");

  assert.equal(result.ok, true, "第二次尝试应成功，不应把错误抛给用户");
  assert.equal(result.text, "enhanced prompt");
  assert.equal(state.sendCalls, 2, "首次失败后应自动重发一次");
});

test("prompt enhancement gives up after the configured attempts and reports the error", async () => {
  // 三次都是验证失败，最终应把错误返回给调用方。
  const { context, state } = makeEnhancerContext({
    replies: ["验证失败，请刷新页面后重试"],
  });

  const enhancePromptInPage = vm.runInNewContext(`(${enhancerSource})`, context, {
    filename: contentScriptPath,
  });
  const result = await enhancePromptInPage("draft", "https://www.chatopens.ai/c/test");

  assert.equal(result.ok, false);
  assert.equal(result.code, "prompt_enhance_verification_failed");
  assert.equal(state.sendCalls, 3, "首次 + 2 次重试后应停止");
});
