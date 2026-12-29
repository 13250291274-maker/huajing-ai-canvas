'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkBackgroundDrift } = require('./build-background.cjs');
const { checkCanvasAppDrift } = require('./build-canvas-app.cjs');

const root = process.cwd();
const canvasRoot = path.join(root, 'renderer', 'canvas');
const errors = [];

function readJson(relativePath) {
  const filePath = path.join(root, relativePath);
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`${relativePath}: ${error.message}`);
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${relativePath}: invalid JSON (${error.message})`);
  }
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
  return files.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

function compareVersion(label, actual, expected) {
  if (actual !== expected) {
    errors.push(`${label} mismatch: expected ${expected}, found ${actual}`);
  }
}

async function main() {
  const packageJson = readJson('package.json');
  const version = packageJson.version;
  if (typeof version !== 'string' || !version.trim()) {
    errors.push('package.json version is missing or invalid');
  }

  const packageLock = readJson('package-lock.json');
  const manifest = readJson('renderer/canvas/manifest.json');
  const buildInfo = readJson('renderer/canvas/BUILD_INFO.json');

  if (typeof version === 'string' && version.trim()) {
    compareVersion('package-lock.json version', packageLock.version, version);
    compareVersion('package-lock.json packages[""].version', packageLock.packages?.['']?.version, version);
    compareVersion('renderer/canvas/manifest.json version', manifest.version, version);
    compareVersion('renderer/canvas/BUILD_INFO.json version', buildInfo.version, version);
  }

  const actualFiles = collectCanvasFiles();
  if (!Array.isArray(buildInfo.files)) {
    errors.push('BUILD_INFO.json files must be an array of canvas file paths');
  } else if (JSON.stringify(buildInfo.files) !== JSON.stringify(actualFiles)) {
    const listed = new Set(buildInfo.files);
    const actual = new Set(actualFiles);
    const missing = actualFiles.filter((file) => !listed.has(file));
    const unexpected = buildInfo.files.filter((file) => !actual.has(file));
    const duplicate = buildInfo.files.filter((file, index) => buildInfo.files.indexOf(file) !== index);
    const details = [];
    if (missing.length) details.push(`missing: ${missing.join(', ')}`);
    if (unexpected.length) details.push(`unexpected: ${unexpected.join(', ')}`);
    if (duplicate.length) details.push(`duplicates: ${[...new Set(duplicate)].join(', ')}`);
    if (!details.length) details.push('file order differs');
    errors.push(`BUILD_INFO.json files do not match actual canvas files (${details.join('; ')})`);
  }

  const drift = await checkBackgroundDrift(root);
  if (!drift.ok) {
    errors.push(drift.reason);
  }
  const canvasDrift = await checkCanvasAppDrift(root);
  if (!canvasDrift.ok) {
    errors.push(canvasDrift.reason);
  }

  if (errors.length) {
    for (const error of errors) console.error(`verify-release: ${error}`);
    process.exitCode = 1;
    return;
  }

  const driftNotes = [];
  if (!drift.skipped) driftNotes.push('background drift check passed');
  if (!canvasDrift.skipped) driftNotes.push('canvas-app drift check passed');
  const driftNote = driftNotes.length ? `; ${driftNotes.join('; ')}` : '';
  console.log(`verify-release: release metadata verified (${version}; ${actualFiles.length} canvas files${driftNote})`);
}

main().catch((error) => {
  console.error(`verify-release: ${error.message}`);
  process.exitCode = 1;
});
