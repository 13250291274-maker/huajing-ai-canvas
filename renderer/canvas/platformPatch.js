(() => {
  // v0.3.32：仅保留 ChatOpens 镜像平台，4 个镜像网址功能等价，可按可用性切换。
  const MIRRORS = [
    { id: "com", label: "ChatOpens · com", note: "www.chatopens.com" },
    { id: "ai", label: "ChatOpens · ai", note: "www.chatopens.ai" },
    { id: "net", label: "ChatOpens · net", note: "www.chatopens.net" },
    { id: "vip", label: "ChatOpens · vip", note: "www.chatopens.vip" }
  ];
  const DEFAULT_MIRROR_ID = "ai";
  const PREFERRED_MIRROR_MIGRATION = "v0.3.32-chatopens-mirrors";
  const AI_PROVIDERS = [
    { id: "chatopens", label: "ChatOpens" },
    { id: "chatopensWork", label: "ChatOpens GPT 工作" },
    { id: "geminiMirror", label: "Gemini 镜像" },
    { id: "gemini", label: "Gemini" },
    { id: "chatgpt", label: "ChatGPT" }
  ];

  function addGeminiMirrorButton(actions) {
    const button = document.createElement("button");
    button.id = "gemini-mirror-entry";
    button.type = "button";
    button.textContent = "Gemini 镜像";
    button.title = "打开 ChatOpens Gemini 选车页，选车进入 Gemini 对话后即可运行任务";
    Object.assign(button.style, {
      height: "32px", padding: "0 10px", border: "1px solid #4a5568", borderRadius: "8px",
      background: "#151a21", color: "#d9e1ea", cursor: "pointer", fontSize: "12px", whiteSpace: "nowrap",
      margin: "0 6px"
    });
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        const result = await chrome.runtime.sendMessage({ type: "OPEN_GEMINI_MIRROR" });
        if (!result?.accepted) throw new Error(result?.error || "无法打开 Gemini 镜像选车页");
        globalThis.__jsbToast("已打开 Gemini 镜像选车页；选车进入 Gemini 对话后再运行任务", { type: "info" });
      } catch (error) {
        globalThis.__jsbToast(error instanceof Error ? error.message : String(error), { type: "error" });
      } finally {
        button.disabled = false;
      }
    });
    actions.append(button);
  }

  function addRefreshRecoveryButton(actions) {
    if (document.getElementById("chatopens-refresh-recover")) return;
    const button = document.createElement("button");
    button.id = "chatopens-refresh-recover";
    button.type = "button";
    button.textContent = "刷新网页并回传";
    button.title = "提交状态不明的任务只从已打开的原对话查找并回传已有图片，不会重新提交；其他任务按原状态恢复";
    Object.assign(button.style, {
      height: "32px", padding: "0 10px", border: "1px solid #4a5568", borderRadius: "8px",
      background: "#151a21", color: "#f8d74a", cursor: "pointer", fontSize: "12px", whiteSpace: "nowrap",
      margin: "0 8px"
    });
    button.addEventListener("click", async () => {
      const originalText = button.textContent;
      button.disabled = true;
      button.textContent = "刷新中…";
      try {
        const result = await chrome.runtime.sendMessage({ type: "REFRESH_CHATOPENS_MONITORS" });
        if (!result?.ok) throw new Error(result?.error || "无法刷新任务网页");
        const parts = [];
        if (result.resultOnlyStarted) parts.push(`${result.resultOnlyStarted} 个提交状态不明的任务正在原对话中查找并回传已有图片，不会重新提交或再次生图`);
        if (result.resultOnlyMissingTab) parts.push(`${result.resultOnlyMissingTab} 个提交状态不明的任务未找到匹配的原对话，保留手动处理状态，未重新提交`);
        if (result.resultOnlySkipped) parts.push(`${result.resultOnlySkipped} 个提交状态不明的任务不满足只读结果回收条件，未重新提交`);
        if (result.resultOnlyAlreadyRunning) parts.push(`${result.resultOnlyAlreadyRunning} 个只读结果回收任务已在运行，未启动重复回收`);
        if (result.resultOnlyFailed) parts.push(`${result.resultOnlyFailed} 个只读结果回收请求未被原网页接受，任务仍保留手动处理状态`);
        if (result.resumed) parts.push(`${result.resumed} 个任务已恢复结果监听，不会重复发送生图请求`);
        if (result.resend) parts.push(`${result.resend} 个任务已刷新并重新发送图片文字，正在生成`);
        if (result.manualActionRequired) parts.push(`${result.manualActionRequired} 个页面需完成网页提示的手动操作后再点刷新`);
        if (result.loginRequired) parts.push(`${result.loginRequired} 个页面需要先登录`);
        if (result.verificationRequired) parts.push(`${result.verificationRequired} 个页面需要先通过人机验证`);
        if (result.missingTab > (result.resultOnlyMissingTab || 0)) parts.push(`${result.missingTab - (result.resultOnlyMissingTab || 0)} 个任务找不到网页标签，请手动重新运行`);
        if (result.failed) parts.push(`${result.failed} 个任务网页刷新失败，请检查网页是否仍打开`);
        globalThis.__jsbToast(parts.join("；") || "没有可刷新的 AI 网页生成任务", { type: "info" });
      } catch (error) {
        globalThis.__jsbToast(error instanceof Error ? error.message : String(error), { type: "error" });
      } finally {
        button.disabled = false;
        button.textContent = originalText;
      }
    });
    // 注入到右侧操作区（不再挂在 .brand-mark 后面——品牌区已移除）
    actions.append(button);
  }

  async function init() {
    if (!globalThis.chrome?.storage?.local) return;
    const stored = await chrome.storage.local.get(["preferredMirror", "preferredMirrorMigration", "preferredProvider", "preferredAiProvider"]);
    let preferredAiProvider = AI_PROVIDERS.some((provider) => provider.id === stored.preferredAiProvider)
      ? stored.preferredAiProvider : "chatopens";
    if (!AI_PROVIDERS.some((provider) => provider.id === stored.preferredAiProvider)) {
      await chrome.storage.local.set({ preferredAiProvider });
    }
    // v0.3.32 迁移：旧版 preferredProvider 键已废弃，统一落到默认镜像（ai）
    let preferredMirror = MIRRORS.some((m) => m.id === stored.preferredMirror) ? stored.preferredMirror : DEFAULT_MIRROR_ID;
    if (stored.preferredMirrorMigration !== PREFERRED_MIRROR_MIGRATION) {
      preferredMirror = DEFAULT_MIRROR_ID;
      await chrome.storage.local.set({ preferredMirror, preferredMirrorMigration: PREFERRED_MIRROR_MIGRATION });
      if (stored.preferredProvider !== undefined) await chrome.storage.local.remove("preferredProvider");
    }
    let tries = 0;
    // P0：150ms 等待型轮询改为事件驱动。挂载逻辑抽成可复用函数，未就绪返回 false。
    const mountSwitcher = () => {
      if (document.getElementById("ai-provider-switcher")) return true;
      const actions = document.querySelector(".topbar-actions");
      if (!actions) return false;
      addRefreshRecoveryButton(actions);
      addGeminiMirrorButton(actions);
      // 画布主窗口的 setWindowOpenHandler 会把 HTTPS 链接交给系统浏览器。
      // 此操作不创建任务，不把当前项目、提示词或图片写进网址。
      if (!document.getElementById("gemini-official-web")) {
        const web = document.createElement("a");
        web.id = "gemini-official-web";
        web.href = "https://gemini.google.com/app";
        web.target = "_blank";
        web.rel = "noopener noreferrer";
        web.textContent = "Gemini 官网 ↗";
        web.title = "用系统默认浏览器手动对话。请自行粘贴提示词、上传图片和带回结果。此处登录不会登录画境内置窗口。";
        Object.assign(web.style, {
          display: "inline-flex", alignItems: "center", height: "32px", padding: "0 9px",
          border: "1px solid #4a5568", borderRadius: "8px", whiteSpace: "nowrap",
          fontSize: "12px", color: "#b5d9ff", background: "#151a21", textDecoration: "none"
        });
        actions.append(web);
      }
      const platformWrap = document.createElement("label");
      platformWrap.id = "ai-platform-switcher";
      platformWrap.title = "新任务默认使用的平台；已有任务可以单独选择平台";
      Object.assign(platformWrap.style, {
        display: "inline-flex", alignItems: "center", gap: "6px", height: "32px",
        padding: "0 9px", border: "1px solid #343c49", borderRadius: "8px",
        background: "#151a21", color: "#d9e1ea", fontSize: "12px", whiteSpace: "nowrap"
      });
      const platformLabel = document.createElement("span");
      platformLabel.textContent = "默认平台";
      const platformSelect = document.createElement("select");
      platformSelect.setAttribute("aria-label", "新任务默认生图平台");
      Object.assign(platformSelect.style, {
        background: "#0f1318", color: "#fff", border: "1px solid #3a4452",
        borderRadius: "6px", height: "24px", padding: "0 6px", outline: "none"
      });
      for (const provider of AI_PROVIDERS) {
        const option = document.createElement("option");
        option.value = provider.id;
        option.textContent = provider.label;
        platformSelect.append(option);
      }
      platformSelect.value = preferredAiProvider;
      platformSelect.addEventListener("change", async () => {
        preferredAiProvider = AI_PROVIDERS.some((provider) => provider.id === platformSelect.value)
          ? platformSelect.value : "chatopens";
        platformSelect.value = preferredAiProvider;
        await chrome.storage.local.set({ preferredAiProvider });
        platformWrap.title = `新任务默认平台：${AI_PROVIDERS.find((provider) => provider.id === preferredAiProvider)?.label || preferredAiProvider}`;
      });
      platformWrap.append(platformLabel, platformSelect);
      const wrap = document.createElement("label");
      wrap.id = "ai-provider-switcher";
      wrap.title = "新任务默认使用的 ChatOpens 镜像网址；已有任务会继续使用各自保存的对话";
      Object.assign(wrap.style, {
        display: "inline-flex", alignItems: "center", gap: "6px", height: "32px",
        padding: "0 9px", border: "1px solid #343c49", borderRadius: "8px",
        background: "#151a21", color: "#d9e1ea", fontSize: "12px", whiteSpace: "nowrap"
      });
      const span = document.createElement("span");
      span.textContent = "镜像网址";
      const select = document.createElement("select");
      select.setAttribute("aria-label", "镜像网址");
      Object.assign(select.style, {
        background: "#0f1318", color: "#fff", border: "1px solid #3a4452",
        borderRadius: "6px", height: "24px", padding: "0 6px", outline: "none"
      });
      for (const m of MIRRORS) {
        const option = document.createElement("option");
        option.value = m.id;
        option.textContent = m.label;
        option.title = m.note;
        select.append(option);
      }
      select.value = MIRRORS.some(m => m.id === preferredMirror) ? preferredMirror : DEFAULT_MIRROR_ID;
      select.addEventListener("change", async () => {
        await chrome.storage.local.set({ preferredMirror: select.value });
        const m = MIRRORS.find(m => m.id === select.value);
        wrap.title = `新任务默认镜像：${m?.label ?? select.value} · ${m?.note ?? ""}`;
      });
      wrap.append(span, select);
      actions.prepend(wrap);
      actions.prepend(platformWrap);
      return true;
    };
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      // 顶栏出现时由统一调度器触发挂载；首帧早于 React 挂载时补一次机会。
      scheduler.register("platformPatch", () => mountSwitcher(), { selectors: [".topbar-actions"] });
      if (!mountSwitcher()) window.setTimeout(() => { if (!mountSwitcher()) scheduler.requestScan("platformPatch"); }, 300);
      return;
    }
    const timer = setInterval(() => {
      if (mountSwitcher()) {
        clearInterval(timer);
        return;
      }
      if (++tries > 80) clearInterval(timer);
    }, 150);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else void init();
})();
