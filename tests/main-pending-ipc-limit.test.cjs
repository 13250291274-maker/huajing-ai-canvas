const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

test('主进程达到未决 IPC 上限时拒绝新请求，不再继续堆积', async () => {
  const start = SOURCE.indexOf('function respondToRenderer(');
  const end = SOURCE.indexOf('\n}\n', start) + 2;
  assert.ok(start >= 0 && end > start, '必须定位到实际消息转发函数');
  const functionSource = SOURCE.slice(start, end);
  const pendingRuntimeMessages = new Map([['existing', {}]]);
  let sent = 0;
  const context = {
    pendingRuntimeMessages,
    MAX_PENDING_RUNTIME_MESSAGES: 1,
    randomUUID: () => 'new-request',
    setTimeout: () => 1,
    clearTimeout() {},
    Promise
  };
  vm.runInNewContext(`${functionSource}\nglobalThis.respondToRenderer = respondToRenderer`, context);

  const promise = context.respondToRenderer({
    isDestroyed: () => false,
    webContents: { send() { sent += 1; } }
  }, 'channel', {}, {});
  assert.equal(sent, 0);
  await assert.rejects(promise, /消息通道繁忙/);
  assert.equal(pendingRuntimeMessages.size, 1);
});
