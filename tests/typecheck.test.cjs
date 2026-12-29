'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { parseTscOutput, compareCounts } = require('../scripts/typecheck.cjs');

test('typecheck 能解析 tsc 诊断输出并汇总文件与错误码', () => {
  const sample = [
    "renderer/canvas/workbench/domain/a.mjs(12,5): error TS2339: Property 'foo' does not exist on type '{}'.",
    "renderer/canvas/workbench/domain/a.mjs(20,9): error TS2339: Property 'bar' does not exist on type '{}'.",
    "renderer/canvas/workbench/services/b.mjs(3,1): error TS2304: Cannot find name 'baz'."
  ].join('\n');

  const parsed = parseTscOutput(sample, '/repo');
  assert.equal(parsed.totalErrors, 3);
  assert.equal(parsed.unparsed.length, 0);
  assert.deepEqual(parsed.counts, {
    'renderer/canvas/workbench/domain/a.mjs': { TS2339: 2 },
    'renderer/canvas/workbench/services/b.mjs': { TS2304: 1 }
  });
});

test('typecheck 识别全局配置类错误（无文件路径）', () => {
  const parsed = parseTscOutput('error TS5058: The specified path does not exist.', '/repo');
  assert.equal(parsed.totalErrors, 0);
  assert.equal(parsed.unparsed.length, 1);
});

test('typecheck 基线对比能拦截新增错误并允许存量减少', () => {
  const baseline = {
    'renderer/canvas/workbench/domain/a.mjs': { TS2339: 2 }
  };

  assert.equal(compareCounts(baseline, baseline).regressions.length, 0);

  const improved = compareCounts({}, baseline);
  assert.equal(improved.regressions.length, 0);
  assert.equal(improved.improvements.length, 1);

  const regressed = compareCounts(
    {
      'renderer/canvas/workbench/domain/a.mjs': { TS2339: 3 },
      'renderer/canvas/workbench/domain/newFile.mjs': { TS2345: 1 }
    },
    baseline
  );
  assert.equal(regressed.regressions.length, 2);
  assert.equal(regressed.regressions[0].delta, 1);
  assert.equal(regressed.regressions[1].file, 'renderer/canvas/workbench/domain/newFile.mjs');
});
