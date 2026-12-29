'use strict';

/**
 * ESLint 存量基线门禁脚本。
 *
 * 规则：
 * - 第一阶段仅开启核心高危规则，已有存量问题记入 .eslint-baseline.json；
 * - 任何文件在任一规则上的违规数超过基线（或新增文件出现违规），立即失败并打印明细；
 * - 若存量问题减少，提示执行 `npm run lint:update-baseline` 收紧基线。
 *
 * 用法：
 *   node scripts/lint-check.cjs
 *   node scripts/lint-check.cjs --update-baseline
 *   node scripts/lint-check.cjs --report
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_BASELINE = '.eslint-baseline.json';

function toPosix(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function summarizeResults(eslintResults, root) {
  const counts = {};
  const details = {};
  let totalErrors = 0;

  for (const fileResult of eslintResults) {
    const rel = toPosix(root, fileResult.filePath);
    for (const msg of fileResult.messages || []) {
      if (msg.severity !== 2 && !msg.fatal) continue;
      const ruleId = msg.ruleId || (msg.fatal ? 'parse-error' : 'unknown');
      counts[rel] = counts[rel] || {};
      counts[rel][ruleId] = (counts[rel][ruleId] || 0) + 1;
      details[rel] = details[rel] || {};
      details[rel][ruleId] = details[rel][ruleId] || [];
      details[rel][ruleId].push({
        line: msg.line || 0,
        column: msg.column || 0,
        message: msg.message
      });
      totalErrors += 1;
    }
  }

  const sortedCounts = {};
  for (const file of Object.keys(counts).sort()) {
    const ruleMap = {};
    for (const ruleId of Object.keys(counts[file]).sort()) {
      ruleMap[ruleId] = counts[file][ruleId];
    }
    sortedCounts[file] = ruleMap;
  }

  return { counts: sortedCounts, details, totalErrors };
}

function compareCounts(currentCounts, baselineCounts, details = {}) {
  const regressions = [];
  const improvements = [];

  const allFiles = new Set([
    ...Object.keys(currentCounts),
    ...Object.keys(baselineCounts)
  ]);

  for (const file of [...allFiles].sort()) {
    const curRules = currentCounts[file] || {};
    const baseRules = baselineCounts[file] || {};
    const allRules = new Set([...Object.keys(curRules), ...Object.keys(baseRules)]);

    for (const ruleId of [...allRules].sort()) {
      const cur = curRules[ruleId] || 0;
      const base = baseRules[ruleId] || 0;
      if (cur > base) {
        regressions.push({
          file,
          ruleId,
          baseline: base,
          actual: cur,
          delta: cur - base,
          samples: (details[file]?.[ruleId] || []).slice(0, 5)
        });
      } else if (cur < base) {
        improvements.push({
          file,
          ruleId,
          baseline: base,
          actual: cur,
          delta: base - cur
        });
      }
    }
  }

  return { regressions, improvements };
}

function runEslintJson(root = DEFAULT_ROOT) {
  const eslintBin = path.join(root, 'node_modules', 'eslint', 'bin', 'eslint.js');
  if (!fs.existsSync(eslintBin)) {
    throw new Error('eslint not installed; run `npm ci` first');
  }
  const result = spawnSync(
    process.execPath,
    [eslintBin, '.', '--format', 'json', '--no-error-on-unmatched-pattern'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`eslint exited with code ${result.status}: ${result.stderr || result.stdout}`);
  }
  const stdout = String(result.stdout || '').trim();
  if (!stdout) {
    throw new Error(`eslint produced empty output: ${result.stderr}`);
  }
  return JSON.parse(stdout);
}

function main(argv = process.argv.slice(2)) {
  const updateBaseline = argv.includes('--update-baseline');
  const reportOnly = argv.includes('--report');
  const baselinePath = path.join(DEFAULT_ROOT, DEFAULT_BASELINE);

  const rawResults = runEslintJson(DEFAULT_ROOT);
  const { counts, details, totalErrors } = summarizeResults(rawResults, DEFAULT_ROOT);

  if (reportOnly) {
    const byRule = {};
    for (const ruleMap of Object.values(counts)) {
      for (const [rule, n] of Object.entries(ruleMap)) {
        byRule[rule] = (byRule[rule] || 0) + n;
      }
    }
    console.log(`lint-report: ${totalErrors} issues across ${Object.keys(counts).length} files`);
    console.log('by rule:', JSON.stringify(byRule, null, 2));
    for (const [file, ruleMap] of Object.entries(counts)) {
      console.log(`  ${file}: ${JSON.stringify(ruleMap)}`);
    }
    return;
  }

  if (updateBaseline) {
    const payload = {
      schemaVersion: 1,
      note: 'P0 存量基线：只允许持平或减少，禁止新增违规。',
      totalIssues: totalErrors,
      files: counts
    };
    fs.writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`lint-check: baseline updated (${totalErrors} issues across ${Object.keys(counts).length} files)`);
    return;
  }

  if (!fs.existsSync(baselinePath)) {
    throw new Error(`missing ${DEFAULT_BASELINE}; run \`node scripts/lint-check.cjs --update-baseline\``);
  }

  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const { regressions, improvements } = compareCounts(counts, baseline.files || {}, details);

  if (regressions.length > 0) {
    console.error(`lint-check: FAIL — found ${regressions.length} new/increased lint rule violations:`);
    for (const reg of regressions) {
      console.error(`  - ${reg.file} [${reg.ruleId}]: ${reg.actual} > baseline ${reg.baseline} (+${reg.delta})`);
      for (const sample of reg.samples) {
        console.error(`      L${sample.line}:${sample.column} ${sample.message}`);
      }
    }
    process.exitCode = 1;
    return;
  }

  const reducedCount = improvements.reduce((sum, item) => sum + item.delta, 0);
  console.log(`lint-check: PASS (0 new issues; baseline=${baseline.totalIssues ?? 'N/A'}, current=${totalErrors})`);
  if (reducedCount > 0) {
    console.log(`lint-check: tip — ${reducedCount} baseline issues resolved; run \`npm run lint:update-baseline\` to tighten.`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`lint-check: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { summarizeResults, compareCounts };
