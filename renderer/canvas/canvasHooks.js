// 杰视帮GPT压榨器 v0.3.5 - 画布增强钩子
// 在画布页面（扩展自身的 index.html）被 index.html 以普通 <script> 加载。
// 负责：
//  1) 在每个任务卡上注入“镜像网址”选择器（按任务选择 ChatOpens 的 4 个镜像之一）。
//  2) 给普通图片节点（media-node，非 result-node）注入“下载图片”按钮（一键下载/可另存为）。
// 说明：
//  - 节点 id 通过 React Flow 的 .react-flow__node[data-id]/[data-nodeid] 读取。
//  - 任务平台写入 chrome.storage.local 的 taskProvider:<节点id>，后台运行/打开时读取。
(() => {
  "use strict";

  // ---- 把 图片/文件/链接 拖到画布时，确保浏览器不死板地“打开该文件”，而是真正进入拖放流程 ----
  function isExternalDrag(dt) {
    const types = dt ? Array.from(dt.types || []) : [];
    return types.includes("Files") || types.includes("text/uri-list");
  }
  document.addEventListener("dragover", (e) => {
    if (isExternalDrag(e.dataTransfer)) e.preventDefault();
  }, true);
  document.addEventListener("drop", (e) => {
    if (isExternalDrag(e.dataTransfer)) e.preventDefault();
  }, true);

  // v0.3.32：仅 ChatOpens 镜像平台，4 个镜像网址等价可选；空值表示跟随全局设置。
  const MIRRORS = [
    { id: "", label: "跟随全局" },
    { id: "com", label: "ChatOpens · com", note: "www.chatopens.com" },
    { id: "ai", label: "ChatOpens · ai", note: "www.chatopens.ai" },
    { id: "net", label: "ChatOpens · net", note: "www.chatopens.net" },
    { id: "vip", label: "ChatOpens · vip", note: "www.chatopens.vip" }
  ];

  function nodeIdOf(el) {
    const wrap = el && el.closest ? el.closest(".react-flow__node") : null;
    return (wrap && (wrap.getAttribute("data-id") || wrap.getAttribute("data-nodeid"))) || "";
  }

  // v0.4.1：与 taskPromptPolicy.js 保持一致；画布页不加载该策略脚本，因此在钩子层保留清单。
  const ASPECT_VARIANT_RATIOS = [
    { value: "auto", label: "自动" },
    { value: "1:1", label: "1:1" },
    { value: "3:4", label: "3:4" },
    { value: "4:3", label: "4:3" },
    { value: "4:5", label: "4:5" },
    { value: "5:4", label: "5:4" },
    { value: "2:3", label: "2:3" },
    { value: "3:2", label: "3:2" },
    { value: "9:16", label: "9:16" },
    { value: "16:9", label: "16:9" },
    { value: "21:9", label: "21:9" }
  ];

  function aspectVariantStatus(card) {
    return card.querySelector(".task-status")?.getAttribute("data-status") || "idle";
  }

  function aspectVariantBusy(card) {
    return ["queued", "sending", "generating"].includes(aspectVariantStatus(card));
  }

  function setMediaNodeTitle(node, title) {
    const label = node?.querySelector(".media-node__label");
    if (!label) return;
    const textNode = [...label.childNodes].find((child) => child.nodeType === Node.TEXT_NODE);
    if (textNode) textNode.nodeValue = title;
    else label.prepend(document.createTextNode(title));
  }

  function waitForVariantMediaNode(previousIds, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const find = () => [...document.querySelectorAll(".media-node:not(.result-node)")].find((node) => {
        const id = nodeIdOf(node);
        return id && !previousIds.has(id);
      });
      const immediate = find();
      if (immediate) { resolve(immediate); return; }
      const observer = new MutationObserver(() => {
        const node = find();
        if (!node) return;
        observer.disconnect();
        resolve(node);
      });
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      window.setTimeout(() => {
        observer.disconnect();
        reject(new Error("画布图片节点创建超时"));
      }, timeoutMs);
    });
  }

  function base64ToFile(base64, mimeType, name) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new File([bytes], name, { type: mimeType || "image/png" });
  }

  async function importAspectVariantImage(message) {
    const currentProject = await (async () => {
      const db = await openRawDb();
      try { return await getCurrentProject(db); } finally { db.close(); }
    })();
    if (!currentProject || currentProject.id !== message.projectId) throw new Error("当前画布不是该比例变体所属画布");
    const stage = document.querySelector(".flow-stage") || document.querySelector(".canvas-app");
    if (!stage || typeof DataTransfer === "undefined") throw new Error("当前画布没有可用的 drop 入口");
    const previousIds = new Set([...document.querySelectorAll(".media-node:not(.result-node)")].map((node) => nodeIdOf(node)).filter(Boolean));
    const transfer = new DataTransfer();
    transfer.items.add(base64ToFile(message.image.base64, message.image.mimeType, `${message.parentTaskName || "生图任务"}-${message.ratio}.png`));
    const rect = stage.getBoundingClientRect();
    let event;
    try {
      event = new DragEvent("drop", { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, dataTransfer: transfer });
    } catch {
      event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        clientX: { value: rect.left + rect.width / 2 },
        clientY: { value: rect.top + rect.height / 2 },
        dataTransfer: { value: transfer }
      });
    }
    stage.dispatchEvent(event);
    const node = await waitForVariantMediaNode(previousIds);
    const title = `${message.parentTaskName || "生图任务"}·${message.ratio}`;
    setMediaNodeTitle(node, title);
    try {
      const renamed = await chrome.runtime.sendMessage({ type: "CANVAS_VARIANT_NODE_RENAMED", projectId: message.projectId, taskId: message.parentTaskId, nodeId: nodeIdOf(node), title });
      if (!renamed?.ok) throw new Error(renamed?.error || "图片节点命名失败");
    } catch (error) {
      // 图片已经通过 React drop 入口写入；命名失败不重复下载，保留本次可见标题并交由下次刷新重试。
      setMediaNodeTitle(node, title);
    }
    return { ok: true, imported: true };
  }

  function showAspectVariantToast(message) {
    toast(message);
    return { ok: true };
  }

  // ---------- 1) 任务平台选择器 ----------
  const AI_PROVIDER_OPTIONS = [
    { id: "", label: "跟随默认" },
    { id: "chatopens", label: "ChatOpens" },
    { id: "chatopensWork", label: "ChatOpens GPT 工作" },
    { id: "geminiMirror", label: "Gemini 镜像" },
    { id: "gemini", label: "Gemini" },
    { id: "geminiBrowser", label: "Gemini 官网联动" },
    { id: "chatgpt", label: "ChatGPT" }
  ];
  let preferredAiProviderCache = "";
  function injectAiProviderSelect(card) {
    if (card.getAttribute("data-jsb-ai-provider-hook")) return;
    const meta = card.querySelector(".task-card__meta");
    const nodeId = nodeIdOf(card);
    if (!meta || !nodeId) return;
    card.setAttribute("data-jsb-ai-provider-hook", "1");

    const label = document.createElement("label");
    label.className = "task-aspect-ratio nodrag nowheel";
    const labelText = document.createElement("span");
    labelText.textContent = "平台";
    const select = document.createElement("select");
    select.setAttribute("aria-label", "任务生图平台");
    Object.assign(select.style, { maxWidth: "115px" });
    for (const provider of AI_PROVIDER_OPTIONS) {
      const option = document.createElement("option");
      option.value = provider.id;
      option.textContent = provider.label;
      select.append(option);
    }
    const key = `taskAiProvider:${nodeId}`;
    const modeKey = `taskGeminiOutput:${nodeId}`;
    const modeWrap = document.createElement("label");
    modeWrap.className = "task-aspect-ratio nodrag nowheel";
    modeWrap.title = "内置 Gemini 自动沿用原规则，带图可能要求出图。官网联动默认对话，生图必须返回图片。";
    const mode = document.createElement("select");
    mode.setAttribute("aria-label", "Gemini 结果类型");
    for (const [value, title] of [["auto", "自动"], ["text", "对话"], ["image", "生图"]]) {
      const item = document.createElement("option");
      item.value = value;
      item.textContent = title;
      mode.append(item);
    }
    modeWrap.append("结果", mode);
    const transfer = document.createElement("button");
    transfer.type = "button";
    transfer.className = "nodrag nowheel";
    transfer.textContent = "复制去官网 ↗";
    transfer.title = "只复制该卡片的提示词到系统剪贴板并打开官网，请自行粘贴和发送。连线文本和参考图需手动补充。";
    Object.assign(transfer.style, {
      padding: "3px 6px", background: "#151a21", color: "#b5d9ff",
      borderRadius: "6px", border: "1px solid #4a5568", cursor: "pointer", fontSize: "12px"
    });
    transfer.addEventListener("click", async (event) => {
      event.stopPropagation();
      const prompt = card.querySelector("textarea.task-prompt")?.value || "";
      if (!prompt.trim()) return toast("请先在任务卡内填写提示词");
      try {
        await navigator.clipboard.writeText(prompt);
      } catch {
        return toast("未能写入系统剪贴板，请手动复制后点击顶部的 Gemini 官网");
      }
      toast("仅已复制卡片提示词，请到官网粘贴。参考图和连线文字需手动补充");
      window.open("https://gemini.google.com/app", "_blank", "noopener,noreferrer");
    });
    const showMode = () => {
      const effectiveProvider = select.value || preferredAiProviderCache;
      const external = effectiveProvider === "geminiBrowser";
      modeWrap.style.display = effectiveProvider === "gemini" || external ? "" : "none";
      transfer.style.display = effectiveProvider === "gemini" ? "" : "none";
      mode.options[0].textContent = external ? "默认对话" : "自动";
    };
    const restoreMode = async () => {
      mode.disabled = true;
      try {
        const saved = (await chrome.storage.local.get(modeKey))?.[modeKey];
        mode.value = ["image", "text"].includes(saved) ? saved : "auto";
      } catch {
        toast("Gemini 结果类型读取失败，请检查任务设置");
      } finally {
        mode.disabled = false;
      }
    };
    mode.addEventListener("change", async () => {
      mode.disabled = true;
      try {
        if (mode.value === "auto") await chrome.storage.local.remove(modeKey);
        else await chrome.storage.local.set({ [modeKey]: mode.value });
      } catch {
        toast("Gemini 结果类型保存失败，已重新读取");
        await restoreMode();
      } finally {
        mode.disabled = false;
      }
    });
    select.addEventListener("change", showMode);
    select.addEventListener("jsb-provider-restored", showMode);
    showMode();
    const restore = () => Promise.resolve(chrome.storage.local.get([key, "preferredAiProvider"]))
      .then((stored) => {
        if (typeof stored?.preferredAiProvider === "string") preferredAiProviderCache = stored.preferredAiProvider;
        const value = stored?.[key] || "";
        select.value = AI_PROVIDER_OPTIONS.some((provider) => provider.id === value) ? value : "";
      })
      .catch(() => { select.value = ""; });
    void restore().then(showMode);
    void restoreMode();
    select.addEventListener("change", async () => {
      try {
        if (select.value) await chrome.storage.local.set({ [key]: select.value });
        else await chrome.storage.local.remove(key);
      } catch (error) {
        toast(`平台设置保存失败：${error?.message || error}`);
      }
    });
    label.append(labelText, select);
    meta.append(label, modeWrap, transfer);
    globalThis.__hjTransferUI?.attach(card,nodeId,transferApi);
  }

  function injectMirrorSelect(card) {
    if (card.getAttribute("data-jsb-mirror-hook")) return;
    const meta = card.querySelector(".task-card__meta");
    const nodeId = nodeIdOf(card);
    // [FIX] 原条件只判 meta：nodeId 为空时也会打上「已注入」标记，
    // 之后 restore/change 都因 !nodeId 直接返回，这张卡的镜像选择永久失效。
    // 与同文件的 injectRefModeSelect 保持一致。
    if (!meta || !nodeId) return;
    card.setAttribute("data-jsb-mirror-hook", "1");

    const label = document.createElement("label");
    label.className = "task-aspect-ratio nodrag nowheel";
    const labelText = document.createElement("span");
    labelText.textContent = "镜像";
    const select = document.createElement("select");
    select.setAttribute("aria-label", "任务镜像网址");
    // 只留宽度约束，配色/圆角等交给 ui-redesign.css，与原生「图像比例」保持一致
    Object.assign(select.style, { maxWidth: "120px" });
    for (const m of MIRRORS) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.label;
      if (m.note) opt.title = m.note;
      select.append(opt);
    }
    // v0.3.32：改存 taskMirror；旧键 taskProvider 仅在值为有效镜像 id 时沿用
    const key = `taskMirror:${nodeId}`;
    const legacyKey = `taskProvider:${nodeId}`;
    const restore = () => {
      if (!nodeId) { select.value = ""; return; }
      // [FIX] 统一兜底：桥接异常时 res 可能为 undefined，`res[key]` 会抛 TypeError。
      Promise.resolve(chrome.storage.local.get([key, legacyKey]))
        .then((res) => {
          const stored = res || {};
          const v = stored[key] || (MIRRORS.some((m) => m.id === stored[legacyKey]) ? stored[legacyKey] : "") || "";
          select.value = MIRRORS.some((m) => m.id === v) ? v : "";
        })
        .catch(() => { select.value = ""; });
    };
    restore();
    // [FIX] async 监听器返回的 Promise 会被浏览器丢弃，任何拒绝都是未处理拒绝，
    // 用户表现为「改了镜像但没生效」且无任何提示。这里补上错误提示。
    select.addEventListener("change", async () => {
      const v = select.value;
      if (!nodeId) return;
      try {
        if (v) await chrome.storage.local.set({ [key]: v });
        else await chrome.storage.local.remove(key);
        await chrome.storage.local.remove(legacyKey);
      } catch (error) {
        toast(`镜像设置保存失败：${error?.message || error}`);
      }
    });
    label.append(labelText, select);
    meta.append(label);
  }

  // ---------- 1b) 参考图来源选择器（v0.3.28 全局参考图模式）----------
  // 任务卡上可选：任务自带（默认，用连线到该任务的图片）/ 全局参考图（用设置面板里统一的一组图）。
  const REF_MODE_PROVIDERS = [
    { id: "", label: "任务自带" },
    { id: "global", label: "全局参考图" }
  ];
  function injectRefModeSelect(card) {
    if (card.getAttribute("data-jsb-refmode-hook")) return;
    const meta = card.querySelector(".task-card__meta");
    const nodeId = nodeIdOf(card);
    if (!meta || !nodeId) return;
    card.setAttribute("data-jsb-refmode-hook", "1");

    const label = document.createElement("label");
    label.className = "task-aspect-ratio nodrag nowheel";
    const labelText = document.createElement("span");
    labelText.textContent = "参考图";
    const select = document.createElement("select");
    select.setAttribute("aria-label", "参考图来源");
    // 同上：只留宽度约束，外观统一由 ui-redesign.css 提供
    Object.assign(select.style, { maxWidth: "110px" });
    for (const p of REF_MODE_PROVIDERS) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.label;
      select.append(opt);
    }
    const key = `taskRefMode:${nodeId}`;
    chrome.storage.local.get(key).then((res) => {
      const v = res[key] || "";
      select.value = v === "global" ? "global" : "";
    }).catch(() => {});
    select.addEventListener("change", async () => {
      const v = select.value === "global" ? "global" : "";
      if (v) await chrome.storage.local.set({ [key]: v });
      else await chrome.storage.local.remove(key);
    });
    label.append(labelText, select);
    meta.append(label);
  }

  function updateAspectVariantButtonState(card) {
    const button = card.querySelector("[data-jsb-aspect-variants]");
    if (!button) return;
    const busy = aspectVariantBusy(card);
    button.disabled = busy;
    button.title = busy ? "任务运行中，暂不能派发比例变体" : "按多个比例复制派发此任务";
  }

  function closeAspectVariantDialog(dialog) {
    if (dialog?.isConnected) dialog.remove();
  }

  function openAspectVariantDialog(card) {
    const existing = document.querySelector("[data-jsb-aspect-variant-dialog]");
    if (existing) existing.remove();
    const dialog = document.createElement("div");
    dialog.className = "jsb-aspect-variant-dialog";
    dialog.setAttribute("data-jsb-aspect-variant-dialog", "1");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "比例变体");
    const title = document.createElement("strong");
    title.textContent = "选择比例变体";
    const options = document.createElement("div");
    options.className = "jsb-aspect-variant-options";
    for (const ratio of ASPECT_VARIANT_RATIOS) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = ratio.value;
      input.checked = ratio.value === "1:1";
      label.append(input, document.createTextNode(ratio.label));
      options.append(label);
    }
    const actions = document.createElement("div");
    actions.className = "jsb-aspect-variant-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "jsb-aspect-variant-cancel";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => closeAspectVariantDialog(dialog));
    const confirmButton = document.createElement("button");
    confirmButton.type = "button";
    confirmButton.className = "jsb-aspect-variant-confirm";
    confirmButton.textContent = "确认加入";
    confirmButton.addEventListener("click", async () => {
      if (aspectVariantBusy(card)) { closeAspectVariantDialog(dialog); return; }
      const ratios = [...options.querySelectorAll("input:checked")].map((input) => input.value);
      if (ratios.length === 0) { toast("请至少选择一个比例"); return; }
      const nodeId = nodeIdOf(card);
      try {
        const db = await openRawDb();
        let project;
        try { project = await getCurrentProject(db); } finally { db.close(); }
        const task = project?.graph?.nodes?.find((node) => node.id === nodeId && node.kind === "task");
        if (!project || !task) throw new Error("找不到当前任务所属画布");
        closeAspectVariantDialog(dialog);
        const result = await chrome.runtime.sendMessage({ type: "RUN_ASPECT_VARIANTS", projectId: project.id, taskId: nodeId, ratios, transparent: Boolean(task.transparentBackground) });
        if (!result?.accepted) throw new Error(result?.error || "比例变体加入队列失败");
        toast(`已加入 ${result.count || ratios.length} 个比例变体`);
      } catch (error) {
        toast(`比例变体失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        updateAspectVariantButtonState(card);
      }
    });
    actions.append(cancel, confirmButton);
    dialog.append(title, options, actions);
    document.body.append(dialog);
    const first = options.querySelector("input");
    first?.focus();
  }

  function injectAspectVariantButton(card) {
    const meta = card.querySelector(".task-card__meta");
    const nodeId = nodeIdOf(card);
    if (!meta || !nodeId) return;
    if (!meta.querySelector("[data-jsb-aspect-variants]")) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "task-aspect-ratio jsb-aspect-variant-button nodrag nowheel";
      button.setAttribute("data-jsb-aspect-variants", "1");
      button.textContent = "比例变体";
      button.addEventListener("click", () => openAspectVariantDialog(card));
      meta.append(button);
    }
    updateAspectVariantButtonState(card);
  }

  // ---------- 2) 图片一键下载 ----------
  async function blobToDataUrl(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    const chunk = 32768;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return `data:${blob.type || "image/png"};base64,${btoa(bin)}`;
  }

  // v0.3.28：从画布数据反查图片节点关联的任务提示词，用作下载文件名，解决 image(x).png 无法分辨的问题。
  async function promptLabelForNode(nodeId) {
    try {
      const db = await openRawDb();
      try {
        const project = await getCurrentProject(db);
        if (!project?.graph?.nodes) return "";
        const nodes = project.graph.nodes;
        const node = nodes.find((n) => String(n.id) === String(nodeId));
        if (!node) return "";
        if (node.kind === "task") return node.prompt || node.name || "";
        if (node.kind === "result" || node.kind === "text_result") {
          const t = nodes.find((n) => n.id === node.taskId && n.kind === "task");
          return t ? (t.prompt || t.name || "") : "";
        }
        if (node.kind === "image") {
          const edge = (project.graph.edges || []).find((e2) => e2.source === node.id && e2.target);
          if (edge) {
            const t = nodes.find((n) => n.id === edge.target && n.kind === "task");
            if (t) return t.prompt || t.name || "";
          }
          return node.title || "";
        }
        return node.title || "";
      } finally {
        db.close();
      }
    } catch (e) {
      return "";
    }
  }

  function injectDownloadButton(node) {
    if (node.getAttribute("data-jsb-download-hook")) return;
    const img = node.querySelector(".media-node__preview img");
    const label = node.querySelector(".media-node__label");
    if (!img || !label) return;
    node.setAttribute("data-jsb-download-hook", "1");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "icon-button nodrag nowheel";
    btn.setAttribute("aria-label", "下载图片");
    btn.title = "下载图片（文件名=关联任务提示词+时间戳）";
    btn.textContent = "下载";
    Object.assign(btn.style, { marginLeft: "8px", cursor: "pointer", color: "#d9e1ea" });
    btn.addEventListener("click", async () => {
      try {
        let url = img.currentSrc || img.src || "";
        if (!url) { alert("没有可下载的图片"); return; }
        let ext = "png";
        if (url.startsWith("blob:")) {
          const blob = await fetch(url).then((r) => r.blob());
          ext = (blob.type || "image/png").split("/")[1] || "png";
          url = await blobToDataUrl(blob);
        } else if (/^data:image\//.test(url)) {
          ext = (url.slice(5, url.indexOf(";")) || "image/png").split("/")[1] || "png";
        }
        // v0.3.28：文件名 = 关联任务提示词摘要 + 时间戳，不再用画布图片-时间戳或 assetId。
        const policy = globalThis.__jsbFeaturesPolicy;
        const promptLabel = await promptLabelForNode(nodeIdOf(node));
        const filename = policy?.buildAssetFileName
          ? policy.buildAssetFileName({ prompt: promptLabel, fallback: "画布图片", ext })
          : `画布图片-${Date.now()}.${ext}`;
        await chrome.downloads.download({ url, filename, saveAs: true });
      } catch (e) {
        setTimeout(() => alert(`下载失败：${(e && e.message) || e}`), 0);
      }
    });
    label.append(btn);
  }

  // ---------- A3 手动备份 ----------
  async function blobToBase64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    const chunk = 32768;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(bin);
  }
  function openRawDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("gpt-node-canvas");
      req.onupgradeneeded = () => {
        const db = req.result;
        const ensure = (name) => { if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" }); };
        ensure("projects"); ensure("assets"); ensure("runs"); ensure("libraryItems"); ensure("settings");
      };
      req.onsuccess = () => resolve(req.result);
      req.onblocked = () => reject(new Error("数据库被其他窗口占用，请关闭其他画布页后重试"));
      req.onerror = () => reject(req.error);
    });
  }
  async function getCurrentProject(db) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("projects", "readonly");
      const store = tx.objectStore("projects");
      const req = store.getAll();
      req.onsuccess = () => {
        const all = req.result || [];
        all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(all[0] || null);
      };
      req.onerror = () => reject(req.error);
    });
  }
  async function getAsset(db, id) {
    return new Promise((resolve) => {
      const tx = db.transaction("assets", "readonly");
      const store = tx.objectStore("assets");
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }
  const transferApi = {
    toast: message=>toast(message),
    async record(id) {
      const db=await openRawDb();
      try {
        const all=await new Promise((resolve,reject)=>{
          const r=db.transaction("projects","readonly").objectStore("projects").getAll();
          r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
        });
        const projects=all.filter(p=>p.graph?.nodes?.some(n=>n.id===id));
        if(projects.length!==1) throw Error("不能唯一确定当前项目，请先保存画布并检查节点");
        return {project:projects[0],record:projects[0].graph.nodes.find(n=>n.id===id)};
      } finally {db.close();}
    },
    async asset(id) {
      const db=await openRawDb();
      try {return (await getAsset(db,id))?.blob;} finally {db.close();}
    }
  };
  async function buildBackupData() {
    const db = await openRawDb();
    try {
      const project = await getCurrentProject(db);
      if (!project || !project.graph || !Array.isArray(project.graph.nodes)) return null;
      const ids = [...new Set(project.graph.nodes.flatMap((n) => (n.kind === "image" || n.kind === "result" || n.kind === "file") ? [n.assetId] : []))];
      const assets = {};
      for (const id of ids) {
        const rec = await getAsset(db, id);
        if (rec && rec.blob) {
          assets[id] = { mimeType: rec.blob.type || "application/octet-stream", base64: await blobToBase64(rec.blob) };
        }
      }
      return { format: "gpt-node-canvas", version: 1, project, assets };
    } finally {
      db.close();
    }
  }
  async function exportBackupNow() {
    try {
      const data = await buildBackupData();
      if (!data) return;
      const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
      const rawUrl = URL.createObjectURL(blob);
      const url = globalThis.__jsbMediaPipeline?.trackObjectUrl?.(rawUrl, "canvas-backup") || rawUrl;
      const name = (data.project.name || "画布").replace(/[\\/:*?"<>|]/g, "_");
      await chrome.downloads.download({ url, filename: `${name}.${Date.now()}.gptcanvas.json`, saveAs: false });
      // P0 Blob 生命周期：下载句柄已交给浏览器，5 秒后即可安全释放（原为 30 秒）。
      setTimeout(() => {
        if (!globalThis.__jsbMediaPipeline?.releaseObjectUrl?.(url)) URL.revokeObjectURL(url);
      }, 5000);
      setTimeout(() => alert("备份已导出到下载目录"), 0);
    } catch (e) {
      setTimeout(() => alert(`备份失败：${(e && e.message) || e}`), 0);
    }
  }

  // ---------- A1 适配器/诊断面板 ----------
  function css(el, style) { for (const k in style) el.style[k] = style[k]; return el; }
  async function runDiag(provider, outEl) {
    try {
      outEl.textContent = "测试中…";
      const res = await chrome.runtime.sendMessage({ type: "ADAPTER_DIAGNOSTICS", provider });
      if (!res || !res.ok) { outEl.textContent = "没有找到打开的 ChatOpens 镜像页面（请先打开并登录该镜像网址）。"; return; }
      const d = res;
      const lines = [
        "页面：" + (d.url || ""),
        "平台：" + (d.provider || ""),
        "输入框已找到：" + (d.composerFound ? "是" : "否") + (d.composerTag ? "（" + d.composerTag + "）" : ""),
        "发送按钮：" + (d.sendButtonFound ? "是" : "否"),
        "上传控件：" + (d.uploadInputFound ? "是" : "否"),
        "附件按钮：" + (d.attachmentFound ? "是" : "否"),
        "页面文本开头：" + (d.pageTextHead || "").replace(/\s+/g, " ").slice(0, 80)
      ];
      outEl.textContent = lines.join("\n");
    } catch (e) {
      outEl.textContent = "测试失败：" + ((e && e.message) || e);
    }
  }
  async function openAdapterPanel() {
    // 停靠到右侧面板槽位（与素材库、提示词库共用同一几何，见 ui-redesign.css）
    if (document.getElementById("jsb-adapter-panel")) { document.getElementById("jsb-adapter-panel").remove(); }
    const panel = document.createElement("div");
    panel.id = "jsb-adapter-panel";
    panel.className = "jsb-dock-panel";
    panel.setAttribute("aria-label", "适配器诊断与设置");

    const h = document.createElement("header");
    const hText = document.createElement("div");
    const hTitle = document.createElement("strong");
    hTitle.textContent = "适配器诊断";
    const hSub = document.createElement("span");
    hSub.textContent = "检测镜像页面是否就绪，并调整运行参数";
    hText.append(hTitle, hSub);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    close.title = "关闭诊断面板";
    close.setAttribute("aria-label", "关闭诊断面板");
    close.setAttribute("data-jsb-dock-close", "1");
    close.onclick = () => { panel.remove(); if (window.__jsbUiSyncPanels) window.__jsbUiSyncPanels(); };
    h.append(hText, close);
    panel.append(h);

    const providerRow = document.createElement("div");
    providerRow.className = "jsb-dock-panel__filters";
    const psel = document.createElement("select");
    psel.setAttribute("aria-label", "选择要诊断的镜像网址");
    psel.innerHTML = MIRRORS.filter((m) => m.id).map((m) => `<option value="${m.id}" title="${m.note}">${m.label}</option>`).join("");
    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.textContent = "测试当前页面";
    providerRow.append(psel, testBtn);
    const diagOut = document.createElement("pre");
    testBtn.onclick = () => runDiag(psel.value, diagOut);
    panel.append(providerRow, diagOut);

    // ===== v0.3.28：并发数设置（1~8，保存即生效）=====
    const concRow = document.createElement("div");
    concRow.className = "jsb-dock-panel__filters";
    const concLabel = document.createElement("span");
    concLabel.className = "jsb-dock-panel__chip";
    concLabel.textContent = "同时运行任务数";
    const concSel = document.createElement("select");
    concSel.setAttribute("aria-label", "同时运行任务数");
    for (let i = 1; i <= 8; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = String(i);
      concSel.append(opt);
    }
    const concStatus = document.createElement("span");
    concStatus.className = "jsb-dock-panel__hint";
    chrome.storage.local.get("maxConcurrency").then((r) => {
      concSel.value = String(Number(r.maxConcurrency) || 3);
      concStatus.textContent = "（当前 " + concSel.value + "，改后立即生效）";
    }).catch(() => { concSel.value = "3"; });
    concSel.onchange = async () => {
      await chrome.storage.local.set({ maxConcurrency: Number(concSel.value) || 3 });
      concStatus.textContent = "（当前 " + concSel.value + "，改后立即生效）";
    };
    concRow.append(concLabel, concSel, concStatus);
    panel.append(concRow);

    // ===== v0.3.28：限流暂停状态提示 =====
    const pauseLine = document.createElement("div");
    pauseLine.className = "jsb-dock-panel__hint";
    pauseLine.style.display = "none";
    pauseLine.style.margin = "0 var(--sp-4) var(--sp-2)";
    panel.append(pauseLine);
    function refreshPauseStatus() {
      const update = (pausedUntil) => {
        const remain = (Number(pausedUntil) || 0) - Date.now();
        if (remain > 0) {
          pauseLine.textContent = "⏸ 限流暂停中，约 " + Math.ceil(remain / 60000) + " 分钟后自动恢复派发";
          pauseLine.style.display = "block";
        } else {
          pauseLine.style.display = "none";
        }
      };
      if (chrome.storage.session?.get) {
        chrome.storage.session.get("rateLimitPausedUntil").then((r) => update(r.rateLimitPausedUntil)).catch(() => {});
      }
    }
    refreshPauseStatus();

    // ===== v0.3.28：全局参考图管理（任务卡选"全局参考图"时使用这组图片）=====
    const refTitle = document.createElement("div");
    refTitle.textContent = "全局参考图（任务卡上把参考图切到“全局参考图”即生效）";
    refTitle.className = "jsb-dock-panel__hint";
    const refRow = document.createElement("div");
    refRow.className = "jsb-dock-panel__filters";
    const refInput = document.createElement("input");
    refInput.type = "file";
    refInput.accept = "image/*";
    refInput.multiple = true;
    const refClear = document.createElement("button");
    refClear.type = "button";
    refClear.textContent = "清除";
    const refStatus = document.createElement("span");
    refStatus.className = "jsb-dock-panel__chip jsb-dock-panel__chip--cat";
    function renderRefStatus() {
      chrome.storage.local.get("globalRefImages").then((r) => {
        const refs = Array.isArray(r.globalRefImages) ? r.globalRefImages : [];
        refStatus.textContent = refs.length ? `已设置 ${refs.length} 张` : "未设置";
        refClear.style.display = refs.length ? "" : "none";
      }).catch(() => {});
    }
    refInput.onchange = async () => {
      const files = [...(refInput.files || [])].filter((f) => f.type.startsWith("image/"));
      if (files.length === 0) return;
      const refs = [];
      for (const f of files) {
        refs.push({ name: f.name, mimeType: f.type || "image/png", base64: await blobToBase64(f) });
      }
      await chrome.storage.local.set({ globalRefImages: refs });
      renderRefStatus();
      refInput.value = "";
    };
    refClear.onclick = async () => {
      if (!confirm("确定清除全部全局参考图？")) return;
      await chrome.storage.local.remove("globalRefImages");
      renderRefStatus();
    };
    refRow.append(refInput, refStatus, refClear);
    panel.append(refTitle, refRow);
    renderRefStatus();

    const rulesTitle = document.createElement("div"); rulesTitle.className = "jsb-dock-panel__section"; rulesTitle.textContent = "选择器规则（JSON，可覆盖/新增，保存即生效，无需重装）";
    const rules = document.createElement("textarea");
    rules.className = "jsb-dock-panel__textarea";
    chrome.storage.local.get("adapterRules").then((r) => { rules.value = r.adapterRules ? JSON.stringify(r.adapterRules, null, 2) : "{}"; });
    const saveBtn = document.createElement("button"); saveBtn.type = "button"; saveBtn.className = "jsb-dock-panel__btn"; saveBtn.textContent = "保存规则";
    const rulesStatus = document.createElement("div"); rulesStatus.className = "jsb-dock-panel__hint";
    saveBtn.onclick = async () => {
      try {
        const parsed = JSON.parse(rules.value || "{}");
        await chrome.storage.local.set({ adapterRules: parsed });
        rulesStatus.textContent = "已保存并即时生效（已打开页面如需应用到对话识别请刷新该 AI 页）。";
      } catch (e) { rulesStatus.textContent = "JSON 有误：" + ((e && e.message) || e); }
    };
    panel.append(rulesTitle, rules, saveBtn, rulesStatus);

    const backupTitle = document.createElement("div"); backupTitle.className = "jsb-dock-panel__section"; backupTitle.textContent = "手动备份";
    const bkRow = document.createElement("div"); bkRow.className = "jsb-dock-panel__filters";
    const bkNow = document.createElement("button"); bkNow.type = "button"; bkNow.className = "jsb-dock-panel__btn"; bkNow.textContent = "导出备份";
    bkNow.onclick = () => exportBackupNow();
    bkRow.append(bkNow);
    panel.append(backupTitle, bkRow);

    // v0.3.19：环境/兼容性自检（定位 QQ 浏览器等旧内核问题）
    const compatTitle = document.createElement("div"); compatTitle.className = "jsb-dock-panel__section"; compatTitle.textContent = "浏览器环境自检";
    const compatOut = document.createElement("pre");
    compatOut.className = "jsb-dock-panel__log";
    compatOut.textContent = "加载中…";
    const compatRefresh = document.createElement("button"); compatRefresh.type = "button"; compatRefresh.className = "jsb-dock-panel__btn"; compatRefresh.textContent = "刷新自检";
    function renderCompat() {
      chrome.storage.local.get("compatInfo").then((r) => {
        const c = r.compatInfo;
        if (!c) { compatOut.textContent = "（暂无自检数据，请刷新插件/浏览器后重试）"; return; }
        const yes = (v) => v ? "✔" : "✘";
        const lines = [
          "浏览器 UA: " + (c.userAgent || "?"),
          "内核版本: Chrome/" + (c.chromeVersion || "?") + "（MV3 需要 Chromium 91+，推荐 100+）",
          "MV3 Service Worker: " + yes(c.mv3ServiceWorker),
          "ES Module SW: " + yes(c.esModuleSW),
          "chrome.tabGroups (分组): " + yes(c.hasTabGroups) + (c.hasTabGroups ? "" : "（缺失，标签分组不可用，其余功能不受影响）"),
          "chrome.scripting (注入): " + yes(c.hasScripting) + (c.hasScripting ? "" : "（缺失，可能无法自动注入内容脚本）"),
          "chrome.tabs.executeScript: " + yes(c.hasTabsExecuteScript),
          "storage Promise 化: " + yes(c.storagePromises),
          "structuredClone: " + yes(c.hasStructuredClone) + (c.hasStructuredClone ? "" : "（已用垫片补全）"),
          "crypto.randomUUID: " + yes(c.hasRandomUUID) + (c.hasRandomUUID ? "" : "（已用垫片补全）"),
          "Array.at: " + yes(c.hasArrayAt) + (c.hasArrayAt ? "" : "（已用垫片补全）"),
          "采集时间: " + (c.at || "")
        ];
        compatOut.textContent = lines.join("\n");
      }).catch(() => { compatOut.textContent = "读取失败"; });
    }
    compatRefresh.onclick = renderCompat;
    panel.append(compatTitle, compatOut, compatRefresh);
    renderCompat();

    // v0.3.24：诊断日志查看器（任务标签页浮层可能被页面清除，这里提供兜底查看入口）
    const diagTitle = document.createElement("div"); diagTitle.className = "jsb-dock-panel__section"; diagTitle.textContent = "诊断日志";
    const diagLogOut = document.createElement("pre");
    diagLogOut.className = "jsb-dock-panel__log";
    diagLogOut.textContent = "加载中…";
    const diagRefresh = document.createElement("button"); diagRefresh.type = "button"; diagRefresh.className = "jsb-dock-panel__btn"; diagRefresh.textContent = "刷新日志";
    function renderDiagLog() {
      chrome.storage.local.get("jsbDiagLog").then((r) => {
        const log = Array.isArray(r.jsbDiagLog) ? r.jsbDiagLog : [];
        if (log.length === 0) { diagLogOut.textContent = "（暂无日志）"; return; }
        diagLogOut.textContent = log.slice(-40).map((i) => {
          let line = "[" + (i.t || "?") + "] " + (i.src || "") + " " + (i.msg || "");
          if (i.data && typeof i.data === "object") {
            try {
              const d = i.data;
              const bits = [];
              if (d.url) bits.push("url=" + d.url);
              if (d.composer !== void 0) bits.push("composer=" + (d.composer || "✗"));
              if (d.nodeHint) bits.push("节点=" + d.nodeHint);
              if (d.error) bits.push("err=" + String(d.error).slice(0, 80));
              if (d.tabId !== void 0) bits.push("tab=" + d.tabId);
              if (bits.length) line += " {" + bits.join(" ") + "}";
            } catch (e) {}
          }
          return line;
        }).join("\n");
      }).catch(() => { diagLogOut.textContent = "读取失败"; });
    }
    diagRefresh.onclick = renderDiagLog;
    panel.append(diagTitle, diagLogOut, diagRefresh);
    renderDiagLog();

    document.body.append(panel);
    if (window.__jsbUiSyncPanels) window.__jsbUiSyncPanels();
  }
  function injectTopbarTools() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions) return;
    if (!actions.querySelector("#jsb-tools")) {
      const btn = document.createElement("button");
      btn.id = "jsb-tools";
      btn.type = "button";
      btn.className = "topbar-tool-button";
      btn.textContent = "适配/备份";
      btn.title = "适配器诊断、选择器规则、手动备份";
      Object.assign(btn.style, { cursor: "pointer" });
      btn.onclick = () => openAdapterPanel();
      actions.prepend(btn);
    }
    injectPromptLibButton(actions);
  }

    // ---------- A4 提示词库（v4 · 卡片网格 + 分类侧栏）----------
  // 数据模型参考 freestylefly/awesome-gpt-image-2 的 style-library.json：
  //   groups（域） → categories（分类，带 guidance/pitfalls） → items（词条，带 useWhen/example）
  // 界面结构：顶栏（搜索）/ 左分类侧栏 / 右卡片网格 + 分页。
  // 迁移策略：官方库更新优先，用户自建条目（id 不在官方库中）永久保留。
  var PROMPT_LIB_KEY = "promptLibrary";
  var PROMPT_LIB_VERSION = 5;
  var PROMPT_FAV_KEY = "jsbPromptFavorites";
  var PROMPT_RECENT_KEY = "jsbPromptRecents";
  var PROMPT_LIB_GROUPS = [{"id":"atom","name":"原子词","desc":"可自由拼装的基础控制词。建议按「景别 → 镜头 → 构图 → 灯光 → 曝光 → 色彩 → 空间 → 材质 → 细节」的顺序组合，每层挑 1-2 个即可，堆太多会互相打架。","usage":"点「追加」把词接到主提示词后面；同类只选一个。"},{"id":"preset","name":"风格预设","desc":"整段尾缀，一条就含「镜头+光线+色彩+质感」的完整组合。直接拼在主提示词末尾。","usage":"一条就够，不要叠加两条风格尾缀；画质尾缀可以和风格尾缀叠加。"},{"id":"negative","name":"负向约束","desc":"告诉模型不要什么。Nano Banana / GPT Image 对负面词不敏感，建议改写成正向规避句。","usage":"Gemini / GPT Image：改写成「避免…」的正向描述句；SD / MJ 用户可直接用作 negative prompt。"},{"id":"recipe","name":"组合配方","desc":"可直接填空的完整模板，含全部槽位。适合快速起手，再按需要增删。","usage":"复制整条，把 [方括号] 里的占位替换成你的内容。"},{"id":"biz","name":"电商业务","desc":"中文业务提示词、文案与话术，含 {花括号} 占位符。","usage":"复制后替换 {占位符}；电商文案与客服话术不用于生图，用于详情页和客服回复。"}];
  var PROMPT_LIB_CATEGORIES = [{"id":"framing","group":"atom","name":"景别机位","desc":"拍多远、从哪个角度拍。决定画面第一眼的叙事重心。","guidance":["先定景别再定其他，它决定了后面所有词的生效范围","电商主图优先 medium shot 到 close-up；场景图用 wide establishing shot"],"pitfalls":["同一条提示词里不要写两个互相矛盾的景别","低机位 + 俯拍同时出现会让模型无所适从"],"strengthDefault":"core"},{"id":"lens","group":"atom","name":"镜头焦段","desc":"用多少毫米拍。焦距决定透视压缩和空间感，比景别更影响「专业感」。","guidance":["人像 85mm、产品 100mm macro、建筑 24mm、街头 35mm 是最稳的默认值","不想要变形就写 natural perspective"],"pitfalls":["超广角（14-20mm）拍人像会拉伸变形，除非刻意追求","焦段和景别冲突（如 200mm + wide shot）会削弱说服力"],"strengthDefault":"core"},{"id":"focus","group":"atom","name":"对焦景深","desc":"哪里清晰、哪里虚化。控制视觉焦点和背景干净度。","guidance":["电商主图用 shallow depth of field 压掉杂乱背景","需要交代环境时改 moderate 或 deep depth of field"],"pitfalls":["deep depth of field 和 creamy bokeh 是互斥的，别同时写","背景虚化过强会让产品像贴上去的"],"strengthDefault":"accent"},{"id":"optics","group":"atom","name":"光学渲染","desc":"镜头本身的物理特性：暗角、色差、光晕、炫光。是去除「数码味」的关键层。","guidance":["全部都要 subtle / controlled 级别，宁少勿多","电商白底图请跳过这一类，会显得脏"],"pitfalls":["lens flare 过强会直接毁掉产品图","chromatic aberration 用多了像镜头坏了"],"strengthDefault":"accent"},{"id":"composition","group":"atom","name":"构图","desc":"元素在画面里怎么摆。决定视觉秩序与引导。","guidance":["rule of thirds 是最不容易出错的默认选择","电商主图用 centered composition 或 negative space composition 给文案留位"],"pitfalls":["symmetrical + dynamic 同时写会互相抵消","留白不足会让后续加卖点文字没有空间"],"strengthDefault":"core"},{"id":"light","group":"atom","name":"灯光","desc":"光从哪来、软还是硬。对画质的影响大于任何其他单层。","guidance":["棚拍产品用 large softbox lighting；人像用 soft window light 或 beauty dish","想让主体从背景里「拔」出来，加 rim lighting"],"pitfalls":["同时写多个主光方向会出现 inconsistent shadows","hard direct sunlight 拍食品容易显油腻"],"strengthDefault":"core"},{"id":"exposure","group":"atom","name":"曝光影调","desc":"亮暗分布与动态范围。决定画面是通透还是沉闷。","guidance":["balanced exposure + rich shadow detail 是通用安全解","low-key / high-key 是有明确情绪诉求时才用的风格化选择"],"pitfalls":["high dynamic range 容易触发过度 HDR 观感","excessive HDR 与 natural tonal range 互斥"],"strengthDefault":"core"},{"id":"color","group":"atom","name":"色彩调色","desc":"白平衡、饱和度与调色风格。决定「高级感」的最后一公里。","guidance":["电商产品务必写 neutral white balance，否则色差引售后纠纷","配色风格（muted / pastel / earthy）三选一，不要叠加"],"pitfalls":["暖白平衡拍食品会失真，客户收到货容易有落差","多个 color palette 同时写会让画面色彩失去主次"],"strengthDefault":"core"},{"id":"depth","group":"atom","name":"空间层次","desc":"前中后景怎么分层。让画面有纵深而不是一张贴纸。","guidance":["layered foreground, midground and background 是万能加分项","空气感用 subtle atmospheric haze，比 fog 更自然"],"pitfalls":["电商白底图加雾气会显得不干净","depth cues 与 flat lay 俯拍场景冲突"],"strengthDefault":"accent"},{"id":"material","group":"atom","name":"材质纹理","desc":"表面是什么做的、摸起来怎样。是区分「CG 感」和「真实感」的核心。","guidance":["挑与主体直接相关的 1-2 个材质词即可，不要全堆","配合 subtle surface imperfections 效果翻倍"],"pitfalls":["堆砌不相关材质词会让模型出现材质串味","physically plausible 类词汇对镜头语言无帮助，别指望它改善构图"],"strengthDefault":"detail"},{"id":"figure","group":"atom","name":"人物真实感","desc":"皮肤、毛发、手部的细节控制。专治「塑料人」。","guidance":["natural skin texture + visible pores + individual hair strands 是最小有效组合","有手部入镜必加 natural hand anatomy"],"pitfalls":["写太多 imperfection 描述会让人物显老显脏","这类词对产品图无效，别浪费 token"],"strengthDefault":"detail"},{"id":"product","group":"atom","name":"产品质感","desc":"商品本体的轮廓、反光、接触阴影。电商出图的必加层。","guidance":["soft contact shadow + subtle ambient occlusion 解决「产品漂浮」","catalog-clean rendering 适合白底主图"],"pitfalls":["缺了接触阴影，产品会像悬浮在空中","luxury 类词汇用在平价商品上会显得违和"],"strengthDefault":"detail"},{"id":"food","group":"atom","name":"食品烘焙","desc":"糕点、饼干、烘焙食品专属的质地与食欲感控制词。本类为 v3 新增。","guidance":["食欲感三件套：caramelized browning + natural surface sheen + subtle steam","碎屑、不规则形状是「手作感」的来源，不要写 perfectly uniform"],"pitfalls":["油光写过头会变成油腻，务必配 controlled highlights","烘焙品避免 hard direct sunlight，会让表面反光失控","食品图不要加 dusty / grimy 等做旧词，会让人觉得不新鲜"],"strengthDefault":"detail"},{"id":"imperfection","group":"atom","name":"真实不完美","desc":"轻微的随机偏差。降低 AI 味最有效的一层，几乎万能。","guidance":["subtle natural imperfections 可以无脑加，几乎不会出错","拍手作/天然类商品时，handcrafted irregularity 是加分项"],"pitfalls":["奢侈品和科技产品要少加，会削弱精致感","dust and fingerprints 用在食品上会有卫生感问题"],"strengthDefault":"detail"},{"id":"film","group":"atom","name":"摄影胶片语言","desc":"整体影像气质：像电影截帧、杂志大片还是胶片照片。","guidance":["feature-film cinematography 适合叙事场景","editorial photography 适合服装、美妆、食品"],"pitfalls":["cinematic 与 catalog-clean 是两种取向，不要同时写","film grain 在电商主图上会降低清晰度观感"],"strengthDefault":"accent"},{"id":"detail","group":"atom","name":"细节与锐度","desc":"解析力、锐度、渐变平滑度。决定「像不像高清照片」。","guidance":["crisp but not oversharpened 是万能收尾词","smooth gradients 专治天空/背景色带"],"pitfalls":["razor-sharp 和 gentle optical softness 互斥","不要写 8K / 16K / ultra HD，模型不认且容易过锐"],"strengthDefault":"detail"},{"id":"weather","group":"atom","name":"天气环境","desc":"雾、雨、雪、尘。营造氛围与季节感。","guidance":["食品图可用 subtle morning mist 或 post-rain atmosphere 增加清新感","粒子类（dust、snowfall）要用 subtle 控制强度"],"pitfalls":["heavy rain / dense fog 会遮挡主体，电商图慎用","天气词和室内棚拍光源冲突"],"strengthDefault":"accent"},{"id":"quality-tail","group":"preset","name":"画质尾缀","desc":"只管画质、不带风格的通用尾缀，按强度分三档。可与任意风格尾缀叠加。","guidance":["日常用「标准」档；快出图测试用「轻量」档；商业交付用「完整」档","直接拼在主提示词末尾，用英文逗号分隔"],"pitfalls":["不要和风格尾缀里已有的词重复叠加，会造成词频失衡","三档只能选一档，叠加不会更清晰，只会拖慢生成"],"strengthDefault":"accent"},{"id":"style-tail","group":"preset","name":"风格尾缀","desc":"一条含「镜头+光线+色彩+质感」的完整风格包。选一条直接拼在末尾。","guidance":["先按拍摄对象选（人像/产品/美食/建筑），再按气质微调","风格尾缀已经含了画质词，一般不需要再叠画质尾缀"],"pitfalls":["两条风格尾缀叠加会互相打架，出现矛盾光线","电商白底图不要用电影类尾缀，会带入环境色"],"strengthDefault":"core"},{"id":"negative","group":"negative","name":"负向约束","desc":"需要规避的画面缺陷。Nano Banana / GPT Image 建议改写为正向规避句。","guidance":["挑 3-5 条最相关的即可，堆满负面词会压制画面质量","GPT Image / Gemini 请改写成「避免塑料感皮肤」这样的正向描述"],"pitfalls":["负面词写太多会让模型束手束脚，画面变平","不要写与正向词矛盾的负面词（如正向要 high contrast，负面又写 high contrast）"],"strengthDefault":"accent"},{"id":"recipe","group":"recipe","name":"组合配方","desc":"可直接填空的完整模板，含全部槽位顺序。适合新手起手或团队统一规范。","guidance":["复制整条，把 [方括号] 占位替换成实际内容，删掉用不到的槽位","「想要XX」系列是速查表，用来反查该用哪些词"],"pitfalls":["模板里的槽位不是每个都必填，不填就整段删掉，留着 [占位] 会被当成文字生成","直接照抄示例图会产出雷同画面，务必替换主体"],"strengthDefault":"core"},{"id":"biz-image","group":"biz","name":"电商配图","desc":"中文电商出图提示词，覆盖主图、场景图、详情页、礼盒等常见版位。","guidance":["所有 {占位符} 必须替换，否则会出现乱码文字","出图后仍需人工检查文字区域，模型渲染中文不稳定"],"pitfalls":["要求「无文字」时模型仍可能生成伪文字，需后期检查","尺寸比例请在工具侧指定，不要写进提示词"],"strengthDefault":"core"},{"id":"biz-copy","group":"biz","name":"电商文案","desc":"标题、卖点、详情页文案模板。不用于生图，用于商品上架文案。","guidance":["标题控制在 30 字内，移动端只显示前 20 字左右","卖点按「原料→口感→分量→场景→售后」排列转化最好"],"pitfalls":["极限词（最、第一、国家级）违反广告法，禁止使用","「治疗」「减肥」等功效宣称对食品类是违规的"],"strengthDefault":"core"},{"id":"biz-service","group":"biz","name":"客服话术","desc":"客服接待常用话术模板。不用于生图，用于客服快捷回复。","guidance":["先安抚再解决，不要一上来就讲规则","涉及赔付的方案先给选项，不要单方面决定"],"pitfalls":["不要承诺「绝对不碎」「100% 新鲜」这类无法兑现的保证","食品类售后优先给退换方案，不要反复追问责任"],"strengthDefault":"core"}];
  var PROMPT_LIB_DEFAULTS = [{"i":"atom.framing.extreme-wide-extreme-long","g":"atom","cid":"framing","c":"景别机位","t":"极远景","x":"extreme wide shot / extreme long shot","k":["机位","强控制"],"s":"core","d":"主体很小，重点展示世界、地貌、建筑或环境…"},{"i":"atom.framing.wide-establishing","g":"atom","cid":"framing","c":"景别机位","t":"建立性远景","x":"wide establishing shot","k":["机位"],"s":"core","d":"用于交代地点、时间、人物与环境关系"},{"i":"atom.framing.wide","g":"atom","cid":"framing","c":"景别机位","t":"远景","x":"wide shot","k":["机位"],"s":"core","d":"完整展示人物及大量环境"},{"i":"atom.framing.full-body","g":"atom","cid":"framing","c":"景别机位","t":"全身镜头","x":"full-body shot","k":["机位"],"s":"core","d":"从头到脚完整出现"},{"i":"atom.framing.three-quarter","g":"atom","cid":"framing","c":"景别机位","t":"约大腿或膝上构图","x":"three-quarter shot","k":["机位"],"s":"core","d":"取景到大腿或膝盖上方，比中景更完整，适合展示服装"},{"i":"atom.framing.medium-full-cowboy","g":"atom","cid":"framing","c":"景别机位","t":"约膝上或大腿上","x":"medium full shot / cowboy shot","k":["机位"],"s":"core","d":"取景到膝上或大腿上，介于全身与中景之间"},{"i":"atom.framing.medium","g":"atom","cid":"framing","c":"景别机位","t":"中景","x":"medium shot","k":["机位"],"s":"core","d":"通常腰部以上"},{"i":"atom.framing.medium-close-up","g":"atom","cid":"framing","c":"景别机位","t":"中近景","x":"medium close-up","s":"core","d":"通常胸部以上","r":["atom.framing.close-up"]},{"i":"atom.framing.close-up","g":"atom","cid":"framing","c":"景别机位","t":"特写","x":"close-up shot","k":["机位"],"s":"core","d":"脸或主体占据画面大部分","r":["atom.framing.medium-close-up","atom.framing.tight-close-up","atom.framing.extreme-close-up"]},{"i":"atom.framing.tight-close-up","g":"atom","cid":"framing","c":"景别机位","t":"更紧的特写","x":"tight close-up","s":"core","d":"构图贴近主体","r":["atom.framing.close-up"]},{"i":"atom.framing.extreme-close-up","g":"atom","cid":"framing","c":"景别机位","t":"大特写","x":"extreme close-up","k":["强控制"],"s":"core","d":"只展示眼睛、嘴唇、零件等局部","r":["atom.framing.close-up"]},{"i":"atom.framing.macro","g":"atom","cid":"framing","c":"景别机位","t":"微距视角","x":"macro shot","k":["镜头","机位"],"s":"core","d":"强调微小结构和浅景深"},{"i":"atom.framing.detail-insert","g":"atom","cid":"framing","c":"景别机位","t":"插入镜头","x":"detail shot / insert shot","k":["锐度","机位"],"s":"core","d":"专门展示关键物件或动作细节"},{"i":"atom.framing.portrait-crop","g":"atom","cid":"framing","c":"景别机位","t":"人像裁切","x":"portrait crop","k":["人像"],"s":"core","d":"按人像比例裁切构图，适合竖版与人物主体"},{"i":"atom.framing.environmental-portrait","g":"atom","cid":"framing","c":"景别机位","t":"环境人像","x":"environmental portrait","k":["人像"],"s":"core","d":"人物与身份相关环境共同出现"},{"i":"atom.framing.eye-level","g":"atom","cid":"framing","c":"景别机位","t":"平视机位","x":"eye-level shot","k":["机位"],"s":"core","d":"最自然、中性"},{"i":"atom.framing.low-angle","g":"atom","cid":"framing","c":"景别机位","t":"低机位向上拍","x":"low-angle shot","k":["机位"],"s":"core","d":"主体显得强大、宏伟"},{"i":"atom.framing.extreme-low-angle-worm","g":"atom","cid":"framing","c":"景别机位","t":"极低机位","x":"extreme low-angle / worm's-eye view","k":["机位","强控制"],"s":"core","d":"地面附近仰拍，透视非常夸张"},{"i":"atom.framing.high-angle","g":"atom","cid":"framing","c":"景别机位","t":"高机位向下拍","x":"high-angle shot","k":["机位","强控制"],"s":"core","d":"主体显得更弱小或更图形化"},{"i":"atom.framing.bird-s-eye-view","g":"atom","cid":"framing","c":"景别机位","t":"鸟瞰","x":"bird's-eye view","k":["机位"],"s":"core","d":"高空俯视"},{"i":"atom.framing.top-down-overhead","g":"atom","cid":"framing","c":"景别机位","t":"正上方垂直俯拍","x":"top-down shot / overhead shot","k":["机位"],"s":"core","d":"正上方 90 度垂直俯拍，适合平面陈列与美食摆盘"},{"i":"atom.framing.over-shoulder","g":"atom","cid":"framing","c":"景别机位","t":"肩后镜头","x":"over-the-shoulder shot","k":["机位"],"s":"core","d":"前景出现肩部或头部"},{"i":"atom.framing.first-person-pov","g":"atom","cid":"framing","c":"景别机位","t":"第一人称视角","x":"first-person POV","k":["机位"],"s":"core","d":"像观众亲自看到"},{"i":"atom.framing.subjective-pov","g":"atom","cid":"framing","c":"景别机位","t":"主观镜头","x":"subjective POV","k":["机位"],"s":"core","d":"带有角色感知和心理色彩"},{"i":"atom.framing.dutch-angle-canted-angle","g":"atom","cid":"framing","c":"景别机位","t":"倾斜画面","x":"Dutch angle / canted angle","k":["机位"],"s":"core","d":"制造不稳定、紧张或动势"},{"i":"atom.framing.ground-level-camera","g":"atom","cid":"framing","c":"景别机位","t":"贴近地面机位","x":"ground-level camera","k":["机位"],"s":"core","d":"但不一定仰拍"},{"i":"atom.framing.hip-level-camera","g":"atom","cid":"framing","c":"景别机位","t":"接近腰部高度","x":"hip-level camera","k":["机位"],"s":"core","d":"具有街头摄影和电影自然感"},{"i":"atom.framing.chest-level-camera","g":"atom","cid":"framing","c":"景别机位","t":"胸口高度","x":"chest-level camera","k":["机位"],"s":"core","d":"略低于标准眼平"},{"i":"atom.framing.aerial-perspective","g":"atom","cid":"framing","c":"景别机位","t":"高空视角","x":"aerial perspective","k":["镜头"],"s":"core","d":"强调地形关系"},{"i":"atom.framing.isometric-view","g":"atom","cid":"framing","c":"景别机位","t":"等距视角","x":"isometric view","k":["机位"],"s":"core","d":"弱透视、图示感"},{"i":"atom.lens.14mm-ultra-wide-angle","g":"atom","cid":"lens","c":"镜头焦段","t":"14mm","x":"14mm ultra-wide-angle lens","k":["镜头","机位"],"s":"core","d":"超广角，强烈拉伸空间和边缘透视，适合建筑与夸张透视"},{"i":"atom.lens.18mm-ultra-wide","g":"atom","cid":"lens","c":"镜头焦段","t":"18mm","x":"18mm ultra-wide lens","k":["镜头"],"s":"core","d":"超广角但比 14mm 温和，边缘畸变可控"},{"i":"atom.lens.20mm-wide-angle","g":"atom","cid":"lens","c":"镜头焦段","t":"20mm","x":"20mm wide-angle lens","k":["镜头","机位"],"s":"core","d":"强空间感和临场感，适合室内与狭小空间"},{"i":"atom.lens.24mm-wide-angle","g":"atom","cid":"lens","c":"镜头焦段","t":"24mm","x":"24mm wide-angle lens","k":["镜头","机位"],"s":"core","d":"经典广角，环境丰富且人物透视仍可控"},{"i":"atom.lens.28mm","g":"atom","cid":"lens","c":"镜头焦段","t":"28mm","x":"28mm lens","k":["镜头"],"s":"core","d":"介于广角与自然视角之间，街头感明显"},{"i":"atom.lens.35mm","g":"atom","cid":"lens","c":"镜头焦段","t":"35mm","x":"35mm lens","k":["镜头"],"s":"core","d":"电影和街头常用，自然但仍保留环境"},{"i":"atom.lens.40mm","g":"atom","cid":"lens","c":"镜头焦段","t":"40mm","x":"40mm lens","k":["镜头"],"s":"core","d":"比 35mm 更自然，比 50mm 保留更多环境"},{"i":"atom.lens.50mm-standard","g":"atom","cid":"lens","c":"镜头焦段","t":"50mm","x":"50mm standard lens","k":["镜头"],"s":"core","d":"接近人眼自然视觉，几乎不夸张透视"},{"i":"atom.lens.65mm","g":"atom","cid":"lens","c":"镜头焦段","t":"65mm","x":"65mm lens","k":["镜头"],"s":"core","d":"略压缩背景，同时保持自然，适合半身人像"},{"i":"atom.lens.85mm-portrait","g":"atom","cid":"lens","c":"镜头焦段","t":"85mm","x":"85mm portrait lens","k":["人像","镜头"],"s":"core","d":"经典人像焦段，背景压缩与虚化明显"},{"i":"atom.lens.100mm-macro","g":"atom","cid":"lens","c":"镜头焦段","t":"100mm","x":"100mm macro lens","k":["镜头"],"s":"core","d":"微距与产品常用，透视稳定、细节强"},{"i":"atom.lens.105mm-portrait","g":"atom","cid":"lens","c":"镜头焦段","t":"105mm","x":"105mm portrait lens","k":["人像","镜头"],"s":"core","d":"比 85mm 更强的背景压缩和主体分离"},{"i":"atom.lens.135mm-telephoto","g":"atom","cid":"lens","c":"镜头焦段","t":"135mm","x":"135mm telephoto lens","k":["镜头"],"s":"core","d":"明显背景压缩，画面平整、有奢华感"},{"i":"atom.lens.200mm-telephoto","g":"atom","cid":"lens","c":"镜头焦段","t":"200mm","x":"200mm telephoto lens","k":["镜头"],"s":"core","d":"远摄压缩强、视角窄，适合特写与远景压缩"},{"i":"atom.lens.long-compression","g":"atom","cid":"lens","c":"镜头焦段","t":"长焦压缩","x":"long-lens compression","k":["镜头"],"s":"core","d":"不指定具体焦段，只强调长焦的空间压缩感"},{"i":"atom.lens.wide-angle-perspective","g":"atom","cid":"lens","c":"镜头焦段","t":"广角透视","x":"wide-angle perspective","k":["镜头","机位"],"s":"core","d":"强调广角透视，而不指定具体焦段"},{"i":"atom.lens.natural-perspective","g":"atom","cid":"lens","c":"镜头焦段","t":"自然透视","x":"natural perspective","k":["镜头","弱控制"],"s":"core","d":"减少夸张变形，接近肉眼所见","r":["atom.depth.natural-atmospheric-perspective"]},{"i":"atom.lens.compressed-perspective","g":"atom","cid":"lens","c":"镜头焦段","t":"压缩透视","x":"compressed perspective","k":["镜头"],"s":"core","d":"压缩前后距离，背景显得更靠近主体"},{"i":"atom.optics.anamorphic-look","g":"atom","cid":"optics","c":"光学渲染","t":"宽银幕镜头","x":"anamorphic lens look","k":["电影感","镜头"],"s":"accent","d":"宽银幕电影式光学感觉，可能带横向光斑和椭圆焦外"},{"i":"atom.optics.vintage-rendering","g":"atom","cid":"optics","c":"光学渲染","t":"老镜头渲染","x":"vintage lens rendering","k":["镜头"],"s":"accent","d":"老镜头式柔和、低对比，带轻微光学瑕疵"},{"i":"atom.focus.shallow-depth-field","g":"atom","cid":"focus","c":"对焦景深","t":"浅景深","x":"shallow depth of field","k":["景深"],"s":"accent","d":"主体清晰、背景虚化","r":["atom.focus.extremely-shallow-depth-field"]},{"i":"atom.focus.extremely-shallow-depth-field","g":"atom","cid":"focus","c":"对焦景深","t":"极浅景深","x":"extremely shallow depth of field","k":["景深","强控制"],"s":"accent","d":"焦平面很薄","r":["atom.focus.shallow-depth-field"]},{"i":"atom.focus.moderate-depth-field","g":"atom","cid":"focus","c":"对焦景深","t":"中等景深","x":"moderate depth of field","k":["景深"],"s":"accent","d":"主体与部分环境可读"},{"i":"atom.focus.deep-depth-field","g":"atom","cid":"focus","c":"对焦景深","t":"深景深","x":"deep depth of field","k":["景深","强控制"],"s":"accent","d":"前景到背景大部分清晰"},{"i":"atom.focus.foreground-bokeh","g":"atom","cid":"focus","c":"对焦景深","t":"前景虚化","x":"foreground bokeh","k":["景深"],"s":"accent","d":"前景形成虚化光斑或柔化元素，增加层次"},{"i":"atom.focus.creamy-bokeh","g":"atom","cid":"focus","c":"对焦景深","t":"柔滑、奶油状焦外","x":"creamy bokeh","k":["食品","景深"],"s":"accent","d":"柔滑、奶油状的焦外，虚化过渡没有硬边"},{"i":"atom.focus.soft-circular-bokeh-highlights","g":"atom","cid":"focus","c":"对焦景深","t":"圆形柔和焦外高光","x":"soft circular bokeh highlights","k":["景深","光线","曝光","弱控制"],"s":"accent","d":"焦外高光呈柔和圆形，暗示高素质镜头"},{"i":"atom.focus.oval-bokeh","g":"atom","cid":"focus","c":"对焦景深","t":"椭圆形焦外","x":"oval bokeh","k":["景深"],"s":"accent","d":"带电影镜头暗示"},{"i":"atom.focus.natural-optical-blur","g":"atom","cid":"focus","c":"对焦景深","t":"自然光学虚化","x":"natural optical blur","k":["弱控制"],"s":"accent","d":"虚化来自光学成像而非后期涂抹，边缘过渡自然"},{"i":"atom.focus.selective-focus","g":"atom","cid":"focus","c":"对焦景深","t":"选择性对焦","x":"selective focus","k":["景深"],"s":"accent","d":"只有关键区域清晰"},{"i":"atom.focus.rack-focus-aesthetic","g":"atom","cid":"focus","c":"对焦景深","t":"移焦瞬间","x":"rack-focus aesthetic","k":["景深"],"s":"accent","d":"暗示焦点在前景与背景间转换的电影感瞬间"},{"i":"atom.focus.sharp-subject-soft-background","g":"atom","cid":"focus","c":"对焦景深","t":"主体锐利","x":"sharp subject, soft background","k":["锐度","弱控制"],"s":"accent","d":"主体锐利、背景柔化，主体表达最直接"},{"i":"atom.focus.edge-edge-sharpness","g":"atom","cid":"focus","c":"对焦景深","t":"全画面清晰","x":"edge-to-edge sharpness","k":["锐度"],"s":"accent","d":"整幅画面从中心到边缘都清晰，强调镜头解析力。与「natural edge sharpness」的区别：那条只要求边缘过渡自然，不要求全画面锐利。","r":["atom.detail.natural-edge-sharpness"]},{"i":"atom.optics.subtle-bloom","g":"atom","cid":"optics","c":"光学渲染","t":"亮部有轻柔光晕","x":"subtle lens bloom","k":["镜头","弱控制"],"s":"accent","d":"亮部周围有轻柔光晕，降低数码锐利感"},{"i":"atom.optics.subtle-halation","g":"atom","cid":"optics","c":"光学渲染","t":"胶片晕光","x":"subtle halation","k":["电影感","弱控制"],"s":"accent","d":"高亮边缘出现轻微胶片式红/暖光晕"},{"i":"atom.optics.controlled-flare","g":"atom","cid":"optics","c":"光学渲染","t":"受控镜头炫光","x":"controlled lens flare","k":["镜头"],"s":"accent","d":"不遮挡主体"},{"i":"atom.optics.natural-vignette","g":"atom","cid":"optics","c":"光学渲染","t":"轻微镜头暗角","x":"natural lens vignette","k":["镜头","弱控制"],"s":"accent","d":"聚焦中心"},{"i":"atom.optics.subtle-chromatic-aberration","g":"atom","cid":"optics","c":"光学渲染","t":"轻微色差","x":"subtle chromatic aberration","k":["弱控制"],"s":"accent","d":"模拟真实光学缺陷"},{"i":"atom.optics.gentle-optical-softness","g":"atom","cid":"optics","c":"光学渲染","t":"轻微光学柔化","x":"gentle optical softness","k":["弱控制"],"s":"accent","d":"保留细节但降低数码锐度"},{"i":"atom.focus.natural-focus-falloff","g":"atom","cid":"focus","c":"对焦景深","t":"自然焦点过渡","x":"natural focus falloff","k":["景深","弱控制"],"s":"accent","d":"从清晰到模糊的过渡自然，不是后期模糊"},{"i":"atom.composition.rule-thirds-composition","g":"atom","cid":"composition","c":"构图","t":"三分法","x":"rule of thirds composition","k":["构图"],"s":"core","d":"把主体放在三分线或交点"},{"i":"atom.composition.centered-composition","g":"atom","cid":"composition","c":"构图","t":"中央构图","x":"centered composition","k":["构图"],"s":"core","d":"稳定、直接、有图标性"},{"i":"atom.composition.symmetrical-composition","g":"atom","cid":"composition","c":"构图","t":"对称构图","x":"symmetrical composition","k":["构图"],"s":"core","d":"强调秩序与平衡"},{"i":"atom.composition.asymmetrical-balance","g":"atom","cid":"composition","c":"构图","t":"非对称平衡","x":"asymmetrical balance","s":"core","d":"更自然、有设计感"},{"i":"atom.composition.leading-lines","g":"atom","cid":"composition","c":"构图","t":"引导线","x":"leading lines","s":"core","d":"用线条把视线引向主体"},{"i":"atom.composition.strong-diagonal-composition","g":"atom","cid":"composition","c":"构图","t":"强对角线构图","x":"strong diagonal composition","k":["构图","强控制"],"s":"core","d":"增加动势"},{"i":"atom.composition.s-curve-composition","g":"atom","cid":"composition","c":"构图","t":"S 型视觉路径","x":"S-curve composition","k":["构图"],"s":"core","d":"柔和、优雅"},{"i":"atom.composition.triangular-composition","g":"atom","cid":"composition","c":"构图","t":"三角构图","x":"triangular composition","k":["构图"],"s":"core","d":"稳定且有层次"},{"i":"atom.composition.frame-within-frame","g":"atom","cid":"composition","c":"构图","t":"画中框","x":"frame within a frame","k":["构图"],"s":"core","d":"用门窗、拱廊等包围主体"},{"i":"atom.composition.foreground-framing","g":"atom","cid":"composition","c":"构图","t":"前景框景","x":"foreground framing","s":"core","d":"用模糊前景或物体形成自然边框"},{"i":"atom.composition.negative-space-composition","g":"atom","cid":"composition","c":"构图","t":"留白构图","x":"negative space composition","k":["构图"],"s":"core","d":"主体周围有大量空白"},{"i":"atom.composition.visual-breathing-room","g":"atom","cid":"composition","c":"构图","t":"呼吸空间","x":"visual breathing room","k":["氛围"],"s":"core","d":"主体周围留出空白，避免画面拥挤"},{"i":"atom.composition.layered-composition","g":"atom","cid":"composition","c":"构图","t":"多层次构图","x":"layered composition","k":["构图"],"s":"core","d":"前中后景明显"},{"i":"atom.composition.foreground-midground-background-separation","g":"atom","cid":"composition","c":"构图","t":"前中后景分离","x":"foreground, midground and background separation","s":"core","d":"构图层面明确交代前景/中景/背景三段，让画面有纵深。与「前中后景层层展开」接近，但这条更强调三段之间的分离感。"},{"i":"atom.composition.balanced-visual-weight","g":"atom","cid":"composition","c":"构图","t":"画面视觉重量均衡","x":"balanced visual weight","s":"core","d":"画面各区域的视觉重量均衡，不偏向一侧"},{"i":"atom.composition.dynamic-composition","g":"atom","cid":"composition","c":"构图","t":"动态构图","x":"dynamic composition","k":["构图"],"s":"core","d":"强调方向和动作"},{"i":"atom.composition.minimalist-composition","g":"atom","cid":"composition","c":"构图","t":"极简构图","x":"minimalist composition","k":["构图"],"s":"core","d":"减少干扰"},{"i":"atom.composition.editorial-composition","g":"atom","cid":"composition","c":"构图","t":"杂志编辑式构图","x":"editorial composition","k":["构图"],"s":"core","d":"允许更大胆裁切和留白"},{"i":"atom.composition.cinematic-blocking","g":"atom","cid":"composition","c":"构图","t":"电影调度","x":"cinematic blocking","k":["电影感"],"s":"core","d":"人物与场景的位置关系像经过电影调度"},{"i":"atom.composition.clean-silhouette-separation","g":"atom","cid":"composition","c":"构图","t":"轮廓分离","x":"clean silhouette separation","s":"core","d":"主体轮廓与背景清楚分离，不糊在一起"},{"i":"atom.light.soft-natural","g":"atom","cid":"light","c":"灯光","t":"柔和自然光","x":"soft natural light","k":["光线","弱控制"],"s":"core","d":"阴影过渡自然"},{"i":"atom.light.diffused-daylight","g":"atom","cid":"light","c":"灯光","t":"漫射日光","x":"diffused daylight","k":["光线"],"s":"core","d":"经过云层或窗纱扩散的日光，阴影柔和"},{"i":"atom.light.soft-window","g":"atom","cid":"light","c":"灯光","t":"柔和窗光","x":"soft window light","k":["光线","弱控制"],"s":"core","d":"具有方向性和自然衰减"},{"i":"atom.light.golden-hour","g":"atom","cid":"light","c":"灯光","t":"黄金时刻","x":"golden hour lighting","k":["光线"],"s":"core","d":"日出/日落时分，暖色、低角度光线"},{"i":"atom.light.blue-hour","g":"atom","cid":"light","c":"灯光","t":"蓝调时刻","x":"blue hour lighting","k":["光线"],"s":"core","d":"日落后/日出前，冷色环境光"},{"i":"atom.light.soft-overcast","g":"atom","cid":"light","c":"灯光","t":"阴天漫射光","x":"soft overcast lighting","k":["光线","弱控制"],"s":"core","d":"反差低、肤色柔和"},{"i":"atom.light.hard-direct-sunlight","g":"atom","cid":"light","c":"灯光","t":"强直射阳光","x":"hard direct sunlight","k":["光线"],"s":"core","d":"边缘清晰、反差大"},{"i":"atom.light.dappled-sunlight","g":"atom","cid":"light","c":"灯光","t":"斑驳阳光","x":"dappled sunlight","k":["光线"],"s":"core","d":"树叶等遮挡形成的斑驳光斑"},{"i":"atom.light.backlighting","g":"atom","cid":"light","c":"灯光","t":"逆光","x":"backlighting","k":["光线"],"s":"core","d":"主体边缘被照亮"},{"i":"atom.light.cinematic-backlighting","g":"atom","cid":"light","c":"灯光","t":"电影逆光","x":"cinematic backlighting","k":["电影感","光线"],"s":"core","d":"更戏剧化的逆光，主体边缘光明显"},{"i":"atom.light.rim","g":"atom","cid":"light","c":"灯光","t":"轮廓光","x":"rim lighting","k":["光线"],"s":"core","d":"将主体从背景分离"},{"i":"atom.light.subtle-rim","g":"atom","cid":"light","c":"灯光","t":"轻微轮廓光","x":"subtle rim light","k":["光线","弱控制"],"s":"core","d":"不抢戏"},{"i":"atom.light.side","g":"atom","cid":"light","c":"灯光","t":"侧光","x":"side lighting","k":["光线"],"s":"core","d":"强调形体和纹理"},{"i":"atom.light.dramatic-side","g":"atom","cid":"light","c":"灯光","t":"高反差侧光","x":"dramatic side lighting","k":["光线","强控制"],"s":"core","d":"情绪强"},{"i":"atom.light.top","g":"atom","cid":"light","c":"灯光","t":"顶光","x":"top lighting","k":["光线"],"s":"core","d":"强调骨骼/物体上表面"},{"i":"atom.light.underlighting","g":"atom","cid":"light","c":"灯光","t":"下方打光","x":"underlighting","k":["光线"],"s":"core","d":"非自然、神秘"},{"i":"atom.light.three-point","g":"atom","cid":"light","c":"灯光","t":"三点布光","x":"three-point lighting","k":["光线"],"s":"core","d":"经典主光 + 辅光 + 轮廓光组合"},{"i":"atom.light.large-softbox","g":"atom","cid":"light","c":"灯光","t":"大面积柔光箱","x":"large softbox lighting","k":["光线","弱控制"],"s":"core","d":"阴影柔软、反光可控"},{"i":"atom.light.beauty-dish","g":"atom","cid":"light","c":"灯光","t":"美人碟式人物光","x":"beauty dish lighting","k":["人像","光线"],"s":"core","d":"面部立体、眼神光明显"},{"i":"atom.light.stripbox-rim","g":"atom","cid":"light","c":"灯光","t":"条形光轮廓","x":"stripbox rim light","k":["光线"],"s":"core","d":"条形柔光箱形成狭长的轮廓高光"},{"i":"atom.light.bounce","g":"atom","cid":"light","c":"灯光","t":"反射补光","x":"bounce lighting","k":["光线"],"s":"core","d":"柔和自然"},{"i":"atom.light.negative-fill","g":"atom","cid":"light","c":"灯光","t":"用暗面吸收补光","x":"negative fill","k":["光线"],"s":"core","d":"增加面部/产品立体感"},{"i":"atom.light.subtle-fill","g":"atom","cid":"light","c":"灯光","t":"轻微补光","x":"subtle fill light","k":["光线","弱控制"],"s":"core","d":"保留阴影但不死黑"},{"i":"atom.light.practical","g":"atom","cid":"light","c":"灯光","t":"实景光源","x":"practical lighting","k":["光线"],"s":"core","d":"用画面内真实可见的灯具作为光源"},{"i":"atom.light.motivated","g":"atom","cid":"light","c":"灯光","t":"有动机光","x":"motivated lighting","k":["光线"],"s":"core","d":"光线方向由窗、灯、太阳等场景元素解释得通"},{"i":"atom.light.volumetric","g":"atom","cid":"light","c":"灯光","t":"体积光","x":"volumetric lighting","k":["光线"],"s":"core","d":"光在雾、尘、烟中形成体积感"},{"i":"atom.light.volumetric-rays","g":"atom","cid":"light","c":"灯光","t":"体积光束","x":"volumetric light rays","k":["光线"],"s":"core","d":"清晰可见的光束，需要空气介质配合"},{"i":"atom.light.soft-ambient-illumination","g":"atom","cid":"light","c":"灯光","t":"环境柔光填充暗部","x":"soft ambient illumination","k":["弱控制"],"s":"core","d":"用环境柔光填充暗部，避免死黑"},{"i":"atom.light.realistic-indirect","g":"atom","cid":"light","c":"灯光","t":"间接光","x":"realistic indirect lighting","k":["光线"],"s":"core","d":"真实的环境间接光和二次反射"},{"i":"atom.light.global-illumination","g":"atom","cid":"light","c":"灯光","t":"全局光照暗示","x":"global illumination","s":"core","d":"强调多次反弹"},{"i":"atom.light.soft-falloff","g":"atom","cid":"light","c":"灯光","t":"光衰减","x":"soft light falloff","k":["光线","弱控制"],"s":"core","d":"光强随距离柔和衰减，不突兀","r":["atom.depth.soft-background-falloff"]},{"i":"atom.light.natural-shadow-transitions","g":"atom","cid":"light","c":"灯光","t":"阴影过渡","x":"natural shadow transitions","k":["光线","弱控制"],"s":"core","d":"阴影边缘和明暗过渡自然"},{"i":"atom.light.soft-contact-shadows","g":"atom","cid":"light","c":"灯光","t":"接触阴影","x":"soft contact shadows","k":["光线","弱控制"],"s":"core","d":"物体与接触面之间有柔和真实阴影"},{"i":"atom.light.controlled-specular-highlights","g":"atom","cid":"light","c":"灯光","t":"控制镜面高光","x":"controlled specular highlights","k":["光线","曝光"],"s":"core","d":"只控制镜面高光（金属、玻璃等反光面）不过曝。比「controlled highlights」更窄，只针对反光点。","r":["atom.exposure.controlled-highlights"]},{"i":"atom.light.catchlights-eyes","g":"atom","cid":"light","c":"灯光","t":"眼神光","x":"catchlights in the eyes","k":["人像","光线"],"s":"core","d":"眼睛中出现自然的高光反射"},{"i":"atom.exposure.balanced-exposure","g":"atom","cid":"exposure","c":"曝光影调","t":"曝光均衡","x":"balanced exposure","k":["曝光"],"s":"core","d":"亮部和暗部都可读"},{"i":"atom.exposure.natural-tonal-range","g":"atom","cid":"exposure","c":"曝光影调","t":"自然明暗范围","x":"natural tonal range","k":["曝光","弱控制"],"s":"core","d":"避免 HDR 过度"},{"i":"atom.exposure.high-dynamic-range","g":"atom","cid":"exposure","c":"曝光影调","t":"更宽动态范围","x":"high dynamic range","k":["强控制"],"s":"core","d":"更宽的动态范围，亮部暗部同时保留细节"},{"i":"atom.exposure.rich-shadow-detail","g":"atom","cid":"exposure","c":"曝光影调","t":"暗部保留细节","x":"rich shadow detail","k":["光线","曝光","锐度","强控制"],"s":"core","d":"暗部保留细节，不糊成一团黑"},{"i":"atom.exposure.controlled-highlights","g":"atom","cid":"exposure","c":"曝光影调","t":"高光受控","x":"controlled highlights","k":["光线","曝光"],"s":"core","d":"整体高光受控，避免大面积纯白死白。是比「controlled specular highlights」更宽的高光控制。","r":["atom.light.controlled-specular-highlights"]},{"i":"atom.exposure.smooth-highlight-roll-off","g":"atom","cid":"exposure","c":"曝光影调","t":"高光过渡","x":"smooth highlight roll-off","k":["光线","曝光","强控制"],"s":"core","d":"高光从亮到白的过渡柔和，不硬切"},{"i":"atom.exposure.gentle-shadow-roll-off","g":"atom","cid":"exposure","c":"曝光影调","t":"暗部过渡柔和","x":"gentle shadow roll-off","k":["光线","弱控制"],"s":"core","d":"不突然死黑"},{"i":"atom.exposure.well-preserved-highlight-detail","g":"atom","cid":"exposure","c":"曝光影调","t":"保留高亮纹理","x":"well-preserved highlight detail","k":["光线","曝光","锐度","强控制"],"s":"core","d":"高亮区域的纹理仍然可辨，没有糊成白块"},{"i":"atom.exposure.open-shadows","g":"atom","cid":"exposure","c":"曝光影调","t":"暗部不堵死","x":"open shadows","k":["光线"],"s":"core","d":"保持可见"},{"i":"atom.exposure.deep-blacks-detail","g":"atom","cid":"exposure","c":"曝光影调","t":"黑位深但仍有层次","x":"deep blacks with detail","k":["锐度","强控制"],"s":"core","d":"黑位压得很深但仍有层次，不是纯黑"},{"i":"atom.exposure.low-key-exposure","g":"atom","cid":"exposure","c":"曝光影调","t":"低调曝光","x":"low-key exposure","k":["曝光"],"s":"core","d":"大面积暗部，情绪强"},{"i":"atom.exposure.high-key-exposure","g":"atom","cid":"exposure","c":"曝光影调","t":"高调曝光","x":"high-key exposure","k":["曝光","强控制"],"s":"core","d":"整体明亮、阴影轻"},{"i":"atom.exposure.slightly-underexposed-cinematic-look","g":"atom","cid":"exposure","c":"曝光影调","t":"轻微欠曝电影感","x":"slightly underexposed cinematic look","k":["电影感","光线","弱控制"],"s":"core","d":"保护高光"},{"i":"atom.exposure.precise-exposure-control","g":"atom","cid":"exposure","c":"曝光影调","t":"强调曝光精准","x":"precise exposure control","k":["曝光"],"s":"core","d":"强调曝光精准，适合对亮度要求严格的产品图"},{"i":"atom.exposure.natural-contrast","g":"atom","cid":"exposure","c":"曝光影调","t":"自然反差","x":"natural contrast","k":["曝光","弱控制"],"s":"core","d":"整体反差自然，不做夸张 HDR。全局层面的对比控制。","r":["atom.detail.natural-local-contrast"]},{"i":"atom.exposure.subtle-local-contrast","g":"atom","cid":"exposure","c":"曝光影调","t":"轻微局部对比","x":"subtle local contrast","k":["曝光","弱控制"],"s":"core","d":"提高纹理可读性"},{"i":"atom.exposure.smooth-tonal-transitions","g":"atom","cid":"exposure","c":"曝光影调","t":"顺滑灰阶","x":"smooth tonal transitions","k":["曝光"],"s":"core","d":"灰阶与明暗过渡顺滑，无色阶断裂"},{"i":"atom.exposure.wide-latitude-look","g":"atom","cid":"exposure","c":"曝光影调","t":"宽容度","x":"wide latitude look","k":["曝光"],"s":"core","d":"胶片/电影机式的曝光宽容度暗示"},{"i":"atom.color.natural-color-reproduction","g":"atom","cid":"color","c":"色彩调色","t":"自然色彩还原","x":"natural color reproduction","k":["商业","色彩","弱控制"],"s":"core","d":"色彩还原自然，不做风格化偏移"},{"i":"atom.color.true-life-colors","g":"atom","cid":"color","c":"色彩调色","t":"真实色彩","x":"true-to-life colors","k":["色彩"],"s":"core","d":"接近真实世界的颜色，不做风格化偏移"},{"i":"atom.color.neutral-white-balance","g":"atom","cid":"color","c":"色彩调色","t":"中性白平衡","x":"neutral white balance","k":["色彩"],"s":"core","d":"中性白平衡，电商产品图避免色差纠纷的必备项"},{"i":"atom.color.warm-white-balance","g":"atom","cid":"color","c":"色彩调色","t":"偏暖白平衡","x":"warm white balance","k":["色彩"],"s":"core","d":"偏暖白平衡，营造温馨氛围，食品图慎用"},{"i":"atom.color.cool-white-balance","g":"atom","cid":"color","c":"色彩调色","t":"偏冷白平衡","x":"cool white balance","k":["色彩"],"s":"core","d":"偏冷白平衡，营造清冷、科技或清晨感"},{"i":"atom.color.rich-but-controlled-colors","g":"atom","cid":"color","c":"色彩调色","t":"浓郁但受控","x":"rich but controlled colors","k":["色彩"],"s":"core","d":"色彩丰富但不过饱和，避免廉价鲜艳感"},{"i":"atom.color.subtle-color-transitions","g":"atom","cid":"color","c":"色彩调色","t":"颜色渐变细腻","x":"subtle color transitions","k":["色彩","弱控制"],"s":"core","d":"颜色之间的渐变细腻，没有明显色阶断层"},{"i":"atom.color.clean-color-separation","g":"atom","cid":"color","c":"色彩调色","t":"色彩分离","x":"clean color separation","k":["色彩"],"s":"core","d":"不同颜色的边界和层次清晰，不串色"},{"i":"atom.color.cinematic-color-grading","g":"atom","cid":"color","c":"色彩调色","t":"电影式调色","x":"cinematic color grading","k":["电影感","色彩","锐度"],"s":"core","d":"电影式调色，通常伴随对比与色调的统一处理"},{"i":"atom.color.subtle-filmic-tones","g":"atom","cid":"color","c":"色彩调色","t":"轻柔胶片式色调","x":"subtle filmic tones","k":["电影感","色彩","弱控制"],"s":"core","d":"轻柔的胶片式色调，不浓烈"},{"i":"atom.color.warm-highlights-cool-shadows","g":"atom","cid":"color","c":"色彩调色","t":"暖高光、冷阴影","x":"warm highlights, cool shadows","k":["光线","曝光","强控制"],"s":"core","d":"经典冷暖分离"},{"i":"atom.color.cool-highlights-warm-shadows","g":"atom","cid":"color","c":"色彩调色","t":"反向冷暖关系","x":"cool highlights, warm shadows","k":["光线","曝光","强控制"],"s":"core","d":"更特别"},{"i":"atom.color.muted-cinematic-palette","g":"atom","cid":"color","c":"色彩调色","t":"低饱和电影色板","x":"muted cinematic palette","k":["电影感","色彩"],"s":"core","d":"低饱和电影色板，克制、耐看"},{"i":"atom.color.pastel-color-palette","g":"atom","cid":"color","c":"色彩调色","t":"柔和粉彩","x":"pastel color palette","k":["色彩"],"s":"core","d":"柔和粉彩配色，适合母婴、甜品、春季主题"},{"i":"atom.color.earthy-color-palette","g":"atom","cid":"color","c":"色彩调色","t":"土色、自然色系","x":"earthy color palette","k":["色彩"],"s":"core","d":"土色自然色系，适合手作、天然、有机类"},{"i":"atom.color.monochromatic-palette","g":"atom","cid":"color","c":"色彩调色","t":"单色系控制","x":"monochromatic palette","k":["色彩"],"s":"core","d":"单色系控制，全画面围绕一个色相展开"},{"i":"atom.color.complementary-color-harmony","g":"atom","cid":"color","c":"色彩调色","t":"互补色协调","x":"complementary color harmony","k":["色彩"],"s":"core","d":"互补色搭配，对比强但不刺眼"},{"i":"atom.color.analog-film-color-palette","g":"atom","cid":"color","c":"色彩调色","t":"模拟胶片色彩关系","x":"analog film color palette","k":["电影感","色彩"],"s":"core","d":"模拟胶片的色彩关系，偏色自然"},{"i":"atom.color.subtle-desaturation","g":"atom","cid":"color","c":"色彩调色","t":"轻微降饱和","x":"subtle desaturation","k":["色彩","弱控制"],"s":"core","d":"减少数码感"},{"i":"atom.color.accurate-skin-tones","g":"atom","cid":"color","c":"色彩调色","t":"肤色准确自然","x":"accurate skin tones","k":["人像","色彩"],"s":"core","d":"肤色准确自然，不偏红也不偏黄"},{"i":"atom.color.clean-commercial-color-grading","g":"atom","cid":"color","c":"色彩调色","t":"干净商业调色","x":"clean commercial color grading","k":["商业","色彩","锐度"],"s":"core","d":"干净的商业调色，适合产品与广告"},{"i":"atom.color.luxury-editorial-color-grading","g":"atom","cid":"color","c":"色彩调色","t":"奢侈品调色","x":"luxury editorial color grading","k":["商业","色彩","锐度"],"s":"core","d":"杂志大片式的低调高级调色"},{"i":"atom.color.deep-cinematic-blacks","g":"atom","cid":"color","c":"色彩调色","t":"电影式深黑","x":"deep cinematic blacks","k":["电影感","强控制"],"s":"core","d":"电影式的深黑，比纯黑更有质感"},{"i":"atom.color.luminous-midtones","g":"atom","cid":"color","c":"色彩调色","t":"中间调通透","x":"luminous midtones","k":["色彩"],"s":"core","d":"中间调通透，画面不发闷"},{"i":"atom.depth.natural-spatial-depth","g":"atom","cid":"depth","c":"空间层次","t":"自然空间深度","x":"natural spatial depth","k":["弱控制"],"s":"accent","d":"自然的空间深度，不像贴图合成"},{"i":"atom.depth.strong-depth-separation","g":"atom","cid":"depth","c":"空间层次","t":"前后层次分离明显","x":"strong depth separation","k":["强控制"],"s":"accent","d":"前后层次分离明显，主体能跳出来"},{"i":"atom.depth.layered-foreground-midground-background","g":"atom","cid":"depth","c":"空间层次","t":"前中后景层层展开","x":"layered foreground, midground and background","s":"accent","d":"空间层面的前中后景层层推开，强调纵深层次。与「明确前景、中景、背景分离」接近，这条更强调景深推进。"},{"i":"atom.depth.atmospheric-perspective","g":"atom","cid":"depth","c":"空间层次","t":"空气透视","x":"atmospheric perspective","k":["镜头","氛围"],"s":"accent","d":"空气透视：远处因空气散射而降低对比和饱和度。是拉纵深的主力词，效果较明显。","r":["atom.depth.natural-atmospheric-perspective"]},{"i":"atom.depth.natural-atmospheric-perspective","g":"atom","cid":"depth","c":"空间层次","t":"自然空气透视","x":"natural atmospheric perspective","k":["镜头","氛围","弱控制"],"s":"accent","d":"更克制的空气透视，适合不想让远景明显变灰时。比「atmospheric perspective」弱一档。","r":["atom.lens.natural-perspective","atom.depth.atmospheric-perspective"]},{"i":"atom.depth.subtle-atmospheric-haze","g":"atom","cid":"depth","c":"空间层次","t":"轻雾/空气感","x":"subtle atmospheric haze","k":["氛围","弱控制"],"s":"accent","d":"帮助拉开深度"},{"i":"atom.depth.gentle-environmental-diffusion","g":"atom","cid":"depth","c":"空间层次","t":"环境中的柔和散射","x":"gentle environmental diffusion","k":["弱控制"],"s":"accent","d":"环境中的柔和散射，让光线过渡更自然"},{"i":"atom.depth.soft-airborne-particles","g":"atom","cid":"depth","c":"空间层次","t":"空气中少量微粒","x":"soft airborne particles","k":["弱控制"],"s":"accent","d":"空气中有少量微粒，增强光的可见性"},{"i":"atom.depth.dust-motes-catching","g":"atom","cid":"depth","c":"空间层次","t":"尘埃在光束中可见","x":"dust motes catching the light","k":["光线","氛围"],"s":"accent","d":"尘埃在光束中可见，强化体积光"},{"i":"atom.depth.depth-cues-through-scale","g":"atom","cid":"depth","c":"空间层次","t":"尺度与遮挡","x":"depth cues through scale and overlap","s":"accent","d":"通过大小关系和前后遮挡建立深度"},{"i":"atom.depth.foreground-occlusion","g":"atom","cid":"depth","c":"空间层次","t":"前景局部遮挡主体","x":"foreground occlusion","s":"accent","d":"增强临场感"},{"i":"atom.depth.clean-subject-background-separation","g":"atom","cid":"depth","c":"空间层次","t":"主体背景分离","x":"clean subject-background separation","s":"accent","d":"主体与背景清楚分离，不贴在一起"},{"i":"atom.depth.soft-background-falloff","g":"atom","cid":"depth","c":"空间层次","t":"背景柔化","x":"soft background falloff","k":["弱控制"],"s":"accent","d":"背景随距离逐渐柔化","r":["atom.light.soft-falloff"]},{"i":"atom.depth.distant-background-softened-by","g":"atom","cid":"depth","c":"空间层次","t":"远景空气柔化","x":"distant background softened by atmosphere","k":["弱控制"],"s":"accent","d":"远景因空气介质而自然柔化"},{"i":"atom.depth.volumetric-depth","g":"atom","cid":"depth","c":"空间层次","t":"体积深度","x":"volumetric depth","k":["光线"],"s":"accent","d":"光与雾共同塑造体积和纵深"},{"i":"atom.depth.natural-scale-relationships","g":"atom","cid":"depth","c":"空间层次","t":"尺度可信","x":"natural scale relationships","k":["弱控制"],"s":"accent","d":"场景中物体的大小关系符合真实世界"},{"i":"atom.material.realistic-surface-textures","g":"atom","cid":"material","c":"材质纹理","t":"表面纹理真实可读","x":"realistic surface textures","k":["材质"],"s":"detail","d":"表面纹理真实可读，不是光滑塑料"},{"i":"atom.material.physically-plausible-materials","g":"atom","cid":"material","c":"材质纹理","t":"物理合理材质","x":"physically plausible materials","k":["材质"],"s":"detail","d":"材质对光的反应符合物理常识"},{"i":"atom.material.fine-micro-textures","g":"atom","cid":"material","c":"材质纹理","t":"细微纹理丰富","x":"fine micro-textures","k":["材质"],"s":"detail","d":"细微纹理丰富，经得起放大看"},{"i":"atom.material.subtle-surface-imperfections","g":"atom","cid":"material","c":"材质纹理","t":"表面瑕疵","x":"subtle surface imperfections","k":["去AI味","弱控制"],"s":"detail","d":"轻微划痕、毛孔、磨损等不完美细节"},{"i":"atom.material.non-uniform-texture-variation","g":"atom","cid":"material","c":"材质纹理","t":"纹理不完全均匀","x":"non-uniform texture variation","k":["材质","去AI味"],"s":"detail","d":"纹理不完全均匀，避免重复感"},{"i":"atom.material.visible-fabric-weave","g":"atom","cid":"material","c":"材质纹理","t":"可见织物编织结构","x":"visible fabric weave","k":["材质"],"s":"detail","d":"能看见织物的编织结构"},{"i":"atom.material.fine-textile-fibers","g":"atom","cid":"material","c":"材质纹理","t":"可见细小纤维","x":"fine textile fibers","s":"detail","d":"可见细小纤维，贴近真实布料"},{"i":"atom.material.natural-folds-wrinkles","g":"atom","cid":"material","c":"材质纹理","t":"自然褶皱与折痕","x":"natural folds and wrinkles","k":["弱控制"],"s":"detail","d":"自然的褶皱与折痕，不是硬边几何"},{"i":"atom.material.natural-wood-grain","g":"atom","cid":"material","c":"材质纹理","t":"真实木纹","x":"natural wood grain","k":["食品","材质","氛围","锐度"],"s":"detail","d":"真实木纹，适合原木台面与背景"},{"i":"atom.material.fine-leather-grain","g":"atom","cid":"material","c":"材质纹理","t":"细腻皮革纹理","x":"fine leather grain","k":["食品","材质","氛围","锐度"],"s":"detail","d":"细腻的皮革纹理"},{"i":"atom.material.subtle-leather-creases","g":"atom","cid":"material","c":"材质纹理","t":"皮革轻微折痕","x":"subtle leather creases","k":["材质","弱控制"],"s":"detail","d":"皮革轻微折痕，暗示使用痕迹"},{"i":"atom.material.brushed-metal-texture","g":"atom","cid":"material","c":"材质纹理","t":"拉丝金属纹理","x":"brushed metal texture","k":["材质"],"s":"detail","d":"拉丝金属纹理，有方向性"},{"i":"atom.material.polished-metal-reflections","g":"atom","cid":"material","c":"材质纹理","t":"抛光金属反射","x":"polished metal reflections","k":["材质"],"s":"detail","d":"抛光金属的高光反射"},{"i":"atom.material.subtle-micro-scratches","g":"atom","cid":"material","c":"材质纹理","t":"轻微微划痕","x":"subtle micro-scratches","k":["弱控制"],"s":"detail","d":"轻微微划痕，避免全新得不真实"},{"i":"atom.material.realistic-stone-pores","g":"atom","cid":"material","c":"材质纹理","t":"石材孔隙与粗糙度","x":"realistic stone pores","k":["色彩","材质"],"s":"detail","d":"石材的孔隙与粗糙度"},{"i":"atom.material.natural-marble-veining","g":"atom","cid":"material","c":"材质纹理","t":"自然大理石纹","x":"natural marble veining","k":["材质","弱控制"],"s":"detail","d":"自然的大理石纹理走向"},{"i":"atom.material.realistic-ceramic-glaze","g":"atom","cid":"material","c":"材质纹理","t":"陶瓷釉面","x":"realistic ceramic glaze","k":["材质"],"s":"detail","d":"釉面高光和细微起伏真实"},{"i":"atom.material.physically-plausible-glass","g":"atom","cid":"material","c":"材质纹理","t":"真实玻璃","x":"physically plausible glass","k":["材质"],"s":"detail","d":"玻璃的透明、反射、折射关系合理"},{"i":"atom.material.accurate-refraction","g":"atom","cid":"material","c":"材质纹理","t":"折射关系可信","x":"accurate refraction","s":"detail","d":"折射关系可信，玻璃与水不会失真"},{"i":"atom.material.realistic-water-surface-tension","g":"atom","cid":"material","c":"材质纹理","t":"液体张力","x":"realistic water surface tension","s":"detail","d":"水滴与液体表面张力自然"},{"i":"atom.material.natural-paper-fibers","g":"atom","cid":"material","c":"材质纹理","t":"纸张纤维","x":"natural paper fibers","k":["材质","弱控制"],"s":"detail","d":"纸张的细纤维和轻微粗糙感"},{"i":"atom.material.matte-surface-response","g":"atom","cid":"material","c":"材质纹理","t":"哑光材质反射柔和","x":"matte surface response","s":"detail","d":"哑光材质反射柔和，不产生镜面高光"},{"i":"atom.material.satin-finish","g":"atom","cid":"material","c":"材质纹理","t":"丝缎质感","x":"satin finish","s":"detail","d":"半哑半亮的丝缎式反光"},{"i":"atom.material.glossy-finish-controlled-reflections","g":"atom","cid":"material","c":"材质纹理","t":"亮面受控","x":"glossy finish with controlled reflections","s":"detail","d":"高光材质但反射受控，不炸白"},{"i":"atom.figure.natural-skin-texture","g":"atom","cid":"figure","c":"人物真实感","t":"自然皮肤纹理","x":"natural skin texture","k":["人像","材质","弱控制"],"s":"detail","d":"避免塑料皮"},{"i":"atom.figure.visible-skin-pores","g":"atom","cid":"figure","c":"人物真实感","t":"可见毛孔","x":"visible skin pores","k":["人像"],"s":"detail","d":"可见毛孔，是消除塑料皮感的关键"},{"i":"atom.figure.subtle-skin-imperfections","g":"atom","cid":"figure","c":"人物真实感","t":"皮肤瑕疵","x":"subtle skin imperfections","k":["人像","去AI味","弱控制"],"s":"detail","d":"轻微斑点与纹理差异，避免磨皮感"},{"i":"atom.figure.fine-facial-texture","g":"atom","cid":"figure","c":"人物真实感","t":"细腻面部纹理","x":"fine facial texture","k":["人像","材质"],"s":"detail","d":"细腻的面部纹理"},{"i":"atom.figure.natural-skin-translucency","g":"atom","cid":"figure","c":"人物真实感","t":"自然皮肤透光感","x":"natural skin translucency","k":["人像","弱控制"],"s":"detail","d":"皮肤的自然透光感，边缘微透"},{"i":"atom.figure.subtle-subsurface-scattering","g":"atom","cid":"figure","c":"人物真实感","t":"次表面散射","x":"subtle subsurface scattering","k":["弱控制"],"s":"detail","d":"皮肤等半透明材质的轻微透光散射"},{"i":"atom.figure.natural-facial-asymmetry","g":"atom","cid":"figure","c":"人物真实感","t":"面部不对称","x":"natural facial asymmetry","k":["人像","构图","去AI味","弱控制"],"s":"detail","d":"脸部轻微自然不对称，避免完美对称脸"},{"i":"atom.figure.realistic-lip-texture","g":"atom","cid":"figure","c":"人物真实感","t":"唇部纹理","x":"realistic lip texture","k":["材质"],"s":"detail","d":"嘴唇有自然纹理和湿润度"},{"i":"atom.figure.natural-eye-reflections","g":"atom","cid":"figure","c":"人物真实感","t":"眼睛反射环境光","x":"natural eye reflections","k":["弱控制"],"s":"detail","d":"眼睛反射环境光，而不是空白高光点"},{"i":"atom.figure.natural-catchlights","g":"atom","cid":"figure","c":"人物真实感","t":"自然眼神光","x":"natural catchlights","k":["人像","光线","弱控制"],"s":"detail","d":"自然眼神光，形状与光源一致"},{"i":"atom.figure.realistic-iris-detail","g":"atom","cid":"figure","c":"人物真实感","t":"虹膜纹理真实","x":"realistic iris detail","k":["人像","锐度"],"s":"detail","d":"虹膜纹理真实，不是纯色圆片"},{"i":"atom.figure.subtle-eye-moisture","g":"atom","cid":"figure","c":"人物真实感","t":"轻微眼球湿润高光","x":"subtle eye moisture","k":["弱控制"],"s":"detail","d":"轻微的角膜湿润高光"},{"i":"atom.figure.natural-sclera-tone","g":"atom","cid":"figure","c":"人物真实感","t":"眼白不是纯白","x":"natural sclera tone","k":["人像","色彩","弱控制"],"s":"detail","d":"有自然色调"},{"i":"atom.figure.individual-hair-strands","g":"atom","cid":"figure","c":"人物真实感","t":"单根发丝可读","x":"individual hair strands","k":["人像"],"s":"detail","d":"单根发丝可读，消除「一整块头发」"},{"i":"atom.figure.fine-flyaway-hairs","g":"atom","cid":"figure","c":"人物真实感","t":"少量飞散碎发","x":"fine flyaway hairs","k":["人像"],"s":"detail","d":"少量飞散碎发，增加真实感"},{"i":"atom.figure.natural-hair-volume","g":"atom","cid":"figure","c":"人物真实感","t":"头发体积自然","x":"natural hair volume","k":["人像","弱控制"],"s":"detail","d":"不像塑料块"},{"i":"atom.figure.realistic-strand-separation","g":"atom","cid":"figure","c":"人物真实感","t":"发束分离自然","x":"realistic strand separation","s":"detail","d":"发束之间分离自然"},{"i":"atom.figure.natural-eyebrow-hairs","g":"atom","cid":"figure","c":"人物真实感","t":"真实眉毛","x":"natural eyebrow hairs","k":["人像","弱控制"],"s":"detail","d":"眉毛由一根根毛发组成，而非一整块颜色"},{"i":"atom.figure.fine-eyelashes","g":"atom","cid":"figure","c":"人物真实感","t":"细致睫毛","x":"fine eyelashes","k":["人像"],"s":"detail","d":"细致睫毛，根根分明"},{"i":"atom.figure.natural-fabric-tension","g":"atom","cid":"figure","c":"人物真实感","t":"衣物张力","x":"natural fabric tension","k":["材质","弱控制"],"s":"detail","d":"衣服随身体受力产生真实张力"},{"i":"atom.figure.realistic-garment-draping","g":"atom","cid":"figure","c":"人物真实感","t":"衣料垂坠符合重力","x":"realistic garment draping","s":"detail","d":"衣料垂坠符合重力，不飘不僵"},{"i":"atom.figure.subtle-fabric-wrinkles","g":"atom","cid":"figure","c":"人物真实感","t":"少量衣物褶皱","x":"subtle fabric wrinkles","k":["材质","弱控制"],"s":"detail","d":"少量衣物褶皱，避免过于平整"},{"i":"atom.figure.natural-hand-anatomy","g":"atom","cid":"figure","c":"人物真实感","t":"强调手部解剖自然","x":"natural hand anatomy","k":["弱控制"],"s":"detail","d":"强调手部解剖自然，避免畸形与多指"},{"i":"atom.figure.natural-finger-articulation","g":"atom","cid":"figure","c":"人物真实感","t":"手指关节","x":"natural finger articulation","k":["弱控制"],"s":"detail","d":"手指关节与姿态自然，不僵硬"},{"i":"atom.figure.realistic-body-proportions","g":"atom","cid":"figure","c":"人物真实感","t":"人体比例自然","x":"realistic body proportions","s":"detail","d":"人体比例自然，不夸张"},{"i":"atom.figure.natural-posture-weight-distribution","g":"atom","cid":"figure","c":"人物真实感","t":"重心自然","x":"natural posture and weight distribution","k":["弱控制"],"s":"detail","d":"站姿/坐姿的重心分布合理"},{"i":"atom.product.clean-product-silhouette","g":"atom","cid":"product","c":"产品质感","t":"产品轮廓清晰","x":"clean product silhouette","k":["商业"],"s":"detail","d":"产品轮廓清晰，便于抠图与识别"},{"i":"atom.product.precise-material-definition","g":"atom","cid":"product","c":"产品质感","t":"材质边界","x":"precise material definition","k":["材质"],"s":"detail","d":"材质边界明确、质地清楚"},{"i":"atom.product.clean-reflections","g":"atom","cid":"product","c":"产品质感","t":"反射干净、有方向","x":"clean reflections","s":"detail","d":"反射干净且有方向，不是杂乱光斑"},{"i":"atom.product.realistic-reflection-falloff","g":"atom","cid":"product","c":"产品质感","t":"反射衰减","x":"realistic reflection falloff","s":"detail","d":"反射随曲面与角度自然变化"},{"i":"atom.product.accurate-edge-highlights","g":"atom","cid":"product","c":"产品质感","t":"边缘高光","x":"accurate edge highlights","k":["光线","曝光","强控制"],"s":"detail","d":"边缘高光准确勾勒形体"},{"i":"atom.product.soft-contact-shadow-beneath","g":"atom","cid":"product","c":"产品质感","t":"产品接触阴影","x":"soft contact shadow beneath the product","k":["商业","光线","弱控制"],"s":"detail","d":"产品下方有自然接触阴影，不漂浮"},{"i":"atom.product.subtle-ambient-occlusion","g":"atom","cid":"product","c":"产品质感","t":"环境遮蔽","x":"subtle ambient occlusion","k":["弱控制"],"s":"detail","d":"缝隙与接触处有轻微环境遮蔽"},{"i":"atom.product.clean-glass-refraction","g":"atom","cid":"product","c":"产品质感","t":"玻璃折射干净可控","x":"clean glass refraction","k":["材质"],"s":"detail","d":"玻璃折射干净可控，不扭曲背景"},{"i":"atom.product.realistic-caustic-patterns","g":"atom","cid":"product","c":"产品质感","t":"焦散光纹","x":"realistic caustic light patterns","k":["光线"],"s":"detail","d":"玻璃或水产生的自然焦散光纹"},{"i":"atom.product.highly-controlled-studio-reflections","g":"atom","cid":"product","c":"产品质感","t":"棚拍反光控制","x":"highly controlled studio reflections","s":"detail","d":"棚拍反光被精心控制，无杂乱反射"},{"i":"atom.product.luxury-product-photography","g":"atom","cid":"product","c":"产品质感","t":"奢侈品摄影","x":"luxury product photography","k":["商业"],"s":"detail","d":"奢侈品商业摄影的视觉语言暗示"},{"i":"atom.product.premium-advertising-aesthetic","g":"atom","cid":"product","c":"产品质感","t":"高级广告视觉语言","x":"premium advertising aesthetic","k":["商业"],"s":"detail","d":"高级广告的视觉语言"},{"i":"atom.product.catalog-clean-rendering","g":"atom","cid":"product","c":"产品质感","t":"目录级干净","x":"catalog-clean rendering","k":["商业"],"s":"detail","d":"目录/电商式的干净呈现，无多余氛围"},{"i":"atom.product.precise-geometric-edges","g":"atom","cid":"product","c":"产品质感","t":"几何边缘准确","x":"precise geometric edges","s":"detail","d":"几何边缘准确，适合工业与电子产品"},{"i":"atom.product.micro-engraving-detail","g":"atom","cid":"product","c":"产品质感","t":"微雕刻字","x":"micro-engraving detail","k":["锐度"],"s":"detail","d":"可见的微雕与刻字细节"},{"i":"atom.product.facet-level-gemstone-detail","g":"atom","cid":"product","c":"产品质感","t":"宝石切面级细节","x":"facet-level gemstone detail","k":["商业","色彩","材质","锐度"],"s":"detail","d":"宝石切面级细节，每个面都清晰"},{"i":"atom.product.realistic-gemstone-dispersion","g":"atom","cid":"product","c":"产品质感","t":"宝石色散自然","x":"realistic gemstone dispersion","k":["商业","色彩","材质"],"s":"detail","d":"宝石色散自然，火彩不过火"},{"i":"atom.product.polished-chrome-reflections","g":"atom","cid":"product","c":"产品质感","t":"铬金属高亮反射","x":"polished chrome reflections","k":["商业"],"s":"detail","d":"铬金属的高亮反射"},{"i":"atom.product.paint-clear-coat-reflections","g":"atom","cid":"product","c":"产品质感","t":"车漆清漆层反射","x":"paint clear-coat reflections","k":["食品"],"s":"detail","d":"车漆清漆层的反射，有层次感"},{"i":"atom.imperfection.subtle-natural-imperfections","g":"atom","cid":"imperfection","c":"真实不完美","t":"轻微自然不完美","x":"subtle natural imperfections","k":["去AI味","弱控制"],"s":"detail","d":"是降低 AI 味的万能词"},{"i":"atom.imperfection.slight-asymmetry","g":"atom","cid":"imperfection","c":"真实不完美","t":"轻微不对称","x":"slight asymmetry","k":["光线","构图","去AI味","弱控制"],"s":"detail","d":"轻微不对称，避免完美对称的 CG 感"},{"i":"atom.imperfection.organic-irregularities","g":"atom","cid":"imperfection","c":"真实不完美","t":"有机的不规则变化","x":"organic irregularities","k":["去AI味"],"s":"detail","d":"有机的不规则变化，非机械复制"},{"i":"atom.imperfection.real-world-wear-variation","g":"atom","cid":"imperfection","c":"真实不完美","t":"使用痕迹","x":"real-world wear and variation","k":["去AI味"],"s":"detail","d":"现实中的磨损与个体差异"},{"i":"atom.imperfection.minor-surface-wear","g":"atom","cid":"imperfection","c":"真实不完美","t":"轻微表面使用痕迹","x":"minor surface wear","k":["去AI味"],"s":"detail","d":"轻微表面使用痕迹"},{"i":"atom.imperfection.subtle-dust-fingerprints","g":"atom","cid":"imperfection","c":"真实不完美","t":"轻微灰尘/指纹","x":"subtle dust and fingerprints","k":["氛围","弱控制"],"s":"detail","d":"轻微的灰尘与指纹，暗示真实被使用过"},{"i":"atom.imperfection.slight-fabric-creasing","g":"atom","cid":"imperfection","c":"真实不完美","t":"衣物轻微折皱","x":"slight fabric creasing","k":["光线","材质","弱控制"],"s":"detail","d":"衣物轻微折皱"},{"i":"atom.imperfection.natural-stray-hairs","g":"atom","cid":"imperfection","c":"真实不完美","t":"少量不规整头发","x":"natural stray hairs","k":["人像","去AI味","弱控制"],"s":"detail","d":"少量不规整的碎发"},{"i":"atom.imperfection.subtle-skin-tone-variation","g":"atom","cid":"imperfection","c":"真实不完美","t":"肤色变化","x":"subtle skin tone variation","k":["人像","色彩","去AI味","弱控制"],"s":"detail","d":"肤色在不同区域有轻微变化，不是均匀色块"},{"i":"atom.imperfection.slight-environmental-clutter","g":"atom","cid":"imperfection","c":"真实不完美","t":"生活化杂物","x":"slight environmental clutter","k":["光线","去AI味","弱控制"],"s":"detail","d":"环境中有少量生活化杂物"},{"i":"atom.imperfection.non-perfect-alignment","g":"atom","cid":"imperfection","c":"真实不完美","t":"非完美对齐","x":"non-perfect alignment","s":"detail","d":"物件不是绝对机械对齐"},{"i":"atom.imperfection.handcrafted-irregularity","g":"atom","cid":"imperfection","c":"真实不完美","t":"手作不规则","x":"handcrafted irregularity","k":["去AI味"],"s":"detail","d":"手工制品的微小不规则"},{"i":"atom.imperfection.naturally-uneven-edges","g":"atom","cid":"imperfection","c":"真实不完美","t":"边缘不规则","x":"naturally uneven edges","k":["去AI味","弱控制"],"s":"detail","d":"自然边缘略有不规则，不是刀切般整齐"},{"i":"atom.imperfection.subtle-aging-patina","g":"atom","cid":"imperfection","c":"真实不完美","t":"包浆氧化","x":"subtle aging patina","k":["去AI味","弱控制"],"s":"detail","d":"轻微的岁月包浆或氧化痕迹"},{"i":"atom.imperfection.natural-variation-repeated-elements","g":"atom","cid":"imperfection","c":"真实不完美","t":"重复元素差异","x":"natural variation in repeated elements","k":["去AI味","弱控制"],"s":"detail","d":"重复出现的元素之间存在微小差异"},{"i":"atom.film.feature-film-cinematography","g":"atom","cid":"film","c":"摄影胶片语言","t":"电影长片摄影语言","x":"feature-film cinematography","k":["电影感"],"s":"accent","d":"电影长片的摄影语言，整体感最强"},{"i":"atom.film.cinematic-still","g":"atom","cid":"film","c":"摄影胶片语言","t":"像电影截帧","x":"cinematic still","k":["电影感"],"s":"accent","d":"像电影截帧，带叙事留白"},{"i":"atom.film.editorial-photography","g":"atom","cid":"film","c":"摄影胶片语言","t":"杂志编辑摄影","x":"editorial photography","s":"accent","d":"杂志编辑摄影，构图与光线讲究"},{"i":"atom.film.documentary-photography","g":"atom","cid":"film","c":"摄影胶片语言","t":"纪录摄影","x":"documentary photography","s":"accent","d":"自然、少摆拍"},{"i":"atom.film.commercial-photography","g":"atom","cid":"film","c":"摄影胶片语言","t":"商业摄影","x":"commercial photography","k":["商业"],"s":"accent","d":"干净、可控"},{"i":"atom.film.fine-art-photography","g":"atom","cid":"film","c":"摄影胶片语言","t":"艺术摄影语言","x":"fine-art photography","s":"accent","d":"艺术摄影语言，强调个人表达"},{"i":"atom.film.analog-film-texture","g":"atom","cid":"film","c":"摄影胶片语言","t":"模拟胶片整体质感","x":"analog film texture","k":["电影感","材质"],"s":"accent","d":"模拟胶片的整体质感"},{"i":"atom.film.subtle-natural-film-grain","g":"atom","cid":"film","c":"摄影胶片语言","t":"轻微自然胶片颗粒","x":"subtle natural film grain","k":["食品","电影感","材质","氛围"],"s":"accent","d":"轻微自然胶片颗粒，降低数码感"},{"i":"atom.film.fine-photographic-grain","g":"atom","cid":"film","c":"摄影胶片语言","t":"细颗粒摄影质感","x":"fine photographic grain","k":["食品","电影感","材质","氛围"],"s":"accent","d":"细颗粒摄影质感，比 film grain 更细腻"},{"i":"atom.film.organic-grain-structure","g":"atom","cid":"film","c":"摄影胶片语言","t":"有机颗粒","x":"organic grain structure","k":["食品","材质","氛围","锐度"],"s":"accent","d":"颗粒不完全均匀，具有有机感"},{"i":"atom.film.gentle-halation-around-highlights","g":"atom","cid":"film","c":"摄影胶片语言","t":"高光晕光","x":"gentle halation around highlights","k":["电影感","光线","曝光","弱控制"],"s":"accent","d":"亮部周围轻微的胶片晕光"},{"i":"atom.film.soft-highlight-bloom","g":"atom","cid":"film","c":"摄影胶片语言","t":"高光有柔和扩散","x":"soft highlight bloom","k":["光线","曝光","弱控制","强控制"],"s":"accent","d":"高光有柔和扩散，不是硬边白点"},{"i":"atom.film.slightly-lifted-blacks","g":"atom","cid":"film","c":"摄影胶片语言","t":"黑位轻微抬升","x":"slightly lifted blacks","k":["光线","弱控制"],"s":"accent","d":"黑位轻微抬升，模仿胶片的灰底"},{"i":"atom.film.deep-filmic-blacks","g":"atom","cid":"film","c":"摄影胶片语言","t":"深沉电影黑位","x":"deep filmic blacks","k":["电影感","强控制"],"s":"accent","d":"深沉的电影黑位"},{"i":"atom.film.subtle-gate-weave-feel","g":"atom","cid":"film","c":"摄影胶片语言","t":"片门抖动","x":"subtle gate-weave feel","k":["电影感","弱控制"],"s":"accent","d":"极轻的胶片机械感暗示"},{"i":"atom.film.clean-digital-cinema-look","g":"atom","cid":"film","c":"摄影胶片语言","t":"数字电影","x":"clean digital cinema look","s":"accent","d":"干净现代的数字电影感"},{"i":"atom.film.soft-cinematic-contrast","g":"atom","cid":"film","c":"摄影胶片语言","t":"电影式柔和对比","x":"soft cinematic contrast","k":["电影感","曝光","弱控制"],"s":"accent","d":"电影式柔和对比，不做硬调"},{"i":"atom.film.organic-cinematic-texture","g":"atom","cid":"film","c":"摄影胶片语言","t":"有机电影质感","x":"organic cinematic texture","k":["电影感","材质"],"s":"accent","d":"综合性的电影纹理和非数码质感"},{"i":"atom.detail.high-resolution-detail","g":"atom","cid":"detail","c":"细节与锐度","t":"高分辨率细节","x":"high-resolution detail","k":["锐度","强控制"],"s":"detail","d":"强调高分辨率级细节，但不写具体 8K/16K"},{"i":"atom.detail.fine-detail-retention","g":"atom","cid":"detail","c":"细节与锐度","t":"细节保留良好","x":"fine detail retention","k":["锐度"],"s":"detail","d":"细节保留良好，放大不糊"},{"i":"atom.detail.razor-sharp-subject","g":"atom","cid":"detail","c":"细节与锐度","t":"主体非常锐利","x":"razor-sharp subject","k":["锐度"],"s":"detail","d":"主体非常锐利，适合产品与微距"},{"i":"atom.detail.tack-sharp-focal-plane","g":"atom","cid":"detail","c":"细节与锐度","t":"焦平面锐利准确","x":"tack-sharp focal plane","k":["景深","锐度"],"s":"detail","d":"焦平面锐利准确，对焦点精准"},{"i":"atom.detail.natural-edge-sharpness","g":"atom","cid":"detail","c":"细节与锐度","t":"自然边缘锐度","x":"natural edge sharpness","k":["锐度","弱控制"],"s":"detail","d":"物体边缘清晰但不出现数码锐化的白边。与「edge-to-edge sharpness」的区别：这条是防过锐，不是要全画面锐利。","r":["atom.focus.edge-edge-sharpness"]},{"i":"atom.detail.clean-edge-definition","g":"atom","cid":"detail","c":"细节与锐度","t":"轮廓干净","x":"clean edge definition","s":"detail","d":"轮廓干净，没有白边与毛边"},{"i":"atom.detail.micro-contrast-natural-rendering","g":"atom","cid":"detail","c":"细节与锐度","t":"微对比提升","x":"micro-contrast with natural rendering","k":["曝光","弱控制"],"s":"detail","d":"但保持自然"},{"i":"atom.detail.intricate-fine-details","g":"atom","cid":"detail","c":"细节与锐度","t":"复杂细小细节","x":"intricate fine details","k":["锐度"],"s":"detail","d":"复杂细小的细节丰富"},{"i":"atom.detail.high-texture-fidelity","g":"atom","cid":"detail","c":"细节与锐度","t":"纹理还原度高","x":"high texture fidelity","k":["材质","锐度","强控制"],"s":"detail","d":"纹理还原度高，材质辨识清晰"},{"i":"atom.detail.clean-tonal-gradation","g":"atom","cid":"detail","c":"细节与锐度","t":"灰阶干净","x":"clean tonal gradation","k":["曝光","锐度"],"s":"detail","d":"色阶和灰阶过渡干净"},{"i":"atom.detail.smooth-gradients","g":"atom","cid":"detail","c":"细节与锐度","t":"平滑渐变","x":"smooth gradients","k":["锐度"],"s":"detail","d":"减少色带感"},{"i":"atom.detail.coherent-fine-details","g":"atom","cid":"detail","c":"细节与锐度","t":"细节彼此一致","x":"coherent fine details","k":["锐度"],"s":"detail","d":"不随机噪点化"},{"i":"atom.detail.consistent-material-response","g":"atom","cid":"detail","c":"细节与锐度","t":"材质响应一致","x":"consistent material response","k":["材质"],"s":"detail","d":"不同区域的材质响应保持一致"},{"i":"atom.detail.natural-local-contrast","g":"atom","cid":"detail","c":"细节与锐度","t":"局部反差自然","x":"natural local contrast","k":["曝光","弱控制"],"s":"detail","d":"局部反差自然，提升纹理可读性而不影响整体明暗。比「natural contrast」更局部。","r":["atom.exposure.natural-contrast"]},{"i":"atom.detail.crisp-but-not-oversharpened","g":"atom","cid":"detail","c":"细节与锐度","t":"清晰但不过度锐化","x":"crisp but not oversharpened","k":["锐度"],"s":"detail","d":"清晰但不过度锐化，万能收尾词"},{"i":"atom.detail.clean-image-separation","g":"atom","cid":"detail","c":"细节与锐度","t":"画面分离度","x":"clean image separation","s":"detail","d":"主体、背景、材质边界都清楚"},{"i":"atom.detail.high-visual-coherence","g":"atom","cid":"detail","c":"细节与锐度","t":"整体视觉一致性高","x":"high visual coherence","k":["强控制"],"s":"detail","d":"整体视觉一致性高，各部分像同一场景"},{"i":"atom.detail.cohesive-visual-language","g":"atom","cid":"detail","c":"细节与锐度","t":"一致视觉语言","x":"cohesive visual language","s":"detail","d":"所有元素共享一致的视觉语言，像出自同一场景"},{"i":"atom.weather.subtle-morning-mist","g":"atom","cid":"weather","c":"天气环境","t":"清晨薄雾","x":"subtle morning mist","k":["氛围","弱控制"],"s":"accent","d":"清晨薄雾，柔和且不遮挡主体"},{"i":"atom.weather.atmospheric-fog","g":"atom","cid":"weather","c":"天气环境","t":"轻雾","x":"light atmospheric fog","k":["光线","氛围"],"s":"accent","d":"不遮挡主体"},{"i":"atom.weather.dense-cinematic-fog","g":"atom","cid":"weather","c":"天气环境","t":"浓雾","x":"dense cinematic fog","k":["电影感","氛围"],"s":"accent","d":"强氛围"},{"i":"atom.weather.humid-atmosphere","g":"atom","cid":"weather","c":"天气环境","t":"潮湿空气","x":"humid atmosphere","s":"accent","d":"远处柔化"},{"i":"atom.weather.dry-clear-air","g":"atom","cid":"weather","c":"天气环境","t":"干燥清澈空气","x":"dry clear air","s":"accent","d":"远景锐利"},{"i":"atom.weather.post-rain-atmosphere","g":"atom","cid":"weather","c":"天气环境","t":"雨后氛围","x":"post-rain atmosphere","k":["氛围"],"s":"accent","d":"雨后的空气、反射和湿润表面，清新通透"},{"i":"atom.weather.wet-pavement-reflections","g":"atom","cid":"weather","c":"天气环境","t":"湿地面反射灯光","x":"wet pavement reflections","s":"accent","d":"湿地面反射灯光，夜景常用"},{"i":"atom.weather.fine-rain-streaks","g":"atom","cid":"weather","c":"天气环境","t":"细雨线条","x":"fine rain streaks","k":["氛围"],"s":"accent","d":"细雨形成的线条，密度可控"},{"i":"atom.weather.heavy-rain-controlled-visibility","g":"atom","cid":"weather","c":"天气环境","t":"暴雨但主体仍可辨","x":"heavy rain with controlled visibility","k":["氛围"],"s":"accent","d":"暴雨但主体仍可辨，需要明确控制能见度"},{"i":"atom.weather.soft-snowfall","g":"atom","cid":"weather","c":"天气环境","t":"柔和飘雪","x":"soft snowfall","k":["氛围","弱控制"],"s":"accent","d":"柔和飘雪，适合冬季与节日氛围"},{"i":"atom.weather.wind-blown-dust","g":"atom","cid":"weather","c":"天气环境","t":"风吹尘土","x":"wind-blown dust","k":["氛围"],"s":"accent","d":"风吹起的尘土，适合干燥与荒野场景"},{"i":"atom.weather.subtle-floating-dust-particles","g":"atom","cid":"weather","c":"天气环境","t":"少量漂浮尘粒","x":"subtle floating dust particles","k":["食品","氛围","弱控制"],"s":"accent","d":"少量漂浮尘粒，增强光束可见度"},{"i":"atom.weather.sea-spray-air","g":"atom","cid":"weather","c":"天气环境","t":"海浪飞沫","x":"sea spray in the air","k":["氛围"],"s":"accent","d":"海浪飞沫，适合海边与清新感"},{"i":"atom.weather.visible-breath-cold-air","g":"atom","cid":"weather","c":"天气环境","t":"呼气白雾","x":"visible breath in cold air","k":["氛围"],"s":"accent","d":"冷空气中的呼气白雾，暗示低温环境"},{"i":"atom.weather.heat-haze","g":"atom","cid":"weather","c":"天气环境","t":"热浪折射","x":"heat haze","k":["氛围"],"s":"accent","d":"热浪折射导致远景轻微扭曲"},{"i":"atom.weather.sunbeams-through-haze","g":"atom","cid":"weather","c":"天气环境","t":"薄雾光束","x":"sunbeams through haze","k":["氛围"],"s":"accent","d":"阳光穿过薄雾形成可见光束"},{"i":"negative.negative.overprocessed-oversharpened","g":"negative","cid":"negative","c":"负向约束","t":"避免过度后期和锐化","x":"overprocessed / oversharpened","k":["锐度"],"s":"accent","d":"过度后期和锐化，画面发假","n":1},{"i":"negative.negative.plastic-skin-waxy-skin","g":"negative","cid":"negative","c":"负向约束","t":"避免塑料、蜡像皮肤","x":"plastic skin / waxy skin","k":["人像"],"s":"accent","d":"塑料感或蜡像质感的皮肤","n":1},{"i":"negative.negative.airbrushed-skin","g":"negative","cid":"negative","c":"负向约束","t":"避免磨皮过度","x":"airbrushed skin","k":["人像"],"s":"accent","d":"磨皮过度，皮肤失去纹理","n":1},{"i":"negative.negative.blown-highlights","g":"negative","cid":"negative","c":"负向约束","t":"避免高光死白","x":"blown highlights","k":["光线","曝光","强控制"],"s":"accent","d":"高光死白，细节完全丢失","n":1},{"i":"negative.negative.crushed-blacks","g":"negative","cid":"negative","c":"负向约束","t":"避免暗部死黑","x":"crushed blacks","s":"accent","d":"暗部死黑，层次全部丢失","n":1},{"i":"negative.negative.flat","g":"negative","cid":"negative","c":"负向约束","t":"避免光线过平","x":"flat lighting","k":["光线"],"s":"accent","d":"光线过平，缺乏立体感","n":1},{"i":"negative.negative.muddy-shadows","g":"negative","cid":"negative","c":"负向约束","t":"避免暗部浑浊无层次","x":"muddy shadows","k":["光线"],"s":"accent","d":"暗部浑浊无层次，发灰发脏","n":1},{"i":"negative.negative.harsh-digital-sharpening","g":"negative","cid":"negative","c":"负向约束","t":"避免数码锐化边缘","x":"harsh digital sharpening","k":["锐度"],"s":"accent","d":"数码锐化过度，边缘出现白边","n":1},{"i":"negative.negative.excessive-hdr","g":"negative","cid":"negative","c":"负向约束","t":"避免夸张 HDR","x":"excessive HDR","k":["曝光"],"s":"accent","d":"HDR 过度，观感不自然","n":1},{"i":"negative.negative.oversaturated-colors","g":"negative","cid":"negative","c":"负向约束","t":"避免过饱和","x":"oversaturated colors","k":["色彩"],"s":"accent","d":"颜色过饱和，显得廉价","n":1},{"i":"negative.negative.color-banding","g":"negative","cid":"negative","c":"负向约束","t":"避免天空/渐变出现色带","x":"color banding","k":["色彩"],"s":"accent","d":"天空或渐变区域出现色带断层","n":1},{"i":"negative.negative.unnatural-skin-tone","g":"negative","cid":"negative","c":"负向约束","t":"避免肤色不自然","x":"unnatural skin tone","k":["人像","色彩","弱控制"],"s":"accent","d":"肤色不自然，偏色或发灰","n":1},{"i":"negative.negative.repetitive-texture-patterns","g":"negative","cid":"negative","c":"负向约束","t":"避免 AI 纹理重复","x":"repetitive texture patterns","k":["材质"],"s":"accent","d":"AI 常见的纹理重复平铺","n":1},{"i":"negative.negative.perfectly-smooth-surfaces","g":"negative","cid":"negative","c":"负向约束","t":"避免所有表面过分平滑","x":"perfectly smooth surfaces","s":"accent","d":"所有表面过分平滑，缺乏真实纹理","n":1},{"i":"negative.negative.floating-objects","g":"negative","cid":"negative","c":"负向约束","t":"避免物体无接触漂浮","x":"floating objects","k":["食品"],"s":"accent","d":"物体缺少接触阴影，像悬浮在空中","n":1},{"i":"negative.negative.inconsistent-shadows","g":"negative","cid":"negative","c":"负向约束","t":"避免阴影方向矛盾","x":"inconsistent shadows","k":["光线"],"s":"accent","d":"阴影方向互相矛盾，光源不一致","n":1},{"i":"negative.negative.inconsistent-reflections","g":"negative","cid":"negative","c":"负向约束","t":"避免镜面/玻璃反射逻辑错误","x":"inconsistent reflections","s":"accent","d":"镜面或玻璃的反射逻辑错误，不符合场景","n":1},{"i":"negative.negative.warped-geometry","g":"negative","cid":"negative","c":"负向约束","t":"避免几何形体扭曲","x":"warped geometry","s":"accent","d":"几何形体扭曲，结构失真","n":1},{"i":"negative.negative.distorted-hands-extra-fingers","g":"negative","cid":"negative","c":"负向约束","t":"避免手部畸形、多指","x":"distorted hands / extra fingers","s":"accent","d":"手部畸形、多指或少指","n":1},{"i":"negative.negative.asymmetrical-eyes","g":"negative","cid":"negative","c":"负向约束","t":"避免异常眼睛不对称","x":"asymmetrical eyes","s":"accent","d":"双眼异常不对称，不是自然的不对称","n":1},{"i":"negative.negative.duplicate-objects","g":"negative","cid":"negative","c":"负向约束","t":"避免重复主体","x":"duplicate objects","s":"accent","d":"同一主体被重复生成","n":1},{"i":"negative.negative.text-artifacts-gibberish-text","g":"negative","cid":"negative","c":"负向约束","t":"避免乱码文字","x":"text artifacts / gibberish text","s":"accent","d":"出现乱码文字或伪文字","n":1},{"i":"negative.negative.halo-edges","g":"negative","cid":"negative","c":"负向约束","t":"避免抠图式白边/锐化光晕","x":"halo edges","s":"accent","d":"抠图式白边或锐化产生的光晕边","n":1},{"i":"negative.negative.fake-bokeh","g":"negative","cid":"negative","c":"负向约束","t":"避免后期涂抹式虚化","x":"fake bokeh","k":["景深"],"s":"accent","d":"后期涂抹式虚化，不像光学成像","n":1},{"i":"negative.negative.cgi-plastic-look","g":"negative","cid":"negative","c":"负向约束","t":"避免廉价 CG 塑料感","x":"CGI plastic look","s":"accent","d":"廉价 CG 的塑料感","n":1},{"i":"preset.quality-tail.natural-spatial-depth-realistic","g":"preset","cid":"quality-tail","c":"画质尾缀","t":"轻量档","x":"natural spatial depth,realistic surface textures,balanced exposure,controlled highlights,rich shadow detail,subtle natural imperfections,crisp but not oversharpened","k":["画质","轻量","通用"],"s":"accent","d":"6 个词的最小有效集，只修质感不过度干预画面。适合批量预览和速度优先的场景。","w":"批量测图、快速预览、对生成速度要求高时","e":"桂花糕礼盒放在亚麻布上, natural spatial depth, realistic surface textures, balanced exposure, controlled highlights, rich shadow detail, subtle natural imperfections, crisp but not oversharpened"},{"i":"preset.quality-tail.natural-spatial-depth-layered","g":"preset","cid":"quality-tail","c":"画质尾缀","t":"标准档","x":"natural spatial depth,layered foreground, midground and background,realistic surface textures, fine micro-details,physically plausible materials, subtle natural imperfections,balanced exposure, controlled highlights, rich shadow detail,smooth highlight roll-off, natural shadow transitions,realistic indirect lighting, soft contact shadows,rich but controlled colors, subtle color transitions,natural atmospheric perspective,natural edge sharpness, crisp but not oversharpened,cohesive visual language","k":["画质","标准","通用","推荐"],"s":"accent","d":"最推荐的默认档。覆盖空间、材质、曝光、色彩、锐度五个维度，画质提升明显且不出怪味。","w":"日常出图默认选择，绝大多数场景都用这条","e":"刚出炉的黄油曲奇堆在木托盘上, natural spatial depth, layered foreground midground and background, realistic surface textures, fine micro-details, physically plausible materials, subtle natural imperfections, balanced exposure, controlled highlights, rich shadow detail, smooth highlight roll-off, natural shadow transitions, realistic indirect lighting, soft contact shadows, rich but controlled colors, subtle color transitions, natural atmospheric perspective, natural edge sharpness, crisp but not oversharpened, cohesive visual language","r":["preset.quality-tail.layered-foreground-midground-background"]},{"i":"preset.quality-tail.layered-foreground-midground-background","g":"preset","cid":"quality-tail","c":"画质尾缀","t":"完整档","x":"layered foreground, midground and background,strong but natural depth separation,realistic surface textures, fine micro-textures,physically plausible materials, non-uniform texture variation,subtle natural imperfections,balanced exposure, wide tonal latitude,controlled highlights, well-preserved highlight detail,rich shadow detail, gentle shadow roll-off,smooth highlight roll-off,soft light falloff, realistic indirect lighting,soft contact shadows, controlled specular highlights,rich but controlled colors, clean color separation,subtle color transitions, natural tonal range,natural atmospheric perspective, subtle atmospheric haze,natural optical rendering, natural focus falloff,fine detail retention, crisp but not oversharpened,cohesive visual language","k":["画质","完整","商业","交付"],"s":"accent","d":"满配版本，额外加入色彩分离、空气透视、光学渲染与视觉一致性控制。词量大，生成略慢。","w":"商业交付、复杂场景、需要放大看细节或用于印刷时","e":"黑森林蛋糕切面特写, layered foreground midground and background, strong but natural depth separation, realistic surface textures, fine micro-textures, physically plausible materials, non-uniform texture variation, subtle natural imperfections, balanced exposure, wide tonal latitude, controlled highlights, well-preserved highlight detail, rich shadow detail, gentle shadow roll-off, smooth highlight roll-off, soft light falloff, realistic indirect lighting, soft contact shadows, controlled specular highlights, rich but controlled colors, clean color separation, subtle color transitions, natural tonal range, natural atmospheric perspective, subtle atmospheric haze, natural optical rendering, natural focus falloff, fine detail retention, crisp but not oversharpened, cohesive visual language","r":["preset.quality-tail.natural-spatial-depth-layered"]},{"i":"preset.style-tail.cinematic-35mm-layered-composition","g":"preset","cid":"style-tail","c":"风格尾缀","t":"现代电影标准","x":"cinematic 35mm lens, layered composition, shallow depth of field, motivated lighting, subtle rim light, controlled highlights, rich shadow detail, smooth highlight roll-off, subtle atmospheric haze, cinematic color grading, organic cinematic texture","k":["电影感","景深","镜头","光线"],"s":"core","w":"人物或叙事场景，想要「电影截图」气质时","e":"深夜便利店门口等人的年轻男人, cinematic 35mm lens, layered composition, shallow depth of field, motivated lighting, subtle rim light, controlled highlights, rich shadow detail, smooth highlight roll-off, subtle atmospheric haze, cinematic color grading, organic cinematic texture"},{"i":"preset.style-tail.85mm-portrait-long-compression","g":"preset","cid":"style-tail","c":"风格尾缀","t":"电影长焦人物","x":"85mm portrait lens, long-lens compression, shallow depth of field, creamy bokeh, soft directional key light, subtle rim light, accurate skin tones, smooth highlight roll-off, muted cinematic palette, subtle natural film grain","k":["人像","食品","电影感","景深"],"s":"core","w":"单人肖像，需要背景压缩和柔和虚化时","e":"靠窗坐着的女人侧脸看向窗外, 85mm portrait lens, long-lens compression, shallow depth of field, creamy bokeh, soft directional key light, subtle rim light, accurate skin tones, smooth highlight roll-off, muted cinematic palette, subtle natural film grain"},{"i":"preset.style-tail.anamorphic-look-cinematic-backlighting","g":"preset","cid":"style-tail","c":"风格尾缀","t":"宽银幕夜景","x":"anamorphic lens look, cinematic backlighting, practical lighting, wet pavement reflections, controlled lens flare, deep filmic blacks, rich shadow detail, subtle halation, atmospheric haze, feature-film cinematography","k":["电影感","镜头","光线","曝光"],"s":"core","w":"夜间城市、霓虹、赛博感场景","e":"雨夜街头霓虹招牌下的独行者, anamorphic lens look, cinematic backlighting, practical lighting, wet pavement reflections, controlled lens flare, deep filmic blacks, rich shadow detail, subtle halation, atmospheric haze, feature-film cinematography"},{"i":"preset.style-tail.35mm-natural-perspective-documentary","g":"preset","cid":"style-tail","c":"风格尾缀","t":"自然主义电影","x":"35mm natural perspective, documentary-style framing, motivated natural light, subtle bounce lighting, natural contrast, true-to-life colors, natural skin texture, subtle imperfections, gentle optical softness","k":["人像","镜头","光线","曝光"],"s":"core","w":"追求自然真实、不想有摆拍感时","e":"清晨厨房里准备早餐的老人, 35mm natural perspective, documentary-style framing, motivated natural light, subtle bounce lighting, natural contrast, true-to-life colors, natural skin texture, subtle imperfections, gentle optical softness"},{"i":"preset.style-tail.low-key-exposure-dramatic","g":"preset","cid":"style-tail","c":"风格尾缀","t":"黑色电影 / Low-key","x":"low-key exposure, dramatic side lighting, negative fill, rim lighting, deep blacks with detail, controlled specular highlights, muted palette, subtle haze, cinematic still","k":["电影感","光线","曝光","色彩"],"s":"core","w":"悬疑、情绪化、强明暗对比的画面","e":"昏暗房间里只被一盏台灯照亮的侧脸, low-key exposure, dramatic side lighting, negative fill, rim lighting, deep blacks with detail, controlled specular highlights, muted palette, subtle haze, cinematic still"},{"i":"preset.style-tail.50mm-gentle-optical-softness","g":"preset","cid":"style-tail","c":"风格尾缀","t":"梦幻柔和电影","x":"50mm lens, gentle optical softness, shallow depth of field, soft backlighting, soft highlight bloom, luminous midtones, pastel filmic tones, subtle halation, fine film grain","k":["食品","电影感","景深","镜头"],"s":"core","w":"柔美、梦幻、母婴或甜品调性","e":"逆光中的纱帘与一束满天星, 50mm lens, gentle optical softness, shallow depth of field, soft backlighting, soft highlight bloom, luminous midtones, pastel filmic tones, subtle halation, fine film grain"},{"i":"preset.style-tail.24mm-wide-angle-wide","g":"preset","cid":"style-tail","c":"风格尾缀","t":"史诗大场景","x":"24mm wide-angle lens, wide establishing shot, deep depth of field, layered foreground midground and background, atmospheric perspective, volumetric depth, controlled highlights, cinematic scale, feature-film cinematography","k":["电影感","景深","镜头","光线"],"s":"core","w":"大场景、需要气势和规模感时","e":"雪山脚下的孤身旅人, 24mm wide-angle lens, wide establishing shot, deep depth of field, layered foreground midground and background, atmospheric perspective, volumetric depth, controlled highlights, cinematic scale, feature-film cinematography"},{"i":"preset.style-tail.85mm-portrait-shallow-depth","g":"preset","cid":"style-tail","c":"风格尾缀","t":"自然写实人像","x":"85mm portrait lens, shallow depth of field, soft natural light, subtle rim light, natural skin texture, visible pores, subtle skin imperfections, natural facial asymmetry, individual hair strands, fine flyaway hairs, natural catchlights, accurate skin tones, crisp but not oversharpened","k":["人像","景深","镜头","光线"],"s":"core","w":"自然写实的人像，不要电影化调色时","e":"户外树荫下的年轻女性半身像, 85mm portrait lens, shallow depth of field, soft natural light, subtle rim light, natural skin texture, visible pores, subtle skin imperfections, natural facial asymmetry, individual hair strands, fine flyaway hairs, natural catchlights, accurate skin tones, crisp but not oversharpened"},{"i":"preset.style-tail.100mm-macro-portrait-look","g":"preset","cid":"style-tail","c":"风格尾缀","t":"高级美妆","x":"100mm macro portrait look, beauty dish lighting, soft fill light, controlled specular highlights, fine facial texture, realistic lip texture, natural eye moisture, realistic iris detail, precise color reproduction, clean commercial color grading","k":["人像","商业","镜头","光线"],"s":"core","w":"美妆、护肤、面部特写类商业图","e":"面部特写展示底妆质感, 100mm macro portrait look, beauty dish lighting, soft fill light, controlled specular highlights, fine facial texture, realistic lip texture, natural eye moisture, realistic iris detail, precise color reproduction, clean commercial color grading"},{"i":"preset.style-tail.65mm-editorial-composition-controlled","g":"preset","cid":"style-tail","c":"风格尾缀","t":"时尚杂志","x":"65mm lens, editorial composition, controlled studio lighting, negative fill, clean silhouette separation, natural fabric tension, visible fabric weave, luxury editorial color grading, natural edge sharpness","k":["商业","镜头","光线","色彩"],"s":"core","w":"服装、时尚、杂志大片调性","e":"穿米色风衣的模特靠在水泥墙前, 65mm lens, editorial composition, controlled studio lighting, negative fill, clean silhouette separation, natural fabric tension, visible fabric weave, luxury editorial color grading, natural edge sharpness"},{"i":"preset.style-tail.50mm-natural-perspective-soft","g":"preset","cid":"style-tail","c":"风格尾缀","t":"户外生活方式","x":"50mm natural perspective, soft backlighting, gentle bounce light, natural posture, realistic garment draping, subtle fabric wrinkles, true-to-life colors, subtle atmospheric perspective, documentary photography","k":["镜头","光线","色彩","材质"],"s":"core","w":"生活方式、户外、亲子类自然场景","e":"草地上野餐的一家人, 50mm natural perspective, soft backlighting, gentle bounce light, natural posture, realistic garment draping, subtle fabric wrinkles, true-to-life colors, subtle atmospheric perspective, documentary photography"},{"i":"preset.style-tail.35mm-eye-level-camera","g":"preset","cid":"style-tail","c":"风格尾缀","t":"街头电影人像","x":"35mm lens, eye-level camera, foreground framing, shallow depth of field, practical city lighting, wet pavement reflections, rich shadow detail, muted cinematic palette, subtle film grain","k":["食品","电影感","景深","镜头"],"s":"core","w":"街头、城市、纪实人像","e":"下班人流中的 street style 青年, 35mm lens, eye-level camera, foreground framing, shallow depth of field, practical city lighting, wet pavement reflections, rich shadow detail, muted cinematic palette, subtle film grain"},{"i":"preset.style-tail.commercial-photography-clean-product","g":"preset","cid":"style-tail","c":"风格尾缀","t":"通用商业产品","x":"commercial photography, clean product silhouette, precise material definition, large softbox lighting, controlled specular highlights, clean reflections, soft contact shadow, balanced exposure, neutral white balance, clean commercial color grading, fine detail retention","k":["商业","光线","曝光","色彩"],"s":"core","w":"通用商品图，各类产品都能用","e":"不锈钢保温杯立在灰色渐变背景前, commercial photography, clean product silhouette, precise material definition, large softbox lighting, controlled specular highlights, clean reflections, soft contact shadow, balanced exposure, neutral white balance, clean commercial color grading, fine detail retention"},{"i":"preset.style-tail.100mm-macro-luxury-product","g":"preset","cid":"style-tail","c":"风格尾缀","t":"奢侈品香水","x":"100mm macro lens, luxury product photography, physically plausible glass, clean glass refraction, controlled studio reflections, subtle caustic light patterns, deep blacks with detail, luminous highlights, premium advertising aesthetic","k":["商业","镜头","光线","曝光"],"s":"core","w":"香水、化妆品、玻璃瓶身类奢侈品","e":"黑色大理石台面上的透明香水瓶, 100mm macro lens, luxury product photography, physically plausible glass, clean glass refraction, controlled studio reflections, subtle caustic light patterns, deep blacks with detail, luminous highlights, premium advertising aesthetic"},{"i":"preset.style-tail.100mm-macro-selective-focus","g":"preset","cid":"style-tail","c":"风格尾缀","t":"珠宝 / 腕表","x":"100mm macro lens, selective focus, facet-level gemstone detail, micro-engraving detail, polished metal reflections, controlled specular highlights, accurate edge highlights, deep tonal range, luxury editorial color grading","k":["商业","景深","镜头","光线"],"s":"core","w":"珠宝、腕表、金属小件高反光产品","e":"丝绒盒中的钻石戒指, 100mm macro lens, selective focus, facet-level gemstone detail, micro-engraving detail, polished metal reflections, controlled specular highlights, accurate edge highlights, deep tonal range, luxury editorial color grading"},{"i":"preset.style-tail.24mm-low-angle-strong","g":"preset","cid":"style-tail","c":"风格尾缀","t":"汽车广告","x":"24mm low-angle shot, strong dynamic composition, paint clear-coat reflections, polished chrome reflections, highly controlled studio reflections, soft stripbox edge highlights, realistic tire texture, controlled highlights, premium advertising aesthetic","k":["商业","食品","镜头","光线"],"s":"core","w":"汽车、大型工业产品、需要力量感时","e":"公路弯道上的跑车, 24mm low-angle shot, strong dynamic composition, paint clear-coat reflections, polished chrome reflections, highly controlled studio reflections, soft stripbox edge highlights, realistic tire texture, controlled highlights, premium advertising aesthetic"},{"i":"preset.style-tail.50mm-100mm-macro-soft","g":"preset","cid":"style-tail","c":"风格尾缀","t":"美食摄影","x":"50mm or 100mm macro lens, soft side lighting, gentle bounce fill, realistic food texture, subtle steam, natural moisture and gloss, controlled highlights, rich but natural colors, shallow depth of field, editorial food photography","k":["食品","景深","镜头","光线"],"s":"core","w":"美食、餐饮、烘焙类出图","e":"刚出炉的黄油曲奇堆在木托盘上, 50mm or 100mm macro lens, soft side lighting, gentle bounce fill, realistic food texture, subtle steam, natural moisture and gloss, controlled highlights, rich but natural colors, shallow depth of field, editorial food photography"},{"i":"preset.style-tail.50mm-natural-perspective-catalog","g":"preset","cid":"style-tail","c":"风格尾缀","t":"电商白底","x":"50mm natural perspective, catalog-clean rendering, large diffused softbox lighting, clean product silhouette, soft contact shadow, neutral white balance, precise material definition, clean edge definition, no dramatic atmosphere","k":["商业","镜头","光线","色彩"],"s":"core","w":"电商白底主图、详情页规格图","e":"独立包装的蛋黄酥，白色背景, 50mm natural perspective, catalog-clean rendering, large diffused softbox lighting, clean product silhouette, soft contact shadow, neutral white balance, precise material definition, clean edge definition, no dramatic atmosphere"},{"i":"preset.style-tail.24mm-architectural-wide-angle","g":"preset","cid":"style-tail","c":"风格尾缀","t":"建筑外观","x":"24mm architectural wide-angle lens, corrected vertical lines, deep depth of field, clean geometric edges, natural daylight, balanced exposure, controlled highlights, realistic glass reflections, physically plausible materials, atmospheric perspective","k":["景深","镜头","光线","曝光"],"s":"core","w":"建筑外观、楼盘、空间展示","e":"玻璃幕墙写字楼外观, 24mm architectural wide-angle lens, corrected vertical lines, deep depth of field, clean geometric edges, natural daylight, balanced exposure, controlled highlights, realistic glass reflections, physically plausible materials, atmospheric perspective"},{"i":"preset.style-tail.24mm-wide-angle-natural","g":"preset","cid":"style-tail","c":"风格尾缀","t":"高端室内","x":"24mm wide-angle lens, natural perspective, layered composition, soft window light, realistic indirect lighting, global illumination, soft contact shadows, accurate material textures, neutral white balance, balanced tonal range","k":["镜头","光线","曝光","色彩"],"s":"core","w":"室内设计、家居、样板间","e":"现代极简客厅, 24mm wide-angle lens, natural perspective, layered composition, soft window light, realistic indirect lighting, global illumination, soft contact shadows, accurate material textures, neutral white balance, balanced tonal range"},{"i":"preset.style-tail.24mm-blue-hour-warm","g":"preset","cid":"style-tail","c":"风格尾缀","t":"黄昏建筑","x":"24mm lens, blue hour lighting, warm practical interior lights, controlled highlights, deep shadows with detail, realistic glass reflections, subtle atmospheric haze, luxury architectural photography","k":["商业","镜头","光线","曝光"],"s":"core","w":"建筑夜景、黄昏氛围的空间图","e":"蓝调时刻的别墅外立面, 24mm lens, blue hour lighting, warm practical interior lights, controlled highlights, deep shadows with detail, realistic glass reflections, subtle atmospheric haze, luxury architectural photography"},{"i":"preset.style-tail.wide-establishing-deep-depth","g":"preset","cid":"style-tail","c":"风格尾缀","t":"自然风景","x":"wide establishing shot, deep depth of field, layered foreground midground and background, atmospheric perspective, natural daylight, controlled highlights, rich shadow detail, true-to-life colors, fine texture retention","k":["景深","镜头","光线","曝光"],"s":"core","w":"自然风光、旅行、户外大景","e":"湖畔晨雾中的小木屋, wide establishing shot, deep depth of field, layered foreground midground and background, atmospheric perspective, natural daylight, controlled highlights, rich shadow detail, true-to-life colors, fine texture retention"},{"i":"preset.style-tail.24mm-wide-angle-dramatic","g":"preset","cid":"style-tail","c":"风格尾缀","t":"史诗山景","x":"24mm wide-angle lens, dramatic scale, foreground anchor, layered mountain depth, distant background softened by atmosphere, volumetric sunlight, wide tonal latitude, cinematic color grading","k":["电影感","镜头","光线","曝光"],"s":"core","w":"山川、史诗感风景","e":"日照金山的连绵雪峰, 24mm wide-angle lens, dramatic scale, foreground anchor, layered mountain depth, distant background softened by atmosphere, volumetric sunlight, wide tonal latitude, cinematic color grading"},{"i":"preset.style-tail.35mm-layered-trees-dappled","g":"preset","cid":"style-tail","c":"风格尾缀","t":"森林空气感","x":"35mm lens, layered trees, dappled sunlight, subtle morning mist, volumetric light rays, natural atmospheric perspective, organic irregularities, realistic bark and foliage textures","k":["镜头","光线","材质","氛围"],"s":"core","w":"森林、林间、空气感强烈的场景","e":"晨光穿过树林的小径, 35mm lens, layered trees, dappled sunlight, subtle morning mist, volumetric light rays, natural atmospheric perspective, organic irregularities, realistic bark and foliage textures"},{"i":"recipe.recipe.recipe-01","g":"recipe","cid":"recipe","c":"组合配方","t":"通用模板","x":"[主体], [环境], [动作/状态],[景别], [机位], [焦段/镜头],[构图], [景深/焦点],[主光], [辅光], [轮廓光/环境光],[曝光与动态范围],[空间层次/空气感],[材质/微观细节],[色彩/白平衡/调色],[真实不完美],[摄影/电影质感], [最终画质控制]","s":"core","w":"不确定怎么组织提示词时的起手骨架","e":"一位穿米色风衣的女性, 秋日午后公园, 缓慢行走, medium shot, eye-level shot, 50mm lens, rule of thirds composition, shallow depth of field, soft window light, subtle fill light, subtle rim light, balanced exposure, natural tonal range, natural spatial depth, realistic surface textures, accurate skin tones, subtle natural imperfections, editorial photography, crisp but not oversharpened"},{"i":"recipe.recipe.recipe-02","g":"recipe","cid":"recipe","c":"组合配方","t":"真人模板","x":"[人物描述], [服装], [动作], [场景],medium close-up, 85mm portrait lens, shallow depth of field,soft directional key light, subtle rim light,natural skin texture, visible pores, subtle skin imperfections,individual hair strands, fine flyaway hairs, natural catchlights,realistic garment draping, subtle fabric wrinkles,balanced exposure, smooth highlight roll-off, rich shadow detail,accurate skin tones, crisp but not oversharpened","k":["人像","景深","镜头","光线"],"s":"core","w":"拍人物时的完整骨架","e":"二十多岁的亚洲女性，黑色长发, 米色针织衫, 靠在窗边看书, 洒满阳光的客厅, medium close-up, 85mm portrait lens, shallow depth of field, soft directional key light, subtle rim light, natural skin texture, visible pores, subtle skin imperfections, individual hair strands, fine flyaway hairs, natural catchlights, realistic garment draping, subtle fabric wrinkles, balanced exposure, smooth highlight roll-off, rich shadow detail, accurate skin tones, crisp but not oversharpened"},{"i":"recipe.recipe.recipe-03","g":"recipe","cid":"recipe","c":"组合配方","t":"产品模板","x":"[产品主体], [摆放方式], [背景/台面],50mm or 100mm macro lens, clean composition,large softbox lighting, controlled rim highlights,precise material definition, realistic surface response,clean reflections, controlled specular highlights,soft contact shadow, subtle ambient occlusion,balanced exposure, neutral white balance,clean commercial color grading, fine detail retention","k":["商业","镜头","光线","曝光"],"s":"core","w":"拍产品时的完整骨架","e":"手工桃酥, 斜放在原木砧板上, 浅灰亚麻布背景, 50mm or 100mm macro lens, clean composition, large softbox lighting, controlled rim highlights, precise material definition, realistic surface response, clean reflections, controlled specular highlights, soft contact shadow, subtle ambient occlusion, balanced exposure, neutral white balance, clean commercial color grading, fine detail retention"},{"i":"recipe.recipe.recipe-04","g":"recipe","cid":"recipe","c":"组合配方","t":"电影场景模板","x":"[人物/事件], [地点], [时间], [天气],wide or medium shot, cinematic 35mm lens,layered composition, foreground framing,shallow to moderate depth of field,motivated lighting, cinematic backlighting, subtle rim light,rich shadow detail, controlled highlights, smooth highlight roll-off,subtle atmospheric haze, natural optical rendering,muted cinematic palette, subtle film grain,feature-film cinematography","k":["食品","电影感","景深","镜头"],"s":"core","w":"拍电影感场景时的完整骨架","e":"一个男人在雨中奔跑, 老城区巷口, 深夜, 小雨, wide or medium shot, cinematic 35mm lens, layered composition, foreground framing, shallow to moderate depth of field, motivated lighting, cinematic backlighting, subtle rim light, rich shadow detail, controlled highlights, smooth highlight roll-off, subtle atmospheric haze, natural optical rendering, muted cinematic palette, subtle film grain, feature-film cinematography"},{"i":"recipe.recipe.recipe-05","g":"recipe","cid":"recipe","c":"组合配方","t":"电影街头人物","x":"年轻女性在雨夜东京街头行走, medium full shot + 35mm lens + foreground framing, practical neon lighting + subtle rim light, wet pavement reflections + subtle atmospheric haze, natural skin texture + realistic fabric texture, rich shadow detail + controlled highlights + muted cinematic palette","k":["人像","电影感","镜头","光线"],"s":"core","w":"参考：城市夜景人像的完整写法","e":"年轻女性在雨夜东京街头行走, medium full shot + 35mm lens + foreground framing, practical neon lighting + subtle rim light, wet pavement reflections + subtle atmospheric haze, natural skin texture + realistic fabric texture, rich shadow detail + controlled highlights + muted cinematic palette"},{"i":"recipe.recipe.recipe-06","g":"recipe","cid":"recipe","c":"组合配方","t":"奢侈品香水","x":"黑色大理石台面上的透明香水瓶, close-up + 100mm macro lens + centered composition, large softbox + stripbox rim light, dark studio background + subtle haze, physically plausible glass + clean refraction + fine engraving, controlled specular highlights + deep blacks with detail + luxury grading","k":["商业","镜头","光线","曝光"],"s":"core","w":"参考：高反光奢侈品产品的完整写法","e":"黑色大理石台面上的透明香水瓶, close-up + 100mm macro lens + centered composition, large softbox + stripbox rim light, dark studio background + subtle haze, physically plausible glass + clean refraction + fine engraving, controlled specular highlights + deep blacks with detail + luxury grading"},{"i":"recipe.recipe.recipe-07","g":"recipe","cid":"recipe","c":"组合配方","t":"高端室内","x":"现代极简客厅, wide shot + 24mm lens + symmetrical composition, soft window light + realistic indirect lighting, layered furniture depth, wood grain + fabric weave + stone pores, balanced exposure + neutral white balance + natural atmospheric perspective","k":["食品","镜头","光线","曝光"],"s":"core","w":"参考：室内空间的完整写法","e":"现代极简客厅, wide shot + 24mm lens + symmetrical composition, soft window light + realistic indirect lighting, layered furniture depth, wood grain + fabric weave + stone pores, balanced exposure + neutral white balance + natural atmospheric perspective"},{"i":"recipe.recipe.recipe-08","g":"recipe","cid":"recipe","c":"组合配方","t":"自然肖像","x":"窗边坐着的人物, medium close-up + 85mm lens, soft window light + subtle bounce fill, shallow DOF + soft background falloff, skin pores + flyaway hairs + garment folds, accurate skin tones + smooth highlight roll-off","k":["人像","镜头","光线","曝光"],"s":"core","w":"参考：自然光人像的完整写法","e":"窗边坐着的人物, medium close-up + 85mm lens, soft window light + subtle bounce fill, shallow DOF + soft background falloff, skin pores + flyaway hairs + garment folds, accurate skin tones + smooth highlight roll-off"},{"i":"recipe.recipe.recipe-09","g":"recipe","cid":"recipe","c":"组合配方","t":"汽车广告","x":"公路弯道上的跑车, low-angle wide shot + 24mm lens + diagonal composition, golden hour side/backlight, road dust + atmospheric perspective, clear-coat reflections + tire texture + chrome detail, controlled highlights + rich shadows + cinematic color grade","k":["商业","食品","电影感","镜头"],"s":"core","w":"参考：汽车/大型产品的完整写法","e":"公路弯道上的跑车, low-angle wide shot + 24mm lens + diagonal composition, golden hour side/backlight, road dust + atmospheric perspective, clear-coat reflections + tire texture + chrome detail, controlled highlights + rich shadows + cinematic color grade"},{"i":"recipe.recipe.35mm-motivated-smooth-highlight","g":"recipe","cid":"recipe","c":"组合配方","t":"想要电影感","x":"35mm lens / motivated lighting / smooth highlight roll-off / subtle atmospheric haze / organic cinematic texture","k":["电影感","镜头","光线","曝光"],"s":"core","w":"速查：想要电影感该加哪些词","e":"（任意主体）+ 35mm lens / motivated lighting / smooth highlight roll-off / subtle atmospheric haze / organic cinematic texture"},{"i":"recipe.recipe.precise-material-definition-controlled","g":"recipe","cid":"recipe","c":"组合配方","t":"想要高级商业感","x":"precise material definition / controlled studio reflections / clean commercial grading / premium advertising aesthetic","k":["商业","色彩","材质","锐度"],"s":"core","w":"速查：想要高级商业感该加哪些词","e":"（任意主体）+ precise material definition / controlled studio reflections / clean commercial grading / premium advertising aesthetic"},{"i":"recipe.recipe.natural-atmospheric-perspective-subtle","g":"recipe","cid":"recipe","c":"组合配方","t":"想要空间空气感","x":"natural atmospheric perspective / subtle atmospheric haze / environmental diffusion","k":["镜头","氛围","弱控制"],"s":"core","w":"速查：想要空间空气感该加哪些词","e":"（任意主体）+ natural atmospheric perspective / subtle atmospheric haze / environmental diffusion"},{"i":"recipe.recipe.practical-controlled-highlights-rich","g":"recipe","cid":"recipe","c":"组合配方","t":"想要夜景层次","x":"practical lighting / controlled highlights / rich shadow detail / wet reflections / subtle haze","k":["光线","曝光","氛围","锐度"],"s":"core","w":"速查：想要夜景层次该加哪些词","e":"（任意主体）+ practical lighting / controlled highlights / rich shadow detail / wet reflections / subtle haze"},{"i":"recipe.recipe.corrected-vertical-lines-deep","g":"recipe","cid":"recipe","c":"组合配方","t":"想要建筑更真实","x":"corrected vertical lines / deep depth of field / realistic indirect lighting / precise geometric edges / physically plausible materials","k":["景深","光线","材质","强控制"],"s":"core","w":"速查：想让建筑更真实该加哪些词","e":"（任意主体）+ corrected vertical lines / deep depth of field / realistic indirect lighting / precise geometric edges / physically plausible materials"},{"i":"recipe.recipe.soft-contact-shadow-subtle","g":"recipe","cid":"recipe","c":"组合配方","t":"想要产品不漂浮","x":"soft contact shadow / subtle ambient occlusion / realistic reflection falloff","k":["光线","弱控制"],"s":"core","w":"速查：解决产品漂浮感该加哪些词","e":"（任意主体）+ soft contact shadow / subtle ambient occlusion / realistic reflection falloff"},{"i":"recipe.recipe.recipe-16","g":"recipe","cid":"recipe","c":"组合配方","t":"想要时尚大片","x":"65–135mm lens / editorial composition / negative fill / clean silhouette separation / luxury editorial grading","k":["商业","镜头","光线","色彩"],"s":"core","w":"速查：想要时尚大片该加哪些词","e":"（任意主体）+ 65–135mm lens / editorial composition / negative fill / clean silhouette separation / luxury editorial grading"},{"i":"recipe.recipe.deep-depth-field-layered","g":"recipe","cid":"recipe","c":"组合配方","t":"想要自然风景","x":"deep depth of field / layered depth / atmospheric perspective / true-to-life colors / fine texture retention","k":["景深","镜头","色彩","材质"],"s":"core","w":"速查：想要自然风景该加哪些词","e":"（任意主体）+ deep depth of field / layered depth / atmospheric perspective / true-to-life colors / fine texture retention"},{"i":"biz.biz-image.biz-image-01","g":"biz","cid":"biz-image","c":"电商配图","t":"产品主图（浅色背景）","x":"{产品}产品主图，浅米色干净背景，自然柔光，45度俯拍，突出{卖点}，质感清晰，电商主图风格，高清，无文字无水印","k":["主图","浅色背景"],"s":"core","d":"浅米色背景的产品主图，45 度俯拍","w":"需要带场景感的主图，比纯白底更柔和","e":"蛋黄酥产品主图，浅米色干净背景，自然柔光，45度俯拍，突出起酥层次，质感清晰，电商主图风格，高清，无文字无水印"},{"i":"biz.biz-image.biz-image-02","g":"biz","cid":"biz-image","c":"电商配图","t":"下午茶场景图","x":"{产品}下午茶场景，搭配咖啡或茶，原木桌面，暖色调，浅景深，美食摄影，温馨氛围，高清","k":["场景图","下午茶"],"s":"core","d":"搭配饮品的下午茶场景，暖色调浅景深","w":"营造生活方式氛围，适合详情页首屏","e":"桂花糕下午茶场景，搭配一壶热茶，原木桌面，暖色调，浅景深，美食摄影，温馨氛围，高清"},{"i":"biz.biz-image.biz-image-03","g":"biz","cid":"biz-image","c":"电商配图","t":"礼盒包装图","x":"{产品}精美礼盒包装，{节日}送礼场景，丝带与卡片细节，高档质感，商业摄影，柔光","k":["礼盒","节日"],"s":"core","d":"礼盒与丝带卡片细节，突出送礼属性","w":"礼盒装推广、节日营销主图","e":"中式糕点礼盒包装，中秋送礼场景，丝带与卡片细节，高档质感，商业摄影，柔光"},{"i":"biz.biz-image.biz-image-04","g":"biz","cid":"biz-image","c":"电商配图","t":"原料特写","x":"{产品}原料特写，{原料}铺陈画面，微距摄影，突出新鲜与品质，浅色背景","k":["原料","微距"],"s":"core","d":"原料铺陈画面，微距突出新鲜度","w":"详情页做原料背书，佐证成分真实","e":"小麦与鸡蛋原料特写，饱满麦粒铺陈画面，微距摄影，突出新鲜与品质，浅色背景"},{"i":"biz.biz-service.biz-service-01","g":"biz","cid":"biz-service","c":"客服话术","t":"开场问候","x":"亲，您好呀~ 我们家{产品}今天下单有{优惠}哦，{卖点}，需要帮您介绍一下吗？","k":["客服","开场"],"s":"core","d":"带优惠引导的开场问候","w":"买家首次咨询、进店打招呼时","e":"亲，您好呀~ 我们家蛋黄酥今天下单满3盒减10元哦，现烤现发，需要帮您介绍一下吗？"},{"i":"biz.biz-service.biz-service-02","g":"biz","cid":"biz-service","c":"客服话术","t":"催付/跟单","x":"亲，您拍下的{产品}还没付款哦，今天下单{优惠}，{卖点}，喜欢的亲抓紧啦~","k":["客服","催付"],"s":"core","d":"未付款订单的催付话术","w":"订单已拍未付款，需要在有效期内提醒","e":"亲，您拍下的蛋黄酥还没付款哦，今天下单第2件半价，现烤现发，喜欢的亲抓紧啦~"},{"i":"atom.food.crisp-layered-pastry-texture","g":"atom","cid":"food","c":"食品烘焙","t":"酥脆层次","x":"crisp layered pastry texture with visible flaky strata","k":["烘焙","酥皮","质地"],"s":"detail","d":"酥皮分层清晰可见，边缘有自然起酥裂口","w":"拍酥皮类糕点、蛋黄酥、桃酥、可颂等需要体现起酥工艺时"},{"i":"atom.food.broken-cookie-cross-section","g":"atom","cid":"food","c":"食品烘焙","t":"饼干断面","x":"broken cookie cross-section with visible crumb structure","k":["饼干","截面","质地"],"s":"detail","d":"掰开的截面，能看到内部组织和气孔","w":"展示饼干内部组织，佐证用料实在时"},{"i":"atom.food.fine-sugar-crystals-delicate","g":"atom","cid":"food","c":"食品烘焙","t":"糖霜颗粒","x":"fine sugar crystals with delicate sparkle","k":["甜点","糖","微距"],"s":"detail","d":"细小的糖粒结晶，在光下有细碎反光","w":"微距特写糖粒，增加甜点精致感时"},{"i":"atom.food.dusted-powdered-sugar-unevenly","g":"atom","cid":"food","c":"食品烘焙","t":"糖粉筛撒","x":"dusted powdered sugar, unevenly distributed with loose edges","k":["甜点","装饰","手作感"],"s":"detail","d":"可可粉/糖粉筛撒，分布不均匀、边缘有散落","w":"需要手作感和随机感，避免机械均匀时"},{"i":"atom.food.chocolate-coating-uneven-thickness","g":"atom","cid":"food","c":"食品烘焙","t":"巧克力涂层","x":"chocolate coating with uneven thickness and natural drips","k":["巧克力","涂层","食欲"],"s":"detail","d":"厚度不均的巧克力层，边缘自然流淌凝固","w":"拍巧克力裹层类产品，避免涂层像塑料壳时"},{"i":"atom.food.melting-chocolate-natural-flowing","g":"atom","cid":"food","c":"食品烘焙","t":"融化巧克力","x":"melting chocolate with natural flowing edges","k":["巧克力","动态","食欲"],"s":"detail","d":"正在融化的巧克力，边缘流动感自然","w":"强调温度感、拉丝、流心等动态食欲点"},{"i":"atom.food.clearly-defined-filling-layer","g":"atom","cid":"food","c":"食品烘焙","t":"夹心层","x":"clearly defined filling layer with believable thickness","k":["夹心","截面","结构"],"s":"detail","d":"切开后夹心层次清晰，厚度可信","w":"详情页展示夹心、流心、多层结构时"},{"i":"atom.food.thin-syrup-strands-glossy","g":"atom","cid":"food","c":"食品烘焙","t":"糖浆拉丝","x":"thin syrup strands with glossy surface tension","k":["糖浆","动态","食欲"],"s":"detail","d":"细而不断的糖浆丝，有光泽和张力","w":"沙琪玛、糖葫芦、拔丝类产品的食欲特写"},{"i":"atom.food.natural-buttery-sheen-without","g":"atom","cid":"food","c":"食品烘焙","t":"自然油光","x":"natural buttery sheen without greasy appearance","k":["油光","食欲","烘焙"],"s":"detail","d":"烘焙品表面自然的油润光泽，但不油腻","w":"提升食欲感，同时避免油腻观感时；务必配 controlled highlights"},{"i":"atom.food.caramelized-golden-brown-coloring","g":"atom","cid":"food","c":"食品烘焙","t":"焦糖化上色","x":"caramelized golden-brown coloring with slightly darker edges","k":["烘焙","上色","食欲"],"s":"detail","d":"烘焙后的金黄色到深棕色过渡，边缘略深","w":"几乎所有烘焙品的基础食欲词，用来避免惨白的生面团感"},{"i":"atom.food.naturally-irregular-crumb-holes","g":"atom","cid":"food","c":"食品烘焙","t":"面包气孔","x":"naturally irregular crumb holes of varied size","k":["面包","截面","手作感"],"s":"detail","d":"切面气孔大小不一、分布自然，不是机械均匀","w":"拍面包、蛋糕体切面，体现发酵工艺时"},{"i":"atom.food.randomly-scattered-sesame-nut","g":"atom","cid":"food","c":"食品烘焙","t":"坚果碎分布","x":"randomly scattered sesame and nut pieces with dimensional relief","k":["坚果","装饰","手作感"],"s":"detail","d":"芝麻、坚果碎分布随机不均，有立体感","w":"有坚果、芝麻点缀的产品，避免模型排列成规整图案"},{"i":"atom.food.few-natural-cookie-crumbs","g":"atom","cid":"food","c":"食品烘焙","t":"饼干碎屑","x":"a few natural cookie crumbs scattered on the surface","k":["碎屑","真实感","场景"],"s":"detail","d":"台面上少量自然散落的碎屑，增加真实感","w":"暗示酥脆掉渣，同时增加画面真实感；碎片不宜过多"},{"i":"atom.food.subtle-rising-steam-suggesting","g":"atom","cid":"food","c":"食品烘焙","t":"刚出炉热气","x":"subtle rising steam suggesting warmth and freshness","k":["热气","动态","食欲"],"s":"accent","d":"轻微上升的热气，暗示温度和新鲜","w":"强调现做现发、刚出炉时；冷食类产品不要用"},{"i":"atom.food.cleanly-piped-cream-defined","g":"atom","cid":"food","c":"食品烘焙","t":"奶油裱花","x":"cleanly piped cream with defined ridges and sharp edges","k":["奶油","蛋糕","质感"],"s":"detail","d":"裱花纹路清晰利落，边缘不塌不化","w":"拍裱花蛋糕、泡芙等，避免奶油糊成一团"},{"i":"atom.food.glossy-jam-thick-viscosity","g":"atom","cid":"food","c":"食品烘焙","t":"果酱光泽","x":"glossy jam with thick viscosity and rich highlights","k":["果酱","光泽","食欲"],"s":"detail","d":"果酱的浓稠度与高光，能看出质地厚重","w":"果酱、馅料外露的产品，体现浓稠实在"},{"i":"atom.food.fine-matcha-powder-coating","g":"atom","cid":"food","c":"食品烘焙","t":"抹茶粉层","x":"fine matcha powder coating with slight edge accumulation","k":["抹茶","粉末","装饰"],"s":"detail","d":"细腻粉末覆盖，边缘有轻微堆积","w":"抹茶、可可粉覆盖类产品，避免粉层像刷漆"},{"i":"atom.food.flour-dust-residue-hinting","g":"atom","cid":"food","c":"食品烘焙","t":"面粉粉尘","x":"light flour dust residue hinting at handmade preparation","k":["面粉","手作感","场景"],"s":"detail","d":"操作台残留的少量面粉，暗示手工制作","w":"制作过程图，强调手工和现做；成品图慎用以免显脏"},{"i":"atom.food.clean-knife-cut-surface","g":"atom","cid":"food","c":"食品烘焙","t":"干净切面","x":"clean knife-cut surface with sharp cutting marks","k":["切面","刀工","质感"],"s":"detail","d":"刀切断面平整，刀痕利落不毛糙","w":"切面展示类产品，避免模型画出毛边"},{"i":"atom.food.clearly-defined-mold-pressed","g":"atom","cid":"food","c":"食品烘焙","t":"模具压花","x":"clearly defined mold-pressed pattern with consistent depth","k":["模具","花纹","中式糕点"],"s":"detail","d":"模具压出的花纹清晰，深浅一致但不死板","w":"中式糕点、月饼等有压花纹路的产品"},{"i":"atom.food.handmade-irregular-shapes-natural","g":"atom","cid":"food","c":"食品烘焙","t":"手作不规则","x":"handmade irregular shapes with natural size variation","k":["手作感","真实感","烘焙"],"s":"detail","d":"手工制作导致的形状尺寸差异，不是流水线复制","w":"主打手工、古法、无添加时；工业标准化产品不要加"},{"i":"atom.food.naturally-stacked-pastries-varied","g":"atom","cid":"food","c":"食品烘焙","t":"自然堆叠","x":"naturally stacked pastries with varied heights and slight offset","k":["摆放","场景","真实感"],"s":"accent","d":"糕点堆叠高度不一，有轻微倾斜和错位","w":"多件装、礼盒内容的摆放展示"},{"i":"atom.food.linen-cloth-wooden-board","g":"atom","cid":"food","c":"食品烘焙","t":"亚麻与原木台面","x":"linen cloth or wooden board with visible grain and folds","k":["背景","道具","自然风"],"s":"accent","d":"亚麻布或原木砧板，纹理与褶皱可见","w":"自然风、手作风、日系风的场景图背景"},{"i":"atom.food.parchment-paper-creases-translucent","g":"atom","cid":"food","c":"食品烘焙","t":"烘焙油纸","x":"parchment paper with creases and translucent oil stains","k":["道具","包装","真实感"],"s":"detail","d":"油纸的褶皱与半透明油渍，边缘自然卷起","w":"增加烘焙现场感，佐证现烤现做"},{"i":"atom.food.coffee-tea-milk-as","g":"atom","cid":"food","c":"食品烘焙","t":"饮品搭配","x":"coffee, tea or milk as a smaller supporting prop","k":["道具","场景","下午茶"],"s":"accent","d":"咖啡、茶或牛奶作为搭配道具，体量小于主体","w":"下午茶、早餐场景；注意道具不能抢主体"},{"i":"atom.food.raw-ingredients-scattered-at","g":"atom","cid":"food","c":"食品烘焙","t":"食材佐证","x":"raw ingredients scattered at the frame edge to evidence composition","k":["原料","场景","信任感"],"s":"accent","d":"原料以散落方式出现在画面边缘，佐证成分","w":"强调真材实料、无添加时；食材放在画面边缘"},{"i":"atom.food.fresh-appearance-plump-color","g":"atom","cid":"food","c":"食品烘焙","t":"新鲜度","x":"fresh appearance with plump color, no drying or water stains","k":["新鲜","食欲","食品"],"s":"detail","d":"色泽饱满、无干裂无水渍，看起来刚做好","w":"所有食品图的底线要求，防止模型画出干瘪或水渍"},{"i":"atom.food.visible-oat-whole-grain","g":"atom","cid":"food","c":"食品烘焙","t":"粗粮颗粒","x":"visible oat and whole grain particles of mixed sizes","k":["粗粮","颗粒","健康"],"s":"detail","d":"燕麦、杂粮的颗粒感清晰，大小混杂","w":"粗粮、全麦、健康线产品的质感表达"},{"i":"atom.food.visible-thickness-scale-conveying","g":"atom","cid":"food","c":"食品烘焙","t":"分量厚度","x":"visible thickness and scale conveying substantial portion","k":["分量","结构","电商"],"s":"accent","d":"能看出产品的厚度与尺寸，有实在的分量感","w":"详情页解决「看起来小」的顾虑；配合对比物效果更好"},{"i":"atom.food.gift-box-clear-inserts","g":"atom","cid":"food","c":"食品烘焙","t":"礼盒内衬","x":"gift box with clear inserts and neatly arranged contents","k":["礼盒","包装","电商"],"s":"accent","d":"礼盒内托与分隔清晰，产品摆放整齐有序","w":"礼盒装主图，展示内部分隔与数量"},{"i":"biz.biz-image.biz-image-05","g":"biz","cid":"biz-image","c":"电商配图","t":"白底主图","x":"{产品}产品主图，纯白背景，柔和均匀的棚拍光，正面略俯视，产品轮廓清晰，无文字无水印无道具","k":["主图","白底","上架必备"],"s":"core","d":"标准白底主图，无道具无文字","w":"上架必备的第一张主图","e":"蛋黄酥产品主图，纯白背景，柔和均匀的棚拍光，正面略俯视，产品轮廓清晰，无文字无水印无道具"},{"i":"biz.biz-image.biz-image-06","g":"biz","cid":"biz-image","c":"电商配图","t":"卖点标注图","x":"{产品}产品图，{背景色}干净背景，右侧留出三分之一空白用于标注，产品偏左构图，柔和商业光，无文字","k":["主图","留白","卖点"],"s":"core","d":"留白构图，为后期加卖点文字预留位置","w":"需要后期叠加卖点文字的主图","e":"桃酥产品图，浅米色干净背景，右侧留出三分之一空白用于标注，产品偏左构图，柔和商业光，无文字"},{"i":"biz.biz-image.biz-image-07","g":"biz","cid":"biz-image","c":"电商配图","t":"分量对比图","x":"{产品}放在掌心或旁边，与{对比物}并置展示尺寸，浅色背景，俯拍，柔和自然光，清晰不虚化","k":["详情页","分量","信任感"],"s":"core","d":"用手或常见物品做大小对比","w":"详情页展示规格大小时","e":"曲奇饼干放在掌心，与一枚鸡蛋并置展示尺寸，浅色背景，俯拍，柔和自然光，清晰不虚化"},{"i":"biz.biz-image.biz-image-08","g":"biz","cid":"biz-image","c":"电商配图","t":"包装开箱图","x":"{产品}快递箱打开状态，内部泡沫与产品排列整齐，旁边摆放取出的{数量}个产品，俯拍，自然光，真实感","k":["详情页","包装","信任感"],"s":"core","d":"展示外包装与内部实物的对应","w":"证明包装防护、减少运输破损疑虑时","e":"糕点礼盒快递箱打开状态，内部泡沫与产品排列整齐，旁边摆放取出的6个产品，俯拍，自然光，真实感"},{"i":"biz.biz-image.biz-image-09","g":"biz","cid":"biz-image","c":"电商配图","t":"原料实拍图","x":"{原料}新鲜特写，铺满画面，微距摄影，突出质感与新鲜度，浅色背景，柔和侧光，无文字","k":["详情页","原料","信任感"],"s":"core","d":"突出原料品质，佐证成分真实","w":"详情页讲原料、做成分背书时","e":"饱满小麦与新鲜鸡蛋特写，铺满画面，微距摄影，突出质感与新鲜度，浅色背景，柔和侧光，无文字"},{"i":"biz.biz-image.biz-image-10","g":"biz","cid":"biz-image","c":"电商配图","t":"制作过程图","x":"糕点师手工{动作}的制作场景，干净的操作台，可见{原料}，暖色调，纪实摄影风格，浅景深","k":["详情页","手作","信任感"],"s":"core","d":"手工制作场景，强调现做现发","w":"强调手工、现做、无添加时","e":"糕点师手工包酥的制作场景，干净的操作台，可见擀开的面皮，暖色调，纪实摄影风格，浅景深"},{"i":"biz.biz-image.biz-image-11","g":"biz","cid":"biz-image","c":"电商配图","t":"节日礼盒图","x":"{产品}精美礼盒，{节日}送礼场景，丝带与贺卡细节，高档质感，柔和商业光，暖色调氛围","k":["礼盒","节日","营销"],"s":"core","d":"节日送礼场景，突出礼盒档次","w":"节庆营销、礼盒装推广时","e":"中式糕点礼盒，中秋送礼场景，丝带与贺卡细节，高档质感，柔和商业光，暖色调氛围"},{"i":"biz.biz-image.biz-image-12","g":"biz","cid":"biz-image","c":"电商配图","t":"断面细节图","x":"{产品}切开断面特写，可见{内部结构}，微距摄影，柔和侧光，浅景深，突出质地与层次","k":["详情页","断面","食欲"],"s":"core","d":"切开后的内部组织特写","w":"展示夹心、层次、馅料时","e":"蛋黄酥切开断面特写，可见起酥层与整颗蛋黄，微距摄影，柔和侧光，浅景深，突出质地与层次"},{"i":"biz.biz-copy.biz-copy-01","g":"biz","cid":"biz-copy","c":"电商文案","t":"短标题","x":"{产品} {核心卖点} {规格}","k":["标题","移动端"],"s":"core","d":"移动端优先，20 字内","w":"移动端列表页展示，字符受限时","e":"手工蛋黄酥 起酥18层 6枚装"},{"i":"biz.biz-copy.biz-copy-02","g":"biz","cid":"biz-copy","c":"电商文案","t":"长标题","x":"{产品} {卖点1} {卖点2} {规格} {人群}首选 现货速发","k":["标题","SEO"],"s":"core","d":"搜索权重优先，覆盖更多关键词","w":"需要覆盖搜索关键词时","e":"手工桃酥 传统工艺 酥脆掉渣 500g 办公室零食首选 现货速发"},{"i":"biz.biz-copy.biz-copy-03","g":"biz","cid":"biz-copy","c":"电商文案","t":"五点卖点","x":"1. 原料：{原料}，拒绝添加；2. 口感：{口感}；3. 分量：{规格}；4. 场景：{场景}；5. 售后：坏单包赔","k":["详情页","卖点"],"s":"core","d":"详情页标准卖点结构","w":"详情页卖点模块的通用结构","e":"1. 原料：小麦粉与新鲜鸡蛋，拒绝添加；2. 口感：酥脆掉渣不油腻；3. 分量：500g 约20片；4. 场景：办公室下午茶；5. 售后：坏单包赔"},{"i":"biz.biz-copy.biz-copy-04","g":"biz","cid":"biz-copy","c":"电商文案","t":"促销活动文案","x":"{活动}期间{产品}{优惠力度}，前{数量}名加赠{赠品}，{紧迫感提示}","k":["文案","促销"],"s":"core","d":"大促期间的利益点表达","w":"大促、店庆、节日活动页","e":"双十二期间蛋黄酥礼盒第2件半价，前100名加赠试吃装，活动仅限今天"},{"i":"biz.biz-copy.biz-copy-05","g":"biz","cid":"biz-copy","c":"电商文案","t":"新品上架文案","x":"新品{产品}上市，{差异化卖点}，首批{数量}份{优惠}，尝鲜从速","k":["文案","新品"],"s":"core","d":"强调新鲜与尝鲜动机","w":"新品首发、测款阶段","e":"新品桂花糕上市，古法蒸制不加防腐剂，首批200份下单立减5元，尝鲜从速"},{"i":"biz.biz-copy.biz-copy-06","g":"biz","cid":"biz-copy","c":"电商文案","t":"买家秀引导","x":"收到{产品}后拍张图晒单，联系客服领取{奖励}，我们很想看看你的{使用场景}","k":["文案","评价"],"s":"core","d":"鼓励评价的引导话术","w":"包裹卡、售后卡、客服邀评","e":"收到蛋黄酥后拍张图晒单，联系客服领取3元红包，我们很想看看你的下午茶时光"},{"i":"biz.biz-service.biz-service-03","g":"biz","cid":"biz-service","c":"客服话术","t":"议价应对","x":"亲，这个价格已经是我们的诚意价啦~ 不过今天下单可以{附加价值}，比直接降价更划算哦，您看行吗？","k":["客服","议价"],"s":"core","d":"不降价但给台阶","w":"买家要求降价但无权限时","e":"亲，这个价格已经是我们的诚意价啦~ 不过今天下单可以多送2枚试吃装，比直接降价更划算哦，您看行吗？"},{"i":"biz.biz-service.biz-service-04","g":"biz","cid":"biz-service","c":"客服话术","t":"发货时效","x":"亲，我们是{时效}内发货哦，{地区}大概{天数}天能到，下单后我会帮您盯着，发出第一时间告诉您~","k":["客服","物流"],"s":"core","d":"回应发货与到货时间询问","w":"买家询问什么时候发货/到货","e":"亲，我们是48小时内发货哦，江浙沪大概2天能到，下单后我会帮您盯着，发出第一时间告诉您~"},{"i":"biz.biz-service.biz-service-05","g":"biz","cid":"biz-service","c":"客服话术","t":"物流异常","x":"亲，您的包裹{异常情况}，我已经帮您催件了。您先别着急，如果{天数}天内还没动静，我直接给您{补偿方案}，好吗？","k":["客服","物流","安抚"],"s":"core","d":"安抚物流延误","w":"物流停滞、延误、异常时","e":"亲，您的包裹在中转站停留两天了，我已经帮您催件了。您先别着急，如果3天内还没动静，我直接给您补发一份，好吗？"},{"i":"biz.biz-service.biz-service-06","g":"biz","cid":"biz-service","c":"客服话术","t":"破损售后","x":"亲，非常抱歉让您收到破损的{产品}！麻烦拍张照片发我，我这边直接给您{处理方案}，不用寄回，您看可以吗？","k":["客服","售后","破损"],"s":"core","d":"食品破损的标准处理","w":"收到货破损、碎裂时","e":"亲，非常抱歉让您收到碎掉的桃酥！麻烦拍张照片发我，我这边直接给您补发一份，不用寄回，您看可以吗？"},{"i":"biz.biz-service.biz-service-07","g":"biz","cid":"biz-service","c":"客服话术","t":"口味不合","x":"亲，口味确实因人而异，这次没能合您胃口真遗憾~ 我给您申请{补偿方案}，您可以试试我们的{推荐产品}，口感会{差异点}一些","k":["客服","售后","口味"],"s":"core","d":"主观口味问题的处理","w":"买家反馈不好吃、太甜、太干等主观问题","e":"亲，口味确实因人而异，这次没能合您胃口真遗憾~ 我给您申请5元补偿，您可以试试我们的低糖款，甜度会低很多"},{"i":"biz.biz-service.biz-service-08","g":"biz","cid":"biz-service","c":"客服话术","t":"临期说明","x":"亲，我们{产品}的保质期是{天数}天，都是{时间}生产的，您收到的至少还有{剩余天数}天，可以放心食用~","k":["客服","保质期"],"s":"core","d":"保质期相关咨询","w":"买家询问生产日期、保质期","e":"亲，我们蛋黄酥的保质期是30天，都是本周生产的，您收到的至少还有25天，可以放心食用~"},{"i":"biz.biz-service.biz-service-09","g":"biz","cid":"biz-service","c":"客服话术","t":"好评邀约","x":"亲，{产品}收到了吧？吃得还满意吗~ 如果觉得不错，方便的话帮忙晒个图评价，可以找客服领{奖励}哦，感谢支持！","k":["客服","评价"],"s":"core","d":"收货后的评价引导","w":"确认收货后的回访","e":"亲，蛋黄酥收到了吧？吃得还满意吗~ 如果觉得不错，方便的话帮忙晒个图评价，可以找客服领2元红包哦，感谢支持！"},{"i":"biz.biz-service.biz-service-10","g":"biz","cid":"biz-service","c":"客服话术","t":"差评挽回","x":"亲，看到您的反馈我们很重视。能私信告诉我具体情况吗？我这边马上为您{补救方案}，一定给您一个满意的处理","k":["客服","差评","危机"],"s":"core","d":"已产生差评时的补救","w":"已出现差评、需要挽回时","e":"亲，看到您的反馈我们很重视。能私信告诉我具体情况吗？我这边马上为您全额退款并补发一份，一定给您一个满意的处理"},{"i":"biz.biz-service.biz-service-11","g":"biz","cid":"biz-service","c":"客服话术","t":"批发询价","x":"亲，{数量}份以上可以走批发价哦，具体价格要看{规格}和{数量}，方便留个联系方式吗？我让专门同事给您报个准确价~","k":["客服","批发"],"s":"core","d":"批量采购的引导","w":"企业采购、团购、批量询价","e":"亲，20盒以上可以走批发价哦，具体价格要看规格和数量，方便留个联系方式吗？我让专门同事给您报个准确价~"}];

  var PHOTO_PROMPT_CATEGORY_ORDER = ["retouch", "commercial-photo", "ecommerce", "redraw", "character"];
  var PROMPT_TAG_SOURCE = globalThis.__jsbImageControlPromptTags;
  var PHOTO_PROMPT_CATEGORIES = PHOTO_PROMPT_CATEGORY_ORDER.map(function (id) {
    return (PROMPT_TAG_SOURCE && Array.isArray(PROMPT_TAG_SOURCE.categories) ? PROMPT_TAG_SOURCE.categories : [])
      .find(function (category) { return category.id === id; });
  }).filter(Boolean);
  var PHOTO_PROMPT_DEFAULTS = [];
  if (PHOTO_PROMPT_CATEGORIES.length) {
    PROMPT_LIB_GROUPS.push({
      id: "photo-workflow",
      name: "摄影与电商短语",
      desc: "按摄影修图、商业摄影、电商设计、参考图重绘和角色设计分类组合短语。",
      usage: "可在短语组合模式中多选后一次追加或替换。",
    });
    PHOTO_PROMPT_CATEGORIES.forEach(function (category) {
      PROMPT_LIB_CATEGORIES.push({
        id: category.id,
        group: "photo-workflow",
        name: category.label,
        desc: "摄影与电商提示词短语",
        strengthDefault: "core",
      });
      (category.groups || []).forEach(function (group) {
        (group.tags || []).forEach(function (tag) {
          PHOTO_PROMPT_DEFAULTS.push({
            i: "photo-workflow." + category.id + "." + group.id + "." + tag.id,
            g: "photo-workflow",
            cid: category.id,
            c: category.label,
            t: tag.label,
            x: tag.prompt,
            k: ["短语", group.label],
            s: "core",
            pc: category.id,
            pg: group.id,
          });
        });
      });
    });
    Array.prototype.push.apply(PROMPT_LIB_DEFAULTS, PHOTO_PROMPT_DEFAULTS);
  }
  var PRACTICAL_PROMPT_LIB = globalThis.__jsbPromptLibraryPractical;
  if (PRACTICAL_PROMPT_LIB && PRACTICAL_PROMPT_LIB.group && Array.isArray(PRACTICAL_PROMPT_LIB.items)) {
    PROMPT_LIB_GROUPS.unshift(PRACTICAL_PROMPT_LIB.group);
    Array.prototype.unshift.apply(PROMPT_LIB_CATEGORIES, PRACTICAL_PROMPT_LIB.categories || []);
    Array.prototype.unshift.apply(PROMPT_LIB_DEFAULTS, PRACTICAL_PROMPT_LIB.items);
  }
  var OFFICIAL_PROMPT_IDS = Object.create(null);
  PROMPT_LIB_DEFAULTS.forEach(function (entry) {
    if (entry && entry.i) OFFICIAL_PROMPT_IDS[entry.i] = 1;
  });
  function isCustomPromptItem(it) {
    return Boolean(it && it.id && !OFFICIAL_PROMPT_IDS[it.id]);
  }

  var PHOTO_PROMPT_ORDER_KEY = "jsbPromptCategoryOrder";
  function normalizePhotoPromptCategoryOrder(order) {
    var available = PHOTO_PROMPT_CATEGORIES.map(function (category) { return category.id; });
    var seen = Object.create(null);
    var normalized = [];
    (Array.isArray(order) ? order : []).forEach(function (id) {
      if (available.indexOf(id) >= 0 && !seen[id]) {
        seen[id] = true;
        normalized.push(id);
      }
    });
    available.forEach(function (id) {
      if (!seen[id]) normalized.push(id);
    });
    return normalized;
  }
  function applyPhotoPromptCategoryOrder(order) {
    PHOTO_PROMPT_CATEGORY_ORDER = normalizePhotoPromptCategoryOrder(order);
    PHOTO_PROMPT_CATEGORIES.sort(function (left, right) {
      return PHOTO_PROMPT_CATEGORY_ORDER.indexOf(left.id) - PHOTO_PROMPT_CATEGORY_ORDER.indexOf(right.id);
    });
    var photoCategories = PHOTO_PROMPT_CATEGORIES.map(function (category) {
      return PROMPT_LIB_CATEGORIES.find(function (item) {
        return item.group === "photo-workflow" && item.id === category.id;
      }) || {
        id: category.id,
        group: "photo-workflow",
        name: category.label,
        desc: "摄影与电商提示词短语",
        strengthDefault: "core",
      };
    });
    PROMPT_LIB_CATEGORIES = PROMPT_LIB_CATEGORIES.filter(function (item) {
      return item.group !== "photo-workflow";
    }).concat(photoCategories);
    return PHOTO_PROMPT_CATEGORY_ORDER.slice();
  }
  function loadPhotoPromptCategoryOrder() {
    return chrome.storage.local.get(PHOTO_PROMPT_ORDER_KEY).then(function (stored) {
      return applyPhotoPromptCategoryOrder(stored[PHOTO_PROMPT_ORDER_KEY]);
    });
  }

  var PL_PAGE_SIZE = 24; // 每页卡片数，避免一次铺满提示词库
  var PL_TAG_LIMIT = 30; // 侧栏最多展示的标签数量
  var STRENGTH_LABEL = { core: "核心", accent: "增强", detail: "微调" };

  function expandLibItem(o) {
    return {
      id: o.i,
      group: o.g,
      categoryId: o.cid || o.c,
      category: o.c,
      title: o.t,
      desc: o.d || "",
      content: o.x,
      tags: o.k || [],
      strength: o.s || "accent",
      polarity: o.n ? "negative" : "positive",
      useWhen: o.w || "",
      example: o.e || "",
      seeAlso: o.r || [],
      photoCategoryId: o.pc || "",
      photoGroupId: o.pg || "",
      updatedAt: 0,
    };
  }
  function compressLibItem(it) {
    var o = { i: it.id, g: it.group, cid: it.categoryId, c: it.category, t: it.title, x: it.content, k: it.tags, s: it.strength };
    if (it.desc) o.d = it.desc;
    if (it.polarity === "negative") o.n = 1;
    if (it.useWhen) o.w = it.useWhen;
    if (it.example) o.e = it.example;
    if (it.seeAlso && it.seeAlso.length) o.r = it.seeAlso;
    if (it.photoCategoryId) o.pc = it.photoCategoryId;
    if (it.photoGroupId) o.pg = it.photoGroupId;
    return o;
  }

  // 合并式迁移：以官方库为基底，保留用户自建条目
  function mergePromptLibrary(stored, defaults) {
    var officialIds = {};
    var out = defaults.map(function (d) {
      officialIds[d.id] = 1;
      return d;
    });
    var seen = {};
    out.forEach(function (it) {
      seen[it.id] = 1;
    });
    (stored || []).forEach(function (it) {
      if (it && it.id && !officialIds[it.id] && !seen[it.id]) {
        seen[it.id] = 1;
        out.push(it);
      }
    });
    return out;
  }

  function loadPromptLibrary() {
    return chrome.storage.local.get(PROMPT_LIB_KEY).then(function (stored) {
      var lib = stored[PROMPT_LIB_KEY];
      var defaults = PROMPT_LIB_DEFAULTS.map(expandLibItem);
      if (lib && Array.isArray(lib.items)) {
        var merged = mergePromptLibrary(lib.items, defaults);
        if (lib.version !== PROMPT_LIB_VERSION) {
          return snapshotLibrary().then(()=>chrome.storage.local.set({ [PROMPT_LIB_KEY]: { version: PROMPT_LIB_VERSION, items: merged } }))
            .then(function () {
              return { items: merged };
            });
        }
        return { items: merged };
      }
      return chrome.storage.local
        .set({ [PROMPT_LIB_KEY]: { version: PROMPT_LIB_VERSION, items: defaults } })
        .then(function () {
          return { items: defaults };
        });
    });
  }
  function savePromptLibrary(items) {
    return chrome.storage.local.set({ [PROMPT_LIB_KEY]: { version: PROMPT_LIB_VERSION, items: items } });
  }

  async function saveSuccessRecipe(item) {
    const collection=await loadPromptLibrary();
    collection.items.push(item);
    await savePromptLibrary(collection.items);
    await document.getElementById("jsb-prompt-lib-panel")?.__hjRefresh?.();
  }
  function injectRecipe(card) {
    globalThis.__hjRecipes?.attach(card,nodeIdOf(card),transferApi,saveSuccessRecipe);
  }
  async function snapshotLibrary() {
    const data=await chrome.storage.local.get([PROMPT_LIB_KEY,PROMPT_FAV_KEY,PHOTO_PROMPT_ORDER_KEY,PROMPT_RECENT_KEY]);
    await chrome.storage.local.set({hjBeforeLibraryImport:{data,at:Date.now()}});
  }
  // 收藏独立存一个键：官方库版本升级会重置官方条目，挂在条目上会丢收藏
  function loadFavorites() {
    return chrome.storage.local.get(PROMPT_FAV_KEY).then(function (r) {
      var v = r[PROMPT_FAV_KEY];
      return Array.isArray(v) ? v : [];
    });
  }
  function saveFavorites(ids) {
    return chrome.storage.local.set({ [PROMPT_FAV_KEY]: ids });
  }
  function promptBackupItem(item) {
    return {
      id: item.id,
      group: item.group,
      categoryId: item.categoryId || "",
      category: item.category || "",
      title: item.title,
      desc: item.desc || "",
      content: item.content,
      tags: Array.isArray(item.tags) ? item.tags.slice() : [],
      strength: item.strength || "accent",
      polarity: item.polarity === "negative" ? "negative" : "positive",
      useWhen: item.useWhen || "",
      example: item.example || "",
      seeAlso: Array.isArray(item.seeAlso) ? item.seeAlso.slice() : [],
      photoCategoryId: item.photoCategoryId || "",
      photoGroupId: item.photoGroupId || "",
      updatedAt: Number(item.updatedAt) || 0,
      ...(item.history?{history:globalThis.__hjRecipes.clean(item.history)}:{}),
    };
  }
  function validatePromptBackup(data) {
    if (!data || data.format !== "huajing-prompt-library" || data.version !== 1 && data.version !== 2) {
      throw new Error("文件格式或版本不受支持");
    }
    if (!Array.isArray(data.customItems) || !Array.isArray(data.recipes) || !Array.isArray(data.favorites)) {
      throw new Error("备份缺少词条、配方或收藏数据");
    }
    if (data.categoryOrder !== undefined && (!Array.isArray(data.categoryOrder) ||
        !data.categoryOrder.every(function (id) { return typeof id === "string"; }))) {
      throw new Error("备份中的大类顺序格式不正确");
    }
    var seen = Object.create(null);
    function normalize(item, isRecipe) {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("备份中包含无效词条");
      var required = ["id", "group", "categoryId", "category", "title", "content"];
      if (required.some(function (key) { return typeof item[key] !== "string"; }) ||
          !item.id.trim() || !item.group.trim() || !item.title.trim() || !item.content.trim()) {
        throw new Error("备份中有词条缺少必要信息");
      }
      if (item.id.length > 200 || item.title.length > 300 || item.content.length > 100000) {
        throw new Error("备份中有词条超出允许长度");
      }
      if (seen[item.id]) throw new Error("备份中有重复词条：" + item.id);
      seen[item.id] = true;
      if (isRecipe && item.group !== "recipe") throw new Error("配方数据分组不正确");
      if (!isRecipe && item.group === "recipe") throw new Error("配方数据需要放在配方列表中");
      if (!Array.isArray(item.tags) || !item.tags.every(function (tag) { return typeof tag === "string"; }) ||
          !Array.isArray(item.seeAlso) || !item.seeAlso.every(function (id) { return typeof id === "string"; })) {
        throw new Error("备份中有词条标签或关联项格式不正确");
      }
      return {
        id: item.id,
        group: item.group,
        categoryId: item.categoryId,
        category: item.category,
        title: item.title,
        desc: typeof item.desc === "string" ? item.desc : "",
        content: item.content,
        tags: item.tags.slice(),
        strength: typeof item.strength === "string" ? item.strength : "accent",
        polarity: item.polarity === "negative" ? "negative" : "positive",
        useWhen: typeof item.useWhen === "string" ? item.useWhen : "",
        example: typeof item.example === "string" ? item.example : "",
        seeAlso: item.seeAlso.slice(),
        photoCategoryId: typeof item.photoCategoryId === "string" ? item.photoCategoryId : "",
        photoGroupId: typeof item.photoGroupId === "string" ? item.photoGroupId : "",
        updatedAt: Number(item.updatedAt) || 0,
        ...(isRecipe && item.history?{history:globalThis.__hjRecipes.clean(item.history)}:{}),
      };
    }
    var items = data.customItems.map(function (item) { return normalize(item, false); });
    var recipes = data.recipes.map(function (item) { return normalize(item, true); });
    var favorites = data.favorites.filter(function (id) {
      return typeof id === "string" && id.trim() && id.length <= 200;
    });
    if (favorites.length !== data.favorites.length) throw new Error("备份中收藏列表格式不正确");
    return {
      items: items.concat(recipes),
      favorites: Array.from(new Set(favorites)),
      categoryOrder: data.categoryOrder === undefined ? null : normalizePhotoPromptCategoryOrder(data.categoryOrder),
    };
  }
  function loadPromptRecents() {
    return chrome.storage.local.get(PROMPT_RECENT_KEY).then(function (stored) {
      var ids = stored[PROMPT_RECENT_KEY];
      if (!Array.isArray(ids)) return [];
      var seen = {};
      return ids.filter(function (id) {
        if (typeof id !== "string" || seen[id]) return false;
        seen[id] = true;
        return true;
      }).slice(0, 50);
    });
  }
  function savePromptRecents(ids) {
    return chrome.storage.local.set({ [PROMPT_RECENT_KEY]: ids.slice(0, 50) });
  }

  function setNativeValue(el, value) {
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, "value") && Object.getOwnPropertyDescriptor(proto, "value").set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function findSelectedTaskPrompt(targetNodeId) {
    var cards = [].slice.call(document.querySelectorAll(".react-flow__node .task-card"));
    for (var i = 0; i < cards.length; i++) {
      var node = cards[i].closest(".react-flow__node");
      if (targetNodeId && node && (node.getAttribute("data-id") === targetNodeId || node.getAttribute("data-nodeid") === targetNodeId)) {
        return cards[i].querySelector("textarea.task-prompt");
      }
      if (targetNodeId) continue;
      if (node && (node.classList.contains("selected") || node.classList.contains("react-flow__node-selected"))) {
        return cards[i].querySelector("textarea.task-prompt");
      }
    }
    return null;
  }

  /* ---------------------------------------------------------------- *
   * 小工具
   * ---------------------------------------------------------------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function chip(text, mod) {
    return el("span", "jsb-pl-chip" + (mod ? " jsb-pl-chip--" + mod : ""), text);
  }
  function toast(msg) {
    var old = document.getElementById("jsb-pl-toast");
    if (old) old.remove();
    var t = el("div", "jsb-pl-toast", msg);
    t.id = "jsb-pl-toast";
    document.body.append(t);
    setTimeout(function () {
      if (t.isConnected) t.remove();
    }, 1600);
  }
  function copyText(text) {
    return navigator.clipboard.writeText(text).then(
      function () {
        toast("已复制提示词");
      },
      function () {
        toast("复制失败，请手动选中复制");
      }
    );
  }

  /* ---------------------------------------------------------------- *
   * 提示词库面板
   * ---------------------------------------------------------------- */
  function openPromptLibraryPanel(options) {
    options = options && typeof options === "object" ? options : {};
    var old = document.getElementById("jsb-prompt-lib-panel");
    if (old) {
      if (typeof old.__jsbPromptLibraryOpen === "function") {
        old.__jsbPromptLibraryOpen(options);
        return old;
      }
      if (typeof old.__jsbPromptLibraryCleanup === "function") old.__jsbPromptLibraryCleanup();
      old.remove();
    }

    var panel = el("aside", "jsb-dock-panel jsb-dock-panel--wide jsb-prompt-lib");
    panel.id = "jsb-prompt-lib-panel";
    panel.setAttribute("aria-label", "提示词库");

    /* ---------- 顶栏：标题 + 关闭 ---------- */
    var header = el("header");
    var hText = el("div");
    var hTitle = el("strong", "", "提示词库");
    var hSub = el("span", "", "选任务节点后「追加」或「替换」提示词");
    hText.append(hTitle, hSub);
    var backupActions = el("div", "jsb-pl-backup-actions");
    Object.assign(backupActions.style, { display: "flex", flexDirection: "row", alignItems: "center", flexShrink: "0", gap: "6px" });
    var saveFromTaskBtn = el("button", "jsb-pl-btn jsb-pl-btn--accent", "＋ 存当前任务词");
    saveFromTaskBtn.type = "button";
    saveFromTaskBtn.title = "把画布上当前选中任务节点的提示词保存为你的常用词（升级永久保留）";
    var exportBackupBtn = el("button", "jsb-pl-btn", "导出备份");
    var importBackupBtn = el("button", "jsb-pl-btn", "导入备份");
    var backupFileInput = el("input");
    exportBackupBtn.type = "button";
    exportBackupBtn.title = "导出自定义词条、收藏和配方 JSON 备份";
    importBackupBtn.type = "button";
    importBackupBtn.title = "从 JSON 备份合并自定义词条、收藏和配方";
    backupFileInput.type = "file";
    backupFileInput.accept = ".json,application/json";
    backupFileInput.hidden = true;
    backupActions.append(saveFromTaskBtn, exportBackupBtn, importBackupBtn);
    var closeBtn = el("button", "jsb-pl-close", "关闭");
    closeBtn.type = "button";
    closeBtn.title = "关闭提示词库面板";
    closeBtn.setAttribute("aria-label", "关闭提示词库");
    closeBtn.setAttribute("data-jsb-dock-close", "1");
    var panelKeydown = function (e) {
      if (e.key === "Escape" && !detail.hidden) closeDetail();
    };
    var cleanupPanel = function () {
      document.removeEventListener("keydown", panelKeydown);
      if (searchTimer) clearTimeout(searchTimer);
    };
    panel.__jsbPromptLibraryCleanup = cleanupPanel;
    closeBtn.onclick = function () {
      cleanupPanel();
      panel.remove();
      if (window.__jsbUiSyncPanels) window.__jsbUiSyncPanels();
    };
    header.append(hText, backupActions, closeBtn);
    header.append(backupFileInput);

    /* ---------- 搜索 ---------- */
    var searchWrap = el("div", "jsb-pl-search");
    var search = el("input", "jsb-pl-search__input");
    search.type = "search";
    search.placeholder = "搜你想做的事，例如：换背景、商品海报、包装文字别改…";
    search.setAttribute("aria-label", "搜索提示词");
    var searchClear = el("button", "jsb-pl-search__clear", "清除");
    searchClear.type = "button";
    searchClear.hidden = true;
    searchWrap.append(search, searchClear);

    /* ---------- 主体：分类侧栏 + 内容区 ---------- */
    var main = el("div", "jsb-pl-main");
    var sidebar = el("nav", "jsb-pl-sidebar");
    sidebar.setAttribute("aria-label", "提示词分类");
    var content = el("div", "jsb-pl-content");

    var filterBar = el("div", "jsb-pl-filterbar");
    var summary = el("div", "jsb-pl-summary");
    var grid = el("div", "jsb-pl-grid");
    var emptyEl = el("div", "jsb-pl-empty", "没有匹配的提示词");
    emptyEl.hidden = true;
    var viewSwitch = el("div", "jsb-pl-view-switch");
    var goalsModeBtn = el("button", "jsb-pl-view-switch__button", "实战模板");
    goalsModeBtn.type = "button";
    goalsModeBtn.title = "实战模板 · 按任务找词（电商 / 海报 / 改图二创 / 模特穿搭）";
    var myModeBtn = el("button", "jsb-pl-view-switch__button", "我的常用");
    myModeBtn.type = "button";
    myModeBtn.title = "你自建与收藏的常用提示词（软件更新永久保留）";
    var cardsModeBtn = el("button", "jsb-pl-view-switch__button", "全部词条");
    cardsModeBtn.type = "button";
    cardsModeBtn.title = "查看全部 1,200+ 完整词典与原子词";
    var composerModeBtn = el("button", "jsb-pl-view-switch__button", "短语组合");
    composerModeBtn.type = "button";
    viewSwitch.append(goalsModeBtn, myModeBtn, cardsModeBtn, composerModeBtn);
    const sampleToggle=el("button","jsb-pl-btn","只看有样图"),restore=el("button","jsb-pl-btn","撤销导入");
    sampleToggle.onclick=()=>{
      state.samplesOnly=!state.samplesOnly;sampleToggle.textContent=state.samplesOnly?"✓ 只看有样图":"只看有样图";applyFilter();
    };
    restore.onclick=async()=>{
      const snap=(await chrome.storage.local.get("hjBeforeLibraryImport")).hjBeforeLibraryImport;
      if (!snap?.data?.[PROMPT_LIB_KEY])return alert("暂无可恢复的备份");
      if (!confirm("恢复到 "+new Date(snap.at).toLocaleString()+" 的词库、收藏与分类？会覆盖此后的词库修改，建议先导出当前备份。"))return;
      await chrome.storage.local.set({[PROMPT_FAV_KEY]:[],[PROMPT_RECENT_KEY]:[],[PHOTO_PROMPT_ORDER_KEY]:[],...snap.data});
      await refresh();
    };
    viewSwitch.append(sampleToggle,restore);
    const comboToggle=el("button","jsb-pl-btn","关闭组合建议");
    let combos=localStorage.getItem("hjPromptCombinations")!=="off";
    function updateCombo(){comboToggle.textContent=combos?"关闭组合建议":"开启组合建议";}
    comboToggle.onclick=()=>{combos=!combos;localStorage.setItem("hjPromptCombinations",combos?"on":"off");updateCombo();applyFilter();};
    updateCombo();viewSwitch.append(comboToggle);viewSwitch.style.flexWrap="wrap";

    panel.__hjRefresh=refresh;

    var goalHome = el("section", "jsb-pl-goal-home");
    goalHome.hidden = true;
    var phraseComposer = el("section", "jsb-pl-composer");
    phraseComposer.hidden = true;
    var moreWrap = el("div", "jsb-pl-more");
    var moreBtn = el("button", "jsb-pl-more__btn", "加载更多");
    moreBtn.type = "button";
    moreWrap.append(moreBtn);
    moreWrap.hidden = true;
    content.append(viewSwitch, goalHome, filterBar, summary, grid, emptyEl, moreWrap, phraseComposer);
    main.append(sidebar, content);

    /* ---------- 详情预览层 ---------- */
    var detail = el("div", "jsb-pl-detail");
    detail.hidden = true;

    panel.append(header, searchWrap, main, detail);

    /* ---------- 状态 ---------- */
    var initialCategory = PHOTO_PROMPT_CATEGORIES.some(function (category) { return category.id === options.categoryId; })
      ? options.categoryId
      : "retouch";
    var state = {
      group: options.mode === "phrase-composer" ? "photo-workflow" : "",
      category: options.mode === "phrase-composer" ? initialCategory : "",
      q: "",
      tags: [],
      polarity: "",
      favOnly: false,
      recentOnly: false,
      page: 1,
      viewMode: options.mode === "phrase-composer" ? "composer" : "goals",
      goalId: "",
      practicalCategory: "all",
      composerCategory: initialCategory,
      targetNodeId: String(options.targetNodeId || "").trim(),
      selectedPhrases: [],
    };
    var items = [];
    var favs = [];
    var recents = [];
    var filtered = [];
    var rendered = 0;
    var collapsed = {};
    var promptGoalSearch = globalThis.__jsbPromptLibraryGoalSearch;
    function isPhotoCategory(categoryId) {
      return PHOTO_PROMPT_CATEGORIES.some(function (category) { return category.id === categoryId; });
    }
    saveFromTaskBtn.onclick = function () {
      var ta = findSelectedTaskPrompt(state.targetNodeId);
      var cur = ta ? String(ta.value || "").trim() : "";
      if (!cur) {
        toast("请先在画布上选中一个已填写提示词的任务节点");
        return;
      }
      var cleanTitle = cur.replace(/\s+/g, " ").slice(0, 14) + (cur.length > 14 ? "…" : "");
      var defaultCat = state.practicalCategory && state.practicalCategory.indexOf("practical-") === 0
        ? state.practicalCategory
        : "practical-ecommerce";
      openPromptEditor(null, function () {
        state.viewMode = "goals";
        state.practicalCategory = "my";
        state.goalId = "";
        state.q = "";
        search.value = "";
        searchClear.hidden = true;
        refresh();
        toast("已保存到「我的常用」（更新永久保留）");
      }, {
        group: "practical",
        categoryId: defaultCat,
        title: cleanTitle,
        desc: "从画布任务保存的常用提示词",
        content: cur,
        tags: ["我的常用"],
      });
    };
    goalsModeBtn.onclick = function () {
      state.viewMode = "goals";
      state.practicalCategory = state.practicalCategory === "my" ? "all" : (state.practicalCategory || "all");
      state.goalId = "";
      state.group = "";
      state.category = "";
      state.tags = [];
      state.polarity = "";
      state.favOnly = false;
      state.recentOnly = false;
      renderSidebar();
      applyFilter();
    };
    myModeBtn.onclick = function () {
      state.viewMode = "goals";
      state.practicalCategory = "my";
      state.goalId = "";
      state.group = "";
      state.category = "";
      state.tags = [];
      state.polarity = "";
      state.favOnly = false;
      state.recentOnly = false;
      state.q = "";
      search.value = "";
      searchClear.hidden = true;
      renderSidebar();
      applyFilter();
    };
    cardsModeBtn.onclick = function () {
      state.viewMode = "cards";
      state.goalId = "";
      state.group = "";
      state.category = "";
      state.tags = [];
      state.polarity = "";
      state.favOnly = false;
      state.recentOnly = false;
      renderSidebar();
      applyFilter();
    };
    composerModeBtn.onclick = function () {
      state.viewMode = "composer";
      state.goalId = "";
      state.group = "photo-workflow";
      if (!isPhotoCategory(state.category)) state.category = state.composerCategory || "retouch";
      state.composerCategory = state.category;
      state.tags = [];
      renderSidebar();
      applyFilter();
    };

    /* ---------- 筛选 ---------- */
    function haystack(it) {
      return [it.title, it.desc, it.content, it.useWhen, it.example, (it.tags || []).join(" ")].join(" ").toLowerCase();
    }
    // 分类侧栏的计数基准：应用除「分类」以外的所有条件，才不会互相清零
    function baseList() {
      var q = state.q;
      var source = promptGoalSearch && typeof promptGoalSearch.searchItems === "function"
        ? promptGoalSearch.searchItems(items, q, state.viewMode === "goals" ? state.goalId : "", it=>(isCustomPromptItem(it)?2:0)+(isFav(it.id)?2:0)+(recents.includes(it.id)?1:0))
        : items;
      var list = source.filter(function (it) {
        if(state.samplesOnly && !it.history?.sample) return false;
        if (state.favOnly && favs.indexOf(it.id) < 0) return false;
        if (state.recentOnly && recents.indexOf(it.id) < 0) return false;
        if (state.polarity && it.polarity !== state.polarity) return false;
        if (state.group && it.group !== state.group) return false;
        if (promptGoalSearch && typeof promptGoalSearch.searchItems === "function") return true;
        if (!q) return true;
        return haystack(it).indexOf(q) >= 0;
      });
      if (state.recentOnly) {
        list.sort(function (a, b) { return recents.indexOf(a.id) - recents.indexOf(b.id); });
      }
      return list;
    }
    function applyFilter() {
      var base = baseList();
      filtered = base.filter(function (it) {
        if (state.category && it.categoryId !== state.category && it.category !== state.category) return false;
        for (var i = 0; i < state.tags.length; i++) {
          if ((it.tags || []).indexOf(state.tags[i]) < 0) return false;
        }
        return true;
      });
      if (state.recentOnly) {
        filtered.sort(function (a, b) { return recents.indexOf(a.id) - recents.indexOf(b.id); });
      }
      state.page = 1;
      rendered = 0; // renderGrid 见 rendered === 0 会清空网格重来
      var isMyView = state.viewMode === "goals" && state.practicalCategory === "my" && !state.q && !state.goalId;
      cardsModeBtn.classList.toggle("is-active", state.viewMode === "cards");
      goalsModeBtn.classList.toggle("is-active", state.viewMode === "goals" && !isMyView);
      myModeBtn.classList.toggle("is-active", isMyView);
      composerModeBtn.classList.toggle("is-active", state.viewMode === "composer");
      cardsModeBtn.setAttribute("aria-pressed", String(state.viewMode === "cards"));
      goalsModeBtn.setAttribute("aria-pressed", String(state.viewMode === "goals" && !isMyView));
      myModeBtn.setAttribute("aria-pressed", String(isMyView));
      composerModeBtn.setAttribute("aria-pressed", String(state.viewMode === "composer"));
      viewSwitch.hidden = false;
      content.classList.toggle("is-composing", state.viewMode === "composer");
      main.classList.toggle("is-composing", state.viewMode === "composer");
      var isGoalView = state.viewMode === "goals";
      content.classList.toggle("is-goal-view", isGoalView);
      main.classList.toggle("is-goal-view", isGoalView);
      goalHome.hidden = true;
      if (state.viewMode === "composer") {
        filterBar.hidden = true;
        summary.hidden = true;
        grid.hidden = true;
        emptyEl.hidden = true;
        moreWrap.hidden = true;
        phraseComposer.hidden = false;
        renderPhraseComposer();
        return;
      }
      phraseComposer.hidden = true;
      if (isGoalView) {
        filterBar.hidden = true;
        var hasGoalResults = Boolean(state.samplesOnly || state.q || state.goalId || state.favOnly || state.recentOnly);
        summary.hidden = !hasGoalResults;
        grid.hidden = !hasGoalResults;
        emptyEl.hidden = !hasGoalResults;
        moreWrap.hidden = !hasGoalResults;
        if (!hasGoalResults) {
          goalHome.hidden = false;
          renderGoalHome();
          return;
        }
        if (combos && state.q && !state.samplesOnly && !state.favOnly && !state.recentOnly && !state.group && !state.category && !state.tags.length && !state.polarity) {
          const suggestion=promptGoalSearch?.compose?.(search.value.trim()||state.q,state.goalId);
          if(suggestion) {
            const first=filtered[0];
            const incomplete=!first || promptGoalSearch.missing({content:first.content},state.q).length ||
              (/文字|包装|标签/.test(state.q) && !/(?:标签|包装|文字).{0,8}(?:排版|版式|字距)/.test(first.content));
            filtered.splice(incomplete?0:1,0,suggestion);
          }
        }
        emptyEl.textContent = "没找到合适的提示词。试试“换背景”“白底图”“透明PNG”或“模特上身”。";
        renderSummary();
        renderGrid();
        return;
      }
      goalHome.hidden = true;
      filterBar.hidden = false;
      summary.hidden = false;
      grid.hidden = false;
      renderFilterBar(base);
      renderSummary();
      renderGrid();
    }

    function buildPromptPreviewElement(text) {
      var box = el("div", "jsb-pl-practical-card__prompt");
      var raw = String(text || "");
      var parts = raw.split(/(【[^】]+】)/g);
      parts.forEach(function (part) {
        if (!part) return;
        if (part.charAt(0) === "【" && part.charAt(part.length - 1) === "】") {
          box.append(el("span", "jsb-pl-var", part));
        } else {
          box.append(document.createTextNode(part));
        }
      });
      return box;
    }

    function renderGoalHome() {
      goalHome.innerHTML = "";
      var practicalItems = items.filter(function (it) { return it.group === "practical"; });
      var myItems = items.filter(function (it) { return isCustomPromptItem(it) || isFav(it.id); });
      myItems.sort(function (a, b) {
        var ac = isCustomPromptItem(a) ? 1 : 0;
        var bc = isCustomPromptItem(b) ? 1 : 0;
        return bc - ac || (b.updatedAt || 0) - (a.updatedAt || 0);
      });

      var intro = el("div", "jsb-pl-goal-home__intro jsb-pl-practical-head");
      var introText = el("div");
      introText.append(
        el("h3", "", state.practicalCategory === "my" ? "我的常用提示词" : "商业实战中文模板"),
        el("p", "", state.practicalCategory === "my"
          ? "这里汇集你自建和收藏的提示词，软件升级后永久保留。"
          : "按 4 大高频出图场景精选，点「替换提示词」即可直接出图；【方括号】可按需微调。")
      );
      var newCustomBtn = el("button", "jsb-pl-summary__add", "＋ 新建我的词");
      newCustomBtn.type = "button";
      newCustomBtn.onclick = function () {
        openPromptEditor(null, function () {
          state.practicalCategory = "my";
          refresh();
        }, {
          group: "practical",
          categoryId: state.practicalCategory && state.practicalCategory.indexOf("practical-") === 0 ? state.practicalCategory : "practical-ecommerce",
          tags: ["我的常用"],
        });
      };
      intro.append(introText, newCustomBtn);
      goalHome.append(intro);

      var pills = el("div", "jsb-pl-practical-pills");
      var pillDefs = [{ id: "all", label: "全部实战", count: practicalItems.length }];
      var practicalCats = PRACTICAL_PROMPT_LIB && Array.isArray(PRACTICAL_PROMPT_LIB.categories) ? PRACTICAL_PROMPT_LIB.categories : [];
      practicalCats.forEach(function (cat) {
        pillDefs.push({
          id: cat.id,
          label: cat.shortName || cat.name,
          count: practicalItems.filter(function (it) { return it.categoryId === cat.id; }).length
        });
      });
      pillDefs.push({ id: "my", label: "★ 我的常用", count: myItems.length });
      pillDefs.forEach(function (def) {
        var b = el("button", "jsb-pl-practical-pill" + (state.practicalCategory === def.id ? " is-active" : ""));
        b.type = "button";
        b.setAttribute("data-practical-cat", def.id);
        b.setAttribute("aria-pressed", String(state.practicalCategory === def.id));
        b.append(el("span", "", def.label), el("b", "", String(def.count)));
        b.onclick = function () {
          state.practicalCategory = def.id;
          applyFilter();
        };
        pills.append(b);
      });
      goalHome.append(pills);

      var shownList = state.practicalCategory === "my"
        ? myItems
        : state.practicalCategory === "all"
          ? practicalItems
          : practicalItems.filter(function (it) { return it.categoryId === state.practicalCategory; });

      var pGrid = el("div", "jsb-pl-practical-grid");
      if (!shownList.length) {
        var emptyBox = el("div", "jsb-pl-practical-empty");
        emptyBox.append(
          el("p", "", state.practicalCategory === "my"
            ? "还没有「我的常用」提示词：点右上角「＋ 存当前任务词」，或给任意模板点亮 ★ 收藏即可沉淀到这里。"
            : "该分类下暂无模板。")
        );
        pGrid.append(emptyBox);
      } else {
        shownList.forEach(function (it) {
          var card = el("article", "jsb-pl-practical-card");
          card.setAttribute("data-practical-id", it.id);
          var head = el("div", "jsb-pl-practical-card__head");
          var badgeText = isCustomPromptItem(it) ? "自建" : (it.category || "实战");
          head.append(el("span", "jsb-pl-chip " + (isCustomPromptItem(it) ? "jsb-pl-chip--custom" : "jsb-pl-chip--cat"), badgeText));
          var titleEl = el("h4", "jsb-pl-practical-card__title", it.title);
          titleEl.title = it.title;
          var favBtn = el("button", "jsb-pl-card__fav" + (isFav(it.id) ? " is-on" : ""), isFav(it.id) ? "★" : "☆");
          favBtn.type = "button";
          favBtn.title = isFav(it.id) ? "取消收藏" : "收藏到我的常用";
          favBtn.setAttribute("aria-label", favBtn.title);
          favBtn.onclick = function () {
            toggleFav(it, function () {
              renderSidebar();
              renderGoalHome();
            });
          };
          head.append(titleEl, favBtn);
          card.append(head);

          if (it.useWhen || it.desc) {
            card.append(el("p", "jsb-pl-practical-card__when", it.useWhen || it.desc));
          }
          card.append(buildPromptPreviewElement(it.content));

          var ops = el("div", "jsb-pl-practical-card__ops");
          var bRep = el("button", "jsb-pl-card__op jsb-pl-card__op--primary", "替换提示词");
          var bAdd = el("button", "jsb-pl-card__op", "追加到任务");
          var bCopy = el("button", "jsb-pl-card__op", "复制");
          var bDetail = el("button", "jsb-pl-card__op", "详情");
          [bRep, bAdd, bCopy, bDetail].forEach(function (b) { b.type = "button"; });
          bRep.title = "整体替换为当前实战提示词";
          bAdd.title = "追加到选中任务现有提示词后面";
          bCopy.title = "复制提示词内容";
          bDetail.title = "查看完整内容或编辑自建条目";
          bRep.onclick = function () { writeToSelectedTask(it.content, "replace", [it.id], { title: it.title }); };
          bAdd.onclick = function () { writeToSelectedTask(it.content, "append", [it.id], { title: it.title }); };
          bCopy.onclick = function () { copyText(it.content); };
          bDetail.onclick = function () { openDetail(it); };
          ops.append(bRep, bAdd, bCopy, bDetail);
          card.append(ops);
          pGrid.append(card);
        });
      }
      goalHome.append(pGrid);

      // 折叠保留原有「按任务找词」旧词库快捷入口，不抢主视野
      var scenarios = promptGoalSearch && Array.isArray(promptGoalSearch.scenarios) ? promptGoalSearch.scenarios : [];
      if (scenarios.length) {
        var legacyDetails = document.createElement("details");
        legacyDetails.className = "jsb-pl-goal-legacy";
        var legacySummary = document.createElement("summary");
        legacySummary.textContent = "按任务找词 · 展开原 1,200+ 词典场景入口";
        legacyDetails.append(legacySummary);
        var goals = el("div", "jsb-pl-goal-grid");
        scenarios.forEach(function (scenario) {
          var count = typeof promptGoalSearch.matchesScenario === "function"
            ? items.filter(function (item) { return promptGoalSearch.matchesScenario(item, scenario.id); }).length
            : 0;
          var button = el("button", "jsb-pl-goal-card");
          button.type = "button";
          button.append(
            el("strong", "jsb-pl-goal-card__title", scenario.label),
            el("span", "jsb-pl-goal-card__desc", scenario.shortDescription || scenario.description || "查看相关提示词"),
            el("span", "jsb-pl-goal-card__count", count + " 条相关短语")
          );
          button.onclick = function () {
            state.viewMode = "goals";
            state.goalId = scenario.id;
            state.group = "";
            state.category = "";
            state.tags = [];
            state.polarity = "";
            state.favOnly = false;
            state.recentOnly = false;
            state.q = "";
            search.value = "";
            searchClear.hidden = true;
            if (searchTimer) clearTimeout(searchTimer);
            renderSidebar();
            applyFilter();
          };
          goals.append(button);
        });
        legacyDetails.append(goals);
        goalHome.append(legacyDetails);
      }

      var quick = el("div", "jsb-pl-goal-quick");
      quick.append(el("strong", "", "快速继续"));
      var favorite = el("button", "jsb-pl-goal-quick__button", "收藏 " + items.filter(isFav).length);
      favorite.type = "button";
      favorite.disabled = !items.some(isFav);
      favorite.onclick = function () {
        state.goalId = "";
        state.group = "";
        state.category = "";
        state.tags = [];
        state.polarity = "";
        state.favOnly = true;
        state.recentOnly = false;
        applyFilter();
      };
      var recent = el("button", "jsb-pl-goal-quick__button", "最近使用 " + recents.length);
      recent.type = "button";
      recent.disabled = !recents.length;
      recent.onclick = function () {
        state.goalId = "";
        state.group = "";
        state.category = "";
        state.tags = [];
        state.polarity = "";
        state.favOnly = false;
        state.recentOnly = true;
        applyFilter();
      };
      quick.append(favorite, recent);
      goalHome.append(quick);
    }

    /* ---------- 分类侧栏 ---------- */
    function renderSidebar() {
      sidebar.innerHTML = "";
      var base = baseList();

      var allBtn = el("button", "jsb-pl-nav__quick" + (!state.group && !state.category && !state.favOnly && !state.recentOnly ? " is-active" : ""));
      allBtn.type = "button";
      allBtn.append(el("span", "", "全部"), el("b", "", String(base.length)));
      allBtn.onclick = function () {
        state.group = "";
        state.category = "";
        state.goalId = "";
        state.favOnly = false;
        state.recentOnly = false;
        state.viewMode = "cards";
        applyFilter();
        renderSidebar();
      };
      sidebar.append(allBtn);

      var favCount = items.filter(function (it) {
        return favs.indexOf(it.id) >= 0;
      }).length;
      var favBtn = el("button", "jsb-pl-nav__quick jsb-pl-nav__quick--fav" + (state.favOnly ? " is-active" : ""));
      favBtn.type = "button";
      favBtn.append(el("span", "", "收藏"), el("b", "", String(favCount)));
      favBtn.onclick = function () {
        state.favOnly = !state.favOnly;
        if (state.favOnly) {
          state.group = "";
          state.category = "";
          state.recentOnly = false;
          state.viewMode = "cards";
        }
        applyFilter();
        renderSidebar();
      };
      sidebar.append(favBtn);

      var recentCount = items.filter(function (it) { return recents.indexOf(it.id) >= 0; }).length;
      var recentBtn = el("button", "jsb-pl-nav__quick jsb-pl-nav__quick--recent" + (state.recentOnly ? " is-active" : ""));
      recentBtn.type = "button";
      recentBtn.append(el("span", "", "最近使用"), el("b", "", String(recentCount)));
      recentBtn.onclick = function () {
        state.recentOnly = !state.recentOnly;
        if (state.recentOnly) {
          state.favOnly = false;
          state.group = "";
          state.category = "";
          state.viewMode = "cards";
        }
        applyFilter();
        renderSidebar();
      };
      sidebar.append(recentBtn);

      PROMPT_LIB_GROUPS.forEach(function (g) {
        var head = el("div", "jsb-pl-nav__group");
        var gBtn = el("button", "jsb-pl-nav__group-btn" + (state.group === g.id ? " is-active" : ""));
        gBtn.type = "button";
        gBtn.append(el("span", "", g.name));
        gBtn.title = g.desc || g.name;
        gBtn.onclick = function () {
          state.group = state.group === g.id ? "" : g.id;
          state.category = "";
          state.favOnly = false;
          state.recentOnly = false;
          if (g.id !== "photo-workflow") state.viewMode = "cards";
          else if (state.viewMode === "composer") state.composerCategory = "retouch";
          applyFilter();
          renderSidebar();
        };
        var gTog = el("button", "jsb-pl-nav__group-toggle", collapsed[g.id] ? "▸" : "▾");
        gTog.type = "button";
        gTog.title = collapsed[g.id] ? "展开分类" : "收起分类";
        gTog.setAttribute("aria-expanded", collapsed[g.id] ? "false" : "true");
        gTog.onclick = function () {
          collapsed[g.id] = !collapsed[g.id];
          renderSidebar();
        };
        head.append(gBtn, gTog);
        sidebar.append(head);

        if (collapsed[g.id]) return;
        PROMPT_LIB_CATEGORIES.filter(function (c) {
          return c.group === g.id;
        }).forEach(function (c) {
          var n = base.filter(function (it) {
            return it.categoryId === c.id || it.category === c.id;
          }).length;
          var cBtn = el("button", "jsb-pl-nav__cat" + (state.category === c.id ? " is-active" : ""));
          cBtn.type = "button";
          cBtn.append(el("span", "jsb-pl-nav__cat-name", c.name), el("b", "", String(n)));
          cBtn.title = c.desc || c.name;
          cBtn.onclick = function () {
            state.category = state.category === c.id ? "" : c.id;
            state.group = "";
            state.favOnly = false;
            state.recentOnly = false;
            if (isPhotoCategory(c.id)) state.composerCategory = c.id;
            else state.viewMode = "cards";
            applyFilter();
            renderSidebar();
          };
          sidebar.append(cBtn);
        });
      });
    }

    function renderPhraseComposer() {
      phraseComposer.innerHTML = "";
      var categories = PHOTO_PROMPT_CATEGORIES;
      if (!categories.length) {
        phraseComposer.append(el("div", "jsb-pl-phrase-empty", "短语库尚未加载"));
        return;
      }
      if (!isPhotoCategory(state.composerCategory)) state.composerCategory = "retouch";
      var currentCategory = categories.find(function (category) { return category.id === state.composerCategory; }) || categories[0];
      var query = String(state.q || "").trim().toLocaleLowerCase();
      var queryResults = query && promptGoalSearch && typeof promptGoalSearch.searchItems === "function"
        ? promptGoalSearch.searchItems(items, query, "")
        : null;
      var queryOrder = queryResults ? new Map(queryResults.map(function (item, index) { return [item.id, index]; })) : null;
      var categoryNav = el("nav", "jsb-pl-phrase-categories");
      categoryNav.setAttribute("aria-label", "摄影与电商短语类别");
      categoryNav.setAttribute("role", "tablist");
      categories.forEach(function (category) {
        var button = el("button", "jsb-pl-phrase-category" + (category.id === currentCategory.id ? " is-active" : ""), category.label);
        button.type = "button";
        button.draggable = true;
        button.title = category.label + "（拖动调整大类顺序）";
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(category.id === currentCategory.id));
        button.setAttribute("data-phrase-category", category.id);
        button.addEventListener("dragstart", function (event) {
          event.dataTransfer.setData("text/plain", category.id);
          event.dataTransfer.effectAllowed = "move";
        });
        button.addEventListener("dragover", function (event) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        });
        button.addEventListener("drop", function (event) {
          event.preventDefault();
          var sourceId = event.dataTransfer.getData("text/plain");
          var order = PHOTO_PROMPT_CATEGORIES.map(function (item) { return item.id; });
          var sourceIndex = order.indexOf(sourceId);
          var targetIndex = order.indexOf(category.id);
          if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
          order.splice(sourceIndex, 1);
          if (sourceIndex < targetIndex) targetIndex -= 1;
          order.splice(targetIndex, 0, sourceId);
          var previousOrder = PHOTO_PROMPT_CATEGORIES.map(function (item) { return item.id; });
          applyPhotoPromptCategoryOrder(order);
          chrome.storage.local.set({ [PHOTO_PROMPT_ORDER_KEY]: PHOTO_PROMPT_CATEGORY_ORDER }).then(function () {
            renderSidebar();
            applyFilter();
          }).catch(function (error) {
            applyPhotoPromptCategoryOrder(previousOrder);
            renderSidebar();
            applyFilter();
            toast("无法保存大类顺序：" + ((error && error.message) || error));
          });
        });
        button.onclick = function () {
          state.composerCategory = category.id;
          state.category = category.id;
          state.group = "photo-workflow";
          state.tags = [];
          state.q = "";
          search.value = "";
          searchClear.hidden = true;
          if (searchTimer) clearTimeout(searchTimer);
          renderSidebar();
          applyFilter();
        };
        categoryNav.append(button);
      });

      var controls = el("div", "jsb-pl-phrase-controls");
      var matchCount = el("span", "jsb-pl-phrase-count", "匹配 0 条 · 已选 0 条");
      var favoriteFilter = el("button", "jsb-pl-phrase-button" + (state.favOnly ? " is-active" : ""), "仅收藏");
      favoriteFilter.type = "button";
      favoriteFilter.setAttribute("aria-pressed", String(state.favOnly));
      favoriteFilter.onclick = function () {
        state.favOnly = !state.favOnly;
        state.recentOnly = false;
        renderSidebar();
        renderPhraseComposer();
      };
      var recentFilter = el("button", "jsb-pl-phrase-button" + (state.recentOnly ? " is-active" : ""), "最近使用");
      recentFilter.type = "button";
      recentFilter.setAttribute("aria-pressed", String(state.recentOnly));
      recentFilter.onclick = function () {
        state.recentOnly = !state.recentOnly;
        state.favOnly = false;
        renderSidebar();
        renderPhraseComposer();
      };
      var addCustom = el("button", "jsb-pl-phrase-button", "＋ 新增短语");
      addCustom.type = "button";
      addCustom.onclick = function () {
        openPromptEditor(null, function () {
          state.viewMode = "composer";
          state.group = "photo-workflow";
          state.category = state.composerCategory;
          state.q = "";
          search.value = "";
          searchClear.hidden = true;
          if (searchTimer) clearTimeout(searchTimer);
          renderSidebar();
          applyFilter();
        }, {
          group: "photo-workflow",
          categoryId: currentCategory.id,
          title: "自定义短语",
        });
      };
      controls.append(favoriteFilter, recentFilter, addCustom);
      controls.append(matchCount);
      var groupsWrap = el("div", "jsb-pl-phrase-groups");
      var categoriesToShow = query || state.favOnly || state.recentOnly ? categories : [currentCategory];
      var visibleCount = 0;

      function matchesQuery(item) {
        if (!query) return true;
        if (queryOrder) return queryOrder.has(item.id);
        return (String(item.title || "") + " " + String(item.content || "")).toLocaleLowerCase().indexOf(query) >= 0;
      }
      function renderGroup(category, groupId, groupLabel, phraseItems, showCategory, target) {
        var visible = phraseItems.filter(matchesQuery);
        if (queryOrder) visible.sort(function (a, b) { return queryOrder.get(a.id) - queryOrder.get(b.id); });
        if (!visible.length) return;
        visibleCount += visible.length;
        var section = el("section", "jsb-pl-phrase-group");
        var heading = el("div", "jsb-pl-phrase-group__heading");
        if (showCategory) heading.append(el("span", "jsb-pl-phrase-group__category", category.label));
        heading.append(el("h3", "", groupLabel));
        section.append(heading);
        var tagList = el("div", "jsb-pl-phrase-tags");
        visible.forEach(function (item) {
          var selected = state.selectedPhrases.indexOf(item.id) >= 0;
          var chipWrap = el("div", "jsb-pl-phrase-chip");
          var button = el("button", "jsb-pl-phrase-tag" + (selected ? " is-selected" : ""));
          button.type = "button";
          button.setAttribute("aria-pressed", String(selected));
          button.setAttribute("data-prompt-id", item.id);
          button.title = item.content;
          button.append(el("span", "", item.title), el("span", "jsb-pl-phrase-tag__mark", selected ? "✓" : "＋"));
          button.onclick = function () {
            var index = state.selectedPhrases.indexOf(item.id);
            if (index >= 0) state.selectedPhrases.splice(index, 1);
            else state.selectedPhrases.push(item.id);
            renderPhraseComposer();
            Array.prototype.slice.call(phraseComposer.querySelectorAll(".jsb-pl-phrase-tag")).find(function (next) {
              return next.getAttribute("data-prompt-id") === item.id;
            })?.focus();
          };
          var favorite = el("button", "jsb-pl-phrase-favorite" + (isFav(item.id) ? " is-on" : ""), isFav(item.id) ? "★" : "☆");
          favorite.type = "button";
          favorite.title = isFav(item.id) ? "取消收藏" : "收藏短语";
          favorite.setAttribute("aria-label", favorite.title + "：「" + item.title + "」");
          favorite.setAttribute("aria-pressed", String(isFav(item.id)));
          favorite.onclick = function () {
            toggleFav(item, function () {
              renderSidebar();
              renderPhraseComposer();
            });
          };
          chipWrap.append(button, favorite);
          tagList.append(chipWrap);
        });
        section.append(tagList);
        (target || groupsWrap).append(section);
      }

      categoriesToShow.forEach(function (category) {
        var categoryItems = items.filter(function (item) {
          return item.group === "photo-workflow" && (item.photoCategoryId || item.categoryId) === category.id
            && (!state.favOnly || isFav(item.id))
            && (!state.recentOnly || recents.indexOf(item.id) >= 0);
        });
        if (state.recentOnly) categoryItems.sort(function (a, b) { return recents.indexOf(a.id) - recents.indexOf(b.id); });
        (category.groups || []).forEach(function (group) {
          renderGroup(category, group.id, group.label, categoryItems.filter(function (item) {
            return item.photoGroupId === group.id;
          }), Boolean(query));
        });
        renderGroup(category, "custom", "自定义短语", categoryItems.filter(function (item) {
          return !item.photoGroupId;
        }), Boolean(query));
      });

      var recipes = items.filter(function (item) {
        return item.group === "recipe" && (!state.favOnly || isFav(item.id))
          && (!state.recentOnly || recents.indexOf(item.id) >= 0);
      });
      if (state.recentOnly) recipes.sort(function (a, b) { return recents.indexOf(a.id) - recents.indexOf(b.id); });
      var recipeMatches = recipes.filter(matchesQuery);
      if (recipeMatches.length || (!query && !state.favOnly && !state.recentOnly)) {
        var recipeDetails = document.createElement("details");
        recipeDetails.className = "jsb-pl-phrase-recipes";
        recipeDetails.open = Boolean(query || state.favOnly || state.recentOnly);
        var recipeSummary = document.createElement("summary");
        recipeSummary.append(el("strong", "", "组合配方"), el("span", "", String(recipeMatches.length)));
        recipeDetails.append(recipeSummary);
        renderGroup({ label: "组合配方" }, "recipes", "组合配方", recipes, false, recipeDetails);
        groupsWrap.append(recipeDetails);
      }

      var selectedItems = state.selectedPhrases.map(function (id) {
        return items.find(function (item) { return item.id === id; });
      }).filter(Boolean);
      matchCount.textContent = (query ? "匹配 " : "当前类别 ") + visibleCount + " 条 · 已选 " + selectedItems.length + " 条";
      if (!visibleCount) groupsWrap.append(el("div", "jsb-pl-phrase-empty", "没有匹配的短语"));

      var selected = el("section", "jsb-pl-phrase-selected");
      var selectedHead = el("div", "jsb-pl-phrase-selected__head");
      selectedHead.append(el("strong", "", "已选短语"), el("span", "", String(selectedItems.length)));
      var clearSelection = el("button", "jsb-pl-phrase-button", "清空");
      clearSelection.type = "button";
      clearSelection.disabled = !selectedItems.length;
      clearSelection.onclick = function () {
        state.selectedPhrases = [];
        renderPhraseComposer();
      };
      selectedHead.append(clearSelection);
      selected.append(selectedHead);
      var selectedList = el("div", "jsb-pl-phrase-selected__list");
      selectedItems.forEach(function (item) {
        var row = el("div", "jsb-pl-phrase-selected__item");
        var copy = el("div", "jsb-pl-phrase-selected__copy");
        copy.append(el("strong", "", item.title), el("span", "", item.content));
        var remove = el("button", "jsb-pl-phrase-remove", "×");
        remove.type = "button";
        remove.title = "移除「" + item.title + "」";
        remove.setAttribute("aria-label", remove.title);
        remove.onclick = function () {
          state.selectedPhrases = state.selectedPhrases.filter(function (id) { return id !== item.id; });
          renderPhraseComposer();
        };
        row.append(copy, remove);
        selectedList.append(row);
      });
      if (!selectedItems.length) selectedList.append(el("span", "jsb-pl-phrase-empty", "点选上方短语，可多选并在这里预览"));
      selected.append(selectedList);

      function selectedPrompt() {
        return selectedItems.map(function (item) { return item.content.trim(); }).filter(Boolean).join("，");
      }
      var actions = el("div", "jsb-pl-phrase-actions");
      var cancel = el("button", "jsb-pl-phrase-button", "取消");
      cancel.type = "button";
      cancel.onclick = function () {
        state.selectedPhrases = [];
        state.viewMode = "cards";
        applyFilter();
      };
      var saveRecipe = el("button", "jsb-pl-phrase-button", "保存为配方");
      saveRecipe.type = "button";
      saveRecipe.disabled = !selectedItems.length;
      saveRecipe.onclick = function () {
        var content = selectedPrompt();
        if (!content) return;
        openPromptEditor(null, function () {
          state.group = "recipe";
          state.category = "recipe";
          state.viewMode = "cards";
          state.q = "";
          search.value = "";
          searchClear.hidden = true;
          if (searchTimer) clearTimeout(searchTimer);
          renderSidebar();
          applyFilter();
          toast("已保存为组合配方");
        }, {
          group: "recipe",
          categoryId: "recipe",
          title: "摄影短语组合",
          desc: "由摄影与电商短语组合保存",
          content: content,
          tags: ["短语组合", "摄影"],
        });
      };
      var append = el("button", "jsb-pl-phrase-button jsb-pl-phrase-button--primary", "追加到任务");
      append.type = "button";
      append.disabled = !selectedItems.length;
      append.onclick = function () {
        if (writeToSelectedTask(selectedPrompt(), "append", selectedItems.map(function (item) { return item.id; }))) {
          state.selectedPhrases = [];
          renderPhraseComposer();
        }
      };
      var replace = el("button", "jsb-pl-phrase-button", "替换提示词");
      replace.type = "button";
      replace.disabled = !selectedItems.length;
      replace.onclick = function () {
        if (writeToSelectedTask(selectedPrompt(), "replace", selectedItems.map(function (item) { return item.id; }))) {
          state.selectedPhrases = [];
          renderPhraseComposer();
        }
      };
      actions.append(cancel, saveRecipe, append, replace);
      phraseComposer.append(categoryNav, controls, groupsWrap, selected, actions);
    }

    /* ---------- 标签筛选 ---------- */
    function renderFilterBar(base) {
      filterBar.innerHTML = "";
      var counts = {};
      base.forEach(function (it) {
        (it.tags || []).forEach(function (t) {
          counts[t] = (counts[t] || 0) + 1;
        });
      });
      var tags = Object.keys(counts).sort(function (a, b) {
        return counts[b] - counts[a] || a.localeCompare(b);
      });
      // 已选但当前结果里没有的标签也要显示，否则无法取消
      state.tags.forEach(function (t) {
        if (tags.indexOf(t) < 0) tags.unshift(t);
      });
      if (tags.length) {
        filterBar.append(el("span", "jsb-pl-filterbar__label", "标签"));
        var box = el("div", "jsb-pl-filterbar__tags");
        tags.slice(0, PL_TAG_LIMIT).forEach(function (t) {
          var b = el("button", "jsb-pl-tag" + (state.tags.indexOf(t) >= 0 ? " is-on" : ""));
          b.type = "button";
          b.textContent = t + (counts[t] ? " " + counts[t] : "");
          b.title = state.tags.indexOf(t) >= 0 ? "取消筛选：" + t : "按标签筛选：" + t;
          b.onclick = function () {
            var i = state.tags.indexOf(t);
            if (i >= 0) state.tags.splice(i, 1);
            else state.tags.push(t);
            applyFilter();
          };
          box.append(b);
        });
        filterBar.append(box);
      }

      // 正负向筛选：沿用原库的筛选维度，只是从下拉改成与标签同排的控件
      var polWrap = el("label", "jsb-pl-filterbar__polarity");
      polWrap.append(el("span", "jsb-pl-filterbar__label", "正负向"));
      var polSel = el("select", "jsb-pl-tag");
      polSel.setAttribute("aria-label", "按正负向筛选");
      [
        ["", "全部"],
        ["positive", "仅正向"],
        ["negative", "仅负向"],
      ].forEach(function (pair) {
        var o = document.createElement("option");
        o.value = pair[0];
        o.textContent = pair[1];
        polSel.append(o);
      });
      polSel.value = state.polarity;
      polSel.onchange = function () {
        state.polarity = polSel.value;
        renderSidebar();
        applyFilter();
      };
      polWrap.append(polSel);
      filterBar.append(polWrap);
      filterBar.hidden = false;
    }

    /* ---------- 结果摘要 ---------- */
    function renderSummary() {
      summary.innerHTML = "";
      var shown = Math.min(state.page * PL_PAGE_SIZE, filtered.length);
      var text = "共 " + filtered.length + " 条";
      if (filtered.length > shown) text += "，已显示 " + shown + " 条";
      if (state.q) text += '　搜索：' + state.q;
      if (state.favOnly) text += '　仅收藏';
      if (state.recentOnly) text += '　最近使用';
      summary.append(el("span", "", text));
      if (state.viewMode === "goals" && state.goalId && promptGoalSearch) {
        var activeGoal = promptGoalSearch.scenarios.find(function (scenario) { return scenario.id === state.goalId; });
        if (activeGoal) {
          summary.append(el("span", "jsb-pl-summary__hint", "任务目标：" + activeGoal.label));
          var changeGoal = el("button", "jsb-pl-summary__clear", "换一个目标");
          changeGoal.type = "button";
          changeGoal.onclick = function () {
            state.goalId = "";
            state.q = "";
            search.value = "";
            searchClear.hidden = true;
            if (searchTimer) clearTimeout(searchTimer);
            applyFilter();
          };
          summary.append(changeGoal);
        }
      }
      if (state.tags.length) {
        summary.append(el("span", "jsb-pl-summary__hint", "标签（同时满足）：" + state.tags.join(" · ")));
        var clearTags = el("button", "jsb-pl-summary__clear", "清空标签");
        clearTags.type = "button";
        clearTags.onclick = function () {
          state.tags = [];
          applyFilter();
        };
        summary.append(clearTags);
      }
      var addBtn = el("button", "jsb-pl-summary__add", "＋ 新增");
      addBtn.type = "button";
      addBtn.title = "新增自定义提示词";
      addBtn.onclick = function () {
        var categoryId = isPhotoCategory(state.category) ? state.category : state.composerCategory;
        var prefill = state.group === "photo-workflow" ? { group: "photo-workflow", categoryId: categoryId } : null;
        openPromptEditor(null, refresh, prefill);
      };
      summary.append(addBtn);
    }

    /* ---------- 卡片网格 ---------- */
    function isFav(id) {
      return favs.indexOf(id) >= 0;
    }
    function toggleFav(it, after) {
      var i = favs.indexOf(it.id);
      if (i >= 0) favs.splice(i, 1);
      else favs.push(it.id);
      saveFavorites(favs).then(function () {
        toast(i >= 0 ? "已取消收藏" : "已收藏");
        if (after) after();
      });
    }
    function recordPromptRecents(ids) {
      var seen = {};
      var next = [];
      ids.slice().reverse().concat(recents).forEach(function (id) {
        if (typeof id !== "string" || seen[id]) return;
        seen[id] = true;
        next.push(id);
      });
      recents = next.slice(0, 50);
      savePromptRecents(recents).then(function () {
        renderSidebar();
        if (state.recentOnly) applyFilter();
      });
    }
    function applyPromptToTextarea(ta, content, mode, usedItemIds) {
      var cur = (ta.value || "").trim();
      var next;
      if (mode === "replace" || !cur) next = content;
      else next = cur.replace(/[,，\s]+$/, "") + ", " + content;
      const recipe=items.find(it=>it.id===usedItemIds?.[0])?.history;
      if((recipe || usedItemIds?.[0]==="adhoc") && globalThis.__hjTransferUI) {
        void globalThis.__hjTransferUI.preview(nodeIdOf(ta),transferApi,next,recipe,()=>{
          if(!ta.isConnected || (ta.value||"").trim()!==cur)throw Error("任务或正文已变更，请重新应用");
          setNativeValue(ta,next);ta.focus();recordPromptRecents((usedItemIds||[]).filter(id=>id!=="adhoc"));toast("正文已写入，请核对本次图片");
        }).catch(error=>alert(error.message));
        return true;
      }
      setNativeValue(ta, next);
      ta.focus();
      toast(mode === "replace" ? "已替换选中任务的提示词" : "已追加到选中任务");
      if (Array.isArray(usedItemIds) && usedItemIds.length) recordPromptRecents(usedItemIds);
      return true;
    }
    function writeToSelectedTask(content, mode, usedItemIds, options) {
      options = options && typeof options === "object" ? options : {};
      var ta = findSelectedTaskPrompt(state.targetNodeId);
      if (!ta) {
        alert("请先在画布上选中一个任务节点");
        return false;
      }
      var varApi = globalThis.__jsbPromptVariables;
      if (
        !options.skipVariables &&
        varApi &&
        typeof varApi.extractVariables === "function" &&
        typeof varApi.openVariableModal === "function" &&
        varApi.extractVariables(content).length > 0
      ) {
        varApi.openVariableModal({
          content: content,
          mode: mode,
          title: options.title || "",
          onConfirm: function (filledText) {
            applyPromptToTextarea(ta, filledText, mode, usedItemIds);
          },
          onSkip: function (rawText) {
            applyPromptToTextarea(ta, rawText, mode, usedItemIds);
          }
        });
        return true;
      }
      return applyPromptToTextarea(ta, content, mode, usedItemIds);
    }

    function makeCard(it) {
      var card = el("article", "jsb-pl-card");

      var top = el("div", "jsb-pl-card__top");
      var title = el("h4", "jsb-pl-card__title", it.title);
      title.title = it.title;
      var favBtn = el("button", "jsb-pl-card__fav" + (isFav(it.id) ? " is-on" : ""), isFav(it.id) ? "★" : "☆");
      favBtn.type = "button";
      favBtn.title = isFav(it.id) ? "取消收藏" : "收藏";
      favBtn.setAttribute("aria-label", favBtn.title);
      favBtn.onclick = function () {
        toggleFav(it, function () {
          renderSidebar();
          rendered = 0; // 星标变了，整页重渲染
          renderGrid();
        });
      };
      if(it.suggestion) {
        favBtn.textContent="另存";favBtn.title="保存建议为配方";favBtn.onclick=()=>openDetail(it);
      }
      top.append(title, favBtn);

      // 没有简介时退回展示提示词内容本身（超出两行由 line-clamp 截断），
      // 比显示「暂无简介」有用得多，用户自建条目通常只填了内容。
      var desc = el("p", "jsb-pl-card__desc", it.useWhen || it.desc || it.content || "（空条目）");

      var tags = el("div", "jsb-pl-card__tags");
      tags.append(chip(it.category, "cat"));
      tags.append(chip(STRENGTH_LABEL[it.strength] || it.strength, "strength"));
      if (it.polarity === "negative") tags.append(chip("负向", "negative"));
      (it.tags || []).slice(0, 3).forEach(function (t) {
        tags.append(chip(t, "tag"));
      });

      var ops = el("div", "jsb-pl-card__ops");
      var bCopy = el("button", "jsb-pl-card__op", "复制");
      var bDetail = el("button", "jsb-pl-card__op", "详情");
      var goalResult = state.viewMode === "goals";
      var bAdd = el("button", "jsb-pl-card__op jsb-pl-card__op--primary", goalResult ? "追加到任务" : "追加");
      var bRep = el("button", "jsb-pl-card__op", goalResult ? "替换提示词" : "替换");
      [bCopy, bDetail, bAdd, bRep].forEach(function (b) {
        b.type = "button";
      });
      bCopy.title = "一键复制提示词内容";
      bDetail.title = "查看完整内容、示例与相关推荐";
      bAdd.title = "拼到选中任务现有提示词后面（自动补逗号）";
      bRep.title = "整体覆盖选中任务的提示词";
      bCopy.onclick = function () {
        copyText(it.content);
      };
      bDetail.onclick = function () {
        openDetail(it);
      };
      bAdd.onclick = function () {
        writeToSelectedTask(it.content, "append", [it.id]);
      };
      bRep.onclick = function () {
        writeToSelectedTask(it.content, "replace", [it.id]);
      };
      if (goalResult) ops.append(bDetail, bAdd, bRep);
      else ops.append(bCopy, bDetail, bAdd, bRep);

      if (it.history?.sample)desc.prepend(globalThis.__hjRecipes.image(it.history.sample,it.title));
      const missing=state.q && !it.suggestion && promptGoalSearch?.missing?.(it,state.q);
      if (missing?.length) {
        const note=chip("未匹配 · "+missing.join("、"),"negative");note.title=note.textContent;tags.prepend(note);
      } else tags.prepend(chip(it.history?"历史配方":it.suggestion?"组合建议":it.group==="atom"?"可组合短语":"模板","tag"));
      card.append(top, desc, tags, ops);
      return card;
    }

    // rendered === 0 表示「从头开始」：由 applyFilter 与收藏切换置位，
    // 只增补缺失的那一段，避免每次翻页重建整个网格。
    function renderGrid() {
      if (rendered === 0) grid.innerHTML = "";
      var n = Math.min(state.page * PL_PAGE_SIZE, filtered.length);
      for (; rendered < n; rendered++) grid.append(makeCard(filtered[rendered]));
      emptyEl.hidden = filtered.length > 0;
      var rest = filtered.length - n;
      moreWrap.hidden = rest <= 0;
      if (rest > 0) moreBtn.textContent = "加载更多（还有 " + rest + " 条）";
    }
    function loadMore() {
      if (state.page * PL_PAGE_SIZE >= filtered.length) return;
      state.page += 1;
      renderGrid();
      renderSummary();
    }
    moreBtn.onclick = loadMore;
    // 滚到底自动加载下一页（scroll 事件只在用户滚动时触发，不会连锁触发）
    content.addEventListener("scroll", function () {
      if (content.scrollTop + content.clientHeight >= content.scrollHeight - 120) loadMore();
    });

    /* ---------- 详情预览 ---------- */
    function openDetail(it) {
      detail.innerHTML = "";
      var box = el("div", "jsb-pl-detail__panel");

      var head = el("div", "jsb-pl-detail__head");
      head.append(el("h4", "jsb-pl-detail__title", it.title));
      var dClose = el("button", "jsb-pl-detail__close", "关闭");
      dClose.type = "button";
      dClose.onclick = closeDetail;
      head.append(dClose);

      var meta = el("div", "jsb-pl-detail__meta");
      meta.append(chip(it.category, "cat"));
      meta.append(chip(STRENGTH_LABEL[it.strength] || it.strength, "strength"));
      if (it.polarity === "negative") meta.append(chip("负向", "negative"));
      (it.tags || []).forEach(function (t) {
        meta.append(chip(t, "tag"));
      });

      var body = el("div", "jsb-pl-detail__body");
      if (it.desc) body.append(el("p", "jsb-pl-detail__desc", it.desc));

      body.append(el("div", "jsb-pl-detail__label", "提示词内容"));
      var code = el("pre", "jsb-pl-detail__code", it.content);
      code.title = "点击全选，方便手动复制";
      code.onclick = function () {
        var r = document.createRange();
        r.selectNodeContents(code);
        var s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      };
      body.append(code);
      if(it.suggestion || it.group==="recipe" || isCustomPromptItem(it))globalThis.__hjRecipes?.detail(body,it,items,saveSuccessRecipe);

      if (it.useWhen) {
        body.append(el("div", "jsb-pl-detail__label", "何时用"));
        body.append(el("p", "jsb-pl-detail__text", it.useWhen));
      }
      if (it.example) {
        body.append(el("div", "jsb-pl-detail__label", "完整示例"));
        body.append(el("pre", "jsb-pl-detail__example", it.example));
      }
      var cat = PROMPT_LIB_CATEGORIES.find(function (c) {
        return c.id === it.categoryId;
      });
      if (cat && ((cat.guidance || []).length || (cat.pitfalls || []).length)) {
        body.append(el("div", "jsb-pl-detail__label", "分类用法 · " + cat.name));
        (cat.guidance || []).forEach(function (t) {
          body.append(el("div", "jsb-pl-detail__guide", "→ " + t));
        });
        (cat.pitfalls || []).forEach(function (t) {
          body.append(el("div", "jsb-pl-detail__guide is-warn", "✗ " + t));
        });
      }
      if (it.seeAlso && it.seeAlso.length) {
        body.append(el("div", "jsb-pl-detail__label", "相关词条"));
        var rel = el("div", "jsb-pl-detail__meta");
        it.seeAlso.forEach(function (rid) {
          var other = items.find(function (x) {
            return x.id === rid;
          });
          if (!other) return;
          var b = el("button", "jsb-pl-chip jsb-pl-chip--tag", other.title);
          b.type = "button";
          b.onclick = function () {
            openDetail(other);
          };
          rel.append(b);
        });
        body.append(rel);
      }

      var ops = el("div", "jsb-pl-detail__ops");
      var bCopy = el("button", "jsb-pl-btn", "复制");
      var bAdd = el("button", "jsb-pl-btn", "追加到任务");
      var bRep = el("button", "jsb-pl-btn", "替换任务提示词");
      var bEdit = el("button", "jsb-pl-btn", "编辑");
      var bDel = el("button", "jsb-pl-btn jsb-pl-btn--danger", "删除");
      [bCopy, bAdd, bRep, bEdit, bDel].forEach(function (b) {
        b.type = "button";
      });
      bCopy.onclick = function () {
        copyText(it.content);
      };
      bAdd.onclick = function () {
        writeToSelectedTask(it.content, "append", [it.id]);
      };
      bRep.onclick = function () {
        writeToSelectedTask(it.content, "replace", [it.id]);
      };
      bEdit.onclick = function () {
        openPromptEditor(it, refresh);
      };
      bDel.onclick = function () {
        if (!confirm("确定删除「" + it.title + "」？")) return;
        loadPromptLibrary()
          .then(function (l) {
            return savePromptLibrary(
              l.items.filter(function (i) {
                return i.id !== it.id;
              })
            );
          })
          .then(function () {
            closeDetail();
            return refresh();
          });
      };
      ops.append(bCopy, bAdd, bRep, bEdit, bDel);
      if (it.suggestion || it.history) bEdit.remove();
      if (it.suggestion) bDel.remove();

      box.append(head, meta, body, ops);
      detail.append(box);
      detail.hidden = false;
    }
    function closeDetail() {
      detail.hidden = true;
      detail.innerHTML = "";
    }
    detail.addEventListener("click", function (e) {
      if (e.target === detail) closeDetail();
    });

    /* ---------- 新增 / 编辑弹窗 ---------- */
    function openPromptEditor(item, afterSave, prefill) {
      var mask = el("div", "jsb-pl-mask");
      var box = el("div", "jsb-pl-modal");
      box.append(el("h3", "jsb-pl-modal__title", item ? "编辑提示词" : "新增提示词"));

      function field(labelText, control) {
        var f = el("label", "jsb-pl-field");
        f.append(el("span", "jsb-pl-field__label", labelText), control);
        return f;
      }

      var gSel = el("select", "jsb-pl-input");
      PROMPT_LIB_GROUPS.forEach(function (g) {
        var o = document.createElement("option");
        o.value = g.id;
        o.textContent = g.name;
        gSel.append(o);
      });
      var cSel = el("select", "jsb-pl-input");
      function syncCats() {
        cSel.innerHTML = "";
        PROMPT_LIB_CATEGORIES.filter(function (c) {
          return c.group === gSel.value;
        }).forEach(function (c) {
          var o = document.createElement("option");
          o.value = c.id;
          o.textContent = c.name;
          cSel.append(o);
        });
      }
      gSel.onchange = syncCats;

      var titleIn = el("input", "jsb-pl-input");
      titleIn.placeholder = "短名（如：三分法 / 85mm）";
      var descIn = el("input", "jsb-pl-input");
      descIn.placeholder = "一句话简介：它做什么";
      var contentIn = el("textarea", "jsb-pl-textarea");
      contentIn.placeholder = "提示词内容，可用 {产品} {卖点} 等占位符";
      var whenIn = el("input", "jsb-pl-input");
      whenIn.placeholder = "使用时机（可选）";
      var exIn = el("textarea", "jsb-pl-textarea");
      exIn.placeholder = "完整示例（可选，建议填写）";
      var tagIn = el("input", "jsb-pl-input");
      tagIn.placeholder = "标签，用空格分隔（可选）";

      if (item) {
        gSel.value = item.group || PROMPT_LIB_GROUPS[0].id;
        syncCats();
        cSel.value = item.categoryId || "";
        titleIn.value = item.title || "";
        descIn.value = item.desc || "";
        contentIn.value = item.content || "";
        whenIn.value = item.useWhen || "";
        exIn.value = item.example || "";
        tagIn.value = (item.tags || []).join(" ");
      } else if (prefill) {
        gSel.value = prefill.group || PROMPT_LIB_GROUPS[0].id;
        syncCats();
        cSel.value = prefill.categoryId || "";
        titleIn.value = prefill.title || "";
        descIn.value = prefill.desc || "";
        contentIn.value = prefill.content || "";
        whenIn.value = prefill.useWhen || "";
        exIn.value = prefill.example || "";
        tagIn.value = (prefill.tags || []).join(" ");
      } else {
        syncCats();
      }

      var ops = el("div", "jsb-pl-modal__ops");
      var cancel = el("button", "jsb-pl-btn", "取消");
      var ok = el("button", "jsb-pl-btn jsb-pl-btn--primary", "保存");
      cancel.type = "button";
      ok.type = "button";
      cancel.onclick = function () {
        mask.remove();
      };
      ok.onclick = function () {
        var title = titleIn.value.trim();
        var content = contentIn.value.trim();
        if (!title || !content) {
          alert("短名和内容不能为空");
          return;
        }
        var cat = PROMPT_LIB_CATEGORIES.find(function (c) {
          return c.id === cSel.value;
        });
        var patch = {
          group: gSel.value,
          categoryId: cSel.value,
          category: cat ? cat.name : cSel.value,
          title: title,
          desc: descIn.value.trim(),
          content: content,
          useWhen: whenIn.value.trim(),
          example: exIn.value.trim(),
          tags: tagIn.value.trim() ? tagIn.value.trim().split(/\s+/) : [],
          strength: cat ? cat.strengthDefault : "accent",
          polarity: "positive",
          photoCategoryId: gSel.value === "photo-workflow" ? cSel.value : "",
          photoGroupId: item && item.group === "photo-workflow" && item.categoryId === cSel.value ? item.photoGroupId || "" : "",
          updatedAt: Date.now(),
        };
        loadPromptLibrary()
          .then(function (l) {
            if (item) {
              var idx = l.items.findIndex(function (i) {
                return i.id === item.id;
              });
              if (idx >= 0) l.items[idx] = Object.assign({}, l.items[idx], patch);
            } else {
              l.items.push(Object.assign({ id: "usr." + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, patch));
            }
            return savePromptLibrary(l.items);
          })
          .then(function () {
            mask.remove();
            closeDetail();
            return refresh();
          })
          .then(function () {
            if (afterSave) afterSave();
          });
      };
      ops.append(cancel, ok);

      box.append(
        field("所属分组", gSel),
        field("分类", cSel),
        field("短名", titleIn),
        field("简介", descIn),
        field("提示词内容", contentIn),
        field("使用时机", whenIn),
        field("完整示例", exIn),
        field("标签", tagIn),
        ops
      );
      mask.append(box);
      mask.addEventListener("click", function (e) {
        if (e.target === mask) mask.remove();
      });
      document.body.append(mask);
      titleIn.focus();
    }

    /* ---------- 数据刷新 ---------- */
    function refresh() {
      return Promise.all([loadPromptLibrary(), loadFavorites(), loadPromptRecents(), loadPhotoPromptCategoryOrder()]).then(function (r) {
        items = r[0].items;
        favs = r[1];
        recents = r[2];
        hSub.textContent = "共 " + items.length + " 条 · 选任务节点后「追加」或「替换」";
        renderSidebar();
        applyFilter();
      });
    }

    exportBackupBtn.onclick = function () {
      Promise.all([loadPromptLibrary(), loadFavorites()]).then(function (r) {
        var officialIds = Object.create(null);
        PROMPT_LIB_DEFAULTS.forEach(function (item) { officialIds[item.i || item.id] = true; });
        var customItems = r[0].items.filter(function (item) { return item && item.id && !officialIds[item.id]; });
        var data = {
          format: "huajing-prompt-library",
          version: 2,
          app: "画境 AI 画布",
          exportedAt: new Date().toISOString(),
          promptLibraryVersion: PROMPT_LIB_VERSION,
          categoryOrder: PHOTO_PROMPT_CATEGORY_ORDER.slice(),
          customItems: customItems.filter(function (item) { return item.group !== "recipe"; }).map(promptBackupItem),
          recipes: customItems.filter(function (item) { return item.group === "recipe"; }).map(promptBackupItem),
          favorites: Array.from(new Set(r[1].filter(function (id) { return typeof id === "string" && id.trim() && id.length <= 200; }))),
        };
        var blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        var url = URL.createObjectURL(blob);
        return chrome.downloads.download({
          url: url,
          filename: "画境提示词库备份-" + new Date().toISOString().slice(0, 10) + ".json",
          saveAs: true,
        }).then(function () {
          setTimeout(function () { URL.revokeObjectURL(url); }, 15000);
          alert("提示词库备份已导出");
        }, function (error) {
          URL.revokeObjectURL(url);
          throw error;
        });
      }).catch(function (error) {
        alert("导出失败：" + ((error && error.message) || error));
      });
    };
    importBackupBtn.onclick = function () { backupFileInput.click(); };
    backupFileInput.onchange = function () {
      var file = backupFileInput.files && backupFileInput.files[0];
      backupFileInput.value = "";
      if (!file) return;
      var reader = new FileReader();
      reader.onerror = function () { alert("读取备份文件失败"); };
      reader.onload = function () {
        var backup;
        try {
          backup = validatePromptBackup(JSON.parse(String(reader.result || "").replace(/^\uFEFF/, "")));
        } catch (error) {
          alert("无法导入：" + ((error && error.message) || error));
          return;
        }
        Promise.all([loadPromptLibrary(), loadFavorites()]).then(function (r) {
          var officialIds = Object.create(null);
          PROMPT_LIB_DEFAULTS.forEach(function (item) { officialIds[item.i || item.id] = true; });
          var merged = r[0].items.slice();
          var added = 0;
          var updated = 0;
          var skipped = 0;
          const conflicts=backup.items.filter(i=>!officialIds[i.id] && merged.some(x=>x.id===i.id)).length;
          const ignored=backup.items.filter(i=>officialIds[i.id]).length;
          const preview="新增 "+(backup.items.length-conflicts-ignored)+" 条，冲突 "+conflicts+" 条，跳过内置项 "+ignored+" 条。收藏将合并。";
          const choice=conflicts?prompt(preview+"\n输入 1 保留本地，2 另存新版，3 用备份替换冲突项。","1"):(confirm(preview+" 继续导入？")?"1":null);
          if (!["1","2","3"].includes(choice))return;
          const remapped=new Map();
          backup.items.forEach(function (item) {
            if (officialIds[item.id]) { skipped += 1; return; }
            var index = merged.findIndex(function (current) { return current.id === item.id; });
            if(index>=0 && choice==="1"){skipped++;return;}
            if(index>=0 && choice==="2"){
              const id="usr."+crypto.randomUUID();
              remapped.set(item.id,id);
              const old=merged[index],family=old.history?.family||old.id;
              const revision=1+Math.max(1,...merged.filter(x=>x.history?.family===family).map(x=>x.history.revision));
              merged.push({...item,id,title:(item.title+" · 导入副本").slice(0,300),
                ...(item.group==="recipe"?{history:{roles:[],...item.history,family,revision}}:{})});added++;return;
            }
            if (index >= 0) { merged[index] = item; updated += 1; }
            else { merged.push(item); added += 1; }
          });
          var favoriteIds = new Set(r[1]);
          backup.favorites.forEach(function (id) { favoriteIds.add(remapped.get(id)||id); });
          return snapshotLibrary().then(()=>chrome.storage.local.set({
            [PROMPT_LIB_KEY]: { version: PROMPT_LIB_VERSION, items: merged },
            [PROMPT_FAV_KEY]: Array.from(favoriteIds),
            ...(backup.categoryOrder ? { [PHOTO_PROMPT_ORDER_KEY]: backup.categoryOrder } : {}),
          })).then(function () {
            return refresh().then(function () {
              alert("导入完成：新增 " + added + " 条，更新 " + updated + " 条，合并 " + backup.favorites.length +
                " 个收藏" + (skipped ? "；忽略 " + skipped + " 条冲突数据" : ""));
            });
          });
        }).catch(function (error) {
          alert("导入失败：" + ((error && error.message) || error));
        });
      };
      reader.readAsText(file, "utf-8");
    };

    /* ---------- 事件绑定 ---------- */
    var searchTimer = null;
    search.oninput = function () {
      searchClear.hidden = !search.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        state.q = search.value.trim().toLowerCase();
        renderSidebar();
        applyFilter();
      }, 160);
    };
    searchClear.onclick = function () {
      search.value = "";
      searchClear.hidden = true;
      state.q = "";
      renderSidebar();
      applyFilter();
      search.focus();
    };
    panel.__jsbPromptLibraryOpen = function (nextOptions) {
      nextOptions = nextOptions && typeof nextOptions === "object" ? nextOptions : {};
      var nextTarget = Object.prototype.hasOwnProperty.call(nextOptions, "targetNodeId")
        ? String(nextOptions.targetNodeId || "").trim()
        : "";
      if (nextTarget !== state.targetNodeId) state.selectedPhrases = [];
      state.targetNodeId = nextTarget;
      if (nextOptions.mode === "phrase-composer") {
        var nextCategory = isPhotoCategory(nextOptions.categoryId) ? nextOptions.categoryId : "retouch";
        state.viewMode = "composer";
        state.group = "photo-workflow";
        state.category = nextCategory;
        state.composerCategory = nextCategory;
        state.q = "";
        state.tags = [];
        state.favOnly = false;
        state.recentOnly = false;
        search.value = "";
        searchClear.hidden = true;
        if (searchTimer) clearTimeout(searchTimer);
      }
      renderSidebar();
      applyFilter();
    };
    document.addEventListener("keydown", panelKeydown);

    document.body.append(panel);
    if (window.__jsbUiSyncPanels) window.__jsbUiSyncPanels();
    refresh().then(function () {
      search.focus();
    });
  }

  globalThis.__jsbOpenPromptLibraryPanel = openPromptLibraryPanel;
  globalThis.__jsbSavePromptFromTask = function (nodeId) {
    var ta = findSelectedTaskPrompt(nodeId);
    var cur = ta ? String(ta.value || "").trim() : "";
    if (!cur) {
      toast("该任务节点还没有填写提示词");
      return false;
    }
    var panel = openPromptLibraryPanel({ targetNodeId: nodeId });
    var btn = panel && panel.querySelector(".jsb-pl-btn--accent");
    if (btn) btn.click();
    return true;
  };

  function injectPromptLibButton(actions) {
    if (actions.querySelector("#jsb-prompt-lib")) return;
    var btn = document.createElement("button");
    btn.id = "jsb-prompt-lib";
    btn.type = "button";
    btn.className = "topbar-tool-button";
    btn.textContent = "提示词库";
    btn.title = "镜头·灯光·画质·食品烘焙·电商话术；可搜索、按分类与标签筛选、收藏，并可追加到选中的任务节点";
    Object.assign(btn.style, { cursor: "pointer" });
    btn.onclick = function () {
      openPromptLibraryPanel();
    };
    actions.prepend(btn);
  }

  function scan(roots = [], full = false) {
    if (full) {
      if (globalThis.__hjRecipes) document.querySelectorAll(".media-node.result-node,.text-result-node").forEach(injectRecipe);
      document.querySelectorAll(".media-node:not(.result-node)").forEach(injectDownloadButton);
      document.querySelectorAll(".task-card").forEach(injectAiProviderSelect);
      document.querySelectorAll(".task-card").forEach(injectMirrorSelect);
      document.querySelectorAll(".task-card").forEach(injectRefModeSelect);
      document.querySelectorAll(".task-card").forEach(injectAspectVariantButton);
    } else {
      roots.forEach((root) => {
        if (root.nodeType !== Node.ELEMENT_NODE) return;
        const resultSelector=".media-node.result-node,.text-result-node";
        if(globalThis.__hjRecipes) {
          if(root.matches(resultSelector))injectRecipe(root);
          root.querySelectorAll?.(resultSelector).forEach(injectRecipe);
        }
        if (root.matches(".media-node:not(.result-node)")) injectDownloadButton(root);
        if (root.matches(".task-card")) {
          injectAiProviderSelect(root);
          injectMirrorSelect(root);
          injectRefModeSelect(root);
          injectAspectVariantButton(root);
        }
        root.querySelectorAll?.(".media-node:not(.result-node)").forEach(injectDownloadButton);
        root.querySelectorAll?.(".task-card").forEach((card) => {
          injectAiProviderSelect(card);
          injectMirrorSelect(card);
          injectRefModeSelect(card);
          injectAspectVariantButton(card);
        });
      });
    }
    injectTopbarTools();
  }

  function observe() {
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("canvasHooks", (context) => scan(context.roots || [], false), {
        selectors: [".topbar-actions", ".media-node", ".task-card", ".text-result-node"]
      });
      window.addEventListener("load", () => scan([], true), { once: true });
      scan([], true);
      return;
    }
    let scanFrame = 0;
    let scanRoots = [];
    let fullScan = false;
    const scheduleScan = (records = [], forceFull = false) => {
      fullScan = fullScan || forceFull;
      for (const record of records) {
        for (const node of record.addedNodes || []) {
          if (node.nodeType === Node.ELEMENT_NODE) scanRoots.push(node);
        }
      }
      if (scanFrame) return;
      scanFrame = window.requestAnimationFrame(() => {
        scanFrame = 0;
        const roots = scanRoots;
        const currentFullScan = fullScan;
        scanRoots = [];
        fullScan = false;
        scan(roots, currentFullScan);
      });
    };
    const mo = new MutationObserver((records) => scheduleScan(records));
    mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
    window.addEventListener("load", () => scheduleScan([], true), { once: true });
    scheduleScan([], true);
  }

  function refreshTaskSetting(key) {
    const match = /^(taskAiProvider|taskMirror|taskRefMode):(.+)$/.exec(key);
    if (!match) return;
    const taskId = match[2];
    const card = [...document.querySelectorAll(".task-card")].find((candidate) => nodeIdOf(candidate) === taskId);
    if (!card) return;
    const selector = match[1] === "taskAiProvider"
      ? 'select[aria-label="任务生图平台"]'
      : match[1] === "taskMirror" ? 'select[aria-label="任务镜像网址"]' : 'select[aria-label="参考图来源"]';
    const select = card.querySelector(selector);
    if (!select) return;
    chrome.storage.local.get(key).then((stored) => {
      const value = stored[key] || "";
      select.value = match[1] === "taskAiProvider"
        ? (AI_PROVIDER_OPTIONS.some((provider) => provider.id === value) ? value : "")
        : match[1] === "taskMirror"
          ? (MIRRORS.some((mirror) => mirror.id === value) ? value : "")
          : (value === "global" ? "global" : "");
      if (match[1] === "taskAiProvider") select.dispatchEvent(new Event("jsb-provider-restored"));
    }).catch(() => {});
  }

  function previewBrowserTask({ id, prompt, images, mode, target }) {
    const dialog = document.createElement("dialog");
    Object.assign(dialog.style, {
      width: "min(550px, 85vw)", maxHeight: "80vh", overflow: "auto", padding: "22px",
      background: "#18212c", border: "1px solid #3d5369", borderRadius: "16px", color: "#e4eff7",
      boxShadow: "0 20px 75px #0009", font: "14px/1.65 system-ui"
    });
    const add = (tag, text = "") => {
      const el = document.createElement(tag);
      el.textContent = text;
      dialog.append(el);
      return el;
    };
    add("strong", "Gemini 官网联动  ·  " + (mode === "image" ? "生图" : "对话") + "  ·  " + id.slice(0, 8));
    const link = add("a", target.endsWith("/app") ? "打开官网新对话 ↗" : "打开原会话 ↗  " + target);
    Object.assign(link.style, { display: "block", color: "#95d5ff", overflowWrap: "anywhere" });
    link.href = target;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const draft = add("pre", prompt);
    Object.assign(draft.style, { whiteSpace: "pre-wrap", overflowWrap: "anywhere", background: "#111820",
      borderRadius: "8px", maxHeight: "26vh", overflow: "auto", padding: "12px", fontFamily: "inherit" });
    add("div", "参考图 · " + images.length + " 张");
    for (const file of images) {
      const image = add("img");
      image.src = "data:" + file.mimeType + ";base64," + file.base64;
      Object.assign(image.style, { width: "80px", height: "80px", margin: "4px", objectFit: "contain" });
    }
    add("p", "请核对内容。确认后，在已登录的 Chrome 或 Edge 打开对应会话，点击画境扩展，按上方编号接收。请在官网自行发送。");
    const ok = add("button", "确认准备");
    const cancel = add("button", "取消联动");
    async function decide(approved) {
      if (ok.disabled) return;
      ok.disabled = cancel.disabled = true;
      try {
        await globalThis.jsbDesktop.geminiBrowser("decision", { id, approved });
        if (approved) toast("请在 Gemini 官网点击画境扩展，接收 " + id.slice(0, 8));
      } catch (error) { toast(error.message || "确认失败，请检查任务"); }
      dialog.close();
      dialog.remove();
    }
    for (const button of [ok, cancel]) {
      button.type = "button";
      Object.assign(button.style, { padding: "9px 15px", marginRight: "8px", cursor: "pointer",
        border: "0", borderRadius: "7px", background: button === ok ? "#216fc8" : "#354252", color: "white" });
      button.onclick = () => void decide(button === ok);
    }
    dialog.oncancel = event => { event.preventDefault(); void decide(false); };
    document.body.append(dialog);
    dialog.showModal();
  }

  function init() {
    // desktop-bootstrap 是 head 中的 deferred module，可能在本脚本之后才注入 chrome。
    // 等桥接就绪后再初始化，避免顶层 guard 直接跳过整个 canvas hook。
    if (!globalThis.chrome?.storage?.local || !globalThis.chrome?.downloads) return;
    if (globalThis.chrome.runtime?.onMessage) {
      globalThis.chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if(message?.type==="HJ_TRANSFER_VIEW" && _sender?.id==="jsb-desktop" && !_sender.tab) {
          globalThis.__hjTransferUI?.receive(message);sendResponse({displayed:true});return false;
        }
        if (message?.type === "GEMINI_BROWSER_PREVIEW" && _sender?.geminiBrowser === true && _sender.id === "jsb-desktop") {
          previewBrowserTask(message);
          sendResponse({ displayed: true });
          return false;
        }
        if (message?.type === "IMPORT_ASPECT_VARIANT_IMAGE") {
          void importAspectVariantImage(message).then(sendResponse, (error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }));
          return true;
        }
        if (message?.type === "SHOW_ASPECT_VARIANT_TOAST") {
          sendResponse(showAspectVariantToast(message.message || "比例变体已完成"));
          return false;
        }
        return false;
      });
    }
    if (typeof globalThis.chrome.storage.local.get === "function") {
      void globalThis.chrome.storage.local.get("preferredAiProvider").then((stored) => {
        preferredAiProviderCache = typeof stored?.preferredAiProvider === "string" ? stored.preferredAiProvider : "";
        document.querySelectorAll('select[aria-label="任务生图平台"]').forEach((sel) => sel.dispatchEvent(new Event("jsb-provider-restored")));
      }).catch(() => {});
    }
    if (globalThis.chrome.storage.onChanged) {
      globalThis.chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== "local") return;
        if (changes.preferredAiProvider) {
          preferredAiProviderCache = typeof changes.preferredAiProvider.newValue === "string" ? changes.preferredAiProvider.newValue : "";
          document.querySelectorAll('select[aria-label="任务生图平台"]').forEach((sel) => sel.dispatchEvent(new Event("jsb-provider-restored")));
        }
        Object.keys(changes).forEach((key) => refreshTaskSetting(key));
      });
    }
    observe();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
