'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { collectMetrics, compareAgainstBaseline } = require('../scripts/metrics.cjs');

const ROOT = path.join(__dirname, '..');

test('metrics 脚本采集核心架构与资源指标且字段完整', () => {
  const m = collectMetrics(ROOT);

  assert.equal(typeof m.version, 'string');
  assert.ok(m.codebase.handwrittenFiles > 100);
  assert.ok(m.codebase.handwrittenLines > 50000);
  assert.equal(m.codebase.topLargestFiles.length, 10);

  assert.ok(m.artifacts.backgroundLines > 0);
  assert.ok(m.artifacts.prebuiltJsFiles >= 1);
  assert.ok(m.artifacts.prebuiltJsBytes > 0);

  assert.equal(typeof m.domCoupling.mutationObserverCount, 'number');
  assert.equal(typeof m.domCoupling.querySelectorCount, 'number');
  assert.equal(typeof m.domCoupling.reactFlowSelectorCount, 'number');
  assert.equal(typeof m.domCoupling.jsbGlobalCount, 'number');

  assert.ok(m.assets.cssFiles >= 1);
  assert.ok(m.assets.cssBytes > 0);
  assert.ok(m.assets.imageFiles >= 1);
  assert.ok(m.assets.imageBytes > 0);

  assert.equal(m.dataContracts.workbenchDbVersion, 8);
  assert.equal(m.dataContracts.portableBackupFormatVersion, 4);
  assert.ok(m.tests.testFiles >= 180);
});

test('metrics --json CLI 返回可解析的 JSON 快照', () => {
  const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'metrics.cjs'), '--json'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.dataContracts.workbenchDbVersion, 8);
});

test('metrics 基线对比能识别指标劣化并在无劣化时通过', () => {
  const baseline = {
    domCoupling: { mutationObserverCount: 44, reactFlowSelectorCount: 89, jsbGlobalCount: 108 },
    assets: { cssBytes: 500000, imageBytes: 40000000 },
    artifacts: { prebuiltJsBytes: 600000 },
    tests: { testFiles: 190 }
  };

  assert.deepEqual(compareAgainstBaseline(baseline, baseline), []);

  const regressed = {
    domCoupling: { mutationObserverCount: 45, reactFlowSelectorCount: 89, jsbGlobalCount: 108 },
    assets: { cssBytes: 500000, imageBytes: 40000000 },
    artifacts: { prebuiltJsBytes: 600000 },
    tests: { testFiles: 189 }
  };
  const issues = compareAgainstBaseline(regressed, baseline);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /mutationObserverCount/);
  assert.match(issues[1], /testFiles/);
});
