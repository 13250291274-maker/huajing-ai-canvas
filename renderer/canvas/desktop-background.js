import { createDesktopChrome } from "./desktop-chrome.js";

const chrome = createDesktopChrome(window.jsbDesktop);
globalThis.chrome = chrome;
globalThis.__jsbDesktopFetch = async (url, options) => {
  const { signal, ...fetchOptions } = options || {};
  if (signal?.aborted) throw new DOMException("The operation was aborted", "AbortError");
  const result = await window.jsbDesktop.networkFetch(url, fetchOptions);
  return new Response(result.body, { status: result.status, headers: result.headers });
};

try {
  await import("./background.js");
  chrome.runtime.onInstalled.emit({ reason: "install" });
  chrome.runtime.onStartup.emit();
  window.jsbDesktop.backgroundReady();
} catch (error) {
  console.error("JSB background failed to start:", error);
  window.jsbDesktop.backgroundFailed(error instanceof Error ? error.message : String(error));
}
