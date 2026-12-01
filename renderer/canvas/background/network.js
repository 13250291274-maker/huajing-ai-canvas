/** Network boundary for background image fetches. */
export async function fetchBlobWithBudget(url, {
  credentials = "omit",
  redirect = "follow",
  timeoutMs = 20_000,
  maxBytes = 20 * 1024 * 1024,
  retries = 0,
  retryDelayMs = 1_200,
  providerId,
  sessionId,
} = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    try {
      const desktopFetch = globalThis.__jsbDesktopFetch;
      const response = typeof desktopFetch === "function"
        ? await desktopFetch(url, { credentials, redirect, signal: controller.signal, timeoutMs, maxBytes, providerId, sessionId })
        : await fetch(url, { credentials, redirect, signal: controller.signal });
      if (!response.ok) {
        const status = Number(response.status);
        const error = new Error(`图片读取失败：${response.status}`);
        if (Number.isInteger(status) && status >= 100 && status <= 599) {
          error.status = status;
          error.code = `HTTP_${status}`;
        }
        throw error;
      }
      const contentLength = Number(response.headers?.get?.("content-length"));
      if (Number.isFinite(contentLength) && contentLength > maxBytes) throw new Error("图片内容过大");
      const blob = await response.blob();
      if (!blob?.size || blob.size > maxBytes) throw new Error("图片内容过大或为空");
      return blob;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
  }
  throw lastError || new Error("图片读取失败");
}
