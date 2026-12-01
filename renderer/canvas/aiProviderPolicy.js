(function () {
  "use strict";

  const CHATOPENS_HOST_SUFFIXES = [".chatopens.com", ".chatopens.ai", ".chatopens.net", ".chatopens.vip"];
  const PROVIDER_ROOTS = Object.freeze({
    gemini: "https://gemini.google.com/app",
    chatgpt: "https://chatgpt.com/"
  });
  const PROVIDER_SELECTORS = Object.freeze({
    gemini: Object.freeze({
      assistantTurn: ["model-response", "[data-test-id=\"model-response\"]"],
      userTurn: ["user-query", "[data-test-id=\"user-query\"]"],
      composer: [
        'rich-textarea [contenteditable="true"]',
        'rich-textarea .ql-editor[contenteditable="true"]',
        '[contenteditable="true"][aria-label*="Enter a prompt" i]',
        '[contenteditable="true"][data-placeholder*="Enter a prompt" i]'
      ],
      sendButton: [
        'button[aria-label*="Send message" i]',
        'button[aria-label="发送"]',
        'button[aria-label*="发送消息"]',
        'button[aria-label*="Send" i]'
      ],
      uploadInput: ['input[type="file"][accept*="image"]', 'input[type="file"]'],
      attachmentButton: [
        'button[aria-label*="Add files" i]',
        'button[aria-label*="Add file" i]',
        'button[aria-label*="添加文件"]',
        'button[aria-label*="Upload" i]'
      ]
    }),
    chatgpt: Object.freeze({
      userTurn: ['[class~="group/user-message"]'],
      composer: ["#prompt-textarea", '[data-testid="prompt-textarea"]'],
      sendButton: ['[data-testid="send-button"]', 'button[aria-label*="Send" i]'],
      uploadInput: ['input[type="file"][accept*="image"]'],
      attachmentButton: ["#composer-plus-btn", 'button[aria-label*="Attach" i]']
    }),
    chatopens: Object.freeze({
      userTurn: ['[class~="group/user-message"]']
    })
  });

  function isChatOpensHostname(hostname) {
    const host = String(hostname || "").toLowerCase();
    return CHATOPENS_HOST_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
  }

  function isChatOpensImageUrl(parsed) {
    return isChatOpensHostname(parsed.hostname)
      && /\/(?:backend-api\/)?(?:estuary\/content|files)(?:\/|$)/i.test(parsed.pathname);
  }

  function isOpenAiFilesImageUrl(parsed) {
    return parsed.hostname.toLowerCase() === "files.openai.com"
      && /^\/content(?:\/|$)/i.test(parsed.pathname);
  }

  function providerIdForUrl(value) {
    let parsed;
    try { parsed = new URL(value); } catch { return void 0; }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return void 0;
    const host = parsed.hostname.toLowerCase();
    if (isChatOpensHostname(host)) return "chatopens";
    if (host === "gemini.google.com") return "gemini";
    if (host === "chatgpt.com" || host.endsWith(".chatgpt.com")) return "chatgpt";
    return void 0;
  }

  function rootForProvider(providerId, chatOpensRoot) {
    if (providerId === "chatopens" || providerId === "chatopensWork") return chatOpensRoot;
    return PROVIDER_ROOTS[providerId];
  }

  function matchesConversation(actualUrl, expectedUrl) {
    const actualProvider = providerIdForUrl(actualUrl);
    if (!actualProvider || actualProvider !== providerIdForUrl(expectedUrl)) return false;
    if (actualProvider === "chatopens") return false;
    let actual;
    let expected;
    try {
      actual = new URL(actualUrl);
      expected = new URL(expectedUrl);
    } catch { return false; }
    const normalizePath = (pathname) => pathname.replace(/\/+$/, "") || "/";
    const expectedPath = normalizePath(expected.pathname);
    const rootPath = actualProvider === "gemini" ? "/app" : "/";
    if (expectedPath === rootPath) return true;
    return normalizePath(actual.pathname) === expectedPath;
  }

  function selectorsForProvider(providerId, kind, fallback = []) {
    const providerSelectors = PROVIDER_SELECTORS[providerId]?.[kind] || [];
    return [...providerSelectors, ...(Array.isArray(fallback) ? fallback : [])];
  }

  function hasTaskContent(prompt, imageCount) {
    return Boolean(String(prompt || "").trim()) || Number(imageCount) > 0;
  }

  function hasRequiredImageResult(strictImageResult, imageCount) {
    return !strictImageResult || Number(imageCount) > 0;
  }

  function isEmbeddedLoginBlocked(providerId, text) {
    return providerId === "gemini"
      && /this browser or app may not be secure|this browser may not be secure|无法安全登录|此浏览器或应用可能不安全/i.test(String(text || ""));
  }

  function isRegionUnavailable(providerId, text) {
    return providerId === "gemini"
      && /Gemini\s*目前不支持你所在的地区|not supported in your (?:country|region)|not available in your (?:country|region)/i.test(String(text || ""));
  }

  function isAllowedGeneratedImageUrl(value, providerId) {
    let parsed;
    try { parsed = new URL(value); } catch { return false; }
    const authority = String(value).match(/^https:\/\/([^/?#]*)/i)?.[1];
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port
      || !authority || authority.includes("@") || authority.includes(":") || authority.toLowerCase() !== parsed.host.toLowerCase()) return false;
    const host = parsed.hostname.toLowerCase();
    if (providerId === "gemini") {
      return host === "googleusercontent.com" || host.endsWith(".googleusercontent.com");
    }
    if (providerId === "chatgpt") {
      return (host === "oaiusercontent.com" || host.endsWith(".oaiusercontent.com"))
        || host === "oaidalleapiprodscus.blob.core.windows.net"
        || isOpenAiFilesImageUrl(parsed)
        || (host === "chatgpt.com" && /\/backend-api\/files(?:\/|$)/i.test(parsed.pathname));
    }
    if (providerId === "chatopens") return (host === "oaiusercontent.com" || host.endsWith(".oaiusercontent.com"))
      || host === "oaidalleapiprodscus.blob.core.windows.net"
      || isOpenAiFilesImageUrl(parsed)
      || isChatOpensImageUrl(parsed);
    return false;
  }

  globalThis.__jsbAiProviderPolicy = Object.freeze({
    providerIdForUrl,
    rootForProvider,
    matchesConversation,
    selectorsForProvider,
    hasTaskContent,
    hasRequiredImageResult,
    isEmbeddedLoginBlocked,
    isRegionUnavailable,
    isAllowedGeneratedImageUrl
  });
})();
