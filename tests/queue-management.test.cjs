const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadClassicPolicy(fileName) {
  const context = { module: { exports: {} } };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', fileName), 'utf8'), context);
  return context.module.exports;
}

const queuePolicy = loadClassicPolicy('queuePolicy.js');
const cockpitPolicy = loadClassicPolicy('productivityCockpitPolicy.js');
const commandDeckSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'commandDeck.js'), 'utf8');
const cockpitSource = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'productivityCockpit.js'), 'utf8');

function createQueueFixture() {
  const failedRetry = JSON.stringify(['project-1', 'retrying']);
  return {
    queue: {
      waiting: [JSON.stringify(['project-1', 'waiting'])],
      running: [JSON.stringify(['project-1', 'running'])],
      completed: [JSON.stringify(['project-1', 'completed'])],
      failed: {
        [JSON.stringify(['project-1', 'failed-a'])]: 'network_error',
        [JSON.stringify(['project-1', 'failed-b'])]: 'manual_action_required',
        [failedRetry]: 'network_error',
        'malformed-failure-key': 'manual_action_required'
      }
    },
    retryStates: new Map([[failedRetry, { pending: true }]])
  };
}

test('removing one failed queue entry preserves other failures and completed history', () => {
  const { queue, retryStates } = createQueueFixture();
  const target = JSON.stringify(['project-1', 'failed-a']);

  const result = queuePolicy.removeFailedTask(queue, retryStates, target);

  assert.equal(result.removed, 1);
  assert.equal(result.queue.failed[target], undefined);
  assert.equal(Object.keys(result.queue.failed).length, 3);
  assert.deepEqual(result.queue.completed, queue.completed);
  assert.deepEqual(result.queue.waiting, queue.waiting);
  assert.deepEqual(result.queue.running, queue.running);
});

test('failed removal rejects malformed, non-failed, and pending automatic retry keys', () => {
  const { queue, retryStates } = createQueueFixture();
  const retrying = JSON.stringify(['project-1', 'retrying']);

  for (const target of ['', 'not-json', JSON.stringify(['project-1', 'missing']), retrying]) {
    const result = queuePolicy.removeFailedTask(queue, retryStates, target);
    assert.equal(result.removed, 0, `unexpected removal for ${target}`);
    assert.deepEqual(result.queue, queue);
  }
  assert.equal(queuePolicy.removeFailedTask(queue, retryStates, 'malformed-failure-key').removed, 0);
});

test('clearing failed entries leaves active work, retry pending entries, and completed history intact', () => {
  const { queue, retryStates } = createQueueFixture();

  const result = queuePolicy.clearFailedTasks(queue, retryStates);

  assert.equal(result.removed, 2);
  assert.deepEqual(Object.keys(result.queue.failed), [JSON.stringify(['project-1', 'retrying']), 'malformed-failure-key']);
  assert.deepEqual(result.queue.waiting, queue.waiting);
  assert.deepEqual(result.queue.running, queue.running);
  assert.deepEqual(result.queue.completed, queue.completed);
  assert.equal(result.retryStates.get(JSON.stringify(['project-1', 'retrying']))?.pending, true);
});

test('active task keys include waiting, running, and pending automatic retry exactly once', () => {
  const { queue, retryStates } = createQueueFixture();

  assert.deepEqual(Array.from(queuePolicy.activeTaskKeys(queue, retryStates)), [
    JSON.stringify(['project-1', 'waiting']),
    JSON.stringify(['project-1', 'running']),
    JSON.stringify(['project-1', 'retrying'])
  ]);
});

test('both queue panels expose the shared bulk messages and remove action contract', () => {
  for (const source of [commandDeckSource, cockpitSource]) {
    assert.match(source, /CANCEL_ACTIVE_TASKS/);
    assert.match(source, /CLEAR_FAILED_TASKS/);
    assert.match(source, /取消活动任务/);
    assert.match(source, /清除失败记录/);
    assert.match(source, /confirmBulkAction/);
  }
  assert.match(commandDeckSource, /REMOVE_FAILED_TASK/);
  assert.match(commandDeckSource, /移除/);
});

test('cockpit queue stats exclude retry pending keys from removable failure targets', () => {
  const failedKey = JSON.stringify(['project-1', 'failed']);
  const snapshot = {
    waiting: ['waiting'],
    running: ['running'],
    failed: [failedKey, 'retrying'],
    retrying: ['retrying'],
    completedCount: 1,
    failedCount: 2
  };

  const targets = cockpitPolicy.queueControlTargets(snapshot);

  assert.deepEqual(Array.from(targets.activeKeys), ['waiting', 'running', 'retrying']);
  assert.deepEqual(Array.from(targets.removableFailedKeys), [failedKey]);
  assert.deepEqual(Array.from(cockpitPolicy.normalizeSnapshot({}).retrying), []);
  assert.deepEqual(Array.from(cockpitPolicy.queueControlTargets({
    failed: ['legacy-failure', JSON.stringify(['project-1', 'failed'])]
  }).removableFailedKeys), [JSON.stringify(['project-1', 'failed'])]);
  assert.match(commandDeckSource, /removableFailedKeys:[^\n]*isTaskKey/);
});

test('bulk controls are disabled by empty target sets and require confirmation before sending', () => {
  assert.equal(cockpitPolicy.confirmBulkAction('取消活动任务', 0, () => { throw new Error('must not confirm'); }), false);
  assert.equal(cockpitPolicy.confirmBulkAction('清除失败记录', 0, () => true), false);
  assert.equal(cockpitPolicy.confirmBulkAction('取消活动任务', 2, () => false), false);
  assert.equal(cockpitPolicy.confirmBulkAction('取消活动任务', 2, () => true), true);
});

test('filterRetryableFailedKeys skips manual-pause failures unless includeManual is true', () => {
  const classifier = loadClassicPolicy('failureClassifierPolicy.js');
  const ctx = { module: { exports: {} }, __jsbFailureClassifierPolicy: classifier };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'queuePolicy.js'), 'utf8'), ctx);
  const qp = ctx.module.exports;

  const netKey = JSON.stringify(['p1', 'net']);
  const rateKey = JSON.stringify(['p1', 'rate']);
  const policyKey = JSON.stringify(['p1', 'policy']);
  const usageKey = JSON.stringify(['p1', 'usage']);
  const filtered = qp.filterRetryableFailedKeys({
    [netKey]: 'network_error',
    [rateKey]: 'rate_limited',
    [policyKey]: 'content_policy',
    [usageKey]: 'usage_limited'
  });
  assert.deepEqual(Array.from(filtered.retryableKeys), [netKey, rateKey]);
  assert.deepEqual(Array.from(filtered.skippedManualKeys), [policyKey, usageKey]);
});
