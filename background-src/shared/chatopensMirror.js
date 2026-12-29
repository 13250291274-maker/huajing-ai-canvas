
// v0.3.32：仅保留 ChatOpens 镜像平台。4 个镜像网址功能等价，可按可用性切换。
var CHATOPENS_MIRRORS = [
  { id: "com", label: "ChatOpens · com", note: "www.chatopens.com", root: "https://www.chatopens.com/" },
  { id: "ai", label: "ChatOpens · ai", note: "www.chatopens.ai", root: "https://www.chatopens.ai/" },
  { id: "net", label: "ChatOpens · net", note: "www.chatopens.net", root: "https://www.chatopens.net/" },
  { id: "vip", label: "ChatOpens · vip", note: "www.chatopens.vip", root: "https://www.chatopens.vip/" }
];
var DEFAULT_MIRROR_ID = "ai";
var CHATOPENS_MIRROR_ROOTS = CHATOPENS_MIRRORS.reduce(function (acc, m) {
  acc[m.id] = m.root;
  return acc;
}, {});
var MIRROR_HOST_SUFFIXES = [".chatopens.com", ".chatopens.ai", ".chatopens.net", ".chatopens.vip"];
function isChatOpensHostname(hostname) {
  var h = String(hostname || "").toLowerCase();
  if (!h) return false;
  return MIRROR_HOST_SUFFIXES.some(function (suffix) {
    return h === suffix.slice(1) || h.endsWith(suffix);
  });
}
function mirrorIdForUrl(url) {
  try {
    var h = String(new URL(url).hostname || "").toLowerCase().replace(/^www\./, "");
    if (h === "chatopens.com" || h.endsWith(".chatopens.com")) return "com";
    if (h === "chatopens.ai" || h.endsWith(".chatopens.ai")) return "ai";
    if (h === "chatopens.net" || h.endsWith(".chatopens.net")) return "net";
    if (h === "chatopens.vip" || h.endsWith(".chatopens.vip")) return "vip";
  } catch (e) {
  }
  return void 0;
}
function providerIdForUrl(url) {
  return globalThis.__jsbAiProviderPolicy?.providerIdForUrl(url);
}
function isGeminiLoginUrl(url) {
  try {
    const parsed = new URL(url);
    const authority = String(url).match(/^https:\/\/([^/?#]*)/i)?.[1];
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "accounts.google.com"
      && !parsed.username && !parsed.password && !parsed.port && authority && !authority.includes(":");
  } catch {
    return false;
  }
}
function defaultMirrorRoot() {
  return CHATOPENS_MIRROR_ROOTS[DEFAULT_MIRROR_ID];
}
function safeChatOpensUrl(url) {
  return providerIdForUrl(url) ? url : defaultMirrorRoot();
}
function safeAiProviderUrl(url) {
  return providerIdForUrl(url) ? url : defaultMirrorRoot();
}
function comparableChatOpensUrl(url) {
  var parsed = new URL(safeChatOpensUrl(url));
  var pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return parsed.origin + pathname;
}
function isMirrorRootUrl(url) {
  if (providerIdForUrl(url) !== "chatopens") return false;
  var parsed = new URL(safeAiProviderUrl(url));
  return (parsed.pathname.replace(/\/+$/, "") || "/") === "/";
}
function isProviderRootUrl(url) {
  const provider = providerIdForUrl(url);
  if (!provider) return false;
  if (provider === "chatopens") return isMirrorRootUrl(url);
  const parsed = new URL(url);
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  return provider === "gemini" ? pathname === "/app" : pathname === "/";
}
function sameAiProvider(actualUrl, expectedUrl) {
  var actual = providerIdForUrl(actualUrl);
  var expected = providerIdForUrl(expectedUrl);
  return Boolean(actual && expected && actual === expected);
}
function expectedChatOpensConversationMatches(actualUrl, expectedUrl) {
  return providerIdForUrl(actualUrl) === "chatopens"
    && providerIdForUrl(expectedUrl) === "chatopens"
    && (globalThis.__jsbChatOpensPolicy?.matchesConversation(actualUrl, expectedUrl) ?? false);
}
function expectedAiConversationMatches(actualUrl, expectedUrl) {
  const provider = providerIdForUrl(expectedUrl);
  if (!provider || !sameAiProvider(actualUrl, expectedUrl)) return false;
  return provider === "chatopens"
    ? expectedChatOpensConversationMatches(actualUrl, expectedUrl)
    : globalThis.__jsbAiProviderPolicy?.matchesConversation(actualUrl, expectedUrl) === true;
}
function mirrorSearchPattern() {
  return MIRROR_HOST_SUFFIXES.reduce(function (acc, suffix) {
    var bare = suffix.slice(1);
    acc.push("https://" + bare + "/*", "https://*" + suffix + "/*");
    return acc;
  }, []);
}
function aiProviderSearchPatterns() {
  return [
    ...mirrorSearchPattern(),
    "https://gemini.google.com/*",
    "https://chatgpt.com/*",
    "https://*.chatgpt.com/*"
  ];
}
/** 新建会话时的镜像顺序：首选镜像排头，其余依次作为回退备选 */
function mirrorFallbackOrder(preferredMirrorId) {
  var order = CHATOPENS_MIRRORS.map(function (m) {
    return m.id;
  });
  var idx = order.indexOf(preferredMirrorId);
  if (idx > 0) return [order[idx]].concat(order.slice(0, idx), order.slice(idx + 1));
  return order;
}
async function readPreferredMirrorId() {
  try {
    var stored = await chrome.storage.local.get("preferredMirror");
    return CHATOPENS_MIRROR_ROOTS[stored.preferredMirror] ? stored.preferredMirror : DEFAULT_MIRROR_ID;
  } catch (e) {
    return DEFAULT_MIRROR_ID;
  }
}
async function preferredMirrorRoot() {
  return CHATOPENS_MIRROR_ROOTS[await readPreferredMirrorId()] ?? defaultMirrorRoot();
}
async function preferredAiProviderRoot(preferredProvider) {
  let provider = preferredProvider;
  if (!provider) {
    try {
      provider = (await chrome.storage.local.get("preferredAiProvider")).preferredAiProvider;
    } catch {
      provider = "chatopens";
    }
  }
  if (provider === "chatopens" || provider === "chatopensWork") return preferredMirrorRoot();
  return globalThis.__jsbAiProviderPolicy?.rootForProvider(provider) ?? preferredMirrorRoot();
}


export {
  CHATOPENS_MIRRORS,
  DEFAULT_MIRROR_ID,
  CHATOPENS_MIRROR_ROOTS,
  MIRROR_HOST_SUFFIXES,
  isChatOpensHostname,
  mirrorIdForUrl,
  providerIdForUrl,
  isGeminiLoginUrl,
  defaultMirrorRoot,
  safeChatOpensUrl,
  safeAiProviderUrl,
  comparableChatOpensUrl,
  isMirrorRootUrl,
  isProviderRootUrl,
  sameAiProvider,
  expectedChatOpensConversationMatches,
  expectedAiConversationMatches,
  mirrorSearchPattern,
  aiProviderSearchPatterns,
  mirrorFallbackOrder,
  readPreferredMirrorId,
  preferredMirrorRoot,
  preferredAiProviderRoot
};
