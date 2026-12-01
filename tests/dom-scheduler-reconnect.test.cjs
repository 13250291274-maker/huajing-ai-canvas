const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'domScheduler.js'), 'utf8');

test('DOM 观察器重挂前会把尚未投递的记录转换为全量补扫', () => {
  const frames = [];
  const observers = [];
  const body = {};
  class MutationObserverStub {
    constructor(callback) {
      this.callback = callback;
      this.backlog = [];
      observers.push(this);
    }
    observe() {}
    takeRecords() {
      const records = this.backlog;
      this.backlog = [];
      return records;
    }
    disconnect() { this.backlog = []; }
  }
  const document = { body, hidden: false, addEventListener() {} };
  const context = {
    document,
    MutationObserver: MutationObserverStub,
    requestAnimationFrame: (callback) => { frames.push(callback); return frames.length; },
    cancelAnimationFrame() {},
    setTimeout: (callback) => { frames.push(callback); return frames.length; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    performance: { now: () => 0 },
    Date
  };
  context.globalThis = context;
  vm.runInNewContext(SOURCE, context, { filename: 'domScheduler.js' });

  let firstScans = 0;
  let secondScans = 0;
  context.__jsbDomScheduler.register('first', () => { firstScans += 1; }, {
    selectors: ['.first'],
    attributeFilter: ['data-first']
  });
  observers[0].backlog.push({ type: 'attributes', target: {} });
  context.__jsbDomScheduler.register('second', () => { secondScans += 1; }, {
    selectors: ['.second'],
    attributeFilter: ['data-second']
  });

  while (frames.length) frames.shift()();
  assert.equal(firstScans, 1);
  assert.equal(secondScans, 1);
});
