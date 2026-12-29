'use strict';

/**
 * 画境 AI 画布 主进程自动更新服务（P2 / 3.13.0）。
 *
 * 硬约束：
 * - 支持 stable（正式版）与 preview（预览版）双通道，通道配置保存在便携 data/profile 中；
 * - 严格禁止静默下载与静默安装（autoDownload=false, autoInstallOnAppQuit=false），
 *   必须由用户显式确认下载、确认安装；
 * - 按 D3 决策：4.0 正式版前暂用无签名 sha512 完整性校验模式（latest.yml + blockmap），
 *   安装前必须完成一次冷备确认，且保持非静默 NSIS 升级以触发 installer.nsh 的 data 原子保留。
 */

const fs = require('node:fs');
const path = require('node:path');
const { isPreviewRelease } = require('./installDataPaths');

const VALID_CHANNELS = new Set(['stable', 'preview']);
const CONFIG_FILENAME = 'updater-config.json';

function normalizeChannel(value, fallback = 'stable') {
  return VALID_CHANNELS.has(value) ? value : fallback;
}

function defaultChannelForVersion(version) {
  return isPreviewRelease(version) || /-(?:alpha|beta|rc|preview)\b/i.test(String(version || ''))
    ? 'preview'
    : 'stable';
}

function summarizeReleaseNotes(notes) {
  if (typeof notes === 'string') return notes.slice(0, 4000);
  if (Array.isArray(notes)) {
    return notes
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const title = item.version ? `v${item.version}` : '';
          const body = typeof item.note === 'string' ? item.note : '';
          return [title, body].filter(Boolean).join(': ');
        }
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .slice(0, 4000);
  }
  return '';
}

function loadDefaultUpdater() {
  try {
    const mod = require('electron-updater');
    return mod?.autoUpdater || null;
  } catch {
    return null;
  }
}

function createAutoUpdaterService({
  app,
  userDataPath,
  updater: injectedUpdater,
  emitStatus = () => {},
  now = () => Date.now()
} = {}) {
  const currentVersion = typeof app?.getVersion === 'function' ? app.getVersion() : '0.0.0';
  const isPackaged = Boolean(app?.isPackaged);
  const defaultChannel = defaultChannelForVersion(currentVersion);
  const configPath = userDataPath ? path.join(userDataPath, CONFIG_FILENAME) : null;

  function readSavedChannel() {
    if (!configPath) return defaultChannel;
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return normalizeChannel(parsed?.channel, defaultChannel);
    } catch {
      return defaultChannel;
    }
  }

  function writeSavedChannel(channel) {
    if (!configPath) return;
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      const tmp = `${configPath}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ channel, updatedAt: now() }, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, configPath);
    } catch {
      /* 忽略非关键持久化失败 */
    }
  }

  let updater = injectedUpdater !== undefined ? injectedUpdater : null;
  let boundUpdater = false;

  const state = {
    status: 'idle', // idle | checking | available | not-available | downloading | downloaded | installing | error | unsupported-unpackaged
    currentVersion,
    channel: readSavedChannel(),
    isPackaged,
    signatureMode: 'unsigned-sha512',
    availableVersion: null,
    releaseDate: null,
    releaseNotes: '',
    progress: null,
    lastCheckedAt: null,
    preInstallBackupVerified: false,
    preInstallBackupId: null,
    error: null
  };

  function snapshot() {
    return {
      ...state,
      progress: state.progress ? { ...state.progress } : null
    };
  }

  function setState(patch) {
    Object.assign(state, patch);
    try {
      emitStatus(snapshot());
    } catch {
      /* 渲染进程可能已关闭 */
    }
    return snapshot();
  }

  function configureUpdaterChannel(targetUpdater, channel) {
    if (!targetUpdater) return;
    targetUpdater.autoDownload = false;
    targetUpdater.autoInstallOnAppQuit = false;
    targetUpdater.allowDowngrade = false;
    targetUpdater.allowPrerelease = channel === 'preview';
    targetUpdater.channel = channel === 'preview' ? 'beta' : 'latest';
    // D3 已拍板：4.0 正式版前采用无签名 sha512 校验模式，不强制 Windows Authenticode 证书
    targetUpdater.verifyUpdateCodeSignature = false;
  }

  function ensureUpdater() {
    if (!updater && injectedUpdater === undefined) {
      updater = loadDefaultUpdater();
    }
    if (!updater) return null;
    configureUpdaterChannel(updater, state.channel);

    if (!boundUpdater && typeof updater.on === 'function') {
      boundUpdater = true;
      updater.on('checking-for-update', () => {
        setState({ status: 'checking', error: null, progress: null });
      });
      updater.on('update-available', (info) => {
        setState({
          status: 'available',
          availableVersion: typeof info?.version === 'string' ? info.version : null,
          releaseDate: typeof info?.releaseDate === 'string' ? info.releaseDate : null,
          releaseNotes: summarizeReleaseNotes(info?.releaseNotes),
          lastCheckedAt: now(),
          progress: null,
          preInstallBackupVerified: false,
          preInstallBackupId: null,
          error: null
        });
      });
      updater.on('update-not-available', () => {
        setState({
          status: 'not-available',
          availableVersion: null,
          releaseDate: null,
          releaseNotes: '',
          lastCheckedAt: now(),
          progress: null,
          error: null
        });
      });
      updater.on('download-progress', (info) => {
        setState({
          status: 'downloading',
          progress: {
            percent: Number.isFinite(Number(info?.percent)) ? Math.max(0, Math.min(100, Number(info.percent))) : 0,
            transferred: Math.max(0, Number(info?.transferred) || 0),
            total: Math.max(0, Number(info?.total) || 0),
            bytesPerSecond: Math.max(0, Number(info?.bytesPerSecond) || 0)
          },
          error: null
        });
      });
      updater.on('update-downloaded', (info) => {
        setState({
          status: 'downloaded',
          availableVersion: typeof info?.version === 'string' ? info.version : state.availableVersion,
          releaseDate: typeof info?.releaseDate === 'string' ? info.releaseDate : state.releaseDate,
          releaseNotes: info?.releaseNotes ? summarizeReleaseNotes(info.releaseNotes) : state.releaseNotes,
          progress: { percent: 100, transferred: state.progress?.total || 0, total: state.progress?.total || 0, bytesPerSecond: 0 },
          error: null
        });
      });
      updater.on('error', (err) => {
        setState({
          status: 'error',
          error: err instanceof Error ? err.message : String(err || '自动更新发生未知错误')
        });
      });
    }

    return updater;
  }

  function getStatus() {
    return snapshot();
  }

  function setChannel(nextChannel) {
    if (!VALID_CHANNELS.has(nextChannel)) {
      throw new TypeError(`不支持的更新通道：${String(nextChannel)}（仅支持 stable / preview）`);
    }
    if (state.status === 'downloading' || state.status === 'installing') {
      throw new Error('当前正在下载或安装更新，无法切换更新通道。');
    }
    writeSavedChannel(nextChannel);
    const active = ensureUpdater();
    if (active) configureUpdaterChannel(active, nextChannel);
    return setState({
      channel: nextChannel,
      status: 'idle',
      availableVersion: null,
      releaseDate: null,
      releaseNotes: '',
      progress: null,
      preInstallBackupVerified: false,
      preInstallBackupId: null,
      error: null
    });
  }

  async function checkForUpdates() {
    if (!isPackaged) {
      return setState({
        status: 'unsupported-unpackaged',
        lastCheckedAt: now(),
        error: '当前为本地源码开发模式，仅正式或预览安装包支持应用内增量更新。'
      });
    }
    const active = ensureUpdater();
    if (!active || typeof active.checkForUpdates !== 'function') {
      return setState({
        status: 'error',
        lastCheckedAt: now(),
        error: '未找到可用的自动更新器模块（electron-updater）。'
      });
    }
    setState({ status: 'checking', error: null, progress: null });
    try {
      await active.checkForUpdates();
      return snapshot();
    } catch (error) {
      return setState({
        status: 'error',
        lastCheckedAt: now(),
        error: error instanceof Error ? error.message : String(error || '检查更新失败')
      });
    }
  }

  async function downloadUpdate() {
    if (!isPackaged) {
      throw new Error('仅安装包环境支持下载更新。');
    }
    if (state.status !== 'available') {
      throw new Error('当前没有可供下载的新版本，请先检查更新。');
    }
    const active = ensureUpdater();
    if (!active || typeof active.downloadUpdate !== 'function') {
      throw new Error('未找到可用的自动更新器模块。');
    }
    setState({ status: 'downloading', error: null, progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 } });
    try {
      await active.downloadUpdate();
      return snapshot();
    } catch (error) {
      return setState({
        status: 'error',
        error: error instanceof Error ? error.message : String(error || '下载更新包失败')
      });
    }
  }

  function installUpdate({ preInstallBackupVerified = false, backupId = null } = {}) {
    if (!isPackaged) {
      throw new Error('仅安装包环境支持安装更新。');
    }
    if (state.status !== 'downloaded') {
      throw new Error('更新包尚未下载完成，无法执行安装。');
    }
    if (preInstallBackupVerified !== true) {
      throw new Error('安全门禁：安装更新前必须先完成一次冷备确认，防止升级中断导致数据丢失。');
    }
    const active = ensureUpdater();
    if (!active || typeof active.quitAndInstall !== 'function') {
      throw new Error('未找到可用的自动更新器模块。');
    }
    setState({
      status: 'installing',
      preInstallBackupVerified: true,
      preInstallBackupId: typeof backupId === 'string' && backupId.trim() ? backupId.trim() : null,
      error: null
    });
    // isSilent=false 保持辅助式 NSIS 向导，确保 installer.nsh 的 data 原子搬迁与回滚逻辑完整生效
    active.quitAndInstall(false, true);
    return snapshot();
  }

  return Object.freeze({
    getStatus,
    setChannel,
    checkForUpdates,
    downloadUpdate,
    installUpdate
  });
}

module.exports = {
  createAutoUpdaterService,
  defaultChannelForVersion,
  normalizeChannel,
  summarizeReleaseNotes
};
