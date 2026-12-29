'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let nextListenerId = 0;
const runtimeListeners = new Map();
const storageListeners = new Map();
const backgroundListeners = new Map();
const eventListeners = new Map();
const photoshopImageListeners = new Map();
const photoshopStatusListeners = new Map();
const workbenchExportProgressListeners = new Map();
const watchFolderFileListeners = new Map();
const watchFolderStatusListeners = new Map();
const updaterStatusListeners = new Map();

ipcRenderer.on('jsb:runtime:canvas-message', (_event, request) => {
  if (!request || typeof request !== 'object' || typeof request.requestId !== 'string' || !request.requestId) return;
  respondToRequest(request, runtimeListeners, 'jsb:runtime:response');
});

ipcRenderer.on('jsb:runtime:incoming', (_event, request) => {
  if (!request || typeof request !== 'object' || typeof request.requestId !== 'string' || !request.requestId) return;
  respondToRequest(request, backgroundListeners, 'jsb:runtime:response');
});

ipcRenderer.on('jsb:storage:changed', (_event, changes, areaName) => {
  for (const listener of storageListeners.values()) {
    try { listener(changes, areaName); } catch (error) { console.error('Storage listener failed:', error); }
  }
});

ipcRenderer.on('jsb:photoshop:image', (_event, request) => {
  if (!request || typeof request !== 'object' || typeof request.requestId !== 'string' || !request.requestId) return;
  for (const listener of photoshopImageListeners.values()) {
    try { listener(request); } catch (error) { console.error('Photoshop image listener failed:', error); }
  }
});

ipcRenderer.on('jsb:photoshop:status', (_event, status) => {
  for (const listener of photoshopStatusListeners.values()) {
    try { listener(status); } catch (error) { console.error('Photoshop status listener failed:', error); }
  }
});

ipcRenderer.on('jsb:workbench-export:progress', (_event, progress) => {
  if (!progress || typeof progress !== 'object' || typeof progress.jobId !== 'string') return;
  for (const listener of workbenchExportProgressListeners.values()) {
    try { listener(progress); } catch (error) { console.error('Workbench export progress listener failed:', error); }
  }
});

ipcRenderer.on('jsb:watch-folder:file', (_event, payload) => {
  if (!payload || typeof payload !== 'object' || typeof payload.filePath !== 'string') return;
  for (const listener of watchFolderFileListeners.values()) {
    try { listener(payload); } catch (error) { console.error('Watch folder file listener failed:', error); }
  }
});

ipcRenderer.on('jsb:watch-folder:status', (_event, status) => {
  for (const listener of watchFolderStatusListeners.values()) {
    try { listener(status); } catch (error) { console.error('Watch folder status listener failed:', error); }
  }
});

ipcRenderer.on('jsb:updater:status', (_event, status) => {
  if (!status || typeof status !== 'object') return;
  for (const listener of updaterStatusListeners.values()) {
    try { listener(status); } catch (error) { console.error('Updater status listener failed:', error); }
  }
});

const eventChannels = {
  alarm: 'jsb:alarm:fire',
  'tab-removed': 'jsb:tabs:removed',
  'tab-updated': 'jsb:tabs:updated',
  'notification-clicked': 'jsb:notifications:clicked',
  'context-menu-clicked': 'jsb:context-menus:clicked',
  'storage-changed': 'jsb:storage:changed'
};
for (const [kind, channel] of Object.entries(eventChannels)) {
  ipcRenderer.on(channel, (_event, ...args) => {
    for (const listener of eventListeners.get(kind)?.values() || []) {
      try { listener(...args); } catch (error) { console.error(`${kind} listener failed:`, error); }
    }
  });
}

function respondToRequest(request, listeners, responseChannel) {
  let answered = false;
  let expectsResponse = false;
  const sendResponse = (response) => {
    if (answered) return;
    answered = true;
    ipcRenderer.send(responseChannel, { requestId: request.requestId, response });
  };
  for (const listener of listeners.values()) {
    try {
      const result = listener(request.message, request.sender, sendResponse);
      if (result === true) expectsResponse = true;
      if (result && typeof result.then === 'function') {
        expectsResponse = true;
        result.then(sendResponse, () => sendResponse(undefined));
      }
    } catch (error) {
      console.error('Runtime listener failed:', error);
    }
  }
  if (!answered && !expectsResponse) sendResponse(undefined);
}

const bridge = Object.freeze({
  geminiBrowser: (action, payload) => ipcRenderer.invoke('jsb:gemini-browser', action, payload),
  openChatOpens: () => ipcRenderer.invoke('jsb:open-chatopens'),
  sendRuntimeMessage: (message) => ipcRenderer.invoke('jsb:runtime:send', message),
  onRuntimeMessage: (listener) => {
    const id = ++nextListenerId;
    runtimeListeners.set(id, listener);
    return id;
  },
  onStorageChanged: (listener) => {
    const id = ++nextListenerId;
    storageListeners.set(id, listener);
    return id;
  },
  onMessage: (kind, listener) => {
    const listeners = kind === 'background' ? backgroundListeners : (eventListeners.get(kind) || new Map());
    if (kind !== 'background' && !eventChannels[kind]) throw new Error('Unsupported event listener kind');
    if (kind !== 'background') eventListeners.set(kind, listeners);
    const id = ++nextListenerId;
    listeners.set(id, listener);
    return id;
  },
  respond: (kind, requestId, response) => {
    if (kind !== 'background') return;
    ipcRenderer.send('jsb:runtime:response', { requestId, response });
  },
  // [FIX] 原实现只提供注册、没有注销，监听器只增不减；
  // 与 preload-site.js 的 removeRuntimeMessage/removeStorageChanged 对齐。
  removeRuntimeMessage: (id) => runtimeListeners.delete(id),
  removeStorageChanged: (id) => storageListeners.delete(id),
  removeMessage: (id) => {
    if (backgroundListeners.delete(id)) return true;
    for (const listeners of eventListeners.values()) {
      if (listeners.delete(id)) return true;
    }
    return false;
  },
  storageGet: (area, keys) => ipcRenderer.invoke('jsb:storage:get', area, keys),
  storageSet: (area, values) => ipcRenderer.invoke('jsb:storage:set', area, values),
  storageRemove: (area, keys) => ipcRenderer.invoke('jsb:storage:remove', area, keys),
  tabCall: (method, ...args) => ipcRenderer.invoke('jsb:tabs:call', method, ...args),
  alarmCall: (method, ...args) => ipcRenderer.invoke('jsb:alarms:call', method, ...args),
  download: (options) => ipcRenderer.invoke('jsb:downloads:download', options),
  networkFetch: (url, options) => ipcRenderer.invoke('jsb:network:fetch', url, options),
  notify: (method, ...args) => ipcRenderer.invoke('jsb:notifications:call', method, ...args),
  contextMenu: (method, ...args) => ipcRenderer.invoke('jsb:context-menus:call', method, ...args),
  backgroundReady: () => ipcRenderer.send('jsb:background:ready'),
  backgroundFailed: (message) => ipcRenderer.send('jsb:background:failed', message),
  photoshopStatus: () => ipcRenderer.invoke('jsb:photoshop:status'),
  sendToPhotoshop: (image) => ipcRenderer.invoke('jsb:photoshop:send-image', image),
  beginPhotoshopImageTransfer: (metadata) => ipcRenderer.invoke('jsb:photoshop:transfer-begin', metadata),
  sendPhotoshopImageChunk: (payload) => ipcRenderer.invoke('jsb:photoshop:transfer-chunk', payload),
  finishPhotoshopImageTransfer: (requestId) => ipcRenderer.invoke('jsb:photoshop:transfer-finish', requestId),
  cancelPhotoshopImageTransfer: (requestId, error) => ipcRenderer.invoke('jsb:photoshop:transfer-cancel', requestId, error),
  beginWorkbenchExport: (plan) => ipcRenderer.invoke('jsb:workbench-export:begin', plan),
  writeWorkbenchExportChunk: (jobId, assetId, offset, bytes) => ipcRenderer.invoke('jsb:workbench-export:chunk', jobId, assetId, offset, bytes),
  finishWorkbenchExportAsset: (jobId, assetId) => ipcRenderer.invoke('jsb:workbench-export:finish-asset', jobId, assetId),
  finishWorkbenchExport: (jobId) => ipcRenderer.invoke('jsb:workbench-export:finish', jobId),
  cancelWorkbenchExport: (jobId) => ipcRenderer.invoke('jsb:workbench-export:cancel', jobId),
  beginWorkbenchBackupExport: (request) => ipcRenderer.invoke('jsb:workbench-backup:export-begin', request),
  writeWorkbenchBackupChunk: (jobId, filePath, offset, bytes) => ipcRenderer.invoke('jsb:workbench-backup:export-chunk', jobId, filePath, offset, bytes),
  finishWorkbenchBackupFile: (jobId, filePath) => ipcRenderer.invoke('jsb:workbench-backup:export-file-finish', jobId, filePath),
  finishWorkbenchBackupExport: (jobId) => ipcRenderer.invoke('jsb:workbench-backup:export-finish', jobId),
  cancelWorkbenchBackupExport: (jobId) => ipcRenderer.invoke('jsb:workbench-backup:export-cancel', jobId),
  beginWorkbenchBackupRestore: () => ipcRenderer.invoke('jsb:workbench-backup:restore-begin'),
  readWorkbenchBackupChunk: (restoreId, fileId, offset) => ipcRenderer.invoke('jsb:workbench-backup:restore-chunk', restoreId, fileId, offset),
  finishWorkbenchBackupRestore: (restoreId) => ipcRenderer.invoke('jsb:workbench-backup:restore-finish', restoreId),
  cancelWorkbenchBackupRestore: (restoreId) => ipcRenderer.invoke('jsb:workbench-backup:restore-cancel', restoreId),
  beginWorkbenchBackupHash: (totalBytes) => ipcRenderer.invoke('jsb:workbench-backup:hash-begin', totalBytes),
  writeWorkbenchBackupHashChunk: (hashId, offset, bytes) => ipcRenderer.invoke('jsb:workbench-backup:hash-chunk', hashId, offset, bytes),
  finishWorkbenchBackupHash: (hashId) => ipcRenderer.invoke('jsb:workbench-backup:hash-finish', hashId),
  cancelWorkbenchBackupHash: (hashId) => ipcRenderer.invoke('jsb:workbench-backup:hash-cancel', hashId),
  selectAutoBackupDirectory: () => ipcRenderer.invoke('jsb:auto-backup:select-directory'),
  checkAutoBackupObjects: (payload) => ipcRenderer.invoke('jsb:auto-backup:check-objects', payload),
  beginAutoBackup: (payload) => ipcRenderer.invoke('jsb:auto-backup:begin', payload),
  writeAutoBackupObjectChunk: (payload) => ipcRenderer.invoke('jsb:auto-backup:write-object-chunk', payload),
  finishAutoBackupObject: (payload) => ipcRenderer.invoke('jsb:auto-backup:finish-object', payload),
  writeAutoBackupSnapshotJson: (payload) => ipcRenderer.invoke('jsb:auto-backup:write-snapshot-json', payload),
  finishAutoBackup: (payload) => ipcRenderer.invoke('jsb:auto-backup:finish', payload),
  cancelAutoBackup: (payload) => ipcRenderer.invoke('jsb:auto-backup:cancel', payload),
  listAutoBackupSnapshots: (payload) => ipcRenderer.invoke('jsb:auto-backup:list-snapshots', payload),
  scanTempCache: () => ipcRenderer.invoke('jsb:storage-cleaner:scan-temp'),
  cleanTempCache: (payload) => ipcRenderer.invoke('jsb:storage-cleaner:clean-temp', payload),
  selectWatchFolderDirectory: () => ipcRenderer.invoke('jsb:watch-folder:select-directory'),
  getWatchFolderStatus: () => ipcRenderer.invoke('jsb:watch-folder:get-status'),
  setWatchFolderConfig: (config) => ipcRenderer.invoke('jsb:watch-folder:set-config', config),
  ackWatchFolderFile: (payload) => ipcRenderer.invoke('jsb:watch-folder:file-ack', payload),
  onWatchFolderFile: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Watch folder file listener must be a function');
    const id = ++nextListenerId;
    watchFolderFileListeners.set(id, listener);
    return id;
  },
  onWatchFolderStatus: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Watch folder status listener must be a function');
    const id = ++nextListenerId;
    watchFolderStatusListeners.set(id, listener);
    return id;
  },
  removeWatchFolderListener: (id) => watchFolderFileListeners.delete(id) || watchFolderStatusListeners.delete(id),
  getUpdaterStatus: () => ipcRenderer.invoke('jsb:updater:get-status'),
  setUpdaterChannel: (channel) => ipcRenderer.invoke('jsb:updater:set-channel', channel),
  checkForUpdates: () => ipcRenderer.invoke('jsb:updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('jsb:updater:download'),
  installUpdate: (payload) => ipcRenderer.invoke('jsb:updater:install', payload),
  onUpdaterStatus: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Updater status listener must be a function');
    const id = ++nextListenerId;
    updaterStatusListeners.set(id, listener);
    return id;
  },
  removeUpdaterStatus: (id) => updaterStatusListeners.delete(id),
  exportDiagnosticBundle: (payload) => ipcRenderer.invoke('jsb:diagnostics:export-bundle', payload),
  onWorkbenchExportProgress: (listener) => {
    if (typeof listener !== 'function') throw new TypeError('Workbench export progress listener must be a function');
    const id = ++nextListenerId;
    workbenchExportProgressListeners.set(id, listener);
    return id;
  },
  removeWorkbenchExportProgress: (id) => workbenchExportProgressListeners.delete(id),
  onPhotoshopImage: (listener) => {
    const id = ++nextListenerId;
    photoshopImageListeners.set(id, listener);
    return id;
  },
  respondPhotoshopImage: (requestId, response) => ipcRenderer.send('jsb:photoshop:image-response', { requestId, response }),
  onPhotoshopStatus: (listener) => {
    const id = ++nextListenerId;
    photoshopStatusListeners.set(id, listener);
    return id;
  },
  removePhotoshopListener: (id) => photoshopImageListeners.delete(id) || photoshopStatusListeners.delete(id)
});

contextBridge.exposeInMainWorld('jsbDesktop', bridge);
