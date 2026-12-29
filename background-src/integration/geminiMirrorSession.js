
import { jsbDiagWrite } from "../../renderer/canvas/background/diagnostics.js";
import {
  CHATOPENS_MIRROR_ROOTS,
  isChatOpensHostname,
  preferredAiProviderRoot,
  preferredMirrorRoot,
  providerIdForUrl
} from "../shared/chatopensMirror.js";

function resolveTaskConversationUrl(message, senderUrl) {
  if (message.type === "TASK_ERROR" && message.reason === "conversation_unavailable") {
    return void 0;
  }
  return providerIdForUrl(senderUrl) ? senderUrl : message.conversationUrl;
}
function resolveExecutionConversationUrl(graph, task) {
  const isTemp = (url) => Boolean(url) && (
    globalThis.__jsbChatOpensPolicy?.isTemporaryConversationUrl?.(url) === true
    || /^https:\/\/[^/]+\/c\/local-/i.test(String(url))
  );
  if (task.conversationUrl && !isTemp(task.conversationUrl)) return task.conversationUrl;
  if (!task.conversationParentTaskId) return void 0;
  const parent = graph.nodes.find(
    (node) => node.id === task.conversationParentTaskId && node.kind === "task"
  );
  return parent?.conversationUrl && !isTemp(parent.conversationUrl) ? parent.conversationUrl : void 0;
}
function isGeminiMirrorConversationUrl(url, title = "") {
  try {
    const parsed = new URL(url);
    const isGeminiTitle = /gemini/i.test(String(title)) && !/镜像/.test(String(title));
    const isVehicleSelectionPage = /^\/Web\/List\.html$/i.test(parsed.pathname);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port
      && isChatOpensHostname(parsed.hostname)
      && !isVehicleSelectionPage
      && (/^\/app(?:\/|$)/i.test(parsed.pathname) || isGeminiTitle);
  } catch {
    return false;
  }
}
function isGeminiMirrorConversationTab(tab) {
  const title = String(tab?.title || "");
  const isGeminiMirrorSession = tab?.siteId === "geminiMirror";
  const isGeminiChatOpensSession = tab?.siteId === "chatopens" && /gemini/i.test(title) && !/镜像/.test(title);
  return (isGeminiMirrorSession || isGeminiChatOpensSession)
    && isGeminiMirrorConversationUrl(tab?.url, title);
}
async function getSavedGeminiMirrorSession() {
  const stored = await chrome.storage.local.get("geminiMirrorSession");
  const session = stored.geminiMirrorSession;
  const title = typeof session?.title === "string" ? session.title : "";
  return typeof session?.url === "string" && isGeminiMirrorConversationUrl(session.url, title)
    ? { url: session.url, title }
    : null;
}
async function rememberGeminiMirrorSession(tab) {
  if (!isGeminiMirrorConversationTab(tab)) return false;
  await chrome.storage.local.set({ geminiMirrorSession: { url: tab.url, title: String(tab.title || "") } });
  return true;
}
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete") void rememberGeminiMirrorSession(tab).catch(() => {});
});
async function openGeminiMirrorTab(active = true) {
  const tabs = await chrome.tabs.query({});
  const saved = await getSavedGeminiMirrorSession();
  const conversations = tabs.filter(isGeminiMirrorConversationTab);
  const selected = conversations.find((tab) => saved && tab.url === saved.url)
    ?? conversations.find((tab) => tab.active)
    ?? conversations.at(-1);
  if (selected) {
    await rememberGeminiMirrorSession(selected);
    if (active && selected.active !== true) await chrome.tabs.update(selected.id, { active: true });
    return { opened: false, reused: true, tabId: selected.id, url: selected.url };
  }
  const url = saved?.url ?? "https://www.chatopens.net/Web/List.html";
  const existing = saved ? null : tabs.find((tab) => tab.siteId === "geminiMirror");
  if (existing) {
    if (active && existing.active !== true) await chrome.tabs.update(existing.id, { active: true });
    return { opened: false, reused: true, tabId: existing.id, url: existing.url };
  }
  const tab = await chrome.tabs.create({ url, active, siteId: "geminiMirror" });
  return { opened: true, reused: false, tabId: tab?.id, url: tab?.url ?? url };
}
async function resolveGeminiMirrorConversationUrl(savedUrl) {
  const tabs = await chrome.tabs.query({});
  const conversations = tabs.filter(isGeminiMirrorConversationTab);
  const selected = conversations.find((tab) => savedUrl && tab.url === savedUrl)
    ?? conversations.find((tab) => tab.active)
    ?? conversations.at(-1);
  if (!selected) {
    const savedSession = await getSavedGeminiMirrorSession();
    if (savedSession) return savedSession.url;
    jsbDiagWrite("bg", "Gemini 镜像会话路由未找到可用会话", {
      tabCount: tabs.length,
      tabSummary: tabs.slice(0, 20).map((tab) => {
        let isChatOpensPage = false;
        let pathname = "";
        try {
          const parsed = new URL(tab.url);
          isChatOpensPage = parsed.protocol === "https:" && isChatOpensHostname(parsed.hostname);
          pathname = parsed.pathname;
        } catch {}
        const siteId = typeof tab.siteId === "string" ? tab.siteId : "";
        const isAppPath = /^\/app(?:\/|$)/i.test(pathname);
        const isVehicleSelectionPage = /^\/Web\/List\.html$/i.test(pathname);
        const isGeminiTitle = /gemini/i.test(String(tab.title || "")) && !/镜像/.test(String(tab.title || ""));
        return [
          Number.isInteger(tab.id) ? tab.id : "",
          siteId,
          tab.active === true ? 1 : 0,
          isChatOpensPage ? 1 : 0,
          isAppPath ? 1 : 0,
          isVehicleSelectionPage ? 1 : 0,
          isGeminiTitle ? 1 : 0
        ].join("|");
      })
    });
    throw new Error("请先点击“Gemini 镜像”入口，在选车页选车并进入 Gemini 对话后再运行任务");
  }
  return selected.url;
}
async function resolveExecutionMirrorRoot(task, savedUrl) {
  const taskProviderKey = task ? `taskAiProvider:${task.id}` : "";
  const mirrorKey = task ? `taskMirror:${task.id}` : "";
  const legacyKey = task ? `taskProvider:${task.id}` : "";
  const stored = await chrome.storage.local.get([taskProviderKey, mirrorKey, legacyKey, "preferredAiProvider"]);
  const selectedProvider = stored[taskProviderKey];
  if (selectedProvider === "geminiMirror") return resolveGeminiMirrorConversationUrl(savedUrl);
  if (selectedProvider === "gemini" || selectedProvider === "chatgpt") {
    return globalThis.__jsbAiProviderPolicy?.rootForProvider(selectedProvider);
  }
  if (selectedProvider === "chatopens" || selectedProvider === "chatopensWork") {
    const mirror = stored[mirrorKey];
    return CHATOPENS_MIRROR_ROOTS[mirror] ?? await preferredMirrorRoot();
  }
  // Existing per-task mirror choices stay attached to ChatOpens and never share the new platform setting.
  const mirror = stored[mirrorKey];
  if (CHATOPENS_MIRROR_ROOTS[mirror]) return CHATOPENS_MIRROR_ROOTS[mirror];
  const legacy = stored[legacyKey];
  if (legacy === "chatopens") return await preferredMirrorRoot();
  if (CHATOPENS_MIRROR_ROOTS[legacy]) return CHATOPENS_MIRROR_ROOTS[legacy];
  if (stored.preferredAiProvider === "geminiMirror") return resolveGeminiMirrorConversationUrl(savedUrl);
  return preferredAiProviderRoot(stored.preferredAiProvider);
}
async function resolveTaskExecutionUrl(graph, task) {
  const savedUrl = resolveExecutionConversationUrl(graph, task);
  const selection = task ? await chrome.storage.local.get(`taskAiProvider:${task.id}`) : {};
  const selectedProvider = selection?.[`taskAiProvider:${task.id}`];
  if (selectedProvider === "geminiMirror") return resolveExecutionMirrorRoot(task, savedUrl);
  if (["chatopens", "chatopensWork", "gemini", "chatgpt"].includes(selectedProvider)) {
    const expectedProvider = selectedProvider === "chatopensWork" ? "chatopens" : selectedProvider;
    if (providerIdForUrl(savedUrl) === expectedProvider) return savedUrl;
    return resolveExecutionMirrorRoot(task);
  }
  return savedUrl ?? resolveExecutionMirrorRoot(task);
}
async function taskUsesGeminiMirrorSession(task) {
  if (!task?.id) return false;
  const stored = await chrome.storage.local.get([
    `taskAiProvider:${task.id}`, `taskMirror:${task.id}`, `taskProvider:${task.id}`, "preferredAiProvider"
  ]);
  const selectedProvider = stored[`taskAiProvider:${task.id}`];
  if (selectedProvider) return selectedProvider === "geminiMirror";
  if (CHATOPENS_MIRROR_ROOTS[stored[`taskMirror:${task.id}`]]) return false;
  const legacy = stored[`taskProvider:${task.id}`];
  if (legacy === "chatopens" || CHATOPENS_MIRROR_ROOTS[legacy]) return false;
  return stored.preferredAiProvider === "geminiMirror";
}
async function taskUsesChatOpensWorkProfile(graph, task) {
  if (!task?.id) return false;
  const taskProviderKey = `taskAiProvider:${task.id}`;
  const mirrorKey = `taskMirror:${task.id}`;
  const legacyKey = `taskProvider:${task.id}`;
  const stored = await chrome.storage.local.get([taskProviderKey, mirrorKey, legacyKey, "preferredAiProvider"]);
  const selectedProvider = stored[taskProviderKey];
  if (selectedProvider) return selectedProvider === "chatopensWork";
  if (CHATOPENS_MIRROR_ROOTS[stored[mirrorKey]]) return false;
  const legacy = stored[legacyKey];
  if (legacy === "chatopens" || CHATOPENS_MIRROR_ROOTS[legacy]) return false;
  if (resolveExecutionConversationUrl(graph, task)) {
    if (!task.conversationParentTaskId) return false;
    const parentProviderKey = `taskAiProvider:${task.conversationParentTaskId}`;
    const parentStored = await chrome.storage.local.get(parentProviderKey);
    if (parentStored[parentProviderKey] !== "chatopensWork") return false;
  } else if (stored.preferredAiProvider !== "chatopensWork") {
    return false;
  }
  await chrome.storage.local.set({ [taskProviderKey]: "chatopensWork" });
  return true;
}

export {
  resolveTaskConversationUrl,
  resolveExecutionConversationUrl,
  isGeminiMirrorConversationUrl,
  isGeminiMirrorConversationTab,
  getSavedGeminiMirrorSession,
  rememberGeminiMirrorSession,
  openGeminiMirrorTab,
  resolveGeminiMirrorConversationUrl,
  resolveExecutionMirrorRoot,
  resolveTaskExecutionUrl,
  taskUsesGeminiMirrorSession,
  taskUsesChatOpensWorkProfile
};
