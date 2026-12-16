'use strict';

const { randomBytes, createHash } = require('node:crypto');
const CHUNK = 384 * 1024;
const MAX_TOTAL = 48 * 1024 * 1024;
const MAX_IMAGE = 16 * 1024 * 1024;
const TTL = 90 * 60 * 1000;
const token = () => randomBytes(24).toString('hex');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;
function requireThat(ok, detail = '联动请求无效') {
  if (!ok) throw Object.assign(new Error(detail), { publicMessage: detail });
}
function conversation(url) {
  requireThat(typeof url === 'string' && /^https:\/\/gemini\.google\.com\/(?:u\/\d{1,4}\/)?app(?:\/[\w-]{1,128})?$/.test(url), '请打开 Gemini 官网的对话页面');
  return url;
}
function decode(value, max) {
  requireThat(typeof value === 'string' && value.length && value.length <= Math.ceil(max / 3) * 4, '图片大小异常');
  const data = Buffer.from(value, 'base64');
  requireThat(data.length <= max && data.toString('base64') === value, '图片编码错误');
  return data;
}
function verifyImage(bytes, type) {
  const ok = type === 'image/png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    : type === 'image/jpeg' ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
    : type === 'image/webp' ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    : type === 'image/gif' && /^GIF8[79]a/.test(bytes.toString('ascii', 0, 6));
  requireThat(ok, '仅接受 PNG、JPEG、WebP、GIF 图片，请检查文件内容');
}
function validateFiles(files) {
  requireThat(Array.isArray(files) && files.length <= 10, '每次最多 10 张图片');
  let total = 0;
  for (const f of files) {
    requireThat(f && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.mimeType)
      && Number.isInteger(f.size) && f.size > 0 && f.size <= MAX_IMAGE && hashPattern.test(f.sha256), '图片格式或大小不正确，单张上限 16 MiB');
    total += f.size;
  }
  requireThat(total <= MAX_TOTAL, '图片合计上限 48 MiB');
  return total;
}
function checkBinding(binding) {
  requireThat(binding && Number.isInteger(binding.tab) && binding.tab >= 0
    && typeof binding.document === 'string' && /^[a-z0-9-]{1,100}$/i.test(binding.document)
    && hashPattern.test(binding.account) && Number.isSafeInteger(binding.turns) && binding.turns >= 0, '请重新确认标签页');
  conversation(binding.url);
}
function samePage(a, b) {
  return a.tab === b.tab && a.document === b.document && a.account === b.account;
}

class GeminiTasks {
  constructor(report, now = Date.now) {
    this.report = report;
    this.now = now;
    this.jobs = new Map();
    this.receipts = new Map();
  }
  sweep() {
    for (const map of [this.jobs, this.receipts]) {
      for (const [id, job] of map) if (job.expires <= this.now()) map.delete(id);
    }
  }
  revoke(key, runId) {
    for (const [id, j] of this.jobs) {
      if (j.key === key && j.runId === runId) this.jobs.delete(id);
    }
  }
  prepare({ key, projectId, taskId, runId, prompt, images, mode, target }) {
    this.sweep();
    conversation(target);
    requireThat([projectId, taskId, runId, key].every(x => typeof x === 'string' && x.length)
      && ['text', 'image'].includes(mode) && typeof prompt === 'string' && prompt.trim() && Buffer.byteLength(prompt) <= 65536,
      '请填写任务文字，最多 64 KiB');
    requireThat(this.jobs.size < 12 && ![...this.jobs.values()].some(j => j.key === key), '请先完成或取消已有任务');
    requireThat(Array.isArray(images) && images.length <= 10, '最多 10 张参考图');
    let size = 0;
    const refs = images.map(({ base64, mimeType }) => {
      const data = decode(base64, MAX_IMAGE);
      size += data.length;
      requireThat(size <= MAX_TOTAL, '参考图合计上限 48 MiB');
      verifyImage(data, mimeType);
      return { data, mimeType, size: data.length, sha256: digest(data) };
    });
    const id = token();
    this.jobs.set(id, { id, key, projectId, taskId, runId, prompt, refs, target, mode,
      expires: this.now() + TTL, state: 'preview', deliveryId: token() });
    return id;
  }
  approve(id) {
    this.sweep();
    const job = this.jobs.get(id);
    requireThat(job?.state === 'preview', '任务已取消或过期');
    job.state = 'ready';
  }
  async reportEvent(job, event, payload = {}) {
    const { projectId, taskId, runId, deliveryId } = job;
    const reply = await this.report({ type: 'GEMINI_BROWSER_EVENT', event, projectId, taskId, runId, deliveryId, ...payload });
    requireThat(reply?.accepted === true, '画境尚未确认，请检查任务和连接，只重试回传');
  }
  async reject(id) {
    const job = this.jobs.get(id);
    requireThat(job?.state === 'preview', '任务已结束');
    await this.finish(job, 'declined');
  }
  async finish(job, event, payload) {
    requireThat(!job.busy, '画境正在保存，请稍候');
    job.busy = true;
    try {
      await this.reportEvent(job, event, payload);
      this.jobs.delete(job.id);
      const { id, runId, grant, deliveryId, owner } = job;
      if (grant) this.receipts.set(id, { runId, grant, deliveryId, owner, event, expires: this.now() + TTL });
      return { saved: event === 'result', event, deliveryId };
    } finally { job.busy = false; }
  }
  async request(m) {
    this.sweep();
    requireThat(m && /^[a-f0-9]{48}$/.test(m.owner));
    if (m.op === 'list') {
      return { jobs: [...this.jobs.values()].filter(j => j.state !== 'preview' && (!j.owner || j.owner === m.owner))
        .map(j => ({ id: j.id, mode: j.mode, count: j.refs.length, state: j.state, target: j.binding?.url || j.target })) };
    }
    const job = this.jobs.get(m.id);
    if (!job) {
      const r = this.receipts.get(m.id);
      requireThat(r && m.owner === r.owner && m.grant === r.grant && m.runId === r.runId
        && m.deliveryId === r.deliveryId && ['commit', 'status'].includes(m.op), '任务已结束、过期或被取消');
      return { saved: r.event === 'result', event: r.event, deliveryId: r.deliveryId };
    }
    requireThat(!job.busy && job.state !== 'preview', '任务尚未就绪或正在保存');
    const b = m.binding;
    if (m.op === 'claim') {
      checkBinding(b);
      const fresh = job.state === 'ready';
      requireThat(fresh || job.owner === m.owner, '其他浏览器已接收该任务');
      const target = job.binding?.url || job.target;
      const newChat = target.endsWith('/app');
      const initial = fresh && newChat && b.url.endsWith('/app') && !b.turns;
      const promoted = !fresh && newChat && b.url.startsWith(target + '/') && b.turns === job.baseline + 1;
      requireThat(initial || b.url === target && (!fresh || !newChat) || promoted, '请在目标会话中接收，或先新建空白对话');
      if (!fresh) {
        requireThat(m.rebind === true && b.account === job.binding.account
          && (b.turns === job.baseline || b.turns === job.baseline + 1)
          && (!job.turn || job.turn === b.question), '账号或轮次已变化，请回到原会话');
      }
      for (const j of this.jobs.values()) {
        if (j !== job && j.owner === m.owner && (j.binding.tab === b.tab || (!newChat && j.binding.url === b.url))) {
          requireThat(false, '当前标签或会话已绑定其他任务');
        }
      }
      if (fresh) {
        job.baseline = b.turns;
        job.state = 'claimed';
        job.owner = m.owner;
      }
      job.grant = token();
      job.binding = b;
      const { runId, deliveryId, grant, prompt, state, mode, baseline } = job;
      return { runId, deliveryId, grant, prompt, state, mode, baseline, chunk: CHUNK,
        files: job.refs.map(({ size, sha256, mimeType }) => ({ size, sha256, mimeType })) };
    }
    requireThat(job.grant && m.owner === job.owner && m.grant === job.grant && m.runId === job.runId
      && m.deliveryId === job.deliveryId, '绑定失效，请重新确认任务');
    if (m.op === 'status') return { state: job.state };
    checkBinding(b);
    const a = job.binding;
    requireThat(samePage(a, b), '页面或账号已切换，请重新确认');
    const promotion = m.op === 'sent' && a.url.endsWith('/app') && b.url.startsWith(a.url + '/');
    requireThat(b.url === a.url || promotion, '会话已变化，请回到原会话');
    if (m.op === 'cancel') return this.finish(job, 'cancelled');
    if (m.op === 'read') {
      const file = job.refs[m.index];
      const offset = m.seq * CHUNK;
      requireThat(Number.isInteger(m.index) && file && Number.isInteger(m.seq) && offset >= 0 && offset < file.size);
      return { index: m.index, seq: m.seq, data: file.data.subarray(offset, offset + CHUNK).toString('base64') };
    }
    if (m.op === 'draft') {
      requireThat(job.state === 'claimed' && b.turns === job.baseline && m.count === job.refs.length && m.matched === true, '请核对全部附件与正文');
      job.state = 'draft';
      return { state: job.state };
    }
    requireThat(!b.url.endsWith('/app') && b.turns === job.baseline + 1 && hashPattern.test(b.question), '未确认本轮新提问或已进入下一轮');
    if (m.op === 'sent') {
      requireThat(m.confirmed === true && m.count === job.refs.length && (!job.turn || job.turn === b.question), '请先核实网页中实际发送的文字和附件');
      if (m.actualText !== undefined) {
        requireThat(typeof m.actualText === 'string' && Buffer.byteLength(m.actualText) <= 256 * 1024 &&
          digest(m.actualText.replace(/\s+/g, ' ').trim()) === b.question, '网页正文与本轮提问不符');
        job.actualText = m.actualText;
      }
      job.binding = b;
      job.turn = b.question;
      job.state = 'sent';
      await this.reportEvent(job, 'sent', { conversationUrl: b.url, actualText: job.actualText });
      return { state: job.state };
    }
    requireThat(job.state === 'sent' && job.turn === b.question, '请先确认本轮提问');
    if (m.op === 'begin') {
      validateFiles(m.files);
      requireThat(typeof m.text === 'string' && Buffer.byteLength(m.text) <= 256 * 1024, '回复正文上限 256 KiB');
      requireThat(job.mode === 'image' ? m.files.length > 0 : !!m.text.trim() && !m.files.length, '请按所选结果类型回传');
      const signature = digest(JSON.stringify([m.text, m.files.map(f => [f.size, f.mimeType, f.sha256])]));
      requireThat(!job.committing || job.committing === signature, '保存状态未确认，只可补交相同结果');
      if (job.upload?.signature === signature) return { offsets: job.upload.files.map(f => f.received) };
      job.upload = { signature, text: m.text, files: m.files.map(({ size, sha256, mimeType }) =>
        ({ size, sha256, mimeType, chunks: [], received: 0 })) };
      return { offsets: job.upload.files.map(() => 0) };
    }
    const upload = job.upload;
    requireThat(upload, '请重新选择本轮结果');
    if (m.op === 'write') {
      const f = upload.files[m.index];
      requireThat(Number.isInteger(m.index) && f && m.seq === f.chunks.length, '结果分块顺序错误');
      const bytes = decode(m.data, CHUNK);
      requireThat(bytes.length === Math.min(CHUNK, f.size - f.received), '结果分块大小错误');
      f.chunks.push(bytes);
      f.received += bytes.length;
      return { seq: m.seq };
    }
    requireThat(m.op === 'commit');
    const images = upload.files.map(f => {
      requireThat(f.received === f.size, '图片不完整');
      const bytes = Buffer.concat(f.chunks);
      if (digest(bytes) !== f.sha256) {
        f.chunks = [];
        f.received = 0;
        throw Error('图片校验失败，请补交该张图片');
      }
      verifyImage(bytes, f.mimeType);
      requireThat(!job.refs.some(ref => ref.sha256 === f.sha256), '回传图片和参考图相同，请检查原图');
      return { mimeType: f.mimeType, base64: bytes.toString('base64') };
    });
    const normalize = s => s.replace(/\s+/gu, '').replace(/^Gemini(?:说|回答|said)?[：:]?/iu, '').replace(/[，,。.!！]/gu, '');
    const reply = normalize(upload.text);
    const refused = !images.length && /^(?:我只是一个语言模型(?:无法提供这方面的帮助|理解不了这个问题因此没法帮上忙)|由于程序代码的局限我没法办到)$/u.test(reply)
      && !normalize(job.prompt).includes(reply);
    job.committing = upload.signature;
    return this.finish(job, refused ? 'refused' : 'result', {
      images, responseText: upload.text, conversationUrl: b.url, imageResultExpected: job.mode === 'image'
    });
  }
}
module.exports = { GeminiTasks, CHUNK, conversation };
