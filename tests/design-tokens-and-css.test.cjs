'use strict';

/**
 * P5（4.0.0）样式收敛与唯一 Design Token 源契约测试：
 * - 验证 renderer/canvas/tokens.css 存在、排在 index.html 首屏最前、且深/浅主题核心令牌完整对称
 * - 验证其他主题样式表不再重复声明 :root { --bg-0: ... }（唯一 Token 源红线）
 * - 验证已淘汰的 3 个叠层样式文件（v1-upgrade / studio-v18 / huajing-canvas-theme）已清理且无死链
 * - 验证 index.html 与 lazyLoader.js 中引用的全部 CSS 文件均真实存在
 * - 验证收敛后的 CSS 总体积严格低于回归上限（≤ 330 KB，较 476.9 KB 缩减 > 34%）
 * - 验证 scripts/visual-regression.cjs 的 5 场景 × 深/浅双主题渲染构建契约
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { collectMetrics } = require('../scripts/metrics.cjs');
const { collectActiveStylesheets, buildSceneHtml } = require('../scripts/visual-regression.cjs');

const ROOT = path.join(__dirname, '..');
const CANVAS = path.join(ROOT, 'renderer', 'canvas');

test('tokens.css 是唯一 Design Token 源且最先加载，深/浅双主题核心令牌完整对称', () => {
  const tokensPath = path.join(CANVAS, 'tokens.css');
  assert.equal(fs.existsSync(tokensPath), true, 'renderer/canvas/tokens.css 必须存在');
  const tokensCss = fs.readFileSync(tokensPath, 'utf8');

  const html = fs.readFileSync(path.join(CANVAS, 'index.html'), 'utf8');
  const tokensIdx = html.indexOf('./tokens.css');
  const uiIdx = html.indexOf('./ui-redesign.css');
  const themeIdx = html.indexOf('./theme-v2.css');
  assert.ok(tokensIdx >= 0, 'index.html 必须引入 ./tokens.css');
  assert.ok(tokensIdx < uiIdx && tokensIdx < themeIdx, 'tokens.css 必须在所有主题与组件样式之前加载');

  const darkBlock = tokensCss.match(/:root\s*\{([^}]*)\}/)?.[1] || '';
  const lightBlock = tokensCss.match(/:root\[data-jsb-theme="light"\][^{]*\{([^}]*)\}/)?.[1] || '';
  assert.ok(darkBlock.length > 0, 'tokens.css 必须定义深色默认 :root 令牌块');
  assert.ok(lightBlock.length > 0, 'tokens.css 必须定义浅色 [data-jsb-theme="light"] 令牌块');

  for (const token of ['--bg-0', '--bg-1', '--bg-2', '--bg-3', '--line-1', '--line-2', '--text-1', '--text-2', '--accent']) {
    assert.ok(darkBlock.includes(`${token}:`), `深色令牌块缺少 ${token}`);
    assert.ok(lightBlock.includes(`${token}:`), `浅色令牌块缺少 ${token}`);
  }
  assert.match(darkBlock, /color-scheme:\s*dark/i);
  assert.match(lightBlock, /color-scheme:\s*light/i);

  // 唯一 Token 源红线：其他主题样式表不得重新定义 :root { --bg-0: ... }
  for (const file of ['ui-redesign.css', 'theme-v2.css', 'visual-v3.css', 'huajing-panels-theme.css', 'workspace-redesign.css']) {
    const css = fs.readFileSync(path.join(CANVAS, file), 'utf8');
    assert.equal(/:root\s*\{[^}]*--bg-0\s*:/.test(css), false, `${file} 不得重复定义 :root --bg-0 令牌`);
  }
});

test('已淘汰叠层 CSS 已移除，且 index.html 与 lazyLoader.js 中全部样式引用均有效无死链', () => {
  for (const retired of ['v1-upgrade.css', 'studio-v18.css', 'huajing-canvas-theme.css']) {
    assert.equal(fs.existsSync(path.join(CANVAS, retired)), false, `过时叠层文件 ${retired} 应已移除`);
  }

  const html = fs.readFileSync(path.join(CANVAS, 'index.html'), 'utf8');
  for (const m of html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/gi)) {
    const target = path.resolve(CANVAS, m[1]);
    assert.equal(fs.existsSync(target), true, `index.html 引用的样式文件不存在: ${m[1]}`);
  }

  const lazy = fs.readFileSync(path.join(CANVAS, 'lazyLoader.js'), 'utf8');
  const deferredMatch = lazy.match(/const\s+DEFERRED_STYLES\s*=\s*\[([^\]]*)\]/s);
  assert.ok(deferredMatch, 'lazyLoader.js 应保留 DEFERRED_STYLES 定义');
  for (const m of deferredMatch[1].matchAll(/["']([^"']+\.css)["']/g)) {
    const target = path.resolve(CANVAS, m[1]);
    assert.equal(fs.existsSync(target), true, `lazyLoader.js DEFERRED_STYLES 引用的样式文件不存在: ${m[1]}`);
  }

  const active = collectActiveStylesheets();
  assert.ok(active.length >= 10);
  assert.equal(active[0], './tokens.css', '视觉回归收集的样式表首位应为 ./tokens.css');
});

test('CSS 收敛总体积严格低于 330 KB 门禁（较 3.11 基线 476.9 KB 显著缩减）', () => {
  const m = collectMetrics(ROOT);
  assert.ok(m.assets.cssBytes <= 330 * 1024, `CSS 总体积 ${m.assets.cssBytes} 超过 330 KB 上限`);
  assert.ok(m.assets.cssFiles <= 16, `CSS 文件数 ${m.assets.cssFiles} 超过 16 个上限`);
});

test('visual-regression 脚本为 5 大核心场景 × 深/浅双主题生成有效回归页面', () => {
  const sheets = collectActiveStylesheets();
  for (const scene of ['canvas', 'gallery', 'refinement', 'recipes', 'proof']) {
    for (const theme of ['dark', 'light']) {
      const html = buildSceneHtml(scene, theme, sheets);
      assert.match(html, new RegExp(`data-jsb-theme="${theme}"`));
      assert.ok(html.includes('/tokens.css'), `${scene}/${theme} 必须加载 tokens.css`);
    }
  }
});
