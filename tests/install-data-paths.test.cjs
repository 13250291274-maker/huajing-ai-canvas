const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

let installDataPaths;
try {
  installDataPaths = require('../src/platform/installDataPaths.js');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

function getApi() {
  assert.ok(installDataPaths, 'install data path helpers must exist');
  return installDataPaths;
}

test("preview releases use a separate application data name while stable releases keep the legacy name", () => {
  const { resolveDesktopAppName, resolveDesktopAppUserModelId } = getApi();

  assert.equal(resolveDesktopAppName("2.3.0-rc.2", "旧正式版名", "画境 AI 画布候选版"), "画境 AI 画布候选版");
  assert.equal(resolveDesktopAppName("2.3.0-preview.5", "旧正式版名", "画境 AI 画布候选版"), "画境 AI 画布候选版");
  assert.equal(resolveDesktopAppName("2.3.0", "旧正式版名", "画境 AI 画布候选版"), "旧正式版名");
  assert.equal(resolveDesktopAppUserModelId("2.3.0-rc.2", "com.jsb.desktop", "com.jsb.desktop.rc"), "com.jsb.desktop.rc");
  assert.equal(resolveDesktopAppUserModelId("2.3.0", "com.jsb.desktop", "com.jsb.desktop.rc"), "com.jsb.desktop");
});

test('stable package metadata restores the formal app identity and does not auto-launch it', () => {
  const root = path.resolve(__dirname, '..');
  const builderConfig = fsSync.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');

  assert.match(builderConfig, /^appId:\s*com\.jsb\.desktop\s*$/m);
  assert.match(builderConfig, /^productName:\s*画境 AI 画布\s*$/m);
  assert.match(builderConfig, /^\s+shortcutName:\s*画境 AI 画布\s*$/m);
  assert.match(builderConfig, /^\s+runAfterFinish:\s*false\s*$/m);
});

test('preview installer has a separate app identity, shortcut name, and output directory', () => {
  const root = path.resolve(__dirname, '..');
  const previewConfig = fsSync.readFileSync(path.join(root, 'electron-builder.preview.yml'), 'utf8');

  assert.match(previewConfig, /^appId:\s*com\.jsb\.desktop\.studio\.rc\s*$/m);
  assert.match(previewConfig, /^productName:\s*画境 AI 画布候选版\s*$/m);
  assert.match(previewConfig, /^executableName:\s*画境 AI 画布候选版\s*$/m);
  assert.match(previewConfig, /^extraMetadata:\s*\r?\n\s+name:\s*jsb-desktop-studio-rc\s*\r?\n\s+productName:\s*画境 AI 画布候选版\s*$/m);
  assert.match(previewConfig, /^\s+shortcutName:\s*画境 AI 画布候选版\s*$/m);
  assert.match(previewConfig, /^\s+createDesktopShortcut:\s*false\s*$/m);
  assert.match(previewConfig, /^\s+createStartMenuShortcut:\s*false\s*$/m);
  assert.match(previewConfig, /^\s+output:\s*dist-preview\s*$/m);
  assert.match(previewConfig, /^\s+runAfterFinish:\s*false\s*$/m);
});

async function makeTempDirectory() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'jsb-install-data-'));
}

async function withLockedGpuCacheAccess(cachePath, callback) {
  const modulePath = require.resolve('../src/platform/installDataPaths.js');
  const cachedModule = require.cache[modulePath];
  const fsSync = require('node:fs');
  const originalReaddir = fs.readdir;
  const originalCreateReadStream = fsSync.createReadStream;
  let accessAttempts = 0;

  function rejectCacheAccess(target) {
    const absolutePath = path.resolve(target);
    if (absolutePath === cachePath || absolutePath.startsWith(`${cachePath}${path.sep}`)) {
      accessAttempts += 1;
      const error = new Error(`EBUSY: simulated locked GPU cache: ${absolutePath}`);
      error.code = 'EBUSY';
      throw error;
    }
  }

  fs.readdir = async function (directory, ...args) {
    rejectCacheAccess(directory);
    return originalReaddir.call(this, directory, ...args);
  };
  fsSync.createReadStream = function (filePath, ...args) {
    rejectCacheAccess(filePath);
    return originalCreateReadStream.call(this, filePath, ...args);
  };

  delete require.cache[modulePath];
  const guardedModule = require(modulePath);
  try {
    await callback(guardedModule);
    return accessAttempts;
  } finally {
    delete require.cache[modulePath];
    if (cachedModule) require.cache[modulePath] = cachedModule;
    fs.readdir = originalReaddir;
    fsSync.createReadStream = originalCreateReadStream;
  }
}

async function withLockedProfileFileRemoval(filePath, callback) {
  const modulePath = require.resolve('../src/platform/installDataPaths.js');
  const cachedModule = require.cache[modulePath];
  const fsSync = require('node:fs');
  const originalRm = fs.rm;
  const originalCreateReadStream = fsSync.createReadStream;
  let removalAttempts = 0;
  let readAttempts = 0;

  function targetContainsFile(target) {
    const relativePath = path.relative(path.resolve(target), filePath);
    return relativePath === '' || (
      relativePath !== '..' &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath)
    );
  }

  fs.rm = async function (target, ...args) {
    if (targetContainsFile(target)) {
      removalAttempts += 1;
      const error = new Error(`EBUSY: simulated locked profile file: ${filePath}`);
      error.code = 'EBUSY';
      throw error;
    }
    return originalRm.call(this, target, ...args);
  };
  fsSync.createReadStream = function (target, ...args) {
    if (path.resolve(target) === filePath) readAttempts += 1;
    return originalCreateReadStream.call(this, target, ...args);
  };

  delete require.cache[modulePath];
  const guardedModule = require(modulePath);
  try {
    await callback(guardedModule);
    return { removalAttempts, readAttempts };
  } finally {
    delete require.cache[modulePath];
    if (cachedModule) require.cache[modulePath] = cachedModule;
    fs.rm = originalRm;
    fsSync.createReadStream = originalCreateReadStream;
  }
}

test('resolveInstallDataPaths puts profile, downloads, and temp under the executable directory', () => {
  const { resolveInstallDataPaths } = getApi();
  const executablePath = path.join('C:\\Program Files', 'JSB', 'app.exe');
  const dataRoot = path.join(path.dirname(executablePath), 'data');

  assert.deepEqual(resolveInstallDataPaths(executablePath), {
    dataRoot,
    userData: path.join(dataRoot, 'profile'),
    sessionData: path.join(dataRoot, 'profile'),
    downloads: path.join(dataRoot, 'downloads'),
    temp: path.join(dataRoot, 'temp')
  });
});

test('configurePackagedAppPaths is a no-op for development runs', async () => {
  const { configurePackagedAppPaths } = getApi();
  let getPathCalls = 0;
  const setPathCalls = [];
  const app = {
    isPackaged: false,
    getPath() { getPathCalls += 1; return 'old-profile'; },
    setPath(...args) { setPathCalls.push(args); }
  };
  const env = { execPath: 'development-app', env: { TEMP: 'old-temp', TMP: 'old-tmp' } };

  await configurePackagedAppPaths(app, env);

  assert.equal(getPathCalls, 0);
  assert.deepEqual(setPathCalls, []);
  assert.deepEqual(env.env, { TEMP: 'old-temp', TMP: 'old-tmp' });
});

test('preview startup isolates install paths without migrating its Electron profile', async (t) => {
  const { configurePackagedAppPaths } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const legacyProfile = path.join(root, 'roaming', 'preview-profile');
  const executablePath = path.join(root, 'preview-install', '画境 AI 画布.exe');
  await fs.mkdir(legacyProfile, { recursive: true });
  await fs.writeFile(path.join(legacyProfile, 'marker.txt'), 'preview-only');
  const setPathCalls = [];
  const app = {
    isPackaged: true,
    getVersion: () => '2.3.1-preview.1',
    getPath: (name) => {
      assert.equal(name, 'userData');
      return legacyProfile;
    },
    setPath: (...args) => setPathCalls.push(args)
  };
  const env = { execPath: executablePath, env: {} };
  const installProfile = path.join(root, 'preview-install', 'data', 'profile');

  await configurePackagedAppPaths(app, env);

  assert.equal(await fs.readFile(path.join(legacyProfile, 'marker.txt'), 'utf8'), 'preview-only');
  await assert.rejects(fs.stat(path.join(installProfile, 'marker.txt')), { code: 'ENOENT' });
  assert.deepEqual(setPathCalls, [
    ['userData', installProfile],
    ['sessionData', installProfile],
    ['downloads', path.join(root, 'preview-install', 'data', 'downloads')],
    ['temp', path.join(root, 'preview-install', 'data', 'temp')]
  ]);
});

test('migrateLegacyUserData promotes a verified profile and removes the legacy directory', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(path.join(sourcePath, 'nested'), { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'nested', 'state.json'), '{"ready":true}');
  await fs.writeFile(path.join(sourcePath, '.hidden'), 'preserve me');

  let symlinkCreated = false;
  try {
    await fs.symlink('nested/state.json', path.join(sourcePath, 'profile-link'), 'file');
    symlinkCreated = true;
  } catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
  }

  await migrateLegacyUserData(sourcePath, destinationPath);

  await assert.rejects(fs.stat(sourcePath), { code: 'ENOENT' });
  assert.equal(await fs.readFile(path.join(destinationPath, 'nested', 'state.json'), 'utf8'), '{"ready":true}');
  assert.equal(await fs.readFile(path.join(destinationPath, '.hidden'), 'utf8'), 'preserve me');
  if (symlinkCreated) {
    assert.equal(await fs.readlink(path.join(destinationPath, 'profile-link')), 'nested/state.json');
  }
});

test('migrateLegacyUserData verifies copied contents against the current source tree', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const sourceFilePath = path.join(sourcePath, 'settings.json');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.writeFile(sourceFilePath, 'before copy');

  const originalCp = fs.cp;
  let changedBeforeCopy = false;
  fs.cp = async function (source, destination, ...args) {
    if (!changedBeforeCopy && path.resolve(source) === sourcePath) {
      changedBeforeCopy = true;
      await fs.writeFile(sourceFilePath, 'changed before copy');
    }
    return originalCp.call(this, source, destination, ...args);
  };
  try {
    await migrateLegacyUserData(sourcePath, destinationPath);
  } finally {
    fs.cp = originalCp;
  }

  assert.equal(changedBeforeCopy, true);
  assert.equal(await fs.readFile(path.join(destinationPath, 'settings.json'), 'utf8'), 'changed before copy');
  await assert.rejects(fs.stat(sourcePath), { code: 'ENOENT' });
});

test('migrateLegacyUserData ignores changing Chromium caches and preserves durable partition data', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  const partitionPath = path.join(sourcePath, 'Partitions', 'chatopens');
  const cacheStorageFile = path.join(partitionPath, 'Service Worker', 'CacheStorage', 'index');
  const partitionCacheFile = path.join(partitionPath, 'Cache', 'data_0');
  const codeCacheFile = path.join(partitionPath, 'Code Cache', 'js', 'index.bin');
  const gpuCacheFile = path.join(sourcePath, 'GPUCache', 'index');
  const dawnGraphiteCacheFile = path.join(sourcePath, 'DawnGraphiteCache', 'data');
  const dawnWebGpuCacheFile = path.join(sourcePath, 'DawnWebGPUCache', 'data');
  const durableFiles = new Map([
    [path.join(partitionPath, 'Service Worker', 'Database', '000003.log'), 'service worker database'],
    [path.join(partitionPath, 'Network', 'Cookies'), 'partition cookies'],
    [path.join(partitionPath, 'Local Storage', 'leveldb', '000003.log'), 'local storage'],
    [path.join(partitionPath, 'IndexedDB', 'origin.indexeddb.leveldb', '000003.log'), 'indexed db'],
    [path.join(sourcePath, 'Local Extension Settings', 'extension-id', '000003.log'), 'extension storage']
  ]);
  const files = new Map([
    [cacheStorageFile, 'cache storage before copy'],
    [partitionCacheFile, 'cache before copy'],
    [codeCacheFile, 'code cache'],
    [gpuCacheFile, 'gpu cache'],
    [dawnGraphiteCacheFile, 'dawn graphite cache'],
    [dawnWebGpuCacheFile, 'dawn webgpu cache'],
    ...durableFiles
  ]);
  for (const [filePath, contents] of files) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, contents);
  }

  const originalCp = fs.cp;
  let cachesChangedDuringCopy = false;
  fs.cp = async function (source, destination, ...args) {
    const result = await originalCp.call(this, source, destination, ...args);
    if (!cachesChangedDuringCopy && path.resolve(source) === sourcePath) {
      cachesChangedDuringCopy = true;
      await fs.writeFile(cacheStorageFile, 'cache storage changed during copy');
      await fs.writeFile(partitionCacheFile, 'cache changed during copy');
    }
    return result;
  };
  try {
    await migrateLegacyUserData(sourcePath, destinationPath);
  } finally {
    fs.cp = originalCp;
  }

  assert.equal(cachesChangedDuringCopy, true);
  for (const [filePath, contents] of durableFiles) {
    assert.equal(await fs.readFile(path.join(destinationPath, path.relative(sourcePath, filePath)), 'utf8'), contents);
  }
  for (const filePath of [
    cacheStorageFile,
    partitionCacheFile,
    codeCacheFile,
    gpuCacheFile,
    dawnGraphiteCacheFile,
    dawnWebGpuCacheFile
  ]) {
    await assert.rejects(fs.stat(path.join(destinationPath, path.relative(sourcePath, filePath))), { code: 'ENOENT' });
  }
  await assert.rejects(fs.stat(sourcePath), { code: 'ENOENT' });
});

test('migrateLegacyUserData leaves locked top-level GPUPersistentCache in the legacy profile', async (t) => {
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const sourceCachePath = path.join(sourcePath, 'GPUPersistentCache');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  const destinationCachePath = path.join(destinationPath, 'GPUPersistentCache');
  await fs.mkdir(sourceCachePath, { recursive: true });
  await fs.mkdir(destinationCachePath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'settings.json'), 'legacy settings');
  await fs.writeFile(path.join(sourceCachePath, 'cache.db'), 'legacy cache');
  await fs.writeFile(path.join(destinationCachePath, 'prior-cache.db'), 'existing cache');

  const cacheAccessAttempts = await withLockedGpuCacheAccess(sourceCachePath, ({ migrateLegacyUserData }) =>
    migrateLegacyUserData(sourcePath, destinationPath)
  );

  assert.equal(cacheAccessAttempts, 0);
  assert.equal(await fs.readFile(path.join(destinationPath, 'settings.json'), 'utf8'), 'legacy settings');
  assert.equal(await fs.readFile(path.join(destinationCachePath, 'prior-cache.db'), 'utf8'), 'existing cache');
  assert.deepEqual(await fs.readdir(destinationCachePath), ['prior-cache.db']);
  assert.equal(await fs.readFile(path.join(sourceCachePath, 'cache.db'), 'utf8'), 'legacy cache');
  assert.deepEqual(await fs.readdir(sourcePath), ['GPUPersistentCache']);
});

test('migrateLegacyUserData preserves the active top-level lockfile while migrating durable files', async (t) => {
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const lockfilePath = path.join(sourcePath, 'lockfile');
  const sourceCachePath = path.join(sourcePath, 'GPUPersistentCache');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(path.join(sourcePath, 'nested'), { recursive: true });
  await fs.mkdir(sourceCachePath, { recursive: true });
  await fs.writeFile(lockfilePath, 'active Electron lock');
  await fs.writeFile(path.join(sourcePath, 'settings.json'), 'legacy settings');
  await fs.writeFile(path.join(sourcePath, 'nested', 'lockfile'), 'durable nested file');
  await fs.writeFile(path.join(sourceCachePath, 'cache.db'), 'rebuildable cache');

  const { removalAttempts, readAttempts } = await withLockedProfileFileRemoval(lockfilePath, ({ migrateLegacyUserData }) =>
    migrateLegacyUserData(sourcePath, destinationPath)
  );

  assert.equal(removalAttempts, 0);
  assert.equal(readAttempts, 0);
  assert.equal(await fs.readFile(path.join(destinationPath, 'settings.json'), 'utf8'), 'legacy settings');
  assert.equal(await fs.readFile(path.join(destinationPath, 'nested', 'lockfile'), 'utf8'), 'durable nested file');
  await assert.rejects(fs.stat(path.join(destinationPath, 'lockfile')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(lockfilePath, 'utf8'), 'active Electron lock');
  assert.equal(await fs.readFile(path.join(sourceCachePath, 'cache.db'), 'utf8'), 'rebuildable cache');
  assert.deepEqual((await fs.readdir(sourcePath)).sort(), ['GPUPersistentCache', 'lockfile']);
});

test('migrateLegacyUserData is idempotent when the legacy profile only has runtime artifacts', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const sourceCachePath = path.join(sourcePath, 'GPUPersistentCache');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(sourceCachePath, { recursive: true });
  await fs.mkdir(destinationPath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'lockfile'), 'active Electron lock');
  await fs.writeFile(path.join(sourceCachePath, 'cache.db'), 'rebuildable cache');
  await fs.writeFile(path.join(destinationPath, 'settings.json'), 'already migrated settings');

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await migrateLegacyUserData(sourcePath, destinationPath);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(warnings.length, 1);
  assert.equal(await fs.readFile(path.join(destinationPath, 'settings.json'), 'utf8'), 'already migrated settings');
  assert.equal(await fs.readFile(path.join(sourcePath, 'lockfile'), 'utf8'), 'active Electron lock');
  assert.equal(await fs.readFile(path.join(sourceCachePath, 'cache.db'), 'utf8'), 'rebuildable cache');
  assert.deepEqual((await fs.readdir(sourcePath)).sort(), ['GPUPersistentCache', 'lockfile']);
});

test('migrateLegacyUserData warns and preserves both profiles when destination data conflicts', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.mkdir(destinationPath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'settings.json'), 'legacy-profile-secret');
  await fs.writeFile(path.join(destinationPath, 'settings.json'), 'install-profile-secret');

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await migrateLegacyUserData(sourcePath, destinationPath);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /profile.*conflict|conflict.*profile/i);
  assert.doesNotMatch(warnings.join(' '), /legacy-profile-secret|install-profile-secret/);
  assert.equal(await fs.readFile(path.join(sourcePath, 'settings.json'), 'utf8'), 'legacy-profile-secret');
  assert.equal(await fs.readFile(path.join(destinationPath, 'settings.json'), 'utf8'), 'install-profile-secret');
  assert.deepEqual((await fs.readdir(path.dirname(destinationPath))).sort(), ['profile']);
});

test('configurePackagedAppPaths switches paths synchronously and waits for legacy migration', async (t) => {
  const { configurePackagedAppPaths } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'roaming', 'JSB');
  const executablePath = path.join(root, 'install', 'JSB.exe');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'settings.json'), 'legacy');
  const setPathCalls = [];
  const app = {
    isPackaged: true,
    getPath(name) {
      assert.equal(name, 'userData');
      return sourcePath;
    },
    setPath(name, value) {
      setPathCalls.push([name, value]);
    }
  };
  const env = { execPath: executablePath, env: { TEMP: 'old-temp', TMP: 'old-tmp', OTHER: 'keep' } };
  const dataRoot = path.join(root, 'install', 'data');
  const profilePath = path.join(dataRoot, 'profile');
  const expectedPathCalls = [
    ['userData', profilePath],
    ['sessionData', profilePath],
    ['downloads', path.join(dataRoot, 'downloads')],
    ['temp', path.join(dataRoot, 'temp')]
  ];
  const originalReaddir = fs.readdir;
  let releaseLegacyRead;
  let markMigrationStarted;
  let migrationReadBlocked = false;
  let configurationFinished = false;
  const migrationStarted = new Promise((resolve) => { markMigrationStarted = resolve; });
  fs.readdir = async function (directory, ...args) {
    if (!migrationReadBlocked && path.resolve(directory) === sourcePath) {
      migrationReadBlocked = true;
      markMigrationStarted();
      await new Promise((resolve) => { releaseLegacyRead = resolve; });
    }
    return originalReaddir.call(this, directory, ...args);
  };

  const configured = configurePackagedAppPaths(app, env);
  configured.then(() => { configurationFinished = true; });
  const pathCallsBeforeMigration = [...setPathCalls];
  const envBeforeMigration = { ...env.env };
  try {
    await migrationStarted;

    assert.deepEqual(pathCallsBeforeMigration, expectedPathCalls);
    assert.deepEqual(envBeforeMigration, {
      TEMP: path.join(dataRoot, 'temp'),
      TMP: path.join(dataRoot, 'temp'),
      OTHER: 'keep'
    });
    assert.equal(configurationFinished, false);

    releaseLegacyRead();
    await configured;
  } finally {
    if (!releaseLegacyRead) await migrationStarted;
    releaseLegacyRead?.();
    await configured.catch(() => {});
    fs.readdir = originalReaddir;
  }

  assert.deepEqual(setPathCalls, expectedPathCalls);
  for (const directory of [profilePath, path.join(dataRoot, 'downloads'), path.join(dataRoot, 'temp')]) {
    assert.equal((await fs.stat(directory)).isDirectory(), true);
  }
  assert.equal(configurationFinished, true);
  assert.deepEqual(env.env, {
    TEMP: path.join(dataRoot, 'temp'),
    TMP: path.join(dataRoot, 'temp'),
    OTHER: 'keep'
  });
  assert.equal(await fs.readFile(path.join(profilePath, 'settings.json'), 'utf8'), 'legacy');
  await assert.rejects(fs.stat(sourcePath), { code: 'ENOENT' });
});

test('migrateLegacyUserData preserves source and destination when verification fails', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const sourceFilePath = path.join(sourcePath, 'settings.json');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.mkdir(destinationPath, { recursive: true });
  await fs.writeFile(sourceFilePath, 'legacy before verification');

  const originalCp = fs.cp;
  let changedDuringDestinationCopy = false;
  fs.cp = async function (source, destination, ...args) {
    const result = await originalCp.call(this, source, destination, ...args);
    if (!changedDuringDestinationCopy && path.resolve(destination) === path.join(destinationPath, 'settings.json')) {
      changedDuringDestinationCopy = true;
      await fs.writeFile(sourceFilePath, 'legacy changed during verification');
    }
    return result;
  };
  try {
    await assert.rejects(
      migrateLegacyUserData(sourcePath, destinationPath),
      /Legacy user data verification failed/
    );
  } finally {
    fs.cp = originalCp;
  }

  assert.equal(changedDuringDestinationCopy, true);
  assert.equal(await fs.readFile(sourceFilePath, 'utf8'), 'legacy changed during verification');
  assert.equal(await fs.readFile(path.join(destinationPath, 'settings.json'), 'utf8'), 'legacy before verification');
});

test('migrateLegacyUserData removes partial install-profile copies when a merge fails', async (t) => {
  const { migrateLegacyUserData } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'legacy-profile');
  const destinationPath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.mkdir(destinationPath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'first.json'), 'first');
  await fs.writeFile(path.join(sourcePath, 'second.json'), 'second');

  const originalCp = fs.cp;
  let destinationCopyCount = 0;
  fs.cp = async function (source, destination, ...args) {
    if (path.dirname(path.resolve(destination)) === path.resolve(destinationPath)) {
      destinationCopyCount += 1;
      if (destinationCopyCount === 2) {
        await fs.mkdir(destination, { recursive: true });
        await fs.writeFile(path.join(destination, 'partial'), 'partial');
        throw new Error('simulated destination copy failure');
      }
    }
    return originalCp.call(this, source, destination, ...args);
  };
  try {
    await assert.rejects(
      migrateLegacyUserData(sourcePath, destinationPath),
      /simulated destination copy failure/
    );
  } finally {
    fs.cp = originalCp;
  }

  assert.equal(destinationCopyCount, 2);
  assert.deepEqual(await fs.readdir(destinationPath), []);
  assert.equal(await fs.readFile(path.join(sourcePath, 'first.json'), 'utf8'), 'first');
  assert.equal(await fs.readFile(path.join(sourcePath, 'second.json'), 'utf8'), 'second');
});

test('configurePackagedAppPaths warns and continues with the install profile when profile trees differ', async (t) => {
  const { configurePackagedAppPaths } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'roaming', 'JSB');
  const executablePath = path.join(root, 'install', 'JSB.exe');
  const profilePath = path.join(root, 'install', 'data', 'profile');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.mkdir(profilePath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'settings.json'), 'legacy profile contents');
  await fs.writeFile(path.join(sourcePath, 'legacy-only.json'), 'legacy-only contents');
  await fs.writeFile(path.join(profilePath, 'settings.json'), 'install profile contents');
  await fs.writeFile(path.join(profilePath, 'install-only.json'), 'install-only contents');
  const sourceBefore = new Map([
    ['settings.json', await fs.readFile(path.join(sourcePath, 'settings.json'), 'utf8')],
    ['legacy-only.json', await fs.readFile(path.join(sourcePath, 'legacy-only.json'), 'utf8')]
  ]);
  const installBefore = new Map([
    ['settings.json', await fs.readFile(path.join(profilePath, 'settings.json'), 'utf8')],
    ['install-only.json', await fs.readFile(path.join(profilePath, 'install-only.json'), 'utf8')]
  ]);
  const setPathCalls = [];
  const app = {
    isPackaged: true,
    getPath(name) {
      assert.equal(name, 'userData');
      return sourcePath;
    },
    setPath(...args) { setPathCalls.push(args); }
  };
  const env = { execPath: executablePath, env: { TEMP: 'old-temp', TMP: 'old-tmp' } };
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await configurePackagedAppPaths(app, env);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /profile.*conflict|conflict.*profile/i);
  assert.doesNotMatch(warnings.join(' '), /legacy profile contents|legacy-only contents|install profile contents|install-only contents/);
  assert.deepEqual((await fs.readdir(sourcePath)).sort(), [...sourceBefore.keys()].sort());
  assert.deepEqual((await fs.readdir(profilePath)).sort(), [...installBefore.keys()].sort());
  for (const [name, contents] of sourceBefore) {
    assert.equal(await fs.readFile(path.join(sourcePath, name), 'utf8'), contents);
  }
  for (const [name, contents] of installBefore) {
    assert.equal(await fs.readFile(path.join(profilePath, name), 'utf8'), contents);
  }
  assert.deepEqual(setPathCalls, [
    ['userData', profilePath],
    ['sessionData', profilePath],
    ['downloads', path.join(root, 'install', 'data', 'downloads')],
    ['temp', path.join(root, 'install', 'data', 'temp')]
  ]);
  assert.equal(env.env.TEMP, path.join(root, 'install', 'data', 'temp'));
  assert.equal(env.env.TMP, path.join(root, 'install', 'data', 'temp'));
});

test('configurePackagedAppPaths leaves legacy data untouched when an install-relative path is not writable', async (t) => {
  const { configurePackagedAppPaths } = getApi();
  const root = await makeTempDirectory();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'roaming', 'JSB');
  const blocker = path.join(root, 'install-blocker');
  await fs.mkdir(sourcePath, { recursive: true });
  await fs.writeFile(path.join(sourcePath, 'settings.json'), 'legacy');
  await fs.writeFile(blocker, 'file blocks the install directory');
  const setPathCalls = [];
  const app = {
    isPackaged: true,
    getPath() { return sourcePath; },
    setPath(...args) { setPathCalls.push(args); }
  };

  await assert.rejects(configurePackagedAppPaths(app, {
    execPath: path.join(blocker, 'JSB.exe'),
    env: { TEMP: 'old-temp', TMP: 'old-tmp' }
  }));

  assert.deepEqual(setPathCalls, []);
  assert.equal(await fs.readFile(path.join(sourcePath, 'settings.json'), 'utf8'), 'legacy');
});
