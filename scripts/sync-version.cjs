'use strict';

/**
 * 版本同步脚本：把 package.json 的版本号同步到画布清单与构建信息文件。
 *
 * 将 package.json 的版本同步到画布清单；传入 --sync-files 时同时刷新构建文件清单。
 * 构建前自动执行，避免版本和随包文件清单长期依赖手工维护。
 *
 * 用法：node scripts/sync-version.cjs
 */

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const packagePath = path.join(root, 'package.json');
const manifestPath = path.join(root, 'renderer', 'canvas', 'manifest.json');
const buildInfoPath = path.join(root, 'renderer', 'canvas', 'BUILD_INFO.json');
const canvasRoot = path.join(root, 'renderer', 'canvas');
const syncFiles = process.argv.includes('--sync-files');
const upgradeDocs = [
  path.join(root, 'renderer', 'canvas', 'UPGRADE_2.2.0.md')
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function collectCanvasFiles() {
  const skipDirectories = new Set(['node_modules', '.git']);
  const skipExtensions = new Set(['.md', '.tmp', '.bak']);
  const files = [];

  function walk(directory, prefix = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipDirectories.has(entry.name)) walk(path.join(directory, entry.name), relative);
      } else if (entry.isFile() && !skipExtensions.has(path.extname(entry.name).toLowerCase())) {
        files.push(relative);
      }
    }
  }

  walk(canvasRoot);
  return files.sort(comparePaths);
}

const version = readJson(packagePath).version;
if (typeof version !== 'string' || !version) {
  console.error('sync-version: package.json 里没有可用的 version 字段');
  process.exit(1);
}

const manifest = readJson(manifestPath);
if (manifest.version !== version) {
  manifest.version = version;
  writeJson(manifestPath, manifest);
  console.log(`sync-version: manifest.json -> ${version}`);
} else {
  console.log(`sync-version: manifest.json 已是 ${version}`);
}

if (fs.existsSync(buildInfoPath)) {
  const buildInfo = readJson(buildInfoPath);
  let changed = false;
  if (buildInfo.version !== version) {
    buildInfo.version = version;
    changed = true;
    console.log(`sync-version: BUILD_INFO.json -> ${version}`);
  } else {
    console.log(`sync-version: BUILD_INFO.json 已是 ${version}`);
  }
  if (syncFiles) {
    const files = collectCanvasFiles();
    if (JSON.stringify(buildInfo.files) !== JSON.stringify(files)) {
      buildInfo.files = files;
      changed = true;
      console.log(`sync-version: BUILD_INFO.json files -> ${files.length} 项`);
    }
  }
  if (changed) writeJson(buildInfoPath, buildInfo);
}

for (const docPath of upgradeDocs) {
  if (!fs.existsSync(docPath)) continue;
  const text = fs.readFileSync(docPath, 'utf8');
  console.log(`sync-version: 提示 —— ${path.basename(docPath)} 记录了历史版本说明，如需请手动核对`);
  void text;
}
