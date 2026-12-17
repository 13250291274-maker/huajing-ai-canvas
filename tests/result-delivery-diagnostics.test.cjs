const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const contentSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'contentScript.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'background.js'), 'utf8');
const backgroundNetworkPath = path.join(__dirname, '..', 'renderer', 'canvas', 'background', 'network.js');
const fetchImageFailureResponseSource = backgroundSource.match(/function fetchImageFailureResponse\(error\) \{[\s\S]*?\n\}/)?.[0];
const helperStart = contentSource.indexOf('  function resultDiagnosticCode(');
const helperEnd = contentSource.indexOf('  async function imageUrlToBase64(', helperStart);
const resultDiagnosticHelpersSource = helperStart >= 0 && helperEnd > helperStart
  ? contentSource.slice(helperStart, helperEnd)
  : '';
const imageUrlToBase64Source = contentSource.match(/  async function imageUrlToBase64\(url, projectId, taskId[\s\S]*?\n  \}/)?.[0];
const reportSource = contentSource.match(/  async function report\(message, signal\) \{[\s\S]*?\n  \}/)?.[0];
assert.ok(imageUrlToBase64Source, 'content script must define imageUrlToBase64');
assert.ok(resultDiagnosticHelpersSource, 'content script must define safe result diagnostic metadata helpers');
assert.ok(reportSource, 'content script must define report');

test('correlates page-fetch and background-fallback diagnostics without exposing image URLs or bytes', async () => {
  let now = 1000;
  const logs = [];
  const context = {
    Date: { now: () => now },
    AbortController,
    CURRENT_PROVIDER: 'chatopens',
    setTimeout() { return 1; },
    clearTimeout() {},
    fetch: async () => {
      now += 7;
      return { ok: false, status: 403 };
    },
    chrome: { runtime: { sendMessage: async () => {
      now += 11;
      return { ok: true, code: 'BG_IMAGE_READ_OK', base64: 'private-image-bytes', mimeType: 'image/png' };
    } } },
    deliveryPolicy: { withTimeout: (work) => work() },
    AdapterError: class AdapterError extends Error { constructor(reason, message) { super(message); this.reason = reason; } },
    jsbDiagWrite: (...entry) => logs.push(entry)
  };
  vm.runInNewContext(`${resultDiagnosticHelpersSource}\n${imageUrlToBase64Source}\nglobalThis.readImage = imageUrlToBase64`, context);

  const result = await context.readImage('https://images.invalid/result?token=private-token', 'project-1', 'task-1', 'delivery-1');

  assert.equal(result.base64, 'private-image-bytes');
  const diagnostics = logs.map((entry) => entry[2]);
  assert.deepEqual(diagnostics.map((item) => item.stage), ['page-fetch', 'background-fallback']);
  assert.equal(diagnostics[0].deliveryId, 'delivery-1');
  assert.equal(diagnostics[0].attempt, 1);
  assert.equal(diagnostics[0].durationMs, 7);
  assert.equal(diagnostics[0].status, 403);
  assert.equal(diagnostics[0].outcome, 'http_error');
  assert.equal(diagnostics[0].errorName, 'Error');
  assert.equal(diagnostics[0].errorCode, 'HTTP_403');
  assert.equal(diagnostics[1].deliveryId, 'delivery-1');
  assert.equal(diagnostics[1].durationMs, 11);
  assert.equal(diagnostics[1].outcome, 'success');
  assert.equal(diagnostics[1].responseCode, 'BG_IMAGE_READ_OK');
  assert.doesNotMatch(JSON.stringify(diagnostics), /private-token|private-image-bytes|https:|prompt|error message/i);
});

test('distinguishes page timeout and background fallback with safe error codes', async () => {
  let now = 1500;
  const logs = [];
  const context = {
    Date: { now: () => now },
    AbortController,
    CURRENT_PROVIDER: 'chatopens',
    setTimeout() { return 1; },
    clearTimeout() {},
    fetch: async () => {
      now += 3;
      const error = new Error('private timeout message');
      error.name = 'TimeoutError';
      error.code = 'ETIMEDOUT';
      throw error;
    },
    chrome: { runtime: { sendMessage: async () => {
      now += 9;
      return { ok: true, code: 'BG_RECOVERED', base64: 'private bytes', mimeType: 'image/png' };
    } } },
    deliveryPolicy: { withTimeout: (work) => work() },
    AdapterError: class AdapterError extends Error { constructor(reason, message) { super(message); this.reason = reason; } },
    jsbDiagWrite: (...entry) => logs.push(entry)
  };
  vm.runInNewContext(`${resultDiagnosticHelpersSource}\n${imageUrlToBase64Source}\nglobalThis.readImage = imageUrlToBase64`, context);

  await context.readImage('https://images.invalid/private?token=x', 'project-1', 'task-1', 'delivery-1');

  const diagnostics = logs.map((entry) => entry[2]);
  assert.equal(diagnostics[0].outcome, 'error');
  assert.equal(diagnostics[0].errorName, 'TimeoutError');
  assert.equal(diagnostics[0].errorCode, 'ETIMEDOUT');
  assert.equal(diagnostics[1].outcome, 'success');
  assert.equal(diagnostics[1].responseCode, 'BG_RECOVERED');
  assert.doesNotMatch(JSON.stringify(diagnostics), /private timeout message|private bytes|images\.invalid|token=x/i);
});

test('records background HTTP status and code through FETCH_IMAGE without logging its error text', async () => {
  assert.ok(fetchImageFailureResponseSource, 'background must define the safe FETCH_IMAGE failure response');
  const { fetchBlobWithBudget } = await import(pathToFileURL(backgroundNetworkPath));
  const fetchImageFailureResponse = vm.runInNewContext(`(${fetchImageFailureResponseSource})`);
  const previousDesktopFetch = globalThis.__jsbDesktopFetch;
  globalThis.__jsbDesktopFetch = async () => new Response('', { status: 403 });
  let now = 2500;
  const logs = [];
  const context = {
    Date: { now: () => now },
    AbortController,
    CURRENT_PROVIDER: 'chatopens',
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
    fetch: async () => {
      now += 2;
      const error = new TypeError('private page fetch text');
      error.code = 'ERR_NETWORK';
      throw error;
    },
    chrome: { runtime: { sendMessage: async (message) => {
      try {
        const blob = await fetchBlobWithBudget(message.url, { credentials: 'include', providerId: message.providerId });
        return { ok: true, base64: Buffer.from(await blob.arrayBuffer()).toString('base64'), mimeType: blob.type };
      } catch (error) {
        now += 8;
        return fetchImageFailureResponse(error);
      }
    } } },
    deliveryPolicy: { withTimeout: (work) => work() },
    AdapterError: class AdapterError extends Error { constructor(reason, message) { super(message); this.reason = reason; } },
    jsbDiagWrite: (...entry) => logs.push(entry)
  };
  vm.runInNewContext(`${resultDiagnosticHelpersSource}\n${imageUrlToBase64Source}\nglobalThis.readImage = imageUrlToBase64`, context);

  try {
    await assert.rejects(context.readImage('https://images.invalid/private?token=secret', 'project-1', 'task-1', 'delivery-1'));
    const diagnostics = logs.map((entry) => entry[2]);
    const fallback = diagnostics.find((item) => item.stage === 'background-fallback');
    assert.equal(fallback.status, 403);
    assert.equal(fallback.responseCode, 'HTTP_403');
    assert.equal(fallback.outcome, 'rejected');
    assert.doesNotMatch(JSON.stringify(diagnostics), /private page fetch text|图片读取失败|images\.invalid|token=secret/i);
  } finally {
    if (previousDesktopFetch === undefined) delete globalThis.__jsbDesktopFetch;
    else globalThis.__jsbDesktopFetch = previousDesktopFetch;
  }
});

test('logs each result acknowledgement attempt with delivery correlation and a safe outcome', async () => {
  let now = 2000;
  let attempts = 0;
  const logs = [];
  const context = {
    Date: { now: () => now },
    setTimeout(callback, delay) { now += delay; queueMicrotask(callback); return 1; },
    clearTimeout() {},
    deliveryPolicy: {
      withTimeout: async (work) => { now += 5; return work(); },
      isDeliveryAck: (response) => response?.accepted === true && response?.deliveryId === 'delivery-1'
    },
    chrome: { runtime: { sendMessage: async () => {
      attempts += 1;
      return attempts === 1 ? { accepted: false, code: 'E_STALE_RUN', error: 'private backend error' }
        : { accepted: true, persisted: true, deliveryId: 'delivery-1' };
    } } },
    jsbDiagWrite: (...entry) => logs.push(entry)
  };
  vm.runInNewContext(`${resultDiagnosticHelpersSource}\n${reportSource}\nglobalThis.sendReport = report`, context);

  await context.sendReport({ type: 'TASK_RESULT', projectId: 'project-1', taskId: 'task-1', runId: 'run-1', deliveryId: 'delivery-1', prompt: 'private prompt', images: [{ base64: 'private bytes' }] });

  assert.equal(attempts, 2);
  const diagnostics = logs.map((entry) => entry[2]);
  assert.deepEqual(diagnostics.map((item) => item.attempt), [1, 2]);
  assert.deepEqual(diagnostics.map((item) => item.outcome), ['not_acknowledged', 'acknowledged']);
  assert.equal(diagnostics[0].responseCode, 'E_STALE_RUN');
  assert.ok(diagnostics.every((item) => item.deliveryId === 'delivery-1' && item.taskId === 'task-1' && item.runId === 'run-1'));
  assert.ok(diagnostics.every((item) => typeof item.durationMs === 'number'));
  assert.doesNotMatch(JSON.stringify(diagnostics), /private prompt|private bytes|private backend error|images|https:/i);
});

test('logs safe transport timeout details for a result acknowledgement attempt', async () => {
  const logs = [];
  let attempts = 0;
  const context = {
    Date: { now: () => 500 },
    setTimeout(callback) { queueMicrotask(callback); return 1; },
    clearTimeout() {},
    deliveryPolicy: {
      withTimeout: async (work) => work(),
      isDeliveryAck: (response) => response?.accepted === true
    },
    chrome: { runtime: { sendMessage: async () => {
      attempts += 1;
      if (attempts === 1) {
        const error = new Error('private timeout message');
        error.name = 'TimeoutError';
        error.code = 'ETIMEDOUT';
        throw error;
      }
      return { accepted: true };
    } } },
    jsbDiagWrite: (...entry) => logs.push(entry)
  };
  vm.runInNewContext(`${resultDiagnosticHelpersSource}\n${reportSource}\nglobalThis.sendReport = report`, context);

  await context.sendReport({ type: 'TASK_RESULT', projectId: 'project-1', taskId: 'task-1', runId: 'run-1', deliveryId: 'delivery-1' });

  assert.equal(logs[0][2].outcome, 'error');
  assert.equal(logs[0][2].errorName, 'TimeoutError');
  assert.equal(logs[0][2].errorCode, 'ETIMEDOUT');
  assert.doesNotMatch(JSON.stringify(logs), /private timeout message|https:|prompt|base64/i);
});
