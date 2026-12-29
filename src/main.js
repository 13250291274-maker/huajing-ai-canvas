'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  app,
  BrowserWindow,
  Menu,
  Notification,
  crashReporter,
  dialog,
  ipcMain,
  session,
  shell
} = require('electron');
const { registerCanvasProtocol, registerJsbScheme } = require('./protocol');
const { DesktopStorage } = require('./platform/storage');
const { createAgentTestBridge } = require('./platform/agentTestBridge');
const { redactAgentTestSnapshot } = require('./platform/agentTestPolicy');
const {
  configurePackagedAppPaths,
  isPreviewRelease,
  resolveDesktopAppName,
  resolveDesktopAppUserModelId
} = require('./platform/installDataPaths');
const { DesktopTabs, isCanvasUrl, isSupportedChatOpensUrl, isSupportedAiWebsiteUrl, providerIdForUrl } = require('./platform/tabs');
const { DesktopAlarms } = require('./platform/alarms');
const { DesktopNotifications } = require('./platform/notifications');
const { PhotoshopBridge } = require('./platform/photoshopBridge');
const { createWorkbenchExportSink } = require('./platform/workbenchExportSink');
const { createWorkbenchBackupSink } = require('./platform/workbenchBackupSink');
const { createAutoBackupSink } = require('./platform/autoBackupSink');
const { createTempCacheCleaner } = require('./platform/tempCacheCleaner');
const { createWatchFolderService } = require('./platform/watchFolderService');
const { createAutoUpdaterService } = require('./platform/autoUpdaterService');
const { configureLocalCrashReporter, createDiagnosticBundleSink } = require('./platform/diagnosticBundleSink');

const LEGACY_APP_NAME = '杰视帮GPT压榨器桌面版';
const APP_TITLE = resolveDesktopAppName(app.getVersion(), '画境 AI 画布', app.getName());
const CHATOPENS_PARTITION = 'persist:chatopens';
const GEMINI_MIRROR_PARTITION = 'persist:geminiMirror';
const AI_PROVIDER_PARTITIONS = Object.freeze({ chatopens: CHATOPENS_PARTITION, gemini: 'persist:gemini', chatgpt: 'persist:chatgpt', geminiMirror: GEMINI_MIRROR_PARTITION });
const DEFAULT_CHATOPENS_URL = 'https://www.chatopens.com/';
const CANVAS_URL = 'jsb://canvas/index.html';
const SYSTEM_TEMP_DIRECTORY = os.tmpdir();
const CANVAS_ROOT = path.resolve(__dirname, '..', 'renderer', 'canvas');
if (process.platform === 'win32') {
  app.setAppUserModelId(resolveDesktopAppUserModelId(app.getVersion(), 'com.jsb.desktop', 'com.jsb.desktop.studio.rc'));
}
/** 单次下载最大字节数（200 MB），防止异常调用写满用户磁盘。 */
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;
/** 站点图片下载监听的最长等待时间（毫秒）。 */
const SAVE_SITE_IMAGE_DOWNLOAD_TIMEOUT_MS = 30_000;
/** 等待后台窗口就绪的上限（毫秒）。 */
const BACKGROUND_READY_TIMEOUT_MS = 60_000;
/** 未决 IPC 请求的上限，防止失联渲染进程长期占用消息与定时器。 */
const MAX_PENDING_RUNTIME_MESSAGES = 256;

let canvasWindow = null;
let backgroundWindow = null;
let backgroundReady = false;
let storage = null;
let tabs = null;
let alarms = null;
let autoUpdaterService = null;
let diagnosticBundleSink = null;
const configuredChatOpensPartitions = new Set();
const configuredAiProviderSessions = new Set();
const pendingRuntimeMessages = new Map();
const pendingPhotoshopImages = new Map();
const workbenchExportSink = createWorkbenchExportSink({
  dialog,
  getOwner: () => canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined,
  emitProgress: (sender, event) => {
    if (sender && !sender.isDestroyed()) sender.send('jsb:workbench-export:progress', event);
  }
});
const workbenchBackupSink = createWorkbenchBackupSink({
  dialog,
  getOwner: () => canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined
});
const autoBackupSink = createAutoBackupSink({
  dialog,
  getOwner: () => canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined,
  getForbiddenRoots: () => [
    path.dirname(process.execPath),
    app.getPath('userData'),
    app.getPath('downloads'),
    app.getPath('temp'),
    path.resolve(__dirname, '..')
  ]
});
const tempCacheCleaner = createTempCacheCleaner({
  getTempRoot: () => app.getPath('temp')
});
const watchFolderService = createWatchFolderService({
  dialog,
  getOwner: () => canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined,
  getForbiddenRoots: () => [
    path.dirname(process.execPath),
    app.getPath('userData'),
    app.getPath('downloads'),
    app.getPath('temp'),
    path.resolve(__dirname, '..')
  ],
  onFileReady: async (payload) => {
    if (canvasWindow && !canvasWindow.isDestroyed()) {
      canvasWindow.webContents.send('jsb:watch-folder:file', {
        ...payload,
        bytes: Uint8Array.from(payload.bytes)
      });
    }
  },
  onStatus: (status) => {
    if (canvasWindow && !canvasWindow.isDestroyed()) {
      canvasWindow.webContents.send('jsb:watch-folder:status', status);
    }
  }
});
const contextMenuItems = new Map();
const pendingAlarms = [];
let photoshopBridge = null;
let photoshopBridgeStarted = false;
let photoshopBridgeError = '';
let agentTestBridge = null;
let shutdownInProgress = false;
let shutdownComplete = false;
const notifications = new DesktopNotifications({
  Notification,
  icon: path.join(CANVAS_ROOT, 'icon-128.png'),
  emit: (id) => emitBackgroundEvent('jsb:notifications:clicked', id)
});

function focusWindow(window) {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function isCanvasSender(webContents) {
  return Boolean(canvasWindow && !canvasWindow.isDestroyed() && canvasWindow.webContents === webContents);
}

async function authorizePhotoshopPlugin(peer) {
  const pluginName = peer.pluginId === 'huajing-photoshop-uxp'
    ? 'Photoshop 2022 及以上（UXP）'
    : 'Photoshop 2019（CEP）';
  const parent = canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined;
  const result = await dialog.showMessageBox(parent, {
    type: 'question',
    title: APP_TITLE,
    message: '有程序请求建立 Photoshop 传图连接',
    detail: `连接方自报为 ${pluginName}。请仅在你刚刚打开 Photoshop 中的画境插件面板时批准。批准后，本次连接会话可双向传图。`,
    buttons: ['允许本次连接', '拒绝'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  });
  return result.response === 0;
}

function isBackgroundSender(webContents) {
  return Boolean(backgroundWindow && !backgroundWindow.isDestroyed() && backgroundWindow.webContents === webContents);
}

function isTrustedCanvasRuntimeSender(webContents) {
  return isCanvasSender(webContents) || isBackgroundSender(webContents);
}

/**
 * 窗口被关闭时，立刻结束所有发往该窗口的未决消息，避免请求方干等超时。
 * @param {Electron.WebContents | undefined} webContents 目标窗口的 webContents
 * @param {Error} error 用于 reject 的错误
 */
function rejectPendingForWebContents(webContents, error) {
  if (!webContents) return;
  for (const [requestId, pending] of pendingRuntimeMessages) {
    if (pending.window !== webContents) continue;
    clearTimeout(pending.timer);
    pendingRuntimeMessages.delete(requestId);
    pending.reject(error);
  }
}

function respondToRenderer(window, channel, message, sender) {
  if (!window || window.isDestroyed()) return Promise.resolve(undefined);
  if (pendingRuntimeMessages.size >= MAX_PENDING_RUNTIME_MESSAGES) {
    return Promise.reject(new Error('桌面消息通道繁忙，请稍后重试'));
  }
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRuntimeMessages.delete(requestId);
      reject(new Error('桌面消息等待超时'));
    }, 35_000);
    pendingRuntimeMessages.set(requestId, { window: window.webContents, resolve, reject, timer });
    window.webContents.send(channel, { requestId, message, sender });
  });
}

function sendToBackground(message, sender) {
  if (!backgroundReady || !backgroundWindow || backgroundWindow.isDestroyed()) throw new Error('桌面后台尚未就绪');
  return respondToRenderer(backgroundWindow, 'jsb:runtime:incoming', message, sender);
}

function sendAgentTestMessage(message) {
  return sendToBackground(message, { id: 'jsb-desktop', agentTestBridge: true });
}

function throwAgentTestCommandError(response, fallbackMessage) {
  const errorCode = typeof response?.errorCode === 'string' ? response.errorCode : undefined;
  const error = new Error(errorCode ? 'Agent test task context failed.' : response?.error || fallbackMessage);
  if (errorCode) error.errorCode = errorCode;
  throw error;
}

const agentTestBridgeHandlers = {
  status: async () => sendAgentTestMessage({ type: 'AGENT_TEST_STATUS' }),
  sites: async () => sendAgentTestMessage({ type: 'AGENT_TEST_SITES' }),
  tasks: async () => sendAgentTestMessage({ type: 'AGENT_TEST_TASKS' }),
  'create-detail-project': async ({ projectName, siteId, tasks }) => {
    const response = await sendAgentTestMessage({
      type: 'AGENT_TEST_CREATE_DETAIL_PROJECT', projectName, siteId, tasks
    });
    if (!response?.ok || !Array.isArray(response.tasks)) throw new Error(response?.error || '无法创建画布项目');
    return {
      projectId: response.projectId,
      projectName: response.projectName,
      tasks: response.tasks.map(({ id, name, status, aspectRatio, referenceCount }) => ({
        id, name, status, aspectRatio, referenceCount
      }))
    };
  },
  'open-site': async ({ siteId }) => {
    const response = await sendAgentTestMessage({ type: 'AGENT_TEST_OPEN_SITE', siteId });
    if (!response?.ok || response.siteId !== siteId) throw new Error(response?.error || '无法打开指定 AI 页面');
    return {
      opened: response.opened === true,
      reused: response.reused === true,
      siteId
    };
  },
  inspect: async ({ projectId, taskId, siteId }) => {
    const response = await sendAgentTestMessage({ type: 'AGENT_TEST_INSPECT', projectId, taskId, siteId });
    if (!response?.ok) throwAgentTestCommandError(response, '无法检查指定任务');
    if (!response.snapshot) return response;
    return {
      ...response,
      snapshot: {
        ...redactAgentTestSnapshot({ ...response.snapshot, title: response.siteLabel }),
        siteLabel: response.siteLabel
      }
    };
  },
  prepare: async ({ projectId, taskId, siteId }) => {
    const response = await sendAgentTestMessage({ type: 'AGENT_TEST_PREPARE', projectId, taskId, siteId });
    if (!response?.ok) throwAgentTestCommandError(response, '无法准备指定任务');
    const summary = response.summary || {};
    return {
      approvalId: response.approvalId,
      expiresAt: response.expiresAt,
      projectId: summary.projectId,
      taskId: summary.taskId,
      siteId: summary.siteId,
      siteLabel: summary.siteLabel,
      taskName: summary.taskName,
      referenceCount: summary.referenceCount
    };
  },
  confirm: async ({ approvalId }) => {
    const preview = await sendAgentTestMessage({ type: 'AGENT_TEST_APPROVAL_PREVIEW', approvalId });
    if (!preview?.ok) throw new Error(preview?.error || '审批已失效，请重新准备');
    const owner = canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined;
    const options = {
      type: 'question',
      title: APP_TITLE,
      message: `确认提交任务“${preview.taskName}”到${preview.siteLabel}？`,
      detail: `参考素材：${preview.referenceCount} 项\n提示词预览：${preview.promptPreview}`,
      buttons: ['批准本次提交', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    };
    let response;
    try {
      const result = owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options);
      response = result.response;
    } catch (error) {
      await sendAgentTestMessage({ type: 'AGENT_TEST_APPROVAL_DENY', approvalId });
      throw error;
    }
    if (response !== 0) {
      await sendAgentTestMessage({ type: 'AGENT_TEST_APPROVAL_DENY', approvalId });
      return { approved: false, status: 'denied' };
    }
    const started = await sendAgentTestMessage({
      type: 'RUN_TASK',
      projectId: preview.projectId,
      taskId: preview.taskId,
      siteId: preview.siteId,
      approvalId,
      agentTest: true,
      runId: randomUUID()
    });
    if (!started?.accepted) throw new Error(started?.error || '任务已变化，未提交');
    return { approved: true, accepted: true, projectId: preview.projectId, taskId: preview.taskId };
  },
  wait: async ({ projectId, taskId, timeoutMs }) => sendAgentTestMessage({
    type: 'AGENT_TEST_WAIT', projectId, taskId, timeoutMs: timeoutMs ?? 30_000
  }),
  result: async ({ projectId, taskId }) => sendAgentTestMessage({ type: 'AGENT_TEST_RESULT', projectId, taskId })
};

function canvasRuntimeMessage(message) {
  if (message?.type !== 'TASK_RESULT' || message.persisted !== true || !Array.isArray(message.images)) return message;
  return {
    type: message.type,
    projectId: message.projectId,
    taskId: message.taskId,
    runId: message.runId,
    deliveryId: message.deliveryId,
    persisted: message.persisted,
    images: message.images.map((image) => ({ mimeType: image?.mimeType }))
  };
}

function sendToCanvas(message, sender) {
  // [FIX] 画布窗口已关闭时旧实现静默 resolve(undefined)，后台会把「投递失败」误判为成功，
  // 任务结果就此丢失且无任何告警。这里改为显式抛错，让后台走失败/重试分支。
  if (!canvasWindow || canvasWindow.isDestroyed()) throw new Error('画布已关闭');
  return respondToRenderer(canvasWindow, 'jsb:runtime:canvas-message', canvasRuntimeMessage(message), sender);
}

function getPhotoshopStatus() {
  return {
    ...(photoshopBridge?.getStatus() || { connected: false, host: '127.0.0.1', port: 47831 }),
    available: photoshopBridgeStarted,
    error: photoshopBridgeError
  };
}

function broadcastPhotoshopStatus() {
  if (canvasWindow && !canvasWindow.isDestroyed()) canvasWindow.webContents.send('jsb:photoshop:status', getPhotoshopStatus());
}

function deliverPhotoshopImage(image) {
  if (!canvasWindow || canvasWindow.isDestroyed()) return Promise.reject(new Error('画布已关闭，无法接收 Photoshop 图片'));
  let request;
  if (image.phase === 'start') {
    request = {
      phase: 'start', requestId: image.requestId, filename: image.filename,
      mimeType: image.mimeType, mode: image.mode, sizeBytes: image.sizeBytes,
      chunkCount: image.chunkCount
    };
  } else if (image.phase === 'chunk') {
    request = { phase: 'chunk', requestId: image.requestId, index: image.index, data: image.data };
  } else if (image.phase === 'end') {
    request = { phase: 'end', requestId: image.requestId };
  } else {
    return Promise.reject(new Error('Photoshop 图片传输阶段无效'));
  }
  if (request.phase !== 'end') {
    canvasWindow.webContents.send('jsb:photoshop:image', request);
    return Promise.resolve();
  }
  const requestId = request.requestId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingPhotoshopImages.delete(requestId);
      reject(new Error('画布未能完成图片导入'));
    }, 60_000);
    pendingPhotoshopImages.set(requestId, {
      resolve: (response) => {
        clearTimeout(timer);
        pendingPhotoshopImages.delete(requestId);
        if (response?.ok === true) resolve({ ok: true });
        else reject(new Error(String(response?.error || '画布导入 Photoshop 图片失败').slice(0, 300)));
      },
      reject: (error) => {
        clearTimeout(timer);
        pendingPhotoshopImages.delete(requestId);
        reject(error);
      }
    });
    try {
      canvasWindow.webContents.send('jsb:photoshop:image', request);
    } catch (error) {
      pendingPhotoshopImages.get(requestId)?.reject(error);
    }
  });
}

function broadcastStorageChange(changes, areaName) {
  const windows = [canvasWindow, backgroundWindow];
  for (const window of windows) {
    if (window && !window.isDestroyed()) window.webContents.send('jsb:storage:changed', changes, areaName);
  }
  for (const record of tabs?.records.values() || []) {
    if (!record.window.isDestroyed() && isSupportedAiWebsiteUrl(record.window.webContents.getURL())) {
      record.window.webContents.send('jsb:site:storage-changed', changes, areaName);
    }
  }
}

/** 剪贴板相关权限：复制提示词/图片是用户会话内的正常操作，必须放行。 */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'clipboard-read']);

function configureChatOpensSession(partition = CHATOPENS_PARTITION) {
  const chatSession = session.fromPartition(partition);
  if (configuredChatOpensPartitions.has(partition)) return chatSession;
  const isAllowedMainFrame = (webContents, requestingUrl, isMainFrame) => Boolean(
    isMainFrame === true
      && tabs?.hasWebContents(webContents)
      && isSupportedChatOpensUrl(requestingUrl)
  );
  // [FIX] 权限策略从「全部拒绝」改为「仅放行剪贴板」。
  // 背景：站点消息上的「复制」按钮走 navigator.clipboard.writeText()，
  // Electron 会先做剪贴板权限检查；原先一刀切拒绝导致复制必然失败，
  // 页面弹出 "Failed to copy to clipboard."。其余权限（通知、媒体等）维持拒绝。
  chatSession.setPermissionRequestHandler((webContents, permission, callback, details = {}) => {
    callback(ALLOWED_PERMISSIONS.has(permission)
      && isAllowedMainFrame(webContents, details.requestingUrl, details.isMainFrame));
  });
  if (typeof chatSession.setPermissionCheckHandler === 'function') {
    chatSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details = {}) => (
      ALLOWED_PERMISSIONS.has(permission)
      && isAllowedMainFrame(webContents, requestingOrigin, details.isMainFrame)
    ));
  }
  // [FIX] 伪装成标准 Chrome 浏览器。
  // 背景：Electron 默认 UA 里带「Electron/44.7.0」和应用名，ChatOpens 一眼识别出
  // 这不是正常浏览器，随后出现一整串问题：发送被判「验证失败」、模型对改写指令
  // 敷衍回应（「收到~」）、页面禁止复制/右键并弹红色提示。
  // 用 Electron 内核对应的 Chrome 版本构造标准 UA，保持版本一致避免兼容性差异。
  try {
    const chromeVersion = process.versions.chrome || '132.0.0.0';
    const standardUA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
    chatSession.setUserAgent(standardUA);
  } catch (error) {
    console.error('JSB 设置站点 UA 失败:', error);
  }
  configuredChatOpensPartitions.add(partition);
  return chatSession;
}

function configureAiProviderSession(providerId) {
  if (providerId === 'chatopens') return configureChatOpensSession();
  if (providerId === 'geminiMirror') return configureChatOpensSession(GEMINI_MIRROR_PARTITION);
  const partition = AI_PROVIDER_PARTITIONS[providerId];
  if (!partition) throw new Error('不支持的 AI 网页会话');
  const providerSession = session.fromPartition(partition);
  if (configuredAiProviderSessions.has(providerId)) return providerSession;
  const isAllowedMainFrame = (webContents, requestingUrl, isMainFrame) => Boolean(
    isMainFrame === true
      && tabs?.hasWebContents(webContents)
      && providerIdForUrl(requestingUrl) === providerId
  );
  providerSession.setPermissionRequestHandler((webContents, permission, callback, details = {}) => {
    callback(ALLOWED_PERMISSIONS.has(permission)
      && isAllowedMainFrame(webContents, details.requestingUrl, details.isMainFrame));
  });
  if (typeof providerSession.setPermissionCheckHandler === 'function') {
    providerSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details = {}) => (
      ALLOWED_PERMISSIONS.has(permission)
      && isAllowedMainFrame(webContents, requestingOrigin, details.isMainFrame)
    ));
  }
  // Preserve Electron's native user agent for official sites. In particular, do not disguise the
  // embedded window as Chrome to get around Google's embedded-browser sign-in protection.
  configuredAiProviderSessions.add(providerId);
  return providerSession;
}

function isAllowedGeneratedImageUrlForProvider(value, providerId) {
  let parsed;
  try { parsed = new URL(value); } catch { return false; }
  const authority = String(value).match(/^https:\/\/([^/?#]*)/i)?.[1];
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port
    || !authority || authority.includes('@') || authority.includes(':') || authority.toLowerCase() !== parsed.host.toLowerCase()) return false;
  const hostname = parsed.hostname.toLowerCase();
  const isOaiImageHost = hostname === 'files.oaiusercontent.com' || hostname.endsWith('.oaiusercontent.com');
  if (providerId === 'gemini') return hostname === 'googleusercontent.com' || hostname.endsWith('.googleusercontent.com');
  if (providerId === 'chatgpt') return isOaiImageHost || hostname === 'oaidalleapiprodscus.blob.core.windows.net'
    || (hostname === 'chatgpt.com' && /\/backend-api\/files(?:\/|$)/i.test(parsed.pathname));
  return providerId === 'chatopens' && (isOaiImageHost || (isSupportedChatOpensUrl(parsed.href)
    && /\/(?:backend-api\/)?(?:estuary\/content|files)(?:\/|$)/i.test(parsed.pathname)));
}

/**
 * [FIX] 站点窗口的内容右键菜单。
 * 背景：Electron 窗口默认没有内容右键菜单（右键无反应），用户无法复制文字、
 * 复制或保存 AI 生成的图片。这里用原生菜单补齐最常用的操作。
 */
async function saveSiteImage(webContents, srcURL) {
  if (!srcURL) return;
  try {
    const result = await dialog.showSaveDialog({
      title: '保存图片',
      defaultPath: 'chatopens-image.png',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
    });
    if (result.canceled || !result.filePath) return;
    if (!webContents || webContents.isDestroyed()) return;
    const savePath = result.filePath;
    const downloadSession = webContents.session;
    let timeout = null;
    let cleanedUp = false;
    function cleanup() {
      if (cleanedUp) return;
      cleanedUp = true;
      if (timeout) clearTimeout(timeout);
      downloadSession.removeListener('will-download', onWillDownload);
      webContents.removeListener?.('destroyed', onDestroyed);
    }
    function onDestroyed() {
      cleanup();
    }
    function onWillDownload(_event, item, downloadWebContents) {
      if (cleanedUp || downloadWebContents !== webContents) return;
      let downloadURL;
      try {
        downloadURL = item?.getURL?.();
      } catch {
        return;
      }
      if (downloadURL !== srcURL) return;
      cleanup();
      try { item.setSavePath(savePath); } catch (error) { console.error('JSB 设置图片保存路径失败:', error); }
    }
    downloadSession.on('will-download', onWillDownload);
    webContents.on?.('destroyed', onDestroyed);
    timeout = setTimeout(cleanup, SAVE_SITE_IMAGE_DOWNLOAD_TIMEOUT_MS);
    try {
      webContents.downloadURL(srcURL);
    } catch (error) {
      cleanup();
      throw error;
    }
  } catch (error) {
    console.error('JSB 图片另存为失败:', error);
  }
}

function showSiteContextMenu(window, params) {
  const webContents = window?.webContents;
  if (!webContents || webContents.isDestroyed()) return;
  const items = [];
  const isImage = params.mediaType === 'image' || params.hasImageContents;
  if (isImage) {
    items.push({
      label: '复制图片',
      click: () => {
        try { webContents.copyImageAt(params.x, params.y); } catch (error) { console.error('JSB 复制图片失败:', error); }
      }
    });
    items.push({ label: '图片另存为…', click: () => { void saveSiteImage(webContents, params.srcURL); } });
    items.push({ type: 'separator' });
  }
  const flags = params.editFlags || {};
  if (flags.canCopy) items.push({ label: '复制', role: 'copy' });
  if (isImage === false && flags.canPaste) items.push({ label: '粘贴', role: 'paste' });
  if (flags.canSelectAll) items.push({ label: '全选', role: 'selectAll' });
  if (!items.length) return;
  Menu.buildFromTemplate(items).popup({ window });
}

function loadCanvasUrl(window, url) {
  try {
    void Promise.resolve(window.loadURL(url)).catch((error) => {
      console.error('JSB 画布加载失败:', error);
    });
  } catch (error) {
    console.error('JSB 画布加载失败:', error);
  }
}

function createCanvasWindow(url = CANVAS_URL) {
  if (!isCanvasUrl(url)) throw new Error('无效的本地画布 URL');
  if (canvasWindow && !canvasWindow.isDestroyed()) {
    loadCanvasUrl(canvasWindow, url);
    focusWindow(canvasWindow);
    return canvasWindow;
  }

  canvasWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: APP_TITLE,
    icon: path.join(CANVAS_ROOT, 'icon-128.png'),
    backgroundColor: '#101216',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload-canvas.js'),
      sandbox: true,
      webSecurity: true
    }
  });
  const createdWindow = canvasWindow;
  const createdWebContents = createdWindow.webContents;
  let canvasExitPreparation = null;
  let allowCanvasClose = false;

  createdWebContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  createdWebContents.on('will-navigate', (event, url) => {
    if (!isCanvasUrl(url)) event.preventDefault();
  });
  createdWindow.once('ready-to-show', () => focusWindow(createdWindow));
  createdWindow.on('focus', () => {
    for (const record of tabs?.records.values() || []) record.active = false;
  });
  createdWindow.on('close', (event) => {
    if (allowCanvasClose) return;
    const otherUserWindows = typeof BrowserWindow.getAllWindows === 'function'
      ? BrowserWindow.getAllWindows().filter((window) => window !== backgroundWindow && window !== createdWindow && !window.isDestroyed())
      : [];
    if (otherUserWindows.length > 0) return;
    event.preventDefault();
    if (canvasExitPreparation) return;
    canvasExitPreparation = (async () => {
      try {
        await createdWebContents.executeJavaScript("window.__jsbCanvasWorkbenchUI?.prepareForShutdown?.()", true);
        allowCanvasClose = true;
        if (!createdWindow.isDestroyed()) createdWindow.close();
      } catch (error) {
        console.error('工作台退出收尾失败；窗口保持打开以保留未完成资料:', error);
        canvasExitPreparation = null;
      }
    })();
  });
  createdWindow.on('closed', () => {
    if (canvasWindow !== createdWindow) return;
    // [FIX] 后台窗口关闭时已做对称清理，画布窗口此前什么都不做，
    // 未决消息要干等 35 秒超时定时器才释放。这里补齐清理并立刻 reject。
    rejectPendingForWebContents(createdWebContents, new Error('画布已关闭'));
    for (const pending of pendingPhotoshopImages.values()) pending.reject(new Error('画布已关闭'));
    void workbenchExportSink.cancelForSender(createdWebContents).catch((error) => {
      console.error('JSB 工作台导出清理失败:', error);
    });
    void workbenchBackupSink.cancelForSender(createdWebContents).catch((error) => {
      console.error('JSB 便携备份清理失败:', error);
    });
    canvasWindow = null;
    quitWhenNoUserWindowsRemain();
  });
  loadCanvasUrl(createdWindow, url);
  return createdWindow;
}

function createBackgroundWindow() {
  backgroundWindow = new BrowserWindow({
    width: 8,
    height: 8,
    show: false,
    title: `${APP_TITLE}后台`,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload-canvas.js'),
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  });
  const createdWindow = backgroundWindow;
  const createdWebContents = createdWindow.webContents;
  createdWindow.on('closed', () => {
    if (backgroundWindow !== createdWindow) return;
    backgroundReady = false;
    backgroundWindow = null;
    rejectPendingForWebContents(createdWebContents, new Error('桌面后台已关闭'));
  });
  backgroundWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return backgroundWindow.loadURL('jsb://canvas/desktop-background.html');
}

function quitWhenNoUserWindowsRemain() {
  setImmediate(() => {
    const userWindows = BrowserWindow.getAllWindows().filter((window) => window !== backgroundWindow);
    if (userWindows.length === 0 && process.platform !== 'darwin') app.quit();
  });
}

function storageArea(name) {
  if (!['local', 'session'].includes(name)) throw new Error('无效的存储区域');
  return storage[name];
}

function savePathParts(filename) {
  const parts = String(filename || 'download').replace(/\\/g, '/').split('/');
  const safe = parts.filter((part) => part && part !== '.' && part !== '..').map((part) => part.replace(/[<>:"|?*\x00-\x1f]/g, '_'));
  return safe.length ? safe : ['download'];
}

async function downloadFile(options = {}) {
  const url = String(options.url || '');
  let bytes;
  if (options.bytes instanceof ArrayBuffer || ArrayBuffer.isView(options.bytes)) {
    // [FIX] 直接传入字节时此前没有任何体积上限，异常调用可能写满用户磁盘。
    if (options.bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('文件过大，已取消下载');
    bytes = Buffer.from(options.bytes instanceof ArrayBuffer ? options.bytes : options.bytes.buffer, options.bytes.byteOffset || 0, options.bytes.byteLength);
  } else {
    let parsedUrl;
    try { parsedUrl = new URL(url); } catch { throw new Error('只支持 HTTPS、data 图片或画布导出文件下载'); }
    if (!['https:', 'data:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
      throw new Error('只支持 HTTPS、data 图片或画布导出文件下载');
    }
    const timeoutMs = Math.max(1, Math.min(Number(options.timeoutMs) || 20_000, 60_000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let body = null;
    let reader = null;
    let streamEnded = false;
    try {
      const response = await fetch(url, { signal: controller.signal, redirect: 'manual' });
      body = response.body;
      if (!response.ok) throw new Error(`下载失败：${response.status}`);
      const contentLength = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_DOWNLOAD_BYTES) throw new Error('文件过大，已取消下载');
      if (!response.body?.getReader) throw new Error('下载响应不可读');
      reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const result = await reader.read();
        if (result.done) {
          streamEnded = true;
          break;
        }
        const chunk = result.value instanceof Uint8Array ? result.value : new Uint8Array(result.value);
        total += chunk.byteLength;
        if (total > MAX_DOWNLOAD_BYTES) throw new Error('文件过大，已取消下载');
        chunks.push(Buffer.from(chunk));
      }
      bytes = Buffer.concat(chunks, total);
    } finally {
      clearTimeout(timer);
      if (reader) {
        if (!streamEnded) {
          try { await reader.cancel(); } catch (error) { console.error('JSB 取消下载读取失败:', error); }
        }
        try { reader.releaseLock(); } catch (error) { console.error('JSB 释放下载读取失败:', error); }
      } else if (body?.cancel) {
        try { await body.cancel(); } catch (error) { console.error('JSB 取消下载响应体失败:', error); }
      }
    }
  }
  const parts = savePathParts(options.filename);
  const filename = parts.at(-1);
  let destination;
  if (options.saveAs) {
    const owner = canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : backgroundWindow;
    const result = await dialog.showSaveDialog(owner, {
      defaultPath: path.join(app.getPath('downloads'), filename)
    });
    if (result.canceled || !result.filePath) return undefined;
    destination = result.filePath;
  } else {
    destination = path.resolve(app.getPath('downloads'), ...parts);
    const root = path.resolve(app.getPath('downloads'));
    const relative = path.relative(root, destination);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('下载路径无效');
  }
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.writeFile(destination, bytes);
  return Math.floor(Date.now() / 1000);
}

function emitBackgroundEvent(channel, ...args) {
  if (backgroundWindow && !backgroundWindow.isDestroyed()) backgroundWindow.webContents.send(channel, ...args);
}

// 与内置 Gemini 共用分区。仅用于已登录后的手动纯文本对照，不注册 DesktopTabs。
let geminiComparison = null;
function openGeminiComparison() {
  if (geminiComparison && !geminiComparison.isDestroyed()) {
    focusWindow(geminiComparison);
    return;
  }
  const win = new BrowserWindow({
    title: 'Gemini 对照窗口 · 无画境脚本 · 仅手动测试',
    width: 1280, height: 900, show: true,
    webPreferences: {
      partition: AI_PROVIDER_PARTITIONS.gemini,
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, backgroundThrottling: false
    }
  });
  geminiComparison = win;
  win.setMenu(null);
  win.on('page-title-updated', event => event.preventDefault());
  win.once('closed', () => {
    if (geminiComparison === win) geminiComparison = null;
    quitWhenNoUserWindowsRemain();
  });
  const page = win.webContents;
  let warned = false;
  const notice = message => {
    if (warned || win.isDestroyed()) return;
    warned = true;
    void dialog.showMessageBox(win, { type: 'info', message, buttons: ['知道了'] })
      .catch(() => {});
  };
  const protect = (event, url, _inPlace, mainFrame) => {
    if (event.isMainFrame === false || mainFrame === false) return;
    const target = event.url || url;
    if (providerIdForUrl(target) === 'gemini') return;
    event.preventDefault();
    notice('对照窗口只允许 Gemini 官网主页面，不用于登录或打开外链。没有有效的内置登录时，请改用系统浏览器。');
  };
  page.on('will-navigate', protect);
  page.on('will-redirect', protect);
  page.on('will-attach-webview', event => event.preventDefault());
  page.setWindowOpenHandler(() => {
    notice('对照窗口不允许弹窗。请在已登录状态下测试纯文字。');
    return { action: 'deny' };
  });
  void win.loadURL('https://gemini.google.com/app').catch(error => {
    const code = Number.isInteger(error?.errno) ? String(error.errno) : '未知';
    notice('对照窗口未能加载 Gemini，错误编号 ' + code + '。请核对内置登录状态及网络。');
  });
}

function buildApplicationMenu() {
  const taskMenu = [...contextMenuItems.values()].map((item) => ({
    label: item.title,
    click: () => emitBackgroundEvent('jsb:context-menus:clicked', { menuItemId: item.id })
  }));
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开画布', click: () => createCanvasWindow() },
        { label: 'Gemini 对照窗口（无画境脚本）', click: openGeminiComparison },
        { type: 'separator' },
        { role: 'quit', label: '退出' }
      ]
    },
    {
      label: 'ChatOpens',
      submenu: [{ label: '打开 ChatOpens', click: () => tabs?.api.create({ url: DEFAULT_CHATOPENS_URL, active: true }) }]
    },
    ...(taskMenu.length ? [{ label: '任务', submenu: taskMenu }] : []),
    { role: 'viewMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function assertBackgroundSender(event) {
  if (!isBackgroundSender(event.sender)) throw new Error('仅桌面后台可调用此服务');
}

function assertCanvasSender(event) {
  if (!isCanvasSender(event.sender)) throw new Error('仅本地画布可调用此服务');
}

/**
 * 统一包装 ipcMain.handle：记录异常日志后再向上抛。
 * 主进程此前对任何 handler 异常都没有日志，排查后台/画布通信问题时全靠猜。
 */
function handleChannel(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...args);
    } catch (error) {
      console.error(`JSB IPC ${channel} failed:`, error);
      throw error;
    }
  });
}

let geminiBridge;
async function handleGeminiBrowser(event, action, data) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error('仅允许本地主页面');
  if (action === 'decision') {
    assertCanvasSender(event);
    if (!isCanvasUrl(event.senderFrame.url) || !geminiBridge) throw new Error('任务未就绪');
    if (data.approved !== true) return geminiBridge.tasks.reject(data.id);
    geminiBridge.tasks.approve(data.id);
    return;
  }
  assertBackgroundSender(event);
  if (action === 'open') {
    const { conversation } = require('./platform/gemini-tasks');
    await shell.openExternal(conversation(data.target));
    return { opened: true };
  }
  if (action === 'revoke') {
    geminiBridge?.tasks.revoke(data.key, data.runId);
    return;
  }
  if (action !== 'prepare') throw new Error('不支持的联动操作');
  if (!geminiBridge) {
    geminiBridge = require('./platform/gemini-pipe').createBridge(message =>
      sendToBackground(message, { id: 'jsb-desktop', geminiBrowser: true }));
  }
  await geminiBridge.start();
  const id = geminiBridge.tasks.prepare(data);
  try {
    const { prompt, images, mode, target } = data;
    const response = await sendToCanvas({ type: 'GEMINI_BROWSER_PREVIEW', id, prompt, images, mode, target },
      { id: 'jsb-desktop', geminiBrowser: true });
    if (!response?.displayed) throw new Error('画布未显示任务预览，请打开主画布');
  } catch (error) {
    geminiBridge.tasks.revoke(data.key, data.runId);
    throw error;
  }
}

function registerIpc() {
  handleChannel('jsb:gemini-browser', handleGeminiBrowser);
  handleChannel('jsb:open-chatopens', (event) => {
    assertCanvasSender(event);
    return tabs.api.create({ url: DEFAULT_CHATOPENS_URL, active: true });
  });

  handleChannel('jsb:runtime:send', (event, message) => {
    if (isBackgroundSender(event.sender)) return sendToCanvas(message, { id: 'jsb-desktop' });
    assertCanvasSender(event);
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !isCanvasUrl(frame.url)) {
      throw new Error('仅本地画布主页面可调用此服务');
    }
    return sendToBackground(message, { id: 'jsb-desktop', url: frame.url, frameId: 0 });
  });

  handleChannel('jsb:photoshop:status', (event) => {
    assertCanvasSender(event);
    return getPhotoshopStatus();
  });
  handleChannel('jsb:photoshop:transfer-begin', (event, metadata) => {
    assertCanvasSender(event);
    if (!photoshopBridgeStarted || !photoshopBridge) throw new Error(photoshopBridgeError || '本机 Photoshop 桥接服务不可用');
    return photoshopBridge.beginImageTransfer(metadata);
  });
  handleChannel('jsb:photoshop:transfer-chunk', (event, payload) => {
    assertCanvasSender(event);
    if (!photoshopBridgeStarted || !photoshopBridge) throw new Error(photoshopBridgeError || '本机 Photoshop 桥接服务不可用');
    return photoshopBridge.sendImageChunk(payload);
  });
  handleChannel('jsb:photoshop:transfer-finish', (event, requestId) => {
    assertCanvasSender(event);
    if (!photoshopBridgeStarted || !photoshopBridge) throw new Error(photoshopBridgeError || '本机 Photoshop 桥接服务不可用');
    return photoshopBridge.finishImageTransfer(requestId);
  });
  handleChannel('jsb:photoshop:transfer-cancel', (event, requestId, error) => {
    assertCanvasSender(event);
    if (!photoshopBridgeStarted || !photoshopBridge) throw new Error(photoshopBridgeError || '本机 Photoshop 桥接服务不可用');
    return photoshopBridge.cancelImageTransfer(requestId, error);
  });
  handleChannel('jsb:photoshop:send-image', (event, image) => {
    assertCanvasSender(event);
    if (!photoshopBridgeStarted || !photoshopBridge) throw new Error(photoshopBridgeError || '本机 Photoshop 桥接服务不可用');
    return photoshopBridge.sendImage(image);
  });
  ipcMain.on('jsb:photoshop:image-response', (event, payload) => {
    if (!isCanvasSender(event.sender)) return;
    const { requestId, response } = payload || {};
    if (typeof requestId !== 'string') return;
    const pending = pendingPhotoshopImages.get(requestId);
    if (pending) pending.resolve(response);
  });

  // [FIX P1] 解构默认值只在实参为 undefined 时生效，传 null 会抛 TypeError。
  // 这里是 ipcMain.on（无 Promise 通道），异常会成为主进程未捕获异常。
  ipcMain.on('jsb:runtime:response', (event, payload) => {
    const { requestId, response } = payload || {};
    if (!requestId) return;
    const pending = pendingRuntimeMessages.get(requestId);
    if (!pending || pending.window !== event.sender) return;
    clearTimeout(pending.timer);
    pendingRuntimeMessages.delete(requestId);
    pending.resolve(response);
  });

  ipcMain.on('jsb:background:ready', (event) => {
    if (!isBackgroundSender(event.sender)) return;
    backgroundReady = true;
    for (const alarm of pendingAlarms.splice(0)) emitBackgroundEvent('jsb:alarm:fire', alarm);
  });
  ipcMain.on('jsb:background:failed', (event, message) => {
    if (isBackgroundSender(event.sender)) console.error('JSB background startup failed:', message);
  });

  handleChannel('jsb:storage:get', (event, area, keys) => {
    if (!isTrustedCanvasRuntimeSender(event.sender) && !tabs.hasWebContents(event.sender)) throw new Error('未授权存储访问');
    return storageArea(area).get(keys);
  });
  handleChannel('jsb:storage:set', (event, area, values) => {
    if (!isTrustedCanvasRuntimeSender(event.sender) && !tabs.hasWebContents(event.sender)) throw new Error('未授权存储访问');
    return storageArea(area).set(values);
  });
  handleChannel('jsb:storage:remove', (event, area, keys) => {
    if (!isTrustedCanvasRuntimeSender(event.sender) && !tabs.hasWebContents(event.sender)) throw new Error('未授权存储访问');
    return storageArea(area).remove(keys);
  });

  handleChannel('jsb:site:send-message', (event, message) => {
    const record = tabs.recordForWebContents(event.sender);
    if (!record || !isSupportedAiWebsiteUrl(record.window.webContents.getURL())) throw new Error('未授权的 AI 网页消息');
    return sendToBackground(message, {
      id: 'jsb-desktop',
      tab: { id: record.id, windowId: record.id, url: record.window.webContents.getURL(), siteId: record.siteId }
    });
  });
  handleChannel('jsb:site:storage-get', (event, area, keys) => {
    const record = tabs.recordForWebContents(event.sender);
    if (!record || !isSupportedAiWebsiteUrl(record.window.webContents.getURL())) throw new Error('未授权 AI 网页存储访问');
    return storageArea(area).get(keys);
  });
  handleChannel('jsb:site:storage-set', (event, area, values) => {
    const record = tabs.recordForWebContents(event.sender);
    if (!record || !isSupportedAiWebsiteUrl(record.window.webContents.getURL())) throw new Error('未授权 AI 网页存储访问');
    return storageArea(area).set(values);
  });
  handleChannel('jsb:site:storage-remove', (event, area, keys) => {
    const record = tabs.recordForWebContents(event.sender);
    if (!record || !isSupportedAiWebsiteUrl(record.window.webContents.getURL())) throw new Error('未授权 AI 网页存储访问');
    return storageArea(area).remove(keys);
  });
  ipcMain.on('jsb:site:runtime-response', (event, request) => {
    const record = tabs.recordForWebContents(event.sender);
    if (record && isSupportedAiWebsiteUrl(record.window.webContents.getURL())) tabs.respond(record.id, request);
  });

  handleChannel('jsb:tabs:call', (event, method, ...args) => {
    assertBackgroundSender(event);
    if (method === 'groupQuery') return [];
    if (method === 'groupUpdate') return { id: args[0], ...args[1] };
    if (method === 'executeScript') {
      const details = args[0] || {};
      return tabs.api.executeScript(details.target?.tabId, details);
    }
    const allowed = new Set(['create', 'get', 'query', 'update', 'reload', 'remove', 'sendMessage', 'group']);
    if (!allowed.has(method)) throw new Error('不支持的标签页操作');
    return tabs.api[method](...args);
  });
  handleChannel('jsb:alarms:call', (event, method, ...args) => {
    assertBackgroundSender(event);
    return alarms.call(method, ...args);
  });
  handleChannel('jsb:downloads:download', (event, options) => {
    if (!isTrustedCanvasRuntimeSender(event.sender)) throw new Error('未授权下载');
    return downloadFile(options);
  });
  handleChannel('jsb:workbench-export:begin', (event, plan) => {
    assertCanvasSender(event);
    return workbenchExportSink.begin(event.sender, plan);
  });
  handleChannel('jsb:workbench-export:chunk', (event, jobId, assetId, offset, bytes) => {
    assertCanvasSender(event);
    return workbenchExportSink.writeChunk(event.sender, jobId, assetId, offset, bytes);
  });
  handleChannel('jsb:workbench-export:finish-asset', (event, jobId, assetId) => {
    assertCanvasSender(event);
    return workbenchExportSink.finishAsset(event.sender, jobId, assetId);
  });
  handleChannel('jsb:workbench-export:finish', (event, jobId) => {
    assertCanvasSender(event);
    return workbenchExportSink.finish(event.sender, jobId);
  });
  handleChannel('jsb:workbench-export:cancel', (event, jobId) => {
    assertCanvasSender(event);
    return workbenchExportSink.cancel(event.sender, jobId, 'user-cancelled');
  });
  handleChannel('jsb:workbench-backup:export-begin', (event, request) => {
    assertCanvasSender(event);
    return workbenchBackupSink.beginExport(event.sender, request);
  });
  handleChannel('jsb:workbench-backup:export-chunk', (event, jobId, filePath, offset, bytes) => {
    assertCanvasSender(event);
    return workbenchBackupSink.writeChunk(event.sender, jobId, filePath, offset, bytes);
  });
  handleChannel('jsb:workbench-backup:export-file-finish', (event, jobId, filePath) => {
    assertCanvasSender(event);
    return workbenchBackupSink.finishFile(event.sender, jobId, filePath);
  });
  handleChannel('jsb:workbench-backup:export-finish', (event, jobId) => {
    assertCanvasSender(event);
    return workbenchBackupSink.finishExport(event.sender, jobId);
  });
  handleChannel('jsb:workbench-backup:export-cancel', (event, jobId) => {
    assertCanvasSender(event);
    return workbenchBackupSink.cancelExport(event.sender, jobId);
  });
  handleChannel('jsb:workbench-backup:restore-begin', (event) => {
    assertCanvasSender(event);
    return workbenchBackupSink.beginRestore(event.sender);
  });
  handleChannel('jsb:workbench-backup:restore-chunk', (event, restoreId, fileId, offset) => {
    assertCanvasSender(event);
    return workbenchBackupSink.readChunk(event.sender, restoreId, fileId, offset);
  });
  handleChannel('jsb:workbench-backup:restore-finish', (event, restoreId) => {
    assertCanvasSender(event);
    return workbenchBackupSink.finishRestore(event.sender, restoreId);
  });
  handleChannel('jsb:workbench-backup:restore-cancel', (event, restoreId) => {
    assertCanvasSender(event);
    return workbenchBackupSink.cancelRestore(event.sender, restoreId);
  });
  handleChannel('jsb:workbench-backup:hash-begin', (event, totalBytes) => {
    assertCanvasSender(event);
    return workbenchBackupSink.beginHash(event.sender, totalBytes);
  });
  handleChannel('jsb:workbench-backup:hash-chunk', (event, hashId, offset, bytes) => {
    assertCanvasSender(event);
    return workbenchBackupSink.writeHashChunk(event.sender, hashId, offset, bytes);
  });
  handleChannel('jsb:workbench-backup:hash-finish', (event, hashId) => {
    assertCanvasSender(event);
    return workbenchBackupSink.finishHash(event.sender, hashId);
  });
  handleChannel('jsb:workbench-backup:hash-cancel', (event, hashId) => {
    assertCanvasSender(event);
    return workbenchBackupSink.cancelHash(event.sender, hashId);
  });
  handleChannel('jsb:auto-backup:select-directory', (event) => {
    assertCanvasSender(event);
    return autoBackupSink.selectDirectory(event.sender);
  });
  handleChannel('jsb:auto-backup:check-objects', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.checkObjects(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:begin', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.begin(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:write-object-chunk', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.writeObjectChunk(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:finish-object', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.finishObject(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:write-snapshot-json', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.writeSnapshotJson(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:finish', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.finish(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:cancel', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.cancel(event.sender, payload);
  });
  handleChannel('jsb:auto-backup:list-snapshots', (event, payload) => {
    assertCanvasSender(event);
    return autoBackupSink.listSnapshots(event.sender, payload);
  });
  handleChannel('jsb:storage-cleaner:scan-temp', (event) => {
    assertCanvasSender(event);
    return tempCacheCleaner.scanTemp();
  });
  handleChannel('jsb:storage-cleaner:clean-temp', (event, payload) => {
    assertCanvasSender(event);
    return tempCacheCleaner.cleanTemp(payload);
  });
  handleChannel('jsb:watch-folder:select-directory', (event) => {
    assertCanvasSender(event);
    return watchFolderService.selectDirectory();
  });
  handleChannel('jsb:watch-folder:get-status', (event) => {
    assertCanvasSender(event);
    return watchFolderService.getStatus();
  });
  handleChannel('jsb:watch-folder:set-config', (event, payload) => {
    assertCanvasSender(event);
    return watchFolderService.setConfig(payload);
  });
  handleChannel('jsb:watch-folder:file-ack', (event, payload) => {
    assertCanvasSender(event);
    if (payload && payload.ok === false) {
      console.warn('JSB watch-folder ingest failed:', payload.filePath, payload.error || '');
    }
    return { ok: true };
  });
  handleChannel('jsb:updater:get-status', (event) => {
    assertCanvasSender(event);
    if (!autoUpdaterService) throw new Error('自动更新服务尚未就绪。');
    return autoUpdaterService.getStatus();
  });
  handleChannel('jsb:updater:set-channel', (event, channel) => {
    assertCanvasSender(event);
    if (!autoUpdaterService) throw new Error('自动更新服务尚未就绪。');
    return autoUpdaterService.setChannel(channel);
  });
  handleChannel('jsb:updater:check', (event) => {
    assertCanvasSender(event);
    if (!autoUpdaterService) throw new Error('自动更新服务尚未就绪。');
    return autoUpdaterService.checkForUpdates();
  });
  handleChannel('jsb:updater:download', (event) => {
    assertCanvasSender(event);
    if (!autoUpdaterService) throw new Error('自动更新服务尚未就绪。');
    return autoUpdaterService.downloadUpdate();
  });
  handleChannel('jsb:updater:install', (event, payload) => {
    assertCanvasSender(event);
    if (!autoUpdaterService) throw new Error('自动更新服务尚未就绪。');
    return autoUpdaterService.installUpdate(payload || {});
  });
  handleChannel('jsb:diagnostics:export-bundle', (event, payload) => {
    assertCanvasSender(event);
    if (!diagnosticBundleSink) throw new Error('本地诊断包导出服务尚未就绪。');
    return diagnosticBundleSink.exportBundle(payload || {});
  });
  handleChannel('jsb:network:fetch', async (event, url, options = {}) => {
    assertBackgroundSender(event);
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('图片地址无效'); }
    const providerId = ['chatopens', 'gemini', 'chatgpt'].includes(options.providerId)
      ? options.providerId
      : providerIdForUrl(options.pageUrl) || (isAllowedGeneratedImageUrlForProvider(parsed.href, 'chatopens') ? 'chatopens' : '');
    const isAllowedImageUrl = (candidate) => isAllowedGeneratedImageUrlForProvider(candidate.href, providerId);
    if (!providerId || !isAllowedImageUrl(parsed)) throw new Error('图片地址与当前 AI 网页不匹配');
    const sessionId = providerId === 'chatopens' && options.sessionId === 'geminiMirror' ? 'geminiMirror' : providerId;

    const credentials = options.credentials === 'include' ? 'include' : 'omit';
    // [清理] 原先这里还有一段 `credentials === 'include' && !isChatOpensImage && !isOaiImageHost`
    // 的校验：上面的 isAllowedImageUrl 已保证两者之一必成立，属于永远不可达的死分支，已删除。
    const timeoutMs = Math.max(1, Math.min(Number(options.timeoutMs) || 20_000, 60_000));
    const maxBytes = Math.max(1, Math.min(Number(options.maxBytes) || 20 * 1024 * 1024, 20 * 1024 * 1024));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let reader = null;
    let streamEnded = false;
    try {
      let response;
      let currentUrl = parsed.href;
      for (let hop = 0; hop <= 5; hop += 1) {
        response = await configureAiProviderSession(sessionId).fetch(currentUrl, {
          method: 'GET',
          credentials,
          redirect: 'manual',
          signal: controller.signal
        });
        if (![301, 302, 303, 307, 308].includes(response.status) || options.redirect === 'manual') break;
        const location = response.headers.get('location');
        if (!location || hop === 5) throw new Error('图片地址重定向次数过多');
        const nextUrl = new URL(location, currentUrl);
        if (!isAllowedImageUrl(nextUrl)) throw new Error('图片跳转到了不支持的域名');
        currentUrl = nextUrl.href;
      }
      const contentLength = Number(response.headers.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        controller.abort();
        throw new Error('图片内容过大');
      }
      let body;
      if (response.body?.getReader) {
        reader = response.body.getReader();
        const chunks = [];
        let totalBytes = 0;
        while (true) {
          const result = await reader.read();
          if (result.done) {
            streamEnded = true;
            break;
          }
          const chunk = result.value instanceof Uint8Array ? result.value : new Uint8Array(result.value);
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) throw new Error('图片内容过大');
          chunks.push(chunk);
        }
        body = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else if (response.body) {
        throw new Error('图片响应不可读');
      } else {
        body = new Uint8Array(0);
      }
      return {
        status: response.status,
        headers: {
          'content-type': response.headers.get('content-type') || 'application/octet-stream',
          'content-length': String(body.byteLength)
        },
        body
      };
    } finally {
      if (reader) {
        if (!streamEnded) {
          try { await reader.cancel(); } catch {}
        }
        try { reader.releaseLock(); } catch {}
      }
      clearTimeout(timer);
    }
  });
  handleChannel('jsb:notifications:call', (event, method, id, options) => {
    assertBackgroundSender(event);
    if (method === 'clear') return notifications.clear(id);
    if (method === 'create') return notifications.create(id, { title: options?.title || APP_TITLE, message: options?.message });
    throw new Error('不支持的通知操作');
  });
  handleChannel('jsb:context-menus:call', (event, method, item) => {
    assertBackgroundSender(event);
    if (method === 'removeAll') contextMenuItems.clear();
    else if (method === 'create' && item && item.id != null) contextMenuItems.set(item.id, item);
    else throw new Error('不支持的菜单操作');
    buildApplicationMenu();
  });
}

/**
 * 等待后台窗口就绪。
 * [FIX] 旧实现用 25ms 的 setInterval 轮询（最多 2400 次），且窗口若在轮询启动前
 * 就已 ready 会白白进入轮询。这里改为事件驱动 + 超时竞态，逻辑更直白也更省资源。
 * @param {number} timeoutMs 超时毫秒数
 * @returns {Promise<boolean>} 是否在超时前就绪
 */
function waitForBackgroundReady(timeoutMs) {
  if (backgroundReady) return Promise.resolve(true);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ipcMain.removeListener('jsb:background:ready', onReady);
      reject(new Error('桌面后台启动超时'));
    }, timeoutMs);
    const onReady = () => {
      if (!backgroundReady) return;
      clearTimeout(timer);
      ipcMain.removeListener('jsb:background:ready', onReady);
      resolve(true);
    };
    ipcMain.on('jsb:background:ready', onReady);
  });
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.setName(resolveDesktopAppName(app.getVersion(), LEGACY_APP_NAME, app.getName()));
  // Special Electron paths are set synchronously here; only legacy profile migration remains async.
  const packagedPathsConfigured = configurePackagedAppPaths(app, process);
  registerJsbScheme();
  app.on('second-instance', () => focusWindow(canvasWindow));
  packagedPathsConfigured.then(() => app.whenReady()).then(async () => {
    registerCanvasProtocol();
    const userDataPath = app.getPath('userData');
    const crashesDirectory = path.join(app.getPath('temp'), 'crashes');
    configureLocalCrashReporter({
      app,
      crashReporter,
      crashesDirectory,
      productName: APP_TITLE
    });
    autoUpdaterService = createAutoUpdaterService({
      app,
      userDataPath,
      emitStatus: (status) => {
        if (canvasWindow && !canvasWindow.isDestroyed()) {
          canvasWindow.webContents.send('jsb:updater:status', status);
        }
      }
    });
    diagnosticBundleSink = createDiagnosticBundleSink({
      app,
      dialog,
      getOwner: () => canvasWindow && !canvasWindow.isDestroyed() ? canvasWindow : undefined,
      getCrashesDirectory: () => crashesDirectory,
      getUpdaterStatus: () => autoUpdaterService?.getStatus() || null
    });
    storage = new DesktopStorage(path.join(userDataPath, 'extension-storage.json'));
    await storage.ready;
    storage.onChanged.addListener(broadcastStorageChange);
    alarms = new DesktopAlarms(path.join(userDataPath, 'alarms.json'), (alarm) => {
      if (backgroundReady) emitBackgroundEvent('jsb:alarm:fire', alarm);
      else pendingAlarms.push(alarm);
    });
    await alarms.restore();
    Object.keys(AI_PROVIDER_PARTITIONS).forEach((providerId) => configureAiProviderSession(providerId));
    tabs = new DesktopTabs({
      BrowserWindow,
      preloadPath: path.join(__dirname, 'preload-site.js'),
      runtimeRoot: CANVAS_ROOT,
      openCanvas: (url) => createCanvasWindow(url),
      showContextMenu: showSiteContextMenu
    });
    tabs.onRemoved.addListener((tabId, info) => {
      emitBackgroundEvent('jsb:tabs:removed', tabId, info);
      quitWhenNoUserWindowsRemain();
    });
    tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      emitBackgroundEvent('jsb:tabs:updated', tabId, changeInfo, tab);
    });
    registerIpc();
    photoshopBridge = new PhotoshopBridge({ onImage: deliverPhotoshopImage, authorizeConnection: authorizePhotoshopPlugin });
    photoshopBridge.on('status', broadcastPhotoshopStatus);
    photoshopBridge.on('client-error', (error) => console.error('Photoshop bridge client error:', error));
    photoshopBridge.on('server-error', (error) => console.error('Photoshop bridge server error:', error));
    try {
      await photoshopBridge.start();
      photoshopBridgeStarted = true;
    } catch (error) {
      photoshopBridgeError = `本机 Photoshop 桥接服务启动失败：${error.message}`;
      console.error(photoshopBridgeError);
    }
    buildApplicationMenu();
    await createBackgroundWindow();
    try {
      await waitForBackgroundReady(BACKGROUND_READY_TIMEOUT_MS);
    } catch (error) {
      // [升级] 后台起不来时旧实现直接弹框退出，用户只能反复重装。
      // 现在先问一次：允许在后台窗口重建后继续使用（画布本身不依赖后台启动成功）。
      console.error('JSB background startup failed:', error);
      const choice = dialog.showMessageBoxSync({
        type: 'error',
        buttons: ['重试启动后台', '继续打开画布', '退出'],
        defaultId: 0,
        cancelId: 2,
        title: APP_TITLE,
        message: '后台服务启动失败',
        detail: `${error.message}\n\n后台负责任务队列与图片抓取。选择「继续打开画布」可在没有后台的情况下使用画布，但暂时无法运行生图任务。`
      });
      if (choice === 2) {
        app.quit();
        return;
      }
      if (choice === 0) {
        backgroundReady = false;
        if (backgroundWindow && !backgroundWindow.isDestroyed()) backgroundWindow.close();
        await createBackgroundWindow();
        await waitForBackgroundReady(BACKGROUND_READY_TIMEOUT_MS);
      }
    }
    if (backgroundReady) {
      const bridge = createAgentTestBridge({
        handlers: agentTestBridgeHandlers,
        tokenFilePath: path.join(
          isPreviewRelease(app.getVersion()) ? app.getPath('temp') : SYSTEM_TEMP_DIRECTORY,
          'huajing-ai-canvas-agent-test', 'endpoint.json'
        )
      });
      try {
        await bridge.start();
        agentTestBridge = bridge;
      } catch (error) {
        console.error('Agent test bridge startup failed:', error);
      }
    }
    createCanvasWindow();
    app.on('activate', () => createCanvasWindow());
  }).catch((error) => {
    if (error?.code === 'JSB_STORAGE_STRUCTURE_INVALID') {
      console.error('JSB storage structure error:', {
        code: error.code,
        category: error.category,
        location: error.location,
        path: error.storagePath
      });
      dialog.showErrorBox(APP_TITLE, '本地设置或队列文件格式异常，已停止本次启动以保留原文件。请关闭程序，按恢复说明选择已验证备份。');
    } else {
      console.error('JSB Desktop startup failed:', error);
      dialog.showErrorBox(APP_TITLE, `启动失败：${error.message}`);
    }
    app.quit();
  });
  app.on('window-all-closed', quitWhenNoUserWindowsRemain);
  app.on('before-quit', (event) => {
    if (shutdownComplete) return;
    event.preventDefault();
    if (shutdownInProgress) return;
    shutdownInProgress = true;
    const bridges = [photoshopBridge, agentTestBridge, geminiBridge].filter(Boolean);
    void (async () => {
      try {
        await workbenchExportSink.shutdown();
        await workbenchBackupSink.shutdown();
        await autoBackupSink.shutdown();
        await watchFolderService.shutdown();
        photoshopBridge = null;
        agentTestBridge = null;
        photoshopBridgeStarted = false;
        await Promise.all([
          ...bridges.map((bridge) => bridge.close().catch((error) => console.error('Bridge shutdown failed:', error))),
          storage?.close().catch((error) => {
            if (error?.code === 'JSB_STORAGE_STRUCTURE_INVALID') return;
            console.error('Storage shutdown failed:', error);
          })
        ]);
        shutdownComplete = true;
        app.quit();
      } catch (error) {
        console.error('JSB 工作台导出关闭失败:', error);
        shutdownInProgress = false;
      }
    })();
  });
}
