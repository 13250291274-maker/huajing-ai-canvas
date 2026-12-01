const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const backgroundSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'background.js'), 'utf8');
const contentSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'contentScript.js'), 'utf8');

function withTimeout(promise, timeoutMs = 500) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs))
  ]);
}

function retryFunction() {
  return backgroundSource.match(/async function scheduleAutomaticRetry\([\s\S]*?(?=\nasync function resumeAutomaticRetry)/)?.[0];
}

function createRetryHarness() {
  const context = {
    classifyTaskError: () => 'recoverable',
    retryStates: new Map(),
    queuePolicy: {
      shouldAutoRetry: () => true,
      createRetryPlan({ taskKey, projectId, taskId, rootRunId, retryCount, now, createId }) {
        return { taskKey, projectId, taskId, rootRunId, retryCount: retryCount + 1, retryAt: now + 1000, runId: createId(), pending: true };
      }
    },
    parseTaskScopeKey: (key) => {
      const [projectId, taskId] = key.split(':');
      return { projectId, taskId };
    },
    taskRetryAlarmName: (key) => `retry:${key}`,
    crypto: { randomUUID: () => 'retry-run' },
    HEAL_STATS: { attempts: 0 },
    chrome: {
      alarms: {
        create: () => ({ then(_resolve, reject) { reject(new Error('alarm create rejected')); } })
      }
    }
  };
  vm.createContext(context);
  const source = retryFunction();
  assert.ok(source, 'background must define scheduleAutomaticRetry');
  context.scheduleAutomaticRetry = vm.runInContext(`(${source})`, context);
  return context;
}

test('automatic retry rolls back pending state when alarm creation rejects', async () => {
  const context = createRetryHarness();
  const result = await context.scheduleAutomaticRetry(
    'project-1:task-1',
    { projectId: 'project-1', taskId: 'task-1', runId: 'run-1' },
    'timeout',
    'temporary failure'
  );

  assert.equal(result, false);
  assert.equal(context.retryStates.size, 0);
  assert.equal(context.HEAL_STATS.attempts, 0);
});

function runTaskFunction() {
  return backgroundSource.match(/  if \(message\.type === "RUN_TASK"\) \{[\s\S]*?(?=\n  if \(message\.type === "CANCEL_TASK"\))/)?.[0];
}

async function invokeRunTask(failure) {
  const key = 'project-1:task-1';
  const context = {
    queue: { waiting: [], running: [], failed: {}, completed: [] },
    acceptedRunTokens: new Map(),
    pendingScopes: new Map(),
    agentTestSubmissionStates: new Map(),
    agentTestRunKeys: new Set(),
    crypto: { randomUUID: () => 'generated-run' },
    createTaskScopeKey: () => key,
    projectRepository: {
      async loadProject() {
        return { id: 'project-1', graph: { nodes: [{ id: 'task-1', kind: 'task' }], edges: [] } };
      },
      async mutateProject() {}
    },
    updateScheduler: async (work) => work(),
    persistAndBroadcast: async () => {
      if (failure === 'persist') throw new Error('scheduler persistence failed');
    },
    enqueue: (queue) => {
      if (failure === 'enqueue') throw new Error('queue submission failed');
      return { ...queue, waiting: [...queue.waiting, key] };
    },
    jsbDiagWrite() {}
  };
  vm.createContext(context);
  const source = runTaskFunction();
  assert.ok(source, 'background must define RUN_TASK handling');
  const handle = vm.runInContext(`(async function(message, sender, sendResponse) { ${source.replace('void (async () => {', 'return (async () => {')} })`, context);
  const response = await withTimeout(new Promise((resolve, reject) => {
    Promise.resolve(handle({ type: 'RUN_TASK', projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }, {}, resolve)).catch(reject);
  }));
  return { context, response };
}

for (const failure of ['persist', 'enqueue']) {
  test(`RUN_TASK rolls back token and scope when ${failure} submission fails`, async () => {
    const { context, response } = await invokeRunTask(failure);

    assert.equal(response.accepted, false);
    assert.equal(context.acceptedRunTokens.has('run-1'), false);
    assert.equal(context.pendingScopes.has('project-1:task-1'), false);
    assert.deepEqual(context.queue.waiting, []);
  });
}

function taskStatusFunction() {
  const marker = '  if (message.type === "TASK_STATUS") {';
  const start = backgroundSource.lastIndexOf(marker);
  const end = backgroundSource.indexOf('\n  if (message.type === "FETCH_IMAGE")', start);
  return start >= 0 && end >= 0 ? backgroundSource.slice(start, end) : undefined;
}

async function invokeTaskStatus(message, withScope = true) {
  const key = 'project-1:task-1';
  const persisted = [];
  const context = {
    schedulerReady: Promise.resolve(),
    pendingScopes: withScope ? new Map([[key, { projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }]]) : new Map(),
    createTaskScopeKey: () => key,
    senderMayReportTask: async () => true,
    resolveTaskConversationUrl: () => 'https://chatopens.com/c/1',
    tabRegistry: { updateConversation() {} },
    persistAndBroadcast: async (value) => persisted.push(value)
  };
  vm.createContext(context);
  const source = taskStatusFunction();
  assert.ok(source, 'background must define TASK_STATUS handling');
  const handle = vm.runInContext(`(async function(message, sender, sendResponse) { ${source.replace('void (async () => {', 'return (async () => {')} })`, context);
  const response = await withTimeout(new Promise((resolve, reject) => {
    Promise.resolve(handle({ type: 'TASK_STATUS', ...message }, { tab: { id: 1, url: 'https://chatopens.com/c/1' } }, resolve)).catch(reject);
  }));
  return { response, persisted };
}

for (const candidate of [
  { message: { projectId: 'project-1', taskId: 'task-1', status: 'queued', runId: 'run-1' } },
  { message: { projectId: 'project-1', taskId: 'task-1', status: 'sending' } },
  { message: { projectId: 'project-1', taskId: 'task-1', status: 'generating', runId: 'old-run' } },
  { message: { projectId: 'project-1', taskId: 'task-1', status: 'sending', runId: 'run-1' }, withScope: false }
]) {
  const { message, withScope = true } = candidate;
  test(`page TASK_STATUS rejects ${message.status} with ${message.runId ? 'wrong' : 'missing'} runId or no pending scope`, async () => {
    const { response, persisted } = await invokeTaskStatus(message, withScope);
    assert.equal(response.accepted, false);
    assert.deepEqual(persisted, []);
  });
}

for (const status of ['sending', 'generating']) {
  test(`page TASK_STATUS accepts current pending scope runId with ${status}`, async () => {
    const { response, persisted } = await invokeTaskStatus({
      projectId: 'project-1', taskId: 'task-1', status, runId: 'run-1'
    });
    assert.equal(response.accepted, true);
    assert.equal(persisted.length, 1);
  });
}

test('content TASK_STATUS fallback keeps the active runId', () => {
  const fallback = contentSource.match(/await report\(\{\s*type: "TASK_STATUS",[\s\S]*?detail: "任务已提交，但刷新后恢复监听记录失败[^"]*"[\s\S]*?\}\)/)?.[0];
  assert.ok(fallback, 'content script must keep the TASK_STATUS fallback');
  assert.match(fallback, /runId:\s*input\.runId/);
});
