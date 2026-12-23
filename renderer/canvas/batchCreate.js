(() => {
  "use strict";

  const BUTTON_ID = "jsb-batchcreate-button";
  const PANEL_SELECTOR = "[data-jsb-batchcreate-panel]";
  const CREATE_INTERVAL_MS = 250;
  const DRAFT_DB_NAME = "jsb-batch-drafts";
  const DRAFT_IMAGE_STORE = "images";
  const DRAFT_SAVE_DELAY_MS = 250;
  let toolbarButton;
  let creating = false;
  let sequentialCreating = false;
  let activeSequentialBatchId = "";
  let activeSequentialStatus = "";
  let scanQueued = false;
  const imageObjectTokens = new WeakMap();
  let nextImageObjectToken = 1;

  function policy() {
    return globalThis.__jsbBatchCreatePolicy;
  }

  function draftPolicy() {
    return globalThis.__jsbBatchDraftPolicy;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("草稿数据库请求失败"));
    });
  }

  function transactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("草稿数据库写入失败"));
      transaction.onabort = () => reject(transaction.error || new Error("草稿数据库写入已取消"));
    });
  }

  function openDraftDb() {
    if (!globalThis.indexedDB) return Promise.reject(new Error("当前浏览器不支持图片草稿存储"));
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DRAFT_DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DRAFT_IMAGE_STORE)) {
          request.result.createObjectStore(DRAFT_IMAGE_STORE, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("图片草稿数据库打开失败"));
    });
  }

  async function imageRecords(projectId) {
    const db = await openDraftDb();
    try {
      const transaction = db.transaction(DRAFT_IMAGE_STORE, "readonly");
      const records = await requestResult(transaction.objectStore(DRAFT_IMAGE_STORE).getAll());
      return records
        .filter((record) => record?.projectId === projectId && record.blob)
        .sort((left, right) => left.index - right.index);
    } finally {
      db.close();
    }
  }

  async function replaceImageRecords(projectId, files) {
    const db = await openDraftDb();
    try {
      const transaction = db.transaction(DRAFT_IMAGE_STORE, "readwrite");
      const done = transactionDone(transaction);
      const store = transaction.objectStore(DRAFT_IMAGE_STORE);
      const existing = await requestResult(store.getAll());
      existing.filter((record) => record?.projectId === projectId).forEach((record) => store.delete(record.key));
      files.forEach((file, index) => store.put({
        key: `${projectId}:${index}`,
        projectId,
        index,
        blob: file,
        name: file.name || `参考图-${index + 1}`,
        type: file.type || "image/png",
        lastModified: file.lastModified || Date.now()
      }));
      await done;
    } finally {
      db.close();
    }
  }

  function imageSignature(files) {
    return files.map((file) => {
      let token = imageObjectTokens.get(file);
      if (!token) {
        token = String(nextImageObjectToken++);
        imageObjectTokens.set(file, token);
      }
      return [token, file.name, file.size, file.type, file.lastModified].join("|");
    }).join("\n");
  }

  function collectDraft(panel) {
    return draftPolicy()?.normalizeDraft({
      batchText: panel.querySelector("[data-jsb-batchcreate-input]")?.value || "",
      unifiedRatio: panel.querySelector("[data-jsb-batchcreate-unified]")?.value || "",
      autoRun: panel.querySelector("[data-jsb-batchcreate-auto]")?.checked === true,
      directPrompt: panel.querySelector("[data-jsb-sequential-prompt]")?.value || "",
      sequentialRatio: panel.querySelector("[data-jsb-sequential-ratio]")?.value || "auto",
      quantity: panel.querySelector("[data-jsb-sequential-quantity]")?.value || "3"
    });
  }

  async function saveDraft(panel) {
    if (panel?.__jsbDraftConsumed) return;
    const projectId = panel?.__jsbDraftProjectId || currentProjectId();
    const currentDraftPolicy = draftPolicy();
    const draft = panel && collectDraft(panel);
    if (!projectId || !draft || !currentDraftPolicy || !globalThis.chrome?.storage?.local) return;
    const files = selectedSequentialFiles(panel);
    const signature = imageSignature(files);
    const save = async () => {
      if (panel.__jsbDraftConsumed) return;
      try {
        await chrome.storage.local.set({ [currentDraftPolicy.draftKey(projectId)]: draft });
        if (panel.__jsbDraftConsumed) return;
        if (signature !== panel.__jsbDraftImageSignature) {
          await replaceImageRecords(projectId, files);
          panel.__jsbDraftImageSignature = signature;
        }
        panel.__jsbDraftSaveFailed = false;
      } catch (error) {
        if (!panel.__jsbDraftSaveFailed) {
          panel.__jsbDraftSaveFailed = true;
          setSequentialFeedback(panel, `草稿保存失败：${error instanceof Error ? error.message : String(error)}`, "warning");
        }
      }
    };
    const previousSave = panel.__jsbDraftSaveQueue;
    const saveOperation = previousSave ? previousSave.then(save) : save();
    panel.__jsbDraftSaveQueue = saveOperation;
    panel.__jsbDraftSaves ||= new Set();
    panel.__jsbDraftSaves.add(saveOperation);
    try {
      await saveOperation;
    } finally {
      panel.__jsbDraftSaves.delete(saveOperation);
      if (panel.__jsbDraftSaveQueue === saveOperation) panel.__jsbDraftSaveQueue = null;
    }
  }

  function scheduleDraftSave(panel) {
    panel.__jsbDraftConsumed = false;
    window.clearTimeout(panel.__jsbDraftSaveTimer);
    panel.__jsbDraftSaveTimer = window.setTimeout(() => void saveDraft(panel), DRAFT_SAVE_DELAY_MS);
  }

  async function restoreDraft(panel) {
    const projectId = panel?.__jsbDraftProjectId || currentProjectId();
    const currentDraftPolicy = draftPolicy();
    if (!projectId || !currentDraftPolicy || !globalThis.chrome?.storage?.local) return;
    panel.__jsbRestoringDraft = true;
    try {
      const key = currentDraftPolicy.draftKey(projectId);
      const stored = await chrome.storage.local.get(key);
      const draft = currentDraftPolicy.normalizeDraft(stored?.[key]);
      panel.querySelector("[data-jsb-batchcreate-input]").value = draft.batchText;
      panel.querySelector("[data-jsb-batchcreate-unified]").value = draft.unifiedRatio;
      panel.querySelector("[data-jsb-batchcreate-auto]").checked = draft.autoRun;
      panel.querySelector("[data-jsb-sequential-prompt]").value = draft.directPrompt;
      panel.querySelector("[data-jsb-sequential-ratio]").value = draft.sequentialRatio;
      panel.querySelector("[data-jsb-sequential-quantity]").value = draft.quantity;
      const records = await imageRecords(projectId);
      panel.__jsbSequentialFiles = records.map((record) => new File([record.blob], record.name, {
        type: record.type || record.blob.type,
        lastModified: record.lastModified
      }));
      panel.__jsbDraftImageSignature = imageSignature(panel.__jsbSequentialFiles);
      renderSequentialImagePreview(panel);
      updatePreview(panel);
    } catch (error) {
      setSequentialFeedback(panel, `草稿恢复失败：${error instanceof Error ? error.message : String(error)}`, "warning");
    } finally {
      panel.__jsbRestoringDraft = false;
    }
  }

  async function clearDraft(projectId) {
    const currentDraftPolicy = draftPolicy();
    if (!projectId || !currentDraftPolicy) return;
    if (globalThis.chrome?.storage?.local) await chrome.storage.local.remove(currentDraftPolicy.draftKey(projectId));
    await replaceImageRecords(projectId, []);
  }

  async function consumeDraft(panel, projectId) {
    panel.__jsbDraftConsumed = true;
    window.clearTimeout(panel.__jsbDraftSaveTimer);
    if (panel.__jsbDraftSaves?.size) await Promise.all([...panel.__jsbDraftSaves]);
    await clearDraft(projectId);
  }

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function toast(message, type = "info") {
    globalThis.__jsbToast?.(message, { type, duration: 3600 });
  }

  function wait(ms) {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  function nodeId(node) {
    return node?.getAttribute?.("data-id") || node?.getAttribute?.("data-nodeid") || "";
  }

  function taskNodes() {
    return [...document.querySelectorAll(".react-flow__node")].filter((node) => node.querySelector(".task-card"));
  }

  function findNewTask(previousIds) {
    return taskNodes().find((node) => {
      const id = nodeId(node);
      return id && !previousIds.has(id);
    });
  }

  /**
   * 等待某个 DOM 条件成立。
   * [FIX] 之前两处等待器都只返回裸 Promise：调用方在 await 之前抛错时，
   * MutationObserver 与超时定时器会一直挂到超时，且 reject 变成未处理的 Promise 拒绝。
   * 这里统一返回 { promise, cancel }，调用方用 try/finally 保证资源释放。
   * @param {() => unknown} find 返回命中结果（真值）或 undefined/null
   * @param {number} timeoutMs 超时毫秒数
   * @param {() => Error} errorFactory 超时时构造错误
   * @returns {{ promise: Promise<unknown>, cancel: () => void }}
   */
  function waitForDom(find, timeoutMs, errorFactory) {
    let observer = null;
    let timeoutId = 0;
    let settled = false;
    const cleanup = () => {
      observer?.disconnect();
      observer = null;
      if (timeoutId) {
        window.clearTimeout(timeoutId);
        timeoutId = 0;
      }
    };
    const promise = new Promise((resolve, reject) => {
      const finish = (callback) => {
        if (settled) return;
        settled = true;
        cleanup();
        callback();
      };
      const immediate = find();
      if (immediate) {
        finish(() => resolve(immediate));
        return;
      }
      observer = new MutationObserver(() => {
        const value = find();
        if (!value) return;
        finish(() => resolve(value));
      });
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
      timeoutId = window.setTimeout(() => {
        finish(() => reject(errorFactory()));
      }, timeoutMs);
    });
    return { promise, cancel: () => { settled = true; cleanup(); } };
  }

  function waitForNewTask(previousIds, timeoutMs = 8000) {
    return waitForDom(
      () => findNewTask(previousIds),
      timeoutMs,
      () => new Error("新任务卡创建超时")
    );
  }

  function setNativeValue(element, value) {
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLSelectElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    if (descriptor?.set) descriptor.set.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function createOne(entry) {
    const addButton = document.querySelector('.canvas-toolbar button[aria-label="新增生图节点"]');
    if (!addButton) throw new Error("未找到新增生图节点按钮");
    if (addButton.disabled) throw new Error("新增生图节点按钮暂不可用");
    const previousIds = new Set(taskNodes().map(nodeId).filter(Boolean));
    const pending = waitForNewTask(previousIds);
    addButton.click();
    let node;
    try {
      node = await pending.promise;
    } finally {
      // [FIX] 无论成功失败都释放观察器与定时器。
      pending.cancel();
    }
    const prompt = node.querySelector("textarea.task-prompt");
    if (!prompt) throw new Error("新任务卡未找到提示词输入框");
    setNativeValue(prompt, entry.prompt);
    const ratio = node.querySelector('select[aria-label="图像比例"]');
    if (!ratio) throw new Error("新任务卡未找到图像比例下拉框");
    setNativeValue(ratio, entry.ratio);
    return node;
  }

  function candidateLineCount(text) {
    return String(text ?? "").split(/\r?\n/).filter((line) => {
      const trimmed = line.trim();
      return trimmed && !trimmed.startsWith("#") && trimmed.split("|")[0].trim();
    }).length;
  }

  function promptSummary(prompt) {
    const text = String(prompt || "").replace(/\s+/g, " ").trim();
    return text.length > 54 ? `${text.slice(0, 54)}…` : text;
  }

  function updatePreview(panel) {
    const textarea = panel.querySelector("[data-jsb-batchcreate-input]");
    const unified = panel.querySelector("[data-jsb-batchcreate-unified]");
    const summary = panel.querySelector("[data-jsb-batchcreate-summary]");
    const preview = panel.querySelector("[data-jsb-batchcreate-preview]");
    const currentPolicy = policy();
    if (!textarea || !summary || !preview || !currentPolicy) return [];
    const parsed = currentPolicy.parseBatchLines(textarea.value, { unifiedRatio: unified?.value || "" });
    const result = currentPolicy.buildSummary(parsed);
    const rawCount = candidateLineCount(textarea.value);
    summary.textContent = `将创建 ${result.count} 个任务${result.warnings ? ` · ${result.warnings} 条比例将回退 auto` : ""}${rawCount > result.count ? " · 已按上限截断" : ""}`;
    preview.replaceChildren();
    parsed.slice(0, 5).forEach((entry, index) => {
      const item = make("div", "jsb-batchcreate-preview__item");
      item.textContent = `${index + 1}. ${promptSummary(entry.prompt)} · ${entry.ratio}${entry.note ? ` · ${entry.note}` : ""}${entry.warning ? ` · ⚠ ${entry.warning}` : ""}`;
      preview.append(item);
    });
    if (parsed.length > 5) preview.append(make("div", "jsb-batchcreate-preview__more", `还有 ${parsed.length - 5} 条…`));
    return parsed;
  }

  function mouseEvent(type, modifiers = {}) {
    return new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      view: window,
      ctrlKey: Boolean(modifiers.ctrlKey),
      metaKey: Boolean(modifiers.metaKey)
    });
  }

  async function runCreatedTasks(nodes) {
    if (nodes.length < 2) return "批量运行工具至少需要两个新任务，已只创建不运行";
    const pane = document.querySelector(".react-flow__pane");
    if (!pane) return "未找到画布选择入口，已只创建不运行";
    pane?.dispatchEvent(mouseEvent("click"));
    await wait(80);
    if (document.querySelector(".react-flow__node.selected")) return "未能清空旧选中态，已只创建不运行";
    for (const node of nodes) {
      for (const type of ["mousedown", "mouseup", "click"]) node.dispatchEvent(mouseEvent(type, { ctrlKey: true, metaKey: true }));
      await wait(30);
    }
    await wait(120);
    const selected = nodes.filter((node) => node.classList.contains("selected"));
    const selectedNodes = [...document.querySelectorAll(".react-flow__node.selected")];
    const runButton = document.querySelector(".jsb-batch-toolbar__button:not(:disabled)");
    if (selected.length !== nodes.length || selectedNodes.length !== nodes.length || !runButton) return "未能合成批量运行所需的多选，已只创建不运行";
    runButton.click();
    return `已将 ${nodes.length} 个新任务交给批量运行`;
  }

  async function startCreation(panel) {
    if (creating) return;
    const projectId = panel?.__jsbDraftProjectId || currentProjectId();
    const textarea = panel.querySelector("[data-jsb-batchcreate-input]");
    const unified = panel.querySelector("[data-jsb-batchcreate-unified]");
    const start = panel.querySelector("[data-jsb-batchcreate-start]");
    const progress = panel.querySelector("[data-jsb-batchcreate-progress]");
    const result = panel.querySelector("[data-jsb-batchcreate-result]");
    const autoRun = panel.querySelector("[data-jsb-batchcreate-auto]")?.checked === true;
    const currentPolicy = policy();
    if (!textarea || !start || !progress || !result || !currentPolicy) return;
    const parsed = currentPolicy.parseBatchLines(textarea.value, { unifiedRatio: unified?.value || "" });
    if (!parsed.length) {
      result.textContent = "没有可创建的有效行";
      return;
    }

    creating = true;
    start.disabled = true;
    start.classList.add("is-running");
    result.textContent = "";
    const created = [];
    const failures = [];
    try {
      for (let index = 0; index < parsed.length; index += 1) {
        const entry = parsed[index];
        progress.textContent = `正在创建 ${index + 1}/${parsed.length}`;
        try {
          created.push(await createOne(entry));
        } catch (error) {
          failures.push(`${promptSummary(entry.prompt)}：${error instanceof Error ? error.message : String(error)}`);
        }
        progress.textContent = `已创建 ${created.length}/${parsed.length}`;
        if (index < parsed.length - 1) await wait(CREATE_INTERVAL_MS);
      }
      let runNote = "";
      if (autoRun && created.length) runNote = await runCreatedTasks(created);
      const lines = [`完成：已创建 ${created.length}/${parsed.length}`];
      if (failures.length) lines.push(`失败 ${failures.length} 条：${failures.join("；")}`);
      if (runNote) lines.push(runNote);
      result.textContent = lines.join("\n");
      toast(`批量创建完成：${created.length}/${parsed.length}`, failures.length ? "warning" : "success");
      if (projectId && created.length === parsed.length && !failures.length) void consumeDraft(panel, projectId);
    } finally {
      creating = false;
      start.disabled = false;
      start.classList.remove("is-running");
    }
  }

  function currentProjectId() {
    return document.querySelector(".project-picker select")?.value || "";
  }

  function setSequentialFeedback(panel, text, type = "info") {
    const feedback = panel?.querySelector("[data-jsb-sequential-feedback]");
    if (!feedback) return;
    feedback.textContent = text;
    feedback.dataset.state = type;
  }

  function renderSequentialProgress(panel, batch, progress) {
    if (!panel || !progress) return;
    activeSequentialStatus = progress.status || "";
    const total = Number(progress.total) || 0;
    const done = (Number(progress.completed) || 0) + (Number(progress.failed) || 0);
    const current = progress.currentTaskId ? ` · 当前任务 ${done + 1}/${total}` : "";
    const label = progress.status === "completed"
      ? `已完成：成功 ${progress.completed}，失败 ${progress.failed}，共 ${total}`
      : progress.status === "cancelled"
        ? `已停止：成功 ${progress.completed}，失败 ${progress.failed}，剩余 ${Math.max(0, total - done)}`
        : progress.status === "failed"
          ? `已停止：连续生产无法继续（${progress.failed || 0} 个失败）`
          : `进行中：成功 ${progress.completed}，失败 ${progress.failed}，剩余 ${Math.max(0, total - done)}${current}`;
    setSequentialFeedback(panel, label, progress.status === "completed" ? "success" : progress.status === "running" ? "running" : "warning");
    const stop = panel.querySelector("[data-jsb-sequential-stop]");
    if (stop) stop.disabled = progress.status !== "running";
    const start = panel.querySelector("[data-jsb-sequential-start]");
    if (start) start.disabled = sequentialCreating || progress.status === "running";
    if (batch?.batchId) activeSequentialBatchId = batch.batchId;
  }

  function sendRuntimeMessage(message) {
    if (!globalThis.chrome?.runtime?.sendMessage) return Promise.reject(new Error("当前页面不支持后台队列通信"));
    return chrome.runtime.sendMessage(message);
  }

  function selectedSequentialFiles(panel) {
    return policy()?.selectImageFiles(panel?.__jsbSequentialFiles || []) || [];
  }

  function releaseSequentialPreviewUrls(panel) {
    const urls = Array.isArray(panel?.__jsbSequentialPreviewUrls) ? panel.__jsbSequentialPreviewUrls : [];
    // [TRI] 优先走媒体管线的统一登记，管线不可用时退回直接释放。
    urls.forEach((url) => {
      if (!globalThis.__jsbMediaPipeline?.releaseObjectUrl?.(url)) globalThis.URL?.revokeObjectURL?.(url);
    });
    if (panel) panel.__jsbSequentialPreviewUrls = [];
  }

  function renderSequentialImagePreview(panel) {
    const files = selectedSequentialFiles(panel);
    const preview = panel?.querySelector("[data-jsb-sequential-images-preview]");
    const summary = panel.querySelector("[data-jsb-sequential-images-summary]");
    if (preview) preview.replaceChildren();
    releaseSequentialPreviewUrls(panel);
    panel.__jsbSequentialPreviewUrls ||= [];
    if (preview) {
      files.forEach((file, index) => {
        const item = make("figure", "jsb-batchcreate-paste-preview__item");
        const image = make("img", "jsb-batchcreate-paste-preview__image");
        const rawUrl = globalThis.URL?.createObjectURL?.(file);
        // [TRI] 以面板为 owner 登记，关闭/重渲染时可整体释放，不必依赖逐个回收。
        const url = rawUrl ? (globalThis.__jsbMediaPipeline?.trackObjectUrl?.(rawUrl, panel) || rawUrl) : null;
        if (url) {
          image.src = url;
          panel.__jsbSequentialPreviewUrls.push(url);
        }
        image.alt = `参考图 ${index + 1}`;
        image.loading = "lazy";
        image.decoding = "async";
        const caption = make("figcaption", "jsb-batchcreate-paste-preview__caption", file.name || `粘贴图片 ${index + 1}`);
        item.append(image, caption);
        preview.append(item);
      });
    }
    if (summary) summary.textContent = files.length ? `已选择 ${files.length} 张参考图` : "尚未粘贴参考图";
    const clear = panel.querySelector("[data-jsb-sequential-images-clear]");
    if (clear) clear.disabled = files.length === 0;
    return files;
  }

  function updateSequentialImageSummary(panel) {
    return renderSequentialImagePreview(panel);
  }

  function addSequentialImages(panel, files) {
    const selected = policy()?.selectImageFiles(files) || [];
    if (!selected.length) return 0;
    panel.__jsbDraftConsumed = false;
    panel.__jsbSequentialFiles = [...(panel.__jsbSequentialFiles || []), ...selected];
    renderSequentialImagePreview(panel);
    setSequentialFeedback(panel, `已粘贴 ${selected.length} 张参考图，共 ${panel.__jsbSequentialFiles.length} 张`, "info");
    void saveDraft(panel);
    return selected.length;
  }

  function clearSequentialImages(panel) {
    panel.__jsbDraftConsumed = false;
    panel.__jsbSequentialFiles = [];
    renderSequentialImagePreview(panel);
    setSequentialFeedback(panel, "参考图已清空，请按 Ctrl+V 粘贴图片", "info");
    void saveDraft(panel);
  }

  function handleSequentialPaste(panel, event) {
    const files = policy()?.selectClipboardImageFiles(event.clipboardData?.items) || [];
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    addSequentialImages(panel, files);
  }

  function createDropTransfer(files) {
    try {
      const transfer = new DataTransfer();
      files.forEach((file) => transfer.items.add(file));
      return transfer;
    } catch {
      return {
        files: [...files],
        items: files.map((file) => ({ kind: "file", getAsFile: () => file })),
        types: [],
        getData: () => ""
      };
    }
  }

  function dispatchFileDrop(target, files) {
    const dataTransfer = createDropTransfer(files);
    try {
      const event = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer });
      target.dispatchEvent(event);
      return;
    } catch {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { configurable: true, value: dataTransfer });
      target.dispatchEvent(event);
    }
  }

  function mediaNodes() {
    return [...document.querySelectorAll(".react-flow__node")].filter((node) => node.querySelector('.media-node, [data-testid="image-node"]'));
  }

  function waitForNewMediaNodes(previousIds, expectedCount, timeoutMs = 30000) {
    const find = () => mediaNodes().filter((node) => {
      const id = nodeId(node);
      return id && !previousIds.has(id);
    });
    return waitForDom(
      () => {
        const nodes = find();
        return nodes.length >= expectedCount ? nodes : null;
      },
      timeoutMs,
      () => new Error(`图片节点创建超时（已检测到 ${find().length}/${expectedCount} 张）`)
    );
  }

  async function attachImagesToTask(taskNode, files) {
    if (!files.length) return;
    if (!taskNode?.isConnected) throw new Error("源任务节点已消失");
    const previousIds = new Set(mediaNodes().map(nodeId).filter(Boolean));
    dispatchFileDrop(taskNode, files);
    const pendingMedia = waitForNewMediaNodes(previousIds, files.length);
    let addedNodes;
    try {
      addedNodes = await pendingMedia.promise;
    } finally {
      pendingMedia.cancel();
    }
    await wait(Math.min(1200, Math.max(220, files.length * 120)));
    return addedNodes;
  }

  async function linkImagesToTask(projectId, taskId, imageNodes) {
    const imageNodeIds = imageNodes.map(nodeId).filter(Boolean);
    if (!imageNodeIds.length) throw new Error("没有找到新建的参考图节点");
    const response = await sendRuntimeMessage({ type: "LINK_BATCH_IMAGES", projectId, taskId, imageNodeIds });
    if (!response?.accepted) throw new Error(response?.error || "参考图连接失败");
    await wait(220);
  }

  function enableAspectRatio(node) {
    const checkbox = node?.querySelector('input[type="checkbox"][aria-label="画面比例要求"]');
    if (checkbox && !checkbox.checked) checkbox.click();
  }

  async function createSourceTask(prompt, ratio) {
    const node = await createOne({ prompt, ratio });
    enableAspectRatio(node);
    return node;
  }

  async function startSequentialCreation(panel) {
    if (sequentialCreating) return;
    const currentPolicy = policy();
    const ratio = panel.querySelector("[data-jsb-sequential-ratio]")?.value || "";
    const quantity = Number(panel.querySelector("[data-jsb-sequential-quantity]")?.value);
    const projectId = currentProjectId();
    const directPrompt = panel.querySelector("[data-jsb-sequential-prompt]")?.value?.trim() || "";
    const files = updateSequentialImageSummary(panel);
    if (!directPrompt) {
      setSequentialFeedback(panel, "请填写提示词", "error");
      return;
    }
    if (!files.length) {
      setSequentialFeedback(panel, "请至少上传 1 张参考图", "error");
      return;
    }
    if (!currentPolicy?.ASPECT_RATIO_VALUES?.includes(ratio)) {
      setSequentialFeedback(panel, "请选择图片比例", "error");
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      setSequentialFeedback(panel, "任务数量必须是大于 0 的整数", "error");
      return;
    }
    if (!projectId) {
      setSequentialFeedback(panel, "未识别当前画布，请刷新后重试", "error");
      return;
    }
    sequentialCreating = true;
    const start = panel.querySelector("[data-jsb-sequential-start]");
    const stop = panel.querySelector("[data-jsb-sequential-stop]");
    if (start) start.disabled = true;
    if (stop) stop.disabled = true;
    const createdIds = [];
    const failures = [];
    try {
      setSequentialFeedback(panel, "正在创建源任务…", "running");
      const sourceNode = await createSourceTask(directPrompt, ratio);
      setSequentialFeedback(panel, `正在把 ${files.length} 张参考图连接到源任务…`, "running");
      const imageNodes = await attachImagesToTask(sourceNode, files);
      const sourceId = nodeId(sourceNode);
      if (!sourceId) throw new Error("源任务没有有效标识");
      await linkImagesToTask(projectId, sourceId, imageNodes);
      createdIds.push(sourceId);
      for (let index = 1; index < quantity; index += 1) {
        setSequentialFeedback(panel, `正在创建任务 ${index + 1}/${quantity}…`, "running");
        const previousIds = new Set(taskNodes().map(nodeId).filter(Boolean));
        const pending = waitForNewTask(previousIds);
        try {
          const liveSourceNode = taskNodes().find((node) => nodeId(node) === sourceId);
          const duplicateButton = liveSourceNode?.querySelector('button[aria-label="复制任务"]')
            || [...(liveSourceNode?.querySelectorAll("button") || [])].find((button) => /复制/.test(button.getAttribute("aria-label") || button.title || button.textContent || ""));
          // [FIX] 原先这里在 await 之前抛错，等待器的观察器会挂满 8 秒，
          // 超时 reject 变成未处理的 Promise 拒绝；现在统一走 finally 释放。
          if (!duplicateButton) throw new Error("源任务复制入口已消失");
          duplicateButton.click();
          const newTask = await pending.promise;
          const newId = nodeId(newTask);
          if (!newId) throw new Error("复制出的任务没有有效标识");
          createdIds.push(newId);
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        } finally {
          pending.cancel();
        }
        if (index < quantity - 1) await wait(CREATE_INTERVAL_MS);
      }
      if (!createdIds.length) throw new Error(failures[0] || "没有成功创建任务");
      await wait(180);
      setSequentialFeedback(panel, `已复制 ${createdIds.length}/${quantity} 个任务，正在启动串行生产…`, "running");
      const response = await sendRuntimeMessage({ type: "START_SEQUENTIAL_BATCH", projectId, taskIds: createdIds });
      if (!response?.accepted) throw new Error(response?.error || "后台未接受连续生产任务");
      activeSequentialBatchId = response.batchId || "";
      renderSequentialProgress(panel, response.batch, response.progress);
      if (failures.length) setSequentialFeedback(panel, `已启动 ${createdIds.length}/${quantity} 个任务；复制失败 ${failures.length} 个`, "warning");
      toast(`连续生产已启动：${createdIds.length} 个任务`, failures.length ? "warning" : "success");
      await consumeDraft(panel, projectId);
    } catch (error) {
      setSequentialFeedback(panel, error instanceof Error ? error.message : String(error), "error");
      toast("连续生产启动失败", "error");
    } finally {
      sequentialCreating = false;
      if (start) start.disabled = activeSequentialStatus === "running";
      if (stop) stop.disabled = activeSequentialStatus !== "running";
    }
  }

  async function stopSequentialCreation(panel) {
    if (!activeSequentialBatchId) {
      setSequentialFeedback(panel, "当前没有正在进行的连续生产", "info");
      return;
    }
    const stop = panel.querySelector("[data-jsb-sequential-stop]");
    if (stop) stop.disabled = true;
    setSequentialFeedback(panel, "正在停止后续任务…", "warning");
    try {
      const response = await sendRuntimeMessage({ type: "STOP_SEQUENTIAL_BATCH", batchId: activeSequentialBatchId });
      if (!response?.accepted) throw new Error(response?.error || "后台未接受停止请求");
      renderSequentialProgress(panel, response.batch, response.progress);
      toast("已停止后续连续生产任务", "success");
    } catch (error) {
      if (stop) stop.disabled = false;
      setSequentialFeedback(panel, error instanceof Error ? error.message : String(error), "error");
    }
  }

  function loadSequentialBatch(panel) {
    const projectId = currentProjectId();
    if (!projectId || !globalThis.chrome?.runtime?.sendMessage) return;
    void sendRuntimeMessage({ type: "GET_SEQUENTIAL_BATCH" }).then((response) => {
      const active = response?.batches?.find((entry) => entry.batch?.projectId === projectId && entry.progress?.status === "running");
      if (active) renderSequentialProgress(panel, active.batch, active.progress);
    }).catch(() => {});
  }

  function handleSequentialBatchMessage(message) {
    if (message?.type !== "SEQUENTIAL_BATCH_CHANGED") return;
    const panel = document.querySelector(PANEL_SELECTOR);
    if (!panel || (activeSequentialBatchId && message.batch?.batchId !== activeSequentialBatchId)) return;
    renderSequentialProgress(panel, message.batch, message.progress);
    if (message.progress?.status === "completed") toast("连续生产已完成", "success");
  }

  function closePanel() {
    const panel = document.querySelector(PANEL_SELECTOR);
    if (!panel) return;
    if (creating || sequentialCreating) {
      toast("任务创建进行中，请等待完成", "info");
      return false;
    }
    const escapeHandler = panel.__jsbBatchcreateEscapeHandler;
    if (escapeHandler) document.removeEventListener("keydown", escapeHandler, true);
    const pasteHandler = panel.__jsbSequentialPasteHandler;
    if (pasteHandler) document.removeEventListener("paste", pasteHandler, true);
    window.clearTimeout(panel.__jsbDraftSaveTimer);
    void saveDraft(panel);
    releaseSequentialPreviewUrls(panel);
    panel.remove();
    return true;
  }

  const MATRIX_RATIO_CHOICES = ["auto", "1:1", "3:4", "4:3", "4:5", "9:16", "16:9", "21:9"];

  function buildMatrixSection(panel, currentPolicy, listInput) {
    if (typeof currentPolicy.expandVariableMatrix !== "function") return null;
    const section = make("details", "jsb-batchcreate-matrix");
    section.dataset.jsbMatrixSection = "1";
    const summaryBar = make("summary", "jsb-batchcreate-matrix__summary");
    summaryBar.append(
      make("strong", "jsb-batchcreate-matrix__title", "⚡ 变量矩阵裂变"),
      make("span", "jsb-batchcreate-matrix__sub", "1 套模板自动展开多口味 / 多场景 / 多尺寸，一键填入下方清单")
    );
    const body = make("div", "jsb-batchcreate-matrix__body");

    const state = {
      template: "",
      mode: "cartesian",
      varValues: Object.create(null),
      ratios: new Set(["auto"])
    };

    const presetsRow = make("div", "jsb-batchcreate-matrix__presets");
    presetsRow.append(make("span", "jsb-batchcreate-matrix__label", "电商高频预设："));
    const presets = Array.isArray(currentPolicy.MATRIX_PRESETS) ? currentPolicy.MATRIX_PRESETS : [];

    const templateLabel = make("label", "jsb-batchcreate-option jsb-batchcreate-option--stack", "提示词模板（使用【变量】或 {{变量}} 标记变化项）");
    const templateInput = make("textarea", "jsb-batchcreate-matrix__template");
    templateInput.dataset.jsbMatrixTemplate = "1";
    templateInput.rows = 2;
    templateInput.placeholder = "例如：【产品】商业棚拍主图，【口味】版本，柔光高级质感";
    templateInput.setAttribute("aria-label", "变量矩阵提示词模板");
    templateLabel.append(templateInput);

    const varsContainer = make("div", "jsb-batchcreate-matrix__vars");
    varsContainer.dataset.jsbMatrixVars = "1";

    const controlsRow = make("div", "jsb-batchcreate-matrix__controls");
    const modeLabel = make("label", "jsb-batchcreate-option jsb-batchcreate-option--stack", "展开方式");
    const modeSelect = make("select", "jsb-batchcreate-matrix__mode");
    modeSelect.dataset.jsbMatrixMode = "1";
    modeSelect.setAttribute("aria-label", "变量矩阵展开方式");
    [
      ["cartesian", "全组合展开（笛卡尔积）"],
      ["zip", "按行一一配对（逐项对应）"]
    ].forEach(([val, label]) => {
      const opt = make("option", "", label);
      opt.value = val;
      modeSelect.append(opt);
    });
    modeLabel.append(modeSelect);

    const ratioBox = make("div", "jsb-batchcreate-matrix__ratios");
    ratioBox.append(make("span", "jsb-batchcreate-matrix__label", "同步裂变比例（可多选）"));
    const ratioChipsWrap = make("div", "jsb-batchcreate-matrix__ratio-chips");
    const ratioButtons = new Map();
    MATRIX_RATIO_CHOICES.forEach((ratioVal) => {
      const chip = make("button", "jsb-batchcreate-matrix__chip", ratioVal === "auto" ? "自适应" : ratioVal);
      chip.type = "button";
      chip.dataset.jsbMatrixRatio = ratioVal;
      chip.setAttribute("aria-pressed", ratioVal === "auto" ? "true" : "false");
      chip.addEventListener("click", () => {
        if (ratioVal === "auto") {
          state.ratios = new Set(["auto"]);
        } else {
          state.ratios.delete("auto");
          if (state.ratios.has(ratioVal)) state.ratios.delete(ratioVal);
          else state.ratios.add(ratioVal);
          if (!state.ratios.size) state.ratios.add("auto");
        }
        syncRatioChips();
        refreshMatrixStatus();
      });
      ratioButtons.set(ratioVal, chip);
      ratioChipsWrap.append(chip);
    });
    ratioBox.append(ratioChipsWrap);
    controlsRow.append(modeLabel, ratioBox);

    const statusLine = make("div", "jsb-batchcreate-matrix__status", "输入含【变量】的模板或点击上方预设即可自动计算组合");
    statusLine.dataset.jsbMatrixStatus = "1";

    const actionRow = make("div", "jsb-batchcreate-matrix__actions");
    const replaceBtn = make("button", "jsb-batchcreate-matrix__btn jsb-batchcreate-matrix__btn--primary", "覆盖填充到清单");
    replaceBtn.type = "button";
    replaceBtn.dataset.jsbMatrixApply = "replace";
    const appendBtn = make("button", "jsb-batchcreate-matrix__btn", "追加到清单");
    appendBtn.type = "button";
    appendBtn.dataset.jsbMatrixApply = "append";
    actionRow.append(replaceBtn, appendBtn);

    function syncRatioChips() {
      ratioButtons.forEach((btn, val) => {
        const active = state.ratios.has(val);
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }

    function computeResult() {
      return currentPolicy.expandVariableMatrix({
        template: state.template,
        variables: state.varValues,
        ratios: [...state.ratios],
        mode: state.mode,
        maxEntries: currentPolicy.MAX_BATCH_SIZE
      });
    }

    function refreshMatrixStatus() {
      const result = computeResult();
      const hasEntries = result.entries.length > 0;
      replaceBtn.disabled = !hasEntries;
      appendBtn.disabled = !hasEntries;
      if (!state.template.trim()) {
        statusLine.textContent = "输入含【变量】的模板或点击上方预设即可自动计算组合";
        statusLine.dataset.state = "idle";
        return;
      }
      const parts = [`预计生成 ${result.entries.length} 条任务`];
      if (result.truncated) parts.push(`原组合 ${result.totalCombinations} 条，已截断至上限 ${currentPolicy.MAX_BATCH_SIZE} 条`);
      if (result.warnings.length && !result.truncated) parts.push(result.warnings[0]);
      statusLine.textContent = parts.join(" · ");
      statusLine.dataset.state = result.truncated || result.missingVariables.length ? "warning" : "ready";
    }

    function renderVarInputs() {
      const names = currentPolicy.extractTemplateVariables(state.template);
      varsContainer.replaceChildren();
      if (!names.length) {
        varsContainer.append(make("div", "jsb-batchcreate-matrix__empty", "未检测到【变量】占位符（也可直接多选比例做一图多尺寸裂变）"));
        return;
      }
      names.forEach((name) => {
        const row = make("label", "jsb-batchcreate-matrix__var-row");
        row.append(make("span", "jsb-batchcreate-matrix__var-name", `【${name}】`));
        const input = make("input", "jsb-batchcreate-matrix__var-input");
        input.type = "text";
        input.dataset.jsbMatrixVar = name;
        input.value = state.varValues[name] || "";
        input.placeholder = `用逗号或顿号分隔多个“${name}”，例：选项A, 选项B`;
        input.setAttribute("aria-label", `变量 ${name} 的候选值`);
        input.addEventListener("input", () => {
          state.varValues[name] = input.value;
          refreshMatrixStatus();
        });
        row.append(input);
        varsContainer.append(row);
      });
    }

    function applyToBatchList(mode) {
      const result = computeResult();
      if (!result.entries.length) {
        toast("请先填写模板后再生成清单", "warning");
        return;
      }
      const existing = listInput.value.trim();
      const nextText = mode === "append" && existing ? `${existing}\n${result.text}` : result.text;
      listInput.value = nextText;
      if (state.ratios.size > 1 || (state.ratios.size === 1 && !state.ratios.has("auto"))) {
        const unifiedSelect = panel.querySelector("[data-jsb-batchcreate-unified]");
        if (unifiedSelect && unifiedSelect.value) unifiedSelect.value = "";
      }
      updatePreview(panel);
      scheduleDraftSave(panel);
      toast(`已${mode === "append" ? "追加" : "填充"} ${result.entries.length} 条矩阵任务到清单`, result.truncated ? "warning" : "success");
    }

    presets.forEach((preset) => {
      const btn = make("button", "jsb-batchcreate-matrix__preset-btn", preset.name);
      btn.type = "button";
      btn.title = preset.description || preset.name;
      btn.dataset.jsbMatrixPreset = preset.id;
      btn.addEventListener("click", () => {
        state.template = preset.template || "";
        state.mode = preset.mode === "zip" ? "zip" : "cartesian";
        state.varValues = Object.assign(Object.create(null), preset.variables || {});
        state.ratios = new Set(Array.isArray(preset.ratios) && preset.ratios.length ? preset.ratios : ["auto"]);
        templateInput.value = state.template;
        modeSelect.value = state.mode;
        syncRatioChips();
        renderVarInputs();
        refreshMatrixStatus();
      });
      presetsRow.append(btn);
    });

    templateInput.addEventListener("input", () => {
      state.template = templateInput.value;
      renderVarInputs();
      refreshMatrixStatus();
    });
    modeSelect.addEventListener("change", () => {
      state.mode = modeSelect.value === "zip" ? "zip" : "cartesian";
      refreshMatrixStatus();
    });
    replaceBtn.addEventListener("click", () => applyToBatchList("replace"));
    appendBtn.addEventListener("click", () => applyToBatchList("append"));

    syncRatioChips();
    renderVarInputs();
    refreshMatrixStatus();

    body.append(presetsRow, templateLabel, varsContainer, controlsRow, statusLine, actionRow);
    section.append(summaryBar, body);
    return section;
  }

  function createPanel() {
    const currentPolicy = policy();
    if (!currentPolicy) return null;
    const panel = make("div", "jsb-batchcreate-panel");
    panel.dataset.jsbBatchcreatePanel = "1";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "批量建任务");
    panel.__jsbDraftProjectId = currentProjectId();
    panel.__jsbDraftConsumed = false;
    panel.__jsbSequentialFiles = [];
    panel.__jsbSequentialPreviewUrls = [];
    const escapeHandler = (event) => {
      if (event.key === "Escape" && panel.isConnected && !creating) {
        event.preventDefault();
        closePanel();
      }
    };
    panel.__jsbBatchcreateEscapeHandler = escapeHandler;
    document.addEventListener("keydown", escapeHandler, true);
    const pasteHandler = (event) => handleSequentialPaste(panel, event);
    panel.__jsbSequentialPasteHandler = pasteHandler;
    document.addEventListener("paste", pasteHandler, true);
    const draftInputHandler = () => {
      if (!panel.__jsbRestoringDraft) scheduleDraftSave(panel);
    };
    panel.addEventListener("input", draftInputHandler);
    panel.addEventListener("change", draftInputHandler);
    panel.addEventListener("click", (event) => {
      if (event.target === panel && !creating) closePanel();
    });

    const card = make("section", "jsb-batchcreate-card");
    const header = make("header", "jsb-batchcreate-header");
    const heading = make("div", "jsb-batchcreate-heading");
    heading.append(make("strong", "jsb-batchcreate-title", "批量建任务"), make("span", "jsb-batchcreate-subtitle", "一个 SKU，快速铺开多个场景"));
    const close = make("button", "jsb-batchcreate-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭批量建任务");
    close.addEventListener("click", closePanel);
    header.append(heading, close);

    const sequential = make("section", "jsb-batchcreate-sequential");
    sequential.dataset.jsbSequentialPanel = "1";
    const sequentialHeading = make("div", "jsb-batchcreate-mode-heading");
    sequentialHeading.append(make("strong", "", "连续批量生图"), make("span", "", "上传参考图、填写提示词、选择比例和数量，点击后自动逐个生成"));
    const sequentialGrid = make("div", "jsb-batchcreate-sequential-grid");
    const ratioLabel = make("label", "jsb-batchcreate-option jsb-batchcreate-option--stack", "图片比例");
    const ratio = make("select", "jsb-batchcreate-sequential-ratio");
    ratio.dataset.jsbSequentialRatio = "1";
    ratio.setAttribute("aria-label", "连续生产图片比例");
    currentPolicy.ASPECT_RATIO_VALUES.forEach((value) => {
      const option = make("option", "", value === "auto" ? "自适应" : value);
      option.value = value;
      ratio.append(option);
    });
    ratioLabel.append(ratio);
    const quantityLabel = make("label", "jsb-batchcreate-option jsb-batchcreate-option--stack", "生产数量");
    const quantity = make("input", "jsb-batchcreate-sequential-quantity");
    quantity.type = "number";
    quantity.min = "1";
    quantity.step = "1";
    quantity.value = "3";
    quantity.dataset.jsbSequentialQuantity = "1";
    quantity.setAttribute("aria-label", "连续生产数量");
    quantityLabel.append(quantity);
    sequentialGrid.append(ratioLabel, quantityLabel);
    const directPromptLabel = make("label", "jsb-batchcreate-option jsb-batchcreate-option--stack jsb-batchcreate-sequential-prompt-label", "直接输入提示词（填写后自动新建源任务）");
    const directPrompt = make("textarea", "jsb-batchcreate-sequential-prompt");
    directPrompt.dataset.jsbSequentialPrompt = "1";
    directPrompt.placeholder = "例如：保持产品主体不变，生成 4 个不同场景…";
    directPrompt.setAttribute("aria-label", "连续生产提示词");
    directPromptLabel.append(directPrompt);
    const imageLabel = make("div", "jsb-batchcreate-option jsb-batchcreate-option--stack jsb-batchcreate-sequential-image-label");
    const imageTitle = make("div", "jsb-batchcreate-paste-label", "参考图（Ctrl+V 粘贴）");
    const pasteZone = make("div", "jsb-batchcreate-paste-zone");
    pasteZone.dataset.jsbSequentialImages = "1";
    pasteZone.tabIndex = 0;
    pasteZone.setAttribute("role", "button");
    pasteZone.setAttribute("aria-label", "在此处粘贴连续生产参考图");
    pasteZone.append(
      make("strong", "jsb-batchcreate-paste-zone__title", "在此处按 Ctrl+V 粘贴图片"),
      make("span", "jsb-batchcreate-paste-zone__hint", "可连续粘贴多张，不限制数量或图片大小")
    );
    pasteZone.addEventListener("click", () => pasteZone.focus());
    const imagePreview = make("div", "jsb-batchcreate-paste-preview");
    imagePreview.dataset.jsbSequentialImagesPreview = "1";
    const imageSummary = make("span", "jsb-batchcreate-sequential-images-summary", "尚未粘贴参考图");
    imageSummary.dataset.jsbSequentialImagesSummary = "1";
    const clearImages = make("button", "jsb-batchcreate-paste-clear", "清空图片");
    clearImages.type = "button";
    clearImages.disabled = true;
    clearImages.dataset.jsbSequentialImagesClear = "1";
    clearImages.setAttribute("aria-label", "清空已粘贴的参考图");
    clearImages.addEventListener("click", () => clearSequentialImages(panel));
    imageLabel.append(imageTitle, pasteZone, imagePreview, imageSummary, clearImages);
    const sequentialHint = make("p", "jsb-batchcreate-sequential-hint", "填写提示词、选择比例和数量，再按 Ctrl+V 粘贴参考图即可开始。图片会自动连接到任务。");
    const sequentialFeedback = make("div", "jsb-batchcreate-sequential-feedback", "填写提示词、粘贴图片、选择比例和数量后开始");
    sequentialFeedback.dataset.jsbSequentialFeedback = "1";
    const sequentialActions = make("div", "jsb-batchcreate-sequential-actions");
    const sequentialStart = make("button", "jsb-batchcreate-sequential-start", "开始批量生图");
    sequentialStart.type = "button";
    sequentialStart.dataset.jsbSequentialStart = "1";
    sequentialStart.setAttribute("aria-label", "开始批量生图");
    sequentialStart.addEventListener("click", () => void startSequentialCreation(panel));
    const sequentialStop = make("button", "jsb-batchcreate-sequential-stop", "停止后续任务");
    sequentialStop.type = "button";
    sequentialStop.disabled = true;
    sequentialStop.dataset.jsbSequentialStop = "1";
    sequentialStop.setAttribute("aria-label", "停止连续生产后续任务");
    sequentialStop.addEventListener("click", () => void stopSequentialCreation(panel));
    sequentialActions.append(sequentialStart, sequentialStop);
    sequential.append(sequentialHeading, sequentialGrid, directPromptLabel, imageLabel, sequentialHint, sequentialFeedback, sequentialActions);

    const inputLabel = make("label", "jsb-batchcreate-label", "提示词清单");
    const input = make("textarea", "jsb-batchcreate-input");
    input.dataset.jsbBatchcreateInput = "1";
    input.placeholder = "每行一条：提示词 | 比例 | 备注\n空行和 # 开头的注释会跳过，最多 20 条";
    input.setAttribute("aria-label", "批量提示词清单");
    inputLabel.append(input);

    const summary = make("div", "jsb-batchcreate-summary", "将创建 0 个任务");
    summary.dataset.jsbBatchcreateSummary = "1";
    const preview = make("div", "jsb-batchcreate-preview");
    preview.dataset.jsbBatchcreatePreview = "1";

    const options = make("div", "jsb-batchcreate-options");
    const unifiedLabel = make("label", "jsb-batchcreate-option");
    unifiedLabel.append(make("span", "", "统一比例"));
    const unified = make("select", "jsb-batchcreate-unified");
    unified.dataset.jsbBatchcreateUnified = "1";
    unified.setAttribute("aria-label", "统一比例");
    const noUnified = make("option", "", "跟随每行比例");
    noUnified.value = "";
    unified.append(noUnified);
    currentPolicy.ASPECT_RATIO_VALUES.forEach((ratio) => {
      const option = make("option", "", ratio);
      option.value = ratio;
      unified.append(option);
    });
    unifiedLabel.append(unified);
    const autoLabel = make("label", "jsb-batchcreate-option jsb-batchcreate-option--check");
    const auto = make("input");
    auto.type = "checkbox";
    auto.dataset.jsbBatchcreateAuto = "1";
    auto.setAttribute("aria-label", "创建后自动运行");
    autoLabel.append(auto, make("span", "", "创建后自动运行"));
    options.append(unifiedLabel, autoLabel);

    const footer = make("footer", "jsb-batchcreate-footer");
    const progress = make("span", "jsb-batchcreate-progress", "待开始");
    progress.dataset.jsbBatchcreateProgress = "1";
    const result = make("div", "jsb-batchcreate-result");
    result.dataset.jsbBatchcreateResult = "1";
    const start = make("button", "jsb-batchcreate-start", "开始创建");
    start.type = "button";
    start.dataset.jsbBatchcreateStart = "1";
    start.addEventListener("click", () => void startCreation(panel));
    footer.append(progress, start);

    const matrixSection = buildMatrixSection(panel, currentPolicy, input);
    if (matrixSection) card.append(header, sequential, matrixSection, inputLabel, summary, preview, options, result, footer);
    else card.append(header, sequential, inputLabel, summary, preview, options, result, footer);
    panel.append(card);
    input.addEventListener("input", () => updatePreview(panel));
    unified.addEventListener("change", () => updatePreview(panel));
    updateSequentialImageSummary(panel);
    loadSequentialBatch(panel);
    return panel;
  }

  function openPanel() {
    if (creating) return;
    closePanel();
    const panel = createPanel();
    if (!panel) {
      toast("批量建任务策略不可用", "error");
      return;
    }
    document.body.append(panel);
    updatePreview(panel);
    void restoreDraft(panel).then(() => panel.querySelector("textarea")?.focus());
  }

  function ensureButton() {
    const actions = document.querySelector(".topbar-actions");
    if (!actions) return;
    if (!toolbarButton || !toolbarButton.isConnected) {
      toolbarButton = document.createElement("button");
      toolbarButton.id = BUTTON_ID;
      toolbarButton.type = "button";
      toolbarButton.className = "topbar-tool-button";
      toolbarButton.textContent = "⧉ 批量建任务";
      toolbarButton.title = "按多行提示词批量创建任务卡";
      toolbarButton.setAttribute("aria-label", "批量建任务");
      toolbarButton.addEventListener("click", openPanel);
    }
    if (toolbarButton.parentElement !== actions) actions.prepend(toolbarButton);
    toolbarButton.disabled = creating;
  }

  function scan() {
    scanQueued = false;
    ensureButton();
  }

  function scheduleScan() {
    if (scanQueued) return;
    scanQueued = true;
    window.setTimeout(scan, 0);
  }

  function init() {
    if (globalThis.__jsbBatchCreateUiInstalled || !document.body) return;
    globalThis.__jsbBatchCreateUiInstalled = true;
    if (globalThis.chrome?.runtime?.onMessage) chrome.runtime.onMessage.addListener(handleSequentialBatchMessage);
    scan();
    // P0：统一扫描调度（1 个观察器 + 单帧合并），缺失时回退到自建观察器。
    const scheduler = globalThis.__jsbDomScheduler;
    if (scheduler?.register) scheduler.register("batchCreate", scan, { selectors: [".topbar-actions"] });
    else {
      const observer = new MutationObserver(scheduleScan);
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  globalThis.__jsbBatchCreate = { openPanel, closePanel };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
