'use strict';

/**
 * P1 迁移注册表与潜伏缺陷回归测试：
 * 1. 验证 workbenchDb 版本化迁移注册表顺序、全量建表与 v4 -> v8 增量升级回填；
 * 2. 回归验证 P0 ESLint 暴露的 3 处潜伏 ReferenceError 修复（abort、documentObject、message）。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const migrationsUrl = pathToFileURL(
  path.join(ROOT, 'renderer', 'canvas', 'workbench', 'storage', 'migrations', 'index.mjs')
).href;
const workbenchDbUrl = pathToFileURL(
  path.join(ROOT, 'renderer', 'canvas', 'workbench', 'storage', 'workbenchDb.mjs')
).href;

test('workbench 迁移注册表版本号严格递增且覆盖 v1–v8 全部表结构', async () => {
  const { WORKBENCH_MIGRATIONS } = await import(migrationsUrl);
  const versions = WORKBENCH_MIGRATIONS.map((m) => m.version);
  assert.deepEqual(versions, [1, 5, 6, 7, 8]);
  for (let i = 1; i < versions.length; i += 1) {
    assert.ok(versions[i] > versions[i - 1], 'migration versions must be strictly ascending');
  }
});

test('workbench 迁移注册表支持全新 v8 建库及 v4 -> v8 增量升级并回填 refinementJobs.updatedAt', async () => {
  const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
  const { createWorkbenchDb } = await import(workbenchDbUrl);

  const idb = new IDBFactory();

  // 先建立模拟的 v4 旧库，写入一条缺少 updatedAt 的 refinementJobs 记录
  await new Promise((resolve, reject) => {
    const req = idb.open('huajing-workbench', 4);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('refinementJobs', { keyPath: 'jobId' });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('refinementJobs', 'readwrite');
      tx.objectStore('refinementJobs').put({
        jobId: 'job-legacy-v4',
        createdAt: 1700000123000,
        status: 'ready'
      });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  // 通过 workbenchDb 升级到 v8
  const wb = createWorkbenchDb({ indexedDB: idb, idbKeyRange: IDBKeyRange });
  try {
    const legacy = await wb.getRefinementJob('job-legacy-v4');
    assert.ok(legacy, '旧版精修作业记录升级后必须保留');
    assert.equal(legacy.updatedAt, 1700000123000, 'v4 -> v5 迁移应从 createdAt 回填 updatedAt');

    // 验证 v7/v8 新建表可正常读写
    const recipe = await wb.saveCreationRecipe({ recipeId: 'rcp-mig-1', name: '迁移测试配方' });
    assert.equal(recipe.recipeId, 'rcp-mig-1');
    const layer = await wb.saveTextLayer({ layerId: 'tl-mig-1', projectId: 'proj-1', targetKey: 't1', text: '标题' });
    assert.equal(layer.layerId, 'tl-mig-1');
  } finally {
    await wb.close();
  }
});

test('回归：galleryCatalogRepo.findStaleProjectIndexes 读取失败时经由 abort 正常拒绝而不抛 ReferenceError', async () => {
  const { createGalleryCatalogRepository } = await import(
    pathToFileURL(
      path.join(ROOT, 'renderer', 'canvas', 'workbench', 'storage', 'repositories', 'galleryCatalogRepo.mjs')
    ).href
  );

  let abortedWith = null;
  const fakeRunTransaction = async (_dbPromise, _stores, _mode, work) => {
    const fakeStore = {
      get() {
        const req = { onsuccess: null, onerror: null, error: new Error('IDB_READ_BOOM') };
        queueMicrotask(() => req.onerror?.());
        return req;
      }
    };
    const fakeTx = { objectStore: () => fakeStore };
    const abort = (err) => { abortedWith = err; };
    work(fakeTx, abort);
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (abortedWith) throw abortedWith;
    return { result: [] };
  };

  const repo = createGalleryCatalogRepository({
    databasePromise: Promise.resolve({}),
    idbKeyRange: null,
    runTransaction: fakeRunTransaction,
    RESULT_INDEX_VERSION: 2,
    SHA256_PATTERN: /^[0-9a-f]{64}$/,
    SAFE_STORED_ID: /^[A-Za-z0-9_-]+$/,
    resultIndexProjectKey: (id) => `project:${id}`,
    loadProjectBatches: () => {},
    assertProjectIndexSummaries: (items) => items,
    assertProjectResultIndexEntries: () => [],
    assertThumbnailCacheKey: () => {},
    assertThumbnailCacheMetadata: () => {},
    assertStoredId: (v) => v,
    assertPlainRecord: (v) => v,
    assertFavoriteRecord: () => {},
    assertCollectionRecord: () => {},
    validatePatch: () => {},
    namedStoreError: (name, msg) => Object.assign(new Error(msg), { name }),
    collectionFavoriteKey: () => '',
    favoriteUseKey: () => '',
    favoriteBlockers: () => [],
    readFavoriteBlockerData: () => {}
  });

  await assert.rejects(
    () => repo.findStaleProjectIndexes([{ id: 'proj-1', updatedAt: 100 }]),
    /IDB_READ_BOOM/
  );
  assert.equal(abortedWith?.message, 'IDB_READ_BOOM');
});

test('回归：bootstrap 导出配方不再引用未定义的 documentObject，且 taskScheduler 异常处理不再引用未定义的 message', () => {
  const bootstrapSrc = fs.readFileSync(
    path.join(ROOT, 'renderer', 'canvas', 'workbench', 'bootstrap.mjs'),
    'utf8'
  );
  assert.doesNotMatch(bootstrapSrc, /\bdocumentObject\b/);

  const schedulerSrc = fs.readFileSync(
    path.join(ROOT, 'background-src', 'background', 'taskScheduler.js'),
    'utf8'
  );
  assert.doesNotMatch(schedulerSrc, /message\.type==="TASK_ERROR"\s*&&\s*RESULT_RECOVERY_REASONS\.has\(message\.reason\)/);
  assert.match(schedulerSrc, /RESULT_RECOVERY_REASONS\.has\(reason\)/);
});
