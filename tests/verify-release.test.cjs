'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const VERIFY_SCRIPT = path.join(ROOT, 'scripts', 'verify-release.cjs');
const VERSION = '2.2.75';

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'huajing-release-verify-'));
  const canvasRoot = path.join(root, 'renderer', 'canvas');
  fs.mkdirSync(canvasRoot, { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });

  writeJson(path.join(root, 'package.json'), { version: VERSION });
  writeJson(path.join(root, 'package-lock.json'), {
    version: VERSION,
    packages: { '': { version: VERSION } }
  });
  writeJson(path.join(canvasRoot, 'manifest.json'), { version: VERSION });
  fs.writeFileSync(path.join(canvasRoot, 'runtime.js'), '/* fixture */\n', 'utf8');
  fs.writeFileSync(path.join(root, 'README_RELEASE_2.2.74.md'), 'Historical release: 2.2.74\n', 'utf8');
  fs.writeFileSync(path.join(canvasRoot, 'HISTORY.md'), 'Historical canvas version: 2.2.74\n', 'utf8');
  writeJson(path.join(canvasRoot, 'BUILD_INFO.json'), {
    version: VERSION,
    files: ['BUILD_INFO.json', 'manifest.json', 'runtime.js']
  });

  return root;
}

function runVerifier(root) {
  return spawnSync(process.execPath, [VERIFY_SCRIPT], {
    cwd: root,
    encoding: 'utf8'
  });
}

function metadataSnapshot(root) {
  return ['package.json', 'package-lock.json', 'renderer/canvas/manifest.json', 'renderer/canvas/BUILD_INFO.json']
    .map((relativePath) => [relativePath, fs.readFileSync(path.join(root, relativePath), 'utf8')]);
}

test('release verifier accepts matching metadata and ignores historical README versions', () => {
  const root = makeFixture();

  const result = runVerifier(root);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /release metadata verified/i);
});

for (const [name, relativePath, edit, expectedMessage] of [
  ['top-level lock version', 'package-lock.json', (value) => { value.version = '2.2.74'; }, /package-lock\.json.*version/i],
  ['lock root package version', 'package-lock.json', (value) => { value.packages[''].version = '2.2.74'; }, /package-lock\.json.*packages\[""\]\.version/i],
  ['canvas manifest version', 'renderer/canvas/manifest.json', (value) => { value.version = '2.2.74'; }, /manifest\.json.*version/i],
  ['canvas build-info version', 'renderer/canvas/BUILD_INFO.json', (value) => { value.version = '2.2.74'; }, /BUILD_INFO\.json.*version/i]
]) {
  test(`release verifier reports a ${name} mismatch without rewriting metadata`, () => {
    const root = makeFixture();
    const filePath = path.join(root, relativePath);
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    edit(value);
    writeJson(filePath, value);
    const before = metadataSnapshot(root);

    const result = runVerifier(root);

    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, expectedMessage);
    assert.deepEqual(metadataSnapshot(root), before);
  });
}

test('release verifier rejects an invalid package version', () => {
  const root = makeFixture();
  writeJson(path.join(root, 'package.json'), { version: '' });

  const result = runVerifier(root);

  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /package\.json.*version/i);
});

test('release verifier rejects build-info files that differ from actual canvas files', () => {
  const root = makeFixture();
  const buildInfoPath = path.join(root, 'renderer', 'canvas', 'BUILD_INFO.json');
  const buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, 'utf8'));
  buildInfo.files = ['BUILD_INFO.json', 'manifest.json'];
  writeJson(buildInfoPath, buildInfo);
  const before = metadataSnapshot(root);

  const result = runVerifier(root);

  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /BUILD_INFO\.json files/i);
  assert.deepEqual(metadataSnapshot(root), before);
});
