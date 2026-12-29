'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const test = require('node:test');

const {
  BUNDLE_FORMAT,
  buildZipBuffer,
  configureLocalCrashReporter,
  createDiagnosticBundleSink,
  sanitizeDiagnosticValue
} = require('../src/platform/diagnosticBundleSink');

function parseZipEntries(buffer) {
  const entries = new Map();
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const compression = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compData = buffer.subarray(dataStart, dataStart + compSize);
    const raw = compression === 8 ? zlib.inflateRawSync(compData) : compData;
    entries.set(name, raw.toString('utf8'));
    offset = dataStart + compSize;
  }
  return entries;
}

test('configureLocalCrashReporter 严格禁用联网上传并将崩溃转储限制在便携目录内', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hj-crash-'));
  try {
    const crashesDir = path.join(tmpDir, 'crashes');
    const setPaths = [];
    const startedOptions = [];
    const result = configureLocalCrashReporter({
      app: { setPath: (k, v) => setPaths.push([k, v]) },
      crashReporter: { start: (opts) => startedOptions.push(opts) },
      crashesDirectory: crashesDir
    });

    assert.equal(result.configured, true);
    assert.equal(result.uploadToServer, false);
    assert.equal(fs.existsSync(crashesDir), true);
    assert.deepEqual(setPaths, [['crashDumps', crashesDir]]);
    assert.equal(startedOptions.length, 1);
    assert.equal(startedOptions[0].uploadToServer, false);
    assert.equal(startedOptions[0].submitURL, '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sanitizeDiagnosticValue 彻底剥离 Cookie、Token、密钥与图片 DataURL', () => {
  const cleaned = sanitizeDiagnosticValue({
    stage: 'submit',
    cookie: 'SID=secret-cookie',
    authorization: 'Bearer abc123',
    apiKey: 'sk-never-leak',
    nested: {
      previewDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
      imageBase64: 'AAAA',
      inlineUrl: 'data:image/webp;base64,UklGRh4AAABXRUJQ'
    }
  });

  assert.equal(cleaned.stage, 'submit');
  assert.equal(cleaned.cookie, '[redacted]');
  assert.equal(cleaned.authorization, '[redacted]');
  assert.equal(cleaned.apiKey, '[redacted]');
  assert.equal(cleaned.nested.previewDataUrl, '[redacted]');
  assert.equal(cleaned.nested.imageBase64, '[redacted]');
  assert.match(cleaned.nested.inlineUrl, /^\[redacted-data-url:/);
});

test('createDiagnosticBundleSink 生成合法可解压的脱敏本地 ZIP 诊断包', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hj-diag-'));
  try {
    const crashesDir = path.join(tmpDir, 'crashes');
    fs.mkdirSync(crashesDir, { recursive: true });
    fs.writeFileSync(path.join(crashesDir, 'sample-crash.dmp'), Buffer.from('MDMP-placeholder'));

    const outZip = path.join(tmpDir, 'out', 'diag.zip');
    const sink = createDiagnosticBundleSink({
      app: { getVersion: () => '3.13.0', getName: () => '画境 AI 画布', isPackaged: true },
      getCrashesDirectory: () => crashesDir,
      getUpdaterStatus: () => ({ channel: 'stable', status: 'not-available', token: 'SHOULD_REDACT' })
    });

    const result = await sink.exportBundle({
      targetPath: outZip,
      diagnostics: [{ msg: 'ok', cookie: 'secret' }],
      returnTrace: [{ stage: 'canvas-ack', durationMs: 42 }],
      failures: [{ reason: 'network_error', token: 'xyz' }],
      queueSnapshot: { waiting: 0, running: 1 }
    });

    assert.equal(result.exported, true);
    assert.equal(result.canceled, false);
    assert.equal(result.crashDumpCount, 1);
    assert.ok(fs.existsSync(outZip));

    const entries = parseZipEntries(fs.readFileSync(outZip));
    assert.ok(entries.has('README.txt'));
    assert.ok(entries.has('manifest.json'));
    assert.ok(entries.has('diagnostics/general.json'));
    assert.ok(entries.has('diagnostics/failures.json'));

    const manifest = JSON.parse(entries.get('manifest.json'));
    assert.equal(manifest.format, BUNDLE_FORMAT);
    assert.equal(manifest.uploadPolicy, 'local-only-never-auto-uploaded');
    assert.equal(manifest.updaterStatus.token, '[redacted]');
    assert.equal(manifest.crashDumps[0].name, 'sample-crash.dmp');

    const general = JSON.parse(entries.get('diagnostics/general.json'));
    assert.equal(general[0].cookie, '[redacted]');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildZipBuffer 拒绝路径穿越条目', () => {
  assert.throws(() => buildZipBuffer([{ name: '../evil.txt', content: 'x' }]), /Invalid zip entry path/);
});
