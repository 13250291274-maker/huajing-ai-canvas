'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createEvent } = require('./event');

/** 单区数据文件的最大自动备份份数，用于损坏自愈时可回溯。 */
const MAX_BACKUPS = 3;

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function selectedKeys(keys, values) {
  if (keys == null) return Object.keys(values);
  if (typeof keys === 'string') return [keys];
  if (Array.isArray(keys)) return keys;
  if (typeof keys === 'object') return Object.keys(keys);
  return [];
}

function selectValues(keys, values) {
  const result = {};
  if (keys == null) return clone(values);

  if (Array.isArray(keys) || typeof keys === 'string') {
    for (const key of selectedKeys(keys, values)) {
      if (Object.hasOwn(values, key)) result[key] = clone(values[key]);
    }
    return result;
  }

  if (typeof keys === 'object') {
    for (const [key, fallback] of Object.entries(keys)) {
      result[key] = Object.hasOwn(values, key) ? clone(values[key]) : clone(fallback);
    }
  }
  return result;
}

function structureError(filePath, location) {
  const error = new Error(`Storage file structure is invalid at ${location}`);
  error.name = 'StorageStructureError';
  error.code = 'JSB_STORAGE_STRUCTURE_INVALID';
  error.category = 'structure';
  error.location = location;
  error.storagePath = filePath;
  return error;
}

function isStorageObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * [FIX] 把损坏的数据文件改名留档，避免应用因 JSON 解析失败而永久无法启动。
 * 改名失败时停用写入，避免后续保存覆盖原始损坏文件。
 */
async function quarantineCorruptFile(filePath, error) {
  console.error('JSB storage file is corrupted, rebuilding from empty state:', error);
  try {
    await fs.rename(filePath, `${filePath}.corrupt-${Date.now()}`);
    return true;
  } catch {
    return false;
  }
}

class DesktopStorage {
  constructor(filePath) {
    this.filePath = filePath;
    this.changed = createEvent();
    this.data = { local: {}, session: {} };
    this.writeQueue = Promise.resolve();
    this.acceptingWrites = true;
    this.readOnlyError = null;
    this.ready = this.#load();
    this.local = this.#area('local', true);
    // 注意：与 Chrome 的 storage.session（仅内存）不同，桌面版 session 区同样落盘。
    // 后台队列快照（jsbSchedulerSnapshot）、限流冷却等都依赖它做跨启动恢复，
    // 因此这里有意保持 persist=true，不要改成 false。
    this.session = this.#area('session', true);
    this.onChanged = {
      addListener: (listener) => this.changed.addListener(listener),
      removeListener: (listener) => this.changed.removeListener(listener),
      hasListener: (listener) => this.changed.hasListener(listener)
    };
  }

  #area(name, persist) {
    return {
      get: async (keys = null) => {
        await this.ready;
        return selectValues(keys, this.data[name]);
      },
      set: (items) => this.#enqueueMutation(async () => {
        await this.ready;
        if (!items || typeof items !== 'object' || Array.isArray(items)) {
          throw new TypeError('Storage.set expects an object');
        }
        const current = this.data[name];
        const next = { ...current };
        const changes = {};
        for (const [key, value] of Object.entries(items)) {
          const previousValue = current[key];
          const nextValue = clone(value);
          if (JSON.stringify(previousValue) !== JSON.stringify(nextValue)) {
            next[key] = nextValue;
            changes[key] = { oldValue: clone(previousValue), newValue: clone(nextValue) };
          }
        }
        if (Object.keys(changes).length === 0) return;
        if (persist) await this.#save({ ...this.data, [name]: next });
        this.data[name] = next;
        this.changed.emit(changes, name);
      }),
      remove: (keys) => this.#enqueueMutation(async () => {
        await this.ready;
        const current = this.data[name];
        const next = { ...current };
        const changes = {};
        for (const key of selectedKeys(keys, current)) {
          if (!Object.hasOwn(current, key)) continue;
          changes[key] = { oldValue: clone(current[key]) };
          delete next[key];
        }
        if (Object.keys(changes).length === 0) return;
        if (persist) await this.#save({ ...this.data, [name]: next });
        this.data[name] = next;
        this.changed.emit(changes, name);
      }),
      clear: () => this.#enqueueMutation(async () => {
        await this.ready;
        const current = this.data[name];
        const changes = {};
        for (const [key, value] of Object.entries(current)) {
          changes[key] = { oldValue: clone(value) };
        }
        if (Object.keys(changes).length === 0) return;
        if (persist) await this.#save({ ...this.data, [name]: {} });
        this.data[name] = {};
        this.changed.emit(changes, name);
      })
    };
  }

  #enqueueMutation(operation) {
    if (!this.acceptingWrites) return Promise.reject(new Error('Storage is closed; writes are not accepted'));
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await this.ready;
        if (this.readOnlyError) throw this.readOnlyError;
        return operation();
      });
    return this.writeQueue;
  }

  async close() {
    this.acceptingWrites = false;
    await this.ready;
    await this.writeQueue.catch(() => undefined);
  }

  async #load() {
    let text;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    let stored;
    try {
      stored = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // [FIX] JSON 损坏时不再 rethrow，否则应用永久无法启动。
      const quarantined = await quarantineCorruptFile(this.filePath, error);
      if (!quarantined) {
        this.readOnlyError = new Error(`Storage file is corrupt and could not be quarantined; writes are disabled: ${this.filePath}`);
        console.error(this.readOnlyError.message);
      }
      this.data = { local: {}, session: {} };
      return;
    }

    if (!isStorageObject(stored)) throw structureError(this.filePath, '$');
    if (Object.keys(stored).length === 0) return;
    if (!Object.hasOwn(stored, 'local')) throw structureError(this.filePath, '$.local');
    if (!isStorageObject(stored.local)) throw structureError(this.filePath, '$.local');
    if (!Object.hasOwn(stored, 'session')) throw structureError(this.filePath, '$.session');
    if (!isStorageObject(stored.session)) throw structureError(this.filePath, '$.session');
    this.data = stored;
  }

  /**
   * 把候选状态落盘。调用方在成功后才提交内存状态和变更通知。
   */
  async #save(data) {
    const snapshot = JSON.stringify(data);
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.tmp`;
    await fs.writeFile(tempPath, snapshot, 'utf8');
    await fs.rename(tempPath, this.filePath);
    await this.#rotateBackup();
  }

  /** 低频自动备份：保存最近 MAX_BACKUPS 份，便于人工回溯。 */
  async #rotateBackup() {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = `${this.filePath}.bak-${stamp}`;
      await fs.copyFile(this.filePath, backupPath);
      const dir = path.dirname(this.filePath);
      const base = path.basename(this.filePath);
      const backups = (await fs.readdir(dir))
        .filter((name) => name.startsWith(`${base}.bak-`))
        .sort();
      for (const stale of backups.slice(0, Math.max(0, backups.length - MAX_BACKUPS))) {
        await fs.rm(path.join(dir, stale), { force: true });
      }
    } catch {
      /* 备份失败不影响主流程 */
    }
  }
}

module.exports = { DesktopStorage };
