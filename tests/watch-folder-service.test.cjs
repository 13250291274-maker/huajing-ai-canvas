const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  assertSafeWatchDirectory,
  createWatchFolderService,
  detectImageMimeFromHeader,
  shouldIgnoreFileName
} = require('../src/platform/watchFolderService');

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/q0cAAAAASUVORK5CYII=',
  'base64'
);
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 0x11)]);
const FAKE_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4, 0), Buffer.from('WEBP'), Buffer.alloc(8, 0x22)]);

test('detectImageMimeFromHeader and shouldIgnoreFileName enforce image magic headers and ignore temp names', () => {
  assert.equal(detectImageMimeFromHeader(ONE_PIXEL_PNG), 'image/png');
  assert.equal(detectImageMimeFromHeader(FAKE_JPEG), 'image/jpeg');
  assert.equal(detectImageMimeFromHeader(FAKE_WEBP), 'image/webp');
  assert.equal(detectImageMimeFromHeader(Buffer.from('MZ00000000000000')), null);

  assert.equal(shouldIgnoreFileName('.hidden.png'), true);
  assert.equal(shouldIgnoreFileName('~temp.png'), true);
  assert.equal(shouldIgnoreFileName('export.png.tmp'), true);
  assert.equal(shouldIgnoreFileName('download.crdownload'), true);
  assert.equal(shouldIgnoreFileName('render.png'), false);
});

test('assertSafeWatchDirectory rejects UNC paths, forbidden roots, and relative paths', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jsb-watch-safe-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  const downloadsDir = path.join(dataDir, 'downloads');
  const okDir = path.join(root, 'dropzone');
  await fs.mkdir(downloadsDir, { recursive: true });
  await fs.mkdir(okDir, { recursive: true });

  await assert.rejects(() => assertSafeWatchDirectory('\\\\server\\share\\drop'), /UNC/);
  await assert.rejects(() => assertSafeWatchDirectory('relative/path'), /UNC|本地绝对路径/);
  await assert.rejects(() => assertSafeWatchDirectory(downloadsDir, { forbiddenRoots: [dataDir] }), /禁止监听/);
  await assert.rejects(() => assertSafeWatchDirectory(dataDir, { forbiddenRoots: [downloadsDir] }), /禁止监听/);

  const resolved = await assertSafeWatchDirectory(okDir, { forbiddenRoots: [dataDir] });
  assert.equal(path.resolve(resolved), path.resolve(await fs.realpath(okDir)));
});

test('watchFolderService waits for write stability, validates headers, ignores temp files, and deduplicates SHA-256', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jsb-watch-svc-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const readyEvents = [];
  const svc = createWatchFolderService({
    stableWaitMs: 60,
    pollIntervalMs: 0,
    getForbiddenRoots: () => [],
    onFileReady: async (payload) => {
      readyEvents.push(payload);
    }
  });
  t.after(() => svc.shutdown());

  // Seed one pre-existing image that should NOT be auto-imported when includeExisting=false
  const existingPath = path.join(root, 'existing.png');
  await fs.writeFile(existingPath, ONE_PIXEL_PNG);

  await svc.setConfig({ enabled: true, directory: root, includeExisting: false });
  await svc.scanDirectoryOnce();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(readyEvents.length, 0);

  // Drop ignored temp file and non-image file
  await fs.writeFile(path.join(root, 'inprogress.png.tmp'), ONE_PIXEL_PNG);
  await fs.writeFile(path.join(root, 'fake.png'), Buffer.from('not-an-image-at-all-1234'));

  // Drop valid PNG and duplicate PNG with another filename
  await fs.writeFile(path.join(root, 'photo-1.png'), ONE_PIXEL_PNG);
  await fs.writeFile(path.join(root, 'photo-1-dup.png'), ONE_PIXEL_PNG);

  await svc.scanDirectoryOnce();
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(readyEvents.length, 1);
  assert.equal(readyEvents[0].mimeType, 'image/png');
  assert.match(readyEvents[0].fileName, /^photo-1/);

  // Drop valid JPEG -> should import
  await fs.writeFile(path.join(root, 'photo-2.jpg'), FAKE_JPEG);
  await svc.scanDirectoryOnce();
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(readyEvents.length, 2);
  assert.equal(readyEvents[1].mimeType, 'image/jpeg');
  assert.equal(readyEvents[1].fileName, 'photo-2.jpg');
});
