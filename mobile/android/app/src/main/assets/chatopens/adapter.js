(() => {
  "use strict";
  if (window.__huajingChatOpens) return;

  const sentTasks = new Set();
  const visible = (node) => !!node && !!(node.offsetWidth || node.offsetHeight || node.getClientRects().length);
  const textOf = (node) => (node?.innerText || node?.textContent || "").trim();
  const post = (message) => {
    if (window.huajingApp?.postMessage) window.huajingApp.postMessage(JSON.stringify(message));
  };

  function mode() {
    const candidates = [...document.querySelectorAll("button,[role=tab],[role=button]")]
      .filter(visible)
      .map((node) => ({ node, text: textOf(node).toLowerCase(), active: node.getAttribute("aria-pressed") === "true" || node.getAttribute("aria-selected") === "true" || /active|selected|current/.test(node.className || "") }));
    const chat = candidates.find((item) => item.active && /^(chat|聊天)$/.test(item.text));
    const work = candidates.find((item) => item.active && /^(work|工作)$/.test(item.text));
    if (chat && !work) return "chat";
    if (work && !chat) return "work";
    const chatLabels = candidates.filter((item) => /^(chat|聊天)$/.test(item.text));
    const workLabels = candidates.filter((item) => /^(work|工作)$/.test(item.text));
    if (chatLabels.length && !workLabels.length) return "chat";
    return null;
  }

  function editor() {
    const candidates = [...document.querySelectorAll("textarea,[contenteditable=true],[role=textbox]")].filter(visible);
    return candidates.find((node) => {
      const hint = `${node.getAttribute("placeholder") || ""} ${node.getAttribute("aria-label") || ""} ${node.getAttribute("data-placeholder") || ""}`.toLowerCase();
      return !/search|搜索/.test(hint) && !node.disabled && !node.readOnly;
    }) || null;
  }

  function editorText(node) {
    return node ? ("value" in node ? node.value : node.innerText || node.textContent || "") : "";
  }

  function setEditorText(node, value) {
    node.focus();
    if (node.isContentEditable || node.getAttribute("contenteditable") === "true" || node.getAttribute("role") === "textbox") {
      node.textContent = value;
    } else {
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value");
      if (descriptor?.set) descriptor.set.call(node, value);
      else node.value = value;
    }
    node.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function composerForm(node) {
    return node?.closest("form") || node?.parentElement?.parentElement?.parentElement || document;
  }

  function attachmentCount(node) {
    const scope = composerForm(node);
    return scope.querySelectorAll("img[data-testid*=attachment],img[alt*=upload],img[alt*=上传],[data-testid*=attachment],[data-testid*=file-preview]").length;
  }

  function sendButton(node) {
    const scope = composerForm(node);
    return [...scope.querySelectorAll("button,[role=button]")].find((button) => {
      const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("data-testid") || ""} ${textOf(button)}`.toLowerCase();
      return /send|submit|发送|提交/.test(label) && !/stop|停止/.test(label);
    }) || null;
  }

  function assistantTurns() {
    const primary = [...document.querySelectorAll('[data-message-author-role="assistant"]')];
    return primary.length ? primary : [...document.querySelectorAll('article[data-testid*=conversation-turn]')];
  }

  function inspect() {
    const input = editor();
    const send = sendButton(input);
    const loginRequired = !input && /log in|sign in|登录|注册/.test(document.body?.innerText?.toLowerCase() || "");
    const activeGeneration = [...document.querySelectorAll("button")].some((button) => visible(button) && /stop|停止/.test(`${button.getAttribute("aria-label") || ""} ${textOf(button)}`));
    const assistantTurnCount = assistantTurns().length;
    return {
      loginRequired,
      mode: mode(),
      composerReady: !!input,
      promptMatches: false,
      sendEnabled: !!send && !send.disabled && send.getAttribute("aria-disabled") !== "true",
      attachmentCount: attachmentCount(input),
      assistantTurnCount,
      generationActive: activeGeneration,
    };
  }

  function prepare(taskId, prompt, expectedAttachments) {
    const input = editor();
    if (!input) return { ok: false, error: "composer_not_found" };
    if (mode() !== "chat") return { ok: false, error: "chat_mode_not_confirmed" };
    setEditorText(input, prompt);
    const matches = editorText(input).trim() === prompt.trim();
    post({ type: "promptState", taskId, matches, length: editorText(input).length });
    if (!matches) return { ok: false, error: "prompt_verification_failed" };
    if (expectedAttachments > 0) {
      const fileInput = [...document.querySelectorAll('input[type="file"]')].find((node) => /image|\*/i.test(node.accept || ""));
      if (!fileInput) return { ok: false, error: "image_upload_not_found" };
      fileInput.click();
    }
    return { ok: true, promptMatches: matches, attachmentCount: attachmentCount(input) };
  }

  function verifiedState(taskId, prompt, expectedAttachments) {
    const state = inspect();
    state.promptMatches = !!editor() && editorText(editor()).trim() === prompt.trim();
    state.taskId = taskId;
    post({ type: "pageState", taskId, ...state });
    return state.mode === "chat" && !state.loginRequired && state.composerReady && state.promptMatches && state.attachmentCount === expectedAttachments && state.sendEnabled && !state.generationActive;
  }

  function inspectTask(taskId, prompt, expectedAttachments) {
    verifiedState(taskId, prompt, expectedAttachments);
    return inspectWithPrompt(prompt);
  }

  function inspectWithPrompt(prompt) {
    const state = inspect();
    const input = editor();
    state.promptMatches = !!input && editorText(input).trim() === prompt.trim();
    return state;
  }

  function submitOnce(taskId, prompt, expectedAttachments) {
    if (sentTasks.has(taskId) || !verifiedState(taskId, prompt, expectedAttachments)) return { ok: false, error: "send_gate_failed" };
    const button = sendButton(editor());
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return { ok: false, error: "send_disabled" };
    sentTasks.add(taskId);
    button.click();
    post({ type: "sendState", taskId, accepted: true, assistantTurnKey: String(assistantTurns().length) });
    return { ok: true };
  }

  async function capture(taskId, baselineAssistantTurn) {
    const turns = assistantTurns();
    const fresh = turns.slice(Math.max(0, Number(baselineAssistantTurn) || 0));
    const images = fresh.flatMap((turn) => [...turn.querySelectorAll("img")]).filter((image) => image.complete && image.naturalWidth > 0);
    if (!images.length) {
      post({ type: "pageError", taskId, code: "result_image_not_found" });
      return { ok: false, error: "result_image_not_found" };
    }
    for (let imageIndex = 0; imageIndex < images.length; imageIndex += 1) {
      const image = images[imageIndex];
      try {
        const response = await fetch(image.currentSrc || image.src, { credentials: "include" });
        if (!response.ok) throw new Error("image_fetch_failed");
        const blob = await response.blob();
        const mimeType = blob.type || "image/png";
        if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) throw new Error("unsupported_image_type");
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        const hash = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
        const deliveryId = `${taskId}-${baselineAssistantTurn}-${imageIndex}-${hash}`;
        const chunkBytes = 180 * 1024;
        const total = Math.ceil(bytes.length / chunkBytes);
        for (let index = 0; index < total; index += 1) {
          const chunk = bytes.subarray(index * chunkBytes, Math.min(bytes.length, (index + 1) * chunkBytes));
          let binary = "";
          for (let offset = 0; offset < chunk.length; offset += 1) binary += String.fromCharCode(chunk[offset]);
          post({ type: "resultChunk", taskId, deliveryId, mimeType, index, total, base64: btoa(binary) });
        }
      } catch (error) {
        post({ type: "pageError", taskId, code: "image_fetch_failed" });
      }
    }
    return { ok: true, count: images.length };
  }

  window.__huajingChatOpens = { inspect, inspectTask, prepare, submitOnce, capture };
  post({ type: "pageState", loginRequired: inspect().loginRequired, mode: mode(), composerReady: !!editor(), promptMatches: false, sendEnabled: false, attachmentCount: attachmentCount(editor()), assistantTurnCount: inspect().assistantTurnCount, generationActive: false });
})();
