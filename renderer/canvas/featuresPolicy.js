(() => {
  "use strict";

  // ===== v0.3.28 一梯队功能策略（纯函数，便于测试）=====
  // 包含：限流文案识别、限流冷却时长、并发数校验、下载文件名生成、孤儿图检查跳过判定。

  // 并发上限默认值：与 background.js 的初始 MAX_CONCURRENCY 保持一致。
  const DEFAULT_MAX_CONCURRENCY = 3;

  // 共享工具层（policyUtils.js 必须先于本文件加载）。
  const { compactText: compact, sanitizeFilenameText } = globalThis.__jsbPolicyUtils || {};
  if (typeof compact !== "function") throw new Error("policyUtils.js 未加载：featuresPolicy 依赖共享工具层");

  // 限流/额度用尽文案识别（中英文 + 常见镜像站措辞）。
  function isRateLimitedText(text) {
    const normalized = compact(text);
    if (!normalized) return false;
    // 长文本里命中限流关键词才算；避免用户提示词里恰好提到"限额"误判。
    if (normalized.length > 600) return false;
    return /usage limit|usage cap|reached.{0,24}limit|rate limit|too many requests|slow down|try again (?:later|in)|capacity.{0,12}(?:full|reached)|升级.{0,12}(?:plus|pro|会员)|(?:使用|对话|生成)?(?:次数|额度|配额)(?:已)?(?:达到|用完|耗尽|上限)|达到.{0,12}(?:上限|限制)|使用上限|请求过多|稍后再试|请明天再来|limit reached/i.test(normalized);
  }

  // 触发限流后队列暂停时长：10 分钟后自动恢复派发。
  function rateLimitCooldownMs() {
    return 10 * 60 * 1000;
  }

  // 并发数合法化：仅接受 1~8 的整数，其余返回 null（表示沿用默认值）。
  function normalizeMaxConcurrency(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 8) return null;
    return n;
  }

  // v1.8.6.1 并发失效修复：解析「当前有效并发」。
  //
  // 背景：调度器实际派发用的是 effectiveConcurrency，而它原先硬编码为 1，用户配置的
  // maxConcurrency 只参与 Math.min 收窄，任何路径都不会把有效并发抬到配置值，
  // 于是「并发设成 4 仍单任务串行」。
  //
  // 规则：
  //   1. 正常状态：有效并发 = 用户配置值（这是修复点，不再默认压到 1）；
  //   2. 限流退避进行中：不放大，沿用上次的保守值；无记录则退到 1；
  //   3. 任何情况下有效并发都落在 [1, 配置值] 内，配置非法时回落到默认值。
  function resolveEffectiveConcurrency(options) {
    const source = options && typeof options === "object" ? options : {};
    const configured = normalizeMaxConcurrency(source.configured) ?? DEFAULT_MAX_CONCURRENCY;
    const raw = source.persisted;
    const numeric = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
    const persisted = Number.isFinite(numeric) && numeric >= 1 ? Math.floor(numeric) : null;
    if (source.cooling === true) {
      return Math.max(1, Math.min(configured, persisted === null ? 1 : persisted));
    }
    return configured;
  }

  // 以下情况跳过"任务未关联任何图片"的报错：
  // 1) 任务使用全局参考图模式；2) 任务是续对话任务（复用上一轮上下文，只发文字）。
  function shouldSkipOrphanImageCheck({ refMode, hasConversationParent }) {
    return refMode === "global" || Boolean(hasConversationParent);
  }

  // 生成下载文件名：提示词摘要 + 时间戳（yyyyMMdd-HHmmss），保证可读且不重名。
  // 注意：跨 vm/realm 场景下 instanceof Date 会失效，这里用鸭式判断。
  function buildAssetFileName({ prompt, fallback, ext, now }) {
    const date = now && typeof now.getTime === "function" ? now : new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    const label = sanitizeFilenameText(prompt) || sanitizeFilenameText(fallback) || "画布图片";
    // [FIX] 原写法用 String(ext) 校验却直接 ext.toLowerCase()：
    // ext 为数字/布尔等非字符串真值时会抛 TypeError。统一走字符串。
    const safeExt = /^[a-z0-9]{2,5}$/i.test(String(ext || "")) ? String(ext).toLowerCase() : "png";
    return `${label}-${stamp}.${safeExt}`;
  }

  globalThis.__jsbFeaturesPolicy = {
    DEFAULT_MAX_CONCURRENCY,
    isRateLimitedText,
    rateLimitCooldownMs,
    normalizeMaxConcurrency,
    resolveEffectiveConcurrency,
    shouldSkipOrphanImageCheck,
    sanitizeFilenameText,
    buildAssetFileName
  };
})();
