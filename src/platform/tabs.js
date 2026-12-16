'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createEvent } = require('./event.js');

const SITE_WORLD_ID = 1002;

const CHATOPENS_HOSTS = Object.freeze([
  'chatopens.com',
  'chatopens.ai',
  'chatopens.net',
  'chatopens.vip'
]);

const PROVIDER_SITES = Object.freeze({
  chatopens: Object.freeze({ id: 'chatopens', title: 'ChatOpens', partition: 'persist:chatopens' }),
  geminiMirror: Object.freeze({ id: 'chatopens', siteId: 'geminiMirror', title: 'Gemini 镜像', partition: 'persist:geminiMirror' }),
  gemini: Object.freeze({ id: 'gemini', title: 'Gemini', partition: 'persist:gemini' }),
  chatgpt: Object.freeze({ id: 'chatgpt', title: 'ChatGPT', partition: 'persist:chatgpt' })
});

function parseSupportedHttpsUrl(value) {
  if (typeof value !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const authority = value.match(/^https:\/\/([^/?#]*)/i)?.[1];
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password
    || !authority || authority.includes('@') || authority.includes(':')
    || authority.toLowerCase() !== parsed.host.toLowerCase()) return null;
  return parsed;
}

function providerSiteForUrl(value) {
  const parsed = parseSupportedHttpsUrl(value);
  if (!parsed) return null;
  const hostname = parsed.hostname.toLowerCase();
  if (CHATOPENS_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`))) {
    return PROVIDER_SITES.chatopens;
  }
  if (hostname === 'gemini.google.com') return PROVIDER_SITES.gemini;
  if (hostname === 'chatgpt.com') return PROVIDER_SITES.chatgpt;
  return null;
}

function siteForRecord(record) {
  return PROVIDER_SITES[record.siteId]
    || providerSiteForUrl(record.window.webContents.getURL() || record.url);
}

function isUrlForRecordSite(record, value) {
  const site = siteForRecord(record);
  return Boolean(site && providerSiteForUrl(value)?.id === site.id);
}

function isAuthenticationUrlForSite(site, value) {
  const parsed = parseSupportedHttpsUrl(value);
  if (!site || !parsed) return false;
  const hostname = parsed.hostname.toLowerCase();
  if (site.id === 'gemini') return hostname === 'accounts.google.com';
  if (site.id !== 'chatgpt') return false;
  return hostname === 'auth.openai.com'
    || hostname.endsWith('.auth.openai.com')
    || hostname === 'accounts.google.com'
    || hostname === 'login.microsoftonline.com'
    || hostname === 'appleid.apple.com';
}

function isGeminiMirrorSessionPopupUrl(value) {
  const parsed = parseSupportedHttpsUrl(value);
  return Boolean(parsed
    && providerSiteForUrl(value)?.id === 'chatopens'
    && /^\/app(?:\/|$)/i.test(parsed.pathname));
}

function isNavigationUrlForSite(site, value) {
  return Boolean(site && (providerSiteForUrl(value)?.id === site.id || isAuthenticationUrlForSite(site, value)));
}

function isNavigationUrlForRecordSite(record, value) {
  return isNavigationUrlForSite(siteForRecord(record), value);
}

function authenticationPopupHandler(site, preloadPath) {
  return ({ url: targetUrl }) => {
    const isMirrorSessionPopup = site.siteId === 'geminiMirror' && isGeminiMirrorSessionPopupUrl(targetUrl);
    if (!isMirrorSessionPopup && !isAuthenticationUrlForSite(site, targetUrl)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...(isMirrorSessionPopup ? {} : { width: 560, height: 720 }),
        title: isMirrorSessionPopup ? site.title : `${site.title} sign in`,
        webPreferences: {
          ...(isMirrorSessionPopup && preloadPath ? { preload: preloadPath } : {}),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          backgroundThrottling: false,
          partition: site.partition
        }
      }
    };
  };
}

function configureAuthenticationPopup(webContents, site, preloadPath, onPopup) {
  webContents.on('will-navigate', (event, targetUrl) => {
    if (!isNavigationUrlForSite(site, targetUrl)) event.preventDefault();
  });
  webContents.on('will-redirect', (event, targetUrl) => {
    if (!isNavigationUrlForSite(site, targetUrl)) event.preventDefault();
  });
  webContents.setWindowOpenHandler(authenticationPopupHandler(site, preloadPath));
  webContents.on('did-create-window', (popupWindow, details) => {
    configureAuthenticationPopup(popupWindow.webContents, site, preloadPath, onPopup);
    onPopup?.(popupWindow, details);
  });
}

function attachSiteConsoleErrorLogger(webContents, record) {
  if (typeof webContents?.on !== 'function') return;
  webContents.on('console-message', (...args) => {
    let isError = false;
    let message = '';
    let line = 0;
    let sourceId = '';
    if (args.length === 1 && args[0] && typeof args[0] === 'object') {
      const details = args[0];
      isError = details.level === 'error';
      message = details.message;
      line = details.lineNumber;
      sourceId = details.sourceId;
    } else {
      const [, level, msg, lineNumber, srcId] = args;
      isError = Number(level) >= 3;
      message = msg;
      line = lineNumber;
      sourceId = srcId;
    }
    if (!isError) return;
    console.error('[SiteConsoleError]', record.siteId, String(message || '').slice(0, 300), sourceId ? `${sourceId}:${line || 0}` : '');
  });
}

function isSupportedChatOpensUrl(value) {
  return providerSiteForUrl(value)?.id === 'chatopens';
}

function isSupportedAiWebsiteUrl(value) {
  return providerSiteForUrl(value) !== null;
}

function providerIdForUrl(value) {
  return providerSiteForUrl(value)?.id;
}

function isCanvasUrl(value) {
  if (typeof value !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'jsb:' || parsed.hostname !== 'canvas' || parsed.pathname !== '/index.html') return false;
  if (parsed.username || parsed.password || parsed.port || parsed.hash) return false;
  const seen = new Set();
  for (const [name, valuePart] of parsed.searchParams) {
    if (!['projectId', 'taskId'].includes(name) || seen.has(name) || !valuePart) return false;
    seen.add(name);
  }
  return true;
}

class DesktopTabs {
  constructor({ BrowserWindow, preloadPath, runtimeRoot, openCanvas, showContextMenu }) {
    this.BrowserWindow = BrowserWindow;
    this.preloadPath = preloadPath;
    this.runtimeRoot = runtimeRoot;
    this.openCanvas = openCanvas;
    // [FIX] Electron 窗口默认没有内容右键菜单，由主进程提供（复制/复制图片/图片另存为）。
    this.showContextMenu = typeof showContextMenu === 'function' ? showContextMenu : null;
    this.records = new Map();
    this.pendingRequests = new Map();
    this.nextId = 1;
    this.onRemoved = createEvent();
    this.onUpdated = createEvent();
    this.injectedScripts = null;
    this.contentShim = null;
  }

  get api() {
    return {
      create: (properties) => this.create(properties),
      get: (tabId) => this.get(tabId),
      query: (queryInfo) => this.query(queryInfo),
      update: (tabId, properties) => this.update(tabId, properties),
      reload: (tabId) => this.reload(tabId),
      remove: (tabIds) => this.remove(tabIds),
      sendMessage: (tabId, message) => this.sendMessage(tabId, message),
      group: async () => 0,
      executeScript: (tabId, details) => this.executeScript(tabId, details),
      onRemoved: this.onRemoved,
      onUpdated: this.onUpdated
    };
  }

  async #loadInjectionSources() {
    if (this.injectedScripts) return this.injectedScripts;
    const manifestPath = path.join(this.runtimeRoot, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    // [FIX] 先构建到局部变量，任一步失败都不会把半份清单缓存进 this.injectedScripts，
    // 否则下一次调用会拿到残缺的注入列表且不再重试。
    const scripts = [];
    for (const contentScript of manifest.content_scripts || []) {
      for (const fileName of contentScript.js || []) {
        const filePath = path.resolve(this.runtimeRoot, fileName);
        const relative = path.relative(this.runtimeRoot, filePath);
        if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
        scripts.push({ fileName, source: await fs.readFile(filePath, 'utf8') });
      }
    }
    this.contentShim = await fs.readFile(path.join(path.dirname(this.preloadPath), 'site', 'chrome-shim.js'), 'utf8');
    this.injectedScripts = scripts;
    return this.injectedScripts;
  }

  async create({ url = 'https://www.chatopens.com/', active = true, siteId } = {}) {
    if (isCanvasUrl(url)) {
      this.openCanvas?.(url);
      return { id: 0, windowId: 0, url, title: '画境 AI 画布', active: true, status: 'complete' };
    }
    if (typeof url === 'string' && url.startsWith('jsb://canvas/')) throw new Error('仅支持打开 ChatOpens HTTPS、Gemini 或 ChatGPT 页面');
    const providerSite = providerSiteForUrl(url);
    if (siteId === 'geminiMirror' && providerSite?.id !== 'chatopens') {
      throw new Error('Gemini 镜像只允许打开 ChatOpens HTTPS 页面');
    }
    const requestedSite = siteId === 'geminiMirror' ? PROVIDER_SITES.geminiMirror : null;
    const site = requestedSite?.id === providerSite?.id ? requestedSite : providerSite;
    if (!site) throw new Error('仅支持打开 ChatOpens HTTPS、Gemini 或 ChatGPT 页面');
    const previousActive = new Map([...this.records.values()].map((record) => [record.id, record.active]));
    if (active) {
      for (const record of this.records.values()) record.active = false;
    }
    const id = this.nextId++;
    const window = new this.BrowserWindow({
      width: 1280,
      height: 900,
      minWidth: 900,
      minHeight: 640,
      show: Boolean(active),
      title: site.title,
      backgroundColor: '#ffffff',
      webPreferences: {
        preload: this.preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
        partition: site.partition
      }
    });
    const record = { id, window, url, title: site.title, siteId: site.siteId || site.id, active: Boolean(active), status: 'loading', injectionPromise: Promise.resolve(false) };
    let creationFailed = false;
    this.records.set(id, record);
    window.webContents.on('will-navigate', (event, targetUrl) => {
      if (!isNavigationUrlForRecordSite(record, targetUrl)) event.preventDefault();
    });
    window.webContents.on('will-redirect', (event, targetUrl) => {
      if (!isNavigationUrlForRecordSite(record, targetUrl)) event.preventDefault();
    });
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    // [FIX] Electron 窗口默认没有内容右键菜单，右键无反应；交给主进程弹出原生菜单。
    if (this.showContextMenu) {
      window.webContents.on('context-menu', (_event, params) => {
        try { this.showContextMenu(window, params); } catch (error) { console.error('ChatOpens context menu failed:', error); }
      });
    }
    configureAuthenticationPopup(window.webContents, site, this.preloadPath,
      (popupWindow, details) => this.#registerGeminiMirrorPopup(record, popupWindow, details, site));
    window.webContents.on('did-start-navigation', (details) => {
      // The tab spinner also covers iframe loads, which do not replace the injected document.
      if (!details.isMainFrame || details.isSameDocument) return;
      record.documentNavigation = (record.documentNavigation || 0) + 1;
      record.status = 'loading';
      this.#emitUpdated(record, { status: 'loading' });
    });
    window.webContents.on('did-navigate', (_event, nextUrl) => {
      if (isUrlForRecordSite(record, nextUrl)) record.url = nextUrl;
    });
    window.webContents.on('page-title-updated', (_event, title) => {
      if (isUrlForRecordSite(record, window.webContents.getURL())) record.title = title || site.title;
    });
    window.webContents.on('did-finish-load', () => {
      void this.#injectAndReport(record);
    });
    attachSiteConsoleErrorLogger(window.webContents, record);
    window.on('closed', () => {
      this.records.delete(id);
      this.#rejectPendingForTab(id, new Error('ChatOpens tab was closed'));
      if (!creationFailed) this.onRemoved.emit(id, { windowId: id, isWindowClosing: true });
    });
    window.on('focus', () => {
      for (const tabRecord of this.records.values()) tabRecord.active = tabRecord.id === id;
    });
    window.once('ready-to-show', () => {
      if (active && !window.isDestroyed()) window.show();
    });
    try {
      await window.loadURL(url);
      if (!await record.injectionPromise) throw new Error(record.lastInjectionError ? `ChatOpens content script injection failed: ${record.lastInjectionError}` : 'ChatOpens content script injection failed');
    } catch (error) {
      creationFailed = true;
      this.records.delete(id);
      try {
        if (!window.isDestroyed()) window.close();
      } catch {
        /* 失败窗口仍需恢复状态，即使 close() 自身也失败 */
      }
      for (const [recordId, activeState] of previousActive) {
        const previousRecord = this.records.get(recordId);
        if (previousRecord) previousRecord.active = activeState;
      }
      throw error;
    }
    return this.get(id);
  }

  #registerGeminiMirrorPopup(parentRecord, popupWindow, details, site) {
    if (parentRecord.siteId !== 'geminiMirror'
      || this.records.get(parentRecord.id) !== parentRecord
      || popupWindow.isDestroyed()
      || !isGeminiMirrorSessionPopupUrl(details?.url)) return;

    const id = this.nextId++;
    const record = {
      id,
      window: popupWindow,
      url: details.url,
      title: site.title,
      siteId: 'geminiMirror',
      active: true,
      status: 'loading',
      injectionPromise: Promise.resolve(false)
    };
    this.records.set(id, record);
    for (const tabRecord of this.records.values()) tabRecord.active = tabRecord.id === id;
    popupWindow.webContents.on('did-start-navigation', (details) => {
      // The tab spinner also covers iframe loads, which do not replace the injected document.
      if (!details.isMainFrame || details.isSameDocument) return;
      record.documentNavigation = (record.documentNavigation || 0) + 1;
      record.status = 'loading';
      this.#emitUpdated(record, { status: 'loading' });
    });
    popupWindow.webContents.on('did-navigate', (_event, nextUrl) => {
      if (isUrlForRecordSite(record, nextUrl)) record.url = nextUrl;
    });
    popupWindow.webContents.on('page-title-updated', (_event, title) => {
      if (isUrlForRecordSite(record, popupWindow.webContents.getURL())) record.title = title || site.title;
    });
    popupWindow.webContents.on('did-finish-load', () => {
      void this.#injectAndReport(record);
    });
    attachSiteConsoleErrorLogger(popupWindow.webContents, record);
    popupWindow.on('closed', () => {
      this.records.delete(id);
      this.#rejectPendingForTab(id, new Error('ChatOpens tab was closed'));
      this.onRemoved.emit(id, { windowId: id, isWindowClosing: true });
    });
    popupWindow.on('focus', () => {
      for (const tabRecord of this.records.values()) tabRecord.active = tabRecord.id === id;
    });
  }

  #injectAndReport(record) {
    const navigation = record.documentNavigation;
    record.status = 'loading';
    record.lastInjectionError = '';
    record.injectionPromise = this.#injectContentScripts(record).then(() => {
      if (record.window.isDestroyed() || record.documentNavigation !== navigation) return false;
      record.status = 'complete';
      this.#emitUpdated(record, { status: 'complete' });
      return true;
    }).catch((error) => {
      record.lastInjectionError = error instanceof Error ? error.message : String(error);
      if (!record.window.isDestroyed() && record.documentNavigation === navigation) {
        record.status = 'error';
        this.#emitUpdated(record, { status: 'error' });
      }
      console.error('ChatOpens content script injection failed:', error);
      return false;
    });
    return record.injectionPromise;
  }

  async #injectContentScripts(record) {
    if (record.window.isDestroyed() || !isUrlForRecordSite(record, record.window.webContents.getURL())) return;
    const scripts = await this.#loadInjectionSources();
    await this.#executeIsolatedScript(record, {
      code: this.contentShim,
      url: 'jsb://canvas/site/chrome-shim.js'
    }, 'chrome-shim.js');
    for (const script of scripts) {
      await this.#executeIsolatedScript(record, {
        code: script.source,
        url: `jsb://canvas/${script.fileName}`
      }, script.fileName);
    }
  }

  get(tabId) {
    const record = this.records.get(Number(tabId));
    if (!record || record.window.isDestroyed()) throw new Error(`Unknown ChatOpens tab: ${tabId}`);
    return this.#toTab(record);
  }

  query(queryInfo = {}) {
    return [...this.records.values()]
      .filter((record) => !record.window.isDestroyed())
      .map((record) => this.#toTab(record))
      .filter((tab) => this.#matchesQuery(tab, queryInfo));
  }

  #matchesQuery(tab, queryInfo) {
    if (typeof queryInfo.active === 'boolean' && tab.active !== queryInfo.active) return false;
    if (typeof queryInfo.title === 'string' && !tab.title.includes(queryInfo.title)) return false;
    if (typeof queryInfo.url === 'string' && !this.#matchesUrl(tab.url, queryInfo.url)) return false;
    if (Array.isArray(queryInfo.url) && !queryInfo.url.some((pattern) => this.#matchesUrl(tab.url, pattern))) return false;
    return true;
  }

  #matchesUrl(value, pattern) {
    if (typeof pattern !== 'string') return false;
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    try {
      return new RegExp(`^${escaped}$`).test(value);
    } catch {
      return false;
    }
  }

  #toTab(record) {
    const window = record.window;
    return {
      id: record.id,
      windowId: record.id,
      siteId: record.siteId,
      url: window.isDestroyed() ? record.url : window.webContents.getURL() || record.url,
      title: record.title,
      active: record.active,
      status: window.isDestroyed() ? 'complete' : record.status || (window.webContents.isLoading() ? 'loading' : 'complete'),
      mutedInfo: { muted: window.isDestroyed() ? false : window.webContents.isAudioMuted() }
    };
  }

  #emitUpdated(record, changeInfo) {
    if (record.window.isDestroyed()) return;
    this.onUpdated.emit(record.id, changeInfo, this.#toTab(record));
  }

  async #executeIsolatedScript(record, script, sourceName) {
    this.#assertInjectionAllowed(record);
    try {
      return await record.window.webContents.executeJavaScriptInIsolatedWorld(SITE_WORLD_ID, [script]);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`注入脚本 ${sourceName} 失败: ${detail}`, { cause: error });
    }
  }

  #assertInjectionAllowed(record) {
    const site = siteForRecord(record);
    if (record.window.isDestroyed() || !isUrlForRecordSite(record, record.window.webContents.getURL())) {
      throw new Error(`仅支持在${site?.title || '当前提供商'}页面注入脚本`);
    }
  }

  async update(tabId, properties = {}) {
    const record = this.records.get(Number(tabId));
    if (!record || record.window.isDestroyed()) throw new Error(`Unknown ChatOpens tab: ${tabId}`);
    if (typeof properties.url === 'string') {
      if (!isUrlForRecordSite(record, properties.url)) throw new Error('仅支持在当前提供商的 HTTPS 页面内导航');
      record.url = properties.url;
      await record.window.loadURL(properties.url);
      if (!await record.injectionPromise) throw new Error(record.lastInjectionError ? `ChatOpens content script injection failed: ${record.lastInjectionError}` : 'ChatOpens content script injection failed');
    }
    if (typeof properties.muted === 'boolean') record.window.webContents.setAudioMuted(properties.muted);
    if (properties.active === true) {
      for (const tabRecord of this.records.values()) tabRecord.active = tabRecord.id === record.id;
      if (record.window.isMinimized()) record.window.restore();
      record.window.show();
      record.window.focus();
    }
    return this.get(tabId);
  }

  async reload(tabId) {
    const record = this.records.get(Number(tabId));
    if (!record || record.window.isDestroyed()) throw new Error(`Unknown ChatOpens tab: ${tabId}`);
    record.window.webContents.reload();
  }

  async remove(tabIds) {
    const values = Array.isArray(tabIds) ? tabIds : [tabIds];
    for (const tabId of values) {
      const record = this.records.get(Number(tabId));
      if (record && !record.window.isDestroyed()) record.window.close();
    }
  }

  async sendMessage(tabId, message, timeoutMs = 5000) {
    const record = this.records.get(Number(tabId));
    if (!record || record.window.isDestroyed()) throw new Error(`Unknown ChatOpens tab: ${tabId}`);
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId);
        reject(new Error('ChatOpens page did not respond'));
      }, timeoutMs);
      this.pendingRequests.set(requestId, { tabId: record.id, resolve, reject, timer });
      try {
        record.window.webContents.send('jsb:site:runtime-request', {
          requestId,
          message,
          sender: { id: 'jsb-desktop' }
        });
      } catch (error) {
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        reject(error);
      }
    });
  }

  respond(tabId, payload) {
    // [FIX P1] 与 main.js 的 IPC 解构同一问题：null 会让解构抛 TypeError。
    const { requestId, response } = payload || {};
    if (!requestId) return false;
    const pending = this.pendingRequests.get(requestId);
    if (!pending || pending.tabId !== Number(tabId)) return false;
    clearTimeout(pending.timer);
    this.pendingRequests.delete(requestId);
    pending.resolve(response);
    return true;
  }

  hasWebContents(webContents) {
    return [...this.records.values()].some((record) => !record.window.isDestroyed() && record.window.webContents === webContents);
  }

  recordForWebContents(webContents) {
    return [...this.records.values()].find((record) => !record.window.isDestroyed() && record.window.webContents === webContents) || null;
  }

  async executeScript(tabId, details = {}) {
    const record = this.records.get(Number(tabId));
    if (!record || record.window.isDestroyed()) throw new Error(`Unknown ChatOpens tab: ${tabId}`);
    this.#assertInjectionAllowed(record);
    const results = [];
    if (Array.isArray(details.files)) {
      await this.#loadInjectionSources();
      await this.#executeIsolatedScript(record, {
        code: this.contentShim,
        url: 'jsb://canvas/site/chrome-shim.js'
      }, 'chrome-shim.js');
      for (const fileName of details.files) {
        const filePath = path.resolve(this.runtimeRoot, fileName);
        const relative = path.relative(this.runtimeRoot, filePath);
        if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('脚本路径无效');
        const code = await fs.readFile(filePath, 'utf8');
        results.push(await this.#executeIsolatedScript(record, {
          code,
          url: `jsb://canvas/${fileName}`
        }, fileName));
      }
      return results.map((result) => ({ result }));
    }
    // [FIX] 原 `typeof details.func === 'function'` 分支不可达：函数无法跨 IPC 序列化，
    // 且 `func.toString() + JSON.stringify(args)` 拼接出的代码存在注入面，直接移除。
    return [];
  }

  #rejectPendingForTab(tabId, error) {
    for (const [requestId, pending] of this.pendingRequests) {
      if (pending.tabId !== tabId) continue;
      clearTimeout(pending.timer);
      this.pendingRequests.delete(requestId);
      pending.reject(error);
    }
  }
}

module.exports = {
  DesktopTabs,
  SITE_WORLD_ID,
  isCanvasUrl,
  isSupportedChatOpensUrl,
  isSupportedAiWebsiteUrl,
  providerIdForUrl
};
