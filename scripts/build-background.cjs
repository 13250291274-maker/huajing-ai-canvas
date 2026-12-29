'use strict';

/**
 * 后台入口构建与产物漂移校验脚本。
 *
 * 构建流程：
 * 1. 使用 esbuild 对 `background-src/index.js` 做完整 ESM 依赖图与绑定校验（禁止缺失导入/导出）；
 * 2. 使用 esbuild 从 `node_modules/dexie` 打包生成隔离的 Dexie 供应商块；
 * 3. 按 `background-src/index.js` 的模块声明顺序拼接自有 ESM 源码模块，将指向 `renderer/canvas/` 的相对导入
 *    改写为外部 `./...` 导入并置顶，保留自有源码的精确格式与标识符命名以兼容存量源码契约测试；
 * 4. 对最终产物执行 esbuild 语法校验，确保输出为合法 ESM。
 *
 * 用法：
 *   node scripts/build-background.cjs          # 重新生成 renderer/canvas/background.js
 *   node scripts/build-background.cjs --check  # 内存中构建并做字节级漂移校验
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const GENERATED_BANNER = [
  '// GENERATED - DO NOT EDIT DIRECTLY.',
  '// Source: background-src/ | Rebuild: npm run build:background'
].join('\n');

function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function createExternalCanvasPlugin(canvasRoot) {
  const resolvedCanvasRoot = path.resolve(canvasRoot);
  const generatedTarget = path.join(resolvedCanvasRoot, 'background.js');

  return {
    name: 'external-renderer-canvas',
    setup(build) {
      build.onResolve({ filter: /^\.\.?\// }, (args) => {
        if (!args.resolveDir) return null;
        const resolved = path.resolve(args.resolveDir, args.path);
        const relToCanvas = path.relative(resolvedCanvasRoot, resolved);
        const isInsideCanvas = relToCanvas && !relToCanvas.startsWith('..') && !path.isAbsolute(relToCanvas);
        if (!isInsideCanvas) return null;
        if (resolved === generatedTarget) return null;
        const posixRel = relToCanvas.split(path.sep).join('/');
        return {
          path: `./${posixRel}`,
          external: true
        };
      });
    }
  };
}

function readEntryModuleOrder(root) {
  const entryPath = path.join(root, 'background-src', 'index.js');
  const text = normalizeLf(fs.readFileSync(entryPath, 'utf8'));
  const modules = [];
  const importRe = /^\s*import\s+["']([^"']+)["'];?\s*$/gm;
  let match;
  while ((match = importRe.exec(text)) !== null) {
    const resolved = path.resolve(path.dirname(entryPath), match[1]);
    modules.push(resolved);
  }
  if (modules.length === 0) {
    throw new Error('background-src/index.js must list ordered module imports');
  }
  return modules;
}

async function bundleDexieVendor(esbuild, root) {
  const built = await esbuild.build({
    stdin: {
      contents: 'import Dexie from "dexie"; export default Dexie;',
      resolveDir: root,
      loader: 'js'
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    write: false,
    absWorkingDir: root
  });

  const code = normalizeLf(built.outputFiles[0].text)
    .replace(/\n\/\/ <stdin>[\s\S]*$/m, '')
    .trimEnd();
  return code;
}

function recordExternalImport(externalImports, fullMatch, posixRel) {
  const namedMatch = fullMatch.match(/^\s*import\s*\{([\s\S]*?)\}\s*from\s*["'][^"']+["'];?\s*$/);
  if (namedMatch) {
    let entry = externalImports.byPath.get(posixRel);
    if (!entry) {
      entry = { kind: 'named', path: posixRel, names: new Set() };
      externalImports.byPath.set(posixRel, entry);
      externalImports.order.push(entry);
    }
    for (const part of namedMatch[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      entry.names.add(part);
    }
    return;
  }
  const sideEffectMatch = fullMatch.match(/^\s*import\s+["'][^"']+["'];?\s*$/);
  if (sideEffectMatch) {
    const key = `side:${posixRel}`;
    if (!externalImports.seenSide.has(key)) {
      externalImports.seenSide.add(key);
      externalImports.order.push({ kind: 'side', path: posixRel });
    }
    return;
  }
  throw new Error(`Unsupported external import syntax for ${posixRel}: ${fullMatch.trim()}`);
}

function formatExternalImports(externalImports) {
  return externalImports.order.map((entry) => {
    if (entry.kind === 'side') return `import "${entry.path}";`;
    return `import { ${[...entry.names].join(', ')} } from "${entry.path}";`;
  });
}

function processSourceModule(filePath, root, canvasRoot, externalImports) {
  const resolvedCanvasRoot = path.resolve(canvasRoot);
  const sourceDir = path.dirname(filePath);
  let text = normalizeLf(fs.readFileSync(filePath, 'utf8'));

  // 1. 提取或剔除顶层 import 语句（支持单行与多行）
  const importStmtRe = /^[ \t]*import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["'];?[ \t]*\n?/gm;
  let usesDexie = false;

  text = text.replace(importStmtRe, (fullMatch, specifier) => {
    if (specifier === 'dexie') {
      usesDexie = true;
      return '';
    }
    if (specifier.startsWith('.')) {
      const resolved = path.resolve(sourceDir, specifier);
      const relToCanvas = path.relative(resolvedCanvasRoot, resolved);
      const isInsideCanvas = relToCanvas && !relToCanvas.startsWith('..') && !path.isAbsolute(relToCanvas);
      if (isInsideCanvas) {
        const posixRel = `./${relToCanvas.split(path.sep).join('/')}`;
        recordExternalImport(externalImports, fullMatch, posixRel);
        return '';
      }
      // background-src 内部模块导入：拼接后同处一作用域，剔除 import 语句
      return '';
    }
    throw new Error(`Unsupported bare import "${specifier}" in ${path.relative(root, filePath)}`);
  });

  // 2. 剔除 export { ... }; 块，并将内联 export 声明还原为顶层声明
  text = text.replace(/^[ \t]*export\s*\{[\s\S]*?\};?[ \t]*\n?/gm, '');
  text = text.replace(/^(export\s+)(async\s+function|function|class|const|let|var)\b/gm, '$2');

  return {
    relPath: path.relative(root, filePath).split(path.sep).join('/'),
    body: text.trim(),
    usesDexie
  };
}

async function buildBackgroundCode(root = DEFAULT_ROOT) {
  const esbuild = require(path.join(root, 'node_modules', 'esbuild'));
  const entryPoint = path.join(root, 'background-src', 'index.js');
  const canvasRoot = path.join(root, 'renderer', 'canvas');

  if (!fs.existsSync(entryPoint)) {
    throw new Error(`missing entry point: ${entryPoint}`);
  }

  // 第一步：通过 esbuild 完整验证所有 ESM 模块导入/导出依赖图合法
  await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    absWorkingDir: root,
    plugins: [createExternalCanvasPlugin(canvasRoot)]
  });

  // 第二步：从 npm dexie 打包供应商块
  const dexieVendorCode = await bundleDexieVendor(esbuild, root);

  // 第三步：按入口顺序拼接自有模块并合并置顶外部导入
  const modulePaths = readEntryModuleOrder(root);
  const externalImports = { byPath: new Map(), seenSide: new Set(), order: [] };
  const processed = modulePaths.map((modPath) =>
    processSourceModule(modPath, root, canvasRoot, externalImports)
  );

  const chunks = [GENERATED_BANNER];
  const externalLines = formatExternalImports(externalImports);
  if (externalLines.length > 0) {
    chunks.push(externalLines.join('\n'));
  }

  let dexieEmitted = false;
  for (const mod of processed) {
    if (mod.usesDexie && !dexieEmitted) {
      chunks.push(dexieVendorCode);
      dexieEmitted = true;
    }
    if (mod.body) {
      chunks.push(`// ${mod.relPath}\n${mod.body}`);
    }
  }

  const assembled = `${chunks.join('\n\n')}\n`;

  // 第四步：语法校验最终产物，防止顶层重复声明或语法错误
  await esbuild.transform(assembled, {
    loader: 'js',
    format: 'esm',
    target: 'es2022'
  });

  return assembled;
}

async function writeBackgroundBundle(root = DEFAULT_ROOT) {
  const code = await buildBackgroundCode(root);
  const outPath = path.join(root, 'renderer', 'canvas', 'background.js');
  fs.writeFileSync(outPath, code, 'utf8');
  return { outPath, bytes: Buffer.byteLength(code, 'utf8'), lines: code.split('\n').length };
}

async function checkBackgroundDrift(root = DEFAULT_ROOT) {
  const entryPoint = path.join(root, 'background-src', 'index.js');
  if (!fs.existsSync(entryPoint)) {
    return { skipped: true, ok: true };
  }
  const outPath = path.join(root, 'renderer', 'canvas', 'background.js');
  if (!fs.existsSync(outPath)) {
    return { skipped: false, ok: false, reason: 'renderer/canvas/background.js is missing' };
  }
  const expected = await buildBackgroundCode(root);
  const actual = normalizeLf(fs.readFileSync(outPath, 'utf8'));
  if (expected === actual) {
    return { skipped: false, ok: true };
  }
  const expLines = expected.split('\n');
  const actLines = actual.split('\n');
  let firstDiffLine = 1;
  const maxLen = Math.max(expLines.length, actLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (expLines[i] !== actLines[i]) {
      firstDiffLine = i + 1;
      break;
    }
  }
  return {
    skipped: false,
    ok: false,
    reason: `renderer/canvas/background.js drifted from background-src/ at line ${firstDiffLine} (expected ${expLines.length} lines, found ${actLines.length} lines); run \`npm run build:background\``
  };
}

async function main(argv = process.argv.slice(2)) {
  const checkOnly = argv.includes('--check');
  if (checkOnly) {
    const verdict = await checkBackgroundDrift(DEFAULT_ROOT);
    if (!verdict.ok) {
      console.error(`build-background: FAIL — ${verdict.reason}`);
      process.exitCode = 1;
      return;
    }
    console.log('build-background: drift check passed (renderer/canvas/background.js matches background-src/)');
    return;
  }

  const info = await writeBackgroundBundle(DEFAULT_ROOT);
  console.log(`build-background: wrote ${path.relative(DEFAULT_ROOT, info.outPath)} (${info.lines} lines, ${info.bytes} bytes)`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`build-background: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { buildBackgroundCode, checkBackgroundDrift, writeBackgroundBundle };
