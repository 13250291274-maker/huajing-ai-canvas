const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createAgentTestBridge } = require('../src/platform/agentTestBridge.js');

async function startTestBridge(t, handlers = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-test-bridge-'));
  const tokenFilePath = path.join(directory, 'endpoint.json');
  const bridge = createAgentTestBridge({
    handlers: {
      status: async () => ({ ready: true }),
      ...handlers
    },
    tokenFilePath
  });
  await bridge.start();
  const endpoint = JSON.parse(await fs.readFile(tokenFilePath, 'utf8'));
  t.after(async () => {
    await bridge.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { bridge, endpoint, tokenFilePath };
}

async function sendRequest(endpoint, options = {}) {
  const headers = {
    'content-type': 'application/json',
    ...(options.token === false ? {} : { authorization: `Bearer ${options.token || endpoint.token}` }),
    ...options.headers
  };
  const method = options.method || 'POST';
  const body = ['GET', 'HEAD'].includes(method)
    ? undefined
    : options.body === undefined
      ? JSON.stringify(options.payload || { command: 'status', args: {} })
      : options.body;
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: endpoint.host,
      port: endpoint.port,
      path: options.path || '/v1/command',
      method,
      agent: false,
      headers
    }, (response) => {
      let responseText = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { responseText += chunk; });
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: { get: (name) => response.headers[name.toLowerCase()] || null },
        text: async () => responseText,
        json: async () => JSON.parse(responseText)
      }));
    });
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

test('binds to loopback, writes a high-entropy endpoint file, and dispatches only the validated request', async (t) => {
  const calls = [];
  const { bridge, endpoint } = await startTestBridge(t, {
    inspect: async ({ command, projectId, taskId, siteId }) => {
      calls.push({ command, projectId, taskId, siteId });
      return { inspected: command === 'inspect' && siteId === 'chatopens' };
    }
  });

  assert.equal(bridge.address.host, '127.0.0.1');
  assert.equal(bridge.address.port, endpoint.port);
  assert.equal(endpoint.host, '127.0.0.1');
  assert.equal(endpoint.pid, process.pid);
  assert.match(endpoint.token, /^[A-Za-z0-9_-]{43}$/);

  const response = await sendRequest(endpoint, {
    payload: {
      command: 'inspect',
      args: { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopens' }
    }
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { inspected: true });
  assert.deepEqual(calls, [{
    command: 'inspect',
    projectId: 'project-1',
    taskId: 'task-1',
    siteId: 'chatopens'
  }]);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('rejects missing and incorrect bearer tokens without dispatching', async (t) => {
  let calls = 0;
  const { endpoint } = await startTestBridge(t, { status: async () => { calls += 1; return {}; } });

  const missing = await sendRequest(endpoint, { token: false });
  const incorrect = await sendRequest(endpoint, { token: 'wrong-token' });

  assert.equal(missing.status, 401);
  assert.equal(incorrect.status, 401);
  assert.equal(calls, 0);
  assert.equal((await missing.text()).includes(endpoint.token), false);
});

test('rejects methods, paths, origins, and hosts outside the fixed local endpoint', async (t) => {
  const { endpoint } = await startTestBridge(t);
  const wrongHost = await sendRequest(endpoint, {
    headers: { host: `127.0.0.1:${endpoint.port + 1}` }
  });
  const wrongMethod = await sendRequest(endpoint, { method: 'GET' });
  const wrongPath = await sendRequest(endpoint, { path: '/other' });
  const withOrigin = await sendRequest(endpoint, { headers: { origin: 'https://example.test' } });

  assert.equal(wrongHost.status, 403);
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongPath.status, 404);
  assert.equal(withOrigin.status, 403);
});

test('rejects non-JSON, malformed JSON, and oversized request bodies', async (t) => {
  const { endpoint } = await startTestBridge(t);
  const wrongContentType = await sendRequest(endpoint, {
    headers: { 'content-type': 'text/plain' }
  });
  const malformedJson = await sendRequest(endpoint, { body: '{not-json' });
  const oversized = await sendRequest(endpoint, { body: 'x'.repeat(70000) });

  assert.equal(wrongContentType.status, 415);
  assert.equal(malformedJson.status, 400);
  assert.equal(oversized.status, 413);
});

test('dispatches only validated detail-project data through the local bridge', async (t) => {
  const calls = [];
  const { endpoint } = await startTestBridge(t, {
    'create-detail-project': async ({ projectName, siteId, tasks }) => {
      calls.push({ projectName, siteId, tasks });
      return {
        projectId: 'project-new',
        projectName,
        tasks: tasks.map((task, index) => ({
          id: `task-${index + 1}`,
          name: task.name,
          status: 'idle',
          aspectRatio: task.aspectRatio,
          referenceCount: 0
        }))
      };
    }
  });
  const payload = {
    command: 'create-detail-project',
    args: {
      projectName: '白瓷杯详情页',
      siteId: 'chatopens',
      tasks: [{ name: '首屏', prompt: '生成白瓷杯场景图', aspectRatio: '9:16' }]
    }
  };
  const response = await sendRequest(endpoint, { payload });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    projectId: 'project-new',
    projectName: '白瓷杯详情页',
    tasks: [{ id: 'task-1', name: '首屏', status: 'idle', aspectRatio: '9:16', referenceCount: 0 }]
  });
  assert.deepEqual(calls, [{
    projectName: '白瓷杯详情页',
    siteId: 'chatopens',
    tasks: [{ name: '首屏', prompt: '生成白瓷杯场景图', aspectRatio: '9:16' }]
  }]);

  const invalid = await sendRequest(endpoint, {
    payload: { ...payload, args: { ...payload.args, tasks: [{ name: '首屏', prompt: 'private prompt', aspectRatio: '7:2' }] } }
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.text()).includes('private prompt'), false);
  assert.equal(calls.length, 1);
});

test('accepts eight bounded Chinese prompts within the 64 KiB bridge request limit', async (t) => {
  let receivedTaskCount = 0;
  const { endpoint } = await startTestBridge(t, {
    'create-detail-project': async ({ tasks }) => {
      receivedTaskCount = tasks.length;
      return { projectId: 'project-large', projectName: '中文项目', tasks: [] };
    }
  });
  const response = await sendRequest(endpoint, {
    payload: {
      command: 'create-detail-project',
      args: {
        projectName: '中文项目',
        siteId: 'chatopens',
        tasks: Array.from({ length: 8 }, (_, index) => ({
          name: `第 ${index + 1} 屏`,
          prompt: '生成白瓷杯电商详情页场景图。'.repeat(120),
          aspectRatio: '9:16'
        }))
      }
    }
  });

  assert.equal(response.status, 200);
  assert.equal(receivedTaskCount, 8);
});

test('rejects invalid commands before handler dispatch', async (t) => {
  let calls = 0;
  const { endpoint } = await startTestBridge(t, { status: async () => { calls += 1; return {}; } });
  const response = await sendRequest(endpoint, {
    payload: { command: 'executeScript', args: { code: 'process.env' } }
  });

  assert.equal(response.status, 400);
  assert.equal(calls, 0);
});

test('does not expose handler errors or secrets and removes the endpoint file on close', async (t) => {
  const { bridge, endpoint, tokenFilePath } = await startTestBridge(t, {
    status: async () => { throw new Error('private-secret-handler-stack'); }
  });
  const response = await sendRequest(endpoint);
  const responseText = await response.text();

  assert.equal(response.status, 500);
  assert.equal(responseText.includes('private-secret-handler-stack'), false);
  assert.equal(responseText.includes('Error:'), false);

  await bridge.close();
  await assert.rejects(fs.readFile(tokenFilePath), { code: 'ENOENT' });
});

test('returns only allowlisted context error codes for inspect and prepare', async (t) => {
  const privateDetails = 'private prompt https://private.example/c/1 token=secret stack=private';
  const makeContextError = (errorCode) => Object.assign(new Error(privateDetails), { errorCode });
  const { endpoint } = await startTestBridge(t, {
    inspect: async ({ projectId }) => {
      throw makeContextError(projectId === 'project-2' ? 'private_error_code' : 'agent_test_context_input_collection_failed');
    },
    prepare: async () => { throw makeContextError('agent_test_context_prompt_composition_failed'); }
  });

  for (const [command, errorCode] of [
    ['inspect', 'agent_test_context_input_collection_failed'],
    ['prepare', 'agent_test_context_prompt_composition_failed']
  ]) {
    const response = await sendRequest(endpoint, {
      payload: { command, args: { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopens' } }
    });
    const responseText = await response.text();

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: false, errorCode });
    assert.equal(responseText.includes(privateDetails), false);
    assert.doesNotMatch(responseText, /private prompt|https:|token=secret|stack=private/i);
  }

  const unallowlisted = await sendRequest(endpoint, {
    payload: { command: 'inspect', args: { projectId: 'project-2', taskId: 'task-1', siteId: 'chatopens' } }
  });
  assert.equal(unallowlisted.status, 500);
  assert.deepEqual(await unallowlisted.json(), { error: 'Command failed.' });
});

test('returns the fixed inspect tab-ready timeout code without leaking exception details', async (t) => {
  const privateDetails = 'private prompt https://private.example/c/1 token=secret stack=private';
  const { endpoint } = await startTestBridge(t, {
    inspect: async () => {
      throw Object.assign(new Error(privateDetails), { errorCode: 'agent_test_inspect_tab_ready_timeout' });
    }
  });
  const response = await sendRequest(endpoint, {
    payload: { command: 'inspect', args: { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopens' } }
  });
  const responseText = await response.text();

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: false, errorCode: 'agent_test_inspect_tab_ready_timeout' });
  assert.equal(responseText.includes(privateDetails), false);
  assert.doesNotMatch(responseText, /private prompt|https:|token=secret|stack=private/i);
});

test('returns only the fixed result-assembly error-kind codes', async (t) => {
  const privateDetails = 'private prompt https://private.example/c/1 token=secret stack=private';
  const { endpoint } = await startTestBridge(t, {
    inspect: async ({ projectId, taskId }) => {
      const suffix = projectId === 'project-invalid' ? 'private_suffix'
        : projectId === 'project-base' ? ''
          : taskId.slice('task-'.length);
      throw Object.assign(new Error(privateDetails), { errorCode: `agent_test_context_result_assembly_failed_${suffix}` });
    }
  });

  for (const suffix of ['type_error', 'reference_error', 'range_error', 'syntax_error', 'other_error']) {
    const response = await sendRequest(endpoint, {
      payload: { command: 'inspect', args: { projectId: 'project-1', taskId: `task-${suffix}`, siteId: 'chatopens' } }
    });
    const responseText = await response.text();

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: false, errorCode: `agent_test_context_result_assembly_failed_${suffix}` });
    assert.doesNotMatch(responseText, /private prompt|https:|token=secret|stack=private/i);
  }

  const invalidSuffix = await sendRequest(endpoint, {
    payload: { command: 'inspect', args: { projectId: 'project-invalid', taskId: 'task-1', siteId: 'chatopens' } }
  });
  assert.equal(invalidSuffix.status, 500);
  assert.deepEqual(await invalidSuffix.json(), { error: 'Command failed.' });

  const missingSuffix = await sendRequest(endpoint, {
    payload: { command: 'inspect', args: { projectId: 'project-base', taskId: 'task-1', siteId: 'chatopens' } }
  });
  assert.equal(missingSuffix.status, 500);
  assert.deepEqual(await missingSuffix.json(), { error: 'Command failed.' });
});
