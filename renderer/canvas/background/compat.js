export function installCompatibilityPatches() {
  /**
   * Background compatibility boundary reconstructed from the v1.8.6.7 bundle.
   * Keep browser feature detection and polyfills isolated from task orchestration.
   */
  // ===== v0.3.19 兼容垫片：面向 QQ 浏览器等旧 Chromium 内核，补齐缺失的现代 API =====
  // 插件依赖 structuredClone(98+)/crypto.randomUUID(92+)/Array.at(92+) 等 API，
  // 旧内核（如 QQ 浏览器）缺少时会在核心路径（调度持久化/任务保存）直接抛错。
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID !== "function") {
    crypto.randomUUID = function () {
      try {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 15) | 64;
        bytes[8] = (bytes[8] & 63) | 128;
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      } catch (e) {
        return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
          const r = (Math.random() * 16) | 0;
          return (ch === "x" ? r : (r & 3) | 8).toString(16);
        });
      }
    };
  }
  if (typeof Array.prototype.at !== "function") {
    Array.prototype.at = function (index) {
      const arr = this;
      if (!Array.isArray(arr)) return void 0;
      const len = arr.length;
      const i = Number(index) < 0 ? len + Number(index) : Number(index);
      return i >= 0 && i < len ? arr[i] : void 0;
    };
  }
  if (typeof structuredClone === "undefined") {
    globalThis.structuredClone = function structuredClonePolyfill(value, seen) {
      if (value === null || typeof value !== "object") return value;
      if (value instanceof Date) return new Date(value.getTime());
      if (value instanceof Blob) return value;
      if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, structuredClonePolyfill(v, seen)]));
      if (value instanceof Set) return new Set([...value].map((v) => structuredClonePolyfill(v, seen)));
      if (Array.isArray(value)) return value.map((v) => structuredClonePolyfill(v, seen));
      const out = {};
      for (const k of Object.keys(value)) out[k] = structuredClonePolyfill(value[k], seen);
      return out;
    };
  }
}

// ===== 兼容性自检：启动时收集环境信息，供画布“适配/备份”面板查看 =====
export function collectCompatibilityInfo() {
  const ua = navigator.userAgent || "";
  const m = ua.match(/Chrome\/(\d+)/) || ua.match(/Chromium\/(\d+)/) || [];
  const info = {
    at: new Date().toLocaleString("zh-CN", { hour12: false }),
    userAgent: ua.slice(0, 160),
    chromeVersion: m[1] || "?",
    mv3ServiceWorker: typeof ServiceWorkerGlobalScope !== "undefined",
    hasTabGroups: typeof chrome.tabGroups !== "undefined",
    hasScripting: typeof chrome.scripting !== "undefined",
    hasTabsExecuteScript: typeof chrome.tabs?.executeScript === "function",
    hasRandomUUID: typeof crypto?.randomUUID === "function",
    hasArrayAt: typeof Array.prototype.at === "function",
    hasStructuredClone: typeof structuredClone === "function",
    storagePromises: (() => {
      try {
        const p = chrome.storage.local.get("__compat_probe__");
        return Boolean(p && typeof p.then === "function");
      } catch (e) {
        return false;
      }
    })(),
    esModuleSW: (() => {
      try {
        return typeof import.meta !== "undefined" && Boolean(import.meta.url);
      } catch (e) {
        return false;
      }
    })()
  };
  return info;
}
installCompatibilityPatches();

try {
  const compat = collectCompatibilityInfo();
  chrome.storage.local.set({ compatInfo: compat }).catch(() => {});
  const missing = [
    compat.hasStructuredClone ? "" : "structuredClone",
    compat.hasRandomUUID ? "" : "crypto.randomUUID",
    compat.hasArrayAt ? "" : "Array.at",
    compat.hasTabGroups ? "" : "chrome.tabGroups",
    compat.hasScripting ? "" : "chrome.scripting"
  ].filter(Boolean);
  if (missing.length > 0) {
    console.warn("[杰视帮GPT压榨器] 当前内核缺失 API：", missing.join(", "), "（已尝试用垫片补全，部分功能可能受限）");
  }
} catch (e) {}
