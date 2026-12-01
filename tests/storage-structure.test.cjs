const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const STRUCTURE_ERROR_CODE = 'JSB_STORAGE_STRUCTURE_INVALID';
const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');

function createFixture(t, serialized) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsb-storage-structure-'));
  const file = path.join(dir, 'extension-storage.json');
  const bytes = Buffer.from(serialized, 'utf8');
  fs.writeFileSync(file, bytes);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file, bytes, entries: fs.readdirSync(dir).sort() };
}

function createStorage(file) {
  const { DesktopStorage } = require(path.join(ROOT, 'src', 'platform', 'storage.js'));
  return new DesktopStorage(file);
}

function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertStructureError(error, file, location) {
  assert.equal(error.code, STRUCTURE_ERROR_CODE);
  assert.equal(error.location, location);
  assert.equal(error.storagePath, file);
  assert.doesNotMatch(String(error), /PRIVATE_VALUE_DO_NOT_LOG/);
}

function assertOriginalFileUnchanged(fixture) {
  const currentBytes = fs.readFileSync(fixture.file);
  assert.deepEqual(currentBytes, fixture.bytes);
  assert.equal(hash(currentBytes), hash(fixture.bytes));
  assert.deepEqual(fs.readdirSync(fixture.dir).sort(), fixture.entries);
}

test('empty storage root normalizes in memory without rewriting the file', async (t) => {
  const fixture = createFixture(t, '{}');
  const storage = createStorage(fixture.file);

  await storage.ready;

  assert.deepEqual(await storage.local.get(null), {});
  assert.deepEqual(await storage.session.get(null), {});
  assertOriginalFileUnchanged(fixture);
});

test('storage areas accept nested arrays, nulls, objects, and primitive values', async (t) => {
  const fixture = createFixture(t, JSON.stringify({
    local: { array: [null, { nested: [1, false] }], empty: null, text: 'value', count: 0 },
    session: { enabled: false, object: { value: null } }
  }));
  const storage = createStorage(fixture.file);

  await storage.ready;

  assert.deepEqual(await storage.local.get(null), {
    array: [null, { nested: [1, false] }], empty: null, text: 'value', count: 0
  });
  assert.deepEqual(await storage.session.get(null), { enabled: false, object: { value: null } });
});

for (const [name, serialized, location] of [
  ['null root', 'null', '$'],
  ['array root', '[]', '$'],
  ['string root', '"root"', '$'],
  ['number root', '7', '$'],
  ['boolean root', 'true', '$'],
  ['non-empty root missing local', '{"session":{},"private":"PRIVATE_VALUE_DO_NOT_LOG"}', '$.local'],
  ['non-empty root missing session', '{"local":{},"private":"PRIVATE_VALUE_DO_NOT_LOG"}', '$.session'],
  ['null local area', '{"local":null,"session":{}}', '$.local'],
  ['array local area', '{"local":[],"session":{}}', '$.local'],
  ['primitive local area', '{"local":"PRIVATE_VALUE_DO_NOT_LOG","session":{}}', '$.local'],
  ['null session area', '{"local":{},"session":null}', '$.session'],
  ['array session area', '{"local":{},"session":[]}', '$.session'],
  ['primitive session area', '{"local":{},"session":7}', '$.session']
]) {
  test(`storage rejects a structurally invalid ${name} without altering source bytes or files`, async (t) => {
    const fixture = createFixture(t, serialized);
    const storage = createStorage(fixture.file);
    const changes = [];
    storage.onChanged.addListener((nextChanges, areaName) => changes.push({ nextChanges, areaName }));

    await assert.rejects(storage.ready, (error) => {
      assertStructureError(error, fixture.file, location);
      return true;
    });
    for (const operation of [
      () => storage.local.get(null),
      () => storage.session.get(null),
      ...[storage.local, storage.session].flatMap((area) => [
        () => area.set({ replacement: true }),
        () => area.remove('existing'),
        () => area.clear()
      ])
    ]) {
      await assert.rejects(operation, (error) => {
        assertStructureError(error, fixture.file, location);
        return true;
      });
    }

    assert.deepEqual(changes, []);
    assertOriginalFileUnchanged(fixture);
  });
}

test('extra root fields survive future storage writes', async (t) => {
  const extraFields = { future: { value: 'keep' }, metadata: [null, 2] };
  const fixture = createFixture(t, JSON.stringify({ local: { keep: true }, session: {}, ...extraFields }));
  const storage = createStorage(fixture.file);

  await storage.ready;
  await storage.session.set({ saved: true });

  assert.deepEqual(JSON.parse(fs.readFileSync(fixture.file, 'utf8')), {
    local: { keep: true }, session: { saved: true }, ...extraFields
  });
});

test('startup stops with the fixed recovery message for storage structure errors', () => {
  const startupFailureHandler = mainSource.match(/  \}\)\.catch\(\(error\) => \{([\s\S]*?)\n  \}\);\n  app\.on\('window-all-closed'/)?.[1];

  assert.ok(startupFailureHandler, 'main must define a startup failure handler');
  const structureErrorHandler = startupFailureHandler.match(/if \(error\?\.code === 'JSB_STORAGE_STRUCTURE_INVALID'\) \{([\s\S]*?)\n    \} else \{/)?.[1];

  assert.ok(structureErrorHandler, 'main must handle storage structure errors separately');
  assert.match(startupFailureHandler, new RegExp(STRUCTURE_ERROR_CODE));
  assert.match(structureErrorHandler, /本地设置或队列文件格式异常，已停止本次启动以保留原文件。请关闭程序，按恢复说明选择已验证备份。/);
  assert.match(structureErrorHandler, /error\.code[\s\S]*error\.category[\s\S]*error\.location[\s\S]*error\.storagePath/);
  assert.doesNotMatch(structureErrorHandler, /console\.error\([^\n]*error\s*\)/);
});

test('shutdown does not log a storage structure error object again', () => {
  assert.match(mainSource, /storage\?\.close\(\)\.catch\(\(error\) => \{\s*if \(error\?\.code === 'JSB_STORAGE_STRUCTURE_INVALID'\) return;\s*console\.error\('Storage shutdown failed:', error\);/);
});
