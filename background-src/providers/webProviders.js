/**
 * 现有四条网页生图通道的统一 WebImageProvider 封装（P3 / 4.0.0-beta.1）。
 *
 * 严格保持既有 ChatOpens / ChatOpens 工作版 / Gemini 网页 / ChatGPT 网页的脚本协议不变，
 * 通过统一 submit / poll / fetchResult / cancel 生命周期与幂等键防重入进行收口。
 */

import {
  WEB_PROVIDER_LABELS,
  WEB_PROVIDER_VARIANTS,
  assertImageProviderContract,
  mapProviderFailure
} from "./providerInterface.js";

const COMMON_ASPECT_RATIOS = Object.freeze([
  "auto", "1:1", "3:4", "4:3", "4:5", "5:4", "2:3", "3:2", "9:16", "16:9", "21:9"
]);

function createWebImageProvider({
  id,
  variant = WEB_PROVIDER_VARIANTS[id] || "web-tab",
  label = WEB_PROVIDER_LABELS[id] || id,
  capabilities: rawCaps = {},
  resolveTargetUrl,
  dispatchTask,
  pollTask,
  fetchTaskResult,
  cancelTask
}) {
  const caps = Object.freeze({
    transport: "web",
    requiresLogin: true,
    requiresApiKey: false,
    supportsInpaint: false,
    supportsBrowserBridge: false,
    maxReferences: 8,
    aspectRatios: COMMON_ASPECT_RATIOS,
    ...rawCaps
  });

  // 按 idempotencyKey 跟踪在途提交，避免连点或重入造成同一通道重复派发。
  const inflightByIdempotencyKey = new Map();

  const provider = Object.freeze({
    id,
    variant,
    label,
    transport: "web",
    capabilities() {
      return caps;
    },
    async resolveTargetUrl(taskContext = {}) {
      if (typeof resolveTargetUrl === "function") {
        return resolveTargetUrl(taskContext);
      }
      return taskContext.conversationUrl || "";
    },
    async submit(taskContext, { idempotencyKey } = {}) {
      const key = typeof idempotencyKey === "string" && idempotencyKey.trim()
        ? idempotencyKey.trim()
        : `${id}:${taskContext?.projectId || ""}:${taskContext?.taskId || ""}:${taskContext?.runId || ""}`;

      if (inflightByIdempotencyKey.has(key)) {
        return { ...inflightByIdempotencyKey.get(key), deduplicated: true };
      }

      const startedAt = Date.now();
      const targetUrl = await provider.resolveTargetUrl(taskContext);
      let dispatchResult = null;
      if (typeof dispatchTask === "function") {
        dispatchResult = await dispatchTask({
          providerId: id,
          providerVariant: variant,
          targetUrl,
          idempotencyKey: key,
          taskContext
        });
      }

      const handle = {
        providerId: id,
        providerVariant: variant,
        idempotencyKey: key,
        targetUrl,
        startedAt,
        tabId: dispatchResult?.tabId ?? null,
        submitted: dispatchResult?.submitted !== false,
        raw: dispatchResult
      };
      inflightByIdempotencyKey.set(key, handle);
      return { ...handle, deduplicated: false };
    },
    async poll(handle) {
      if (typeof pollTask === "function") {
        return pollTask(handle);
      }
      return {
        providerId: id,
        status: handle?.submitted ? "running" : "pending",
        done: false
      };
    },
    async fetchResult(handle) {
      try {
        if (typeof fetchTaskResult === "function") {
          const result = await fetchTaskResult(handle);
          return {
            providerId: id,
            providerVariant: variant,
            ...result
          };
        }
        return {
          providerId: id,
          providerVariant: variant,
          images: [],
          responseText: ""
        };
      } finally {
        if (handle?.idempotencyKey) {
          inflightByIdempotencyKey.delete(handle.idempotencyKey);
        }
      }
    },
    async cancel(handle) {
      if (handle?.idempotencyKey) {
        inflightByIdempotencyKey.delete(handle.idempotencyKey);
      }
      if (typeof cancelTask === "function") {
        return cancelTask(handle);
      }
      return { cancelled: true, providerId: id };
    },
    mapFailure(reason, error, context = {}) {
      return mapProviderFailure(reason, error, {
        ...context,
        providerId: id
      });
    }
  });

  return assertImageProviderContract(provider);
}

function createChatOpensWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "chatopens",
    variant: "web-tab",
    label: WEB_PROVIDER_LABELS.chatopens,
    capabilities: {
      maxReferences: 10,
      supportsInpaint: true,
      supportsBrowserBridge: false
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => {
      if (typeof hooks.preferredMirrorRoot === "function") return hooks.preferredMirrorRoot();
      return ctx?.conversationUrl || "https://www.chatopens.ai/";
    }),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createChatOpensWorkWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "chatopensWork",
    variant: "chatopens-work",
    label: WEB_PROVIDER_LABELS.chatopensWork,
    capabilities: {
      maxReferences: 10,
      supportsInpaint: true,
      supportsBrowserBridge: false
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => {
      if (typeof hooks.preferredMirrorRoot === "function") return hooks.preferredMirrorRoot();
      return ctx?.conversationUrl || "https://www.chatopens.ai/";
    }),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createGeminiWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "gemini",
    variant: "gemini-browser",
    label: WEB_PROVIDER_LABELS.gemini,
    capabilities: {
      maxReferences: 10,
      supportsInpaint: false,
      supportsBrowserBridge: true
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => ctx?.conversationUrl || "https://gemini.google.com/app"),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createChatGptWebProvider(hooks = {}) {
  return createWebImageProvider({
    id: "chatgpt",
    variant: "web-tab",
    label: WEB_PROVIDER_LABELS.chatgpt,
    capabilities: {
      maxReferences: 8,
      supportsInpaint: false,
      supportsBrowserBridge: false
    },
    resolveTargetUrl: hooks.resolveTargetUrl || (async (ctx) => ctx?.conversationUrl || "https://chatgpt.com/"),
    dispatchTask: hooks.dispatchTask,
    pollTask: hooks.pollTask,
    fetchTaskResult: hooks.fetchTaskResult,
    cancelTask: hooks.cancelTask
  });
}

function createDefaultWebProviders(hooksByProvider = {}) {
  return [
    createChatOpensWebProvider(hooksByProvider.chatopens),
    createChatOpensWorkWebProvider(hooksByProvider.chatopensWork),
    createGeminiWebProvider(hooksByProvider.gemini),
    createChatGptWebProvider(hooksByProvider.chatgpt)
  ];
}

export {
  COMMON_ASPECT_RATIOS,
  createWebImageProvider,
  createChatOpensWebProvider,
  createChatOpensWorkWebProvider,
  createGeminiWebProvider,
  createChatGptWebProvider,
  createDefaultWebProviders
};
