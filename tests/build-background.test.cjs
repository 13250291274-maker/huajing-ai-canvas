'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { buildBackgroundCode, checkBackgroundDrift } = require('../scripts/build-background.cjs');

const ROOT = path.join(__dirname, '..');

test('build-background 产物漂移检查在当前仓库通过', async () => {
  const verdict = await checkBackgroundDrift(ROOT);
  assert.equal(verdict.skipped, false);
  assert.equal(verdict.ok, true, verdict.reason);
});

test('build-background 输出带 GENERATED 标头、外部相对导入与 Dexie 供应商块', async () => {
  const code = await buildBackgroundCode(ROOT);
  assert.match(code, /^\/\/ GENERATED - DO NOT EDIT DIRECTLY\./);
  assert.ok(code.includes('import "./sliceBatchPolicy.js";'));
  assert.ok(code.includes('import "./sliceBatchStore.js";'));
  assert.ok(code.includes('from "./workbench/storage/workbenchDb.mjs";'));
  assert.ok(code.includes('var DEXIE_VERSION = "4.4.5";'));
  assert.ok(code.includes('// background-src/storage/database.js'));
});

test('build-background 能准确检测手改产物导致的漂移', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hj-bg-drift-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'background-src'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'renderer', 'canvas'), { recursive: true });
    fs.symlinkSync(
      path.join(ROOT, 'node_modules'),
      path.join(tmpRoot, 'node_modules'),
      'junction'
    );
    fs.writeFileSync(path.join(tmpRoot, 'background-src', 'index.js'), 'import "./mod.js";\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'background-src', 'mod.js'), 'export function ping() { return 42; }\n', 'utf8');

    const expected = await buildBackgroundCode(tmpRoot);
    fs.writeFileSync(path.join(tmpRoot, 'renderer', 'canvas', 'background.js'), expected, 'utf8');

    const clean = await checkBackgroundDrift(tmpRoot);
    assert.equal(clean.ok, true, clean.reason);

    // 模拟在产物上手改一行
    fs.writeFileSync(
      path.join(tmpRoot, 'renderer', 'canvas', 'background.js'),
      `${expected}// hand edit\n`,
      'utf8'
    );
    const drifted = await checkBackgroundDrift(tmpRoot);
    assert.equal(drifted.ok, false);
    assert.match(drifted.reason, /drifted from background-src\//);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
