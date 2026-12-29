'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { summarizeResults, compareCounts } = require('../scripts/lint-check.cjs');

test('lint-check 能汇总错误数并忽略非 error 级别的警告', () => {
  const summary = summarizeResults([
    {
      filePath: '/repo/src/a.js',
      messages: [
        { severity: 2, ruleId: 'no-undef', line: 10, column: 5, message: "'foo' is not defined" },
        { severity: 1, ruleId: 'no-unused-vars', line: 12, column: 1, message: 'warn only' },
        { severity: 2, ruleId: 'no-undef', line: 15, column: 2, message: "'bar' is not defined" }
      ]
    },
    {
      filePath: '/repo/src/b.js',
      messages: [
        { severity: 2, fatal: true, ruleId: null, line: 1, column: 1, message: 'Parsing error' }
      ]
    }
  ], '/repo');

  assert.equal(summary.totalErrors, 3);
  assert.deepEqual(summary.counts, {
    'src/a.js': { 'no-undef': 2 },
    'src/b.js': { 'parse-error': 1 }
  });
});

test('lint-check 基线对比能拦截新增违规并识别存量减少', () => {
  const baseline = {
    'src/a.js': { 'no-unused-vars': 2 },
    'src/b.js': { 'no-undef': 1 }
  };

  // 与基线一致 -> 通过
  const same = compareCounts(baseline, baseline);
  assert.equal(same.regressions.length, 0);
  assert.equal(same.improvements.length, 0);

  // 存量减少 -> 通过并提示可收紧
  const improved = compareCounts({ 'src/a.js': { 'no-unused-vars': 1 } }, baseline);
  assert.equal(improved.regressions.length, 0);
  assert.equal(improved.improvements.length, 2);

  // 已有文件违规增加 + 新增文件违规 -> 拦截
  const regressed = compareCounts(
    {
      'src/a.js': { 'no-unused-vars': 3 },
      'src/b.js': { 'no-undef': 1 },
      'src/c.js': { 'no-undef': 1 }
    },
    baseline,
    {
      'src/c.js': { 'no-undef': [{ line: 4, column: 3, message: "'x' is not defined" }] }
    }
  );
  assert.equal(regressed.regressions.length, 2);
  assert.equal(regressed.regressions[0].file, 'src/a.js');
  assert.equal(regressed.regressions[0].delta, 1);
  assert.equal(regressed.regressions[1].file, 'src/c.js');
  assert.equal(regressed.regressions[1].samples.length, 1);
});
