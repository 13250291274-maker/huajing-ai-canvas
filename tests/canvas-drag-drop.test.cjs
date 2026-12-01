const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "renderer", "canvas", "canvasHooks.js");

function loadCanvasHooksWithoutChrome() {
  const listeners = new Map();
  const sandbox = {
    document: {
      addEventListener(type, listener, options) {
        listeners.set(type, { listener, options });
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), sandbox, { filename: sourcePath });
  return listeners;
}

test("accepts native file drags before the desktop chrome shim is ready", () => {
  const listeners = loadCanvasHooksWithoutChrome();
  const dragover = listeners.get("dragover");
  assert.ok(dragover, "canvas should register a dragover fallback without chrome APIs");
  assert.equal(dragover.options, true, "fallback must run during capture before React");

  let defaultPrevented = false;
  dragover.listener({
    dataTransfer: { types: ["Files"] },
    preventDefault() { defaultPrevented = true; }
  });
  assert.equal(defaultPrevented, true, "native file dragover must be accepted");
});
