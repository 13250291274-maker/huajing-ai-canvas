/**
 * 画境 AI 画布 v2.4.5：失败诊断日志中文人话翻译与任务匹配模块。
 * 将 background/diagnostics.js 落盘的 jsbFailureDiagLog 翻译为可读中文原因与排查建议，
 * 供顶部队列面板（commandDeck.js）与画布失败任务卡（taskHud.js）共用。
 */
(function (global) {
  "use strict";

  var PROVIDER_LABELS = {
    chatopens: "ChatOpens",
    "chatopens-work": "ChatOpens Work",
    "gemini-mirror": "Gemini 镜像站",
    "gemini-web": "Gemini 官方",
    grok: "Grok",
    jimeng: "即梦"
  };

  var STAGE_LABELS = {
    "page-ready": "页面就绪检查",
    "login-wait": "等待网页登录",
    "composer-ready": "输入框就绪",
    "upload-ref": "上传参考图",
    "send-dispatch": "发送任务",
    "send-confirm": "发送确认",
    "url-sync": "对话链接同步",
    "result-wait": "等待生图结果",
    "result-return": "图片回传",
    "project-persist": "本地保存",
    "canvas-ack": "画布回执",
    "result-recovery": "原结果恢复"
  };

  var REASON_RULES = [
    {
      test: /login|auth|signin|sign_in|unauthorized|node_list/i,
      summary: "网页需要重新登录或切换线路",
      action: "先在对应 AI 网页完成登录，再点「重试」"
    },
    {
      test: /rate.?limit|429|cooldown|too.?many|限流|频繁/i,
      summary: "触发网站频率限制",
      action: "等待冷却结束或降低并发数后重试"
    },
    {
      test: /confirm.?timeout|send.?confirm|submit.?timeout/i,
      summary: "发送后未收到网页确认",
      action: "检查网页是否卡顿或掉线，建议点「重试」"
    },
    {
      test: /url.?mismatch|conversation.?mismatch|local-chatgpt|对话切换/i,
      summary: "网页对话地址跳转异常",
      action: "点「重试」重新绑定对话或新开任务"
    },
    {
      test: /composer|textarea|input.?not.?found|editor.?not.?ready/i,
      summary: "未找到网页输入框（页面未加载完或 UI 变更）",
      action: "刷新 AI 网页后点击「重试」"
    },
    {
      test: /upload|attachment|file.?input|ref.?image/i,
      summary: "参考图上传失败",
      action: "检查参考图是否过大或损坏，稍后重试"
    },
    {
      test: /result.?timeout|generation.?timeout|wait.?timeout|超时/i,
      summary: "等待生图回传超时",
      action: "若网页已出图，点「重试」可恢复原结果监听"
    },
    {
      test: /tab.?closed|missing.?tab|no.?tab|window.?closed/i,
      summary: "对应 AI 网页标签已关闭",
      action: "重新打开网页或直接点「重试」重新派发"
    },
    {
      test: /persist|indexeddb|quota|storage/i,
      summary: "本地保存结果失败",
      action: "检查磁盘剩余空间后重试"
    },
    {
      test: /network|fetch|offline|ECONN|ETIMEDOUT|ERR_CONNECTION/i,
      summary: "网络连接中断或代理异常",
      action: "检查网络/代理连接后点击「重试」"
    },
    {
      test: /cancel|abort/i,
      summary: "任务已取消",
      action: "如需继续请点击「重试」"
    }
  ];

  function providerLabel(provider) {
    var key = String(provider || "").trim().toLowerCase();
    return PROVIDER_LABELS[key] || (provider ? String(provider) : "");
  }

  function stageLabel(stage) {
    var key = String(stage || "").trim().toLowerCase();
    return STAGE_LABELS[key] || (stage ? String(stage) : "");
  }

  function humanizeReason(reason, detail) {
    var combined = [String(reason || ""), String(detail || "")].filter(Boolean).join(" ");
    for (var i = 0; i < REASON_RULES.length; i += 1) {
      if (REASON_RULES[i].test.test(combined)) {
        return {
          summary: REASON_RULES[i].summary,
          action: REASON_RULES[i].action
        };
      }
    }
    var fallback = String(detail || reason || "").trim();
    if (fallback && /[\u4e00-\u9fa5]/.test(fallback)) {
      return {
        summary: fallback.slice(0, 60),
        action: "可点「重试」再次尝试"
      };
    }
    return {
      summary: fallback ? ("执行异常（" + fallback.slice(0, 36) + "）") : "任务执行失败",
      action: "可点「重试」再次尝试"
    };
  }

  function formatFailureEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    var human = humanizeReason(entry.reason, entry.detail);
    var cls = global.__jsbFailureClassifierPolicy?.classifyFailure?.(entry.reason, entry.detail);
    var category = cls ? cls.category : (entry.recoverable === true ? "auto_backoff" : "manual_pause");
    var severity = cls ? cls.severity : (category === "manual_pause" ? "danger" : "warning");
    var autoRetryBlocked = cls ? cls.autoRetryBlocked : (category !== "auto_backoff");
    var site = providerLabel(entry.provider);
    var stage = stageLabel(entry.stage);
    var time = typeof entry.t === "string" ? entry.t.slice(0, 8) : "";
    var metaParts = [];
    if (site) metaParts.push(site);
    if (stage) metaParts.push(stage);
    if (time) metaParts.push(time);
    return {
      summary: human.summary,
      action: human.action,
      category: category,
      severity: severity,
      autoRetryBlocked: autoRetryBlocked,
      meta: metaParts.join(" · "),
      fullText: human.summary + (human.action ? (" — " + human.action) : ""),
      raw: entry
    };
  }

  function matchFailureForTask(logs, target) {
    if (!Array.isArray(logs) || !logs.length || !target) return null;
    var taskId = String(target.taskId || "").trim();
    var projectId = String(target.projectId || "").trim();
    if (!taskId) return null;
    var fallbackMatch = null;
    for (var i = logs.length - 1; i >= 0; i -= 1) {
      var item = logs[i];
      if (!item || typeof item !== "object") continue;
      if (String(item.taskId || "").trim() !== taskId) continue;
      if (!projectId || !item.projectId || String(item.projectId).trim() === projectId) {
        return formatFailureEntry(item);
      }
      if (!fallbackMatch) fallbackMatch = item;
    }
    return fallbackMatch ? formatFailureEntry(fallbackMatch) : null;
  }

  var api = {
    STORAGE_KEY: "jsbFailureDiagLog",
    providerLabel: providerLabel,
    stageLabel: stageLabel,
    humanizeReason: humanizeReason,
    formatFailureEntry: formatFailureEntry,
    matchFailureForTask: matchFailureForTask
  };

  global.__jsbFailureDiagFormat = api;
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
