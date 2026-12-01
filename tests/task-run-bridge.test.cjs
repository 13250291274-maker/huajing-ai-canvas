const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const bundlePath = path.join(__dirname, '..', 'renderer', 'canvas', 'assets', 'index-DW_kZ87Q.js');
const bundleSource = fs.readFileSync(bundlePath, 'utf8');
const policyPath = path.join(__dirname, '..', 'renderer', 'canvas', 'taskRunBridgePolicy.js');
const policySource = fs.readFileSync(policyPath, 'utf8');
const runTaskStart = bundleSource.indexOf('runTask:async(');
const runTaskEnd = bundleSource.indexOf(',hibernateTaskTabs:', runTaskStart);
assert.notEqual(runTaskStart, -1, 'canvas bundle must define the runTask action');
assert.notEqual(runTaskEnd, -1, 'canvas bundle must delimit the runTask action');
const runTaskSource = bundleSource.slice(runTaskStart + 'runTask:'.length, runTaskEnd);

function createRunTaskContext({ chrome, desktopBridge } = {}) {
  const project = {
    id: 'project-1',
    graph: {
      nodes: [{ id: 'task-1', kind: 'task', status: 'idle', prompt: 'test prompt' }]
    }
  };
  const state = { errors: [] };
  const context = {
    chrome,
    jsbDesktop: desktopBridge,
    project,
    state,
    s: () => ({ project: context.project }),
    async j(_projectId, update) { context.project = update(context.project); },
    f(update) { Object.assign(context.state, update); },
    crypto: { randomUUID: () => 'run-1' }
  };
  context.globalThis = context;
  vm.runInNewContext(policySource, context);
  return { context, state };
}

test('does not leave a task waiting when the desktop runtime bridge is missing', async () => {
  const { context } = createRunTaskContext();
  const runTask = vm.runInNewContext(`(${runTaskSource})`, context);

  const response = await runTask('task-1');

  assert.equal(response?.accepted, false);
  assert.equal(context.project.graph.nodes[0].status, 'failed');
  assert.match(context.project.graph.nodes[0].statusDetail, /后台|桥接|通信/);
});

test('uses the desktop preload bridge when chrome.runtime is unavailable', async () => {
  const sent = [];
  const { context } = createRunTaskContext({
    desktopBridge: {
      async sendRuntimeMessage(message) {
        sent.push(message);
        return { accepted: true };
      }
    }
  });
  const runTask = vm.runInNewContext(`(${runTaskSource})`, context);

  const response = await runTask('task-1');

  assert.equal(response.accepted, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'RUN_TASK');
});

test('clears stale failure detail when retrying a task', async () => {
  const { context } = createRunTaskContext({
    desktopBridge: {
      async sendRuntimeMessage() {
        return { accepted: true };
      }
    }
  });
  context.project.graph.nodes[0].status = 'failed';
  context.project.graph.nodes[0].statusDetail = 'previous failure';
  const runTask = vm.runInNewContext(`(${runTaskSource})`, context);

  const response = await runTask('task-1');

  assert.equal(response.accepted, true);
  assert.equal(context.project.graph.nodes[0].status, 'queued');
  assert.equal(context.project.graph.nodes[0].statusDetail, undefined);
});

test('treats an empty background response as failure and makes the task retryable', async () => {
  const { context } = createRunTaskContext({
    chrome: { runtime: { id: 'jsb-desktop', async sendMessage() { return undefined; } } }
  });
  const runTask = vm.runInNewContext(`(${runTaskSource})`, context);

  const response = await runTask('task-1');

  assert.equal(response.accepted, false);
  assert.equal(context.project.graph.nodes[0].status, 'failed');
  assert.match(context.project.graph.nodes[0].statusDetail, /后台|确认|响应/);
});

test('turns runtime send errors into a visible retryable task failure', async () => {
  const { context } = createRunTaskContext({
    chrome: { runtime: { id: 'jsb-desktop', async sendMessage() { throw new Error('IPC offline'); } } }
  });
  const runTask = vm.runInNewContext(`(${runTaskSource})`, context);

  const response = await runTask('task-1');

  assert.equal(response.accepted, false);
  assert.equal(context.project.graph.nodes[0].status, 'failed');
  assert.match(context.project.graph.nodes[0].statusDetail, /IPC offline/);
});
