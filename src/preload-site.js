'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ISOLATED_WORLD_ID = 1002;
let nextListenerId = 0;
const runtimeListeners = new Map();
const storageListeners = new Map();

ipcRenderer.on('jsb:site:runtime-request', (_event, request) => {
  let answered = false;
  let asyncResponseExpected = false;
  const sendResponse = (response) => {
    if (answered) return;
    answered = true;
    ipcRenderer.send('jsb:site:runtime-response', {
      requestId: request.requestId,
      response
    });
  };

  for (const listener of runtimeListeners.values()) {
    try {
      const result = listener(request.message, request.sender, sendResponse);
      if (result === true) asyncResponseExpected = true;
      if (result && typeof result.then === 'function') {
        asyncResponseExpected = true;
        result.then(sendResponse, () => sendResponse(undefined));
      }
    } catch {
      // A content-script listener must not prevent other registered listeners.
    }
  }

  if (!answered && !asyncResponseExpected) sendResponse(undefined);
});

ipcRenderer.on('jsb:site:storage-changed', (_event, changes, areaName) => {
  for (const listener of storageListeners.values()) {
    try {
      listener(changes, areaName);
    } catch {
      // Isolate storage observers from one another.
    }
  }
});

contextBridge.exposeInIsolatedWorld(ISOLATED_WORLD_ID, 'jsbSiteBridge', Object.freeze({
  sendMessage: (message) => ipcRenderer.invoke('jsb:site:send-message', message),
  storageGet: (areaName, keys) => ipcRenderer.invoke('jsb:site:storage-get', areaName, keys),
  storageSet: (areaName, values) => ipcRenderer.invoke('jsb:site:storage-set', areaName, values),
  storageRemove: (areaName, keys) => ipcRenderer.invoke('jsb:site:storage-remove', areaName, keys),
  onRuntimeMessage: (listener) => {
    const id = ++nextListenerId;
    runtimeListeners.set(id, listener);
    return id;
  },
  removeRuntimeMessage: (id) => runtimeListeners.delete(id),
  onStorageChanged: (listener) => {
    const id = ++nextListenerId;
    storageListeners.set(id, listener);
    return id;
  },
  removeStorageChanged: (id) => storageListeners.delete(id)
}));
