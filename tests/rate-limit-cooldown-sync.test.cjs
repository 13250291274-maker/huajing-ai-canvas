const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const backgroundSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'canvas', 'background.js'),
  'utf8'
);
const cooldownBranch = backgroundSource.slice(
  backgroundSource.indexOf('  // v0.3.28：任务因限流失败'),
  backgroundSource.indexOf('  // Hibernation and notifications happen only after the sender receives its ACK.')
);

test('usage-limited errors expose cooldown in the cockpit queue snapshot immediately', async () => {
  assert.ok(cooldownBranch.includes('if (message.type === "TASK_ERROR"'));
  const stored = {};
  const broadcasts = [];
  const context = {
    message: { type: 'TASK_ERROR', reason: 'usage_limited' },
    globalThis: null,
    __jsbFeaturesPolicy: { rateLimitCooldownMs: () => 60_000 },
    chrome: {
      storage: { session: { async set(value) { Object.assign(stored, value); } } },
      alarms: { create() {} },
      notifications: { async create() {} },
      runtime: { getURL: (value) => value }
    },
    async broadcast(message) { broadcasts.push(message); },
    jsbDiagWrite() {}
  };
  context.globalThis = context;

  const { cooldownUntil } = await vm.runInNewContext(`(async () => {
    let CONCURRENCY_COOLDOWN_UNTIL = null;
    function queueSnapshotForDeck() {
      return { fleet: { cooldownUntil: CONCURRENCY_COOLDOWN_UNTIL } };
    }
    ${cooldownBranch}
    return { cooldownUntil: CONCURRENCY_COOLDOWN_UNTIL };
  })()`, context);

  assert.equal(cooldownUntil, stored.rateLimitPausedUntil);
  assert.ok(broadcasts.some((message) => message.type === 'QUEUE_CHANGED'
    && message.snapshot.fleet.cooldownUntil === stored.rateLimitPausedUntil));
});
