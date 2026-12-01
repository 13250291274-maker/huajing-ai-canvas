const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const CANVAS_ROOT = path.join(ROOT, 'renderer', 'canvas');

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function collectCanvasFiles() {
  const skipExt = new Set(['.md', '.tmp', '.bak']);
  const files = [];
  function walk(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.git') walk(path.join(directory, entry.name), relative);
      } else if (entry.isFile() && !skipExt.has(path.extname(entry.name).toLowerCase())) {
        files.push(relative);
      }
    }
  }
  walk(CANVAS_ROOT);
  return files.sort(comparePaths);
}

test('BUILD_INFO.files 与画布目录中的随包文件一致', () => {
  const buildInfo = JSON.parse(fs.readFileSync(path.join(CANVAS_ROOT, 'BUILD_INFO.json'), 'utf8'));
  const actual = collectCanvasFiles();
  assert.deepEqual(buildInfo.files, actual);
});

test('构建前只验证发布信息，版本同步仍由显式命令执行', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['sync-version'], 'node scripts/sync-version.cjs --sync-files');
  assert.equal(pkg.scripts.prebuild, 'node scripts/verify-release.cjs');
});

test('MV3 与桌面后台入口都会加载切片批次依赖', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(CANVAS_ROOT, 'manifest.json'), 'utf8'));
  const background = fs.readFileSync(path.join(CANVAS_ROOT, 'background.js'), 'utf8');
  const desktopBackground = fs.readFileSync(path.join(CANVAS_ROOT, 'desktop-background.js'), 'utf8');
  const buildInfo = JSON.parse(fs.readFileSync(path.join(CANVAS_ROOT, 'BUILD_INFO.json'), 'utf8'));

  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.background.type, 'module');
  for (const file of ['sliceBatchPolicy.js', 'sliceBatchStore.js']) {
    assert.ok(buildInfo.files.includes(file), `${file} must be included in the package`);
    assert.ok(background.includes(`import "./${file}";`), `${file} must be loaded by the MV3 worker`);
  }
  assert.match(desktopBackground, /await import\("\.\/background\.js"\)/);
});
