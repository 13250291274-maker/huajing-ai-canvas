'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const APP_EXE = '画境 AI 画布.exe';
const DATA_DIRECTORY = 'data';
const PAYLOAD_DIRECTORY = 'payload';
const MANIFEST_FILE = 'manifest.json';
const MANIFEST_KEYS = ['path', 'sha256', 'size', 'type'];
let cachedNetworkDrives;

const HELP = `Usage:
  node scripts/user-data-maintenance.cjs inspect --install <install-directory>
  node scripts/user-data-maintenance.cjs snapshot --install <install-directory> --out <new-local-directory>
  node scripts/user-data-maintenance.cjs verify --snapshot <snapshot-directory>
  node scripts/user-data-maintenance.cjs restore --install <install-directory> --snapshot <snapshot-directory> --to <new-local-directory>

inspect  Summarize the install's data directory without printing file contents.
snapshot Copy all install data into an offline snapshot with a SHA-256 manifest.
verify   Check the manifest and every file in a snapshot.
restore  Verify a snapshot, then restore it into a new, nonexistent directory.

Snapshots can contain profile login sessions. They must remain access-controlled and local.
On Windows, snapshot and restore folders are restricted to the current user, SYSTEM, and administrators.
Backup and restore require 画境 AI 画布.exe to be closed. UNC/network locations,
locations overlapping the install directory, and symbolic links are refused.
The parent of each new snapshot or restore directory must already exist.
`;

function parseOptions(command, values) {
  const required = {
    inspect: ['--install'],
    snapshot: ['--install', '--out'],
    verify: ['--snapshot'],
    restore: ['--install', '--snapshot', '--to']
  }[command];
  if (!required) throw new Error(`Unknown command: ${command}`);

  const options = {};
  for (let index = 0; index < values.length; index += 1) {
    const name = values[index];
    const value = values[index + 1];
    if (!required.includes(name)) throw new Error(`Unexpected option for ${command}: ${name}`);
    if (Object.prototype.hasOwnProperty.call(options, name)) throw new Error(`Option may be used only once: ${name}`);
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`);
    options[name] = value;
    index += 1;
  }

  for (const name of required) {
    if (!options[name]) throw new Error(`Missing required option: ${name}`);
  }
  return options;
}

function isUncPath(value) {
  return /^\\\\[^\\]/.test(value) || /^\/\/[^/]/.test(value);
}

function mappedNetworkDrives() {
  if (cachedNetworkDrives) return cachedNetworkDrives;
  const command = "$ErrorActionPreference = 'Stop'; try { Get-CimInstance -ClassName Win32_LogicalDisk -Filter \"DriveType=4\" -ErrorAction Stop | ForEach-Object { $_.DeviceID } } catch { exit 1 }";
  const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (result.error || result.status !== 0) throw new Error('Could not safely check whether a backup location is on a network drive.');
  cachedNetworkDrives = new Set((result.stdout || '').split(/\r?\n/).map((line) => line.trim().toUpperCase()).filter(Boolean));
  return cachedNetworkDrives;
}

function isNetworkPath(value) {
  if (process.platform !== 'win32') return false;
  const root = path.win32.parse(value).root;
  const drive = root.slice(0, 2).toUpperCase();
  if (!/^[A-Z]:$/.test(drive)) return false;
  return mappedNetworkDrives().has(drive);
}

function resolveLocalPath(value, label, checkNetworkPath = isNetworkPath) {
  if (!value || !value.trim()) throw new Error(`${label} is required.`);
  if (isUncPath(value)) throw new Error(`${label} cannot use a UNC or network path.`);
  const absolute = path.resolve(value);
  if (checkNetworkPath(absolute)) throw new Error(`${label} cannot use a network drive.`);
  return absolute;
}

function resolveExistingDirectory(value, label, checkNetworkPath) {
  const absolute = resolveLocalPath(value, label, checkNetworkPath);
  let stat;
  try {
    stat = fs.lstatSync(absolute);
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${label} does not exist.`);
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${label} must be a real directory.`);
  const realPath = fs.realpathSync(absolute);
  if (isUncPath(realPath) || checkNetworkPath(realPath)) throw new Error(`${label} cannot use a network location.`);
  return realPath;
}

function resolveNewDirectory(value, label, checkNetworkPath) {
  const absolute = resolveLocalPath(value, label, checkNetworkPath);
  try {
    fs.lstatSync(absolute);
    throw new Error(`${label} must be a new, nonexistent directory.`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const parent = resolveExistingDirectory(path.dirname(absolute), `${label} parent`, checkNetworkPath);
  const result = path.join(parent, path.basename(absolute));
  if (isUncPath(result) || checkNetworkPath(result)) throw new Error(`${label} cannot use a network location.`);
  return result;
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

function pathsOverlap(left, right) {
  return isWithin(left, right) || isWithin(right, left);
}

function assertOutsideInstall(candidate, installRoot, label) {
  if (pathsOverlap(candidate, installRoot)) {
    throw new Error(`${label} must be outside and must not overlap the installation directory or its data directory.`);
  }
}

function dataRootFor(installRoot, checkNetworkPath) {
  return resolveExistingDirectory(path.join(installRoot, DATA_DIRECTORY), 'Install data directory', checkNetworkPath);
}

function hashFile(filePath) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const descriptor = fs.openSync(filePath, 'r');
  try {
    let bytesRead;
    do {
      bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead));
    } while (bytesRead > 0);
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

function toRelativePath(parent, child) {
  return path.relative(parent, child).split(path.sep).join('/');
}

function collectTree(root, includeHashes) {
  const entries = [];

  function visit(directory) {
    const children = fs.readdirSync(directory, { withFileTypes: true });
    children.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    for (const child of children) {
      const fullPath = path.join(directory, child.name);
      const stat = fs.lstatSync(fullPath);
      const relativePath = toRelativePath(root, fullPath);
      if (stat.isSymbolicLink()) throw new Error(`Symbolic links are not supported in user data (${relativePath}).`);
      if (stat.isDirectory()) {
        entries.push({ path: relativePath, type: 'directory', size: 0, sha256: null });
        visit(fullPath);
      } else if (stat.isFile()) {
        const entry = { path: relativePath, type: 'file', size: stat.size };
        if (includeHashes) entry.sha256 = hashFile(fullPath);
        entries.push(entry);
      } else {
        throw new Error(`Unsupported filesystem entry in user data (${relativePath}).`);
      }
    }
  }

  visit(root);
  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return entries;
}

function inspectInstall(installInput, checkNetworkPath) {
  const installRoot = resolveExistingDirectory(installInput, 'Installation directory', checkNetworkPath);
  const dataRoot = dataRootFor(installRoot, checkNetworkPath);
  const entries = collectTree(dataRoot, false);
  const files = entries.filter((entry) => entry.type === 'file');
  const directories = entries.length - files.length;
  const bytes = files.reduce((sum, entry) => sum + entry.size, 0);
  return `Install data inspected: ${files.length} files, ${directories} directories, ${bytes} bytes.`;
}

function assertNoLinksBeforeCopy(root, relativePath) {
  const source = path.join(root, ...relativePath.split('/'));
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`User data changed during snapshot (${relativePath}).`);
  return source;
}

function compareTreeToManifest(root, manifest) {
  const actual = collectTree(root, true);
  const expectedByPath = new Map(manifest.map((entry) => [entry.path, entry]));
  const actualByPath = new Map(actual.map((entry) => [entry.path, entry]));

  for (const entry of manifest) {
    const found = actualByPath.get(entry.path);
    if (!found) throw new Error(`Snapshot is missing a manifest entry (${entry.path}).`);
    if (found.type !== entry.type) throw new Error(`Snapshot entry type mismatch (${entry.path}).`);
    if (found.size !== entry.size) throw new Error(`Snapshot size mismatch (${entry.path}).`);
    if (found.sha256 !== entry.sha256) throw new Error(`Snapshot SHA-256 mismatch (${entry.path}).`);
  }
  for (const entry of actual) {
    if (!expectedByPath.has(entry.path)) throw new Error(`Snapshot contains an unlisted entry (${entry.path}).`);
  }
}

function validRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0')) return false;
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false;
  return value.split('/').every((segment) => segment && segment !== '.' && segment !== '..');
}

function readManifest(snapshotRoot) {
  const rootEntries = fs.readdirSync(snapshotRoot).sort();
  if (rootEntries.length !== 2 || rootEntries[0] !== MANIFEST_FILE || rootEntries[1] !== PAYLOAD_DIRECTORY) {
    throw new Error('Snapshot must contain only manifest.json and payload/.');
  }

  const manifestPath = path.join(snapshotRoot, MANIFEST_FILE);
  const manifestStat = fs.lstatSync(manifestPath);
  const payloadRoot = path.join(snapshotRoot, PAYLOAD_DIRECTORY);
  const payloadStat = fs.lstatSync(payloadRoot);
  if (!manifestStat.isFile() || manifestStat.isSymbolicLink() || !payloadStat.isDirectory() || payloadStat.isSymbolicLink()) {
    throw new Error('Snapshot manifest or payload has an invalid filesystem type.');
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new Error('Snapshot manifest is invalid JSON.');
  }
  if (!Array.isArray(manifest)) throw new Error('Snapshot manifest must be an array of file and directory entries.');

  const seen = new Set();
  for (const entry of manifest) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Snapshot manifest contains an invalid entry.');
    const keys = Object.keys(entry).sort();
    if (keys.length !== MANIFEST_KEYS.length || keys.some((key, index) => key !== MANIFEST_KEYS[index])) {
      throw new Error('Snapshot manifest entries may contain only relative path, type, size, and SHA-256 fields.');
    }
    if (!validRelativePath(entry.path)) throw new Error('Snapshot manifest contains an unsafe relative path.');
    if (seen.has(entry.path)) throw new Error(`Snapshot manifest contains a duplicate path (${entry.path}).`);
    seen.add(entry.path);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(`Snapshot manifest has an invalid size (${entry.path}).`);
    if (entry.type === 'file') {
      if (typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
        throw new Error(`Snapshot manifest has an invalid SHA-256 (${entry.path}).`);
      }
    } else if (entry.type === 'directory') {
      if (entry.size !== 0 || entry.sha256 !== null) throw new Error(`Snapshot manifest has invalid directory metadata (${entry.path}).`);
    } else {
      throw new Error(`Snapshot manifest has an unsupported entry type (${entry.path}).`);
    }
  }

  return { manifest, payloadRoot };
}

function verifySnapshotRoot(snapshotRoot) {
  const { manifest, payloadRoot } = readManifest(snapshotRoot);
  compareTreeToManifest(payloadRoot, manifest);
  return manifest;
}

function createStage(parent, prefix) {
  const stage = path.join(parent, `.${prefix}-${randomUUID()}`);
  fs.mkdirSync(stage);
  return stage;
}

function removeStage(stage) {
  if (stage) fs.rmSync(stage, { recursive: true, force: true });
}

function resolveCurrentUserSid(runProcess = spawnSync) {
  let result;
  try {
    result = runProcess('whoami.exe', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true
    });
  } catch {
    throw new Error('Could not resolve the current Windows user SID for ACL protection.');
  }
  if (result.error || result.status !== 0) throw new Error('Could not resolve the current Windows user SID for ACL protection.');
  const row = (result.stdout || '').trim();
  const match = row.match(/^".*","(S-1-\d+(?:-\d+)*)"$/);
  if (!match) throw new Error('Could not resolve the current Windows user SID for ACL protection.');
  return match[1];
}

function restrictStageAccess(stage, runProcess = spawnSync) {
  const userSid = resolveCurrentUserSid(runProcess);
  const grants = [
    `*${userSid}:(OI)(CI)F`,
    '*S-1-5-18:(OI)(CI)F',
    '*S-1-5-32-544:(OI)(CI)F'
  ];
  const args = [stage, '/inheritance:r'];
  for (const grant of grants) args.push('/grant:r', grant);

  let result;
  try {
    result = runProcess('icacls.exe', args, { encoding: 'utf8', windowsHide: true });
  } catch {
    throw new Error('Could not restrict staging directory ACLs with icacls.exe.');
  }
  if (result.error || result.status !== 0) throw new Error('Could not restrict staging directory ACLs with icacls.exe.');
}

function createSnapshot(installInput, outputInput, dependencies) {
  const { appIsRunning, checkNetworkPath, runProcess } = dependencies;
  if (appIsRunning()) throw new Error(`Close ${APP_EXE} before creating a snapshot or restoring user data.`);

  const installRoot = resolveExistingDirectory(installInput, 'Installation directory', checkNetworkPath);
  const dataRoot = dataRootFor(installRoot, checkNetworkPath);
  const outputRoot = resolveNewDirectory(outputInput, 'Snapshot output', checkNetworkPath);
  assertOutsideInstall(outputRoot, installRoot, 'Snapshot output');

  const manifest = collectTree(dataRoot, true);
  let stage;
  try {
    stage = createStage(path.dirname(outputRoot), 'huajing-snapshot');
    restrictStageAccess(stage, runProcess);
    const payloadRoot = path.join(stage, PAYLOAD_DIRECTORY);
    fs.mkdirSync(payloadRoot);

    for (const entry of manifest.filter((item) => item.type === 'directory')) {
      fs.mkdirSync(path.join(payloadRoot, ...entry.path.split('/')), { recursive: true });
    }
    for (const entry of manifest.filter((item) => item.type === 'file')) {
      const source = assertNoLinksBeforeCopy(dataRoot, entry.path);
      const destination = path.join(payloadRoot, ...entry.path.split('/'));
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      const sourceStat = fs.lstatSync(source);
      const copiedStat = fs.statSync(destination);
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile() || sourceStat.size !== entry.size || copiedStat.size !== entry.size ||
          hashFile(source) !== entry.sha256 || hashFile(destination) !== entry.sha256) {
        throw new Error(`User data changed during snapshot (${entry.path}).`);
      }
    }

    fs.writeFileSync(path.join(stage, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    verifySnapshotRoot(stage);
    const finalManifest = collectTree(dataRoot, true);
    if (JSON.stringify(finalManifest) !== JSON.stringify(manifest)) {
      throw new Error('User data changed during snapshot.');
    }
    if (appIsRunning()) throw new Error(`Close ${APP_EXE} before creating a snapshot or restoring user data.`);
    if (fs.existsSync(outputRoot)) throw new Error('Snapshot output must be a new, nonexistent directory.');
    fs.renameSync(stage, outputRoot);
    stage = null;
  } catch (error) {
    removeStage(stage);
    throw error;
  }

  const fileCount = manifest.filter((entry) => entry.type === 'file').length;
  const directoryCount = manifest.length - fileCount;
  return `Offline snapshot created: ${fileCount} files, ${directoryCount} directories.\nWARNING: This snapshot can contain profile login sessions. Keep it access-controlled and local.`;
}

function restoreSnapshot(installInput, snapshotInput, targetInput, dependencies) {
  const { appIsRunning, checkNetworkPath, runProcess } = dependencies;
  if (appIsRunning()) throw new Error(`Close ${APP_EXE} before creating a snapshot or restoring user data.`);

  const installRoot = resolveExistingDirectory(installInput, 'Installation directory', checkNetworkPath);
  const snapshotRoot = resolveExistingDirectory(snapshotInput, 'Snapshot directory', checkNetworkPath);
  assertOutsideInstall(snapshotRoot, installRoot, 'Snapshot directory');
  const manifest = verifySnapshotRoot(snapshotRoot);
  const targetRoot = resolveNewDirectory(targetInput, 'Restore target', checkNetworkPath);
  assertOutsideInstall(targetRoot, installRoot, 'Restore target');
  if (pathsOverlap(targetRoot, snapshotRoot)) throw new Error('Restore target must not overlap the snapshot directory.');

  const payloadRoot = path.join(snapshotRoot, PAYLOAD_DIRECTORY);
  let stage;
  try {
    stage = createStage(path.dirname(targetRoot), 'huajing-restore');
    restrictStageAccess(stage, runProcess);
    const directories = manifest.filter((entry) => entry.type === 'directory');
    directories.sort((left, right) => left.path.split('/').length - right.path.split('/').length);
    for (const entry of directories) {
      fs.mkdirSync(path.join(stage, ...entry.path.split('/')));
    }
    for (const entry of manifest.filter((item) => item.type === 'file')) {
      const source = path.join(payloadRoot, ...entry.path.split('/'));
      const destination = path.join(stage, ...entry.path.split('/'));
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    }
    compareTreeToManifest(stage, manifest);
    if (fs.existsSync(targetRoot)) throw new Error('Restore target must be a new, nonexistent directory.');
    fs.renameSync(stage, targetRoot);
    stage = null;
  } catch (error) {
    removeStage(stage);
    throw error;
  }

  const fileCount = manifest.filter((entry) => entry.type === 'file').length;
  return `Verified snapshot restored: ${fileCount} files.`;
}

function isTargetAppRunning(runProcess = spawnSync) {
  if (process.platform !== 'win32') throw new Error('App process check is available only on Windows.');
  const command = `$ErrorActionPreference = 'Stop'; try { $process = Get-CimInstance -ClassName Win32_Process -Filter "Name = '${APP_EXE}'" -ErrorAction Stop | Select-Object -First 1 } catch { exit 1 }; if ($null -ne $process) { 'RUNNING' } else { 'STOPPED' }`;
  const result = runProcess('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (result.error || result.status !== 0) throw new Error(`Could not safely check whether ${APP_EXE} is running.`);
  const state = (result.stdout || '').trim();
  if (state === 'RUNNING') return true;
  if (state === 'STOPPED') return false;
  throw new Error(`Could not safely check whether ${APP_EXE} is running.`);
}

function run(argv, overrides = {}) {
  const args = Array.from(argv || []);
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') return HELP;

  const command = args[0];
  const options = parseOptions(command, args.slice(1));
  const checkNetworkPath = overrides.isNetworkPath || isNetworkPath;
  const appIsRunning = overrides.appIsRunning || isTargetAppRunning;
  const runProcess = overrides.runProcess || spawnSync;

  if (command === 'inspect') return inspectInstall(options['--install'], checkNetworkPath);
  if (command === 'snapshot') return createSnapshot(options['--install'], options['--out'], { appIsRunning, checkNetworkPath, runProcess });
  if (command === 'verify') {
    const snapshotRoot = resolveExistingDirectory(options['--snapshot'], 'Snapshot directory', checkNetworkPath);
    const manifest = verifySnapshotRoot(snapshotRoot);
    const files = manifest.filter((entry) => entry.type === 'file').length;
    return `Snapshot verified: ${files} files, ${manifest.length - files} directories.`;
  }
  if (command === 'restore') {
    return restoreSnapshot(options['--install'], options['--snapshot'], options['--to'], { appIsRunning, checkNetworkPath, runProcess });
  }
  throw new Error(`Unknown command: ${command}`);
}

if (require.main === module) {
  try {
    process.stdout.write(`${run(process.argv.slice(2))}\n`);
  } catch (error) {
    process.stderr.write(`user-data-maintenance: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { run, isTargetAppRunning };
