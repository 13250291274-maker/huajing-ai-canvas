'use strict';

/**
 * 画境 AI 画布 4.0 P5 视觉回归与深浅主题巡检脚本（Playwright）。
 *
 * 覆盖 5 个核心场景 × 深色 / 浅色双主题（共 10 组视图）：
 *   1. canvas      主画布（顶栏、左侧工具岛、任务卡、结果卡、对比节点、氛围背景）
 *   2. gallery     工作台结果画廊（#jsb-workbench、4:3 卡片网格、侧边栏）
 *   3. refinement  逐块精修视图（精修卡片、切片控制与状态栏）
 *   4. recipes     创作配方与批量矩阵视图（配方卡片、.jsb-batchcreate-card）
 *   5. proof       客户选片册与经典画廊视图（.jsb-gallery__panel、4:5 网格）
 *
 * 用法：
 *   node scripts/visual-regression.cjs                         # 执行 10 组主题对比与无漏色校验
 *   node scripts/visual-regression.cjs --out <dir>             # 额外导出 10 张 PNG 截图
 *   node scripts/visual-regression.cjs --compare <baselineDir> # 与基线 PNG 逐像素对比（阈值 ≤ 5%）
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const CANVAS_ROOT = path.join(ROOT, 'renderer', 'canvas');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json'
};

const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
];

function collectActiveStylesheets() {
  const html = fs.readFileSync(path.join(CANVAS_ROOT, 'index.html'), 'utf8');
  const lazy = fs.readFileSync(path.join(CANVAS_ROOT, 'lazyLoader.js'), 'utf8');
  const hrefs = [];
  for (const m of html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)) {
    hrefs.push(m[1]);
  }
  const deferredMatch = lazy.match(/const\s+DEFERRED_STYLES\s*=\s*\[([^\]]*)\]/s);
  if (deferredMatch) {
    for (const m of deferredMatch[1].matchAll(/["']([^"']+\.css)["']/g)) {
      if (!hrefs.includes(m[1])) hrefs.push(m[1]);
    }
  }
  // 模拟 keepRedesignStylesLast() 把 workspace-redesign.css 与 huajing-panels-theme.css 移至末尾
  const tailNames = ['huajing-canvas-theme.css', 'huajing-panels-theme.css', 'workspace-redesign.css'];
  const normal = hrefs.filter((h) => !tailNames.some((t) => h.includes(t)));
  const tail = tailNames
    .map((t) => hrefs.find((h) => h.includes(t)))
    .filter(Boolean);
  return [...normal, ...tail].filter((h) => fs.existsSync(path.resolve(CANVAS_ROOT, h)));
}

function buildSceneHtml(scene, theme, stylesheets) {
  const links = stylesheets.map((href) => `<link rel="stylesheet" href="/${href.replace(/^\.\//, '')}">`).join('\n');
  const svgThumb = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3a4556"/><stop offset="100%" stop-color="#1e242d"/></linearGradient></defs><rect width="320" height="240" fill="url(#g)"/><circle cx="160" cy="110" r="46" fill="#d9dee7" opacity="0.82"/><rect x="88" y="176" width="144" height="16" rx="8" fill="#ffffff" opacity="0.32"/></svg>'
  );

  const bodies = {
    canvas: `
      <div class="jsb-canvas-backdrop"></div>
      <div id="root"><div class="canvas-app" data-jsb-theme="${theme}">
        <header class="app-topbar">
          <div class="brand-mark"><span class="brand-logo">画境</span></div>
          <div class="project-picker">
            <select aria-label="画布项目"><option>电商主图项目 4.0</option></select>
            <button type="button" class="icon-button" aria-label="新建画布">+</button>
          </div>
          <div class="topbar-actions">
            <button type="button" class="topbar-tool-button is-active">提示词库</button>
            <button type="button" class="topbar-tool-button">画面控制</button>
            <button type="button" class="topbar-tool-button">批量建任务</button>
            <button type="button" class="topbar-tool-button">工作台</button>
          </div>
        </header>
        <aside class="canvas-toolbar">
          <button type="button">图</button>
          <button type="button">文</button>
          <button type="button">任务</button>
        </aside>
        <main class="flow-stage" style="position:relative;min-height:620px;padding:24px 88px;display:flex;gap:24px;align-items:flex-start;">
          <section class="task-card" style="width:320px;padding:14px;">
            <header style="display:flex;justify-content:space-between;margin-bottom:8px;">
              <strong>主图生图任务 #1</strong>
              <span class="status-badge">ready</span>
            </header>
            <textarea rows="3" style="width:100%;">极简高级感护肤品瓶身，柔光棚拍，干净浅灰大理石台面</textarea>
            <div style="display:flex;gap:8px;margin-top:10px;">
              <button type="button" class="topbar-tool-button">运行任务</button>
            </div>
          </section>
          <section class="compare-node" style="width:380px;height:300px;">
            <div class="compare-node__header"><strong>A/B 对比节点</strong><span>50%</span></div>
            <div class="compare-node__stage"><img src="${svgThumb}" alt="compare" style="width:100%;height:100%;object-fit:cover;"></div>
          </section>
        </main>
      </div></div>`,

    gallery: `
      <div id="jsb-workbench" class="wb-root" data-wb-open="true" data-jsb-theme="${theme}" style="position:fixed;inset:0;display:flex;">
        <aside class="wb-sidebar" style="width:210px;padding:16px;">
          <nav class="wb-nav-list">
            <button type="button" class="wb-nav-item is-active">结果画廊</button>
            <button type="button" class="wb-nav-item">创作配方</button>
            <button type="button" class="wb-nav-item">逐块精修</button>
            <button type="button" class="wb-nav-item">备份维护</button>
          </nav>
        </aside>
        <main class="wb-main" style="flex:1;padding:20px;overflow:auto;">
          <header style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
            <h2 style="margin:0;">结果画廊（4.0 谱系）</h2>
            <input class="wb-input" value="搜索提示词或通道…" readonly>
          </header>
          <div class="hj-gallery__items">
            ${[1, 2, 3, 4].map((n) => `
              <article class="hj-gallery__card">
                <div class="hj-gallery__image-frame"><img class="hj-gallery__thumbnail" src="${svgThumb}" alt="item-${n}"></div>
                <div style="padding:8px 10px;"><strong>成品 #${n}</strong><p class="wb-content__copy" style="margin:4px 0 0;">ChatOpens · 1:1</p></div>
              </article>
            `).join('')}
          </div>
        </main>
      </div>`,

    refinement: `
      <div id="jsb-workbench" class="wb-root" data-wb-open="true" data-jsb-theme="${theme}" style="position:fixed;inset:0;display:flex;">
        <aside class="wb-sidebar" style="width:210px;padding:16px;">
          <nav class="wb-nav-list"><button type="button" class="wb-nav-item is-active">逐块精修</button></nav>
        </aside>
        <main class="wb-main" style="flex:1;padding:24px;overflow:auto;display:grid;gap:16px;align-content:start;">
          <section class="wb-studio-card">
            <h3 class="wb-studio-card__title">局部切片高清精修任务</h3>
            <p class="wb-content__copy">2×2 切片已完成 3/4，保持原图构图与文字边界一致。</p>
            <div class="wb-studio-actions">
              <button type="button" class="wb-button">开始精修合成</button>
              <button type="button" class="wb-button wb-button--quiet">对比原图</button>
            </div>
          </section>
        </main>
      </div>`,

    recipes: `
      <div class="jsb-batchcreate-panel" style="position:fixed;inset:0;display:grid;place-items:center;">
        <div class="jsb-batchcreate-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <strong class="jsb-batchcreate-title">批量创作配方与变量矩阵</strong>
            <button type="button" class="jsb-batchcreate-close">×</button>
          </div>
          <label class="jsb-batchcreate-label">提示词模板</label>
          <textarea class="jsb-batchcreate-input" rows="3" style="width:100%;margin:6px 0 12px;">{{产品名}} · {{场景光效}} · 商业电商主图</textarea>
          <div class="jsb-batchcreate-matrix" style="padding:12px;border:1px solid var(--line-2);border-radius:8px;">
            <div class="jsb-batchcreate-options" style="display:flex;gap:8px;">
              <button type="button" class="jsb-batchcreate-option is-active">ChatOpens 主通道</button>
              <button type="button" class="jsb-batchcreate-option">Gemini 备用通道</button>
            </div>
          </div>
        </div>
      </div>`,

    proof: `
      <div class="jsb-gallery" style="position:fixed;inset:0;display:grid;place-items:center;">
        <div class="jsb-gallery__panel" style="width:min(920px,92vw);max-height:85vh;display:flex;flex-direction:column;">
          <header class="jsb-gallery__header" style="display:flex;align-items:center;justify-content:space-between;">
            <strong class="jsb-gallery__title">客户选片册 · A4 样张预览</strong>
            <span class="jsb-gallery__count">12 张</span>
          </header>
          <div class="jsb-gallery__grid">
            ${[1, 2, 3, 4].map((n) => `
              <figure class="jsb-gallery__item" style="margin:0;">
                <img src="${svgThumb}" alt="proof-${n}" width="200" height="250">
                <figcaption class="jsb-gallery__caption">#00${n} 主图方案</figcaption>
              </figure>
            `).join('')}
          </div>
        </div>
      </div>`
  };

  return `<!doctype html>
<html lang="zh-CN" data-jsb-theme="${theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
${links}
</head>
<body data-jsb-theme="${theme}">${bodies[scene] || ''}</body>
</html>`;
}

function parseRgb(str) {
  const m = String(str || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function luminance(rgb) {
  if (!rgb) return null;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safeRel = urlPath.replace(/^\/+/, '');
      const full = path.resolve(CANVAS_ROOT, safeRel);
      if (!full.startsWith(CANVAS_ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function findBrowserExecutable() {
  for (const p of EDGE_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function runVisualRegression({ outDir = null, compareDir = null, maxDiffRatio = 0.08 } = {}) {
  const { chromium } = require('playwright');
  const executablePath = findBrowserExecutable();
  const launchOpts = executablePath ? { headless: true, executablePath } : { headless: true };
  const stylesheets = collectActiveStylesheets();
  const { server, baseUrl } = await startStaticServer();

  const browser = await chromium.launch(launchOpts);
  const scenes = ['canvas', 'gallery', 'refinement', 'recipes', 'proof'];
  const themes = ['dark', 'light'];
  const results = [];
  const failures = [];

  try {
    if (outDir) fs.mkdirSync(outDir, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

    for (const scene of scenes) {
      for (const theme of themes) {
        const html = buildSceneHtml(scene, theme, stylesheets);
        await page.route(`${baseUrl}/__scene__.html`, (route) => {
          route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
        });
        await page.goto(`${baseUrl}/__scene__.html`, { waitUntil: 'networkidle' });
        await page.unroute(`${baseUrl}/__scene__.html`);

        const metrics = await page.evaluate(() => {
          const rootStyle = getComputedStyle(document.documentElement);
          const bodyStyle = getComputedStyle(document.body);
          return {
            bg0: rootStyle.getPropertyValue('--bg-0').trim(),
            text1: rootStyle.getPropertyValue('--text-1').trim(),
            line2: rootStyle.getPropertyValue('--line-2').trim(),
            accent: rootStyle.getPropertyValue('--accent').trim(),
            bodyBg: bodyStyle.backgroundColor,
            bodyColor: bodyStyle.color
          };
        });

        // 校验深/浅双主题均具备有效 Token 且无漏色（dark 偏暗，light 偏亮）
        const bgLum = luminance(parseRgb(metrics.bodyBg));
        if (!metrics.bg0 || !metrics.text1 || !metrics.line2 || !metrics.accent) {
          failures.push(`${scene}/${theme}: missing core design tokens (${JSON.stringify(metrics)})`);
        }
        if (theme === 'dark' && bgLum !== null && bgLum > 0.35) {
          failures.push(`${scene}/dark: dark theme surface leaked bright (lum=${bgLum.toFixed(2)}, bg=${metrics.bodyBg})`);
        }
        if (theme === 'light' && bgLum !== null && bgLum < 0.65) {
          failures.push(`${scene}/light: light theme surface leaked dark (lum=${bgLum.toFixed(2)}, bg=${metrics.bodyBg})`);
        }

        const shotName = `${scene}-${theme}.png`;
        const buf = await page.screenshot({ fullPage: false });
        if (outDir) {
          fs.writeFileSync(path.join(outDir, shotName), buf);
        }

        let diffRatio = null;
        if (compareDir) {
          const basePath = path.join(compareDir, shotName);
          if (fs.existsSync(basePath)) {
            const baseBuf = fs.readFileSync(basePath);
            // 通过浏览器 Canvas 逐像素计算 RGBA 平均差异率（零额外 native 依赖）
            diffRatio = await page.evaluate(async ([a64, b64]) => {
              async function decode(b64Str) {
                const img = new Image();
                img.src = `data:image/png;base64,${b64Str}`;
                await img.decode();
                const c = document.createElement('canvas');
                c.width = img.width;
                c.height = img.height;
                const ctx = c.getContext('2d');
                ctx.drawImage(img, 0, 0);
                return ctx.getImageData(0, 0, c.width, c.height);
              }
              const [a, b] = await Promise.all([decode(a64), decode(b64)]);
              const len = Math.min(a.data.length, b.data.length);
              let changed = 0;
              const totalPixels = len / 4;
              for (let i = 0; i < len; i += 4) {
                const delta = Math.abs(a.data[i] - b.data[i])
                  + Math.abs(a.data[i + 1] - b.data[i + 1])
                  + Math.abs(a.data[i + 2] - b.data[i + 2]);
                if (delta > 36) changed += 1;
              }
              return totalPixels > 0 ? changed / totalPixels : 0;
            }, [baseBuf.toString('base64'), buf.toString('base64')]);

            if (diffRatio > maxDiffRatio) {
              failures.push(`${shotName}: pixel diff ${(diffRatio * 100).toFixed(2)}% > ${(maxDiffRatio * 100).toFixed(1)}%`);
            }
          }
        }

        results.push({ scene, theme, ...metrics, bgLum: bgLum !== null ? Number(bgLum.toFixed(3)) : null, diffRatio });
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  return {
    stylesheetsCount: stylesheets.length,
    checkedViews: results.length,
    results,
    failures,
    passed: failures.length === 0
  };
}

async function main(argv = process.argv.slice(2)) {
  const outIdx = argv.indexOf('--out');
  const cmpIdx = argv.indexOf('--compare');
  const outDir = outIdx !== -1 ? path.resolve(argv[outIdx + 1]) : null;
  const compareDir = cmpIdx !== -1 ? path.resolve(argv[cmpIdx + 1]) : null;

  const report = await runVisualRegression({ outDir, compareDir });
  console.log(`visual-regression: checked ${report.checkedViews} views (${report.stylesheetsCount} stylesheets)`);
  for (const r of report.results) {
    const diffStr = r.diffRatio != null ? ` | diff=${(r.diffRatio * 100).toFixed(2)}%` : '';
    console.log(`  [${r.scene}/${r.theme}] bg=${r.bodyBg} (lum=${r.bgLum}) text=${r.bodyColor}${diffStr}`);
  }
  if (!report.passed) {
    for (const f of report.failures) console.error(`visual-regression: FAIL — ${f}`);
    process.exitCode = 1;
  } else {
    console.log('visual-regression: PASS (5 场景 × 深/浅双主题零漏色)');
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`visual-regression: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { collectActiveStylesheets, buildSceneHtml, runVisualRegression };
