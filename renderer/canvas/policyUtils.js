/**
 * 共享策略工具层（classic script，必须最先加载）。
 *
 * 背景：仓库里多个 Policy / 画布脚本各自实现了一份功能相同的工具函数
 * （compact / isTaskKey / statusGroup / sanitizeFilename 各出现 2~3 份），
 * 边界行为已经出现分叉（例如文件名清洗对 fallback 的处理不一致）。
 * 这里收敛为唯一实现，挂在 globalThis.__jsbPolicyUtils 上供各模块取用。
 *
 * 注意：本文件不依赖任何其它模块，也不依赖 DOM，可安全用于
 * 后台 worker、画布页面和注入到 ChatOpens 的内容脚本。
 */
(() => {
  "use strict";

  /** 折叠空白：用于日志、提示词摘要等只需要看内容的场合。 */
  function compactText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  /** 判断是否为合法的任务作用域键（`JSON.stringify([projectId, taskId])`）。 */
  function isTaskKey(value) {
    if (typeof value !== "string" || !value) return false;
    try {
      const scope = JSON.parse(value);
      return Array.isArray(scope)
        && scope.length === 2
        && scope.every((part) => typeof part === "string");
    } catch {
      return false;
    }
  }

  /**
   * 把节点/任务的细粒度状态归到四大分组。
   * 这里刻意取各历史实现的并集（额外识别 waiting），保证合并后不会漏判。
   */
  function statusGroup(status) {
    const value = String(status || "").toLowerCase();
    if (value === "queued" || value === "waiting" || value === "waiting_page" || value === "uploading") return "queued";
    if (value === "running" || value === "sending" || value === "generating") return "running";
    if (value === "failed") return "failed";
    if (value === "completed") return "completed";
    return null;
  }

  /** 数值收敛：非有限值回落到 fallback，再夹到 [min, max]。 */
  function clampNumber(value, min, max, fallback = min) {
    const number = Number(value);
    const safe = Number.isFinite(number) ? number : fallback;
    return Math.min(max, Math.max(min, safe));
  }

  /** 严格正数：0 与负数都回落到 fallback（用于并发数、超时等配置项）。 */
  function positiveNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
  }

  /**
   * 把任意文本清洗成安全的文件名。
   * 过滤路径分隔符、Windows 保留字符与控制字符，去掉尾部点/空格，
   * 为空时使用 fallback，最后按码点截断（避免切断代理对）。
   */
  function sanitizeFilename(value, fallback = "未命名", maxLength = 80) {
    const clean = (input) => String(input ?? "")
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_")
      .trimEnd()
      .replace(/[. ]+$/g, "");
    let result = clean(value);
    if (!result) result = clean(fallback) || "未命名";
    return Array.from(result).slice(0, maxLength).join("");
  }

  /**
   * 把提示词清洗成可用作文件名片段的短文本（比 sanitizeFilename 宽松，
   * 保留易读的空格分隔，额外处理全角冒号/问号等易混淆字符）。
   */
  function sanitizeFilenameText(text, maxLen = 40) {
    const cleaned = compactText(text)
      .replace(/[\\/:*?"<>|`'~!@#$%^&()+=[\]{};,]+/g, " ")
      .replace(/[：？＊｜“”‘’]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    // maxLen 过小时至少保留 4 个字符，避免出现毫无意义的空片段。
    return Array.from(cleaned).slice(0, Math.max(4, maxLen)).join("");
  }

  const api = {
    compactText,
    isTaskKey,
    statusGroup,
    clampNumber,
    positiveNumber,
    sanitizeFilename,
    sanitizeFilenameText
  };

  globalThis.__jsbPolicyUtils = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
