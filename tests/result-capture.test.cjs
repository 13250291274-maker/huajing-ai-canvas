const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "renderer", "canvas");
const source = fs.readFileSync(path.join(root, "contentScript.js"), "utf8");
const providerContext = { URL, globalThis: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, "aiProviderPolicy.js"), "utf8"), providerContext);
const aiProviderPolicy = providerContext.globalThis.__jsbAiProviderPolicy;
const policyModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, "resultDeliveryPolicy.js"), "utf8"), {
  module: policyModule,
  URL
});
const deliveryPolicy = policyModule.exports;
const adapterPolicyContext = { URL };
adapterPolicyContext.globalThis = adapterPolicyContext;
vm.runInNewContext(fs.readFileSync(path.join(root, "policyUtils.js"), "utf8"), adapterPolicyContext);
vm.runInNewContext(fs.readFileSync(path.join(root, "chatopensAdapterPolicy.js"), "utf8"), adapterPolicyContext);
const chatOpensPolicy = adapterPolicyContext.__jsbChatOpensPolicy;
const resultCaptureSource = source.slice(
  source.indexOf("  function imageElementSources("),
  source.indexOf("  function decodeImage(")
);
const waitForCompletionSource = source.match(/  async function waitForCompletion\([\s\S]*?\n  \}/)?.[0];
assert.ok(waitForCompletionSource, "contentScript must define waitForCompletion");

function createWaitForCompletionContext(provider = "chatopens", isGenerating = false) {
  let now = 1000;
  const logs = [];
  const assistantTurn = { innerText: "Image generated" };
  const result = {
    images: ["blob:generated-image"],
    imageGroups: [["blob:generated-image"]],
    responseText: ""
  };
  const resultContext = { prompt: "private prompt", strictImageResult: true, taskId: "task-1", runId: "run-1", deliveryId: "delivery-1" };
  const context = {
    CURRENT_PROVIDER: provider,
    Date: { now: () => now },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback); return 1; },
    clearTimeout() {},
    __jsbAiProviderPolicy: aiProviderPolicy,
    __jsbChatOpensPolicy: chatOpensPolicy,
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    document: { querySelector: () => isGenerating ? {} : null },
    stopSelector: ".stop-button",
    assistantTurns: () => [assistantTurn],
    resultTurns: () => [assistantTurn],
    extractResultsAfter: () => result,
    normalizeTurnText: (value) => String(value || "").replace(/\s+/g, " ").trim(),
    isTemporaryRetryError: () => false,
    jsbDiagWrite: (...entry) => logs.push(entry),
    jsbDiagSnapshot: () => ({})
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${waitForCompletionSource}\nthis.waitForCompletion = waitForCompletion;`, context);
  return {
    context,
    result,
    resultContext,
    logs,
    elapsed: () => now - 1000
  };
}

class Element {
  constructor(tag, order, attrs = {}, children = [], text = "") {
    Object.assign(this, {
      tag,
      order,
      attrs,
      children,
      textContent: text,
      innerText: text,
      complete: true,
      naturalWidth: tag === "img" ? 1024 : 0,
      naturalHeight: tag === "img" ? 1024 : 0,
      width: tag === "img" ? 512 : 0,
      height: tag === "img" ? 512 : 0,
      src: attrs.src || "",
      currentSrc: attrs.src || ""
    });
    for (const child of children) child.parent = this;
  }

  getAttribute(name) { return this.attrs[name] ?? null; }
  querySelectorAll(selector) {
    const descendants = this.children.flatMap((child) => [child, ...child.querySelectorAll("*")]);
    if (selector === "*") return descendants;
    if (selector === "img") return descendants.filter((node) => node.tag === "img");
    if (selector === "a[href]") return descendants.filter((node) => node.tag === "a");
    return [];
  }
  querySelector() { return null; }
  closest(selector) {
    let current = this;
    while (current) {
      if (selector === "SHELL" && current.attrs.role) return current;
      if (selector === "USER" && current.attrs.role === "user") return current;
      if (selector === '[class~="group/user-message"]' && String(current.attrs.class || "").split(/\s+/).includes("group/user-message")) return current;
      current = current.parent;
    }
    return null;
  }
  getBoundingClientRect() { return { width: this.width, height: this.height }; }
  compareDocumentPosition(other) { return other.order > this.order ? 4 : other.order < this.order ? 2 : 0; }
  cloneNode() { return new Element(this.tag, this.order, this.attrs, [], this.textContent); }
}

function createCaptureContext(nodes, provider = "chatopens") {
  const recognizesChatGptUserTurn = aiProviderPolicy.selectorsForProvider(provider, "userTurn")
    .includes('[class~="group/user-message"]');
  const document = {
    querySelectorAll(selector) {
      return nodes.flatMap((node) => [node, ...node.querySelectorAll("*")])
        .filter((node) => selector === "img" ? node.tag === "img" : selector === "a[href]" ? node.tag === "a" : false);
    }
  };
  const context = {
    deliveryPolicy,
    document,
    location: { href: provider === "chatgpt" ? "https://chatgpt.com/c/test" : "https://www.chatopens.ai/c/test" },
    chatTurnShellSelector: "SHELL",
    userSelector: recognizesChatGptUserTurn ? '[class~="group/user-message"]' : "USER",
    assistantTurns: () => nodes.filter((node) => node.attrs.role === "assistant"),
    userTurns: () => nodes.filter((node) => node.attrs.role === "user"
      || recognizesChatGptUserTurn && String(node.attrs.class || "").split(/\s+/).includes("group/user-message")),
    roleForChatTurn: (node) => node.attrs.role,
    normalizeTurnText: (value) => String(value || "").replace(/\s+/g, " ").trim(),
    normalizeResultText: (value) => String(value || "").trim()
  };
  context.globalThis = context;
  vm.runInNewContext(resultCaptureSource, context, { filename: "contentScript.result-capture.js" });
  return context;
}

test("captures a generated image after the submitted turn when ChatOpens renders it outside the assistant wrapper", () => {
  const submittedTurn = new Element("section", 10, { role: "user", "data-message-id": "u1" }, [], "商业精修");
  const generatedImage = new Element("img", 20, { src: "blob:https://www.chatopens.ai/generated-image" });
  const context = createCaptureContext([submittedTurn, generatedImage]);

  const result = context.extractResultsAfter(0, new Set(), {
    prompt: "商业精修",
    submittedUserId: "u1",
    requiresImageResult: true
  });

  assert.equal(result.images.length, 1);
  assert.match(result.images[0], /^blob:/);
});

test("captures the ChatGPT generated-image preview after the exact latest user turn and excludes earlier images", () => {
  const earlierUserTurn = new Element("div", 10, { class: "group/user-message", "data-message-id": "u1" }, [], "A prior prompt");
  const earlierImage = new Element("img", 20, { src: "blob:https://chatgpt.com/old-result" });
  const latestUserTurn = new Element("div", 30, { class: "group/user-message", "data-message-id": "u2" }, [], "Create a blue ceramic cup");
  const generatedImage = new Element("img", 40, { src: "blob:https://chatgpt.com/current-result" });
  generatedImage.naturalWidth = 1254;
  generatedImage.naturalHeight = 1254;
  const preview = new Element("div", 39, { "data-testid": "generated-image-preview" }, [generatedImage]);
  const context = createCaptureContext([earlierUserTurn, earlierImage, latestUserTurn, preview], "chatgpt");

  const result = context.extractResultsAfter(0, new Set(["blob:https://chatgpt.com/old-result"]), {
    prompt: "Create a blue ceramic cup",
    submittedUserId: "u2",
    requiresImageResult: true,
    strictImageResult: true
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result.images)), ["blob:https://chatgpt.com/current-result"]);
});

test("captures a GPT-mirror image after a ChatGPT-style user turn without treating its reference image as the result", () => {
  const previousUserTurn = new Element("div", 10, { class: "group/user-message", "data-message-id": "u1" }, [], "Prior prompt");
  const oldResult = new Element("img", 20, { src: "blob:https://www.chatopens.ai/old-result" });
  const prompt = "Change the poster text to Douyin notes";
  const latestUserTurn = new Element("div", 30, { class: "group/user-message", "data-message-id": "u2" }, [], prompt);
  const referenceImage = new Element("img", 31, { src: "blob:https://www.chatopens.ai/reference-image" });
  referenceImage.parent = latestUserTurn;
  latestUserTurn.children.push(referenceImage);
  const generatedImage = new Element("img", 40, { src: "blob:https://www.chatopens.ai/current-result" });
  generatedImage.naturalWidth = 1024;
  generatedImage.naturalHeight = 1440;
  const context = createCaptureContext([previousUserTurn, oldResult, latestUserTurn, generatedImage], "chatopens");

  const result = context.extractResultsAfter(0, new Set(["blob:https://www.chatopens.ai/old-result"]), {
    prompt,
    submittedUserId: "u2",
    baselineUserIds: ["u1"],
    requiresImageResult: true,
    strictImageResult: true
  });

  assert.deepEqual(JSON.parse(JSON.stringify(result.images)), ["blob:https://www.chatopens.ai/current-result"]);
});

test("does not capture a large ordinary avatar outside the assistant wrapper", () => {
  const submittedTurn = new Element("section", 10, { role: "user", "data-message-id": "u1" }, [], "商业精修");
  const avatar = new Element("img", 20, {
    src: "https://cdn.chatopens.ai/avatars/profile.png",
    alt: "profile photo"
  });
  const context = createCaptureContext([submittedTurn, avatar]);

  const result = context.extractResultsAfter(0, new Set(), {
    prompt: "商业精修",
    submittedUserId: "u1",
    requiresImageResult: true
  });

  assert.equal(result.images.length, 0);
});

test("does not capture a high-resolution avatar rendered at a small size", () => {
  const submittedTurn = new Element("section", 10, { role: "user", "data-message-id": "u1" }, [], "商业精修");
  const avatar = new Element("img", 20, {
    src: "https://cdn.chatopens.ai/avatars/profile.png",
    alt: "profile photo"
  });
  avatar.width = 40;
  avatar.height = 40;
  avatar.naturalWidth = 512;
  avatar.naturalHeight = 512;
  const context = createCaptureContext([submittedTurn, avatar]);

  const result = context.extractResultsAfter(0, new Set(), {
    prompt: "商业精修",
    submittedUserId: "u1",
    requiresImageResult: true
  });

  assert.equal(result.images.length, 0);
});

test("does not broaden out-of-turn image capture for tasks that do not expect an image", () => {
  const submittedTurn = new Element("section", 10, { role: "user", "data-message-id": "u1" }, [], "Explain this");
  const unrelatedImage = new Element("img", 20, { src: "blob:https://www.chatopens.ai/unrelated" });
  const context = createCaptureContext([submittedTurn, unrelatedImage]);

  const result = context.extractResultsAfter(0, new Set(), {
    prompt: "Explain this",
    submittedUserId: "u1",
    requiresImageResult: false
  });

  assert.equal(result.images.length, 0);
});

test("ChatOpens strict image tasks reject timeout salvage that contains only text", async () => {
  let now = 0;
  const assistantTurn = { innerText: "Here is the completed product description with useful details." };
  const context = {
    CURRENT_PROVIDER: "chatopens",
    Date: { now: () => now },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback); return 1; },
    clearTimeout() {},
    __jsbAiProviderPolicy: aiProviderPolicy,
    __jsbChatOpensPolicy: chatOpensPolicy,
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    document: { querySelector: () => null },
    stopSelector: ".stop-button",
    assistantTurns: () => [assistantTurn],
    resultTurns: () => [assistantTurn],
    extractResultsAfter: () => ({ images: [], imageGroups: [], responseText: assistantTurn.innerText }),
    normalizeTurnText: (value) => String(value || "").replace(/\s+/g, " ").trim(),
    isTemporaryRetryError: () => false,
    jsbDiagWrite() {},
    jsbDiagSnapshot: () => ({})
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${waitForCompletionSource}\nthis.waitForCompletion = waitForCompletion;`, context);

  await assert.rejects(
    context.waitForCompletion(0, new Set(), () => true, 500, true, { strictImageResult: true }),
    (error) => error.reason === "result_capture_failed"
      && error.message.includes("已停止自动重新提交")
      && error.message.includes(assistantTurn.innerText)
  );
});

test("recognizes an explicit canvas result-queued acknowledgement", () => {
  assert.equal(deliveryPolicy.isCanvasQueuedAck({ canvasQueued: true }), true);
  assert.equal(deliveryPolicy.isCanvasQueuedAck({ accepted: true, persisted: true }), false);
  assert.equal(deliveryPolicy.isCanvasQueuedAck(undefined), false);
});

test("settled ChatOpens images stabilize in two checks and retain numeric capture timing", async () => {
  const { context, resultContext, logs, elapsed } = createWaitForCompletionContext("chatopens");

  const captured = await context.waitForCompletion(0, new Set(), () => true, 3000, true, resultContext);

  assert.equal(captured.images.length, 1);
  assert.equal(elapsed(), 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(resultContext.captureTiming)), {
    settledAtMs: 1000,
    stableAtMs: 2000,
    settledToStableMs: 1000
  });
  assert.ok(Object.values(resultContext.captureTiming).every((value) => typeof value === "number"));
  const stableLog = logs.find(([, message]) => message === "网页结果稳定确认完成")?.[2];
  assert.equal(stableLog?.taskId, "task-1");
  assert.equal(stableLog?.runId, "run-1");
  assert.equal(stableLog?.deliveryId, "delivery-1");
  assert.equal(stableLog?.settledToStableMs, 1000);
  assert.doesNotMatch(JSON.stringify(stableLog), /private prompt|blob:generated-image/);
});

test("returns a stable ChatOpens image after six checks while generation is active", async () => {
  const { context, resultContext, logs, elapsed } = createWaitForCompletionContext("chatopens", true);

  await context.waitForCompletion(0, new Set(), () => true, 40000, true, resultContext);

  assert.equal(elapsed(), 3000);
  assert.ok(Object.values(resultContext.captureTiming).every((value) => typeof value === "number"));
  assert.equal("settledAtMs" in resultContext.captureTiming, false);
  assert.equal("settledToStableMs" in resultContext.captureTiming, false);
  const stableLog = logs.find(([, message]) => message === "网页结果稳定确认完成")?.[2];
  assert.equal(stableLog?.generationSettled, false);
  assert.equal(stableLog?.stableChecks, 6);
  assert.equal(stableLog?.requiredStableChecks, 6);
  assert.equal(stableLog?.stableWaitMs, 3000);
});

test("restarts active ChatOpens stability checks when the captured image set changes", async () => {
  const { context, resultContext, logs, elapsed } = createWaitForCompletionContext("chatopens", true);
  let reads = 0;
  context.extractResultsAfter = () => {
    reads += 1;
    const url = reads < 2 ? "blob:first-image" : "blob:second-image";
    return { images: [url], imageGroups: [[url]], responseText: "" };
  };

  await context.waitForCompletion(0, new Set(), () => true, 40000, true, resultContext);

  assert.equal(elapsed(), 3500);
  const stableLog = logs.find(([, message]) => message === "网页结果稳定确认完成")?.[2];
  assert.equal(stableLog?.stableChecks, 6);
  assert.equal(stableLog?.stableWaitMs, 3000);
});

test("keeps the 20-check settled-image guard for other providers", async () => {
  const { context, resultContext, elapsed } = createWaitForCompletionContext("chatgpt");

  await context.waitForCompletion(0, new Set(), () => true, 15000, true, resultContext);

  assert.equal(elapsed(), 10000);
});
