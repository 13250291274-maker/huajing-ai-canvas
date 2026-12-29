
import { jsbDiagWrite } from "../../renderer/canvas/background/diagnostics.js";
import {
  CHATOPENS_MIRROR_ROOTS,
  aiProviderSearchPatterns,
  expectedAiConversationMatches,
  isMirrorRootUrl,
  isProviderRootUrl,
  mirrorFallbackOrder,
  mirrorIdForUrl,
  providerIdForUrl,
  readPreferredMirrorId,
  safeAiProviderUrl
} from "../shared/chatopensMirror.js";
import {
  getSavedGeminiMirrorSession,
  isGeminiMirrorConversationTab,
  isGeminiMirrorConversationUrl
} from "../integration/geminiMirrorSession.js";
import { chatOpensNodeListMatchesRoot } from "./chatOpensBridge.js";

var ConversationUnavailableError = class extends Error {
  constructor() {
    super("\u4FDD\u5B58\u7684 ChatOpens \u5BF9\u8BDD\u5DF2\u5931\u6548\uFF0C\u6216\u6807\u7B7E\u9875\u5DF2\u5207\u6362\u5230\u5176\u4ED6\u5BF9\u8BDD");
    this.name = "ConversationUnavailableError";
  }
};
var TabRegistry = class {
  constructor(tabs, grouping, isTaskRunning = () => false) {
    this.tabs = tabs;
    this.grouping = grouping;
    this.isTaskRunning = isTaskRunning;
  }
  taskTabs = /* @__PURE__ */ new Map();
  async groupTab(tabId) {
    try {
      await this.grouping?.group(tabId);
    } catch {
    }
  }
  matchesTargetSite(tab, targetSiteId) {
    if (targetSiteId === "geminiMirror") return isGeminiMirrorConversationTab(tab);
    if (targetSiteId === "chatopens") {
      return tab.siteId === "chatopens" && !isGeminiMirrorConversationTab(tab);
    }
    if (targetSiteId === "chatopensWork") {
      const title = String(tab?.title || "");
      return providerIdForUrl(tab?.url) === "chatopens"
        && !isGeminiMirrorConversationTab(tab)
        && !(/gemini/i.test(title) && !/镜像/.test(title));
    }
    return targetSiteId ? tab.siteId === targetSiteId : tab.siteId !== "geminiMirror";
  }
  matchesTargetConversation(tab, expectedUrl, targetSiteId) {
    if (targetSiteId === "geminiMirror") {
      return isGeminiMirrorConversationTab(tab) && isGeminiMirrorConversationUrl(expectedUrl);
    }
    return expectedAiConversationMatches(tab.url, expectedUrl);
  }
  isTabClaimed(tabId, taskId, targetSiteId) {
    return [...this.taskTabs.entries()].some(([ownerTaskId, entry]) => {
      if (ownerTaskId === taskId || entry.tabId !== tabId) return false;
      return targetSiteId === "geminiMirror" ? this.isTaskRunning(ownerTaskId) : true;
    });
  }
  map(taskId, tabId, conversationUrl) {
    this.taskTabs.set(taskId, { tabId, conversationUrl: safeAiProviderUrl(conversationUrl) });
  }
  async restoreProject(tasks) {
    for (const task of tasks) {
      this.taskTabs.set(task.taskId, { conversationUrl: task.conversationUrl });
    }
  }
  async ensure(taskId, conversationUrl, targetSiteId, allowChatOpensEntry = false) {
    const mapped = this.taskTabs.get(taskId);
    const expectedUrl = safeAiProviderUrl(conversationUrl ?? mapped?.conversationUrl);
    if (mapped?.tabId !== void 0) {
      try {
        const tab2 = await this.tabs.get(mapped.tabId);
        const siteMatches = this.matchesTargetSite(tab2, targetSiteId);
        const claimedByAnotherTask = tab2.id !== void 0 && this.isTabClaimed(tab2.id, taskId, targetSiteId);
        if (tab2.id !== void 0 && siteMatches && !claimedByAnotherTask
          && (this.matchesTargetConversation(tab2, expectedUrl, targetSiteId)
            || (allowChatOpensEntry && chatOpensNodeListMatchesRoot(tab2.url, expectedUrl)))) {
          await this.groupTab(tab2.id);
          return { tabId: tab2.id, conversationUrl: tab2.url ?? mapped.conversationUrl };
        }
        if (tab2.id !== void 0) {
          if (!siteMatches || claimedByAnotherTask) {
            this.taskTabs.set(taskId, { conversationUrl: expectedUrl, siteId: targetSiteId });
          } else {
            const actualProvider = providerIdForUrl(tab2.url);
            const expectedProvider = providerIdForUrl(expectedUrl);
            if (actualProvider && expectedProvider && actualProvider !== expectedProvider) {
              this.taskTabs.set(taskId, { conversationUrl: expectedUrl, siteId: targetSiteId });
            } else {
              throw new ConversationUnavailableError();
            }
          }
        }
      } catch (error) {
        if (error instanceof ConversationUnavailableError) throw error;
        this.taskTabs.set(taskId, { conversationUrl: mapped.conversationUrl });
      }
    }
    if (this.tabs.query && !isProviderRootUrl(expectedUrl)) {
      try {
        const candidates = await this.tabs.query({ url: aiProviderSearchPatterns() });
        const geminiMirrorSession = targetSiteId === "geminiMirror" ? candidates.find(
          (candidate) => candidate.id !== void 0
            && this.matchesTargetSite(candidate, targetSiteId)
            && this.matchesTargetConversation(candidate, expectedUrl, targetSiteId)
        ) : null;
        const existing = candidates.find(
          (candidate) => candidate.id !== void 0 && !this.isTabClaimed(candidate.id, taskId, targetSiteId)
            && this.matchesTargetSite(candidate, targetSiteId)
            && this.matchesTargetConversation(candidate, expectedUrl, targetSiteId)
        );
        if (existing?.id !== void 0) {
          this.taskTabs.set(taskId, { tabId: existing.id, conversationUrl: existing.url ?? expectedUrl, siteId: targetSiteId });
          await this.groupTab(existing.id);
          return { tabId: existing.id, conversationUrl: existing.url ?? expectedUrl };
        }
        if (geminiMirrorSession) {
          const created = await this.tabs.create({
            url: geminiMirrorSession.url ?? expectedUrl,
            active: false,
            siteId: "geminiMirror"
          });
          if (created.id !== void 0) {
            this.taskTabs.set(taskId, { tabId: created.id, conversationUrl: created.url ?? expectedUrl, siteId: "geminiMirror" });
            await this.groupTab(created.id);
            jsbDiagWrite("bg", "Gemini 镜像会话已被其他任务占用，为当前任务打开独立页面", {
              sourceTabId: geminiMirrorSession.id,
              tabId: created.id
            });
            return { tabId: created.id, conversationUrl: created.url ?? expectedUrl };
          }
        }
      } catch {
      }
    }
    if (targetSiteId === "geminiMirror") {
      const savedSession = await getSavedGeminiMirrorSession().catch(() => null);
      if (savedSession) {
        const created = await this.tabs.create({
          url: savedSession.url,
          active: false,
          siteId: "geminiMirror"
        });
        if (created.id !== void 0) {
          this.taskTabs.set(taskId, { tabId: created.id, conversationUrl: created.url ?? savedSession.url, siteId: "geminiMirror" });
          await this.groupTab(created.id);
          return { tabId: created.id, conversationUrl: created.url ?? savedSession.url };
        }
      }
      throw new Error("Gemini 镜像会话已关闭或切换，请重新打开 Gemini 镜像并选车后重试");
    }
    if (providerIdForUrl(expectedUrl) === "chatopens" && isMirrorRootUrl(expectedUrl)) {
      const order = mirrorFallbackOrder(mirrorIdForUrl(expectedUrl) ?? await readPreferredMirrorId());
      let lastError = void 0;
      for (const mirrorId of order) {
        const root = CHATOPENS_MIRROR_ROOTS[mirrorId];
        try {
          const created = await this.tabs.create({ url: root, active: false });
          if (created.id === void 0) continue;
          this.taskTabs.set(taskId, { tabId: created.id, conversationUrl: created.url ?? root, siteId: targetSiteId });
          await this.groupTab(created.id);
          if (mirrorId !== mirrorIdForUrl(expectedUrl)) {
            jsbDiagWrite("bg", "\u955C\u50CF\u56DE\u9000\uFF1A\u539F\u955C\u50CF\u65E0\u6CD5\u6253\u5F00\uFF0C\u5DF2\u6539\u7528 " + mirrorId, { taskId: String(taskId).slice(0, 40), from: expectedUrl, to: root });
          }
          return { tabId: created.id, conversationUrl: created.url ?? root, entryUrl: root };
        } catch (error) {
          lastError = error;
          jsbDiagWrite("bg", "\u955C\u50CF " + mirrorId + " \u6253\u5F00\u5931\u8D25\uFF0C\u5C1D\u8BD5\u4E0B\u4E00\u4E2A\u955C\u50CF", { taskId: String(taskId).slice(0, 40), error: String(error) });
        }
      }
      throw lastError ?? new Error("\u6240\u6709 ChatOpens \u955C\u50CF\u90FD\u65E0\u6CD5\u6253\u5F00");
    }
    const url = expectedUrl;
    const tab = await this.tabs.create({ url, active: false });
    if (tab.id === void 0) throw new Error("\u6D4F\u89C8\u5668\u6CA1\u6709\u8FD4\u56DE\u65B0\u6807\u7B7E\u9875\u7F16\u53F7");
    this.taskTabs.set(taskId, { tabId: tab.id, conversationUrl: tab.url ?? url, siteId: targetSiteId });
    await this.groupTab(tab.id);
    return { tabId: tab.id, conversationUrl: tab.url ?? url };
  }
  async assertExpected(tabId, conversationUrl) {
    const tab = await this.tabs.get(tabId);
    if (tab.id !== tabId || !expectedAiConversationMatches(tab.url, conversationUrl)) {
      throw new ConversationUnavailableError();
    }
  }
  async open(taskId, conversationUrl, targetSiteId) {
    const mapped = await this.ensure(taskId, conversationUrl, targetSiteId);
    await this.tabs.update(mapped.tabId, { active: true });
    jsbDiagWrite("bg", "open \u4EFB\u52A1\u6807\u7B7E\u9875", { tabId: mapped.tabId, url: mapped.conversationUrl, taskId: String(taskId).slice(0, 40) });
    return mapped;
  }
  updateConversation(taskId, conversationUrl) {
    const mapped = this.taskTabs.get(taskId) ?? {};
    this.taskTabs.set(taskId, { ...mapped, conversationUrl: safeAiProviderUrl(conversationUrl) });
  }
  ownsTab(taskId, tabId) {
    return tabId !== void 0 && this.taskTabs.get(taskId)?.tabId === tabId;
  }
  async cancelGeneration(taskId, payload = {}) {
    const mapped = this.taskTabs.get(taskId);
    if (mapped?.tabId === void 0 || !this.tabs.sendMessage) return false;
    try {
      await this.tabs.sendMessage(mapped.tabId, { type: "CANCEL_TASK_GENERATION", ...payload });
      return true;
    } catch {
      return false;
    }
  }
  async close(taskId) {
    const mapped = this.taskTabs.get(taskId);
    this.taskTabs.delete(taskId);
    if (mapped?.tabId === void 0) return;
    // [FIX] 本方法大量被 chrome.tabs.onRemoved 触发，此时标签页必然已不存在，
    // tabs.remove 几乎必然抛错；原实现未捕获，会中断调用方的失败上报
    // （failStuckTask 在 await close() 之后的 TASK_ERROR 广播全部被跳过）。
    try {
      await this.tabs.remove(mapped.tabId);
    } catch {
      /* 标签页可能已被用户或页面自身关闭 */
    }
  }
  async hibernate(taskId) {
    const mapped = this.taskTabs.get(taskId);
    if (!mapped || mapped.tabId === void 0) return false;
    this.taskTabs.set(taskId, { conversationUrl: mapped.conversationUrl });
    try {
      await this.tabs.remove(mapped.tabId);
      return true;
    } catch {
      return false;
    }
  }
  async hibernateMany(taskIds) {
    let released = 0;
    for (const taskId of taskIds) {
      if (await this.hibernate(taskId)) released += 1;
    }
    return released;
  }
};

export {
  ConversationUnavailableError,
  TabRegistry
};
