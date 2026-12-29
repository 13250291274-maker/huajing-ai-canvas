import { jsbDiagWrite } from "../../renderer/canvas/background/diagnostics.js";
import { promptEnhancerPolicy } from "../runtime/policies.js";
import { preferredMirrorRoot } from "../shared/chatopensMirror.js";
import { projectRepository } from "../storage/projectRepository.js";
import {
  broadcast,
  collectTaskReferenceImages,
  tabRegistry,
  waitForTabComplete
} from "./taskScheduler.js";

let promptEnhancerInFlight = false;
let activePromptEnhancerRequest = null;
let activePromptEnhancerTabId = null;

const PROMPT_ENHANCER_BUILD = "1.8.0";
const PROMPT_ENHANCER_SESSION_KEY = "jsbPromptEnhancerActive";

const PROMPT_ENHANCER_RESPONSE_TIMEOUT_MS = 210000;
const PROMPT_ENHANCER_CONTENT_VERSION = 4;
const PROMPT_ENHANCER_INJECTION_FILES = [
  "promptEnhancerPolicy.js",
  "featuresPolicy.js",
  "chatopensAdapterPolicy.js",
  "uploadDedupePolicy.js",
  "runGatePolicy.js",
  "resultDeliveryPolicy.js",
  "contentScript.js",
];

function waitForPromptEnhancerResponse(promise) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("ChatOpens 改写等待超时，请检查新打开的网页是否已登录并完成验证")), PROMPT_ENHANCER_RESPONSE_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function readActivePromptEnhancement() {
  try {
    const stored = await chrome.storage.session.get(PROMPT_ENHANCER_SESSION_KEY);
    const session = stored?.[PROMPT_ENHANCER_SESSION_KEY];
    if (!session || !promptEnhancerPolicy.isActiveEnhancementSession(session, session, Date.now())) {
      if (session) await chrome.storage.session.remove(PROMPT_ENHANCER_SESSION_KEY);
      return null;
    }
    return session;
  } catch {
    return activePromptEnhancerRequest;
  }
}

async function clearActivePromptEnhancement(requestId) {
  if (activePromptEnhancerRequest?.requestId === requestId) {
    activePromptEnhancerRequest = null;
    activePromptEnhancerTabId = null;
  }
  if (!activePromptEnhancerRequest) promptEnhancerInFlight = false;
  try {
    const stored = await chrome.storage.session.get(PROMPT_ENHANCER_SESSION_KEY);
    if (stored?.[PROMPT_ENHANCER_SESSION_KEY]?.requestId === requestId) {
      await chrome.storage.session.remove(PROMPT_ENHANCER_SESSION_KEY);
    }
  } catch {
  }
}

async function probePromptEnhancer(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "CHECK_PROMPT_ENHANCER_V2" });
    return response?.promptEnhancerVersion === PROMPT_ENHANCER_CONTENT_VERSION;
  } catch {
    return false;
  }
}

async function preparePromptEnhancerTab(tabId) {
  const probeUntilReady = async (attempts, gapMs) => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (await probePromptEnhancer(tabId)) return true;
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
    return false;
  };

  if (!await waitForTabComplete(tabId, 30000)) {
    const currentTab = await chrome.tabs.get(tabId).catch(() => null);
    if (!promptEnhancerPolicy.isUsableEnhancementTab(currentTab)) {
      throw new Error("ChatOpens 新网页加载超时，请检查网络后重试");
    }
    jsbDiagWrite("bg", "提示词增强: 页面未报告 complete，但仍是有效 ChatOpens 标签页，继续探测", {
      tabId,
      status: currentTab.status,
      url: currentTab.url || ""
    });
  }
  if (await probeUntilReady(8, 500)) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: PROMPT_ENHANCER_INJECTION_FILES });
  } catch (error) {
    const currentTab = await chrome.tabs.get(tabId).catch(() => null);
    if (!promptEnhancerPolicy.isUsableEnhancementTab(currentTab) || currentTab.status !== "loading") {
      throw new Error(`ChatOpens 网页脚本注入失败：${error instanceof Error ? error.message : String(error)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: PROMPT_ENHANCER_INJECTION_FILES });
    } catch (retryError) {
      throw new Error(`ChatOpens 网页脚本注入失败：${retryError instanceof Error ? retryError.message : String(retryError)}`);
    }
  }
  if (!await probeUntilReady(8, 500)) {
    throw new Error("ChatOpens 网页脚本尚未就绪，请刷新新打开的网页后重试");
  }
}

async function sendPromptEnhancementToTab(tabId, request) {
  await preparePromptEnhancerTab(tabId);
  const send = () => chrome.tabs.sendMessage(tabId, request);
  try {
    return await waitForPromptEnhancerResponse(send());
  } catch (error) {
    // 根网址跳转到真实对话页时，第一次探测后脚本可能刚好失效；重新注入并只重试一次。
    if (!/Receiving end|message port|Could not establish connection/i.test(String(error))) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: PROMPT_ENHANCER_INJECTION_FILES });
    return waitForPromptEnhancerResponse(send());
  }
}

async function finishPromptEnhancement(result) {
  const active = activePromptEnhancerRequest || await readActivePromptEnhancement();
  if (!active || active.requestId !== result.requestId) return false;
  await clearActivePromptEnhancement(result.requestId);
  await broadcast({ type: "PROMPT_ENHANCEMENT_RESULT", ...result });
  return true;
}

async function runCanvasPromptEnhancement(request, requestId) {
  let tab = null;
  let stage = "runner.enter";
  try {
    jsbDiagWrite("bg", "提示词增强: runner.enter", { build: PROMPT_ENHANCER_BUILD, requestId, projectId: request.projectId, taskId: request.taskId });
    stage = "root.resolve";
    jsbDiagWrite("bg", "提示词增强: root.resolve.begin", { build: PROMPT_ENHANCER_BUILD, requestId });
    const url = await preferredMirrorRoot();
    jsbDiagWrite("bg", "提示词增强: root.resolve.ok", { build: PROMPT_ENHANCER_BUILD, requestId, url });
    stage = "tabs.create";
    jsbDiagWrite("bg", "提示词增强: tabs.create.begin", { build: PROMPT_ENHANCER_BUILD, requestId, url, active: true });
    tab = await chrome.tabs.create({ url, active: true });
    if (!Number.isInteger(tab?.id)) {
      throw new Error("浏览器没有返回新 ChatOpens 网页的标签页编号");
    }
    if (activePromptEnhancerRequest?.requestId === requestId) activePromptEnhancerTabId = tab.id;
    jsbDiagWrite("bg", "提示词增强: tabs.create.ok", { build: PROMPT_ENHANCER_BUILD, requestId, tabId: tab.id, windowId: tab.windowId, active: tab.active });
    try {
      await tabRegistry.groupTab(tab.id);
    } catch {
    }
    stage = "collect.images";
    // [升级] 只有「带参考图发送」入口（request.withImages）才附带参考图。
    // 「提示词增强」是纯文本改写，一律不上传图片；
    // 带图增强中「图片1/图片2」这类指代必须让模型看到附件，否则会无视改写要求直接生图。
    let enhanceImages = [];
    if (request.withImages === true) {
      try {
        const project = await projectRepository.loadProject(request.projectId);
        if (project) {
          const collected = await collectTaskReferenceImages(project.graph, request.taskId);
          enhanceImages = collected.images;
          if (collected.refMode === "global" && collected.globalMissing) {
            jsbDiagWrite("bg", "提示词增强: 全局参考图未设置，降级为无图增强", { taskId: request.taskId });
          }
        }
      } catch (collectError) {
        jsbDiagWrite("bg", "提示词增强: 收集参考图失败（降级为无图增强）", {
          taskId: request.taskId,
          error: collectError instanceof Error ? collectError.message : String(collectError)
        });
      }
    }
    stage = "page.request";
    jsbDiagWrite("bg", "提示词增强: page.request.begin", { build: PROMPT_ENHANCER_BUILD, requestId, tabId: tab.id, imageCount: enhanceImages.length });
    const started = await sendPromptEnhancementToTab(tab.id, {
      type: "ENHANCE_PROMPT_IN_PAGE",
      requestId,
      projectId: request.projectId,
      taskId: request.taskId,
      expectedConversationUrl: tab.url || url,
      text: request.text,
      mode: request.mode,
      language: request.language,
      images: enhanceImages,
    });
    if (started?.accepted !== true) {
      throw new Error(started?.error || "ChatOpens 网页没有接收改写请求");
    }
    jsbDiagWrite("bg", "提示词增强: page.request.accepted", { build: PROMPT_ENHANCER_BUILD, requestId, tabId: tab.id });
  } catch (error) {
    jsbDiagWrite("bg", "提示词增强: runner.error", { build: PROMPT_ENHANCER_BUILD, requestId, stage, tabId: tab?.id, error: error instanceof Error ? error.message : String(error) });
    await finishPromptEnhancement({
      ok: false,
      requestId,
      projectId: request.projectId,
      taskId: request.taskId,
      code: "E_PAGE_UNAVAILABLE",
      error: `无法打开或启动 ChatOpens 改写（阶段：${stage}）${tab?.id ? `（新网页标签 ${tab.id}）` : ""}：${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

async function enhanceCanvasPrompt(message) {
  const request = promptEnhancerPolicy.validateEnhanceRequest(message);
  if (!request.ok) return request;
  const storedActive = await readActivePromptEnhancement();
  if (promptEnhancerInFlight || storedActive) {
    return { ok: false, code: "E_ENHANCE_BUSY", error: "已有提示词增强请求正在执行，请稍候" };
  }
  const requestId = typeof message.requestId === "string" && message.requestId ? message.requestId : crypto.randomUUID();
  const session = promptEnhancerPolicy.createEnhancementSession({
    requestId,
    projectId: request.projectId,
    taskId: request.taskId,
    mode: request.mode,
  });
  if (!session) return { ok: false, code: "E_ENHANCE_SESSION", error: "无法创建提示词增强会话" };
  promptEnhancerInFlight = true;
  activePromptEnhancerRequest = session;
  try {
    await chrome.storage.session.set({ [PROMPT_ENHANCER_SESSION_KEY]: session });
  } catch (error) {
    promptEnhancerInFlight = false;
    activePromptEnhancerRequest = null;
    throw error;
  }
  void runCanvasPromptEnhancement(request, requestId);
  return { accepted: true, requestId };
}

async function handlePromptEnhancementPageResult(message, senderTab) {
  const active = activePromptEnhancerRequest || await readActivePromptEnhancement();
  if (!active || !promptEnhancerPolicy.isActiveEnhancementSession(active, message, Date.now())) return false;
  if (!promptEnhancerPolicy.isChatOpensUrl(senderTab?.url || "")) return false;
  const text = promptEnhancerPolicy.cleanEnhancedPrompt(message.text);
  const ok = message.ok === true && Boolean(text) && !promptEnhancerPolicy.isEnhancementFailureText(text);
  await finishPromptEnhancement({
    ok,
    requestId: active.requestId,
    projectId: active.projectId,
    taskId: active.taskId,
    text: ok ? text : "",
    code: ok ? undefined : (message.code || "E_ENHANCE_FAILED"),
    error: ok ? undefined : (message.error || "ChatOpens 网页没有返回有效的改写结果"),
    tabId: senderTab?.id,
    url: senderTab?.url,
  });
  return true;
}

export {
  PROMPT_ENHANCER_BUILD,
  PROMPT_ENHANCER_SESSION_KEY,
  PROMPT_ENHANCER_RESPONSE_TIMEOUT_MS,
  PROMPT_ENHANCER_CONTENT_VERSION,
  PROMPT_ENHANCER_INJECTION_FILES,
  activePromptEnhancerRequest,
  activePromptEnhancerTabId,
  waitForPromptEnhancerResponse,
  readActivePromptEnhancement,
  clearActivePromptEnhancement,
  probePromptEnhancer,
  preparePromptEnhancerTab,
  sendPromptEnhancementToTab,
  finishPromptEnhancement,
  runCanvasPromptEnhancement,
  enhanceCanvasPrompt,
  handlePromptEnhancementPageResult
};
