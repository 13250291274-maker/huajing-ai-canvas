const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const backgroundPath = path.join(__dirname, '..', 'renderer', 'canvas', 'background.js');
const backgroundSource = fs.readFileSync(backgroundPath, 'utf8');
const startWaitingTasksSource = backgroundSource.match(/async function startWaitingTasks\(\) \{[\s\S]*?\n\}/)?.[0];
const failStuckTaskSource = backgroundSource.match(/async function failStuckTask\(key, reason, detail\) \{[\s\S]*?\n\}/)?.[0];
const runQueueWatchdogSource = backgroundSource.match(/async function runQueueWatchdog\(\) \{[\s\S]*?\n\}/)?.[0];
const alarmHandlerSource = backgroundSource.match(/chrome\.alarms\.onAlarm\.addListener\(\(alarm\) => \{[\s\S]*?\n\}\);/)?.[0];
const policyPath = path.join(__dirname, '..', 'renderer', 'canvas', 'queuePolicy.js');
const policyContext = { module: { exports: {} } };
policyContext.globalThis = policyContext;
vm.runInNewContext(fs.readFileSync(policyPath, 'utf8'), policyContext);
const queuePolicy = policyContext.module.exports;

function createSerialQueue() {
  let tail = Promise.resolve();
  return {
    run(_key, work) {
      const next = tail.then(work);
      tail = next.catch(() => {});
      return next;
    }
  };
}

function withTimeout(promise, timeoutMs) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs))
  ]);
}

test('dispatches the first queued task when a scheduler slot is free', async () => {
  assert.ok(startWaitingTasksSource, 'background runtime must define startWaitingTasks');
  const key = 'project-1:task-1';
  const started = [];
  const context = {
    QUEUE_PAUSED: false,
    EFFECTIVE_CONCURRENCY: 2,
    schedulerRestorePending: false,
    queue: { waiting: [key], running: [], failed: {}, completed: [] },
    pendingScopes: new Map([[key, { projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }]]),
    chrome: {
      storage: {
        session: {
          async get(keyName) {
            return keyName === 'rateLimitPausedUntil'
              ? { rateLimitPausedUntil: 0 }
              : { activeTaskScopes: [] };
          },
          async set() {}
        }
      }
    },
    executeTask(projectId, taskId, runId) { started.push({ projectId, taskId, runId }); },
    // [升级] 派发时间戳由队列看门狗使用，测试里用等价的 Map 桩替代。
    runningStartedAt: new Map(),
    // startWaitingTasks 现在把 activeTaskScopes 的读改写收敛到 activeTabWrites 这把锁，
    // 派发与清理不再各用一条串行队列（避免丢失更新）。测试里用直通桩替代真实锁。
    activeTabWrites: { run: (_key, work) => work() },
    failStuckTask() { return Promise.resolve(); },
    jsbDiagWrite() {}
  };
  context.runSafe = (work) => { Promise.resolve(work).catch(() => {}); };
  context.advance = (queue) => queuePolicy.advanceQueue(queue, context.EFFECTIVE_CONCURRENCY);

  const startWaitingTasks = vm.runInNewContext(`(${startWaitingTasksSource})`, context);
  await startWaitingTasks();

  assert.deepEqual([...context.queue.running], [key]);
  assert.deepEqual([...context.queue.waiting], []);
  assert.deepEqual(started, [{ projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }]);
});

test('cold restore does not resend a task that was already running', async () => {
  assert.ok(startWaitingTasksSource, 'background runtime must define startWaitingTasks');
  const key = 'project-1:task-1';
  const started = [];
  const failed = [];
  const context = {
    QUEUE_PAUSED: false,
    EFFECTIVE_CONCURRENCY: 2,
    schedulerRestorePending: true,
    queue: { waiting: [], running: [key], failed: {}, completed: [] },
    pendingScopes: new Map([[key, { projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }]]),
    chrome: {
      storage: {
        session: {
          async get(keyName) {
            return keyName === 'rateLimitPausedUntil'
              ? { rateLimitPausedUntil: 0 }
              : { activeTaskScopes: [[key, 'project-1']], activeTaskMonitors: [] };
          },
          async set() {}
        }
      }
    },
    executeTask(projectId, taskId, runId) { started.push({ projectId, taskId, runId }); },
    runningStartedAt: new Map(),
    activeTabWrites: { run: (_key, work) => work() },
    failStuckTask(taskKey, reason, detail) { failed.push({ taskKey, reason, detail }); return Promise.resolve(); },
    jsbDiagWrite() {}
  };
  context.runSafe = (work) => { Promise.resolve(work).catch(() => {}); };
  context.advance = (queue) => queuePolicy.advanceQueue(queue, context.EFFECTIVE_CONCURRENCY);

  const startWaitingTasks = vm.runInNewContext(`(${startWaitingTasksSource})`, context);
  await startWaitingTasks();

  assert.deepEqual(started, [], 'a persisted running task may already have been submitted');
  assert.equal(failed.length, 1);
  assert.equal(failed[0].taskKey, key);
  assert.equal(failed[0].reason, 'submission_unconfirmed');
  assert.match(failed[0].detail, /重启|重复|再次/);
});

test('cold restore keeps a running task with a valid monitor and does not resend it', async () => {
  assert.ok(startWaitingTasksSource, 'background runtime must define startWaitingTasks');
  const key = 'project-1:task-monitored';
  const monitor = {
    projectId: 'project-1',
    taskId: 'task-monitored',
    expectedConversationUrl: 'https://chatopens.ai/c/conversation-1',
    previousAssistantTurnCount: 1,
    runId: 'run-monitored',
    deliveryId: 'delivery-monitored'
  };
  const started = [];
  const failed = [];
  const stored = {
    activeTaskScopes: [[key, 'project-1']],
    activeTaskMonitors: [[key, monitor]]
  };
  const context = {
    QUEUE_PAUSED: false,
    EFFECTIVE_CONCURRENCY: 2,
    schedulerRestorePending: true,
    queue: { waiting: [], running: [key], failed: {}, completed: [] },
    pendingScopes: new Map([[key, { projectId: 'project-1', taskId: 'task-monitored', runId: 'run-monitored' }]]),
    chrome: {
      storage: {
        session: {
          async get(keyName) {
            if (keyName === 'rateLimitPausedUntil') return { rateLimitPausedUntil: 0 };
            const names = Array.isArray(keyName) ? keyName : [keyName];
            return Object.fromEntries(names.map((name) => [name, stored[name]]));
          },
          async set(value) { Object.assign(stored, value); }
        }
      }
    },
    providerIdForUrl: (url) => String(url || '').includes('chatopens.ai') ? 'chatopens' : undefined,
    executeTask(projectId, taskId, runId) { started.push({ projectId, taskId, runId }); },
    runningStartedAt: new Map(),
    activeTabWrites: { run: (_key, work) => work() },
    failStuckTask(taskKey, reason) { failed.push({ taskKey, reason }); return Promise.resolve(); },
    jsbDiagWrite() {}
  };
  context.runSafe = (work) => { Promise.resolve(work).catch(() => {}); };
  context.advance = (queue) => queuePolicy.advanceQueue(queue, context.EFFECTIVE_CONCURRENCY);

  const startWaitingTasks = vm.runInNewContext(`(${startWaitingTasksSource})`, context);
  await startWaitingTasks();

  assert.deepEqual(started, [], 'a committed task monitor must resume the existing listener');
  assert.deepEqual(failed, []);
  assert.deepEqual([...context.queue.running], [key]);
  assert.deepEqual(stored.activeTaskMonitors, [[key, monitor]]);
});

test('cold restore still dispatches tasks that were waiting and never started', async () => {
  assert.ok(startWaitingTasksSource, 'background runtime must define startWaitingTasks');
  const key = 'project-1:task-queued';
  const started = [];
  const context = {
    QUEUE_PAUSED: false,
    EFFECTIVE_CONCURRENCY: 2,
    schedulerRestorePending: true,
    queue: { waiting: [key], running: [], failed: {}, completed: [] },
    pendingScopes: new Map([[key, { projectId: 'project-1', taskId: 'task-queued', runId: 'run-queued' }]]),
    chrome: {
      storage: {
        session: {
          async get(keyName) {
            return keyName === 'rateLimitPausedUntil'
              ? { rateLimitPausedUntil: 0 }
              : { activeTaskScopes: [] };
          },
          async set() {}
        }
      }
    },
    executeTask(projectId, taskId, runId) { started.push({ projectId, taskId, runId }); },
    runningStartedAt: new Map(),
    activeTabWrites: { run: (_key, work) => work() },
    failStuckTask() { assert.fail('a task that was only waiting must not be marked uncertain'); },
    jsbDiagWrite() {}
  };
  context.runSafe = (work) => { Promise.resolve(work).catch(() => {}); };
  context.advance = (queue) => queuePolicy.advanceQueue(queue, context.EFFECTIVE_CONCURRENCY);

  const startWaitingTasks = vm.runInNewContext(`(${startWaitingTasksSource})`, context);
  await startWaitingTasks();

  assert.deepEqual(started, [{ projectId: 'project-1', taskId: 'task-queued', runId: 'run-queued' }]);
});

test('submission-unconfirmed recovery preserves its source tab and monitor', async () => {
  assert.ok(failStuckTaskSource, 'background runtime must define failStuckTask');
  const key = 'project-1:task-1';
  const calls = [];
  const context = {
    RESULT_RECOVERY_REASONS: new Set(['submission_unconfirmed']),
    classifyTaskError: () => 'manual',
    queue: { waiting: [], running: [key], failed: {}, completed: [] },
    pendingScopes: new Map([[key, { projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }]]),
    retryStates: new Map(),
    clearTaskTimeoutAlarm() {},
    clearTaskRetryAlarm() {},
    updateScheduler: async (work) => work(),
    fail(queue, taskKey, reason) {
      return { ...queue, running: queue.running.filter((runningKey) => runningKey !== taskKey), failed: { ...queue.failed, [taskKey]: reason } };
    },
    removeActiveScopeKeepSourceState: async (taskKey) => calls.push(['preserve', taskKey]),
    removeActiveScope: async (taskKey) => calls.push(['remove', taskKey]),
    tabRegistry: { close: async (taskKey) => calls.push(['close', taskKey]) },
    persistAndBroadcast: async (message) => calls.push(['error', message.reason]),
    advanceSequentialBatch: async () => { calls.push(['advanceBatch']); return null; },
    aspectVariantTasks: new Map(),
    sequentialEvent: null
  };
  context.failStuckTask = vm.runInNewContext(`(${failStuckTaskSource})`, context);

  await context.failStuckTask(key, 'submission_unconfirmed', 'restart recovery');

  assert.deepEqual(calls, [['preserve', key], ['error', 'submission_unconfirmed']]);
  assert.equal(context.queue.failed[key], 'submission_unconfirmed');
  assert.equal(context.pendingScopes.has(key), false);
});

test('fails tasks whose execution scope is missing instead of stalling them', async () => {
  assert.ok(startWaitingTasksSource, 'background runtime must define startWaitingTasks');
  const key = 'project-1:task-1';
  const started = [];
  const failed = [];
  const context = {
    QUEUE_PAUSED: false,
    EFFECTIVE_CONCURRENCY: 2,
    schedulerRestorePending: false,
    // 任务已在 running 里占着槽位，但 pendingScopes 中没有对应的执行上下文。
    queue: { waiting: [], running: [key], failed: {}, completed: [] },
    pendingScopes: new Map(),
    chrome: {
      storage: {
        session: {
          async get(keyName) {
            return keyName === 'rateLimitPausedUntil'
              ? { rateLimitPausedUntil: 0 }
              : { activeTaskScopes: [] };
          },
          async set() {}
        }
      }
    },
    executeTask() { started.push(key); },
    runningStartedAt: new Map(),
    activeTabWrites: { run: (_key, work) => work() },
    failStuckTask(taskKey, reason) { failed.push({ taskKey, reason }); return Promise.resolve(); },
    jsbDiagWrite() {}
  };
  context.runSafe = (work) => { Promise.resolve(work).catch(() => {}); };
  context.advance = (queue) => queuePolicy.advanceQueue(queue, context.EFFECTIVE_CONCURRENCY);

  const startWaitingTasks = vm.runInNewContext(`(${startWaitingTasksSource})`, context);
  await startWaitingTasks();

  // 缺少执行上下文的任务不应被静默跳过（否则永远停在「排队中」）。
  assert.deepEqual(failed.map((item) => item.taskKey), [key]);
  assert.deepEqual(started, []);
});

test('watchdog releases the scheduler lock before recovering a stale task', async () => {
  assert.ok(runQueueWatchdogSource, 'background runtime must define runQueueWatchdog');
  assert.ok(alarmHandlerSource, 'background runtime must register alarm handling');

  const staleKey = 'project-1:stale';
  const orphanWaitingKey = 'project-1:orphan';
  const failed = [];
  const schedulerWrites = createSerialQueue();
  const context = {
    queue: { waiting: [orphanWaitingKey], running: [staleKey], failed: {}, completed: [] },
    setQueue(next) { context.queue = next; },
    pendingScopes: new Map(),
    runningStartedAt: new Map(),
    TASK_TIMEOUT_MS: 90 * 60 * 1000,
    schedulerReady: {
      then(onFulfilled) {
        const pending = Promise.resolve().then(onFulfilled);
        context.watchdogRun = pending;
        return pending;
      }
    },
    updateScheduler(work) {
      return schedulerWrites.run('scheduler', work);
    },
    failStuckTask(taskKey, reason, detail) {
      return schedulerWrites.run('scheduler', async () => {
        if (!context.queue.running.includes(taskKey)) return false;
        failed.push({ taskKey, reason, detail });
        context.queue = {
          ...context.queue,
          running: context.queue.running.filter((key) => key !== taskKey)
        };
        return true;
      });
    },
    jsbDiagWrite() {},
    reconcileLongTaskKeepAlive() {},
    chrome: {
      alarms: {
        onAlarm: {
          addListener(handler) { context.onAlarm = handler; }
        }
      }
    }
  };

  vm.runInNewContext([
    runQueueWatchdogSource,
    'const JSB_HEARTBEAT_ALARM = "jsb-heartbeat";',
    'const JSB_WATCHDOG_ALARM = "jsb-queue-watchdog";',
    alarmHandlerSource
  ].join('\n'), context);

  context.onAlarm({ name: 'jsb-queue-watchdog' });
  await withTimeout(context.watchdogRun, 100);

  assert.deepEqual(failed.map(({ taskKey, reason }) => ({ taskKey, reason })), [
    { taskKey: staleKey, reason: 'invalid_scope' }
  ]);
  assert.deepEqual(context.queue.waiting, []);
});
