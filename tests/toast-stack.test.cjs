const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const MAX_TOASTS = 4;

function createDomStub() {
  class El {
    constructor() {
      this.childNodes = [];
      this.parentNode = null;
      this.classes = new Set();
      this.isConnected = false;
      this.classList = {
        add: (name) => this.classes.add(name),
        remove: (name) => this.classes.delete(name)
      };
    }
    get children() { return this.childNodes.filter((node) => node instanceof El); }
    get firstElementChild() { return this.children[0] || null; }
    append(...nodes) {
      for (const node of nodes) {
        node.parentNode = this;
        node.isConnected = true;
        this.childNodes.push(node);
      }
    }
    remove() {
      if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((node) => node !== this);
      this.parentNode = null;
      this.isConnected = false;
    }
    setAttribute(name, value) { this[name] = value; }
    addEventListener() {}
    contains() { return false; }
    matches() { return false; }
  }
  const body = new El();
  const document = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: () => new El(),
    getElementById(id) {
      const pending = [...body.children];
      while (pending.length) {
        const node = pending.shift();
        if (node.id === id) return node;
        pending.push(...node.children);
      }
      return null;
    }
  };
  const window = {
    setTimeout: (fn) => setTimeout(fn, 0),
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0)
  };
  return { document, window };
}

function loadToast() {
  const { document, window } = createDomStub();
  const context = { document, window, setTimeout, clearTimeout };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'toast.js'), 'utf8'), context, {
    filename: 'toast.js'
  });
  return { context, document };
}

test('toast 淘汰淡出中的旧通知时不会卡死，且保持堆叠上限', () => {
  const { context, document } = loadToast();
  for (let index = 0; index < MAX_TOASTS; index += 1) {
    vm.runInNewContext(`globalThis.__jsbToast('旧通知 ${index}', {})`, context, { timeout: 100 });
  }
  const container = document.getElementById('jsb-toast-container');
  const leaving = container.children[0];
  leaving.__jsbClosed = true;

  assert.doesNotThrow(() => {
    vm.runInNewContext("globalThis.__jsbToast('新通知', {})", context, { timeout: 100 });
  });
  assert.ok(container.children.length <= MAX_TOASTS);
  assert.ok(!container.children.includes(leaving));
});

test('toast duration 为 0 时立即进入关闭流程', () => {
  const { context } = loadToast();
  vm.runInNewContext("globalThis.__testToast = globalThis.__jsbToast('即时通知', { duration: 0 })", context, { timeout: 100 });
  assert.equal(context.__testToast.__jsbClosed, true);
});
