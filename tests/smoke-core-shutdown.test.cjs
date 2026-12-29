const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { cleanupSmoke } = require('../smoke-core-shutdown.cjs');
const smokeCoreSource = fs.readFileSync(path.join(__dirname, '..', 'smoke-core.cjs'), 'utf8');
const { runSmoke } = require('../smoke-core.cjs');

function makeChild({ finish = 'exit', code = 0, delay = 20 } = {}) {
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.killCalled = false;
  child.kill = () => {
    child.killCalled = true;
    setTimeout(() => {
      if (finish === 'error') {
        child.emit('error', new Error('spawn failed'));
        return;
      }
      child.exitCode = code;
      child.emit('exit', code, null);
    }, delay);
    return true;
  };
  return child;
}

function makeSocket() {
  return {
    closed: false,
    close() {
      this.closed = true;
    }
  };
}

function loadRunSmokeWithSpawn(spawn) {
  const childProcess = require('node:child_process');
  const modulePath = require.resolve('../smoke-core.cjs');
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = spawn;
  delete require.cache[modulePath];
  try {
    return require('../smoke-core.cjs').runSmoke;
  } finally {
    childProcess.spawn = originalSpawn;
    delete require.cache[modulePath];
  }
}

test('smoke cleanup waits for child exit before deleting userData', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-smoke-shutdown-'));
  fs.writeFileSync(path.join(userData, 'marker'), 'keep until exit');
  const child = makeChild({ delay: 30 });
  const socket = makeSocket();
  let cleanupFinished = false;

  const cleanup = cleanupSmoke({ child, sockets: new Set([socket]), userData });
  cleanup.then(() => { cleanupFinished = true; });
  await new Promise((resolve) => setTimeout(resolve, 5));

  assert.equal(child.killCalled, true);
  assert.equal(child.exitCode, null, 'the fake child must still be running');
  assert.equal(cleanupFinished, false, 'cleanup must wait for exit instead of returning after kill');
  assert.equal(fs.existsSync(userData), true, 'userData must remain until the child exits');
  await cleanup;

  assert.equal(child.exitCode, 0);
  assert.equal(socket.closed, true);
  assert.equal(fs.existsSync(userData), false);
});

test('smoke cleanup resolves a spawn error and still removes resources', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-smoke-spawn-error-'));
  const child = makeChild({ finish: 'error' });
  const socket = makeSocket();

  await cleanupSmoke({ child, sockets: new Set([socket]), userData });

  assert.equal(socket.closed, true);
  assert.equal(fs.existsSync(userData), false);
});

test('smoke cleanup waits for and tolerates an unexpected nonzero exit', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-smoke-unexpected-exit-'));
  const child = makeChild({ code: 7, delay: 10 });

  await cleanupSmoke({ child, sockets: new Set(), userData });

  assert.equal(child.exitCode, 7);
  assert.equal(fs.existsSync(userData), false);
});

test('smoke-core reads the DevTools port from its isolated profile', () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-smoke-devtools-'));
  try {
    fs.writeFileSync(path.join(userData, 'DevToolsActivePort'), '51337\n/devtools/browser/test\n');
    const { parseDevToolsPortFromLog, readDevToolsPort } = require('../smoke-core.cjs');
    assert.equal(readDevToolsPort(userData), 51337);
    assert.equal(readDevToolsPort(path.join(userData, 'missing')), null);
    assert.equal(parseDevToolsPortFromLog('DevTools listening on ws://127.0.0.1:51730/devtools/browser/abc'), 51730);
    assert.equal(parseDevToolsPortFromLog('no port here'), null);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('smoke-core isolates child TEMP and TMP under userData and cleanup removes them', async () => {
  let childEnv;
  let childArgs;
  let userData;
  let isolatedTemp;
  let tempExistedAtSpawn = false;
  const parentTemp = process.env.TEMP;
  const parentTmp = process.env.TMP;
  const runSmokeWithStubSpawn = loadRunSmokeWithSpawn((...args) => {
    childArgs = args[1];
    childEnv = args[2].env;
    userData = childArgs.find((arg) => arg.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
    isolatedTemp = path.join(userData, 'temp');
    tempExistedAtSpawn = fs.existsSync(isolatedTemp);
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { throw new Error('child should already be unavailable'); };
    child.once = function (event, listener) {
      if (event === 'error') {
        listener(new Error('spawn failed'));
        return this;
      }
      return EventEmitter.prototype.once.call(this, event, listener);
    };
    return child;
  });

  const result = await runSmokeWithStubSpawn(path.join(os.tmpdir(), `jsb-smoke-isolation-${Date.now()}`));

  assert.equal(result, 1);
  assert.equal(childEnv.TEMP, isolatedTemp);
  assert.equal(childEnv.TMP, isolatedTemp);
  assert.equal(tempExistedAtSpawn, true, 'the isolated temp directory must exist before spawn');
  assert.equal(fs.existsSync(userData), false, 'cleanup must remove the temporary userData tree');
  assert.equal(fs.existsSync(isolatedTemp), false, 'cleanup must remove the isolated temp directory');
  assert.equal(process.env.TEMP, parentTemp, 'the parent TEMP must not change');
  assert.equal(process.env.TMP, parentTmp, 'the parent TMP must not change');
});

test('smoke-core handles spawn errors through async cleanup and exitCode', async () => {
  const missingApp = path.join(os.tmpdir(), `jsb-smoke-missing-${Date.now()}`);
  const result = await runSmoke(missingApp);

  assert.equal(result, 1);
  assert.doesNotMatch(smokeCoreSource, /process\.exit\s*\(/);
  assert.match(smokeCoreSource, /process\.exitCode\s*=/);
});
