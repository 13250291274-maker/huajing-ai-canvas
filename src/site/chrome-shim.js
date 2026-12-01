(() => {
  if (globalThis.__jsbDesktopChromeShimInstalled) return;
  const bridge = globalThis.jsbSiteBridge;
  if (!bridge) throw new Error('JSB desktop bridge unavailable');

  const listeners = new Set();
  const storageListeners = new Set();
  const runtimeEvent = {
    addListener(listener) {
      if (typeof listener === 'function') listeners.add(listener);
    },
    removeListener(listener) {
      listeners.delete(listener);
    },
    hasListener(listener) {
      return listeners.has(listener);
    }
  };
  const storageEvent = {
    addListener(listener) {
      if (typeof listener === 'function') storageListeners.add(listener);
    },
    removeListener(listener) {
      storageListeners.delete(listener);
    },
    hasListener(listener) {
      return storageListeners.has(listener);
    }
  };

  bridge.onRuntimeMessage((message, sender, sendResponse) => {
    let answered = false;
    let responseExpected = false;
    const respondOnce = (value) => {
      if (answered) return;
      answered = true;
      sendResponse(value);
    };

    for (const listener of [...listeners]) {
      try {
        const result = listener(message, sender, respondOnce);
        if (result === true) responseExpected = true;
        if (result && typeof result.then === 'function') {
          responseExpected = true;
          result.then(respondOnce, () => respondOnce(undefined));
        }
      } catch (error) {
        console.error('ChatOpens content-script listener failed:', error);
      }
    }
    if (!answered && !responseExpected) respondOnce(undefined);
    return responseExpected;
  });

  bridge.onStorageChanged((changes, areaName) => {
    for (const listener of [...storageListeners]) {
      try {
        listener(changes, areaName);
      } catch (error) {
        console.error('ChatOpens storage listener failed:', error);
      }
    }
  });

  const storageArea = (name) => ({
    get: (keys) => bridge.storageGet(name, keys),
    set: (values) => bridge.storageSet(name, values),
    remove: (keys) => bridge.storageRemove(name, keys),
    clear: () => bridge.storageRemove(name, null)
  });

  globalThis.chrome = {
    runtime: {
      id: 'jsb-desktop',
      onMessage: runtimeEvent,
      sendMessage: (message, callback) => {
        const result = bridge.sendMessage(message);
        if (typeof callback === 'function') result.then(callback, () => callback(undefined));
        return result;
      },
      getURL: (resourcePath) => `jsb://canvas/${String(resourcePath || '').replace(/^\/+/, '')}`
    },
    storage: {
      local: storageArea('local'),
      session: storageArea('session'),
      onChanged: storageEvent
    }
  };

  Object.defineProperty(globalThis, '__jsbDesktopChromeShimInstalled', {
    value: true,
    configurable: false,
    enumerable: false
  });
})();
