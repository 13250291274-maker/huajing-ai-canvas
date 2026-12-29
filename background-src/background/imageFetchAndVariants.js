import { fetchBlobWithBudget } from "../../renderer/canvas/background/network.js";
import { jsbDiagWrite } from "../../renderer/canvas/background/diagnostics.js";
import { resultDeliveryPolicy } from "../runtime/policies.js";
import {
  isChatOpensHostname,
  mirrorSearchPattern,
  providerIdForUrl
} from "../shared/chatopensMirror.js";
import { bytesToBase64 } from "./taskScheduler.js";

function isAllowedGeneratedImageUrl(url, providerId) {
  const provider = providerId || providerIdForUrl(url);
  if (provider) return globalThis.__jsbAiProviderPolicy?.isAllowedGeneratedImageUrl(url, provider) === true;
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname;
    // GPT 系生成图图床（ChatOpens 镜像出图仍走这里，不可删除）
    if (hostname === "files.oaiusercontent.com" || hostname.endsWith(".oaiusercontent.com")) return true;
    if (isChatOpensHostname(hostname) && /\/(?:backend-api\/)?(?:estuary\/content|files)(?:\/|$)/i.test(parsed.pathname)) return true;
    return false;
  } catch {
    return false;
  }
}
async function fetchGeneratedImage(url, providerId, sessionId = providerId) {
  if (!isAllowedGeneratedImageUrl(url, providerId)) throw new Error("图片地址不在当前 AI 网页允许的生成图域名范围内");
  const blob = await fetchBlobWithBudget(url, { credentials: "include", maxBytes: 20 * 1024 * 1024, providerId, sessionId });
  const mimeType = resultDeliveryPolicy.imageMime(new Uint8Array(await blob.slice(0, 40).arrayBuffer()), blob.type);
  if (!mimeType || !blob.size) throw new Error("图片地址返回的不是有效图片（可能是登录页或临时错误）");
  return { base64: bytesToBase64(await blob.arrayBuffer()), mimeType };
}
function fetchImageFailureResponse(error) {
  const status = Number(error?.status);
  const hasHttpStatus = Number.isInteger(status) && status >= 100 && status <= 599;
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(hasHttpStatus ? { status, code: `HTTP_${status}` } : {})
  };
}
const CANVAS_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
const CANVAS_DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;
const CANVAS_IMPORT_TIMEOUT_MS = 20000;
async function fetchCanvasImportImage(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("只支持 http/https 图片地址");
  const blob = await fetchBlobWithBudget(url, {
    credentials: "omit",
    maxBytes: CANVAS_IMPORT_MAX_BYTES,
    timeoutMs: CANVAS_IMPORT_TIMEOUT_MS,
    retries: 2,
    retryDelayMs: 1200
  });
  const mimeType = resultDeliveryPolicy.imageMime(new Uint8Array(await blob.slice(0, 40).arrayBuffer()), blob.type);
  if (!mimeType) throw new Error("拖入地址不是有效图片");
  return { base64: bytesToBase64(await blob.arrayBuffer()), mimeType };
}
function aspectVariantFileName(meta, index, mimeType) {
  const ext = (mimeType || "image/png").split("/")[1] || "png";
  const parentName = String(meta.parentTaskName || "生图任务").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
  return `GPT节点画布/${parentName}·${meta.ratio}-${index + 1}.${ext}`;
}
async function downloadAspectVariantImage(meta, image, index) {
  const url = `data:${image.mimeType || "image/png"};base64,${image.base64}`;
  await chrome.downloads.download({
    url,
    filename: aspectVariantFileName(meta, index, image.mimeType),
    saveAs: false
  });
}
async function sendAspectVariantImageToCanvas(projectId, meta, image, index) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: "IMPORT_ASPECT_VARIANT_IMAGE",
      projectId,
      taskId: meta.taskId,
      parentTaskId: meta.parentTaskId,
      parentTaskName: meta.parentTaskName,
      ratio: meta.ratio,
      image,
      index
    });
    return response?.ok === true;
  } catch {
    return false;
  }
}
async function notifyAspectVariant(projectId, meta, message) {
  try {
    const response = await chrome.runtime.sendMessage({
      type: "SHOW_ASPECT_VARIANT_TOAST",
      projectId,
      taskId: meta.taskId,
      message
    });
    if (response?.ok === true) return;
  } catch {
  }
  try {
    await chrome.notifications.create(`aspect-variant:${projectId}:${meta.taskId}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icon-128.png"),
      title: "比例变体",
      message
    });
  } catch {
  }
}
async function deliverAspectVariantResult(projectId, meta, images) {
  let imported = 0;
  let downloaded = 0;
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    if (await sendAspectVariantImageToCanvas(projectId, meta, image, index)) {
      imported += 1;
      continue;
    }
    try {
      await downloadAspectVariantImage(meta, image, index);
      downloaded += 1;
    } catch (error) {
      jsbDiagWrite("bg", "比例变体图片下载失败", { projectId, taskId: meta.taskId, ratio: meta.ratio, index, error: String(error) });
    }
  }
  const suffix = downloaded > 0 ? `（画布页未接收，已自动下载 ${downloaded} 张）` : "";
  jsbDiagWrite("bg", "比例变体完成", { projectId, taskId: meta.taskId, parentTaskId: meta.parentTaskId, ratio: meta.ratio, imported, downloaded });
  await notifyAspectVariant(projectId, meta, `变体 ${meta.ratio} 已完成${suffix}`);
}
async function relayAdapterProbe(kind, provider) {
  const patterns = mirrorSearchPattern();
  const tabs = (await chrome.tabs.query({})).filter((tab) => tab.url && patterns.some((pat) => tabMatchesPattern(tab.url, pat)));
  for (const tab of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: kind });
      if (res && (kind === "GET_ADAPTER_RULES" ? res.rules : res.provider)) return { ...res, tabId: tab.id, url: tab.url };
    } catch (e) {}
  }
  return null;
}
function tabMatchesPattern(url, pattern) {
  try {
    if (!pattern || pattern === "<all_urls>") return Boolean(url);
    const host = pattern.replace(/^https?:\/\//, "").split("/")[0];
    const u = new URL(url);
    if (host === "*") return true;
    if (host.startsWith("*.")) return u.hostname.endsWith(host.slice(2)) || u.hostname === host.slice(2);
    return u.hostname === host;
  } catch {
    return false;
  }
}

export {
  isAllowedGeneratedImageUrl,
  fetchGeneratedImage,
  fetchImageFailureResponse,
  CANVAS_IMPORT_MAX_BYTES,
  CANVAS_DOWNLOAD_MAX_BYTES,
  CANVAS_IMPORT_TIMEOUT_MS,
  fetchCanvasImportImage,
  aspectVariantFileName,
  downloadAspectVariantImage,
  sendAspectVariantImageToCanvas,
  notifyAspectVariant,
  deliverAspectVariantResult,
  relayAdapterProbe,
  tabMatchesPattern
};
