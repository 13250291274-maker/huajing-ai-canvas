'use strict';

/**
 * TypeScript (allowJs + checkJs) 存量基线门禁脚本。
 *
 * 规则：
 * - 对 tsconfig.check.json 覆盖的全部 JS/MJS 文件执行 `tsc --noEmit --pretty false`；
 * - 存量诊断按 `file -> TSxxxx -> count` 记入 .typecheck-baseline.json；
 * - 任何新增文件必须保持 0 错误；已有文件任一错误码数量不得超过基线；
 * - 存量减少时提示执行 `npm run typecheck:update-baseline` 收紧基线。
 *
 * 用法：
 *   node scripts/typecheck.cjs
 *   node scripts/typecheck.cjs --update-baseline
 *   node scripts/typecheck.cjs --report
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_BASELINE = '.typecheck-baseline.json';
const DEFAULT_CONFIG = 'tsconfig.check.json';

const DIAG_RE = /^(.+?)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/;

function toPosix(filePath, root) {
  const normalized = path.isAbsolute(filePath)
    ? path.relative(root, filePath)
    : filePath;
  return normalized.split(path.sep).join('/').replace(/^\.\//, '');
}

function parseTscOutput(output, root = DEFAULT_ROOT) {
  const counts = {};
  const details = {};
  const unparsed = [];
  let totalErrors = 0;

  for (const rawLine of String(output || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(DIAG_RE);
    if (!match) {
      if (/^error TS\d+:/.test(line)) {
        unparsed.push(line);
      }
      continue;
    }
    const [, rawFile, lineNo, colNo, code, message] = match;
    const rel = toPosix(rawFile, root);
    counts[rel] = counts[rel] || {};
    counts[rel][code] = (counts[rel][code] || 0) + 1;
    details[rel] = details[rel] || {};
    details[rel][code] = details[rel][code] || [];
    details[rel][code].push({
      line: Number(lineNo),
      column: Number(colNo),
      message
    });
    totalErrors += 1;
  }

  const sortedCounts = {};
  for (const file of Object.keys(counts).sort()) {
    const codeMap = {};
    for (const code of Object.keys(counts[file]).sort()) {
      codeMap[code] = counts[file][code];
    }
    sortedCounts[file] = codeMap;
  }

  return { counts: sortedCounts, details, unparsed, totalErrors };
}

function compareCounts(currentCounts, baselineCounts, details = {}) {
  const regressions = [];
  const improvements = [];

  const allFiles = new Set([
    ...Object.keys(currentCounts),
    ...Object.keys(baselineCounts)
  ]);

  for (const file of [...allFiles].sort()) {
    const curCodes = currentCounts[file] || {};
    const baseCodes = baselineCounts[file] || {};
    const allCodes = new Set([...Object.keys(curCodes), ...Object.keys(baseCodes)]);

    for (const code of [...allCodes].sort()) {
      const cur = curCodes[code] || 0;
      const base = baseCodes[code] || 0;
      if (cur > base) {
        regressions.push({
          file,
          code,
          baseline: base,
          actual: cur,
          delta: cur - base,
          samples: (details[file]?.[code] || []).slice(0, 5)
        });
      } else if (cur < base) {
        improvements.push({
          file,
          code,
          baseline: base,
          actual: cur,
          delta: base - cur
        });
      }
    }
  }

  return { regressions, improvements };
}

function runTsc(root = DEFAULT_ROOT, configFile = DEFAULT_CONFIG) {
  const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tscBin)) {
    throw new Error('typescript not installed; run `npm ci` first');
  }
  const result = spawnSync(
    process.execPath,
    [tscBin, '-p', configFile, '--pretty', 'false'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024
    }
  );
  if (result.error) throw result.error;
  return {
    status: result.status,
    output: `${result.stdout || ''}\n${result.stderr || ''}`
  };
}

function main(argv = process.argv.slice(2)) {
  const updateBaseline = argv.includes('--update-baseline');
  const reportOnly = argv.includes('--report');
  const baselinePath = path.join(DEFAULT_ROOT, DEFAULT_BASELINE);

  const { status, output } = runTsc(DEFAULT_ROOT, DEFAULT_CONFIG);
  const { counts, details, unparsed, totalErrors } = parseTscOutput(output, DEFAULT_ROOT);

  if (unparsed.length > 0) {
    for (const err of unparsed) console.error(`typecheck: ${err}`);
    process.exitCode = 1;
    return;
  }

  if (status !== 0 && totalErrors === 0) {
    console.error(`typecheck: tsc exited with code ${status} without structured diagnostics:\n${output}`);
    process.exitCode = 1;
    return;
  }

  if (reportOnly) {
    const byCode = {};
    for (const codeMap of Object.values(counts)) {
      for (const [code, n] of Object.entries(codeMap)) {
        byCode[code] = (byCode[code] || 0) + n;
      }
    }
    console.log(`typecheck-report: ${totalErrors} diagnostics across ${Object.keys(counts).length} files`);
    console.log('by code:', JSON.stringify(byCode, null, 2));
    return;
  }

  if (updateBaseline) {
    const payload = {
      schemaVersion: 1,
      config: DEFAULT_CONFIG,
      note: 'P0 存量类型检查基线：新增文件必须 0 错误，已有文件错误数只允许持平或减少。',
      totalDiagnostics: totalErrors,
      files: counts
    };
    fs.writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`typecheck: baseline updated (${totalErrors} diagnostics across ${Object.keys(counts).length} files)`);
    return;
  }

  if (!fs.existsSync(baselinePath)) {
    throw new Error(`missing ${DEFAULT_BASELINE}; run \`node scripts/typecheck.cjs --update-baseline\``);
  }

  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const { regressions, improvements } = compareCounts(counts, baseline.files || {}, details);

  if (regressions.length > 0) {
    console.error(`typecheck: FAIL — found ${regressions.length} new/increased type diagnostics:`);
    for (const reg of regressions) {
      console.error(`  - ${reg.file} [${reg.code}]: ${reg.actual} > baseline ${reg.baseline} (+${reg.delta})`);
      for (const sample of reg.samples) {
        console.error(`      L${sample.line}:${sample.column} ${sample.message}`);
      }
    }
    process.exitCode = 1;
    return;
  }

  const reducedCount = improvements.reduce((sum, item) => sum + item.delta, 0);
  console.log(`typecheck: PASS (0 new diagnostics; baseline=${baseline.totalDiagnostics ?? 'N/A'}, current=${totalErrors})`);
  if (reducedCount > 0) {
    console.log(`typecheck: tip — ${reducedCount} baseline diagnostics resolved; run \`npm run typecheck:update-baseline\` to tighten.`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`typecheck: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { parseTscOutput, compareCounts };
