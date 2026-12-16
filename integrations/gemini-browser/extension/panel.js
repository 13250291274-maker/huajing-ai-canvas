'use strict';

const $ = id => document.getElementById(id);
const tabId = Number(new URL(location.href).searchParams.get('tab'));
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const sha256 = async bytes => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
const normalize = s => s.replace(/\s+/g, ' ').trim();
const encode = data => {
  let binary = '';
  for (let offset = 0; offset < data.length; offset += 8192) {
    binary += String.fromCharCode(...data.subarray(offset, offset + 8192));
  }
  return btoa(binary);
};
let owner, ticket, job, binding, answer, busy = false, jobs = [], images = [], capturedFiles = [];
let port, pending;
function notice(text, warn = false) {
  $('status').textContent = text;
  $('status').classList.toggle('warn', warn);
}
function check(ok, message) {
  if (!ok) throw new Error(message);
}
function invoke(op, payload = {}) {
  check(!pending, '正在等待上一次操作');
  if (!port) {
    const session = chrome.runtime.connect({ name: 'huajing' });
    port = session;
    session.onMessage.addListener(reply => {
      if (session === port && pending) pending(reply);
    });
    session.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (session !== port) return;
      port = null;
      $('connection').textContent = '已断开 · 操作时会重新连接';
      pending?.({ error: '请确认画境已启动、已准备任务，且扩展 ID 与本机注册一致。已发送时只重试回传。' });
    });
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      port?.disconnect();
      port = null;
      pending?.({ error: '本机等待超时，请先检查画布。不要再次发送' });
    }, 50000);
    pending = reply => {
      clearTimeout(timeout);
      pending = null;
      if (reply?.ok) {
        $('connection').textContent = browserName() + ' · 已连接本机画境';
        resolve(reply);
      } else reject(new Error(reply?.error || '连接异常'));
    };
    try { port.postMessage({ op, owner, ...ticket, binding, ...payload }); }
    catch { pending({ error: '本机已断开，请重试本次操作' }); port = null; }
  });
}
function browserName() { return navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome / Chromium'; }
async function run(fn) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('button, input, select').forEach(el => { el.disabled = true; });
  try { await fn(); }
  catch (error) { notice(error.message || '已停止，请检查原会话', true); }
  finally {
    busy = false;
    document.querySelectorAll('button, input, select').forEach(el => { el.disabled = false; });
  }
}
async function page(action, draft) {
  const tab = await chrome.tabs.get(tabId);
  check(tab.active && tab.url && new URL(tab.url).origin === 'https://gemini.google.com',
    '请回到原 Gemini 官网标签。若已刷新，请重新点击扩展并确认任务');
  const target = action === 'inspect' ? { tabId, frameIds: [0] } : { tabId, documentIds: [binding.document] };
  const [output] = await chrome.scripting.executeScript({
    target, world: 'ISOLATED', func: geminiPage, args: [action, binding || null, draft || null]
  });
  check(output?.frameId === 0 && output.documentId && output.result?.snap, output?.result?.error || '官网页面不匹配，请重新确认');
  const state = { ...output.result.snap, tab: tabId, document: output.documentId };
  return { ...output.result, state };
}
async function inspect(allowPromotion = false) {
  const { state } = await page('inspect');
  if (binding) {
    const promoted = allowPromotion && binding.url.endsWith('/app') && state.url.startsWith(binding.url + '/');
    check(state.document === binding.document && state.account === binding.account && (binding.url === state.url || promoted),
      '账号、页面或会话已变化，请回到原会话后重新确认');
  }
  return state;
}
function reset() {
  ticket = job = binding = answer = null;
  images = [];
  capturedFiles = [];
  $('draft').hidden = $('result').hidden = true;
  $('confirmed').checked = false;
  $('prompt').value = $('reply').value = $('images').value = '';
  $('question').textContent = '';
  for (const area of ['refs', 'previews']) {
    for (const img of $(area).querySelectorAll('img')) URL.revokeObjectURL(img.src);
    $(area).replaceChildren();
  }
}
function gallery(area, file, download) {
  const img = document.createElement('img');
  img.src = URL.createObjectURL(file);
  img.alt = file.name;
  if (!download) return $(area).append(img);
  const link = document.createElement('a');
  link.href = img.src;
  link.download = file.name;
  link.title = '保存 ' + file.name;
  link.append(img);
  $(area).append(link);
}
async function reload() {
  reset();
  $('jobs').replaceChildren(new Option('选择与画布一致的编号', ''));
  $('connection').textContent = browserName() + ' · 正在检查连接';
  const state = await inspect();
  owner = (await chrome.storage.session.get('owner')).owner;
  if (!owner) {
    owner = hex(crypto.getRandomValues(new Uint8Array(24)));
    await chrome.storage.session.set({ owner });
  }
  jobs = (await invoke('list')).jobs;
  for (const j of jobs) {
    const title = j.id.slice(0, 8) + ' · ' + (j.mode === 'text' ? '对话' : '生图') + ' · ' + j.count + ' 图 · '
      + (j.state === 'ready' ? '接收' : '重新关联') + (j.target.endsWith('/app') ? ' 新会话' : ' …' + j.target.slice(-8));
    $('jobs').append(new Option(title, j.id));
  }
  notice(jobs.length ? '请核对任务编号与当前会话 ' + (state.url.endsWith('/app') ? '（新对话）' : '…' + state.url.slice(-8)) : '暂无任务，请先在桌面画境确认准备');
}
async function claim() {
  const selected = jobs.find(x => x.id === $('jobs').value);
  check(selected, '请先选择任务编号');
  reset();
  binding = await inspect();
  const rebind = selected.state !== 'ready';
  if (rebind && !confirm('确认这是原账号、原会话和本轮提问？原联动窗口将失效。请勿再次发送。')) return;
  job = await invoke('claim', { id: selected.id, rebind });
  selected.state = job.state;
  const { grant, runId, deliveryId } = job;
  ticket = { id: selected.id, grant, runId, deliveryId };
  $('summary').textContent = selected.id.slice(0, 8) + ' · ' + (job.mode === 'image' ? '生图' : '对话') + ' · 参考图 ' + job.files.length + ' 张';
  $('prompt').value = job.prompt;
  for (const [index, f] of job.files.entries()) {
    const bytes = new Uint8Array(f.size);
    for (let seq = 0, offset = 0; offset < f.size; seq++, offset += job.chunk) {
      notice('正在校验参考图 ' + (index + 1) + ' / ' + job.files.length);
      const packet = await invoke('read', { index, seq });
      const part = Uint8Array.from(atob(packet.data), c => c.charCodeAt(0));
      check(packet.seq === seq && packet.index === index && part.length === Math.min(job.chunk, f.size - offset), '参考图分块异常');
      bytes.set(part, offset);
    }
    check(await sha256(bytes) === f.sha256, '参考图校验失败，请重新接收');
    const name = 'ref-' + (index + 1) + '.' + f.mimeType.slice(6);
    images.push({ name, mimeType: f.mimeType, data: encode(bytes) });
    gallery('refs', new File([bytes], name, { type: f.mimeType }), true);
  }
  const current = await inspect(true);
  $('draft').hidden = false;
  $('fill').hidden = $('check').hidden = job.state === 'sent' || current.turns !== job.baseline;
  notice(rebind ? '已重新关联，请先查看原会话。已有提问时只读取本轮回复。' : '请确认账号与参考图，然后选择填入官网。');
}
async function prepare(action) {
  const current = await inspect();
  check(current.turns === job.baseline && job.state !== 'sent', '已有新提问，请检查原会话，不要重发');
  binding = current;
  await invoke('status');
  let draft = await page(action, { prompt: job.prompt });
  if (action === 'fill') {
    for (const [index, image] of images.entries()) {
      if (!draft.matched || draft.loading || draft.count !== index) break;
      notice('正在准备参考图 ' + (index + 1) + ' / ' + images.length);
      await invoke('status');
      draft = await page('attach', { index, image, prompt: job.prompt });
    }
  }
  check(draft.matched && !draft.loading && draft.count === images.length,
    '检测到 ' + draft.count + '/' + images.length + ' 张，未确认就绪。请检查正文、等待上传或手动补齐并核对，请勿重复填入');
  if (job.state === 'claimed') job.state = (await invoke('draft', { matched: true, count: draft.count })).state;
  notice('草稿已匹配，' + images.length + ' 张附件。请复查后在官网亲自发送。');
}
async function read() {
  $('result').hidden = true;
  $('confirmed').checked = false;
  binding = await inspect(true);
  check(binding.turns === job.baseline + 1 && !binding.url.endsWith('/app'), '请确认本轮只有一条新提问，并等待正式会话地址出现');
  answer = await page('answer');
  const question = normalize(answer.text), original = normalize(job.prompt);
  check(question !== original + ' ' + original && question !== original + original, '本轮疑似重复输入，已暂停。请检查官网');
  if (answer.visibleRefs > 0) check(answer.visibleRefs === images.length, '本轮可见附件数不符合任务，请先检查官网，已暂停');
  if (question !== original && !confirm('官网提问与草稿不同。请核实这是你修改的本轮提问，再确认关联。\\n\\n' + answer.text.slice(0, 600))) return;
  if (images.length && !answer.visibleRefs && !confirm('页面未提供可核对的附件计数。请查看本轮提问，确认已实际发送 ' + images.length + ' 张图后再继续。')) return;
  await invoke('sent', { count: images.length, confirmed: true, actualText: answer.text });
  job.state = 'sent';
  $('fill').hidden = $('check').hidden = true;
  $('question').textContent = (question === original ? '已发送 · ' : '内容有变化，请核对 · ') + answer.text;
  const image = job.mode === 'image';
  $('imageArea').hidden = !image;
  $('reply').hidden = $('textLabel').hidden = image;
  $('reply').value = answer.reply;
  for (const el of $('previews').children) URL.revokeObjectURL(el.src);
  $('previews').replaceChildren();
  capturedFiles = [];
  if (image && Array.isArray(answer.capturedImages)) {
    for (const item of answer.capturedImages.slice(0, 10)) {
      if (!item?.data || !/^image\/(png|jpeg|webp|gif)$/.test(item.mimeType || '')) continue;
      const bytes = Uint8Array.from(atob(item.data), c => c.charCodeAt(0));
      if (bytes.length > 0 && bytes.length <= 16 * 1024 * 1024) {
        const file = new File([bytes], item.name || `gemini-${capturedFiles.length + 1}.png`, { type: item.mimeType });
        capturedFiles.push(file);
        gallery('previews', file, false);
      }
    }
  }
  $('confirmText').textContent = '我已核对当前账号、本轮实际提问、' + job.files.length + ' 张参考图和本轮完整结果';
  $('result').hidden = false;
  notice(image
    ? (capturedFiles.length
      ? `已自动抓取 ${capturedFiles.length} 张生成图片；核对无误后勾选并点击「确认并回传画境」（如需替换更高清原图可在下方手动选文件）`
      : '未自动抓到原图，请从本轮回复下载原图后在下方选择文件回传。')
    : '请核对回复。可先在网页选中文字，再重新读取。');
}
async function commit() {
  check($('confirmed').checked && answer, '请先核对本轮提问、附件数和结果');
  const status = await invoke('status');
  if (status.event) return done(status);
  const current = await inspect();
  check(current.turns === binding.turns && current.question === binding.question, '提问已变化，请检查原会话');
  const isImage = job.mode === 'image';
  const text = isImage ? '' : answer.reply;
  const picked = [...$('images').files];
  const files = isImage ? (picked.length ? picked : capturedFiles) : [];
  check(isImage ? files.length > 0 : text.trim(), '未选择有效结果');
  check(files.length <= 10 && files.reduce((n, f) => n + f.size, 0) <= 48 * 1024 * 1024, '最多 10 张，合计 48 MiB');
  const meta = [];
  for (const f of files) {
    check(f.size > 0 && f.size <= 16 * 1024 * 1024, '单张图片最大 16 MiB');
    meta.push({ size: f.size, mimeType: f.type, sha256: await sha256(await f.arrayBuffer()) });
  }
  const upload = await invoke('begin', { text, files: meta });
  for (const [index, f] of files.entries()) {
    const start = upload.offsets?.[index] ?? 0;
    check(Number.isSafeInteger(start) && start >= 0 && start <= f.size && (start === f.size || start % job.chunk === 0), '分块回执无效');
    for (let offset = start, seq = Math.ceil(start / job.chunk); offset < f.size; offset += job.chunk, seq++) {
      notice('回传原图 ' + (index + 1) + ' / ' + files.length + ' · ' + Math.floor(100 * offset / f.size) + '%');
      const data = encode(new Uint8Array(await f.slice(offset, offset + job.chunk).arrayBuffer()));
      const reply = await invoke('write', { index, seq, data });
      check(reply.seq === seq, '结果分块未确认');
    }
  }
  const last = await inspect();
  check(last.turns === binding.turns && last.question === binding.question, '会话有变化，已暂停回传');
  notice('等待画布确认保存…');
  done(await invoke('commit'));
}
function done(reply) {
  check(reply.deliveryId === ticket.deliveryId, '回执不匹配，请检查画布');
  const option = $('jobs').selectedOptions[0];
  if (option?.value) option.remove();
  $('jobs').value = '';
  reset();
  notice(reply.saved ? '画境已确认保存。可回到画布继续本对话。'
    : reply.event === 'refused' ? '疑似通用拒答，已转为人工处理，未重发。' : '联动已取消，官网内容未改动。');
}
$('reload').onclick = () => run(reload);
$('jobs').onchange = reset;
$('claim').onclick = () => run(claim);
$('fill').onclick = () => run(() => prepare('fill'));
$('check').onclick = () => run(() => prepare('check'));
$('copy').onclick = () => run(async () => { await navigator.clipboard.writeText(job.prompt); notice('已复制，请手动核对草稿'); });
$('read').onclick = () => run(read);
$('commit').onclick = () => run(commit);
$('images').onchange = () => {
  $('confirmed').checked = false;
  for (const el of $('previews').children) URL.revokeObjectURL(el.src);
  $('previews').replaceChildren();
  const picked = [...$('images').files];
  const list = picked.length ? picked : capturedFiles;
  for (const f of list.slice(0, 10)) {
    if (f.size <= 16 * 1024 * 1024 && /^image\/(png|jpeg|gif|webp)$/.test(f.type)) gallery('previews', f, false);
  }
};
$('cancel').onclick = () => run(async () => {
  if (confirm('取消本次画境联动？官网上的内容不会被撤销。')) done(await invoke('cancel'));
});
void run(reload);
