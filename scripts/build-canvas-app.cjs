'use strict';

/**
 * 新画布内核（canvas-app/）构建与产物漂移校验脚本（P4 / 4.0.0-beta.2）。
 *
 * 将 `canvas-app/src/main.jsx` 打包至 `renderer/canvas/assets/canvas-next.js`
 * 及 `renderer/canvas/assets/canvas-next.css`，并支持字节级漂移校验。
 *
 * 用法：
 *   node scripts/build-canvas-app.cjs          # 构建输出 canvas-next.js & canvas-next.css
 *   node scripts/build-canvas-app.cjs --check  # 内存中构建并校验零漂移
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const GENERATED_JS_BANNER = [
  '// GENERATED - DO NOT EDIT DIRECTLY.',
  '// Source: canvas-app/src/ | Rebuild: npm run build:canvas-app'
].join('\n');
const GENERATED_CSS_BANNER = [
  '/* GENERATED - DO NOT EDIT DIRECTLY.',
  ' * Source: canvas-app/src/ | Rebuild: npm run build:canvas-app */'
].join('\n');

function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

async function buildCanvasAppArtifacts(root = DEFAULT_ROOT) {
  const esbuild = require(path.join(root, 'node_modules', 'esbuild'));
  const entryPoint = path.join(root, 'canvas-app', 'src', 'main.jsx');
  const outJs = path.join(root, 'renderer', 'canvas', 'assets', 'canvas-next.js');
  const outCss = path.join(root, 'renderer', 'canvas', 'assets', 'canvas-next.css');

  if (!fs.existsSync(entryPoint)) {
    throw new Error(`missing entry point: ${entryPoint}`);
  }

  const result = await esbuild.build({
    entryPoints: [entryPoint],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    jsx: 'automatic',
    minify: true,
    outfile: outJs,
    write: false,
    absWorkingDir: root,
    define: {
      'process.env.NODE_ENV': '"production"'
    },
    banner: {
      js: GENERATED_JS_BANNER,
      css: GENERATED_CSS_BANNER
    }
  });

  const files = new Map();
  for (const outFile of result.outputFiles || []) {
    files.set(path.resolve(outFile.path), normalizeLf(outFile.text));
  }

  return {
    jsPath: outJs,
    cssPath: outCss,
    jsCode: files.get(path.resolve(outJs)) || '',
    cssCode: files.get(path.resolve(outCss)) || ''
  };
}

async function writeCanvasAppBundle(root = DEFAULT_ROOT) {
  const artifacts = await buildCanvasAppArtifacts(root);
  fs.mkdirSync(path.dirname(artifacts.jsPath), { recursive: true });
  fs.writeFileSync(artifacts.jsPath, artifacts.jsCode, 'utf8');
  if (artifacts.cssCode) {
    fs.writeFileSync(artifacts.cssPath, artifacts.cssCode, 'utf8');
  }
  return {
    jsPath: artifacts.jsPath,
    cssPath: artifacts.cssPath,
    jsBytes: Buffer.byteLength(artifacts.jsCode, 'utf8'),
    cssBytes: Buffer.byteLength(artifacts.cssCode, 'utf8')
  };
}

async function checkCanvasAppDrift(root = DEFAULT_ROOT) {
  const entryPoint = path.join(root, 'canvas-app', 'src', 'main.jsx');
  if (!fs.existsSync(entryPoint)) {
    return { skipped: true, ok: true };
  }
  const artifacts = await buildCanvasAppArtifacts(root);
  for (const [label, filePath, expected] of [
    ['renderer/canvas/assets/canvas-next.js', artifacts.jsPath, artifacts.jsCode],
    ['renderer/canvas/assets/canvas-next.css', artifacts.cssPath, artifacts.cssCode]
  ]) {
    if (!expected) continue;
    if (!fs.existsSync(filePath)) {
      return { skipped: false, ok: false, reason: `${label} is missing; run \`npm run build:canvas-app\`` };
    }
    const actual = normalizeLf(fs.readFileSync(filePath, 'utf8'));
    if (actual !== expected) {
      return {
        skipped: false,
        ok: false,
        reason: `${label} drifted from canvas-app/src/; run \`npm run build:canvas-app\``
      };
    }
  }
  return { skipped: false, ok: true };
}

async function main(argv = process.argv.slice(2)) {
  const checkOnly = argv.includes('--check');
  if (checkOnly) {
    const verdict = await checkCanvasAppDrift(DEFAULT_ROOT);
    if (!verdict.ok) {
      console.error(`build-canvas-app: FAIL — ${verdict.reason}`);
      process.exitCode = 1;
      return;
    }
    console.log('build-canvas-app: drift check passed (canvas-next matches canvas-app/src/)');
    return;
  }

  const info = await writeCanvasAppBundle(DEFAULT_ROOT);
  console.log(
    `build-canvas-app: wrote canvas-next.js (${(info.jsBytes / 1024).toFixed(1)} KB) & canvas-next.css (${(info.cssBytes / 1024).toFixed(1)} KB)`
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`build-canvas-app: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { buildCanvasAppArtifacts, writeCanvasAppBundle, checkCanvasAppDrift };
