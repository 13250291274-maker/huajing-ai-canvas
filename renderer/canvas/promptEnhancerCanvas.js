(() => {
  "use strict";

  // [升级] 「带参考图发送」入口：与提示词增强并列，增强后直接连全部参考图一起发送。
  const SEND_BUTTON_SELECTOR = "[data-jsb-prompt-enhancer-send-button]";
  const SEND_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="12" height="12" rx="2"></rect><circle cx="7.6" cy="10" r="1.1"></circle><path d="M4.4 16.6l3.2-3.2 2.2 2.2 1.9-1.9 3.6 3.6"></path><path d="M16.8 8.8h3.8"></path><path d="M18.9 6.7l2 2.1-2 2.1"></path></svg>';
  // 写回提示词后，React 还需要一点时间把它落进项目数据；
  // 后台 RUN_TASK 读的是项目数据而不是输入框，太早发会带上旧提示词。
  const RUN_AFTER_DRAFT_DELAY_MS = 400;
  // [修复] 增强结果的等待上限。
  // 场景：增强过程中用户去 ChatOpens 登录/页面跳转，结果消息可能永远回不来；
  // 而 busy 是全局状态，一旦卡住，所有任务卡的两个入口都会灰掉且无法恢复。
  // 正常最耗时路径（开页面 45s + 等生成 180s + 回传）约 4 分钟，取 5 分钟兜底。
  const ENHANCEMENT_RESULT_TIMEOUT_MS = 300_000;
  const BUTTON_SELECTOR = "[data-jsb-prompt-enhancer-button]";
  const MODAL_ID = "jsb-prompt-enhancer-modal";
  const STYLE_ID = "jsb-prompt-enhancer-style";
  const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"></path><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7L19 15z"></path></svg>';
  const OPTIONS_STORAGE_KEY = "jsbPromptEnhancerOptions";
  const MODE_OPTIONS = [
    { value: "standard", label: "通用增强（推荐）", hint: "保留原意，补全主体、构图、光线、材质和画面细节" },
    { value: "commercial", label: "商业产品", hint: "适合产品摄影、电商主图和广告视觉" },
    { value: "portrait", label: "人像摄影", hint: "保留人物身份，强化姿态、镜头和光线" },
    { value: "poster", label: "海报设计", hint: "强化版式、留白、层级和可读性" },
    { value: "illustration", label: "插画概念", hint: "强化造型语言、色彩、材质和氛围" },
    { value: "preserve", label: "只整理不扩写", hint: "只重排和消歧，不新增创意或事实" },
  ];
  const LANGUAGE_OPTIONS = [
    { value: "keep", label: "保持原文语言" },
    { value: "zh", label: "中文" },
    { value: "en", label: "English" },
  ];

  const state = {
    busy: false,
    requestId: null,
    original: "",
    optimized: "",
    taskId: "",
    input: null,
    card: null,
    triggerButton: null,
    cancelPromise: null,
    mode: "standard",
    language: "keep",
    // 本次增强是否要在完成后连参考图一起发送（由「带参考图发送」入口触发）。
    sendWithImages: false,
    // 结果等待超时定时器句柄（见 ENHANCEMENT_RESULT_TIMEOUT_MS）。
    resultTimer: 0,
  };

  let optionsLoaded = false;

  function loadStoredOptions() {
    if (optionsLoaded) return;
    optionsLoaded = true;
    try {
      const stored = JSON.parse(localStorage.getItem(OPTIONS_STORAGE_KEY) || "{}");
      if (MODE_OPTIONS.some((item) => item.value === stored.mode)) state.mode = stored.mode;
      if (LANGUAGE_OPTIONS.some((item) => item.value === stored.language)) state.language = stored.language;
    } catch {
    }
  }

  function saveStoredOptions() {
    try {
      localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify({ mode: state.mode, language: state.language }));
    } catch {
    }
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      [data-jsb-prompt-enhancer-button] { position: relative; }
      [data-jsb-prompt-enhancer-button].jsb-pe-busy svg,
      [data-jsb-prompt-enhancer-button].jsb-pe-busy span { animation: jsb-pe-spin .8s linear infinite; }
      @keyframes jsb-pe-spin { to { transform: rotate(360deg); } }
      #${MODAL_ID} { position: fixed; inset: 0; z-index: 2147483646; display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; background: rgba(3, 7, 18, .58); backdrop-filter: blur(4px); font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
      #${MODAL_ID}[hidden] { display: none !important; }
      #${MODAL_ID} .jsb-pe-card { display: flex; flex-direction: column; width: min(820px, 100%); max-height: 86vh; box-sizing: border-box; padding: 20px; border: 1px solid rgba(148,163,255,.2); border-radius: 20px; color: #e8ecf7; background: radial-gradient(circle at 0 0, rgba(90,111,242,.15), transparent 34%), linear-gradient(145deg, #171e30, #111622 72%); box-shadow: 0 24px 80px rgba(0,0,0,.62), 0 0 0 1px rgba(255,255,255,.03) inset; }
      #${MODAL_ID} .jsb-pe-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
      #${MODAL_ID} .jsb-pe-heading { display: flex; min-width: 0; align-items: flex-start; gap: 10px; }
      #${MODAL_ID} .jsb-pe-mark { display: grid; width: 32px; height: 32px; flex: 0 0 32px; place-items: center; border: 1px solid rgba(137,157,255,.35); border-radius: 10px; color: #b9c6ff; background: rgba(95,119,255,.16); }
      #${MODAL_ID} .jsb-pe-mark svg { width: 17px; height: 17px; }
      #${MODAL_ID} .jsb-pe-title-wrap { min-width: 0; }
      #${MODAL_ID} .jsb-pe-title { font-size: 16px; font-weight: 750; letter-spacing: .01em; }
      #${MODAL_ID} .jsb-pe-subtitle { margin-top: 3px; color: #8d9abd; font-size: 12px; line-height: 1.5; }
      #${MODAL_ID} .jsb-pe-badge { display: inline-flex; margin-left: 6px; padding: 2px 7px; border: 1px solid rgba(116,145,255,.32); border-radius: 999px; color: #aebdff; background: rgba(92,116,246,.15); font-size: 10px; font-weight: 600; vertical-align: 2px; }
      #${MODAL_ID} .jsb-pe-close { border: 0; padding: 4px 8px; color: #9da9c7; background: transparent; font-size: 18px; line-height: 1; cursor: pointer; }
      #${MODAL_ID} .jsb-pe-close:hover { color: #fff; }
      #${MODAL_ID} .jsb-pe-loading { display: flex; min-height: 190px; flex-direction: column; align-items: center; justify-content: center; gap: 14px; color: #b7c4e4; }
      #${MODAL_ID} .jsb-pe-ring { width: 38px; height: 38px; box-sizing: border-box; border: 3px solid rgba(125,151,255,.24); border-top-color: #7d97ff; border-radius: 50%; animation: jsb-pe-spin .8s linear infinite; }
      #${MODAL_ID} .jsb-pe-loading-copy { display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; }
      #${MODAL_ID} .jsb-pe-loading-copy strong { color: #eef2ff; font-size: 14px; }
      #${MODAL_ID} .jsb-pe-loading-copy span { color: #8796bb; font-size: 12px; }
      #${MODAL_ID} .jsb-pe-options { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; margin-bottom: 12px; }
      #${MODAL_ID} .jsb-pe-options-wrap { padding: 12px; border: 1px solid rgba(255,255,255,.09); border-radius: 14px; background: rgba(255,255,255,.035); }
      #${MODAL_ID} .jsb-pe-options-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 9px; color: #aab8db; font-size: 11px; font-weight: 650; }
      #${MODAL_ID} .jsb-pe-options-head span:last-child { color: #7282a7; font-weight: 400; }
      #${MODAL_ID} .jsb-pe-option { display: flex; min-width: 0; flex-direction: column; gap: 5px; }
      #${MODAL_ID} .jsb-pe-option label { color: #93a4ca; font-size: 12px; }
      #${MODAL_ID} .jsb-pe-option select { min-width: 0; padding: 8px 10px; border: 1px solid rgba(255,255,255,.14); border-radius: 9px; color: #e8ecf7; background: #20283a; outline: none; }
      #${MODAL_ID} .jsb-pe-option select:focus { border-color: #6d87ff; }
      #${MODAL_ID} .jsb-pe-option select:disabled { opacity: .55; }
      #${MODAL_ID} .jsb-pe-hint { color: #7787aa; font-size: 11px; line-height: 1.4; }
      #${MODAL_ID} .jsb-pe-body { display: flex; min-height: 0; flex-direction: column; gap: 12px; overflow: auto; }
      #${MODAL_ID} .jsb-pe-section { display: flex; min-width: 0; flex-direction: column; padding: 12px; border: 1px solid rgba(255,255,255,.09); border-radius: 14px; background: rgba(255,255,255,.025); }
      #${MODAL_ID} .jsb-pe-label { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; color: #a9b6d7; font-size: 12px; font-weight: 650; }
      #${MODAL_ID} .jsb-pe-box { min-height: 64px; max-height: 24vh; overflow: auto; padding: 10px 12px; white-space: pre-wrap; word-break: break-word; border: 1px solid rgba(255,255,255,.1); border-radius: 10px; color: #c7d0e8; background: rgba(6,10,20,.35); font-size: 13px; line-height: 1.6; }
      #${MODAL_ID} .jsb-pe-new { width: 100%; min-height: 150px; max-height: 36vh; box-sizing: border-box; resize: vertical; border-color: #607cff; color: #f2f5ff; font: inherit; line-height: 1.6; outline: none; }
      #${MODAL_ID} .jsb-pe-new:focus { box-shadow: 0 0 0 2px rgba(96,124,255,.2); }
      #${MODAL_ID} .jsb-pe-count { margin-left: auto; color: #7787aa; font-size: 11px; font-weight: 400; }
      #${MODAL_ID} .jsb-pe-error { padding: 10px 0; color: #ff929c; white-space: pre-wrap; line-height: 1.55; }
      #${MODAL_ID} .jsb-pe-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 14px; }
      #${MODAL_ID} .jsb-pe-actions button { min-width: 72px; padding: 8px 14px; border: 1px solid rgba(255,255,255,.16); border-radius: 9px; color: #e8ecf7; background: rgba(255,255,255,.05); cursor: pointer; transition: border-color .16s ease, background .16s ease, transform .16s ease; }
      #${MODAL_ID} .jsb-pe-actions button:active { transform: translateY(1px); }
      #${MODAL_ID} .jsb-pe-actions button:hover { border-color: #6d87ff; background: rgba(109,135,255,.16); }
      #${MODAL_ID} .jsb-pe-actions .jsb-pe-accept { border-color: #607cff; color: #fff; background: #526df2; }
      #${MODAL_ID} .jsb-pe-actions .jsb-pe-accept:hover { background: #6680ff; }
      #${MODAL_ID} .jsb-pe-actions .jsb-pe-reject { color: #aeb8d0; }
      #${MODAL_ID} .jsb-pe-actions .jsb-pe-retry { border-color: rgba(255,171,91,.45); color: #ffd5a4; background: rgba(189,111,42,.14); }
      #${MODAL_ID} .jsb-pe-actions .jsb-pe-copy { color: #bdc9e8; }
      @media (max-width: 560px) { #${MODAL_ID} .jsb-pe-card { padding: 14px; border-radius: 16px; } #${MODAL_ID} .jsb-pe-options { grid-template-columns: 1fr; } #${MODAL_ID} .jsb-pe-actions { flex-wrap: wrap; } #${MODAL_ID} .jsb-pe-actions button { flex: 1 1 auto; } }
    `;
    document.head.appendChild(style);
  }

  function taskIdForCard(card) {
    const node = card?.closest?.(".react-flow__node");
    return node?.getAttribute("data-nodeid") || node?.getAttribute("data-id") || "";
  }

  function cardForTaskId(taskId) {
    for (const node of document.querySelectorAll(".react-flow__node")) {
      if ((node.getAttribute("data-nodeid") || node.getAttribute("data-id")) !== taskId) continue;
      const card = node.querySelector(".task-card");
      if (card) return card;
    }
    return null;
  }

  function currentProjectId() {
    return document.querySelector(".project-picker select")?.value?.trim() || "";
  }

  function taskInput(card) {
    return card?.querySelector?.("textarea.task-prompt") || null;
  }

  function taskIsRunning(card) {
    const run = card?.querySelector?.('.run-button[aria-busy="true"]');
    const status = card?.querySelector?.(".task-status")?.getAttribute("data-status") || "";
    return Boolean(run || ["queued", "sending", "generating"].includes(status));
  }

  function setCanvasDraft(input, text) {
    if (!input) return false;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(input, text);
    else input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return input.value === text;
  }

  function updateResultCount(modal, text) {
    const count = modal?.querySelector?.(".jsb-pe-count");
    if (count) count.textContent = `${String(text || "").length} 字符`;
  }

  function syncOptionControls(disabled) {
    const modal = document.getElementById(MODAL_ID);
    if (!modal) return;
    modal.querySelectorAll(".jsb-pe-mode, .jsb-pe-language").forEach((control) => { control.disabled = disabled; });
  }

  function ensureModal() {
    loadStoredOptions();
    let modal = document.getElementById(MODAL_ID);
    if (modal) return modal;
    modal = document.createElement("div");
    modal.id = MODAL_ID;
    modal.hidden = true;
    const modeOptions = MODE_OPTIONS.map((item) => `<option value="${item.value}">${item.label}</option>`).join("");
    const languageOptions = LANGUAGE_OPTIONS.map((item) => `<option value="${item.value}">${item.label}</option>`).join("");
    modal.innerHTML = `
      <div class="jsb-pe-card" role="dialog" aria-modal="true" aria-labelledby="jsb-pe-title">
        <div class="jsb-pe-head"><div class="jsb-pe-heading"><span class="jsb-pe-mark" aria-hidden="true">${ICON}</span><div class="jsb-pe-title-wrap"><div id="jsb-pe-title" class="jsb-pe-title">提示词增强 <span class="jsb-pe-badge">通用增强</span></div><div class="jsb-pe-subtitle">保留你的原意，补全画面信息，让提示词更容易被模型准确执行</div></div></div><button type="button" class="jsb-pe-close" aria-label="关闭">×</button></div>
        <div class="jsb-pe-options-wrap"><div class="jsb-pe-options-head"><span>增强设置</span><span>默认使用通用增强</span></div><div class="jsb-pe-options">
          <div class="jsb-pe-option"><label for="jsb-pe-mode">增强方向</label><select id="jsb-pe-mode" class="jsb-pe-mode">${modeOptions}</select><span class="jsb-pe-hint jsb-pe-mode-hint"></span></div>
          <div class="jsb-pe-option"><label for="jsb-pe-language">输出语言</label><select id="jsb-pe-language" class="jsb-pe-language">${languageOptions}</select><span class="jsb-pe-hint">可选中文、英文或跟随原文</span></div>
        </div></div>
        <div class="jsb-pe-loading" role="status" aria-live="polite"><div class="jsb-pe-ring"></div><div class="jsb-pe-loading-copy"><strong>正在优化你的提示词</strong><span>正在打开 ChatOpens 页面，请稍候…</span></div></div>
        <div class="jsb-pe-body" hidden>
          <div class="jsb-pe-section"><div class="jsb-pe-label">增强前</div><div class="jsb-pe-box jsb-pe-original"></div></div>
          <div class="jsb-pe-section"><div class="jsb-pe-label">增强后 <span class="jsb-pe-count"></span></div><textarea class="jsb-pe-box jsb-pe-new" spellcheck="false"></textarea></div>
          <div class="jsb-pe-error" hidden></div>
        </div>
        <div class="jsb-pe-actions" hidden><button type="button" class="jsb-pe-retry" hidden>重新尝试</button><button type="button" class="jsb-pe-copy" hidden>复制</button><button type="button" class="jsb-pe-reject">关闭</button><button type="button" class="jsb-pe-accept">采用</button></div>
      </div>`;
    const modeSelect = modal.querySelector(".jsb-pe-mode");
    const languageSelect = modal.querySelector(".jsb-pe-language");
    modeSelect.value = state.mode;
    languageSelect.value = state.language;
    const updateOptions = () => {
      state.mode = MODE_OPTIONS.some((item) => item.value === modeSelect.value) ? modeSelect.value : "standard";
      state.language = LANGUAGE_OPTIONS.some((item) => item.value === languageSelect.value) ? languageSelect.value : "keep";
      const selected = MODE_OPTIONS.find((item) => item.value === state.mode);
      modal.querySelector(".jsb-pe-mode-hint").textContent = selected?.hint || "";
      saveStoredOptions();
    };
    modeSelect.addEventListener("change", updateOptions);
    languageSelect.addEventListener("change", updateOptions);
    updateOptions();
    modal.querySelector(".jsb-pe-new").addEventListener("input", (event) => {
      state.optimized = event.target.value;
      updateResultCount(modal, state.optimized);
    });
    modal.querySelector(".jsb-pe-close").addEventListener("click", () => closeModal(true));
    modal.querySelector(".jsb-pe-reject").addEventListener("click", () => closeModal(true));
    modal.querySelector(".jsb-pe-accept").addEventListener("click", acceptResult);
    modal.querySelector(".jsb-pe-copy").addEventListener("click", copyResult);
    modal.querySelector(".jsb-pe-retry").addEventListener("click", retryEnhancement);
    modal.addEventListener("click", (event) => {
      if (event.target === modal && !state.busy) closeModal(true);
    });
    document.body.appendChild(modal);
    return modal;
  }

  function resetModalContent(modal) {
    modal.querySelector(".jsb-pe-loading").hidden = false;
    modal.querySelector(".jsb-pe-body").hidden = true;
    modal.querySelector(".jsb-pe-actions").hidden = true;
    modal.querySelector(".jsb-pe-retry").hidden = true;
    modal.querySelector(".jsb-pe-copy").hidden = true;
    modal.querySelector(".jsb-pe-accept").hidden = false;
    modal.querySelector(".jsb-pe-error").hidden = true;
    modal.querySelectorAll(".jsb-pe-section").forEach((section) => { section.hidden = false; });
    syncOptionControls(true);
  }

  function showLoading() {
    const modal = ensureModal();
    resetModalContent(modal);
    modal.setAttribute("aria-busy", "true");
    modal.hidden = false;
    syncOptionControls(true);
    modal.querySelector(".jsb-pe-close").focus();
  }

  function showCompare(original, optimized) {
    const modal = ensureModal();
    modal.querySelector(".jsb-pe-loading").hidden = true;
    modal.querySelector(".jsb-pe-body").hidden = false;
    modal.querySelector(".jsb-pe-actions").hidden = false;
    modal.querySelector(".jsb-pe-original").textContent = original;
    modal.querySelector(".jsb-pe-new").value = optimized;
    updateResultCount(modal, optimized);
    modal.querySelector(".jsb-pe-retry").hidden = true;
    modal.querySelector(".jsb-pe-copy").hidden = false;
    modal.querySelector(".jsb-pe-accept").hidden = false;
    modal.querySelector(".jsb-pe-error").hidden = true;
    modal.setAttribute("aria-busy", "false");
    modal.hidden = false;
    syncOptionControls(false);
    modal.querySelector(".jsb-pe-accept").focus();
  }

  function showError(message) {
    const modal = ensureModal();
    modal.querySelector(".jsb-pe-loading").hidden = true;
    modal.querySelector(".jsb-pe-body").hidden = false;
    modal.querySelector(".jsb-pe-actions").hidden = false;
    modal.querySelectorAll(".jsb-pe-section").forEach((section) => { section.hidden = true; });
    modal.querySelector(".jsb-pe-retry").hidden = false;
    modal.querySelector(".jsb-pe-copy").hidden = true;
    modal.querySelector(".jsb-pe-accept").hidden = true;
    const error = modal.querySelector(".jsb-pe-error");
    error.hidden = false;
    error.textContent = message || "提示词增强失败";
    modal.setAttribute("aria-busy", "false");
    modal.hidden = false;
    syncOptionControls(false);
    modal.querySelector(".jsb-pe-close").focus();
  }

  function closeModal(ignorePending) {
    // 无论哪种关闭路径（用户点 ×、Esc、发送后收起）都撤掉超时兜底。
    disarmResultTimeout();
    const requestId = state.requestId;
    if (ignorePending && requestId && globalThis.chrome?.runtime?.sendMessage) {
      const cancelPromise = chrome.runtime.sendMessage({ type: "CANCEL_PROMPT_ENHANCEMENT", requestId }).catch(() => {});
      state.cancelPromise = cancelPromise;
      void cancelPromise.finally(() => {
        if (state.cancelPromise === cancelPromise) state.cancelPromise = null;
      });
    }
    state.requestId = null;
    const modal = document.getElementById(MODAL_ID);
    if (modal) modal.hidden = true;
    state.busy = false;
    state.original = "";
    state.optimized = "";
    state.taskId = "";
    state.input = null;
    state.card = null;
    const triggerButton = state.triggerButton;
    state.triggerButton = null;
    syncButtons();
    if (triggerButton?.isConnected) window.setTimeout(() => triggerButton.focus(), 0);
  }

  function acceptResult() {
    const card = state.card?.isConnected ? state.card : cardForTaskId(state.taskId);
    const input = state.input?.isConnected ? state.input : taskInput(card);
    const edited = document.getElementById(MODAL_ID)?.querySelector(".jsb-pe-new")?.value?.trim() || state.optimized.trim();
    state.optimized = edited;
    if (!input || !state.optimized) {
      showError("画布任务已经被移除，无法写回改写结果");
      return;
    }
    if (!setCanvasDraft(input, state.optimized)) {
      showError("无法将改写结果写回画布输入框");
      return;
    }
    closeModal(false);
  }

  // [升级] 两个入口共用一套禁用/忙碌状态与图标风格，只是标题与后续动作不同。
  function syncButton(button, card, isSendButton = false) {
    const input = taskInput(card);
    const empty = !input || !input.value.trim();
    const disabled = state.busy || empty || taskIsRunning(card);
    button.disabled = disabled;
    button.classList.toggle("jsb-pe-busy", state.busy);
    // [LUNA] 写前比对：innerHTML 每次赋值都会触发解析与可能的 mutation 回调，
    // 值没变时跳过，避免调度器自激循环。
    const nextHtml = state.busy ? '<span aria-hidden="true">⟳</span>' : (isSendButton ? SEND_ICON : ICON);
    if (button.innerHTML !== nextHtml) button.innerHTML = nextHtml;
    const label = isSendButton ? "带参考图发送" : "提示词增强";
    button.title = state.busy ? `${label}中…` : empty ? `${label}（请先输入提示词）` : taskIsRunning(card) ? "任务运行中" : label;
    button.setAttribute("aria-label", button.title);
  }

  function syncButtons() {
    document.querySelectorAll(BUTTON_SELECTOR).forEach((button) => {
      const card = button.closest(".task-card");
      if (card) syncButton(button, card, false);
    });
    document.querySelectorAll(SEND_BUTTON_SELECTOR).forEach((button) => {
      const card = button.closest(".task-card");
      if (card) syncButton(button, card, true);
    });
  }

  /** 在任务卡操作区里确保某个入口按钮存在。 */
  function ensureSingleButton(actions, selector, isSendButton) {
    let button = actions.querySelector(selector);
    if (button) return button;
    button = document.createElement("button");
    button.type = "button";
    button.className = "icon-button nodrag";
    button.dataset[isSendButton ? "jsbPromptEnhancerSendButton" : "jsbPromptEnhancerButton"] = "true";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const ownerCard = actions.closest(".task-card");
      if (ownerCard) requestEnhancement(ownerCard, button, { sendWithImages: isSendButton });
    });
    actions.appendChild(button);
    return button;
  }

  function ensureButton(card) {
    const actions = card.querySelector(".task-card__actions");
    if (!actions) return;
    // 两个入口紧邻排列：先「提示词增强」，后「带参考图发送」。
    const enhanceButton = ensureSingleButton(actions, BUTTON_SELECTOR, false);
    const sendButton = ensureSingleButton(actions, SEND_BUTTON_SELECTOR, true);
    card.dataset.jsbPromptEnhancerReady = "true";
    syncButton(enhanceButton, card, false);
    syncButton(sendButton, card, true);
  }

  function scan(roots = [], full = false) {
    injectStyle();
    if (full) {
      document.querySelectorAll(".task-card").forEach(ensureButton);
    } else {
      roots.forEach((root) => {
        if (root.nodeType !== Node.ELEMENT_NODE) return;
        if (root.matches(".task-card")) ensureButton(root);
        root.querySelectorAll?.(".task-card").forEach(ensureButton);
      });
    }
    syncButtons();
  }

  async function sendPromptEnhancementRequest(request, requestId) {
    if (state.cancelPromise) await state.cancelPromise;
    const response = await chrome.runtime.sendMessage({
      type: "ENHANCE_CANVAS_PROMPT",
      requestId,
      projectId: request.projectId,
      taskId: request.taskId,
      text: request.text,
      mode: request.mode,
      language: request.language,
      // [升级] 只有「带参考图发送」入口才让后台附带参考图；
      // 普通「提示词增强」保持纯文本改写，不上传图片。
      withImages: request.withImages === true,
    });
    if (response?.accepted !== true) {
      throw new Error(response?.error || "后台没有接收提示词增强请求");
    }
    return response;
  }

  function currentEnhancementOptions() {
    loadStoredOptions();
    const modal = document.getElementById(MODAL_ID);
    return {
      mode: modal?.querySelector(".jsb-pe-mode")?.value || state.mode || "standard",
      language: modal?.querySelector(".jsb-pe-language")?.value || state.language || "keep",
    };
  }

  // [修复] 结果等待超时兜底：到点后解锁按钮并给出提示，避免入口永久变灰。
  function armResultTimeout(requestId) {
    disarmResultTimeout();
    state.resultTimer = setTimeout(() => {
      if (state.requestId !== requestId || !state.busy) return;
      state.requestId = null;
      state.busy = false;
      state.sendWithImages = false;
      syncButtons();
      showError("提示词增强长时间没有返回（可能在登录或页面跳转时被中断），已解除按钮占用；请重试");
    }, ENHANCEMENT_RESULT_TIMEOUT_MS);
  }

  function disarmResultTimeout() {
    if (state.resultTimer) {
      clearTimeout(state.resultTimer);
      state.resultTimer = 0;
    }
  }

  function startEnhancement(request, card, button, input, options = {}) {
    const requestId = crypto.randomUUID();
    state.busy = true;
    state.requestId = requestId;
    state.original = request.text;
    state.optimized = "";
    state.taskId = request.taskId;
    state.input = input;
    state.card = card;
    state.triggerButton = button;
    state.mode = request.mode || "standard";
    state.language = request.language || "keep";
    // [升级] 记录本次是否为「带参考图发送」，结果回来时据此决定弹对比还是直接发送。
    state.sendWithImages = options.sendWithImages === true;
    // 两种模式都显示加载框：带参考图发送也要让用户能看到进度、能随时点 × 取消，
    // 否则一旦结果回不来，用户既看不到状态也没有恢复入口。
    const modal = ensureModal();
    modal.querySelector(".jsb-pe-mode").value = state.mode;
    modal.querySelector(".jsb-pe-language").value = state.language;
    showLoading();
    void sendPromptEnhancementRequest(request, requestId).then(() => {
      if (state.requestId !== requestId) return;
      // ack 后开始计时：结果消息迟迟不来（登录/跳转/页面丢失）也要能自动解锁。
      armResultTimeout(requestId);
    }).catch((error) => {
      if (state.requestId !== requestId) return;
      disarmResultTimeout();
      state.busy = false;
      state.sendWithImages = false;
      syncButtons();
      showError(error instanceof Error ? error.message : String(error));
    });
  }

  function requestEnhancement(card, button, options = {}) {
    if (state.busy || button.disabled) return;
    const input = taskInput(card);
    const text = input?.value || "";
    const projectId = currentProjectId();
    const taskId = taskIdForCard(card);
    const policy = globalThis.__jsbPromptEnhancerPolicy;
    const request = policy?.validateEnhanceRequest({
      type: "ENHANCE_CANVAS_PROMPT",
      projectId,
      taskId,
      text,
      ...currentEnhancementOptions(),
      withImages: options.sendWithImages === true,
    });
    if (!request?.ok) {
      showError(request?.error || "画布任务信息不完整");
      return;
    }
    startEnhancement(request, card, button, input, options);
  }

  function retryEnhancement() {
    if (state.busy) return;
    const card = state.card?.isConnected ? state.card : cardForTaskId(state.taskId);
    const input = state.input?.isConnected ? state.input : taskInput(card);
    const button = state.triggerButton?.isConnected ? state.triggerButton : card?.querySelector(BUTTON_SELECTOR);
    if (!card || !input || !button || !input.value.trim()) {
      showError("画布任务已经被移除或提示词为空");
      return;
    }
    if (taskIsRunning(card)) {
      showError("任务已开始运行，请等待任务结束后再增强");
      return;
    }
    const policy = globalThis.__jsbPromptEnhancerPolicy;
    const request = policy?.validateEnhanceRequest({
      type: "ENHANCE_CANVAS_PROMPT",
      projectId: currentProjectId(),
      taskId: taskIdForCard(card),
      text: input.value,
      ...currentEnhancementOptions(),
    });
    if (!request?.ok) {
      showError(request?.error || "画布任务信息不完整");
      return;
    }
    startEnhancement(request, card, button, input);
  }

  async function copyResult() {
    const modal = document.getElementById(MODAL_ID);
    const text = modal?.querySelector(".jsb-pe-new")?.value?.trim() || state.optimized.trim();
    if (!text) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("浏览器未提供复制权限");
      await navigator.clipboard.writeText(text);
      const button = modal?.querySelector(".jsb-pe-copy");
      if (!button) return;
      const originalLabel = button.textContent;
      button.textContent = "已复制";
      window.setTimeout(() => { if (button.isConnected) button.textContent = originalLabel; }, 1200);
    } catch (error) {
      showError(error instanceof Error ? error.message : "复制失败，请手动选择文本复制");
    }
  }

  /**
   * [升级] 「带参考图发送」的收尾动作。
   *
   * 增强结果拿到后：先把改写后的提示词写回任务输入框（与弹窗里的「采用」完全一致的逻辑，
   * 因此会经过画布既有的持久化链路），再走一次标准的 RUN_TASK。
   * 参考图不需要在这里处理——后台执行任务时本来就会把该任务连线上的全部参考图
   * （或任务选择「全局参考图」时的全局图片）一起上传，与直接点「运行」完全一样。
   */
  async function sendWithImagesAndRun(snapshot) {
    const { card, input, text, projectId, taskId } = snapshot;
    if (!card || !input) {
      showError("画布任务已经被移除，无法发送");
      return;
    }
    if (taskIsRunning(card)) {
      showError("任务已开始运行，请等待任务结束后再发送");
      return;
    }
    if (!setCanvasDraft(input, text)) {
      showError("无法将改写结果写回画布输入框");
      return;
    }
    if (!projectId || !taskId) {
      showError("画布任务信息不完整，无法发送");
      return;
    }
    // 后台 RUN_TASK 读取的是项目数据里的提示词，不是输入框，
    // 因此要等画布把刚写回的草稿持久化完成，否则发出去的还是旧提示词。
    await new Promise((resolve) => setTimeout(resolve, RUN_AFTER_DRAFT_DELAY_MS));
    try {
      const response = await chrome.runtime.sendMessage({ type: "RUN_TASK", projectId, taskId });
      if (response?.accepted !== true) {
        showError(response?.error || "后台没有接收运行请求");
        return;
      }
      if (typeof globalThis.__jsbToast === "function") {
        globalThis.__jsbToast("已提交：增强后的提示词 + 全部参考图", "success");
      }
    } catch (error) {
      showError(error instanceof Error ? error.message : String(error));
    }
  }

  function handleEnhancementResult(result) {
    if (result?.type !== "PROMPT_ENHANCEMENT_RESULT" || result.requestId !== state.requestId) return;
    // 结果已到，先撤掉超时兜底，再取走本次模式。
    disarmResultTimeout();
    const sendWithImages = state.sendWithImages === true;
    state.busy = false;
    state.sendWithImages = false;
    syncButtons();
    if (result.ok !== true || typeof result.text !== "string" || !result.text.trim()) {
      showError(result.error || "ChatOpens 网页没有返回有效的改写结果");
      return;
    }
    state.optimized = result.text.trim();
    if (sendWithImages) {
      // 快照后再执行：下面有异步等待，期间用户可能又点了别的任务卡，
      // 直接读 state 会拿到别的任务信息。
      const card = state.card?.isConnected ? state.card : cardForTaskId(state.taskId);
      const input = state.input?.isConnected ? state.input : taskInput(card);
      const snapshot = {
        card,
        input,
        text: state.optimized,
        projectId: currentProjectId(),
        taskId: taskIdForCard(card) || state.taskId,
      };
      // 收起加载框再发送；发送失败时 showError 会重新弹框提示。
      closeModal(false);
      void sendWithImagesAndRun(snapshot);
      return;
    }
    showCompare(state.original, state.optimized);
  }

  if (globalThis.chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((result) => handleEnhancementResult(result));
  }

  document.addEventListener("keydown", (event) => {
    const modal = document.getElementById(MODAL_ID);
    if (!modal || modal.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeModal(true);
    } else if (event.key === "Enter" && event.target?.matches?.(".jsb-pe-new") && (event.ctrlKey || event.metaKey) && !state.busy) {
      event.preventDefault();
      acceptResult();
    } else if (event.key === "Enter" && !event.target?.matches?.(".jsb-pe-new") && !state.busy && !modal.querySelector(".jsb-pe-actions").hidden) {
      event.preventDefault();
      acceptResult();
    }
  }, true);

  let scanFrame = 0;
  let scanRoots = [];
  let scanAll = true;
  function scheduleScan(records = [], full = false) {
    scanAll = scanAll || full;
    for (const record of records) {
      for (const node of record.addedNodes || []) {
        if (node.nodeType === Node.ELEMENT_NODE) scanRoots.push(node);
      }
    }
    if (scanFrame) return;
    scanFrame = window.requestAnimationFrame(() => {
      scanFrame = 0;
      const roots = scanRoots;
      const fullScan = scanAll;
      scanRoots = [];
      scanAll = false;
      scan(roots, fullScan);
    });
  }
  const observer = new MutationObserver((records) => scheduleScan(records));
  const start = () => {
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      // [LUNA] 带 selectors：只响应任务卡 / 操作区 / 输入框脏区，不再全树触发。
      scheduler.register("promptEnhancer", (context) => scan(context.roots || [], false), {
        selectors: [".task-card", ".task-card__actions", "textarea.task-prompt"]
      });
      scan([], true);
      return;
    }
    scheduleScan([], true);
    if (document.body) observer.observe(document.body, { childList: true, subtree: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
