const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  ENDPOINT_FILE,
  requestAgentTestCommand,
  runAgentTestCli
} = require('../scripts/agent-test.cjs');

const endpoint = Object.freeze({
  host: '127.0.0.1',
  port: 43127,
  token: 'A'.repeat(43),
  pid: 1234
});

function captureOutput() {
  const stdout = [];
  const stderr = [];
  return {
    stdout,
    stderr,
    write: (value) => stdout.push(String(value)),
    writeError: (value) => stderr.push(String(value)),
    all: () => [...stdout, ...stderr].join('\n')
  };
}

test('reads the fixed temporary endpoint and sends only exact positional command arguments', async () => {
  assert.equal(ENDPOINT_FILE, path.join(os.tmpdir(), 'huajing-ai-canvas-agent-test', 'endpoint.json'));
  const cases = [
    { argv: ['status'], command: 'status', args: {} },
    { argv: ['sites'], command: 'sites', args: {} },
    { argv: ['tasks'], command: 'tasks', args: {} },
    {
      argv: ['create-detail-project', JSON.stringify({
        projectName: ' 白瓷杯详情页 ',
        siteId: 'chatopensWork',
        tasks: [{ name: ' 首屏 ', prompt: '生成白瓷杯场景图', aspectRatio: '9:16' }]
      })],
      command: 'create-detail-project',
      args: {
        projectName: '白瓷杯详情页',
        siteId: 'chatopensWork',
        tasks: [{ name: '首屏', prompt: '生成白瓷杯场景图', aspectRatio: '9:16' }]
      }
    },
    { argv: ['open-site', 'chatopens'], command: 'open-site', args: { siteId: 'chatopens' } },
    { argv: ['open-site', 'chatopensWork'], command: 'open-site', args: { siteId: 'chatopensWork' } },
    { argv: ['open-site', 'geminiMirror'], command: 'open-site', args: { siteId: 'geminiMirror' } },
    { argv: ['open-site', 'chatgpt'], command: 'open-site', args: { siteId: 'chatgpt' } },
    {
      argv: ['inspect', 'project-1', 'task-1', 'chatopens'],
      command: 'inspect',
      args: { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopens' }
    },
    {
      argv: ['inspect', 'project-1', 'task-1', 'chatopensWork'],
      command: 'inspect',
      args: { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopensWork' }
    },
    {
      argv: ['prepare', 'project-1', 'task-1', 'geminiMirror'],
      command: 'prepare',
      args: { projectId: 'project-1', taskId: 'task-1', siteId: 'geminiMirror' }
    },
    {
      argv: ['confirm', 'c3333333-3333-4333-8333-333333333333'],
      command: 'confirm',
      args: { approvalId: 'c3333333-3333-4333-8333-333333333333' }
    },
    {
      argv: ['wait', 'project-1', 'task-1'],
      command: 'wait',
      args: { projectId: 'project-1', taskId: 'task-1' }
    },
    {
      argv: ['wait', 'project-1', 'task-1', '1250'],
      command: 'wait',
      args: { projectId: 'project-1', taskId: 'task-1', timeoutMs: 1250 }
    },
    {
      argv: ['result', 'project-1', 'task-1'],
      command: 'result',
      args: { projectId: 'project-1', taskId: 'task-1' }
    }
  ];

  for (const entry of cases) {
    const output = captureOutput();
    let readPath;
    let sent;
    const exitCode = await runAgentTestCli(entry.argv, {
      readFile: async (filePath, encoding) => {
        readPath = filePath;
        assert.equal(encoding, 'utf8');
        return JSON.stringify(endpoint);
      },
      request: async (readEndpoint, payload) => {
        assert.deepEqual(readEndpoint, { host: endpoint.host, port: endpoint.port, token: endpoint.token });
        sent = payload;
        return { ok: true, command: entry.command };
      },
      write: output.write,
      writeError: output.writeError
    });

    assert.equal(exitCode, 0, `${entry.command} should run`);
    assert.equal(readPath, ENDPOINT_FILE);
    assert.deepEqual(sent, { command: entry.command, args: entry.args });
    assert.deepEqual(output.stderr, []);
    assert.equal(output.all().includes(endpoint.token), false);
  }
});

test('help is local and does not read or contact the bridge', async () => {
  const output = captureOutput();
  let calls = 0;
  const exitCode = await runAgentTestCli(['help'], {
    readFile: async () => { calls += 1; },
    request: async () => { calls += 1; },
    write: output.write,
    writeError: output.writeError
  });

  assert.equal(exitCode, 0);
  assert.equal(calls, 0);
  assert.match(output.stdout.join('\n'), /status.*sites.*tasks.*create-detail-project.*open-site.*inspect.*prepare.*confirm.*wait.*result/s);
});

test('rejects extra, malformed, and unsupported positional arguments before endpoint access', async () => {
  const invalid = [
    ['unknown'],
    ['status', 'extra'],
    ['create-detail-project', '{not-json'],
    ['create-detail-project', JSON.stringify({ projectName: 'x', siteId: 'gemini', tasks: [] })],
    ['create-detail-project', 'x'.repeat(70000)],
    ['open-site'],
    ['open-site', 'gemini'],
    ['open-site', 'chatopens', 'https://example.test'],
    ['help', 'extra'],
    ['inspect', 'project-1', 'task-1', 'chatopens', 'extra'],
    ['inspect', 'project-1', 'task-../x', 'chatopens'],
    ['prepare', 'project-1', 'task-1', 'gemini'],
    ['confirm', 'not-a-uuid'],
    ['wait', 'project-1', 'task-1', '-1'],
    ['wait', 'project-1', 'task-1', '30001'],
    ['wait', 'project-1', 'task-1', '1.5'],
    ['result', 'project-1'],
    ['--help']
  ];

  for (const argv of invalid) {
    const output = captureOutput();
    let calls = 0;
    const exitCode = await runAgentTestCli(argv, {
      readFile: async () => { calls += 1; return JSON.stringify(endpoint); },
      request: async () => { calls += 1; return {}; },
      write: output.write,
      writeError: output.writeError
    });

    assert.equal(exitCode, 1, `${argv.join(' ')} should fail`);
    assert.equal(calls, 0, `${argv.join(' ')} must not access the bridge`);
    assert.equal(output.all().includes(argv.at(-1)), false, 'invalid arguments are not echoed');
  }
});

test('reports a missing endpoint safely without exposing the path or read error', async () => {
  const output = captureOutput();
  let requests = 0;
  const exitCode = await runAgentTestCli(['status'], {
    readFile: async () => { throw new Error(`ENOENT private-token-${endpoint.token}`); },
    request: async () => { requests += 1; return {}; },
    write: output.write,
    writeError: output.writeError
  });

  assert.equal(exitCode, 1);
  assert.equal(requests, 0);
  assert.equal(output.all().includes(endpoint.token), false);
  assert.equal(output.all().includes(ENDPOINT_FILE), false);
  assert.match(output.stderr.join('\n'), /启动画境|测试通道/);
});

test('rejects invalid endpoint host, port, and token without printing configuration', async () => {
  for (const invalidEndpoint of [
    { ...endpoint, host: 'localhost' },
    { ...endpoint, port: 0 },
    { ...endpoint, port: 65536 },
    { ...endpoint, port: '43127' },
    { ...endpoint, token: 'short-token' }
  ]) {
    const output = captureOutput();
    let requests = 0;
    const exitCode = await runAgentTestCli(['status'], {
      readFile: async () => JSON.stringify(invalidEndpoint),
      request: async () => { requests += 1; return {}; },
      write: output.write,
      writeError: output.writeError
    });

    assert.equal(exitCode, 1);
    assert.equal(requests, 0);
    assert.equal(output.all().includes(invalidEndpoint.token), false);
    assert.equal(output.all().includes(String(invalidEndpoint.port)), false);
    assert.equal(output.all().includes(invalidEndpoint.host), false);
  }
});

test('redacts token and endpoint configuration from response and transport error output', async () => {
  const output = captureOutput();
  const exitCode = await runAgentTestCli(['status'], {
    readFile: async () => JSON.stringify(endpoint),
    request: async () => ({
      token: endpoint.token,
      host: endpoint.host,
      port: endpoint.port,
      pid: endpoint.pid,
      endpoint: { ...endpoint },
      message: `private ${endpoint.token} at ${endpoint.host}:${endpoint.port}`
    }),
    write: output.write,
    writeError: output.writeError
  });

  assert.equal(exitCode, 0);
  assert.equal(output.all().includes(endpoint.token), false);
  assert.equal(output.all().includes(`${endpoint.host}:${endpoint.port}`), false);
  assert.equal(output.all().includes('"host"'), false);
  assert.equal(output.all().includes('"port"'), false);

  const failedOutput = captureOutput();
  const failedExitCode = await runAgentTestCli(['status'], {
    readFile: async () => JSON.stringify(endpoint),
    request: async () => { throw new Error(`socket failed ${endpoint.token}`); },
    write: failedOutput.write,
    writeError: failedOutput.writeError
  });
  assert.equal(failedExitCode, 1);
  assert.equal(failedOutput.all().includes(endpoint.token), false);
});

test('uses only POST /v1/command with no keep-alive agent and bounds response size', async () => {
  const observed = {};
  function fakeHttpRequest(options, onResponse) {
    observed.options = options;
    const request = new EventEmitter();
    request.setTimeout = (milliseconds, callback) => {
      observed.timeout = milliseconds;
      observed.onTimeout = callback;
    };
    request.destroy = () => { observed.destroyed = true; };
    request.end = (body) => {
      observed.body = body;
      const response = new EventEmitter();
      response.statusCode = 200;
      onResponse(response);
      response.emit('data', Buffer.from('{"ok":true}'));
      response.emit('end');
    };
    return request;
  }

  const result = await requestAgentTestCommand(endpoint, { command: 'status', args: {} }, fakeHttpRequest);
  assert.deepEqual(result, { ok: true });
  assert.equal(observed.options.hostname, '127.0.0.1');
  assert.equal(observed.options.port, endpoint.port);
  assert.equal(observed.options.path, '/v1/command');
  assert.equal(observed.options.method, 'POST');
  assert.equal(observed.options.agent, false);
  assert.equal(observed.options.headers.authorization, `Bearer ${endpoint.token}`);
  assert.equal(Object.hasOwn(observed.options.headers, 'origin'), false);
  assert.deepEqual(JSON.parse(observed.body), { command: 'status', args: {} });

  function oversizedHttpRequest(_options, onResponse) {
    const request = new EventEmitter();
    request.setTimeout = () => {};
    request.destroy = () => {};
    request.end = () => {
      const response = new EventEmitter();
      response.statusCode = 200;
      onResponse(response);
      response.emit('data', Buffer.alloc(1024 * 1024 + 1));
    };
    return request;
  }

  await assert.rejects(
    requestAgentTestCommand(endpoint, { command: 'status', args: {} }, oversizedHttpRequest),
    /响应|限制/
  );
});

test('transport rejects commands outside the fixed request policy before opening HTTP', async () => {
  let calls = 0;
  await assert.rejects(requestAgentTestCommand(endpoint, {
    command: 'executeScript',
    args: { code: 'process.env' }
  }, () => {
    calls += 1;
    throw new Error('must not connect');
  }));
  assert.equal(calls, 0);
});
