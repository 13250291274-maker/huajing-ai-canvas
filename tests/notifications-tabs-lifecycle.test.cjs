const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');

class FakeCanvasWindow {
  static loadError = null;

  constructor() {
    this.listeners = new Map();
    this.destroyed = false;
    this.loadedUrls = [];
    this.webContents = {
      on() {},
      setWindowOpenHandler() {},
      async loadURL(url) {
        this.owner.loadedUrls.push(url);
      },
      owner: this
    };
  }

  on(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  once(type, listener) { this.on(type, listener); }
  async loadURL(url) {
    this.loadedUrls.push(url);
    if (FakeCanvasWindow.loadError) throw FakeCanvasWindow.loadError;
  }
  close() { this.closeCalls = (this.closeCalls || 0) + 1; }
  isDestroyed() { return this.destroyed; }
  isMinimized() { return false; }
  restore() {}
  show() {}
  focus() {}
}

function loadCreateCanvasWindow() {
  const start = mainSource.indexOf('function loadCanvasUrl');
  const end = mainSource.indexOf('\nfunction createBackgroundWindow', start);
  assert.ok(start >= 0 && end > start, 'main must define the canvas loading helper');
  const focusCalls = [];
  const logs = [];
  const context = {
    module: { exports: {} },
    BrowserWindow: FakeCanvasWindow,
    APP_TITLE: '杰视帮GPT压榨器桌面版',
    CANVAS_URL: 'jsb://canvas/index.html',
    CANVAS_ROOT: path.join(ROOT, 'renderer', 'canvas'),
    isCanvasUrl: (url) => /^jsb:\/\/canvas\/index\.html(?:\?.*)?$/.test(url),
    __dirname: path.join(ROOT, 'src'),
    path,
    console: { error(...args) { logs.push(args); } },
    shell: { openExternal() {} },
    canvasWindow: null,
    pendingPhotoshopImages: new Map(),
    workbenchExportSink: { async cancelForSender() { return { status: 'cancelled' }; } },
    workbenchBackupSink: { async cancelForSender() { return { status: 'cancelled' }; } },
    tabs: { records: new Map() },
    focusWindow(window) { focusCalls.push(window); },
    rejectPendingForWebContents() {},
    quitWhenNoUserWindowsRemain() {}
  };
  vm.createContext(context);
  vm.runInContext(`${mainSource.slice(start, end)}\nmodule.exports = { createCanvasWindow };`, context, {
    filename: path.join(ROOT, 'src', 'main.js')
  });
  return { context, focusCalls, logs };
}

test('existing canvas window loads the target query URL before focusing', async () => {
  const { context, focusCalls } = loadCreateCanvasWindow();
  const firstUrl = 'jsb://canvas/index.html?projectId=project-1&taskId=task-1';
  const secondUrl = 'jsb://canvas/index.html?projectId=project-2&taskId=task-2';

  const first = context.module.exports.createCanvasWindow(firstUrl);
  await Promise.resolve();
  const second = context.module.exports.createCanvasWindow(secondUrl);
  await Promise.resolve();

  assert.equal(second, first);
  assert.deepEqual(first.loadedUrls, [firstUrl, secondUrl]);
  assert.deepEqual(focusCalls, [first]);
});

test('canvas loadURL rejection is logged without an unhandled rejection', async () => {
  const loadError = new Error('canvas load failed');
  FakeCanvasWindow.loadError = loadError;
  const { context, logs } = loadCreateCanvasWindow();
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    context.module.exports.createCanvasWindow('jsb://canvas/index.html?projectId=project-1');
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.off('unhandledRejection', onUnhandled);
    FakeCanvasWindow.loadError = null;
  }

  assert.deepEqual(unhandled, []);
  assert.match(String(logs[0]?.[0]), /画布加载失败/);
  assert.equal(logs[0]?.[1], loadError);
});

test('closing a destroyed canvas window rejects requests using its captured webContents', () => {
  const { context } = loadCreateCanvasWindow();
  const window = context.module.exports.createCanvasWindow();
  const webContents = window.webContents;
  let rejectedWebContents;
  let rejectedPhotoshopImage;
  context.rejectPendingForWebContents = (target) => { rejectedWebContents = target; };
  context.pendingPhotoshopImages.set('request-1', {
    reject(error) {
      rejectedPhotoshopImage = error;
      context.pendingPhotoshopImages.delete('request-1');
    }
  });
  Object.defineProperty(window, 'webContents', {
    configurable: true,
    get() {
      if (window.destroyed) throw new TypeError('Object has been destroyed');
      return webContents;
    }
  });

  window.destroyed = true;
  assert.doesNotThrow(() => window.listeners.get('closed')[0]());
  assert.equal(rejectedWebContents, webContents);
  assert.match(rejectedPhotoshopImage?.message || '', /画布已关闭/);
  assert.equal(context.pendingPhotoshopImages.size, 0);
  assert.equal(context.canvasWindow, null);
});

test('closing the last canvas waits for its workbench shutdown promise before closing', async () => {
  const { context } = loadCreateCanvasWindow();
  const window = context.module.exports.createCanvasWindow();
  let resolvePreparation;
  let script = "";
  window.webContents.executeJavaScript = (value) => {
    script = value;
    return new Promise((resolve) => { resolvePreparation = resolve; });
  };
  let prevented = false;
  const closeHandler = window.listeners.get('close')[0];
  closeHandler({ preventDefault() { prevented = true; } });

  assert.equal(prevented, true);
  assert.equal(window.closeCalls || 0, 0);
  assert.match(script, /prepareForShutdown/);
  resolvePreparation({ status: 'drained' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(window.closeCalls, 1);
});

class FakeNativeNotification {
  static instances = [];
  static isSupported() { return true; }

  constructor(options) {
    this.options = options;
    this.listeners = new Map();
    this.closed = false;
    FakeNativeNotification.instances.push(this);
  }

  on(type, listener) { this.listeners.set(type, listener); }
  show() { this.shown = true; }
  close() { this.closed = true; }
  emit(type) { this.listeners.get(type)?.(); }
}

test('notifications clear closes and removes the native notification by ID', () => {
  const { DesktopNotifications } = require('../src/platform/notifications.js');
  FakeNativeNotification.instances.length = 0;
  const events = [];
  const notifications = new DesktopNotifications({
    Notification: FakeNativeNotification,
    icon: 'icon.png',
    emit: (id) => events.push(id)
  });

  assert.equal(notifications.create('task-1', { title: 'Task', message: 'Done' }), 'task-1');
  const notification = FakeNativeNotification.instances[0];
  assert.equal(notification.shown, true);
  assert.equal(notifications.clear('task-1'), true);
  assert.equal(notification.closed, true);
  assert.equal(notifications.clear('task-1'), false);
});

test('notification click emits its ID, closes, and removes the mapping', () => {
  const { DesktopNotifications } = require('../src/platform/notifications.js');
  FakeNativeNotification.instances.length = 0;
  const events = [];
  const notifications = new DesktopNotifications({
    Notification: FakeNativeNotification,
    icon: 'icon.png',
    emit: (id) => events.push(id)
  });

  notifications.create('task-2', { title: 'Task', message: 'Done' });
  const notification = FakeNativeNotification.instances[0];
  notification.emit('click');

  assert.deepEqual(events, ['task-2']);
  assert.equal(notification.closed, true);
  assert.equal(notifications.clear('task-2'), false);
});

test('recreating a notification ID closes the previous native instance', () => {
  const { DesktopNotifications } = require('../src/platform/notifications.js');
  FakeNativeNotification.instances.length = 0;
  const notifications = new DesktopNotifications({
    Notification: FakeNativeNotification,
    icon: 'icon.png',
    emit() {}
  });

  notifications.create('task-3', { title: 'First', message: 'Done' });
  const previous = FakeNativeNotification.instances[0];
  notifications.create('task-3', { title: 'Second', message: 'Done' });

  assert.equal(previous.closed, true);
  assert.equal(notifications.clear('task-3'), true);
});

test('native notification close removes its ID mapping', () => {
  const { DesktopNotifications } = require('../src/platform/notifications.js');
  FakeNativeNotification.instances.length = 0;
  const notifications = new DesktopNotifications({
    Notification: FakeNativeNotification,
    icon: 'icon.png',
    emit() {}
  });

  notifications.create('task-4', { title: 'Task', message: 'Done' });
  const notification = FakeNativeNotification.instances[0];
  notification.emit('close');

  assert.equal(notifications.clear('task-4'), false);
});

test('main wires notification calls through the ID registry', () => {
  assert.match(mainSource, /DesktopNotifications/);
  assert.match(mainSource, /notifications\.clear\(id\)/);
  assert.match(mainSource, /notifications\.create\(id,\s*\{/);
});
