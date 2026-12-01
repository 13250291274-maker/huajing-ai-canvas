const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

/** 用 vm 加载一个 classic script 策略模块，返回它挂到 globalThis 上的 API。 */
function loadPolicy(relativePath, globalName) {
  const filePath = path.join(ROOT, 'renderer', 'canvas', relativePath);
  const context = { module: { exports: {} }, console, URL, JSON, Math, Number, String, Array, Object, Set, Map };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(filePath, 'utf8'), context, { filename: filePath });
  return context[globalName] || context.module.exports;
}

test('policyUtils 暴露共享工具，且能同时被多个策略模块复用', () => {
  const utils = loadPolicy('policyUtils.js', '__jsbPolicyUtils');
  assert.ok(utils, 'policyUtils 必须安装全局工具层');
  for (const name of ['compactText', 'isTaskKey', 'statusGroup', 'sanitizeFilename', 'sanitizeFilenameText', 'clampNumber', 'positiveNumber']) {
    assert.equal(typeof utils[name], 'function', `缺少共享工具 ${name}`);
  }

  assert.equal(utils.compactText('  a   b '), 'a b');
  assert.equal(utils.isTaskKey('["p","t"]'), true);
  assert.equal(utils.isTaskKey('p:t'), false);
  assert.equal(utils.isTaskKey(''), false);
  assert.equal(utils.statusGroup('generating'), 'running');
  assert.equal(utils.statusGroup('waiting_page'), 'queued');
  assert.equal(utils.statusGroup('unknown'), null);
  // 文件名清洗必须同时过滤路径分隔符与 Windows 保留字符
  assert.equal(utils.sanitizeFilename('a/b:c*?'), 'a_b_c__');
  assert.equal(utils.sanitizeFilename('   '), '未命名');
});

test('statusGroup 的三处历史实现已统一为共享工具层', () => {
  const statusFocusSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'statusFocus.js'), 'utf8');
  const minimapSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'minimapStatus.js'), 'utf8');
  // 两份文件都不应再各自维护一份 statusGroup 实现
  assert.ok(!/function statusGroup\(/.test(statusFocusSource), 'statusFocus 应复用共享 statusGroup');
  assert.ok(!/function statusGroup\(/.test(minimapSource), 'minimapStatus 应复用共享 statusGroup');
});

test('共享工具层先于依赖它的脚本加载', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'index.html'), 'utf8');
  const indexUtils = html.indexOf('./policyUtils.js');
  const indexFeatures = html.indexOf('./featuresPolicy.js');
  assert.ok(indexUtils >= 0, 'index.html 必须加载 policyUtils.js');
  assert.ok(indexFeatures > indexUtils, 'policyUtils.js 必须排在 featuresPolicy.js 之前');

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'manifest.json'), 'utf8'));
  const scripts = manifest.content_scripts?.[0]?.js || [];
  assert.ok(scripts.includes('policyUtils.js'), '内容脚本清单必须包含 policyUtils.js');
  assert.ok(
    scripts.indexOf('policyUtils.js') < scripts.indexOf('chatopensAdapterPolicy.js'),
    'policyUtils.js 必须排在 chatopensAdapterPolicy.js 之前'
  );
});

test('版本同步脚本把 package.json 的版本写到 manifest 与 BUILD_INFO', () => {
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'manifest.json'), 'utf8'));
  const buildInfo = JSON.parse(fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'BUILD_INFO.json'), 'utf8'));
  assert.equal(manifest.version, version, 'manifest.json 版本应与 package.json 一致');
  assert.equal(buildInfo.version, version, 'BUILD_INFO.json 版本应与 package.json 一致');
  assert.ok(buildInfo.files.includes('policyUtils.js'), 'BUILD_INFO 应包含新增的 policyUtils.js');
  assert.ok(buildInfo.files.includes('desktopShared.js'), 'BUILD_INFO 应包含新增的 desktopShared.js');
});

test('后台与画布桥接共用同一份事件与下载工具', () => {
  const chromeSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'desktop-chrome.js'), 'utf8');
  const canvasSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'desktop-canvas.js'), 'utf8');
  assert.ok(!/^function createEvent\(/m.test(chromeSource), 'desktop-chrome 不应再有本地 createEvent');
  assert.ok(!/^function createEvent\(/m.test(canvasSource), 'desktop-canvas 不应再有本地 createEvent');
  assert.ok(chromeSource.includes('./desktopShared.js'), 'desktop-chrome 应引入 desktopShared');
  assert.ok(canvasSource.includes('./desktopShared.js'), 'desktop-canvas 应引入 desktopShared');
});
