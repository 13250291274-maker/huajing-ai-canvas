'use strict';

/**
 * 轻量事件总线：与 Chrome 扩展的 Event 对象保持一致的 addListener/removeListener/hasListener/emit 语义。
 * 单个监听器抛错不会影响其余监听器。
 */
function createEvent() {
  const listeners = new Set();

  return {
    addListener(listener) {
      if (typeof listener === 'function') listeners.add(listener);
    },
    removeListener(listener) {
      listeners.delete(listener);
    },
    hasListener(listener) {
      return listeners.has(listener);
    },
    emit(...args) {
      for (const listener of [...listeners]) {
        try {
          listener(...args);
        } catch (error) {
          console.error('Desktop event listener failed:', error);
        }
      }
    }
  };
}

module.exports = { createEvent };
