'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { createReadStream } = fsSync;
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const GPU_PERSISTENT_CACHE = 'GPUPersistentCache';
const PROFILE_LOCKFILE = 'lockfile';
const CHROMIUM_CACHE_DIRECTORIES = new Set([
  'Cache',
  'Code Cache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUCache',
  GPU_PERSISTENT_CACHE,
  'GrShaderCache'
]);

function isPreviewRelease(version) {
  return typeof version === 'string' && /-(?:preview|rc|beta)(?:[.-]|$)/i.test(version);
}

function resolveDesktopAppName(version, stableName, previewName) {
  return isPreviewRelease(version) && typeof previewName === 'string' && previewName.trim()
    ? previewName.trim()
    : stableName;
}

function resolveDesktopAppUserModelId(version, stableId, previewId) {
  return isPreviewRelease(version) && typeof previewId === 'string' && previewId.trim()
    ? previewId.trim()
    : stableId;
}

function resolveInstallDataPaths(executablePath) {
  const dataRoot = path.join(path.dirname(executablePath), 'data');
  const profile = path.join(dataRoot, 'profile');
  return {
    dataRoot,
    userData: profile,
    sessionData: profile,
    downloads: path.join(dataRoot, 'downloads'),
    temp: path.join(dataRoot, 'temp')
  };
}

function isRebuildableProfilePath(relativePath) {
  const segments = relativePath.split(path.sep).filter(Boolean);
  if (segments.length === 1) {
    return segments[0] === PROFILE_LOCKFILE || CHROMIUM_CACHE_DIRECTORIES.has(segments[0]);
  }
  if (segments[0] !== 'Partitions' || segments.length < 3) return false;

  const partitionPath = segments.slice(2);
  return CHROMIUM_CACHE_DIRECTORIES.has(partitionPath[0]) || (
    partitionPath[0] === 'Service Worker' && partitionPath[1] === 'CacheStorage'
  );
}

async function fileDigest(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function readTree(rootPath) {
  const entries = [];

  async function visit(directory, relativeDirectory = '') {
    const names = (await fs.readdir(directory)).sort();
    for (const name of names) {
      const relativePath = path.join(relativeDirectory, name);
      if (isRebuildableProfilePath(relativePath)) continue;
      const fullPath = path.join(directory, name);
      const stat = await fs.lstat(fullPath);
      const entry = { relativePath };
      if (stat.isDirectory()) {
        entry.type = 'directory';
        entries.push(entry);
        await visit(fullPath, relativePath);
      } else if (stat.isFile()) {
        entry.type = 'file';
        entry.size = stat.size;
        entry.digest = await fileDigest(fullPath);
        entries.push(entry);
      } else if (stat.isSymbolicLink()) {
        entry.type = 'symlink';
        entry.target = await fs.readlink(fullPath);
        entries.push(entry);
      } else {
        entry.type = 'other';
        entries.push(entry);
      }
    }
  }

  await visit(rootPath);
  return entries;
}

function treesMatch(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

async function removeMigratedSourceData(source) {
  const names = await fs.readdir(source);
  for (const name of names) {
    if (name === GPU_PERSISTENT_CACHE || name === PROFILE_LOCKFILE) continue;
    await fs.rm(path.join(source, name), { recursive: true, force: false });
  }
  if (!names.includes(GPU_PERSISTENT_CACHE) && !names.includes(PROFILE_LOCKFILE)) await fs.rmdir(source);
}

async function migrateLegacyUserData(sourcePath, destinationPath) {
  const source = path.resolve(sourcePath);
  const destination = path.resolve(destinationPath);
  if (source === destination || (path.relative(source, destination) === '' && path.relative(destination, source) === '')) return;

  let sourceStat;
  try {
    sourceStat = await fs.lstat(source);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!sourceStat.isDirectory()) throw new Error(`Legacy user data is not a directory: ${source}`);

  let destinationExists = false;
  try {
    const destinationStat = await fs.lstat(destination);
    if (!destinationStat.isDirectory()) throw new Error(`Install profile conflicts with legacy data: ${destination}`);
    destinationExists = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const sourceTree = await readTree(source);
  if (destinationExists) {
    const destinationTree = await readTree(destination);
    if (sourceTree.length === 0 && destinationTree.length === 0) return;
    if (treesMatch(sourceTree, destinationTree)) {
      await removeMigratedSourceData(source);
      return;
    }
    if (destinationTree.length > 0) {
      console.warn('Install profile conflicts with legacy data; preserving both profiles and using the install profile.');
      return;
    }
  }

  const parent = path.dirname(destination);
  await fs.mkdir(parent, { recursive: true });
  const staging = path.join(parent, `.${path.basename(destination)}.migration-${randomUUID()}`);
  const destinationEntries = [];
  let destinationMergeComplete = false;
  try {
    await fs.cp(source, staging, {
      recursive: true,
      errorOnExist: true,
      force: false,
      dereference: false,
      verbatimSymlinks: true,
      filter: (entryPath) => {
        const relativePath = path.relative(source, entryPath);
        return relativePath === '' || !isRebuildableProfilePath(relativePath);
      }
    });
    const stagedTree = await readTree(staging);
    const sourceTreeAfterCopy = await readTree(source);
    if (!treesMatch(sourceTreeAfterCopy, stagedTree)) throw new Error('Legacy user data verification failed');

    if (destinationExists) {
      for (const name of await fs.readdir(staging)) {
        const destinationEntry = path.join(destination, name);
        destinationEntries.push(destinationEntry);
        await fs.cp(path.join(staging, name), destinationEntry, {
          recursive: true,
          errorOnExist: true,
          force: false,
          dereference: false,
          verbatimSymlinks: true
        });
      }
      const destinationTreeAfterCopy = await readTree(destination);
      if (!treesMatch(sourceTreeAfterCopy, destinationTreeAfterCopy)) throw new Error('Legacy user data verification failed');
      destinationMergeComplete = true;
      await fs.rm(staging, { recursive: true, force: false });
    } else {
      await fs.rename(staging, destination);
    }
    const sourceTreeBeforeRemoval = await readTree(source);
    const destinationTreeBeforeRemoval = await readTree(destination);
    if (!treesMatch(sourceTreeBeforeRemoval, destinationTreeBeforeRemoval)) {
      throw new Error('Legacy user data verification failed');
    }
    await removeMigratedSourceData(source);
  } catch (error) {
    if (destinationExists && !destinationMergeComplete) {
      for (const entry of destinationEntries.reverse()) {
        await fs.rm(entry, { recursive: true, force: true }).catch(() => {});
      }
    }
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function ensureWritableDirectory(directory) {
  fsSync.mkdirSync(directory, { recursive: true });
  const probePath = path.join(directory, `.jsb-write-probe-${randomUUID()}`);
  fsSync.writeFileSync(probePath, '', { flag: 'wx' });
  fsSync.unlinkSync(probePath);
}

function configurePackagedAppPaths(app, env) {
  if (!app.isPackaged) return Promise.resolve();

  let legacyUserData;
  let paths;
  try {
    legacyUserData = app.getPath('userData');
    paths = resolveInstallDataPaths(env.execPath);
    ensureWritableDirectory(paths.userData);
    ensureWritableDirectory(paths.downloads);
    ensureWritableDirectory(paths.temp);
    env.env.TEMP = paths.temp;
    env.env.TMP = paths.temp;
    app.setPath('userData', paths.userData);
    app.setPath('sessionData', paths.sessionData);
    app.setPath('downloads', paths.downloads);
    app.setPath('temp', paths.temp);
  } catch (error) {
    return Promise.reject(error);
  }

  const version = typeof app.getVersion === 'function' ? app.getVersion() : '';
  return isPreviewRelease(version) ? Promise.resolve() : migrateLegacyUserData(legacyUserData, paths.userData);
}

module.exports = {
  isPreviewRelease,
  resolveDesktopAppName,
  resolveDesktopAppUserModelId,
  resolveInstallDataPaths,
  migrateLegacyUserData,
  configurePackagedAppPaths
};
