const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const backgroundPath = path.join(__dirname, "..", "renderer", "canvas", "background.js");
const backgroundSource = fs.readFileSync(backgroundPath, "utf8");

function createRouter({ database, trusted = true } = {}) {
  const start = backgroundSource.indexOf("function handleCanvasBackgroundMessage(");
  const end = backgroundSource.indexOf("\nchrome.runtime.onMessage.addListener", start);
  assert.ok(start >= 0 && end > start, "background message router must exist");
  const context = {
    workbenchDbInstance: database || null,
    workbenchBatchProjectCommand: { stale: true },
    workbenchRefinementProjectCommand: { stale: true },
    workbenchRefinementCompositionBridge: { stale: true },
    isTrustedWorkbenchDbReader: (sender) => trusted && sender?.trusted === true
  };
  vm.createContext(context);
  vm.runInContext(`${backgroundSource.slice(start, end)}\nglobalThis.__route = handleCanvasBackgroundMessage;`, context);
  return { context, route: context.__route };
}

test("only a trusted canvas can close the background workbench database", () => {
  let closed = false;
  const database = { async close() { closed = true; } };
  const { route } = createRouter({ database });
  let response;
  const returned = route({ type: "WORKBENCH_DB_CLOSE" }, { trusted: false }, (value) => { response = value; });

  assert.equal(returned, false);
  assert.equal(response.accepted, false);
  assert.equal(closed, false);
});

test("trusted shutdown waits for accepted database work and clears the closed singleton", async () => {
  let finishClose;
  let closeCalls = 0;
  const database = { close() { closeCalls += 1; return new Promise((resolve) => { finishClose = resolve; }); } };
  const { context, route } = createRouter({ database });
  let response;
  const responsePromise = new Promise((resolve) => {
    const returned = route({ type: "WORKBENCH_DB_CLOSE" }, { trusted: true }, (value) => {
      response = value;
      resolve(value);
    });
    assert.equal(returned, true);
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closeCalls, 1);
  assert.equal(response, undefined);
  finishClose();
  const result = await responsePromise;
  assert.equal(result.accepted, true);
  assert.equal(result.closed, true);
  assert.equal(context.workbenchDbInstance, null);
  assert.equal(context.workbenchBatchProjectCommand, null);
  assert.equal(context.workbenchRefinementProjectCommand, null);
  assert.equal(context.workbenchRefinementCompositionBridge, null);
});
