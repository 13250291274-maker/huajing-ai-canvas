const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');

async function makeStorage(prefix = 'jsb-storage-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  const file = path.join(dir, 'extension-storage.json');
  const storage = new DesktopStorage(file);
  await storage.ready;
  return { dir, file, storage };
}

function makePersistenceFailure(file) {
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file, { recursive: true });
}

for (const mutation of [
  {
    name: 'set',
    seed: { keep: 'disk' },
    mutate: (area) => area.set({ pending: 'ram-only' }),
    assertUnchanged: async (area) => assert.deepEqual(await area.get(null), { keep: 'disk' })
  },
  {
    name: 'remove',
    seed: { keep: 'disk', pending: 'disk' },
    mutate: (area) => area.remove('pending'),
    assertUnchanged: async (area) => assert.deepEqual(await area.get(null), { keep: 'disk', pending: 'disk' })
  },
  {
    name: 'clear',
    seed: { keep: 'disk', pending: 'disk' },
    mutate: (area) => area.clear(),
    assertUnchanged: async (area) => assert.deepEqual(await area.get(null), { keep: 'disk', pending: 'disk' })
  }
]) {
  test(`storage ${mutation.name} does not update memory or notify when persistence fails`, async () => {
    const { file, storage } = await makeStorage();
    await storage.local.set(mutation.seed);
    const changes = [];
    storage.onChanged.addListener((nextChanges, areaName) => changes.push({ nextChanges, areaName }));
    makePersistenceFailure(file);

    await assert.rejects(() => mutation.mutate(storage.local));

    await mutation.assertUnchanged(storage.local);
    assert.deepEqual(changes, []);
  });
}

test('storage emits only after successful persistence and keeps session persistent', async () => {
  const { file, storage } = await makeStorage();
  await storage.session.set({ initial: true });
  const changes = [];
  storage.onChanged.addListener((nextChanges, areaName) => {
    changes.push({ nextChanges, areaName, persisted: JSON.parse(fs.readFileSync(file, 'utf8')) });
  });

  await storage.session.set({ snapshot: { status: 'ready' } });

  assert.deepEqual(changes, [{
    areaName: 'session',
    nextChanges: { snapshot: { oldValue: undefined, newValue: { status: 'ready' } } },
    persisted: { local: {}, session: { initial: true, snapshot: { status: 'ready' } } }
  }]);

  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  const reloaded = new DesktopStorage(file);
  await reloaded.ready;
  assert.deepEqual(await reloaded.session.get(null), { initial: true, snapshot: { status: 'ready' } });
});

test('storage rejects file-system load errors and preserves the original path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-storage-load-'));
  const file = path.join(dir, 'extension-storage.json');
  fs.mkdirSync(file);
  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  const storage = new DesktopStorage(file);

  await assert.rejects(storage.ready, (error) => {
    assert.equal(error.code, 'EISDIR');
    return true;
  });
  assert.equal(fs.statSync(file).isDirectory(), true);
});

test('storage blocks writes when a corrupt file cannot be quarantined', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-storage-corrupt-locked-'));
  const file = path.join(dir, 'extension-storage.json');
  const corrupted = '{ invalid json';
  fs.writeFileSync(file, corrupted, 'utf8');
  t.mock.method(fsPromises, 'rename', async () => {
    const error = new Error('rename denied');
    error.code = 'EACCES';
    throw error;
  });
  t.mock.method(console, 'error', () => {});

  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  const storage = new DesktopStorage(file);
  await storage.ready;
  assert.deepEqual(await storage.local.get(null), {});

  await assert.rejects(storage.local.set({ replacement: true }), /corrupt|只读|read.only/i);
  assert.equal(fs.readFileSync(file, 'utf8'), corrupted, 'failed quarantine must not overwrite the original corrupt file');
});

test('storage close drains existing writes and rejects new mutations', async (t) => {
  const { file, storage } = await makeStorage();
  let releaseRename;
  let renameStarted;
  const started = new Promise((resolve) => { renameStarted = resolve; });
  const gate = new Promise((resolve) => { releaseRename = resolve; });
  const rename = fsPromises.rename.bind(fsPromises);
  t.mock.method(fsPromises, 'rename', async (...args) => {
    renameStarted();
    await gate;
    return rename(...args);
  });

  const pendingWrite = storage.local.set({ pending: 'saved' });
  await started;
  const closePromise = storage.close();
  await assert.rejects(storage.local.set({ afterClose: 'rejected' }), /closed|closing|shutdown|关闭/i);
  let closeSettled = false;
  closePromise.then(() => { closeSettled = true; });
  await Promise.resolve();
  assert.equal(closeSettled, false, 'close must wait for the already-started write');

  releaseRename();
  await Promise.all([pendingWrite, closePromise]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).local, { pending: 'saved' });
});
