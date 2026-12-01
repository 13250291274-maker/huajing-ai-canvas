const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'background.js'), 'utf8');
const sendToBackgroundSource = mainSource.match(/function sendToBackground\(message, sender\) \{[\s\S]*?\n\}/)?.[0];
const canvasRuntimeMessageSource = mainSource.match(/function canvasRuntimeMessage\(message\) \{[\s\S]*?\n\}/)?.[0];
const safeResultPreviewDiagnosticSource = backgroundSource.match(/function safeResultPreviewDiagnostic\(message\) \{[\s\S]*?\n\}/)?.[0];
const fetchImageFailureResponseSource = backgroundSource.match(/function fetchImageFailureResponse\(error\) \{[\s\S]*?\n\}/)?.[0];
const fetchImageHandlerSource = backgroundSource.match(/if \(message\.type === "FETCH_IMAGE"\) \{[\s\S]*?\n  \}/)?.[0];
assert.ok(sendToBackgroundSource, 'main process must define sendToBackground');

test('rejects a runtime message when the background window is destroyed', () => {
  const context = {
    backgroundReady: true,
    backgroundWindow: { isDestroyed: () => true },
    respondToRenderer: () => Promise.resolve(undefined)
  };
  const sendToBackground = vm.runInNewContext(`(${sendToBackgroundSource})`, context);

  assert.throws(() => sendToBackground({ type: 'RUN_TASK' }, { id: 'jsb-desktop' }), /后台|连接|就绪/);
});

test('rejects a runtime message when the background window is missing', () => {
  const context = {
    backgroundReady: true,
    backgroundWindow: null,
    respondToRenderer: () => Promise.resolve(undefined)
  };
  const sendToBackground = vm.runInNewContext(`(${sendToBackgroundSource})`, context);

  assert.throws(() => sendToBackground({ type: 'RUN_TASK' }, { id: 'jsb-desktop' }), /后台|连接|就绪/);
});

test('preserves the MCP agent-test inspect tab readiness timeout', () => {
  assert.match(backgroundSource, /waitForTabReady\(mapped\.tabId, 12_000, "agent_test_inspect_tab_ready_timeout"\)/);
});

test('does not retransmit persisted image bytes while preserving metadata for canvas recovery', () => {
  assert.ok(canvasRuntimeMessageSource, 'main process must define canvasRuntimeMessage');
  const canvasRuntimeMessage = vm.runInNewContext(`(${canvasRuntimeMessageSource})`);
  const message = {
    type: 'TASK_RESULT', projectId: 'project-1', taskId: 'task-1', runId: 'run-1',
    deliveryId: 'delivery-1', persisted: true, prompt: 'private prompt', responseText: 'private text',
    images: [{ mimeType: 'image/png', base64: 'encoded-image' }]
  };

  const relayed = canvasRuntimeMessage(message);

  assert.deepEqual(JSON.parse(JSON.stringify(relayed)), {
    type: 'TASK_RESULT', projectId: 'project-1', taskId: 'task-1', runId: 'run-1',
    deliveryId: 'delivery-1', persisted: true, images: [{ mimeType: 'image/png' }]
  });
  assert.equal(canvasRuntimeMessage({ type: 'TASK_STATUS', projectId: 'project-1' }).type, 'TASK_STATUS');
});

test('sanitizes the result-preview diagnostic bridge to correlated allowlisted metadata', () => {
  assert.ok(safeResultPreviewDiagnosticSource, 'background must define the safe result-preview diagnostic bridge');
  const safeResultPreviewDiagnostic = vm.runInNewContext(`(${safeResultPreviewDiagnosticSource})`);
  const safe = safeResultPreviewDiagnostic({
    type: 'RESULT_PREVIEW_DIAGNOSTIC', projectId: 'project-1', taskId: 'task-1', runId: 'run-1', deliveryId: 'delivery-1',
    prompt: 'private prompt', url: 'https://private.invalid/image?token=x', base64: 'private bytes', errorMessage: 'private error',
    diagnostic: { stage: 'refresh-completed', queueWaitMs: 12, refreshDurationMs: 34, prompt: 'private prompt', url: 'https://private.invalid', base64: 'private bytes' }
  });

  assert.deepEqual(JSON.parse(JSON.stringify(safe)), {
    type: 'RESULT_PREVIEW_DIAGNOSTIC', projectId: 'project-1', taskId: 'task-1', runId: 'run-1', deliveryId: 'delivery-1',
    diagnostic: { stage: 'refresh-completed', queueWaitMs: 12, refreshDurationMs: 34 }
  });
  assert.equal(safeResultPreviewDiagnostic({ type: 'RESULT_PREVIEW_DIAGNOSTIC', projectId: 'project-1', taskId: 'task-1', diagnostic: {} }), null);
});

test('adds safe HTTP status and code to failed background image-fetch responses', () => {
  assert.ok(fetchImageFailureResponseSource, 'background must define the safe FETCH_IMAGE failure response');
  assert.ok(fetchImageHandlerSource, 'background must define the FETCH_IMAGE handler');
  assert.match(fetchImageHandlerSource, /sendResponse\(fetchImageFailureResponse\(error\)\)/);
  const context = vm.createContext({});
  const fetchImageFailureResponse = vm.runInContext(`(${fetchImageFailureResponseSource})`, context);
  const error = vm.runInContext(`new Error('private failure text')`, context);
  error.status = 403;
  error.code = 'HTTP_403';

  const response = fetchImageFailureResponse(error);

  assert.equal(response.ok, false);
  assert.equal(response.status, 403);
  assert.equal(response.code, 'HTTP_403');
  assert.equal(response.error, 'private failure text');
  assert.equal('url' in response, false);
  const invalid = fetchImageFailureResponse({ message: 'private', status: 999, code: 'https://private.invalid' });
  assert.equal('status' in invalid, false);
  assert.equal('code' in invalid, false);
});
