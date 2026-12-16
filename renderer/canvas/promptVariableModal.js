/**
 * 画境 AI 画布 v2.4.5：提示词【变量】自动弹窗填空与常用值记忆模块。
 * - 自动提取模板中的【变量名】占位符（去重、保序）
 * - 弹窗提供实时拼装预览、留空保留原占位符、一键跳过填空直接插入
 * - 常用变量值保存在 localStorage（jsbPromptVarHistory），软件升级永久保留
 */
(function (global) {
  "use strict";

  var STORAGE_KEY = "jsbPromptVarHistory";
  var MAX_HISTORY = 80;
  var VAR_REGEX = /【([^【】\r\n]{1,24})】|\{\{([^{}\r\n]{1,24})\}\}/g;

  function extractVariables(text) {
    var source = String(text || "");
    var seen = Object.create(null);
    var list = [];
    VAR_REGEX.lastIndex = 0;
    var match;
    while ((match = VAR_REGEX.exec(source)) !== null) {
      var name = String(match[1] || match[2] || "").trim();
      if (!name || seen[name]) continue;
      seen[name] = true;
      list.push(name);
    }
    return list;
  }

  function fillVariables(text, values) {
    var source = String(text || "");
    var map = values && typeof values === "object" ? values : {};
    return source.replace(VAR_REGEX, function (full, rawName, braces) {
      var name = String(rawName || braces || "").trim();
      var replacement = Object.prototype.hasOwnProperty.call(map, name) ? String(map[name] ?? "").trim() : "";
      return replacement || (name.endsWith("?") ? "" : full);
    });
  }

  function resolveStorage(storage) {
    if (storage && typeof storage.getItem === "function" && typeof storage.setItem === "function") return storage;
    try {
      return global.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  function loadVarHistory(storage) {
    var store = resolveStorage(storage);
    if (!store) return {};
    try {
      var raw = store.getItem(STORAGE_KEY);
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.values && typeof parsed.values === "object") {
        return Object.assign({}, parsed.values);
      }
      return parsed && typeof parsed === "object" ? Object.assign({}, parsed) : {};
    } catch (_) {
      return {};
    }
  }

  function saveVarHistory(newValues, storage) {
    var store = resolveStorage(storage);
    if (!store || !newValues || typeof newValues !== "object") return {};
    var order = [];
    var values = {};
    try {
      var raw = store.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          if (Array.isArray(parsed.order)) order = parsed.order.filter(function (k) { return typeof k === "string"; });
          if (parsed.values && typeof parsed.values === "object") values = Object.assign({}, parsed.values);
        }
      }
    } catch (_) {
      order = [];
      values = {};
    }
    Object.keys(newValues).forEach(function (name) {
      var val = String(newValues[name] ?? "").trim();
      if (!val) return;
      values[name] = val.slice(0, 120);
      var idx = order.indexOf(name);
      if (idx >= 0) order.splice(idx, 1);
      order.unshift(name);
    });
    if (order.length > MAX_HISTORY) {
      var dropped = order.splice(MAX_HISTORY);
      dropped.forEach(function (name) { delete values[name]; });
    }
    try {
      store.setItem(STORAGE_KEY, JSON.stringify({ order: order, values: values }));
    } catch (_) {
      // ignore storage quota errors
    }
    return values;
  }

  function renderPreviewFragment(doc, text) {
    var frag = doc.createDocumentFragment();
    var source = String(text || "");
    var lastIndex = 0;
    VAR_REGEX.lastIndex = 0;
    var match;
    while ((match = VAR_REGEX.exec(source)) !== null) {
      if (match.index > lastIndex) {
        frag.appendChild(doc.createTextNode(source.slice(lastIndex, match.index)));
      }
      var mark = doc.createElement("span");
      mark.className = "jsb-pl-var";
      mark.textContent = match[0];
      frag.appendChild(mark);
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < source.length) {
      frag.appendChild(doc.createTextNode(source.slice(lastIndex)));
    }
    return frag;
  }

  function openVariableModal(options) {
    options = options && typeof options === "object" ? options : {};
    var doc = options.document || global.document;
    var content = String(options.content || "");
    var vars = extractVariables(content);
    if (!doc || !doc.body || !vars.length) {
      if (typeof options.onConfirm === "function") options.onConfirm(content);
      return null;
    }

    var existing = doc.getElementById("jsb-pl-var-modal");
    if (existing) existing.remove();

    var history = loadVarHistory(options.storage);
    var values = {};
    vars.forEach(function (name) {
      values[name] = typeof history[name] === "string" ? history[name] : "";
    });

    var backdrop = doc.createElement("div");
    backdrop.id = "jsb-pl-var-modal";
    backdrop.className = "jsb-pl-var-modal";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "填写提示词变量");

    var card = doc.createElement("div");
    card.className = "jsb-pl-var-modal__card";

    var header = doc.createElement("div");
    header.className = "jsb-pl-var-modal__header";
    var headingWrap = doc.createElement("div");
    var titleEl = doc.createElement("h3");
    titleEl.className = "jsb-pl-var-modal__title";
    titleEl.textContent = options.title ? ("填写变量 · " + options.title) : "填写提示词变量";
    var subEl = doc.createElement("p");
    subEl.className = "jsb-pl-var-modal__sub";
    subEl.textContent = "已填入上次常用值。可选项留空会省略。跳过填空可先写入草稿，请在发送前补全。";
    headingWrap.append(titleEl, subEl);
    var closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "jsb-pl-var-modal__close";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "关闭变量填空窗");
    header.append(headingWrap, closeBtn);

    var fields = doc.createElement("div");
    fields.className = "jsb-pl-var-modal__fields";

    var previewWrap = doc.createElement("div");
    previewWrap.className = "jsb-pl-var-modal__preview-wrap";
    var previewLabel = doc.createElement("div");
    previewLabel.className = "jsb-pl-var-modal__preview-label";
    previewLabel.textContent = "实时预览";
    var previewBox = doc.createElement("div");
    previewBox.className = "jsb-pl-var-modal__preview";
    previewWrap.append(previewLabel, previewBox);

    function updatePreview() {
      var assembled = fillVariables(content, values);
      previewBox.textContent = "";
      previewBox.appendChild(renderPreviewFragment(doc, assembled));
    }

    var inputs = [];
    vars.forEach(function (name, index) {
      var row = doc.createElement("div");
      row.className = "jsb-pl-var-modal__row";
      var label = doc.createElement("label");
      label.className = "jsb-pl-var-modal__label";
      label.textContent = name.replace(/\?$/, "") + (name.endsWith("?")?" · 可选":" · 必填");
      var inputWrap = doc.createElement("div");
      inputWrap.className = "jsb-pl-var-modal__input-wrap";
      var input = doc.createElement("input");
      input.type = "text";
      input.className = "jsb-pl-var-modal__input";
      input.value = values[name];
      input.placeholder = name.endsWith("?")?"留空则省略":"请输入"+name;
      input.setAttribute("data-var-name", name);
      input.addEventListener("input", function () {
        values[name] = input.value;
        updatePreview();
      });
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          confirm();
        }
      });
      var clearBtn = doc.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "jsb-pl-var-modal__clear";
      clearBtn.textContent = "清空";
      clearBtn.title = "清空当前项";
      clearBtn.addEventListener("click", function () {
        input.value = "";
        values[name] = "";
        updatePreview();
        input.focus();
      });
      inputWrap.append(input, clearBtn);
      row.append(label, inputWrap);
      fields.append(row);
      inputs.push(input);
      if (index === 0) setTimeout(function () { if (input.isConnected) input.focus(); }, 0);
    });

    var footer = doc.createElement("div");
    footer.className = "jsb-pl-var-modal__footer";
    var skipBtn = doc.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "jsb-pl-btn";
    skipBtn.setAttribute("data-action", "skip");
    skipBtn.textContent = "跳过填空直接插入";
    var spacer = doc.createElement("span");
    spacer.className = "jsb-pl-var-modal__spacer";
    var cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "jsb-pl-btn";
    cancelBtn.setAttribute("data-action", "cancel");
    cancelBtn.textContent = "取消";
    var confirmBtn = doc.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "jsb-pl-btn jsb-pl-btn--accent";
    confirmBtn.setAttribute("data-action", "confirm");
    confirmBtn.textContent = options.mode === "append" ? "确认追加到任务" : "确认替换提示词";
    footer.append(skipBtn, spacer, cancelBtn, confirmBtn);

    function cleanup() {
      doc.removeEventListener("keydown", onKeydown);
      if (backdrop.isConnected) backdrop.remove();
    }
    function cancel() {
      cleanup();
      if (typeof options.onCancel === "function") options.onCancel();
    }
    function skip() {
      cleanup();
      if (typeof options.onSkip === "function") options.onSkip(content);
      else if (typeof options.onConfirm === "function") options.onConfirm(content);
    }
    function confirm() {
      const missing=vars.findIndex(n=>!n.endsWith("?") && !values[n].trim());
      if (missing>=0) { inputs[missing]?.focus(); previewBox.textContent="请填写必填项 · "+vars[missing];return; }
      saveVarHistory(values, options.storage);
      var assembled = fillVariables(content, values);
      cleanup();
      if (typeof options.onConfirm === "function") options.onConfirm(assembled, Object.assign({}, values));
    }
    function onKeydown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      }
    }

    closeBtn.addEventListener("click", cancel);
    cancelBtn.addEventListener("click", cancel);
    skipBtn.addEventListener("click", skip);
    confirmBtn.addEventListener("click", confirm);
    backdrop.addEventListener("click", function (event) {
      if (event.target === backdrop) cancel();
    });
    doc.addEventListener("keydown", onKeydown);

    updatePreview();
    card.append(header, fields, previewWrap, footer);
    backdrop.append(card);
    doc.body.append(backdrop);
    return backdrop;
  }

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    extractVariables: extractVariables,
    fillVariables: fillVariables,
    loadVarHistory: loadVarHistory,
    saveVarHistory: saveVarHistory,
    openVariableModal: openVariableModal
  };

  global.__jsbPromptVariables = api;
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
