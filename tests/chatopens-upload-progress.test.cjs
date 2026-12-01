const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'contentScript.js'), 'utf8');
const functions = [
  /function composerIsUploading\(\) \{[\s\S]*?\n  \}/,
  /async function waitUntil\(check,[\s\S]*?\n  \}/,
  /async function uploadImages\(fileInput,[\s\S]*?\n  \}/
].map((pattern) => source.match(pattern)[0]);

function createUploadHarness(method, { stall = false, loseAttachment = false, provider = 'chatopens', geminiMirror = false } = {}) {
  const images = [{ name: 'a.png' }, { name: 'b.png' }];
  const attempts = [];
  let attachmentCount = 0;
  let now = 0;
  const progressCounts = [];
  // On the current ChatOpens page, previews can be present at time zero,
  // while the two progress bars disappear at different times.
  const progressCount = () => !attachmentCount ? 0 : stall || now < 3000 ? 2 : now < 6200 ? 1 : 0;
  const composerRegion = { querySelector: () => null, querySelectorAll: () => [] };
  const queryProgress = (selector) => {
    assert.match(selector, /role\s*=\s*["']progressbar["']/);
    assert.match(selector, /正在上传/);
    const count = progressCount();
    progressCounts.push(count);
    return count ? {} : null;
  };
  const fileInput = method === 'input' ? { dispatchEvent(event) {
    if (event.type === 'change') {
      attempts.push('input');
      attachmentCount = 2;
    }
  } } : null;
  const context = {
    CURRENT_PROVIDER: provider,
    document: { title: geminiMirror ? 'Gemini' : 'ChatGPT', querySelector: queryProgress },
    findComposer: () => ({}),
    findComposerRegion: () => composerRegion,
    findUploadInput: () => fileInput,
    findAttachmentButton: () => null,
    countComposerAttachments: () => loseAttachment && now >= 6200 ? 1 : attachmentCount,
    createUploadDeliveryLedger: () => ({ next: () => images, markDelivered() {} }),
    pasteUploadImages: async () => {
      attempts.push('paste');
      if (method !== 'paste') return { ok: false, attached: 0 };
      attachmentCount = 2;
      return { ok: true, attached: 2 };
    },
    dropUploadImages: async () => {
      attempts.push('drop');
      attachmentCount = 2;
      return true;
    },
    decodeImage: (image) => image,
    DataTransfer: class { items = { add() {} }; files = []; },
    Event,
    AdapterError: class extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    Date: { now: () => now },
    setTimeout: (resolve, delay) => { now += delay; resolve(); },
    jsbDiagWrite() {},
    jsbDiagSnapshot: () => ({})
  };
  vm.createContext(context);
  vm.runInContext(`${functions.join('\n')}\nthis.upload = uploadImages;`, context);
  return { run: () => context.upload(fileInput, images), now: () => now, progressCounts, attempts };
}

for (const [method, attempts] of [['paste', ['paste']], ['input', ['paste', 'input']], ['drop', ['paste', 'drop']]]) {
  test(`ChatOpens ${method} waits for all upload progress bars, not just two previews`, async () => {
    const harness = createUploadHarness(method);
    await harness.run();
    assert.equal(harness.now(), 6200);
    assert.deepEqual([...new Set(harness.progressCounts)], [2, 1, 0]);
    assert.deepEqual(harness.attempts, attempts);
  });
}

test('ChatOpens file upload timeout stops the task without a duplicate drop', async () => {
  const harness = createUploadHarness('input', { stall: true });
  await assert.rejects(harness.run(), { reason: 'upload_failed' });
  assert.deepEqual(harness.attempts, ['paste', 'input']);
});

test('ChatOpens rejects missing references even when the upload progress bars disappear', async () => {
  const harness = createUploadHarness('paste', { loseAttachment: true });
  await assert.rejects(harness.run(), { reason: 'upload_failed' });
});

test('ChatOpens progress bars do not gate the Gemini mirror or other providers', async () => {
  for (const options of [{ geminiMirror: true }, { provider: 'chatgpt' }]) {
    const harness = createUploadHarness('paste', options);
    await harness.run();
    assert.equal(harness.now(), 0);
    assert.deepEqual(harness.progressCounts, []);
  }
});
