const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "lazyLoader.js");
const source = fs.readFileSync(sourcePath, "utf8");

function loadLazyLoader() {
  const scripts = [];
  const styles = [];
  const listeners = new Map();
  const document = {
    documentElement: { dataset: {} },
    readyState: "loading",
    head: {
      querySelectorAll() { return [...styles]; },
      appendChild(node) {
        if (node.tagName === "SCRIPT") scripts.push(node);
        if (node.tagName === "LINK") styles.push(node);
      }
    },
    createElement(tagName) {
      return {
        tagName: tagName.toUpperCase(),
        remove() {
          const index = scripts.indexOf(this);
          if (index >= 0) scripts.splice(index, 1);
        }
      };
    },
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    dispatchEvent() {}
  };
  const loaderModule = { exports: {} };
  const context = {
    document,
    console: { warn() {} },
    module: loaderModule,
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(source, context, { filename: "lazyLoader.js" });
  return { loader: loaderModule.exports, scripts, listeners, styles };
}

test("concurrent loadGroup calls stay pending until the shared script finishes", async () => {
  const { loader, scripts } = loadLazyLoader();
  const first = loader.loadGroup("batch");
  const second = loader.loadGroup("batch");
  let firstSettled = false;
  let secondSettled = false;
  first.then(() => { firstSettled = true; });
  second.then(() => { secondSettled = true; });

  assert.strictEqual(second, first);
  assert.equal(scripts.length, 1);
  await Promise.resolve();
  assert.equal(firstSettled, false);
  assert.equal(secondSettled, false);

  scripts[0].onload();
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(loader.isLoaded("batch"), true);
});

test("a failed group resolves false for all callers and can be retried", async () => {
  const { loader, scripts } = loadLazyLoader();
  const first = loader.loadGroup("results");
  const second = loader.loadGroup("results");

  assert.strictEqual(second, first);
  assert.equal(scripts.length, 1);
  scripts[0].onerror();

  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(loader.isLoaded("results"), false);

  const retry = loader.loadGroup("results");
  assert.notStrictEqual(retry, first);
  assert.equal(scripts.length, 1);
  scripts[0].onload();
  assert.equal(await retry, true);
  assert.equal(loader.isLoaded("results"), true);
});

test("concurrent ensureAll calls wait for the same preload operation", async () => {
  const { loader, scripts } = loadLazyLoader();
  const first = loader.ensureAll();
  const second = loader.ensureAll();
  let secondSettled = false;
  second.then(() => { secondSettled = true; });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondSettled, false);

  // Complete each injected script, including the second cockpit dependency.
  let completed = 0;
  while (completed < scripts.length || scripts.length < 7) {
    const pending = scripts.slice(completed);
    if (!pending.length) {
      await Promise.resolve();
      continue;
    }
    for (const script of pending) {
      completed += 1;
      script.onload();
    }
    await Promise.resolve();
  }

  assert.equal(await first, true);
  assert.equal(await second, true);
});

test("first toolbar press does not reinsert the loaded theme during a click", async () => {
  const { loader, scripts, listeners, styles } = loadLazyLoader();
  const ready = loader.ensureAll();
  for (let i = 0; i < scripts.length; i++) {
    scripts[i].onload();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(await ready, true);
  const count = styles.length;
  assert.ok(count > 0);
  listeners.get("pointerdown")();
  listeners.get("keydown")();
  assert.equal(styles.length, count);
});
