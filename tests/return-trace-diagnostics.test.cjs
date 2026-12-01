const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const canvasRoot = path.join(__dirname, '..', 'renderer', 'canvas');
const diagnosticsPath = path.join(canvasRoot, 'background', 'diagnostics.js');
const diagnosticsSource = fs.readFileSync(diagnosticsPath, 'utf8');
const contentSource = fs.readFileSync(path.join(canvasRoot, 'contentScript.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(canvasRoot, 'background.js'), 'utf8');
const commandDeckSource = fs.readFileSync(path.join(canvasRoot, 'commandDeck.js'), 'utf8');

function loadDiagnostics() {
  const data = {};
  const storageGet = async (_area, key) => ({ [key]: data[key] });
  const storageSet = async (_area, values) => Object.assign(data, values);
  const moduleSource = diagnosticsSource
    .replace(/^import \{ storageGet, storageSet \} from "\.\/storage\.js";\r?\n/m, '')
    .replace(/^export\s+/gm, '')
    + '\nglobalThis.api = { jsbDiagWrite, readDiagnostics, jsbReturnTraceWrite, readReturnTraceDiagnostics };';
  const context = vm.createContext({ storageGet, storageSet, setTimeout, clearTimeout, Date, Promise });
  vm.runInContext(moduleSource, context, { filename: diagnosticsPath });
  return { api: context.api, data };
}

test('writes a sanitized return trace separately from the existing 60-entry diagnostic ring', async () => {
  const { api, data } = loadDiagnostics();

  for (let index = 0; index < 65; index++) api.jsbDiagWrite('bg', `ordinary-${index}`, { index });
  api.jsbDiagWrite('bg', '结果持久化阶段失败', {
    deliveryId: 'delivery-1', stage: 'project-persist', durationMs: 17,
    errorCode: 'PROJECT_PERSIST_FAILED', prompt: 'private prompt',
    url: 'https://private.invalid/image?token=secret', base64: 'private-image-bytes',
    error: 'private raw error text'
  });

  const entries = await api.readDiagnostics();
  const trace = await api.readReturnTraceDiagnostics();

  assert.equal(entries.length, 60);
  assert.equal(trace.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(trace[0])), {
    at: trace[0].at,
    deliveryId: 'delivery-1',
    stage: 'project-persist',
    durationMs: 17,
    outcome: 'error',
    errorCode: 'PROJECT_PERSIST_FAILED'
  });
  assert.equal(typeof trace[0].at, 'number');
  assert.doesNotMatch(JSON.stringify(data.jsbReturnTraceLog), /private prompt|private\.invalid|secret|private-image-bytes|raw error text/i);
});

test('serializes concurrent return trace writes and keeps only the bounded tail', async () => {
  const { api } = loadDiagnostics();

  await Promise.all(Array.from({ length: 125 }, (_, index) => api.jsbReturnTraceWrite({
    deliveryId: `delivery-${index}`,
    stage: 'page-fetch',
    attempt: 1,
    durationMs: index,
    outcome: 'success'
  })));

  const trace = await api.readReturnTraceDiagnostics();

  assert.equal(trace.length, 100);
  assert.equal(trace[0].deliveryId, 'delivery-25');
  assert.equal(trace.at(-1).deliveryId, 'delivery-124');
});

test('content result diagnostics go through the background trace message with allowlisted fields', async () => {
  const timeSource = contentSource.match(/  function jsbDiagTime\(\) \{[\s\S]*?\n  \}/)?.[0];
  const traceHelperSource = contentSource.match(/  function jsbReturnTraceFromPageDiagnostic\(msg, data\) \{[\s\S]*?\n  \}/)?.[0];
  const writerSource = contentSource.match(/  function jsbDiagWrite\(src, msg, data\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(timeSource, 'content diagnostics must define their timestamp helper');
  assert.ok(traceHelperSource, 'content diagnostics must build a safe return trace payload');
  assert.ok(writerSource, 'content diagnostics must keep the existing page log writer');

  const sent = [];
  const context = vm.createContext({
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: { local: { get: async () => ({ jsbDiagLog: [] }), set: async () => undefined } },
      runtime: { sendMessage: (message) => { sent.push(JSON.parse(JSON.stringify(message))); return Promise.resolve({ accepted: true }); } }
    }
  });
  vm.runInContext(`${timeSource}\nvar JSB_DIAG_KEY = 'jsbDiagLog'; var jsbDiagWriteQueue = Promise.resolve();\n${traceHelperSource}\n${writerSource}\nglobalThis.write = jsbDiagWrite; globalThis.wait = () => jsbDiagWriteQueue;`, context);

  context.write('content', '结果图片读取诊断', {
    deliveryId: 'delivery-1', stage: 'page-fetch', attempt: 2, durationMs: 23,
    status: 403, outcome: 'http_error', errorCode: 'HTTP_403',
    prompt: 'private prompt', url: 'https://private.invalid/?token=secret', base64: 'private-image-bytes'
  });
  context.write('content', 'ordinary page snapshot', { url: 'https://private.invalid/' });
  await context.wait();

  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{
    type: 'JSB_RETURN_TRACE_WRITE',
    trace: {
      deliveryId: 'delivery-1', stage: 'page-fetch', attempt: 2,
      durationMs: 23, status: 403, outcome: 'http_error', errorCode: 'HTTP_403'
    }
  }]);
  assert.doesNotMatch(JSON.stringify(sent), /private prompt|private\.invalid|secret|private-image-bytes/i);
});

test('content stabilization, serialization, and canvas acknowledgement timings enter the return trace', async () => {
  const timeSource = contentSource.match(/  function jsbDiagTime\(\) \{[\s\S]*?\n  \}/)?.[0];
  const traceHelperSource = contentSource.match(/  function jsbReturnTraceFromPageDiagnostic\(msg, data\) \{[\s\S]*?\n  \}/)?.[0];
  const writerSource = contentSource.match(/  function jsbDiagWrite\(src, msg, data\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(timeSource, 'content diagnostics must define their timestamp helper');
  assert.ok(traceHelperSource, 'content diagnostics must map return timing diagnostics');
  assert.ok(writerSource, 'content diagnostics must keep the existing page log writer');

  const sent = [];
  const context = vm.createContext({
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: { local: { get: async () => ({ jsbDiagLog: [] }), set: async () => undefined } },
      runtime: { sendMessage: (message) => { sent.push(JSON.parse(JSON.stringify(message))); return Promise.resolve({ accepted: true }); } }
    }
  });
  vm.runInContext(`${timeSource}\nvar JSB_DIAG_KEY = 'jsbDiagLog'; var jsbDiagWriteQueue = Promise.resolve();\n${traceHelperSource}\n${writerSource}\nglobalThis.write = jsbDiagWrite; globalThis.wait = () => jsbDiagWriteQueue;`, context);

  context.write('content', '网页结果稳定确认完成', {
    deliveryId: 'delivery-1', settledToStableMs: 410, stableWaitMs: 410, waitDurationMs: 1200,
    stableChecks: 6, requiredStableChecks: 6, imageCount: 1, generationSettled: false, prompt: 'private prompt'
  });
  context.write('content', '结果序列化耗时', {
    deliveryId: 'delivery-1', durationMs: 35, settledToSerializationMs: 700, outcome: 'success', base64: 'private bytes'
  });
  context.write('content', '结果回传耗时', {
    deliveryId: 'delivery-1', settledToSerializationMs: 700, settledToBackgroundAckMs: 790,
    acknowledgmentDurationMs: 95, url: 'https://private.invalid/'
  });
  context.write('content', '画布结果回执尝试', {
    deliveryId: 'delivery-1', attempt: 2, durationMs: 30000, outcome: 'error',
    errorCode: 'E_TIMEOUT', responseCode: 'CANVAS_ACK_MISSING', error: 'private error'
  });
  await context.wait();

  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { type: 'JSB_RETURN_TRACE_WRITE', trace: { deliveryId: 'delivery-1', stage: 'page-stabilize', durationMs: 410, settledToStableMs: 410, stableWaitMs: 410, waitDurationMs: 1200, stableChecks: 6, requiredStableChecks: 6, imageCount: 1, generationSettled: false, outcome: 'success' } },
    { type: 'JSB_RETURN_TRACE_WRITE', trace: { deliveryId: 'delivery-1', stage: 'result-serialization', durationMs: 35, settledToSerializationMs: 700, outcome: 'success' } },
    { type: 'JSB_RETURN_TRACE_WRITE', trace: { deliveryId: 'delivery-1', stage: 'background-ack', durationMs: 95, settledToSerializationMs: 700, settledToBackgroundAckMs: 790, outcome: 'acknowledged' } },
    { type: 'JSB_RETURN_TRACE_WRITE', trace: { deliveryId: 'delivery-1', stage: 'canvas-ack-attempt', attempt: 2, durationMs: 30000, outcome: 'error', errorCode: 'E_TIMEOUT', responseCode: 'CANVAS_ACK_MISSING' } }
  ]);
  assert.doesNotMatch(JSON.stringify(sent), /private prompt|private bytes|private\.invalid|private error/i);
});

test('diagnostic export includes a separate returnTrace field and keeps entries intact', () => {
  assert.match(backgroundSource, /JSB_RETURN_TRACE_WRITE/);
  assert.match(backgroundSource, /readReturnTraceDiagnostics\(\)/);
  assert.match(backgroundSource, /returnTrace:/);
  assert.match(commandDeckSource, /returnTrace/);
  assert.match(commandDeckSource, /entries/);
});
