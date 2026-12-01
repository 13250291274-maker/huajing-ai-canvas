const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload-canvas.js'), 'utf8');

function loadPreload() {
  const listeners = new Map();
  const responses = [];
  const ipcRenderer = {
    on(channel, listener) { listeners.set(channel, listener); },
    send(channel, payload) { responses.push({ channel, payload }); },
    invoke() { return Promise.resolve(undefined); }
  };
  const contextBridge = { exposeInMainWorld() {} };
  const context = {
    require: (name) => name === 'electron' ? { contextBridge, ipcRenderer } : require(name),
    console,
    Promise,
    Map,
    Object,
    Error
  };
  vm.runInNewContext(SOURCE, context, { filename: 'preload-canvas.js' });
  return { listeners, responses };
}

test('canvas preload 忽略空的运行时消息且不抛异常', () => {
  const { listeners, responses } = loadPreload();
  const listener = listeners.get('jsb:runtime:incoming');
  assert.doesNotThrow(() => listener({}, undefined));
  assert.doesNotThrow(() => listener({}, null));
  assert.doesNotThrow(() => listener({}, { message: 'missing-id' }));
  assert.equal(responses.length, 0);
});

test('canvas preload 对有效消息仍发送一次响应', () => {
  const { listeners, responses } = loadPreload();
  listeners.get('jsb:runtime:incoming')({}, { requestId: 'request-1', message: {} });
  assert.equal(responses.length, 1);
  assert.equal(responses[0].channel, 'jsb:runtime:response');
  assert.equal(responses[0].payload.requestId, 'request-1');
});
