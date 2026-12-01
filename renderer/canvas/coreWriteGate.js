(function (global) {
  "use strict";

  const CORE_DATABASE_NAME = "gpt-node-canvas";
  const WORKBENCH_DATABASE_NAME = "huajing-workbench";
  const LOCK_KEY = "jsb.workbench.portable-transfer-lock.v1";
  const ACTIVE_STATUSES = new Set(["in_progress", "blocked"]);
  const TERMINAL_STATUSES = new Set(["complete", "abandoned"]);

  function invalidStateError(message) {
    if (typeof global.DOMException === "function") return new global.DOMException(message, "InvalidStateError");
    const error = new Error(message);
    error.name = "InvalidStateError";
    return error;
  }

  function createCoreWriteGate({
    IDBDatabase = global.IDBDatabase,
    storage = global.localStorage,
    startupPending = false
  } = {}) {
    if (!IDBDatabase?.prototype || typeof IDBDatabase.prototype.transaction !== "function") {
      throw new TypeError("IndexedDB 数据库接口不可用。");
    }
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function"
      || typeof storage.removeItem !== "function") {
      throw new TypeError("无法建立持久的画布写入锁。");
    }

    const prototype = IDBDatabase.prototype;
    const originalTransaction = prototype.transaction;
    let pendingWriteCount = 0;
    let startupBlocked = Boolean(startupPending);
    let forcedClosed = false;
    let startupError = null;
    let permitDepth = 0;
    let ready = Promise.resolve({ status: startupPending ? "pending" : "idle" });
    const idleWaiters = new Set();

    function readMarker() {
      try {
        const value = storage.getItem(LOCK_KEY);
        if (value === null || value === "") return null;
        const marker = JSON.parse(value);
        if (!marker || typeof marker !== "object" || typeof marker.transferId !== "string"
          || !["pending", "active"].includes(marker.phase)) return { transferId: "<invalid-lock>", phase: "invalid" };
        return marker;
      } catch (error) {
        forcedClosed = true;
        startupError = error;
        return { transferId: "<unreadable-lock>", phase: "invalid" };
      }
    }

    function isLocked() {
      return startupBlocked || forcedClosed || readMarker() !== null;
    }

    function resolveIdleWaiters() {
      if (pendingWriteCount !== 0) return;
      for (const resolve of idleWaiters) resolve();
      idleWaiters.clear();
    }

    function track(transaction) {
      if (typeof transaction?.addEventListener !== "function") {
        forcedClosed = true;
        throw invalidStateError("无法确认画布写事务是否已完成；备份写锁保持关闭。");
      }
      pendingWriteCount += 1;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        pendingWriteCount = Math.max(0, pendingWriteCount - 1);
        resolveIdleWaiters();
      };
      transaction.addEventListener("complete", done, { once: true });
      transaction.addEventListener("abort", done, { once: true });
      return transaction;
    }

    const guardedTransaction = function guardedCoreTransaction(...args) {
      const isCoreDatabase = this?.name === CORE_DATABASE_NAME;
      const transactionOptions = args[1];
      const mode = typeof transactionOptions === "string" ? transactionOptions : transactionOptions?.mode;
      if (!isCoreDatabase || mode !== "readwrite") return Reflect.apply(originalTransaction, this, args);
      if (isLocked() && permitDepth === 0) {
        throw invalidStateError("画布资料正在备份或恢复，当前写入已暂停。");
      }
      const transaction = Reflect.apply(originalTransaction, this, args);
      return permitDepth === 0 ? track(transaction) : transaction;
    };
    prototype.transaction = guardedTransaction;

    function waitForIdle() {
      if (pendingWriteCount === 0) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.add(resolve));
    }

    function setMarker(transferId, phase) {
      if (typeof transferId !== "string" || !transferId.trim()) throw new TypeError("转移编号无效。");
      const current = readMarker();
      if (current && current.transferId !== transferId) throw invalidStateError("已有便携转移锁；请先处理原转移。");
      if (current?.phase === "active" && phase === "pending") return transferId;
      storage.setItem(LOCK_KEY, JSON.stringify({ transferId, phase }));
      const stored = readMarker();
      if (stored?.transferId !== transferId || stored.phase !== phase) throw invalidStateError("无法确认便携转移锁已持久保存。");
      forcedClosed = false;
      return transferId;
    }

    function begin(transferId) {
      if (startupBlocked) throw invalidStateError("画布转移日志尚未核对，不能开始新的备份或恢复。");
      setMarker(transferId, "pending");
      return waitForIdle();
    }

    function adopt(transferId) {
      if (startupBlocked) throw invalidStateError("画布转移日志尚未核对，不能继续备份或恢复。");
      setMarker(transferId, "active");
      return waitForIdle();
    }

    function confirmStarted(transferId) {
      if (startupBlocked || readMarker()?.transferId !== transferId) throw invalidStateError("无法确认当前便携转移锁。");
      setMarker(transferId, "active");
      return true;
    }

    function removeMarker(transferId) {
      if (readMarker()?.transferId !== transferId) throw invalidStateError("便携转移锁编号不匹配，已保留锁。");
      storage.removeItem(LOCK_KEY);
      if (readMarker() !== null) {
        forcedClosed = true;
        throw invalidStateError("无法确认便携转移锁已清除。");
      }
      forcedClosed = false;
    }

    function releaseRejectedBegin(transferId) {
      if (readMarker()?.phase !== "pending") throw invalidStateError("BEGIN 已确认或状态不明，已保留便携转移锁。");
      removeMarker(transferId);
      return true;
    }

    function releaseTerminal(transferId, status) {
      if (!TERMINAL_STATUSES.has(status)) throw invalidStateError("转移日志尚未进入终态，已保留画布写锁。");
      removeMarker(transferId);
      return true;
    }

    function withPortableWritePermit(transferId, work) {
      if (typeof work !== "function") throw new TypeError("便携写入许可需要同步回调。");
      const marker = readMarker();
      if (marker?.transferId !== transferId || marker.phase !== "active" || startupBlocked || forcedClosed) {
        throw invalidStateError("便携写入许可与当前转移锁不匹配。");
      }
      permitDepth += 1;
      try {
        return work();
      } finally {
        permitDepth -= 1;
      }
    }

    function failClosed(error) {
      startupBlocked = false;
      forcedClosed = true;
      startupError = error instanceof Error ? error : new Error(String(error || "转移日志读取失败。"));
      return { status: "unavailable", error: startupError.message };
    }

    function reconcileJournal({ records = [], active = null } = {}) {
      if (!Array.isArray(records)) throw new TypeError("转移日志记录无效。");
      const activeRecords = records.filter((record) => ACTIVE_STATUSES.has(record?.status));
      if (activeRecords.length > 1 || (active && activeRecords[0]?.transferId !== active.transferId)) {
        return failClosed(new Error("转移日志存在冲突，已保留画布写锁。"));
      }
      const activeRecord = activeRecords[0] || active;
      const marker = readMarker();
      if (activeRecord) {
        if (typeof activeRecord.transferId !== "string" || (marker && marker.transferId !== activeRecord.transferId)) {
          return failClosed(new Error("转移日志与本机写锁不匹配，已保留画布写锁。"));
        }
        if (!marker || marker.phase === "pending") setMarker(activeRecord.transferId, "active");
        startupBlocked = false;
        forcedClosed = false;
        return { status: "active", transfer: activeRecord };
      }
      if (marker) {
        const matchingRecord = records.find((record) => record?.transferId === marker.transferId);
        if (matchingRecord && TERMINAL_STATUSES.has(matchingRecord.status)) {
          try { removeMarker(marker.transferId); } catch (error) { return failClosed(error); }
          startupBlocked = false;
          return { status: "terminal-cleared", transfer: matchingRecord };
        }
        if (marker.phase === "pending" && !matchingRecord && activeRecords.length === 0) {
          try { removeMarker(marker.transferId); } catch (error) { return failClosed(error); }
          startupBlocked = false;
          forcedClosed = false;
          return { status: "pending-cleared", transfer: null };
        }
        if (marker.phase !== "active" || !matchingRecord || !TERMINAL_STATUSES.has(matchingRecord.status)) {
          return failClosed(new Error("转移日志未能确认终态，已保留画布写锁。"));
        }
      }
      startupBlocked = false;
      forcedClosed = false;
      startupError = null;
      return { status: "idle", transfer: null };
    }

    function getStatus() {
      const marker = readMarker();
      return {
        locked: startupBlocked || forcedClosed || marker !== null,
        startupPending: startupBlocked,
        transferId: marker?.transferId || null,
        phase: marker?.phase || null,
        pendingWriteCount,
        error: startupError?.message || null
      };
    }

    function dispose() {
      if (prototype.transaction === guardedTransaction) prototype.transaction = originalTransaction;
    }

    return Object.freeze({
      lockKey: LOCK_KEY,
      begin,
      adopt,
      confirmStarted,
      releaseRejectedBegin,
      releaseTerminal,
      withPortableWritePermit,
      failClosed,
      reconcileJournal,
      setReady: (value) => { ready = Promise.resolve(value); return ready; },
      get ready() { return ready; },
      dispose,
      getPendingWriteCount: () => pendingWriteCount,
      getStatus
    });
  }

  function readExistingWorkbenchJournal(indexedDB = global.indexedDB) {
    if (!indexedDB || typeof indexedDB.open !== "function" || typeof indexedDB.databases !== "function") {
      return Promise.reject(new Error("无法确认工作台转移日志状态。"));
    }
    return Promise.resolve(indexedDB.databases()).then((databases) => {
      const info = databases?.find?.((entry) => entry?.name === WORKBENCH_DATABASE_NAME);
      if (!info) return { records: [], active: null };
      return new Promise((resolve, reject) => {
        let request;
        let settled = false;
        const fail = (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        try { request = indexedDB.open(WORKBENCH_DATABASE_NAME); } catch (error) { fail(error); return; }
        request.onupgradeneeded = () => {
          try { request.transaction?.abort(); } catch {}
          fail(new Error("工作台数据库在读取转移日志时发生变化。"));
        };
        request.onerror = () => fail(request.error || new Error("读取工作台转移日志失败。"));
        request.onblocked = () => fail(new Error("工作台转移日志被其他窗口占用。"));
        request.onsuccess = () => {
          if (settled) { request.result?.close?.(); return; }
          const database = request.result;
          if (!database.objectStoreNames?.contains?.("transferJournal")) {
            settled = true;
            database.close();
            resolve({ records: [], active: null });
            return;
          }
          let transaction;
          let rows;
          try {
            transaction = database.transaction("transferJournal", "readonly");
            const read = transaction.objectStore("transferJournal").getAll();
            read.onsuccess = () => { rows = read.result; };
            read.onerror = () => { try { transaction.abort(); } catch {} };
          } catch (error) {
            database.close();
            fail(error);
            return;
          }
          transaction.oncomplete = () => {
            if (settled) return;
            settled = true;
            database.close();
            if (!Array.isArray(rows) || rows.some((record) => !record || typeof record.transferId !== "string"
              || ![...ACTIVE_STATUSES, ...TERMINAL_STATUSES].includes(record.status))) {
              reject(new Error("工作台转移日志内容无效。"));
              return;
            }
            const activeRecords = rows.filter((record) => ACTIVE_STATUSES.has(record.status));
            if (activeRecords.length > 1) {
              reject(new Error("工作台转移日志存在多个活动记录。"));
              return;
            }
            resolve({ records: rows, active: activeRecords[0] || null });
          };
          transaction.onabort = () => {
            database.close();
            fail(transaction.error || new Error("读取工作台转移日志失败。"));
          };
        };
      });
    });
  }

  function installCoreWriteGate({ indexedDB = global.indexedDB, IDBDatabase = global.IDBDatabase, storage = global.localStorage } = {}) {
    const gate = createCoreWriteGate({ IDBDatabase, storage, startupPending: true });
    gate.setReady(readExistingWorkbenchJournal(indexedDB)
      .then((journal) => gate.reconcileJournal(journal))
      .catch((error) => gate.failClosed(error)));
    return gate;
  }

  const api = Object.freeze({ createCoreWriteGate, installCoreWriteGate, readExistingWorkbenchJournal, lockKey: LOCK_KEY });
  global.__jsbCoreWriteGateApi = api;
  let storage;
  try { storage = global.localStorage; } catch {}
  if (global.indexedDB && global.IDBDatabase && !global.__jsbCoreWriteGate) {
    try {
      if (!storage) throw new Error("无法建立持久的画布写入锁。");
      global.__jsbCoreWriteGate = installCoreWriteGate({ storage });
    } catch (error) {
      try {
        global.__jsbCoreWriteGate = createCoreWriteGate({
          IDBDatabase: global.IDBDatabase,
          storage: { getItem: () => "<unreadable-lock>", setItem() { throw error; }, removeItem() { throw error; } },
          startupPending: true
        });
        global.__jsbCoreWriteGate.failClosed(error);
      } catch {
      global.__jsbCoreWriteGate = {
        ready: Promise.resolve({ status: "unavailable", error: error?.message || "Core 写锁初始化失败。" }),
        getStatus: () => ({ locked: true, startupPending: false, transferId: null, error: error?.message || "Core 写锁初始化失败。" })
      };
      }
    }
  }
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
