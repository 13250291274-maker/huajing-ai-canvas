const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const { DesktopAlarms } = require(path.join(ROOT, 'src', 'platform', 'alarms.js'));

function makeAlarmFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-alarms-'));
  return path.join(dir, 'alarms.json');
}

function waitFor(predicate, timeoutMs = 500) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for alarm callback'));
      setTimeout(check, 5);
    };
    check();
  });
}

async function withWriteFailure(action) {
  const originalWriteFile = fsPromises.writeFile;
  fsPromises.writeFile = async () => {
    const error = new Error('simulated alarm persistence failure');
    error.code = 'EIO';
    throw error;
  };
  try {
    return await action();
  } finally {
    fsPromises.writeFile = originalWriteFile;
  }
}

async function withDeferredWrites(action) {
  const originalWriteFile = fsPromises.writeFile;
  const writes = [];
  fsPromises.writeFile = (filePath, data, encoding) => new Promise((resolve, reject) => {
    writes.push({
      filePath,
      data,
      encoding,
      resolve: () => { originalWriteFile(filePath, data, encoding).then(resolve, reject); },
      reject
    });
  });
  try {
    return await action(writes);
  } finally {
    fsPromises.writeFile = originalWriteFile;
  }
}

test('restore rejects directory read errors without quarantining the original path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-alarms-eisdir-'));
  const file = path.join(dir, 'alarms.json');
  fs.mkdirSync(file);
  const alarms = new DesktopAlarms(file, () => {});

  await assert.rejects(() => alarms.restore(), (error) => error?.code === 'EISDIR');
  assert.equal(fs.statSync(file).isDirectory(), true);
  assert.deepEqual(fs.readdirSync(dir), ['alarms.json']);
});

test('restore quarantines malformed JSON and starts with an empty alarm set', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-alarms-corrupt-'));
  const file = path.join(dir, 'alarms.json');
  fs.writeFileSync(file, 'not-json', 'utf8');
  const alarms = new DesktopAlarms(file, () => {});

  await alarms.restore();

  assert.equal(alarms.alarms.size, 0);
  assert.ok(fs.readdirSync(dir).some((name) => name.startsWith('alarms.json.corrupt-')));
});

test('an infinite period is treated as a one-shot alarm when the timer fires', async () => {
  const file = makeAlarmFile();
  const fired = [];
  const alarms = new DesktopAlarms(file, (alarm) => fired.push(alarm));

  try {
    await alarms.call('create', 'infinite-period', { when: Date.now(), periodInMinutes: Infinity });
    await waitFor(() => fired.length === 1);
    await alarms.writeQueue;

    assert.deepEqual(fired[0], {
      name: 'infinite-period',
      scheduledTime: fired[0].scheduledTime,
      periodInMinutes: undefined
    });
    assert.equal(alarms.alarms.has('infinite-period'), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
  } finally {
    await alarms.call('clear', 'infinite-period').catch(() => {});
  }
});

test('a periodic alarm keeps scheduling after its event callback throws', async () => {
  const file = makeAlarmFile();
  let fired = 0;
  const eventError = new Error('alarm listener failed');
  const logged = [];
  const uncaught = [];
  const originalError = console.error;
  const onUncaught = (error) => uncaught.push(error);
  console.error = (...args) => logged.push(args);
  process.setUncaughtExceptionCaptureCallback(onUncaught);
  // Resolve on the second tick. Polling a 6 ms timer can wake after a third tick under load.
  let secondTick;
  let timeout;
  const resumed = new Promise((resolve, reject) => {
    secondTick = resolve;
    timeout = setTimeout(() => reject(new Error('Periodic alarm did not resume')), 2000);
  });
  const alarms = new DesktopAlarms(file, () => {
    fired += 1;
    if (fired === 1) throw eventError;
    secondTick();
  });

  try {
    await Promise.all([alarms.call('create', 'periodic', { when: Date.now(), periodInMinutes: 0.0001 }), resumed]);
    assert.equal(fired, 2);
    assert.deepEqual(uncaught, []);
    assert.ok(logged.some(([message, error]) => message === 'JSB alarm event failed:' && error === eventError));
  } finally {
    clearTimeout(timeout);
    console.error = originalError;
    process.setUncaughtExceptionCaptureCallback(null);
    await alarms.call('clear', 'periodic').catch(() => {});
  }
});

test('a one-shot alarm is removed even when its event callback throws', async () => {
  const file = makeAlarmFile();
  const eventError = new Error('one-shot listener failed');
  const logged = [];
  const uncaught = [];
  const originalError = console.error;
  const onUncaught = (error) => uncaught.push(error);
  console.error = (...args) => logged.push(args);
  process.setUncaughtExceptionCaptureCallback(onUncaught);
  const alarms = new DesktopAlarms(file, () => {
    throw eventError;
  });

  try {
    await alarms.call('create', 'one-shot', { when: Date.now() });
    await waitFor(() => !alarms.alarms.has('one-shot'));
    assert.deepEqual(uncaught, []);
    assert.ok(logged.some(([message, error]) => message === 'JSB alarm event failed:' && error === eventError));
  } finally {
    console.error = originalError;
    process.setUncaughtExceptionCaptureCallback(null);
    await alarms.call('clear', 'one-shot').catch(() => {});
  }
});

test('create rolls back its in-memory alarm and timer when persistence fails', async () => {
  const file = makeAlarmFile();
  const alarms = new DesktopAlarms(file, () => {});
  const when = Date.now() + 60_000;
  await alarms.call('create', 'existing', { when });
  const persistedBefore = fs.readFileSync(file, 'utf8');
  const existingTimer = alarms.timers.get('existing');

  try {
    await assert.rejects(
      withWriteFailure(() => alarms.call('create', 'new', { when })),
      /simulated alarm persistence failure/
    );
    assert.equal(alarms.alarms.has('new'), false);
    assert.equal(alarms.timers.has('new'), false);
    assert.equal(alarms.timers.get('existing'), existingTimer);
    assert.equal(fs.readFileSync(file, 'utf8'), persistedBefore);
  } finally {
    for (const timer of alarms.timers.values()) clearTimeout(timer);
  }
});

test('clear restores its in-memory alarm and timer when persistence fails', async () => {
  const file = makeAlarmFile();
  const alarms = new DesktopAlarms(file, () => {});
  const when = Date.now() + 60_000;
  await alarms.call('create', 'existing', { when });
  const persistedBefore = fs.readFileSync(file, 'utf8');

  try {
    await assert.rejects(
      withWriteFailure(() => alarms.call('clear', 'existing')),
      /simulated alarm persistence failure/
    );
    assert.equal(alarms.alarms.get('existing')?.when, when);
    assert.ok(alarms.timers.get('existing'));
    assert.equal(fs.readFileSync(file, 'utf8'), persistedBefore);
  } finally {
    for (const timer of alarms.timers.values()) clearTimeout(timer);
  }
});

test('overlapping same-name clear and create keep memory aligned after the first write rejects', async () => {
  const file = makeAlarmFile();
  const alarms = new DesktopAlarms(file, () => {});
  const initialWhen = Date.now() + 60_000;
  const nextWhen = initialWhen + 60_000;
  await alarms.call('create', 'same-name', { when: initialWhen });

  try {
    await withDeferredWrites(async (writes) => {
      const clearPromise = alarms.call('clear', 'same-name');
      const createPromise = alarms.call('create', 'same-name', { when: nextWhen });
      await waitFor(() => writes.length === 1);

      const firstError = new Error('first alarm write failed');
      firstError.code = 'EIO';
      writes[0].reject(firstError);
      await assert.rejects(clearPromise, /first alarm write failed/);
      await waitFor(() => writes.length === 2);
      writes[1].resolve();
      await createPromise;
    });

    const persisted = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(persisted, [{ name: 'same-name', when: nextWhen, periodMs: 0 }]);
    assert.equal(alarms.alarms.get('same-name')?.when, nextWhen);
    assert.ok(alarms.timers.get('same-name'));
  } finally {
    for (const timer of alarms.timers.values()) clearTimeout(timer);
  }
});

test('timer callback queued during a failed API write keeps memory aligned with disk', async () => {
  const file = makeAlarmFile();
  const alarms = new DesktopAlarms(file, () => {});
  const timerWhen = Date.now() + 60_000;
  await alarms.call('create', 'timer-alarm', { when: timerWhen });
  const scheduledTimer = alarms.timers.get('timer-alarm');
  alarms.alarms.get('timer-alarm').when = Date.now() - 1;

  try {
    await withDeferredWrites(async (writes) => {
      const createPromise = alarms.call('create', 'api-alarm', { when: Date.now() + 60_000 });
      await waitFor(() => writes.length === 1);

      scheduledTimer._onTimeout();
      const firstError = new Error('API alarm write failed');
      firstError.code = 'EIO';
      writes[0].reject(firstError);
      await assert.rejects(createPromise, /API alarm write failed/);
      await waitFor(() => writes.length === 2);
      writes[1].resolve();
      await alarms.writeQueue;
    });

    const persisted = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(persisted, []);
    assert.equal(alarms.alarms.size, 0);
    assert.equal(alarms.timers.size, 0);
  } finally {
    clearTimeout(scheduledTimer);
    for (const timer of alarms.timers.values()) clearTimeout(timer);
  }
});

test('timer persistence keeps a later API mutation queued until its write settles', async () => {
  const file = makeAlarmFile();
  const alarms = new DesktopAlarms(file, () => {});
  const timerWhen = Date.now() + 60_000;
  await alarms.call('create', 'timer-alarm', { when: timerWhen });
  const scheduledTimer = alarms.timers.get('timer-alarm');
  alarms.alarms.get('timer-alarm').when = Date.now() - 1;
  fs.writeFileSync(file, JSON.stringify([...alarms.alarms.values()]), 'utf8');

  try {
    await withDeferredWrites(async (writes) => {
      scheduledTimer._onTimeout();
      await waitFor(() => writes.length === 1);
      const createPromise = alarms.call('create', 'api-alarm', { when: Date.now() + 60_000 });
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(alarms.alarms.has('api-alarm'), false);

      writes[0].resolve();
      await waitFor(() => writes.length === 2);
      writes[1].resolve();
      await createPromise;
    });

    assert.equal(alarms.alarms.get('api-alarm')?.name, 'api-alarm');
    assert.equal(alarms.alarms.has('timer-alarm'), false);
  } finally {
    clearTimeout(scheduledTimer);
    for (const timer of alarms.timers.values()) clearTimeout(timer);
  }
});
