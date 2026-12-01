'use strict';

const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { validateAgentTestRequest } = require('../src/platform/agentTestPolicy.js');

const ENDPOINT_FILE = path.join(os.tmpdir(), 'huajing-ai-canvas-agent-test', 'endpoint.json');
const ENDPOINT_HOST = '127.0.0.1';
const ENDPOINT_ROUTE = '/v1/command';
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const POSITIONAL_ARGUMENTS = Object.freeze({
  status: [],
  sites: [],
  tasks: [],
  'create-detail-project': ['payload'],
  'open-site': ['siteId'],
  inspect: ['projectId', 'taskId', 'siteId'],
  prepare: ['projectId', 'taskId', 'siteId'],
  confirm: ['approvalId'],
  wait: ['projectId', 'taskId'],
  result: ['projectId', 'taskId']
});
const USAGE = [
  '用法：npm run agent-test -- <命令> [参数]',
  '命令：',
  '  status',
  '  sites',
  '  tasks',
  '  create-detail-project <json>',
  '  open-site <siteId>',
  '  inspect <projectId> <taskId> <siteId>',
  '  prepare <projectId> <taskId> <siteId>',
  '  confirm <approvalId>',
  '  wait <projectId> <taskId> [timeoutMs]',
  '  result <projectId> <taskId>',
  '请在画境桌面应用所在的同一台电脑上使用本地终端运行。'
].join('\n');

function invalidCommandError() {
  return new Error("命令或参数无效。运行 'npm run agent-test -- help' 查看用法。");
}

function parseAgentTestArgs(argv) {
  if (!Array.isArray(argv) || argv.some((argument) => typeof argument !== 'string')) {
    throw invalidCommandError();
  }
  if (argv.length === 0 || argv[0] === 'help') {
    if (argv.length > 1) throw invalidCommandError();
    return { help: true };
  }

  const [command, ...positionals] = argv;
  if (!Object.hasOwn(POSITIONAL_ARGUMENTS, command)) throw invalidCommandError();
  const names = POSITIONAL_ARGUMENTS[command];
  const isWait = command === 'wait';
  if (positionals.length < names.length || positionals.length > names.length + (isWait ? 1 : 0)) {
    throw invalidCommandError();
  }

  let args = {};
  for (let index = 0; index < names.length; index += 1) args[names[index]] = positionals[index];
  if (command === 'create-detail-project') {
    if (Buffer.byteLength(args.payload, 'utf8') > MAX_REQUEST_BYTES) throw invalidCommandError();
    try {
      args = JSON.parse(args.payload);
    } catch {
      throw invalidCommandError();
    }
  }
  if (isWait && positionals.length === names.length + 1) {
    if (!/^(?:0|[1-9]\d*)$/.test(positionals[names.length])) throw invalidCommandError();
    args.timeoutMs = Number(positionals[names.length]);
  }

  const validated = validateAgentTestRequest({ command, args });
  if (!validated.ok) throw invalidCommandError();
  return { command: validated.command, args: validated.args };
}

function endpointError(code) {
  const error = new Error('本机测试通道配置不可用或无效。');
  error.code = code;
  return error;
}

async function readAgentTestEndpoint(readFile = fs.readFile) {
  let contents;
  try {
    contents = await readFile(ENDPOINT_FILE, 'utf8');
  } catch {
    throw endpointError('ENDPOINT_UNAVAILABLE');
  }

  let endpoint;
  try {
    endpoint = JSON.parse(Buffer.isBuffer(contents) ? contents.toString('utf8') : contents);
  } catch {
    throw endpointError('ENDPOINT_INVALID');
  }
  if (!endpoint || typeof endpoint !== 'object' || Array.isArray(endpoint)
    || Object.keys(endpoint).some((key) => !['host', 'port', 'token', 'pid'].includes(key))
    || endpoint.host !== ENDPOINT_HOST
    || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535
    || typeof endpoint.token !== 'string' || !TOKEN_PATTERN.test(endpoint.token)
    || (Object.hasOwn(endpoint, 'pid') && (!Number.isSafeInteger(endpoint.pid) || endpoint.pid < 1))) {
    throw endpointError('ENDPOINT_INVALID');
  }
  return { host: ENDPOINT_HOST, port: endpoint.port, token: endpoint.token };
}

function requestAgentTestCommand(endpoint, request, httpRequest = http.request) {
  if (!endpoint || endpoint.host !== ENDPOINT_HOST
    || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535
    || typeof endpoint.token !== 'string' || !TOKEN_PATTERN.test(endpoint.token)) {
    return Promise.reject(new Error('本机测试通道配置无效。'));
  }

  const validated = validateAgentTestRequest(request);
  if (!validated.ok) return Promise.reject(new Error('命令或参数无效。'));
  const body = JSON.stringify({ command: validated.command, args: validated.args });
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  if (bodyBytes > MAX_REQUEST_BYTES) return Promise.reject(new Error('命令内容超出限制。'));

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (message) => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    };
    const options = {
      hostname: ENDPOINT_HOST,
      port: endpoint.port,
      path: ENDPOINT_ROUTE,
      method: 'POST',
      agent: false,
      headers: {
        'content-type': 'application/json',
        'content-length': bodyBytes,
        authorization: `Bearer ${endpoint.token}`
      }
    };

    let outgoing;
    try {
      outgoing = httpRequest(options, (response) => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          response.destroy?.();
          fail('本机测试通道拒绝了此命令。');
          return;
        }
        const declaredLength = response.headers?.['content-length'];
        if (declaredLength !== undefined
          && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_RESPONSE_BYTES)) {
          response.destroy?.();
          fail('本机测试通道响应超出限制或格式无效。');
          return;
        }

        const chunks = [];
        let responseBytes = 0;
        response.on('data', (chunk) => {
          if (settled) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          responseBytes += buffer.length;
          if (responseBytes > MAX_RESPONSE_BYTES) {
            response.destroy?.();
            fail('本机测试通道响应超出限制。');
            return;
          }
          chunks.push(buffer);
        });
        response.on('end', () => {
          if (settled) return;
          settled = true;
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('本机测试通道返回的响应格式无效。'));
          }
        });
        response.on('error', () => fail('无法读取本机测试通道响应。'));
      });
      outgoing.on('error', () => fail('本机测试通道不可用。'));
      outgoing.setTimeout?.(REQUEST_TIMEOUT_MS, () => outgoing.destroy());
      outgoing.end(body);
    } catch {
      fail('本机测试通道不可用。');
    }
  });
}

function redactEndpointConfiguration(value, endpoint) {
  if (typeof value === 'string') {
    return value
      .split(endpoint.token).join('[redacted]')
      .split(`${ENDPOINT_HOST}:${endpoint.port}`).join('[local endpoint]')
      .split(ENDPOINT_HOST).join('[local host]');
  }
  if (Array.isArray(value)) return value.map((item) => redactEndpointConfiguration(item, endpoint));
  if (!value || typeof value !== 'object') return value;

  const forbiddenKeys = new Set(['token', 'authorization', 'host', 'port', 'pid', 'endpoint', 'endpointconfig', 'endpointfile']);
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !forbiddenKeys.has(key.toLowerCase()))
    .map(([key, item]) => [key, redactEndpointConfiguration(item, endpoint)]));
}

async function runAgentTestCli(argv, dependencies = {}) {
  const write = dependencies.write || ((value) => process.stdout.write(`${value}\n`));
  const writeError = dependencies.writeError || ((value) => process.stderr.write(`${value}\n`));

  let parsed;
  try {
    parsed = parseAgentTestArgs(argv);
  } catch {
    writeError("命令或参数无效。运行 'npm run agent-test -- help' 查看用法。");
    return 1;
  }
  if (parsed.help) {
    write(USAGE);
    return 0;
  }

  let endpoint;
  try {
    endpoint = await readAgentTestEndpoint(dependencies.readFile || fs.readFile);
  } catch (error) {
    writeError(error.code === 'ENDPOINT_INVALID'
      ? '画境本机测试通道配置无效。请重启桌面应用后重试。'
      : '画境本机测试通道不可用。请先在这台电脑启动桌面应用后重试。');
    return 1;
  }

  let result;
  try {
    const request = dependencies.request || requestAgentTestCommand;
    result = await request(endpoint, { command: parsed.command, args: parsed.args });
  } catch {
    writeError('画境本机测试通道无法完成命令。请确认桌面应用正在这台电脑上运行。');
    return 1;
  }

  try {
    write(JSON.stringify(redactEndpointConfiguration(result, endpoint), null, 2));
  } catch {
    writeError('画境本机测试通道返回了无法读取的响应。');
    return 1;
  }
  return 0;
}

if (require.main === module) {
  runAgentTestCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  }, () => {
    process.stderr.write('画境本机测试通道无法完成命令。\n');
    process.exitCode = 1;
  });
}

module.exports = {
  ENDPOINT_FILE,
  parseAgentTestArgs,
  readAgentTestEndpoint,
  requestAgentTestCommand,
  runAgentTestCli
};
