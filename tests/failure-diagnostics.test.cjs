const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

test('jsbFailureDiagLog persists failures independently of jsbDiagLog rollover and strips sensitive payloads', async () => {
  const store = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === 'string') return { [keys]: store[keys] };
          const result = {};
          for (const key of Array.isArray(keys) ? keys : Object.keys(keys || {})) result[key] = store[key];
          return result;
        },
        set: async (values) => {
          Object.assign(store, values);
        }
      }
    }
  };

  const diagUrl = pathToFileURL(path.join(__dirname, '..', 'renderer', 'canvas', 'background', 'diagnostics.js')).href;
  const diag = await import(`${diagUrl}?t=${Date.now()}`);

  // Write 8 failure records with sensitive fields mixed in
  for (let i = 0; i < 8; i += 1) {
    await diag.jsbFailureDiagWrite({
      src: 'bg',
      stage: 'execute-task',
      reason: 'login_required',
      provider: 'chatopens',
      projectId: 'p1',
      taskId: `task-${i}`,
      runId: `run-${i}`,
      expectedUrl: 'https://www.chatopens.ai/',
      detail: `failure-${i}`,
      recoverable: false,
      prompt: 'SECRET_PROMPT_SHOULD_NOT_PERSIST',
      images: [{ base64: 'SECRET_BASE64' }]
    });
  }

  // Flood normal diagnostic log with 100 entries (exceeds DIAG_KEEP=60)
  for (let i = 0; i < 100; i += 1) {
    diag.jsbDiagWrite('content', `ok-${i}`, { i });
  }
  await diag.flushDiagnosticsNow();

  const normal = await diag.readDiagnostics();
  const failures = await diag.readFailureDiagnostics();

  assert.equal(normal.length, 60);
  assert.equal(failures.length, 8);
  assert.equal(failures[0].taskId, 'task-0');
  assert.equal(failures[7].taskId, 'task-7');
  assert.equal(failures[0].prompt, undefined);
  assert.equal(failures[0].images, undefined);

  // Verify cap at 50 entries
  for (let i = 8; i < 65; i += 1) {
    await diag.jsbFailureDiagWrite({
      src: 'bg',
      stage: 'task-error',
      reason: 'conversation_unavailable',
      taskId: `task-${i}`
    });
  }
  const capped = await diag.readFailureDiagnostics();
  assert.equal(capped.length, 50);
  assert.equal(capped[0].taskId, 'task-15');
  assert.equal(capped[49].taskId, 'task-64');
});
