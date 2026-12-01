(() => {
  "use strict";

  // 共享工具层（policyUtils.js 必须先于本文件加载）。
  const { compactText: compact } = globalThis.__jsbPolicyUtils || {};
  if (typeof compact !== "function") throw new Error("policyUtils.js 未加载：chatopensAdapterPolicy 依赖共享工具层");

  function matchesConversation(actualUrl, expectedUrl) {
    try {
      const actual = new URL(actualUrl);
      const expected = new URL(expectedUrl);
      const normalizeHost = (hostname) => hostname.toLowerCase().replace(/^www\./, "");
      const normalizePathname = (pathname) => pathname.replace(/\/+$/, "") || "/";
      return actual.protocol === expected.protocol
        && normalizeHost(actual.hostname) === normalizeHost(expected.hostname)
        && actual.port === expected.port
        && normalizePathname(actual.pathname) === normalizePathname(expected.pathname)
        && actual.search === expected.search
        && actual.hash === expected.hash;
    } catch {
      return false;
    }
  }

  function shouldRetryWithEnter({ prompt, composerText, initialAttachmentCount, currentAttachmentCount }) {
    return compact(prompt) === compact(composerText)
      && Number(currentAttachmentCount) >= Number(initialAttachmentCount);
  }

  function shouldAcceptImageResult({ provider, hasNewAssistantTurn, isAssistantImage }) {
    return provider !== "chatopens" || Boolean(hasNewAssistantTurn && isAssistantImage);
  }

  function isTemporaryProgressText({ provider, text }) {
    if (provider !== "chatopens") return false;
    return /^(?:正在)?(?:分析|识别|处理|生成|思考|推理)(?:图片|图像|内容)?(?:中)?[.。…！!\s]*$/.test(compact(text));
  }

  // 「只回了一句话」的确认语，不算实质内容：好的 / 已完成 / 生成完成 / 已为你生成…
  var ACKNOWLEDGEMENT_PATTERN = /^(?:好的|嗯+|明白|收到|ok|okay|已按.{0,20}(?:要求|指示).{0,12}(?:处理|修改|生成)?完成|已完成(?:本次)?(?:处理|修改|生成)?|已为你?(?:完成|生成|修改|处理)|(?:图片|图像|生成|修改|处理)(?:已)?完成)(?:[：:，,。.!！\s]|$)/i;

  // 是否有实质内容：既不是临时进度文案，也不是一两字的确认语。
  // 用于「任务带了参考图、但 AI 只回了文字」时，判断这段文字值不值得作为结果回传。
  function isSubstantiveText({ provider, text }) {
    const value = compact(text);
    if (!value || value.length < 8) return false;
    if (isTemporaryProgressText({ provider, text: value })) return false;
    return !ACKNOWLEDGEMENT_PATTERN.test(value);
  }

  // generationSettled：AI 已停止生成（发送/停止按钮消失）。
  // 只有生成确实结束、且文字有实质内容时，才接受「只回文字」的结果——
  // 否则会空等到 60 分钟超时，文字既回不来，任务还被判失败。
  function hasAcceptableResult({ provider, responseText, imageCount, requiresImageResult, generationSettled = false }) {
    if (Number(imageCount) > 0) return true;
    const text = compact(responseText);
    if (!text || isTemporaryProgressText({ provider, text })) return false;
    if (provider !== "chatopens" || !requiresImageResult) return true;
    return Boolean(generationSettled) && isSubstantiveText({ provider, text });
  }

  function requiresEnabledSend(provider) {
    return provider === "chatopens";
  }

  function uploadReadyTimeoutMs() {
    return 5 * 60 * 1000;
  }

  function completionTimeoutMs(provider) {
    return provider === "chatopens" ? 60 * 60 * 1000 : 10 * 60 * 1000;
  }

  function canCompleteWhileGenerating({ provider, hasNewAssistantTurn, hasMeaningfulResult, imageCount = 0 }) {
    return provider === "chatopens" && Boolean(hasMeaningfulResult && Number(imageCount) > 0);
  }

  function decodeNormalizedPath(pathname) {
    const raw = String(pathname || "");
    let decoded = raw;
    try { decoded = decodeURIComponent(raw); } catch {}
    return decoded.replace(/\/+$/, "") || "/";
  }

  function isTemporaryConversationUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return false;
      return /^\/c\/local-[^/]+$/i.test(decodeNormalizedPath(parsed.pathname));
    } catch {
      return false;
    }
  }

  function isPromotedConversationTransition(previousUrl, nextUrl) {
    if (!isTemporaryConversationUrl(previousUrl) || isTemporaryConversationUrl(nextUrl)) return false;
    try {
      const prev = new URL(previousUrl);
      const next = new URL(nextUrl);
      const normalizeHost = (hostname) => hostname.toLowerCase().replace(/^www\./, "");
      if (prev.protocol !== next.protocol || prev.port !== next.port) return false;
      if (normalizeHost(prev.hostname) !== normalizeHost(next.hostname)) return false;
      return /^\/c\/[^/]+$/i.test(decodeNormalizedPath(next.pathname));
    } catch {
      return false;
    }
  }

  function submissionConfirmTimeoutMs(provider) {
    return provider === "chatopens" ? 15 * 1000 : 6 * 1000;
  }

  globalThis.__jsbChatOpensPolicy = {
    matchesConversation,
    shouldRetryWithEnter,
    shouldAcceptImageResult,
    isTemporaryProgressText,
    isSubstantiveText,
    hasAcceptableResult,
    requiresEnabledSend,
    uploadReadyTimeoutMs,
    completionTimeoutMs,
    canCompleteWhileGenerating,
    isTemporaryConversationUrl,
    isPromotedConversationTransition,
    submissionConfirmTimeoutMs
  };
})();
