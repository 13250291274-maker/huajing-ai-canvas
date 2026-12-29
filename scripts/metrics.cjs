'use strict';

/**
 * 画境 AI 画布 4.0 升级工程指标度量脚本。
 *
 * 收集产物去源码化、DOM 外挂耦合度、样式与图片体积、数据契约版本及测试结构快照，
 * 用于发版门禁对比，防止架构指标回退。
 *
 * 用法：
 *   node scripts/metrics.cjs
 *   node scripts/metrics.cjs --json
 *   node scripts/metrics.cjs --write <snapshot.json>
 *   node scripts/metrics.cjs --check-against <baseline.json>
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-preview']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.avif', '.gif']);

function walkFiles(dir, { predicate = () => true, skipDir = (name) => SKIP_DIRS.has(name) } = {}) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  function visit(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!skipDir(entry.name, fullPath)) visit(fullPath);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        results.push(fullPath);
      }
    }
  }
  visit(dir);
  return results.sort();
}

function toPosix(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

function countLines(text) {
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

function countMatches(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const matcher = new RegExp(regex.source, flags);
  let count = 0;
  while (matcher.exec(text) !== null) count += 1;
  return count;
}

function collectMetrics(root = DEFAULT_ROOT) {
  const pkgPath = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const canvasRoot = path.join(root, 'renderer', 'canvas');
  const backgroundSrcRoot = path.join(root, 'background-src');
  const canvasAppRoot = path.join(root, 'canvas-app');
  const srcRoot = path.join(root, 'src');
  const testsRoot = path.join(root, 'tests');
  const assetsRoot = path.join(canvasRoot, 'assets');

  // 1. 手写 JS/MJS 文件（排除 renderer/canvas/assets 预构建产物；若 background.js 已源码生成则改计 background-src/）
  const backgroundPath = path.join(canvasRoot, 'background.js');
  let backgroundLines = 0;
  let backgroundSourceMarkers = 0;
  let backgroundGeneratedHeader = false;
  if (fs.existsSync(backgroundPath)) {
    const bgText = fs.readFileSync(backgroundPath, 'utf8');
    backgroundLines = countLines(bgText);
    backgroundSourceMarkers = countMatches(bgText, /^\/\/ (?:src|node_modules)\/\S+/gm);
    backgroundGeneratedHeader = /^\/\/ GENERATED\b/m.test(bgText.slice(0, 512));
  }

  const handwrittenFiles = [
    ...walkFiles(srcRoot, {
      predicate: (_, name) => name.endsWith('.js') || name.endsWith('.mjs')
    }),
    ...walkFiles(backgroundSrcRoot, {
      predicate: (_, name) => name.endsWith('.js') || name.endsWith('.mjs')
    }),
    ...walkFiles(canvasAppRoot, {
      predicate: (_, name) => name.endsWith('.js') || name.endsWith('.jsx') || name.endsWith('.mjs')
    }),
    ...walkFiles(canvasRoot, {
      skipDir: (name, full) => SKIP_DIRS.has(name) || path.resolve(full) === path.resolve(assetsRoot),
      predicate: (full, name) => {
        if (!(name.endsWith('.js') || name.endsWith('.mjs'))) return false;
        if (backgroundGeneratedHeader && path.resolve(full) === path.resolve(backgroundPath)) return false;
        return true;
      }
    })
  ];

  let totalHandwrittenLines = 0;
  const fileLineEntries = [];
  let mutationObserverCount = 0;
  let querySelectorCount = 0;
  let reactFlowSelectorCount = 0;
  let setIntervalCount = 0;
  let setTimeoutCount = 0;
  const jsbGlobals = new Set();

  for (const filePath of handwrittenFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    const lines = countLines(text);
    const rel = toPosix(root, filePath);
    totalHandwrittenLines += lines;
    fileLineEntries.push({ file: rel, lines });

    mutationObserverCount += countMatches(text, /\bMutationObserver\b/g);
    querySelectorCount += countMatches(text, /\bquerySelector(?:All)?\b/g);
    setIntervalCount += countMatches(text, /\bsetInterval\b/g);
    setTimeoutCount += countMatches(text, /\bsetTimeout\b/g);

    if (rel.startsWith('renderer/canvas/') && !rel.startsWith('renderer/canvas/workbench/')) {
      reactFlowSelectorCount += countMatches(text, /react-flow__/g);
    }

    const globalMatches = text.match(/__jsb[A-Za-z0-9_]+/g);
    if (globalMatches) {
      for (const token of globalMatches) jsbGlobals.add(token);
    }
  }

  fileLineEntries.sort((a, b) => b.lines - a.lines || (a.file < b.file ? -1 : 1));

  // 2. 产物代码度量（区分无源码预构建 assets/*.js 与源码构建生成的 canvas-next.js）
  const allAssetJsFiles = walkFiles(assetsRoot, {
    predicate: (_, name) => name.endsWith('.js')
  });
  const prebuiltJsFiles = [];
  let canvasNextJsBytes = 0;
  for (const f of allAssetJsFiles) {
    const head = fs.readFileSync(f, 'utf8').slice(0, 256);
    if (/^\/\/ GENERATED\b/m.test(head)) {
      canvasNextJsBytes += fs.statSync(f).size;
    } else {
      prebuiltJsFiles.push(f);
    }
  }
  const prebuiltJsBytes = prebuiltJsFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);

  // 3. CSS 与内置图片体积（区分传统手写/遗留 CSS 与源码生成的 canvas-next.css）
  const allCssFiles = walkFiles(canvasRoot, {
    predicate: (_, name) => name.endsWith('.css')
  });
  const cssFiles = [];
  let canvasNextCssBytes = 0;
  for (const f of allCssFiles) {
    const head = fs.readFileSync(f, 'utf8').slice(0, 256);
    if (/^\/\* GENERATED\b/m.test(head)) {
      canvasNextCssBytes += fs.statSync(f).size;
    } else {
      cssFiles.push(f);
    }
  }
  const cssBytes = cssFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);

  const imageFiles = walkFiles(canvasRoot, {
    predicate: (_, name) => IMAGE_EXTS.has(path.extname(name).toLowerCase())
  });
  const imageBytes = imageFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);

  // 4. 数据契约版本
  const workbenchDbPath = path.join(canvasRoot, 'workbench', 'storage', 'workbenchDb.mjs');
  const portableBackupPath = path.join(canvasRoot, 'workbench', 'storage', 'portableBackup.mjs');
  let workbenchDbVersion = null;
  let portableBackupFormatVersion = null;

  if (fs.existsSync(workbenchDbPath)) {
    const dbText = fs.readFileSync(workbenchDbPath, 'utf8');
    const match = dbText.match(/const\s+DATABASE_VERSION\s*=\s*(\d+)/);
    if (match) workbenchDbVersion = Number(match[1]);
  }
  if (fs.existsSync(portableBackupPath)) {
    const backupText = fs.readFileSync(portableBackupPath, 'utf8');
    const match = backupText.match(/const\s+FORMAT_VERSION\s*=\s*(\d+)/);
    if (match) portableBackupFormatVersion = Number(match[1]);
  }

  // 5. 测试结构
  const testFiles = walkFiles(testsRoot, {
    predicate: (_, name) => name.endsWith('.cjs')
  });
  let sourceReadingTests = 0;
  for (const filePath of testFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    if (/readFileSync\([^)]*(?:renderer|src)/.test(text)) {
      sourceReadingTests += 1;
    }
  }

  // 6. 安装包体积（若 dist 目录存在 .exe）
  const distDir = path.join(root, 'dist');
  let installerBytes = null;
  let installerFile = null;
  if (fs.existsSync(distDir)) {
    const exes = fs.readdirSync(distDir)
      .filter((name) => name.endsWith('.exe'))
      .map((name) => {
        const full = path.join(distDir, name);
        const stat = fs.statSync(full);
        return { name, size: stat.size, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    if (exes.length > 0) {
      installerFile = exes[0].name;
      installerBytes = exes[0].size;
    }
  }

  return {
    version: pkg.version,
    nodeVersion: process.version,
    codebase: {
      handwrittenFiles: handwrittenFiles.length,
      handwrittenLines: totalHandwrittenLines,
      topLargestFiles: fileLineEntries.slice(0, 10)
    },
    artifacts: {
      backgroundLines,
      backgroundSourceMarkers,
      backgroundGeneratedHeader,
      prebuiltJsFiles: prebuiltJsFiles.length,
      prebuiltJsBytes,
      canvasNextJsBytes,
      canvasNextCssBytes
    },
    domCoupling: {
      mutationObserverCount,
      querySelectorCount,
      reactFlowSelectorCount,
      jsbGlobalCount: jsbGlobals.size,
      setIntervalCount,
      setTimeoutCount
    },
    assets: {
      cssFiles: cssFiles.length,
      cssBytes,
      imageFiles: imageFiles.length,
      imageBytes,
      installerFile,
      installerBytes
    },
    dataContracts: {
      workbenchDbVersion,
      portableBackupFormatVersion
    },
    tests: {
      testFiles: testFiles.length,
      sourceReadingTests
    }
  };
}

function compareAgainstBaseline(current, baseline) {
  const regressions = [];
  const checks = [
    ['domCoupling.mutationObserverCount', current.domCoupling.mutationObserverCount, baseline.domCoupling?.mutationObserverCount],
    ['domCoupling.reactFlowSelectorCount', current.domCoupling.reactFlowSelectorCount, baseline.domCoupling?.reactFlowSelectorCount],
    ['domCoupling.jsbGlobalCount', current.domCoupling.jsbGlobalCount, baseline.domCoupling?.jsbGlobalCount],
    ['assets.cssBytes', current.assets.cssBytes, baseline.assets?.cssBytes],
    ['assets.imageBytes', current.assets.imageBytes, baseline.assets?.imageBytes],
    ['artifacts.prebuiltJsBytes', current.artifacts.prebuiltJsBytes, baseline.artifacts?.prebuiltJsBytes]
  ];
  for (const [label, actual, limit] of checks) {
    if (typeof limit === 'number' && actual > limit) {
      regressions.push(`${label} regressed: ${actual} > baseline ${limit}`);
    }
  }
  if (typeof baseline.tests?.testFiles === 'number' && current.tests.testFiles < baseline.tests.testFiles) {
    regressions.push(`tests.testFiles decreased: ${current.tests.testFiles} < baseline ${baseline.tests.testFiles}`);
  }
  return regressions;
}

function formatBytes(bytes) {
  if (bytes == null) return 'N/A';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatSummary(m) {
  const lines = [
    `=== 画境 AI 画布 工程指标快照 (v${m.version} | Node ${m.nodeVersion}) ===`,
    `代码规模: ${m.codebase.handwrittenLines} 行 / ${m.codebase.handwrittenFiles} 文件`,
    `无源码产物: background.js=${m.artifacts.backgroundLines} 行 (标记 ${m.artifacts.backgroundSourceMarkers}, 已源码构建=${m.artifacts.backgroundGeneratedHeader}); 预构建主包=${formatBytes(m.artifacts.prebuiltJsBytes)} (${m.artifacts.prebuiltJsFiles} 文件); 源码新内核=${formatBytes(m.artifacts.canvasNextJsBytes || 0)} JS / ${formatBytes(m.artifacts.canvasNextCssBytes || 0)} CSS`,
    `DOM 外挂: MutationObserver=${m.domCoupling.mutationObserverCount}, querySelector=${m.domCoupling.querySelectorCount}, react-flow__=${m.domCoupling.reactFlowSelectorCount}, __jsb*=${m.domCoupling.jsbGlobalCount}`,
    `静态资源: CSS=${formatBytes(m.assets.cssBytes)} (${m.assets.cssFiles} 文件), 图片=${formatBytes(m.assets.imageBytes)} (${m.assets.imageFiles} 文件), 安装包=${m.assets.installerFile ? `${m.assets.installerFile} (${formatBytes(m.assets.installerBytes)})` : '未构建'}`,
    `数据契约: huajing-workbench=v${m.dataContracts.workbenchDbVersion}, portableBackup=v${m.dataContracts.portableBackupFormatVersion}`,
    `测试资产: ${m.tests.testFiles} 文件 (其中读源码文本测试 ${m.tests.sourceReadingTests} 文件)`
  ];
  return lines.join('\n');
}

function main(argv = process.argv.slice(2)) {
  const asJson = argv.includes('--json');
  const writeIdx = argv.indexOf('--write');
  const checkIdx = argv.indexOf('--check-against');

  const snapshot = collectMetrics(DEFAULT_ROOT);

  if (writeIdx !== -1) {
    const outPath = argv[writeIdx + 1];
    if (!outPath) throw new Error('--write requires a file path');
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outPath), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  }

  if (asJson) {
    console.log(JSON.stringify(snapshot, null, 2));
  } else {
    console.log(formatSummary(snapshot));
  }

  if (checkIdx !== -1) {
    const baselinePath = argv[checkIdx + 1];
    if (!baselinePath) throw new Error('--check-against requires a baseline JSON path');
    const baseline = JSON.parse(fs.readFileSync(path.resolve(baselinePath), 'utf8'));
    const regressions = compareAgainstBaseline(snapshot, baseline);
    if (regressions.length > 0) {
      for (const item of regressions) console.error(`metrics: ${item}`);
      process.exitCode = 1;
    } else {
      console.log('metrics: baseline check passed (no regressions)');
    }
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`metrics: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { collectMetrics, compareAgainstBaseline, formatSummary };
