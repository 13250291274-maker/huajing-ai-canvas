'use strict';

// This function runs in the isolated world of the one tab the user picked.
// Never submit, trigger Enter, read cookies or fetch any resource.
async function geminiPage(action, expected, draft) {
  const error = message => ({ error: message });
  if (window !== window.top || location.origin !== 'https://gemini.google.com'
    || !/^\/(?:u\/\d{1,4}\/)?app(?:\/[\w-]{1,128})?\/?$/.test(location.pathname)) {
    return error('请在已登录的 Gemini 官网对话中点击扩展');
  }
  const url = location.origin + location.pathname.replace(/\/$/, '');
  const compact = s => String(s || '').replace(/\s+/g, ' ').trim();
  const hash = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map(x => x.toString(16).padStart(2, '0')).join('');
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible)
    .filter(x => !x.parentElement?.closest(selector));
  const editor = () => [...document.querySelectorAll(
    'rich-textarea [contenteditable="true"],.ql-editor[contenteditable="true"],input-area-v2 [contenteditable="true"],[contenteditable="true"][role="textbox"],[contenteditable="true"][aria-label*="Gemini" i],[contenteditable="true"][aria-label*="问"],textarea[aria-label*="Gemini" i]'
  )].find(visible);
  const view = editor();
  const area = view?.closest('input-area-v2,input-area,[data-test-id="input-area"],form') || view?.parentElement?.parentElement || view?.parentElement;
  const questions = all('user-query,[data-test-id="user-query"]');
  const last = questions.at(-1);
  const querySource = last?.querySelector('.query-text,[data-test-id="query-text"]') || last;
  let rawQueryText = '';
  if (querySource) {
    const queryClone = querySource.cloneNode(true);
    queryClone.querySelectorAll('button, mat-icon, [role="button"], script, style, svg').forEach(el => el.remove());
    rawQueryText = queryClone.innerText || queryClone.textContent || '';
  }
  const text = compact(rawQueryText);
  // Only a local digest of the visible account indicator is used as a change detector.
  const indicator = document.querySelector('a[href*="SignOutOptions"],[aria-label*="Google Account"],[aria-label*="Google 账号"],[aria-label*="Google 帐号"]');
  const label = indicator?.getAttribute('aria-label') || '';
  const account = await hash((location.pathname.match(/^\/u\/(\d+)/)?.[1] || '0') + '|' + label);
  const snap = { url, account, turns: questions.length, question: text ? await hash(text) : '' };
  if (action === 'inspect') return { snap };
  if (!expected || expected.account !== account || expected.url !== url || expected.turns !== snap.turns
    || expected.question !== snap.question) return error('页面已变化，请重新核对任务');
  const generating = () => all('button[aria-label*="Stop response" i],button[aria-label*="停止生成"],button[aria-label*="停止回答"],button.stop,[data-test-id="stop-button"]').length > 0;
  if (action === 'answer') {
    if (!last || !text || generating()) return error('还没有完整的本轮提问和回复，请等待生成结束');
    const answer = all('model-response,[data-test-id="model-response"]').filter(el =>
      last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
    if (!answer) return error('未找到本轮新回复，已暂停。请检查原会话');
    const parts = all('message-content,.markdown,[data-test-id="response-content"]', answer);
    const selection = window.getSelection();
    const selected = selection && answer.contains(selection.anchorNode) && answer.contains(selection.focusNode)
      ? selection.toString().trim() : '';
    const visibleRefs = all('user-query-file, .file-preview, .image-preview, [data-test-id="attachment-preview"]', last).length;
    const encodeBytes = bytes => {
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      }
      return btoa(binary);
    };
    const seenSrc = new Set();
    const imgElements = [...answer.querySelectorAll('img')].filter(img => {
      if (!visible(img)) return false;
      const alt = (img.getAttribute('alt') || '').trim();
      if (/^(?:avatar|profile|logo|icon|头像)$/i.test(alt)) return false;
      const w = Math.max(img.naturalWidth || 0, img.width || 0, img.getBoundingClientRect().width || 0);
      const h = Math.max(img.naturalHeight || 0, img.height || 0, img.getBoundingClientRect().height || 0);
      if (w < 96 || h < 96) return false;
      const src = img.currentSrc || img.src || '';
      if (!src || seenSrc.has(src)) return false;
      seenSrc.add(src);
      return true;
    }).slice(0, 10);
    const capturedImages = [];
    for (const img of imgElements) {
      const src = img.currentSrc || img.src || '';
      let added = false;
      try {
        const res = await fetch(src, { credentials: 'include' });
        if (res.ok) {
          const blob = await res.blob();
          const mimeType = (blob.type || '').split(';')[0].trim().toLowerCase();
          if (/^image\/(png|jpeg|webp|gif)$/.test(mimeType) && blob.size > 0 && blob.size <= 16 * 1024 * 1024) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6);
            capturedImages.push({ name: `gemini-${capturedImages.length + 1}.${ext}`, mimeType, data: encodeBytes(bytes) });
            added = true;
          }
        }
      } catch {}
      if (!added && img.complete && img.naturalWidth >= 96 && img.naturalHeight >= 96) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          const dataUrl = canvas.toDataURL('image/png');
          const b64 = dataUrl.split(',')[1];
          if (b64 && b64.length <= 22 * 1024 * 1024) {
            capturedImages.push({ name: `gemini-${capturedImages.length + 1}.png`, mimeType: 'image/png', data: b64 });
          }
        } catch {}
      }
    }
    const partsText = parts.map(p => (p.innerText || p.textContent || '').trim()).filter(Boolean).join('\n\n');
    let fallbackText = '';
    if (!selected && !partsText) {
      const answerClone = answer.cloneNode(true);
      answerClone.querySelectorAll('button, mat-icon, [role="button"], script, style, svg, [aria-hidden="true"]').forEach(el => el.remove());
      fallbackText = (answerClone.innerText || answerClone.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    }
    return {
      snap,
      text,
      visibleRefs,
      reply: selected || partsText || fallbackText,
      capturedImages
    };
  }
  if (!view || !view.isConnected) return error('未找到可见的 Gemini 输入框，请确认当前标签页已登录且停留在对话页');
  if (!area) return error('未定位到 Gemini 输入区域，未改动网页');
  if (generating()) return error('检测到 Gemini 正在生成回复，请等待生成结束后再填入');
  const content = el => compact(el?.value ?? el?.innerText);
  const attachments = () => {
    const cards = all('file-chip,file-preview,attachment-preview,uploader-file-preview,[data-test-id="file-preview"],[data-test-id="attachment-preview"],[data-test-id*="image-preview"],.attachment-preview,.file-preview,.image-preview,.uploaded-file', area);
    const remove = all('button[aria-label*="Remove" i],button[aria-label*="删除"],button[aria-label*="移除"],button[data-test-id*="remove-file"],button[data-test-id*="cancel-upload"]', area);
    const thumbs = [...area.querySelectorAll('img')].filter(img => {
      if (!visible(img)) return false;
      const alt = (img.getAttribute('alt') || '').trim();
      if (/^(?:avatar|profile|logo|icon|头像)$/i.test(alt)) return false;
      const rect = img.getBoundingClientRect();
      return rect.width >= 32 && rect.height >= 32;
    });
    return Math.max(cards.length, remove.length, thumbs.length);
  };
  const loading = () => all('[role="progressbar"],[aria-busy="true"],mat-spinner,mat-progress-spinner', area).length > 0;
  if (action === 'fill') {
    if (content(view) || attachments() || loading()) return error('已有草稿、附件或上传中。请手动核对，未覆盖');
    view.focus();
    if (view.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(view, draft.prompt);
      view.dispatchEvent(new InputEvent('input', { bubbles: true, data: draft.prompt, inputType: 'insertText' }));
    } else {
      const range = document.createRange();
      range.selectNodeContents(view);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand('insertText', false, draft.prompt);
    }
    await new Promise(resolve => setTimeout(resolve, 350));
    if (editor() !== view || !area.isConnected || content(view) !== compact(draft.prompt)
      || attachments() || loading() || generating() || location.origin + location.pathname.replace(/\/$/, '') !== url) {
      return error('无法确认输入区，已停止。请检查草稿并手动补充，切勿重复粘贴');
    }
  }
  if (action === 'attach') {
    if (content(view) !== compact(draft.prompt) || attachments() !== draft.index || loading()) {
      return error('附件数、草稿或上传状态变化，已停止。请检查官网并手动补齐缺少的附件');
    }
    const transfer = new DataTransfer();
    const img = draft.image;
    const bytes = Uint8Array.from(atob(img.data), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], img.name, { type: img.mimeType }));
    view.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    // One paste per image. Never retransmit an uncertain upload.
    for (let attempt = 0; attempt < 60; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      if (!area.isConnected || generating() || (attachments() > draft.index && !loading())) break;
    }
  }
  return { snap, matched: content(editor()) === compact(draft.prompt), count: attachments(), loading: loading() };
}
