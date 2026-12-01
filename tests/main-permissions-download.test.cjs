const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
const { isSupportedChatOpensUrl } = require(path.join(ROOT, 'src', 'platform', 'tabs.js'));
const permissionSource = mainSource.match(/function configureChatOpensSession\(partition = CHATOPENS_PARTITION\) \{[\s\S]*?\n\}/)?.[0];
const providerPermissionSource = mainSource.match(/function configureAiProviderSession\(providerId\) \{[\s\S]*?\n\}/)?.[0];
const providerImageSource = mainSource.match(/function isAllowedGeneratedImageUrlForProvider\(value, providerId\) \{[\s\S]*?\n\}/)?.[0];
const networkFetchSource = mainSource.match(/handleChannel\('jsb:network:fetch', async \(event, url, options = \{\}\) => \{[\s\S]*?\n  \}\);/)?.[0];
const downloadSource = mainSource.match(/async function downloadFile\(options = \{\}\) \{[\s\S]*?\n\}/)?.[0];
const saveSiteImageSource = mainSource.match(/async function saveSiteImage\(webContents, srcURL\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(permissionSource, 'main must define configureChatOpensSession');
assert.ok(providerPermissionSource, 'main must configure an isolated session for each supported AI provider');
assert.ok(providerImageSource, 'main must validate generated image hosts against the requesting provider');
assert.ok(networkFetchSource, 'main must register its provider image fetch handler');
assert.ok(downloadSource, 'main must define downloadFile');
assert.ok(saveSiteImageSource, 'main must define saveSiteImage');

function loadPermissionHandlers({ registered = true } = {}) {
  let requestHandler;
  let checkHandler;
  const chatSession = {
    setPermissionRequestHandler(handler) { requestHandler = handler; },
    setPermissionCheckHandler(handler) { checkHandler = handler; },
    setUserAgent() {}
  };
  const context = {
    session: { fromPartition: () => chatSession },
    CHATOPENS_PARTITION: 'persist:chatopens',
    configuredChatOpensPartitions: new Set(),
    ALLOWED_PERMISSIONS: new Set(['clipboard-sanitized-write', 'clipboard-read']),
    isSupportedChatOpensUrl,
    tabs: { hasWebContents: () => registered },
    process: { versions: { chrome: '132.0.0.0' } },
    console
  };
  vm.createContext(context);
  const configure = vm.runInContext(`(${permissionSource})`, context);
  configure();
  return { requestHandler, checkHandler };
}

test('permission request allows clipboard only for a registered ChatOpens main frame', () => {
  const { requestHandler } = loadPermissionHandlers();
  const allowed = [];
  const webContents = {};
  requestHandler(webContents, 'clipboard-read', (value) => allowed.push(value), {
    requestingUrl: 'https://www.chatopens.com/c/conversation-1',
    isMainFrame: true
  });
  requestHandler(webContents, 'clipboard-sanitized-write', (value) => allowed.push(value), {
    requestingUrl: 'https://www.chatopens.com/c/conversation-1',
    isMainFrame: true
  });
  requestHandler(webContents, 'clipboard-sanitized-write', (value) => allowed.push(value), {
    requestingUrl: 'https://evil.example/c/conversation-1',
    isMainFrame: true
  });
  requestHandler(webContents, 'clipboard-read', (value) => allowed.push(value), {
    requestingUrl: 'https://www.chatopens.com/c/conversation-1',
    isMainFrame: false
  });

  assert.deepEqual(allowed, [true, true, false, false]);
});

test('permission check uses requestingOrigin and rejects unregistered or subframe content', () => {
  const valid = loadPermissionHandlers();
  const unregistered = loadPermissionHandlers({ registered: false });

  assert.equal(valid.checkHandler({}, 'clipboard-read', 'https://www.chatopens.com', { isMainFrame: true }), true);
  assert.equal(valid.checkHandler({}, 'clipboard-read', 'https://evil.example', { isMainFrame: true }), false);
  assert.equal(valid.checkHandler({}, 'clipboard-read', 'https://www.chatopens.com', { isMainFrame: false }), false);
  assert.equal(unregistered.checkHandler({}, 'clipboard-read', 'https://www.chatopens.com', { isMainFrame: true }), false);
});

function loadProviderPermissionHandlers({ registered = true } = {}) {
  const sessions = new Map();
  const context = {
    session: {
      fromPartition(partition) {
        if (!sessions.has(partition)) sessions.set(partition, {
          setPermissionRequestHandler(handler) { this.requestHandler = handler; },
          setPermissionCheckHandler(handler) { this.checkHandler = handler; },
          setUserAgent(value) { this.userAgent = value; },
          partition
        });
        return sessions.get(partition);
      }
    },
    AI_PROVIDER_PARTITIONS: { gemini: 'persist:gemini', chatgpt: 'persist:chatgpt', geminiMirror: 'persist:geminiMirror' },
    GEMINI_MIRROR_PARTITION: 'persist:geminiMirror',
    CHATOPENS_PARTITION: 'persist:chatopens',
    configuredChatOpensPartitions: new Set(),
    configuredAiProviderSessions: new Set(),
    ALLOWED_PERMISSIONS: new Set(['clipboard-sanitized-write', 'clipboard-read']),
    providerIdForUrl: require(path.join(ROOT, 'src', 'platform', 'tabs.js')).providerIdForUrl,
    isSupportedChatOpensUrl,
    tabs: { hasWebContents: () => registered },
    process: { versions: { chrome: '132.0.0.0' } },
    console
  };
  vm.createContext(context);
  context.configureChatOpensSession = vm.runInContext(`(${permissionSource})`, context);
  const configure = vm.runInContext(`(${providerPermissionSource})`, context);
  const gemini = configure('gemini');
  const chatgpt = configure('chatgpt');
  const geminiMirror = configure('geminiMirror');
  return { gemini, chatgpt, geminiMirror, sessions };
}

function loadNetworkFetch(response) {
  let handler;
  const isAllowedGeneratedImageUrlForProvider = vm.runInNewContext(`(${providerImageSource})`, {
    URL,
    isSupportedChatOpensUrl
  });
  const context = {
    handleChannel(channel, callback) {
      assert.equal(channel, 'jsb:network:fetch');
      handler = callback;
    },
    assertBackgroundSender(event) {
      assert.equal(event.sender.isBackground, true);
    },
    providerIdForUrl: () => undefined,
    isAllowedGeneratedImageUrlForProvider,
    configureAiProviderSession: () => ({ fetch: async () => response }),
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
    console
  };
  vm.createContext(context);
  vm.runInContext(networkFetchSource, context);
  return handler;
}

test('Gemini and ChatGPT receive separate sessions and clipboard permission stays site-scoped', () => {
  const { gemini, chatgpt } = loadProviderPermissionHandlers();
  const results = [];
  gemini.requestHandler({}, 'clipboard-read', (allowed) => results.push(allowed), {
    requestingUrl: 'https://gemini.google.com/app', isMainFrame: true
  });
  gemini.requestHandler({}, 'clipboard-read', (allowed) => results.push(allowed), {
    requestingUrl: 'https://chatgpt.com/', isMainFrame: true
  });
  chatgpt.requestHandler({}, 'clipboard-read', (allowed) => results.push(allowed), {
    requestingUrl: 'https://chatgpt.com/', isMainFrame: true
  });
  chatgpt.requestHandler({}, 'notifications', (allowed) => results.push(allowed), {
    requestingUrl: 'https://chatgpt.com/', isMainFrame: true
  });
  assert.deepEqual(results, [true, false, true, false]);
  assert.notEqual(gemini, chatgpt);
  assert.equal(gemini.partition, 'persist:gemini');
  assert.equal(chatgpt.partition, 'persist:chatgpt');
});

test('Gemini Mirror gets its own ChatOpens-compatible session without changing the GPT partition', () => {
  const { geminiMirror, chatgpt, sessions } = loadProviderPermissionHandlers();
  assert.equal(geminiMirror.partition, 'persist:geminiMirror');
  assert.equal(chatgpt.partition, 'persist:chatgpt');
  assert.notEqual(geminiMirror, sessions.get('persist:chatopens'));
  const allowed = [];
  geminiMirror.requestHandler({}, 'clipboard-read', (value) => allowed.push(value), {
    requestingUrl: 'https://www.chatopens.net/Web/List.html', isMainFrame: true
  });
  geminiMirror.requestHandler({}, 'clipboard-read', (value) => allowed.push(value), {
    requestingUrl: 'https://gemini.google.com/app', isMainFrame: true
  });
  assert.deepEqual(allowed, [true, false]);
});

test('main process accepts only provider-matched generated image hosts', () => {
  const context = { URL, isSupportedChatOpensUrl };
  vm.createContext(context);
  const isAllowed = vm.runInContext(`(${providerImageSource})`, context);
  assert.equal(isAllowed('https://lh3.googleusercontent.com/generated/a.png', 'gemini'), true);
  assert.equal(isAllowed('https://files.oaiusercontent.com/generated/a.png', 'gemini'), false);
  assert.equal(isAllowed('https://files.oaiusercontent.com/generated/a.png', 'chatgpt'), true);
  assert.equal(isAllowed('https://evil.example/a.png', 'chatgpt'), false);
  assert.equal(isAllowed('https://lh3.googleusercontent.com:443/a.png', 'gemini'), false);
});

test('network image fetch enforces maxBytes while streaming unknown-length responses', async () => {
  let readCount = 0;
  let arrayBufferCalls = 0;
  let cancelCount = 0;
  let releaseCount = 0;
  const reader = {
    async read() {
      readCount += 1;
      return readCount === 1
        ? { done: false, value: new Uint8Array([1, 2, 3]) }
        : { done: false, value: new Uint8Array([4, 5]) };
    },
    async cancel() { cancelCount += 1; },
    releaseLock() { releaseCount += 1; }
  };
  const response = {
    status: 200,
    headers: { get: (name) => (name === 'content-length' ? null : 'image/png') },
    body: { getReader: () => reader },
    async arrayBuffer() {
      arrayBufferCalls += 1;
      return new Uint8Array([1, 2, 3, 4, 5]).buffer;
    }
  };
  const networkFetch = loadNetworkFetch(response);

  await assert.rejects(
    networkFetch({ sender: { isBackground: true } }, 'https://lh3.googleusercontent.com/generated/a.png', {
      providerId: 'gemini',
      maxBytes: 4
    }),
    /图片内容过大/
  );

  assert.equal(readCount, 2);
  assert.equal(arrayBufferCalls, 0);
  assert.equal(cancelCount, 1);
  assert.equal(releaseCount, 1);
});

test('network image fetch returns an in-limit streamed body without arrayBuffer', async () => {
  let readCount = 0;
  let arrayBufferCalls = 0;
  let cancelCount = 0;
  let releaseCount = 0;
  const reader = {
    async read() {
      readCount += 1;
      if (readCount === 1) return { done: false, value: new Uint8Array([1, 2]) };
      if (readCount === 2) return { done: false, value: new Uint8Array([3]) };
      return { done: true };
    },
    async cancel() { cancelCount += 1; },
    releaseLock() { releaseCount += 1; }
  };
  const response = {
    status: 200,
    headers: { get: (name) => (name === 'content-length' ? '3' : 'image/png') },
    body: { getReader: () => reader },
    async arrayBuffer() {
      arrayBufferCalls += 1;
      throw new Error('arrayBuffer must not be used');
    }
  };
  const networkFetch = loadNetworkFetch(response);

  const result = await networkFetch(
    { sender: { isBackground: true } },
    'https://lh3.googleusercontent.com/generated/a.png',
    { providerId: 'gemini', maxBytes: 4 }
  );

  assert.equal(result.status, 200);
  assert.deepEqual(Array.from(result.body), [1, 2, 3]);
  assert.equal(readCount, 3);
  assert.equal(arrayBufferCalls, 0);
  assert.equal(cancelCount, 0);
  assert.equal(releaseCount, 1);
});

function createEmitter() {
  const listeners = new Map();
  return {
    on(type, listener) {
      const current = listeners.get(type) || [];
      current.push(listener);
      listeners.set(type, current);
      return this;
    },
    once(type, listener) {
      const wrapped = (...args) => {
        this.removeListener(type, wrapped);
        listener(...args);
      };
      return this.on(type, wrapped);
    },
    removeListener(type, listener) {
      const current = listeners.get(type) || [];
      listeners.set(type, current.filter((candidate) => candidate !== listener));
      return this;
    },
    emit(type, ...args) {
      for (const listener of [...(listeners.get(type) || [])]) listener(...args);
    },
    listenerCount(type) {
      return (listeners.get(type) || []).length;
    }
  };
}

function loadSaveSiteImage({ downloadError } = {}) {
  const session = createEmitter();
  const webContents = createEmitter();
  let destroyed = false;
  const timers = [];
  const clearCalls = [];
  const downloadCalls = [];
  webContents.session = session;
  webContents.isDestroyed = () => destroyed;
  webContents.downloadURL = (url) => {
    downloadCalls.push(url);
    if (downloadError) throw downloadError;
  };

  const context = {
    SAVE_SITE_IMAGE_DOWNLOAD_TIMEOUT_MS: 30_000,
    dialog: {
      showSaveDialog: async () => ({ canceled: false, filePath: 'C:\\Downloads\\picked.png' })
    },
    setTimeout: (callback, delay) => {
      const timer = { callback, delay };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => clearCalls.push(timer),
    console
  };
  vm.createContext(context);
  const saveSiteImage = vm.runInContext(`(${saveSiteImageSource})`, context);
  return {
    saveSiteImage,
    session,
    webContents,
    timers,
    clearCalls,
    downloadCalls,
    setDestroyed(value) { destroyed = value; }
  };
}

test('saveSiteImage only claims a matching webContents and source URL', async () => {
  const harness = loadSaveSiteImage();
  const srcURL = 'https://example.com/image.png';
  await harness.saveSiteImage(harness.webContents, srcURL);

  let unrelatedSavePath;
  harness.session.emit('will-download', {}, {
    getURL: () => srcURL,
    setSavePath: (value) => { unrelatedSavePath = value; }
  }, {});
  harness.session.emit('will-download', {}, {
    getURL: () => 'https://example.com/other.png',
    setSavePath: (value) => { unrelatedSavePath = value; }
  }, harness.webContents);
  assert.equal(unrelatedSavePath, undefined);
  assert.equal(harness.session.listenerCount('will-download'), 1);

  let savePath;
  harness.session.emit('will-download', {}, {
    getURL: () => srcURL,
    setSavePath: (value) => { savePath = value; }
  }, harness.webContents);
  assert.equal(savePath, 'C:\\Downloads\\picked.png');
  assert.equal(harness.session.listenerCount('will-download'), 0);
  assert.equal(harness.webContents.listenerCount('destroyed'), 0);
  assert.deepEqual(harness.downloadCalls, [srcURL]);
});

test('saveSiteImage removes its listener when the download times out', async () => {
  const harness = loadSaveSiteImage();
  await harness.saveSiteImage(harness.webContents, 'https://example.com/image.png');
  assert.equal(harness.session.listenerCount('will-download'), 1);
  assert.equal(harness.timers.length, 1);

  harness.timers[0].callback();
  assert.equal(harness.session.listenerCount('will-download'), 0);
  assert.equal(harness.clearCalls.length, 1);
});

test('saveSiteImage removes its listener when webContents is destroyed', async () => {
  const harness = loadSaveSiteImage();
  await harness.saveSiteImage(harness.webContents, 'https://example.com/image.png');
  harness.setDestroyed(true);
  harness.webContents.emit('destroyed');
  assert.equal(harness.session.listenerCount('will-download'), 0);
  assert.equal(harness.webContents.listenerCount('destroyed'), 0);
});

test('saveSiteImage removes its listener when downloadURL fails synchronously', async () => {
  const harness = loadSaveSiteImage({ downloadError: new Error('download failed') });
  await harness.saveSiteImage(harness.webContents, 'https://example.com/image.png');
  assert.equal(harness.session.listenerCount('will-download'), 0);
  assert.equal(harness.webContents.listenerCount('destroyed'), 0);
});

function loadDownloadFile({
  response,
  fetchImpl,
  maxBytes = 8,
  clearCalls = [],
  writes = [],
  downloadsPath = 'C:\\Downloads'
} = {}) {
  const saveDialogCalls = [];
  const context = {
    MAX_DOWNLOAD_BYTES: maxBytes,
    ArrayBuffer,
    Uint8Array,
    Buffer,
    URL,
    AbortController,
    fetch: fetchImpl || (async () => response),
    savePathParts: (filename) => [filename || 'download.bin'],
    canvasWindow: null,
    backgroundWindow: null,
    app: {
      getPath: (name) => {
        assert.equal(name, 'downloads');
        return downloadsPath;
      }
    },
    dialog: {
      showSaveDialog: async (...args) => {
        saveDialogCalls.push(args);
        return { canceled: false, filePath: 'C:\\Downloads\\download.bin' };
      }
    },
    fs: {
      mkdir: async () => {},
      writeFile: async (filePath, bytes) => writes.push({ filePath, bytes })
    },
    path: {
      resolve: (...parts) => path.win32.resolve(...parts),
      relative: (...parts) => path.win32.relative(...parts),
      isAbsolute: (value) => path.win32.isAbsolute(value),
      dirname: (value) => path.win32.dirname(value),
      join: (...parts) => path.win32.join(...parts)
    },
    setTimeout,
    clearTimeout: (timer) => {
      clearCalls.push(timer);
      clearTimeout(timer);
    },
    console
  };
  vm.createContext(context);
  context.downloadFile = vm.runInContext(`(${downloadSource})`, context);
  return { downloadFile: context.downloadFile, clearCalls, writes, saveDialogCalls };
}

test('download rejects bytes over the existing maximum before writing', async () => {
  const { downloadFile } = loadDownloadFile();

  await assert.rejects(
    downloadFile({ bytes: new Uint8Array(9), filename: 'too-large.bin', saveAs: true }),
    /文件过大/
  );
});

test('download rejects content-length over the maximum before reading the body', async () => {
  let arrayBufferCalls = 0;
  let bodyCancelled = false;
  const response = {
    ok: true,
    status: 200,
    headers: { get: (name) => name === 'content-length' ? '9' : 'application/octet-stream' },
    body: { cancel: async () => { bodyCancelled = true; } },
    arrayBuffer: async () => {
      arrayBufferCalls += 1;
      return new Uint8Array([1]);
    }
  };
  const { downloadFile } = loadDownloadFile({ response });

  await assert.rejects(downloadFile({ url: 'https://example.com/file', saveAs: true }), /文件过大/);
  assert.equal(arrayBufferCalls, 0);
  assert.equal(bodyCancelled, true);
});

test('download cancels the response body when the response is not successful', async () => {
  let bodyCancelled = false;
  const response = {
    ok: false,
    status: 503,
    headers: { get: () => null },
    body: { cancel: async () => { bodyCancelled = true; } }
  };
  const { downloadFile } = loadDownloadFile({ fetchImpl: async () => response });

  await assert.rejects(downloadFile({ url: 'https://example.com/file', saveAs: true }), /下载失败：503/);
  assert.equal(bodyCancelled, true);
});

test('download stops and cancels the reader when streamed bytes exceed the maximum', async () => {
  let index = 0;
  let cancelled = false;
  let released = false;
  const reader = {
    async read() {
      index += 1;
      return index === 1
        ? { done: false, value: new Uint8Array(5) }
        : { done: false, value: new Uint8Array(5) };
    },
    async cancel() { cancelled = true; },
    releaseLock() { released = true; }
  };
  const response = {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: { getReader: () => reader },
    arrayBuffer: async () => new Uint8Array([1])
  };
  const { downloadFile } = loadDownloadFile({ response });

  await assert.rejects(downloadFile({ url: 'https://example.com/file', saveAs: true }), /文件过大/);
  assert.equal(cancelled, true);
  assert.equal(released, true);
});

test('download timeout aborts the request and clears its timer', async () => {
  let signal;
  const clearCalls = [];
  const { downloadFile } = loadDownloadFile({
    clearCalls,
    fetchImpl: (_url, options) => {
      signal = options.signal;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
  });

  await assert.rejects(downloadFile({ url: 'https://example.com/file', timeoutMs: 5, saveAs: true }), /aborted|超时/);
  assert.equal(signal.aborted, true);
  assert.equal(clearCalls.length, 1);
});

test('download clears its timer when the fetch fails', async () => {
  const clearCalls = [];
  const { downloadFile } = loadDownloadFile({
    clearCalls,
    fetchImpl: async () => { throw new Error('network failed'); }
  });

  await assert.rejects(downloadFile({ url: 'https://example.com/file', saveAs: true }), /network failed/);
  assert.equal(clearCalls.length, 1);
});

test('download rejects HTTPS URLs with embedded credentials before fetching', async () => {
  let fetchCalls = 0;
  const { downloadFile } = loadDownloadFile({
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('fetch should not run');
    }
  });

  await assert.rejects(
    downloadFile({ url: 'https://user:secret@example.com/file', saveAs: true }),
    /只支持 HTTPS/
  );
  assert.equal(fetchCalls, 0);
});

test('download disables automatic redirects instead of following a downgrade', async () => {
  let fetchOptions;
  let bodyCancelled = false;
  const response = {
    ok: false,
    status: 302,
    headers: { get: (name) => name === 'location' ? 'http://evil.example/file' : null },
    body: { cancel: async () => { bodyCancelled = true; } }
  };
  const { downloadFile } = loadDownloadFile({
    fetchImpl: async (_url, options) => {
      fetchOptions = options;
      return response;
    }
  });

  await assert.rejects(downloadFile({ url: 'https://example.com/file', saveAs: true }), /下载失败：302/);
  assert.equal(fetchOptions.redirect, 'manual');
  assert.equal(bodyCancelled, true);
});

test('automatic downloads and save-dialog defaults use the app downloads directory', async () => {
  const downloadsPath = 'D:\\JSB\\data\\downloads';
  const harness = loadDownloadFile({ downloadsPath });

  await harness.downloadFile({ bytes: new Uint8Array([1]), filename: 'automatic.bin' });
  await harness.downloadFile({ bytes: new Uint8Array([2]), filename: 'picked.bin', saveAs: true });

  assert.equal(harness.writes[0].filePath, path.win32.join(downloadsPath, 'automatic.bin'));
  assert.equal(
    harness.saveDialogCalls[0][1].defaultPath,
    path.win32.join(downloadsPath, 'picked.bin')
  );
});

test('packaged path configuration is invoked before Electron ready', () => {
  const setupIndex = mainSource.indexOf('configurePackagedAppPaths(app, process)');
  const readyIndex = mainSource.indexOf('app.whenReady()');

  assert.ok(setupIndex >= 0, 'main must configure packaged data paths');
  assert.ok(readyIndex > setupIndex, 'packaged paths must be ready before app.whenReady()');
});

test('desktop canvas runtime passes validated top-frame identity to workbench requests', () => {
  const source = mainSource.match(/handleChannel\('jsb:runtime:send', \(event, message\) => \{[\s\S]*?\n  \}\);/)?.[0];
  let handle;
  const mainFrame = { url: 'jsb://canvas/index.html' };
  const sender = { mainFrame };
  const { isCanvasUrl } = require('../src/platform/tabs.js');
  vm.runInNewContext(source, {
    handleChannel: (_name, fn) => { handle = fn; },
    isBackgroundSender: () => false,
    assertCanvasSender(event) { assert.equal(event.sender, sender); },
    isCanvasUrl,
    sendToBackground: (_message, identity) => ({ ...identity })
  });
  const request = { type: 'WORKBENCH_STUDIO_DB', operation: 'listCreativeProjects' };
  assert.deepEqual(handle({ sender, senderFrame: mainFrame }, request), { id: 'jsb-desktop', url: mainFrame.url, frameId: 0 });
  assert.throws(() => handle({ sender, senderFrame: { ...mainFrame } }, request), /主页面/);
  mainFrame.url = 'https://example.invalid/';
  assert.throws(() => handle({ sender, senderFrame: mainFrame }, request), /主页面/);
});
