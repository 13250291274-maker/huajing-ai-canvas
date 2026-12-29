'use strict';

const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createAutoUpdaterService } = require('../src/platform/autoUpdaterService');

function makeFakeUpdater() {
  const emitter = new EventEmitter();
  emitter.autoDownload = true;
  emitter.autoInstallOnAppQuit = true;
  emitter.allowPrerelease = false;
  emitter.allowDowngrade = true;
  emitter.channel = 'latest';
  emitter.verifyUpdateCodeSignature = true;
  emitter.calls = [];

  emitter.checkForUpdates = async () => {
    emitter.calls.push(['check', emitter.channel, emitter.allowPrerelease]);
    emitter.emit('checking-for-update');
    emitter.emit('update-available', {
      version: emitter.channel === 'beta' ? '4.0.0-beta.1' : '3.13.1',
      releaseDate: '2026-12-30T00:00:00Z',
      releaseNotes: '增量更新测试版本'
    });
  };
  emitter.downloadUpdate = async () => {
    emitter.calls.push(['download']);
    emitter.emit('download-progress', { percent: 50, transferred: 500, total: 1000, bytesPerSecond: 250 });
    emitter.emit('update-downloaded', { version: emitter.channel === 'beta' ? '4.0.0-beta.1' : '3.13.1' });
  };
  emitter.quitAndInstall = (isSilent, isForceRunAfter) => {
    emitter.calls.push(['quitAndInstall', isSilent, isForceRunAfter]);
  };
  return emitter;
}

test('未打包开发环境返回 unsupported-unpackaged 且禁止下载安装', async () => {
  const updater = makeFakeUpdater();
  const service = createAutoUpdaterService({
    app: { getVersion: () => '3.13.0', isPackaged: false },
    updater
  });

  const status = await service.checkForUpdates();
  assert.equal(status.status, 'unsupported-unpackaged');
  assert.equal(updater.calls.length, 0);
  await assert.rejects(() => service.downloadUpdate(), /仅安装包环境/);
  assert.throws(() => service.installUpdate({ preInstallBackupVerified: true }), /仅安装包环境/);
});

test('打包环境严格遵守无静默、双通道持久化、安装前冷备门禁与非静默 NSIS 升级', async () => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'hj-updater-'));
  try {
    const updater = makeFakeUpdater();
    const statusHistory = [];
    const service = createAutoUpdaterService({
      app: { getVersion: () => '3.13.0', isPackaged: true },
      userDataPath,
      updater,
      emitStatus: (s) => statusHistory.push(s.status)
    });

    assert.equal(service.getStatus().channel, 'stable');
    assert.equal(service.getStatus().signatureMode, 'unsigned-sha512');

    // 1. 切换至预览通道并持久化
    const switched = service.setChannel('preview');
    assert.equal(switched.channel, 'preview');
    assert.equal(updater.autoDownload, false);
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.equal(updater.allowPrerelease, true);
    assert.equal(updater.channel, 'beta');
    assert.equal(updater.verifyUpdateCodeSignature, false);

    // 新实例应读取持久化通道
    const reloaded = createAutoUpdaterService({
      app: { getVersion: () => '3.13.0', isPackaged: true },
      userDataPath,
      updater: makeFakeUpdater()
    });
    assert.equal(reloaded.getStatus().channel, 'preview');

    // 2. 检查更新 -> 不会自动下载
    const checked = await service.checkForUpdates();
    assert.equal(checked.status, 'available');
    assert.equal(checked.availableVersion, '4.0.0-beta.1');
    assert.deepEqual(updater.calls, [['check', 'beta', true]]);

    // 3. 用户确认下载
    const downloaded = await service.downloadUpdate();
    assert.equal(downloaded.status, 'downloaded');
    assert.equal(downloaded.progress.percent, 100);

    // 4. 未完成冷备确认时拒绝安装
    assert.throws(() => service.installUpdate({ preInstallBackupVerified: false }), /冷备确认/);

    // 5. 冷备确认后以非静默 NSIS 模式重启安装（确保保留 data/）
    const installing = service.installUpdate({ preInstallBackupVerified: true, backupId: 'snap-001' });
    assert.equal(installing.status, 'installing');
    assert.equal(installing.preInstallBackupVerified, true);
    assert.equal(installing.preInstallBackupId, 'snap-001');
    assert.deepEqual(updater.calls.at(-1), ['quitAndInstall', false, true]);
    assert.ok(statusHistory.includes('downloading'));
    assert.ok(statusHistory.includes('downloaded'));
  } finally {
    fs.rmSync(userDataPath, { recursive: true, force: true });
  }
});

test('预览版本号默认进入 preview 通道，拒绝非法通道名', () => {
  const service = createAutoUpdaterService({
    app: { getVersion: () => '4.0.0-beta.1', isPackaged: true },
    updater: makeFakeUpdater()
  });
  assert.equal(service.getStatus().channel, 'preview');
  assert.throws(() => service.setChannel('nightly'), /不支持的更新通道/);
});

test('主进程 IPC 与预加载桥接严格按 canvas 发送方门禁暴露更新与诊断包接口', () => {
  const root = path.join(__dirname, '..');
  const mainSrc = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(root, 'src', 'preload-canvas.js'), 'utf8');
  const builderYml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8');

  for (const ch of [
    'jsb:updater:get-status',
    'jsb:updater:set-channel',
    'jsb:updater:check',
    'jsb:updater:download',
    'jsb:updater:install',
    'jsb:diagnostics:export-bundle'
  ]) {
    const escaped = ch.replace(/[:]/g, '\\:');
    assert.match(mainSrc, new RegExp(`handleChannel\\('${escaped}'[\\s\\S]{0,120}assertCanvasSender\\(event\\)`));
    assert.ok(preloadSrc.includes(ch), `preload-canvas.js must expose ${ch}`);
  }
  assert.match(mainSrc, /configureLocalCrashReporter\(/);
  assert.match(builderYml, /electronLanguages:/);
  assert.match(builderYml, /provider:\s*github/);
});
