const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "canvasHooks.js");
const source = fs.readFileSync(sourcePath, "utf8");

test("desktop runtime injected by the deferred bootstrap still initializes canvas hooks", () => {
  const listeners = new Map();
  const registrations = [];
  let runtimeListenerCount = 0;
  let topbarActions = null;
  const createTopbarActions = () => ({
    nodeType: 1,
    children: [],
    matches() {
      return false;
    },
    querySelector(selector) {
      if (!selector.startsWith("#")) return null;
      return this.children.find((child) => child.id === selector.slice(1)) || null;
    },
    querySelectorAll() {
      return [];
    },
    prepend(element) {
      this.children.unshift(element);
    }
  });
  const sandbox = {
    document: {
      readyState: "loading",
      addEventListener(type, listener) {
        listeners.set(type, listener);
      },
      querySelector() {
        return topbarActions;
      },
      querySelectorAll() {
        return [];
      },
      createElement() {
        return {
          style: {},
          setAttribute() {},
          addEventListener() {}
        };
      }
    },
    window: {
      addEventListener() {}
    },
    __jsbDomScheduler: {
      register(id, callback, options) {
        registrations.push({ id, callback, options });
      }
    },
    Node: { ELEMENT_NODE: 1 },
    console
  };
  sandbox.globalThis = sandbox;

  // This is the browser's real parse order: body classic scripts run before
  // the deferred head module installs the desktop chrome bridge.
  vm.runInNewContext(source, sandbox, { filename: sourcePath });
  assert.equal(registrations.length, 0);

  sandbox.chrome = {
    runtime: {
      onMessage: {
        addListener() {
          runtimeListenerCount += 1;
        }
      }
    },
    storage: {
      local: {},
      onChanged: { addListener() {} }
    },
    downloads: {}
  };
  listeners.get("DOMContentLoaded")?.();

  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].id, "canvasHooks");
  assert.equal(runtimeListenerCount, 1);

  topbarActions = createTopbarActions();
  registrations[0].callback({ roots: [topbarActions] });
  assert.deepEqual(topbarActions.children.map((child) => child.id), ["jsb-prompt-lib", "jsb-tools"]);
});
