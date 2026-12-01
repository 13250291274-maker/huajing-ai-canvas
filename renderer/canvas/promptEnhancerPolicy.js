(() => {
  "use strict";

  const MAX_PROMPT_CHARS = 12000;
  const CHATOPENS_HOSTS = ["chatopens.com", "chatopens.ai", "chatopens.net", "chatopens.vip"];
  const ENHANCEMENT_MODES = Object.freeze({
    standard: "通用增强（推荐）",
    commercial: "商业产品",
    portrait: "人像摄影",
    poster: "海报设计",
    illustration: "插画概念",
    preserve: "只整理不扩写",
  });
  const ENHANCEMENT_LANGUAGES = Object.freeze({
    keep: "保持原文语言",
    zh: "中文",
    en: "English",
  });

  function isChatOpensUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") return false;
      const hostname = parsed.hostname.toLowerCase();
      return CHATOPENS_HOSTS.some((host) => hostname === host || hostname.endsWith(`.${host}`));
    } catch {
      return false;
    }
  }

  function isUsableEnhancementTab(tab) {
    return Boolean(tab
      && ["loading", "complete"].includes(tab.status)
      && isChatOpensUrl(tab.url || ""));
  }

  function validateEnhanceRequest(message) {
    if (!message || message.type !== "ENHANCE_CANVAS_PROMPT") {
      return { ok: false, error: "无效的提示词增强请求" };
    }
    const projectId = typeof message.projectId === "string" ? message.projectId.trim() : "";
    const taskId = typeof message.taskId === "string" ? message.taskId.trim() : "";
    const text = typeof message.text === "string" ? message.text : "";
    if (!projectId || !taskId || !text.trim()) {
      return { ok: false, error: "画布任务或提示词为空" };
    }
    if (text.length > MAX_PROMPT_CHARS) {
      return { ok: false, error: `提示词超过 ${MAX_PROMPT_CHARS} 字符限制` };
    }
    const mode = typeof message.mode === "string" && Object.hasOwn(ENHANCEMENT_MODES, message.mode)
      ? message.mode
      : "standard";
    const language = typeof message.language === "string" && Object.hasOwn(ENHANCEMENT_LANGUAGES, message.language)
      ? message.language
      : "keep";
    // [升级] withImages：只有「带参考图发送」入口才为 true。
    // 「提示词增强」走纯文本改写，不上传任何参考图。
    return { ok: true, projectId, taskId, text, mode, language, withImages: message.withImages === true };
  }

  function cleanEnhancedPrompt(text) {
    let result = String(text || "").trim();
    const fenced = result.match(/^```(?:[a-zA-Z-]+)?\s*([\s\S]*?)\s*```$/);
    if (fenced) result = fenced[1].trim();
    result = result.replace(/^(?:优化|改写|增强|通用增强)(?:后)?(?:的)?(?:提示词|提示|prompt)\s*[:：]\s*/i, "");
    return result.trim();
  }

  function isEnhancementFailureText(text) {
    return /(?:验证失败|请刷新页面后重试|verification failed|refresh(?:\s+the)?\s+page(?:\s+and)?\s+retry)/i.test(String(text || ""));
  }

  /**
   * [升级] 判断改写结果是否「不可用」。
   * 背景：增强指令发到生图对话时，模型可能不执行改写而是直接生图/敷衍回应，
   * 返回「收到~」这类确认语。若不拦截，这句敷衍会被当成增强结果写回并执行任务。
   * 判定：过短（正常改写结果不可能少于 6 个字符），或整句只是确认语。
   */
  function isUnusableEnhancementResult(text) {
    const value = String(text || "").trim();
    if (!value || value.length < 6) return true;
    return /^(?:收到|好嘞|好的|ok|okay|done|完成|明白|了解|没问题|got it|sure)[\s!！.。~～,，]*(?:!|！)*$/i.test(value);
  }

  function createEnhancementSession({ requestId, projectId, taskId, mode, now = Date.now(), ttlMs = 210_000 }) {
    if (typeof requestId !== "string" || !requestId.trim()
      || typeof projectId !== "string" || !projectId.trim()
      || typeof taskId !== "string" || !taskId.trim()
      || !Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0) return null;
    const session = {
      requestId: requestId.trim(),
      projectId: projectId.trim(),
      taskId: taskId.trim(),
      expiresAt: now + ttlMs
    };
    if (typeof mode === "string" && mode !== "standard" && Object.hasOwn(ENHANCEMENT_MODES, mode)) {
      session.mode = mode;
    }
    return session;
  }

  function isActiveEnhancementSession(session, request, now = Date.now()) {
    return Boolean(session && request
      && session.requestId === request.requestId
      && session.projectId === request.projectId
      && session.taskId === request.taskId
      && (session.mode || "standard") === (request.mode || "standard")
      && Number.isFinite(session.expiresAt)
      && Number.isFinite(now)
      && now < session.expiresAt);
  }

  globalThis.__jsbPromptEnhancerPolicy = {
    MAX_PROMPT_CHARS,
    CHATOPENS_HOSTS,
    ENHANCEMENT_MODES,
    ENHANCEMENT_LANGUAGES,
    isChatOpensUrl,
    isUsableEnhancementTab,
    validateEnhanceRequest,
    cleanEnhancedPrompt,
    isEnhancementFailureText,
    isUnusableEnhancementResult,
    createEnhancementSession,
    isActiveEnhancementSession,
  };
})();
