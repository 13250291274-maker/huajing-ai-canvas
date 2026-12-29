
import { jsbDiagWrite } from "../../renderer/canvas/background/diagnostics.js";
import { CHATOPENS_ADAPTER_VERSION } from "../shared/protocol.js";
import {
  expectedChatOpensConversationMatches,
  isMirrorRootUrl,
  providerIdForUrl
} from "../shared/chatopensMirror.js";

function isCurrentAdapter(value) {
  return Boolean(
    value && typeof value === "object" && value.adapterVersion === CHATOPENS_ADAPTER_VERSION
  );
}
async function probeAdapter(tabs, tabId, message) {
  try {
    return isCurrentAdapter(await tabs.sendMessage(tabId, {
      type: "CHECK_CHATOPENS_ADAPTER_V12",
      projectId: message.projectId,
      taskId: message.taskId
    }));
  } catch {
    return false;
  }
}
function chatOpensNodeListMatchesRoot(url, expectedRoot) {
  if (!isMirrorRootUrl(expectedRoot) || providerIdForUrl(url) !== "chatopens") return false;
  const actual = new URL(url);
  return /^\/Web\/List\.html$/i.test(actual.pathname)
    && expectedChatOpensConversationMatches(new URL("/", actual).href, expectedRoot);
}
function chatOpensInteractiveEntryReason(url, expectedRoot) {
  if (!isMirrorRootUrl(expectedRoot)) return "";
  let actual;
  try { actual = new URL(url); } catch { return ""; }
  if (actual.protocol !== "https:") return "";
  if (chatOpensNodeListMatchesRoot(url, expectedRoot)) return "manual_action_required";
  const pathname = actual.pathname.replace(/\/+$/, "") || "/";
  const provider = providerIdForUrl(url);
  if (provider === "chatopens") {
    if (/^\/(?:c|g|chat|conversation)(?:\/|$)/i.test(pathname)) return "";
    const sameOrigin = expectedChatOpensConversationMatches(new URL("/", actual).href, expectedRoot);
    if (sameOrigin) {
      if (/^\/(?:Web\/Login\.html|Web\/[^/]*login[^/]*\.html|login|signin|sign-in|auth(?:\/|$)|oauth(?:\/|$)|sso(?:\/|$)|passport(?:\/|$)|callback(?:\/|$)|account\/login|user\/login)/i.test(pathname)) {
        return "login_required";
      }
      if (pathname === "/" && /(?:^|[?&])(?:redirect|callback|next|return|returnUrl|code|state|token|login|auth)=/i.test(actual.search)) {
        return "login_required";
      }
      if (/^\/Web\/[^/]+\.html$/i.test(pathname)) return "manual_action_required";
      return "";
    }
    if (/^(?:auth|login|signin|sso|oauth|accounts|passport)\./i.test(actual.hostname)
      || /^\/(?:login|signin|sign-in|auth|oauth|sso|passport|callback)(?:\/|$)/i.test(pathname)) {
      return "login_required";
    }
    return "";
  }
  if (!provider && (/^(?:auth|login|signin|sso|oauth|accounts|passport)\./i.test(actual.hostname)
    || /\/(?:oauth2?|authorize|login|signin|sign-in|sso|auth|passport|callback)(?:\/|$)/i.test(pathname))) {
    return "login_required";
  }
  return "";
}
async function sendReadyChatOpensTask(tabs, tabId, message, {
  isCurrent,
  onNodeList,
  onInteractiveWait,
  onSubmitAttempt,
  timeoutMs = 45_000,
  interactiveTimeoutMs = 300_000
}) {
  const failDispatch = (reason, detail) => Object.assign(new Error(detail), { reason });
  const expected = message.expectedConversationUrl;
  const startedAt = Date.now();
  let deadline = startedAt + timeoutMs;
  let notifiedNodeList = false;
  let lastNotifiedWaitReason = "";
  let interactiveReason = "";
  let reason = "page_not_ready";
  const enterInteractiveWait = async (nextReason) => {
    reason = nextReason;
    interactiveReason = nextReason;
    deadline = Math.max(deadline, startedAt + Math.max(timeoutMs, interactiveTimeoutMs));
    if (lastNotifiedWaitReason !== nextReason) {
      lastNotifiedWaitReason = nextReason;
      await onInteractiveWait?.(nextReason);
    }
    if (nextReason === "manual_action_required" && !notifiedNodeList) {
      notifiedNodeList = true;
      await onNodeList?.();
    }
  };
  while (Date.now() < deadline) {
    if (!isCurrent()) throw failDispatch("task_cancelled", "任务已取消，未发送");
    const tab = await tabs.get(tabId).catch(() => null);
    if (!tab || tab.id !== tabId) throw failDispatch("tab_closed", "任务网页已关闭，未发送");
    const entryWaitReason = chatOpensInteractiveEntryReason(tab.url, expected);
    if (entryWaitReason) {
      await enterInteractiveWait(entryWaitReason);
    } else if (tab.status === "complete") {
      if (!expectedChatOpensConversationMatches(tab.url, expected)) {
        throw failDispatch("conversation_unavailable", "任务网页不是指定的 ChatOpens 对话，未发送");
      }
      // Do not pass the prompt or attachments during readiness polling.
      reason = interactiveReason || "page_not_ready";
      const probe = await tabs.sendMessage(tabId, {
        type: "CHECK_CHATOPENS_TASK_READY", projectId: message.projectId, taskId: message.taskId
      }).catch(() => null);
      if (isCurrentAdapter(probe) && expectedChatOpensConversationMatches(probe.url, expected)) {
        if (["page_error", "usage_limited"].includes(probe.reason)) {
          throw failDispatch(probe.reason, "ChatOpens 网页暂不可用，请在任务网页处理提示后重试；未发送");
        }
        if (["login_required", "verification_required", "manual_action_required"].includes(probe.reason)) {
          await enterInteractiveWait(probe.reason);
        } else if (probe.ready === true && typeof probe.documentId === "string" && probe.documentId) {
          if (!isCurrent()) throw failDispatch("task_cancelled", "任务已取消，未发送");
          onSubmitAttempt?.();
          const receipt = await tabs.sendMessage(tabId, {
            ...message, type: "EXECUTE_IN_CHATOPENS_V5", dispatchDocumentId: probe.documentId
          }).catch(() => null);
          if (receipt?.accepted !== true || receipt.runId !== message.runId) {
            throw failDispatch("submission_unconfirmed", "未收到当前任务网页接单确认，已停止自动重发；请核对网页后再操作");
          }
          return receipt;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (reason === "login_required") {
    throw failDispatch(reason, "等待 ChatOpens 完成登录超时（未发送）；请先在任务网页完成登录后重试");
  }
  if (reason === "verification_required") {
    throw failDispatch(reason, "等待 ChatOpens 完成安全验证超时（未发送）；请在任务网页完成验证后重试");
  }
  if (reason === "manual_action_required") {
    throw failDispatch(reason, "ChatOpens 还停在选节点页：请在该任务网页进入聊天后重试，未发送");
  }
  throw failDispatch(reason, "等待 ChatOpens 聊天输入框就绪超时，未发送");
}
async function sendWithCurrentChatOpensAdapter(tabs, scripting, tabId, message, { allowResend = true, onSubmitAttempt } = {}) {
  const provider = providerIdForUrl(message.expectedConversationUrl);
  if (!provider) throw new Error("AI 网页地址不受支持");
  // v0.3.22/0.3.23：ChatOpens 根地址会自动整页跳转到真实对话页，跳转会丢失已注入的脚本。
  // 先轮询等待脚本就绪（给自动注入/导航留时间），失败再强制注入（幂等安全），注入后再次轮询。
  async function probeUntilReady(maxAttempts, gapMs) {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (await probeAdapter(tabs, tabId, message)) return true;
      await new Promise((resolve) => setTimeout(resolve, gapMs));
    }
    return false;
  }
  if (await probeUntilReady(5, 1e3)) {
    jsbDiagWrite("bg", "脚本就绪（自动注入），开始发送任务", { tabId });
  } else {
      jsbDiagWrite("bg", "未探测到脚本，强制注入网页适配器", { tabId, provider });
    try {
      await scripting.executeScript({
        target: { tabId },
      files: ["aiProviderPolicy.js", "policyUtils.js", "promptEnhancerPolicy.js", "featuresPolicy.js", "chatopensAdapterPolicy.js", "uploadDedupePolicy.js", "runGatePolicy.js", "resultDeliveryPolicy.js", "contentScript.js"]
      });
      jsbDiagWrite("bg", "强制注入完成，再次等待脚本就绪", { tabId });
    } catch (e) {
      jsbDiagWrite("bg", "强制注入失败", { tabId, error: String(e) });
      throw new Error(`${provider} 网页脚本注入失败，请刷新该网页后重试`);
    }
    if (!await probeUntilReady(5, 1e3)) {
      jsbDiagWrite("bg", "注入后仍未探测到脚本，可能页面仍在导航", { tabId });
      throw new Error(`${provider} 网页脚本未就绪，请刷新该网页后重试`);
    }
  }
  const outbound = { ...message, type: provider === "chatopens" ? "EXECUTE_IN_CHATOPENS_V5" : "EXECUTE_AI_TASK_V1" };
  try {
    onSubmitAttempt?.();
    return await tabs.sendMessage(tabId, outbound);
  } catch (e) {
    if (provider === "gemini") {
      throw Object.assign(new Error("Gemini 接单回执丢失，请先检查原会话。未自动重发"), {
        reason: "submission_unconfirmed"
      });
    }
    if (message.transfer) throw Object.assign(new Error("网页接单情况不明，请检查原会话，不会自动重发"),{reason:"submission_unconfirmed"});
    if (!allowResend) throw new Error(`${provider} 网页提交状态不明确，已停止重发`);
    // v0.3.24：发送时脚本已失效（页面刚导航完），重新注入后再重试一次
    jsbDiagWrite("bg", "首次发送失败，重新注入后重试", { tabId, error: String(e) });
    try {
      await scripting.executeScript({
        target: { tabId },
        files: ["aiProviderPolicy.js", "policyUtils.js", "promptEnhancerPolicy.js", "featuresPolicy.js", "chatopensAdapterPolicy.js", "uploadDedupePolicy.js", "runGatePolicy.js", "resultDeliveryPolicy.js", "contentScript.js"]
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      onSubmitAttempt?.();
      return await tabs.sendMessage(tabId, outbound);
    } catch (e2) {
      jsbDiagWrite("bg", "重试发送仍失败", { tabId, error: String(e2) });
      throw new Error(`${provider} 网页脚本重连失败，请刷新该网页后重试`);
    }
  }
}

export {
  isCurrentAdapter,
  probeAdapter,
  chatOpensNodeListMatchesRoot,
  chatOpensInteractiveEntryReason,
  sendReadyChatOpensTask,
  sendWithCurrentChatOpensAdapter
};
