'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

class DesktopAlarms {
  constructor(filePath, emit) {
    this.filePath = filePath;
    this.emit = emit;
    this.alarms = new Map();
    this.timers = new Map();
    this.callQueue = Promise.resolve();
    this.writeQueue = Promise.resolve();
  }

  async restore() {
    try {
      const stored = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
      for (const alarm of Array.isArray(stored) ? stored : []) {
        if (alarm && typeof alarm.name === 'string' && Number.isFinite(alarm.when)) {
          this.alarms.set(alarm.name, alarm);
        }
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        /* 首次启动：无历史闹钟属正常情况 */
      } else if (error instanceof SyntaxError) {
        // [FIX] JSON 损坏时不再 rethrow，否则 await alarms.restore() 会让应用永久无法启动。
        console.error('JSB alarms file is corrupted, rebuilding from empty state:', error);
        try {
          await fs.rename(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
        } catch {
          /* 无法改名时保持原文件 */
        }
        this.alarms.clear();
      } else {
        throw error;
      }
    }
    for (const alarm of this.alarms.values()) this.#schedule(alarm);
  }

  call(method, name, info = {}) {
    return this.#enqueue(() => this.#call(method, name, info));
  }

  #enqueue(operation) {
    const queued = this.callQueue
      .catch(() => undefined)
      .then(operation);
    this.callQueue = queued;
    return queued;
  }

  async #call(method, name, info = {}) {
    if (method === 'clear') {
      const alarmName = String(name);
      const previousAlarm = this.alarms.get(alarmName);
      const existed = this.alarms.delete(alarmName);
      clearTimeout(this.timers.get(alarmName));
      this.timers.delete(alarmName);
      if (existed) {
        try {
          await this.#save();
        } catch (error) {
          this.alarms.set(alarmName, previousAlarm);
          this.#schedule(previousAlarm);
          throw error;
        }
      }
      return existed;
    }
    if (method !== 'create') throw new Error('Unsupported alarm method');

    const alarmName = String(name);
    const periodMinutes = Number(info.periodInMinutes);
    const periodMsValue = periodMinutes * 60_000;
    const periodMs = Number.isFinite(periodMinutes) && periodMinutes > 0
      && Number.isFinite(periodMsValue) && periodMsValue > 0
      ? periodMsValue
      : 0;
    const when = Number.isFinite(info.when)
      ? info.when
      : Date.now() + Math.max(0, Number(info.delayInMinutes) || 0) * 60_000;
    const alarm = { name: alarmName, when, periodMs };
    const previousAlarm = this.alarms.get(alarmName);
    this.alarms.set(alarmName, alarm);
    this.#schedule(alarm);
    try {
      await this.#save();
    } catch (error) {
      clearTimeout(this.timers.get(alarmName));
      this.timers.delete(alarmName);
      if (previousAlarm) {
        this.alarms.set(alarmName, previousAlarm);
        this.#schedule(previousAlarm);
      } else {
        this.alarms.delete(alarmName);
      }
      throw error;
    }
  }

  #schedule(alarm) {
    clearTimeout(this.timers.get(alarm.name));
    const delay = Math.max(0, Math.min(alarm.when - Date.now(), 2_147_000_000));
    const timer = setTimeout(() => {
      if (this.alarms.get(alarm.name) !== alarm) return;
      if (alarm.when - Date.now() > 0) {
        this.#schedule(alarm);
        return;
      }
      this.#enqueue(() => this.#fire(alarm)).catch(() => {});
    }, delay);
    this.timers.set(alarm.name, timer);
  }

  async #fire(alarm) {
    if (this.alarms.get(alarm.name) !== alarm) return;
    try {
      this.emit({ name: alarm.name, scheduledTime: alarm.when, periodInMinutes: alarm.periodMs / 60_000 || undefined });
    } catch (error) {
      console.error('JSB alarm event failed:', error);
    }
    if (alarm.periodMs > 0) {
      alarm.when += alarm.periodMs;
      if (alarm.when <= Date.now()) alarm.when = Date.now() + alarm.periodMs;
      this.#schedule(alarm);
      await this.#save().catch(() => {});
    } else {
      this.alarms.delete(alarm.name);
      this.timers.delete(alarm.name);
      await this.#save().catch(() => {});
    }
  }

  /**
   * 串行落盘。
   * [FIX] 与 storage 同一问题：旧实现一旦写失败，writeQueue 永久停留在 rejected 状态，
   * 之后每次写入都立刻以同一个旧错误拒绝。这里在链表入口吞掉上一次的错误。
   * 本次写入的失败仍会 reject 给调用方，但不会污染下一次写入。
   */
  #save() {
    const snapshot = JSON.stringify([...this.alarms.values()]);
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        const tempPath = `${this.filePath}.tmp`;
        await fs.writeFile(tempPath, snapshot, 'utf8');
        await fs.rename(tempPath, this.filePath);
      });
    return this.writeQueue;
  }
}

module.exports = { DesktopAlarms };
