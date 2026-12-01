const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const desktopChromePath = path.join(__dirname, '..', 'renderer', 'canvas', 'desktop-chrome.js');
// desktop-chrome.js 现在从 desktopShared.js 取共用工具；vm 不支持 import，
// 这里把共享模块内联进去（顺带去掉 export 关键字）。
const desktopSharedSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'canvas', 'desktopShared.js'),
  'utf8'
).replace(/export function /g, 'function ');
const desktopChromeSource = fs.readFileSync(desktopChromePath, 'utf8')
  .replace(/import \{[^}]*\} from "\.\/desktopShared\.js";/g, desktopSharedSource)
  .replace(
    'export function createDesktopChrome',
    'function createDesktopChrome'
  );
const preloadPath = path.join(__dirname, '..', 'src', 'preload-canvas.js');
const preloadSource = fs.readFileSync(preloadPath, 'utf8');
const sitePreloadPath = path.join(__dirname, '..', 'src', 'preload-site.js');
const sitePreloadSource = fs.readFileSync(sitePreloadPath, 'utf8');
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
const tabLifecycleModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'tabLifecyclePolicy.js'), 'utf8'), {
  module: tabLifecycleModule,
  setTimeout,
  clearTimeout
});
const { waitForTabReady } = tabLifecycleModule.exports;

function createDesktopChrome() {
  const preloadListeners = new Map();
  const invocations = [];
  let desktopBridge;
  const ipcRenderer = {
    on(channel, listener) { preloadListeners.set(channel, listener); },
    send() {},
    invoke: async (...args) => {
      invocations.push(args);
      return undefined;
    }
  };
  const contextBridge = {
    exposeInMainWorld(_name, value) { desktopBridge = value; }
  };
  vm.runInNewContext(preloadSource, {
    require: (name) => {
      assert.equal(name, 'electron');
      return { contextBridge, ipcRenderer };
    },
    console
  }, { filename: preloadPath });

  const moduleContext = { module: { exports: {} }, console };
  vm.runInNewContext(`${desktopChromeSource}\nmodule.exports = { createDesktopChrome };`, moduleContext, {
    filename: desktopChromePath
  });
  return {
    chrome: moduleContext.module.exports.createDesktopChrome(desktopBridge),
    preloadListeners,
    invocations
  };
}

function createSiteBridge() {
  const preloadListeners = new Map();
  let exposed;
  const ipcRenderer = {
    on(channel, listener) { preloadListeners.set(channel, listener); },
    send() {},
    invoke: async () => undefined
  };
  const contextBridge = {
    exposeInIsolatedWorld(worldId, apiKey, value) {
      exposed = { worldId, apiKey, value };
    }
  };
  vm.runInNewContext(sitePreloadSource, {
    require: (name) => {
      assert.equal(name, 'electron');
      return { contextBridge, ipcRenderer };
    },
    console
  }, { filename: sitePreloadPath });
  return { exposed, preloadListeners };
}

function loadDesktopTabsModule() {
  const tabsPath = path.join(__dirname, '..', 'src', 'platform', 'tabs.js');
  // src/platform/*.js 已统一为 CommonJS，这里只需给 vm 上下文提供 require 桩，
  // 不再需要把 ESM 语法改写成 CJS 的字符串替换。
  const source = fs.readFileSync(tabsPath, 'utf8');
  const fsStub = {
    readFile: async (filePath) => String(filePath).endsWith('manifest.json')
      ? '{"content_scripts":[]}'
      : ''
  };
  const createEventStub = () => {
    const listeners = new Set();
    return {
      addListener(listener) { listeners.add(listener); },
      removeListener(listener) { listeners.delete(listener); },
      hasListener(listener) { return listeners.has(listener); },
      emit(...args) { for (const listener of [...listeners]) listener(...args); }
    };
  };
  const modules = {
    'node:fs/promises': fsStub,
    'node:path': path.posix,
    'node:crypto': { randomUUID: () => 'request-1' },
    './event.js': { createEvent: createEventStub }
  };
  const context = {
    module: { exports: {} },
    exports: {},
    console,
    URL,
    Promise,
    Set,
    Map,
    setTimeout,
    clearTimeout,
    require: (id) => {
      if (!(id in modules)) throw new Error(`unexpected require: ${id}`);
      return modules[id];
    }
  };
  context.exports = context.module.exports;
  vm.runInNewContext(source, context, { filename: tabsPath });
  return context.module.exports;
}

function loadDesktopTabs() {
  return loadDesktopTabsModule().DesktopTabs;
}

class FakeWebContents {
  constructor() {
    this.listeners = new Map();
    this.url = '';
    this.loading = false;
    this.isolatedWorldExecutions = [];
  }

  on(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type, ...args) {
    for (const listener of this.listeners.get(type) || []) listener(...args);
  }

  setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
  openWindow(url) { return this.windowOpenHandler?.({ url }) || { action: 'deny' }; }
  getURL() { return this.url; }
  isLoading() { return this.loading; }
  isAudioMuted() { return false; }
  setAudioMuted() {}
  send() {
    if (this.sendError) throw this.sendError;
  }
  executeJavaScriptInIsolatedWorld(worldId, scripts) {
    this.isolatedWorldExecutions.push({ worldId, scripts });
    if (this.failedScriptUrl === scripts[0]?.url) {
      return Promise.reject(new Error(`test failure in ${scripts[0].url}`));
    }
    return Promise.resolve();
  }
}

class FakeBrowserWindow {
  constructor(options = {}) {
    this.options = options;
    this.webContents = new FakeWebContents();
    this.listeners = new Map();
    this.destroyed = false;
  }

  on(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  once(type, listener) { this.on(type, listener); }
  emit(type, ...args) { for (const listener of this.listeners.get(type) || []) listener(...args); }
  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
  isDestroyed() { return this.destroyed; }
  isMinimized() { return false; }
  restore() {}
  show() {}
  focus() {}
  async loadURL(url) {
    this.webContents.url = url;
    this.webContents.loading = true;
    this.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    this.webContents.emit('did-start-loading');
    this.webContents.emit('did-navigate', {}, url);
    this.webContents.loading = false;
    this.webContents.emit('did-finish-load');
  }
}

test('tab readiness fails immediately when site script injection reports an error', async () => {
  const event = () => {
    const listeners = new Set();
    return {
      addListener(listener) { listeners.add(listener); },
      removeListener(listener) { listeners.delete(listener); },
      emit(...args) { for (const listener of [...listeners]) listener(...args); }
    };
  };
  const onUpdated = event();
  const onRemoved = event();
  const waiting = waitForTabReady({
    tabId: 7,
    timeoutMs: 1000,
    tabsApi: { onUpdated, onRemoved, get: async () => ({ id: 7, status: 'loading' }) }
  });

  onUpdated.emit(7, { status: 'error' });

  const result = await waiting;
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'injection_failed');
});

test('desktop chrome relays tab loading and complete updates to chrome.tabs.onUpdated', () => {
  const { chrome, preloadListeners } = createDesktopChrome();
  const updates = [];
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    updates.push({ tabId, status: changeInfo.status, tabStatus: tab.status });
  });

  const relay = preloadListeners.get('jsb:tabs:updated');
  assert.ok(relay, 'preload must subscribe to tab update IPC events');
  relay({}, 7, { status: 'loading' }, { id: 7, status: 'loading' });
  relay({}, 7, { status: 'complete' }, { id: 7, status: 'complete' });

  assert.deepEqual(updates, [
    { tabId: 7, status: 'loading', tabStatus: 'loading' },
    { tabId: 7, status: 'complete', tabStatus: 'complete' }
  ]);
});

test('desktop chrome forwards Gemini Mirror site identity through tab creation IPC', async () => {
  const { chrome, invocations } = createDesktopChrome();
  const properties = {
    url: 'https://www.chatopens.net/Web/List.html',
    active: true,
    siteId: 'geminiMirror'
  };

  await chrome.tabs.create(properties);

  assert.deepEqual(invocations, [['jsb:tabs:call', 'create', properties]]);
});

test('site preload exposes its bridge to the content script isolated world', () => {
  const { exposed } = createSiteBridge();

  assert.equal(exposed.worldId, 1002);
  assert.equal(exposed.apiKey, 'jsbSiteBridge');
  assert.equal(typeof exposed.value.sendMessage, 'function');
  assert.equal(typeof exposed.value.storageGet, 'function');
  assert.equal(typeof exposed.value.onRuntimeMessage, 'function');
});

test('main forwards DesktopTabs updates to the background IPC channel', () => {
  assert.match(
    mainSource,
    /tabs\.onUpdated\.addListener\(\(tabId, changeInfo, tab\) => \{\s*emitBackgroundEvent\('jsb:tabs:updated', tabId, changeInfo, tab\);\s*\}\);/
  );
});

test('main forwards Gemini Mirror tab creation options to DesktopTabs without dropping site identity', () => {
  assert.match(
    mainSource,
    /handleChannel\('jsb:tabs:call', \(event, method, \.\.\.args\) => \{[\s\S]*?return tabs\.api\[method\]\(\.\.\.args\);/
  );
});

test('DesktopTabs emits main-frame loading and complete updates during navigation', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    session: {},
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const updates = [];
  tabs.api.onUpdated.addListener((tabId, changeInfo, tab) => {
    updates.push({ tabId, status: changeInfo.status, tabStatus: tab.status });
  });

  await tabs.api.create({ url: 'https://www.chatopens.com/', active: false });

  assert.deepEqual(updates, [
    { tabId: 1, status: 'loading', tabStatus: 'loading' },
    { tabId: 1, status: 'complete', tabStatus: 'complete' }
  ]);
});

test('DesktopTabs does not report a page complete before site script injection finishes', async () => {
  let finishInjection;
  const injection = new Promise((resolve) => { finishInjection = resolve; });
  class DelayedInjectionWindow extends FakeBrowserWindow {
    constructor(options) {
      super(options);
      this.webContents.executeJavaScriptInIsolatedWorld = (worldId, scripts) => {
        this.webContents.isolatedWorldExecutions.push({ worldId, scripts });
        return injection;
      };
    }
  }
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: DelayedInjectionWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const updates = [];
  tabs.api.onUpdated.addListener((tabId, changeInfo, tab) => {
    updates.push({ tabId, status: changeInfo.status, tabStatus: tab.status });
  });

  let creationFinished = false;
  const creation = tabs.api.create({ url: 'https://www.chatopens.com/', active: false })
    .then((tab) => { creationFinished = true; return tab; });
  await new Promise(setImmediate);

  assert.equal(creationFinished, false);
  assert.deepEqual(updates, [
    { tabId: 1, status: 'loading', tabStatus: 'loading' }
  ]);

  finishInjection();
  const tab = await creation;
  assert.equal(tab.status, 'complete');
  assert.deepEqual(updates, [
    { tabId: 1, status: 'loading', tabStatus: 'loading' },
    { tabId: 1, status: 'complete', tabStatus: 'complete' }
  ]);
});

test('DesktopTabs fallback installs the site chrome shim before requested script files', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    session: {},
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const window = new FakeBrowserWindow();
  window.webContents.url = 'https://www.chatopens.com/c/new';
  tabs.records.set(1, { id: 1, window });

  await tabs.api.executeScript(1, { files: ['contentScript.js'] });

  assert.deepEqual(
    window.webContents.isolatedWorldExecutions.map(({ worldId, scripts }) => ({
      worldId,
      url: scripts[0].url
    })),
    [
      { worldId: 1002, url: 'jsb://canvas/site/chrome-shim.js' },
      { worldId: 1002, url: 'jsb://canvas/contentScript.js' }
    ]
  );
});

test('DesktopTabs reports which injected content script failed', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    session: {},
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const window = new FakeBrowserWindow();
  window.webContents.url = 'https://www.chatopens.com/c/new';
  window.webContents.failedScriptUrl = 'jsb://canvas/contentScript.js';
  tabs.records.set(1, { id: 1, window });

  await assert.rejects(
    tabs.api.executeScript(1, { files: ['contentScript.js'] }),
    /contentScript\.js.*test failure in jsb:\/\/canvas\/contentScript\.js/
  );
});

test('DesktopTabs forwards a complete validated canvas URL', async () => {
  const DesktopTabs = loadDesktopTabs();
  let openedUrl = null;
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas(url) { openedUrl = url; }
  });
  const url = 'jsb://canvas/index.html?projectId=project-1&taskId=task-1';

  const tab = await tabs.api.create({ url });

  assert.equal(openedUrl, url);
  assert.equal(tab.url, url);
});

test('DesktopTabs rejects non-local canvas routes', async () => {
  const DesktopTabs = loadDesktopTabs();
  let openCount = 0;
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() { openCount += 1; }
  });

  await assert.rejects(
    tabs.api.create({ url: 'jsb://canvas/other.html?projectId=project-1' }),
    /ChatOpens HTTPS/
  );
  assert.equal(openCount, 0);
});

test('DesktopTabs rolls back active state, record, and window when loadURL fails', async () => {
  const DesktopTabs = loadDesktopTabs();
  const existingWindow = new FakeBrowserWindow();
  let failedWindow;
  class FailingBrowserWindow extends FakeBrowserWindow {
    constructor(...args) {
      super(...args);
      failedWindow = this;
    }

    async loadURL() {
      throw new Error('load failed');
    }
  }
  const tabs = new DesktopTabs({
    BrowserWindow: FailingBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const existing = { id: 9, window: existingWindow, url: 'https://www.chatopens.com/', title: 'ChatOpens', active: true };
  tabs.records.set(existing.id, existing);

  await assert.rejects(
    tabs.api.create({ url: 'https://www.chatopens.com/c/new', active: true }),
    /load failed/
  );

  assert.equal(tabs.records.size, 1);
  assert.equal(tabs.records.get(existing.id), existing);
  assert.equal(existing.active, true);
  assert.equal(failedWindow.isDestroyed(), true);
});

test('DesktopTabs removes pending request when webContents.send throws synchronously', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const window = new FakeBrowserWindow();
  window.webContents.url = 'https://www.chatopens.com/c/new';
  window.webContents.sendError = new Error('send failed');
  tabs.records.set(1, { id: 1, window, url: window.webContents.url, title: 'ChatOpens', active: true });

  await assert.rejects(tabs.api.sendMessage(1, { type: 'PING' }), /send failed/);
  assert.equal(tabs.pendingRequests.size, 0);
});

test('DesktopTabs keeps the ChatOpens default and isolates each provider session', async () => {
  const DesktopTabs = loadDesktopTabs();
  const windows = [];
  class TrackingBrowserWindow extends FakeBrowserWindow {
    constructor(options) {
      super(options);
      windows.push(this);
    }
  }
  const tabs = new DesktopTabs({
    BrowserWindow: TrackingBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });

  const chatOpens = await tabs.api.create();
  const chatOpensMirror = await tabs.api.update(chatOpens.id, { url: 'https://www.chatopens.ai/c/new' });
  const gemini = await tabs.api.create({ url: 'https://gemini.google.com/app', active: false });
  const chatgpt = await tabs.api.create({ url: 'https://chatgpt.com/', active: false });

  assert.equal(chatOpens.url, 'https://www.chatopens.com/');
  assert.equal(chatOpensMirror.url, 'https://www.chatopens.ai/c/new');
  assert.equal(gemini.url, 'https://gemini.google.com/app');
  assert.equal(chatgpt.url, 'https://chatgpt.com/');
  assert.deepEqual(windows.map((window) => window.options.webPreferences.partition), [
    'persist:chatopens',
    'persist:gemini',
    'persist:chatgpt'
  ]);
});

test('DesktopTabs creates Gemini Mirror in a separate persistent session and exposes site identity', async () => {
  const DesktopTabs = loadDesktopTabs();
  const windows = [];
  class TrackingBrowserWindow extends FakeBrowserWindow {
    constructor(options) {
      super(options);
      windows.push(this);
    }
  }
  const tabs = new DesktopTabs({
    BrowserWindow: TrackingBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });

  const mirror = await tabs.api.create({
    url: 'https://www.chatopens.net/Web/List.html',
    siteId: 'geminiMirror'
  });
  const chatOpens = await tabs.api.create({ url: 'https://www.chatopens.com/' });

  assert.equal(mirror.siteId, 'geminiMirror');
  assert.equal(mirror.title, 'Gemini 镜像');
  assert.equal(chatOpens.siteId, 'chatopens');
  assert.equal(windows[0].options.title, 'Gemini 镜像');
  assert.equal(windows[0].options.webPreferences.partition, 'persist:geminiMirror');
  assert.equal(windows[1].options.webPreferences.partition, 'persist:chatopens');
});

test('DesktopTabs rejects a Gemini Mirror identity on official Gemini or other non-ChatOpens URLs', async () => {
  const DesktopTabs = loadDesktopTabs();
  const windows = [];
  class TrackingBrowserWindow extends FakeBrowserWindow {
    constructor(options) {
      super(options);
      windows.push(this);
    }
  }
  const tabs = new DesktopTabs({
    BrowserWindow: TrackingBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });

  await assert.rejects(
    tabs.api.create({ url: 'https://gemini.google.com/app', siteId: 'geminiMirror' }),
    /Gemini 镜像只允许打开 ChatOpens HTTPS 页面/
  );
  await assert.rejects(
    tabs.api.create({ url: 'https://chatgpt.com/', siteId: 'geminiMirror' }),
    /Gemini 镜像只允许打开 ChatOpens HTTPS 页面/
  );
  assert.equal(windows.length, 0);
});

test('DesktopTabs registers only ChatOpens Gemini conversation popups in the Gemini Mirror session', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const mirror = await tabs.api.create({
    url: 'https://www.chatopens.net/Web/List.html',
    siteId: 'geminiMirror'
  });
  const popupUrl = 'https://www.chatopens.com/app/conversation-1';
  const popupOptions = mirror && tabs.records.get(mirror.id).window.webContents.openWindow(popupUrl);

  assert.equal(popupOptions.action, 'allow');
  assert.equal(popupOptions.overrideBrowserWindowOptions.webPreferences.partition, 'persist:geminiMirror');

  const normalChatOpens = await tabs.api.create({ url: 'https://www.chatopens.com/' });
  const normalChatOpensWindow = tabs.records.get(normalChatOpens.id).window;
  assert.equal(normalChatOpensWindow.webContents.openWindow(popupUrl).action, 'deny');
  const untrustedPopup = new FakeBrowserWindow();
  untrustedPopup.webContents.url = popupUrl;
  normalChatOpensWindow.webContents.emit('did-create-window', untrustedPopup, { url: popupUrl });
  assert.equal(tabs.hasWebContents(untrustedPopup.webContents), false);
  untrustedPopup.close();
  for (const url of [
    'https://gemini.google.com/app',
    'https://gemini.google.com.evil.example/app',
    'https://evil.example/app',
    'https://www.chatopens.com:443/app',
    'https://user@www.chatopens.com/app',
    'http://www.chatopens.com/app',
    'https://www.chatopens.com/Web/List.html'
  ]) {
    assert.equal(tabs.records.get(mirror.id).window.webContents.openWindow(url).action, 'deny', `must deny ${url}`);
  }

  const popupWindow = new FakeBrowserWindow(popupOptions.overrideBrowserWindowOptions);
  popupWindow.webContents.url = popupUrl;
  tabs.records.get(mirror.id).window.webContents.emit('did-create-window', popupWindow, { url: popupUrl });
  popupWindow.webContents.emit('page-title-updated', {}, 'Google Gemini');

  const popupTab = (await tabs.api.query({ url: 'https://www.chatopens.com/app/*' }))[0];
  assert.ok(popupTab);
  assert.equal(popupTab.siteId, 'geminiMirror');
  assert.equal(popupTab.url, popupUrl);
  assert.equal(popupTab.title, 'Google Gemini');
  assert.equal(tabs.hasWebContents(popupWindow.webContents), true);
  assert.equal(tabs.recordForWebContents(popupWindow.webContents).siteId, 'geminiMirror');
  assert.equal(popupWindow.webContents.openWindow('https://gemini.google.com/app').action, 'deny');
  await assert.rejects(tabs.api.update(popupTab.id, { url: 'https://gemini.google.com/app' }));

  popupWindow.close();
  assert.equal((await tabs.api.query({})).some((tab) => tab.url === popupUrl), false);
});

test('DesktopTabs retains Gemini Mirror identity on ChatOpens navigation and rejects external providers', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const mirror = await tabs.api.create({
    url: 'https://www.chatopens.net/Web/List.html',
    siteId: 'geminiMirror'
  });
  const record = tabs.records.get(mirror.id);
  const window = record.window;
  const checkNavigation = (eventType, targetUrl) => {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    for (const listener of window.webContents.listeners.get(eventType) || []) listener(event, targetUrl);
    return prevented;
  };

  const updated = await tabs.api.update(mirror.id, { url: 'https://www.chatopens.ai/c/new' });

  assert.equal(record.siteId, 'geminiMirror');
  assert.equal(updated.siteId, 'geminiMirror');
  assert.equal(checkNavigation('will-navigate', 'https://chatgpt.com/'), true);
  assert.equal(checkNavigation('will-redirect', 'https://gemini.google.com/app'), true);
  assert.equal(checkNavigation('will-navigate', 'https://chatopens.com/c/next'), false);
});

test('DesktopTabs preserves Gemini Mirror identity after same-window vehicle selection navigation', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const mirror = await tabs.api.create({
    url: 'https://www.chatopens.net/Web/List.html',
    siteId: 'geminiMirror'
  });
  const record = tabs.records.get(mirror.id);
  const conversationUrl = 'https://www.chatopens.com/app';

  record.window.webContents.url = conversationUrl;
  record.window.webContents.emit('did-navigate', {}, conversationUrl);
  record.window.webContents.emit('page-title-updated', {}, 'Google Gemini');

  const [conversation] = await tabs.api.query({});
  assert.equal(conversation.siteId, 'geminiMirror');
  assert.equal(conversation.url, conversationUrl);
  assert.equal(conversation.title, 'Google Gemini');
});

test('DesktopTabs rejects unsupported provider URLs, ports, and userinfo before creating a window', async () => {
  const DesktopTabs = loadDesktopTabs();
  const windows = [];
  class TrackingBrowserWindow extends FakeBrowserWindow {
    constructor(options) {
      super(options);
      windows.push(this);
    }
  }
  const tabs = new DesktopTabs({
    BrowserWindow: TrackingBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });

  for (const url of [
    'https://www.chatopens.com:443/',
    'https://user@www.chatopens.com/',
    'https://gemini.google.com.evil.example/app',
    'https://other.google.com/app',
    'http://gemini.google.com/app',
    'https://gemini.google.com:443/app',
    'https://gemini.google.com:8443/app',
    'https://user@gemini.google.com/app',
    'https://chatgpt.com.evil.example/',
    'https://www.chatgpt.com/',
    'http://chatgpt.com/',
    'https://chatgpt.com:443/',
    'https://user:pass@chatgpt.com/'
  ]) {
    await assert.rejects(tabs.api.create({ url }), `must reject ${url}`);
  }

  assert.equal(windows.length, 0);
});

test('DesktopTabs updates only within the tab provider and blocks cross-provider navigation and redirects', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const tab = await tabs.api.create({ url: 'https://gemini.google.com/app', active: false });
  const record = tabs.records.get(tab.id);
  const window = record.window;
  const checkNavigation = (eventType, targetUrl) => {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    for (const listener of window.webContents.listeners.get(eventType) || []) listener(event, targetUrl);
    return prevented;
  };

  assert.equal((await tabs.api.update(tab.id, { url: 'https://gemini.google.com/app?prompt=1' })).url,
    'https://gemini.google.com/app?prompt=1');
  await assert.rejects(tabs.api.update(tab.id, { url: 'https://chatgpt.com/' }));
  await assert.rejects(tabs.api.update(tab.id, { url: 'https://accounts.google.com/' }));
  await assert.rejects(tabs.api.update(tab.id, { url: 'http://gemini.google.com/app' }));
  assert.equal(checkNavigation('will-navigate', 'https://gemini.google.com/app?prompt=2'), false);
  assert.equal(checkNavigation('will-navigate', 'https://accounts.google.com/signin'), false);
  assert.equal(checkNavigation('will-redirect', 'https://accounts.google.com/signin'), false);
  assert.equal(window.webContents.openWindow('https://accounts.google.com/signin').action, 'allow');
  assert.equal(window.webContents.openWindow('https://evil.google.com/').action, 'deny');
  const authPopup = new FakeBrowserWindow();
  window.webContents.emit('did-create-window', authPopup, { url: 'https://accounts.google.com/signin' });
  let popupNavigationPrevented = false;
  authPopup.webContents.listeners.get('will-navigate')[0]({ preventDefault() { popupNavigationPrevented = true; } }, 'https://accounts.google.com/signin');
  assert.equal(popupNavigationPrevented, false);
  popupNavigationPrevented = false;
  authPopup.webContents.listeners.get('will-navigate')[0]({ preventDefault() { popupNavigationPrevented = true; } }, 'https://evil.google.com/');
  assert.equal(popupNavigationPrevented, true);
  assert.equal(checkNavigation('will-navigate', 'https://evil.google.com/'), true);
  assert.equal(checkNavigation('will-navigate', 'https://accounts.google.com:443/signin'), true);
  assert.equal(checkNavigation('will-navigate', 'https://chatgpt.com/'), true);
  assert.equal(checkNavigation('will-navigate', 'https://gemini.google.com:443/app'), true);
  assert.equal(checkNavigation('will-redirect', 'https://gemini.google.com/app?prompt=3'), false);
  assert.equal(checkNavigation('will-redirect', 'https://chatgpt.com/'), true);
});

test('DesktopTabs permits only official ChatGPT sign-in navigation and popups', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const tab = await tabs.api.create({ url: 'https://chatgpt.com/', active: false });
  const window = tabs.records.get(tab.id).window;
  const checkNavigation = (eventType, targetUrl) => {
    let prevented = false;
    const event = { preventDefault() { prevented = true; } };
    for (const listener of window.webContents.listeners.get(eventType) || []) listener(event, targetUrl);
    return prevented;
  };

  assert.equal(checkNavigation('will-navigate', 'https://auth.openai.com/authorize'), false);
  assert.equal(checkNavigation('will-redirect', 'https://auth.openai.com/authorize'), false);
  assert.equal(checkNavigation('will-navigate', 'https://sub.auth.openai.com/authorize'), false);
  assert.equal(checkNavigation('will-navigate', 'https://evil.auth.openai.com:443/authorize'), true);
  assert.equal(checkNavigation('will-navigate', 'https://auth.openai.com.evil.example/'), true);
  assert.equal(checkNavigation('will-navigate', 'https://accounts.google.com/signin'), false);
  assert.equal(checkNavigation('will-navigate', 'https://login.microsoftonline.com/'), false);
  assert.equal(checkNavigation('will-navigate', 'https://appleid.apple.com/auth/authorize'), false);
  assert.equal(checkNavigation('will-navigate', 'https://evil.example/'), true);
  assert.equal(window.webContents.openWindow('https://auth.openai.com/authorize').action, 'allow');
  assert.equal(window.webContents.openWindow('https://accounts.google.com/signin').action, 'allow');
  assert.equal(window.webContents.openWindow('https://auth.openai.com/authorize').overrideBrowserWindowOptions.webPreferences.partition,
    'persist:chatgpt');
  assert.equal(window.webContents.openWindow('https://evil.example/').action, 'deny');
  const authPopup = new FakeBrowserWindow();
  window.webContents.emit('did-create-window', authPopup, { url: 'https://auth.openai.com/authorize' });
  let popupNavigationPrevented = false;
  authPopup.webContents.listeners.get('will-navigate')[0]({ preventDefault() { popupNavigationPrevented = true; } }, 'https://chatgpt.com/auth/callback');
  assert.equal(popupNavigationPrevented, false);
  popupNavigationPrevented = false;
  authPopup.webContents.listeners.get('will-navigate')[0]({ preventDefault() { popupNavigationPrevented = true; } }, 'https://evil.example/');
  assert.equal(popupNavigationPrevented, true);
});

test('DesktopTabs injects only while the live URL belongs to the tab provider', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas'),
    openCanvas() {}
  });
  const tab = await tabs.api.create({ url: 'https://gemini.google.com/app', active: false });
  const window = tabs.records.get(tab.id).window;
  await new Promise((resolve) => setImmediate(resolve));
  const executionCount = window.webContents.isolatedWorldExecutions.length;
  assert.ok(executionCount > 0, 'the provider page should receive the site shim');

  window.webContents.url = 'https://accounts.google.com/';
  window.webContents.emit('did-finish-load');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(window.webContents.isolatedWorldExecutions.length, executionCount);

  window.webContents.url = 'https://chatgpt.com/';
  await assert.rejects(tabs.api.executeScript(tab.id, { files: ['contentScript.js'] }));
});

test('DesktopTabs exports strict AI provider URL classification', () => {
  const { isSupportedAiWebsiteUrl, providerIdForUrl } = loadDesktopTabsModule();

  assert.equal(providerIdForUrl('https://www.chatopens.ai/c/1'), 'chatopens');
  assert.equal(providerIdForUrl('https://gemini.google.com/app'), 'gemini');
  assert.equal(providerIdForUrl('https://chatgpt.com/'), 'chatgpt');
  assert.equal(isSupportedAiWebsiteUrl('https://accounts.google.com/'), false);
  assert.equal(providerIdForUrl('https://accounts.google.com/'), undefined);
  for (const url of [
    'http://gemini.google.com/app',
    'https://gemini.google.com:443/app',
    'https://user@gemini.google.com/app',
    'https://other.google.com/app',
    'https://chatgpt.com.evil.example/'
  ]) {
    assert.equal(isSupportedAiWebsiteUrl(url), false, `must reject ${url}`);
    assert.equal(providerIdForUrl(url), undefined, `must not classify ${url}`);
  }
});

test('a late background iframe load must not change an injected ChatOpens document back to loading', async () => {
  const DesktopTabs = loadDesktopTabs();
  const tabs = new DesktopTabs({
    BrowserWindow: FakeBrowserWindow,
    preloadPath: path.join(__dirname, '..', 'src', 'preload-site.js'),
    runtimeRoot: path.join(__dirname, '..', 'renderer', 'canvas')
  });
  const tab = await tabs.api.create({ url: 'https://www.chatopens.ai/', active: false });
  const contents = tabs.records.get(tab.id).window.webContents;
  contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
  contents.emit('did-start-loading');
  assert.equal(tabs.get(tab.id).status, 'complete');
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
  assert.equal(tabs.get(tab.id).status, 'complete');
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
  assert.equal(tabs.get(tab.id).status, 'loading');
  contents.emit('did-finish-load');
  assert.equal(await tabs.records.get(tab.id).injectionPromise, true);
  assert.equal(tabs.get(tab.id).status, 'complete');
});
