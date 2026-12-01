/* v1.8.1 Result transport primitives. No page side effects or permissions. */
(function (global) {
  "use strict";
  const unique = (items) => [...new Set(items.filter(Boolean))];
  function normalizeUrl(value, base) {
    if (!String(value || "").trim()) return "";
    try {
      const url = new URL(String(value || ""), base);
      return /^(https?:|blob:|data:)$/.test(url.protocol)
        && (url.protocol !== "data:" || /^data:image\//i.test(url.href)) ? url.href : "";
    } catch { return ""; }
  }
  // Avoid storing megabytes of reference data URLs in Chrome session storage.
  function sourceKey(url) {
    if (!/^data:/i.test(url)) return url;
    let a = 2166136261, b = 5381;
    for (let i = 0; i < url.length; i++) { a = Math.imul(a ^ url.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ url.charCodeAt(i); }
    return `data-key:${url.length}:${a >>> 0}:${b >>> 0}`;
  }
  function imageSources(image, base) {
    // srcset variants belong to one image, and must not become separate outputs.
    const variants = [];
    for (const attr of ["srcset", "data-srcset"]) {
      const raw = image.getAttribute(attr) || "";
      if (/^data:/i.test(raw.trim())) continue;
      for (const item of raw.split(",")) {
        const [url, size] = item.trim().split(/\s+/);
        variants.push({ url, size: parseFloat(size) || 0 });
      }
    }
    variants.sort((a, b) => b.size - a.size);
    return unique([
      image.getAttribute("data-original"), image.getAttribute("data-url"),
      ...variants.map((item) => item.url), image.currentSrc,
      image.getAttribute("data-src"), image.src
    ].map((url) => url ? normalizeUrl(url, base) : ""));
  }
  function mergeImageGroups(groups) {
    const merged = [];
    for (const raw of groups) {
      let group = unique(Array.isArray(raw) ? raw : [raw]);
      if (!group.length) continue;
      for (let i = merged.length - 1; i >= 0; i--) {
        if (merged[i].some((url) => group.includes(url))) {
          group = unique([...merged[i], ...group]); merged.splice(i, 1);
        }
      }
      merged.push(group);
    }
    return merged;
  }
  function imageMime(bytes, declared = "") {
    const b = bytes;
    const ascii = (start, length) => String.fromCharCode(...b.slice(start, start + length));
    if (b.length >= 8 && b[0] === 137 && ascii(1, 3) === "PNG" && b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) return "image/png";
    if (b.length >= 3 && b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
    if (/^GIF8[79]a$/.test(ascii(0, 6))) return "image/gif";
    if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
    if (ascii(4, 4) === "ftyp" && /avif|avis/.test(ascii(8, 24))) return "image/avif";
    // Do not trust a 200 HTML login/error response or an arbitrary binary blob.
    return "";
  }
  function expectsImage(prompt, hasReference) {
    return Boolean(hasReference) || /生图|(?:生成|画|绘制|制作|设计).{0,16}(?:图|海报|插画|照片|壁纸|logo)|(?:generate|create|draw|render).{0,32}(?:image|picture|photo|illustration|poster|logo)/i.test(String(prompt || ""));
  }
  function sameConversation(actual, expected) {
    try {
      const a = new URL(actual), b = new URL(expected);
      const key = (url) => `${url.protocol}//${url.hostname.replace(/^www\./, "")}:${url.port}${url.pathname.replace(/\/+$/, "") || "/"}${url.search}${url.hash}`;
      return key(a) === key(b);
    } catch { return false; }
  }
  function isDeliveryAck(response, message) {
    return response?.accepted === true && (message.type !== "TASK_RESULT"
      || (response.persisted === true && response.deliveryId === message.deliveryId));
  }
  function isCanvasQueuedAck(response) {
    return response?.canvasQueued === true;
  }
  async function withTimeout(work, milliseconds, label) {
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(work), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label || "操作超时")), milliseconds);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function mapLimit(items, limit, work) {
    // [FIX] limit 为 undefined/0/NaN 时 Math.min 得到 0，worker 数为 0，
    // 结果是「等长的全 undefined 数组」且不报错，调用方拿到一堆空图片。
    const size = Math.max(1, Math.min(Math.floor(Number(limit)) || 1, items.length));
    const out = new Array(items.length);
    let next = 0;
    const settled = await Promise.allSettled(Array.from({ length: size }, async () => {
      while (next < items.length) { const index = next++; out[index] = await work(items[index], index); }
    }));
    const failure = settled.find((item) => item.status === "rejected");
    if (failure) throw failure.reason;
    return out;
  }
  const api = { normalizeUrl, sourceKey, imageSources, mergeImageGroups, imageMime, expectsImage, sameConversation, isDeliveryAck, isCanvasQueuedAck, withTimeout, mapLimit };
  global.__jsbResultDeliveryPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
