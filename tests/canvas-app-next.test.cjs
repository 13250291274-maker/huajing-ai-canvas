'use strict';

/**
 * P4（4.0.0-beta.2）画布新内核（canvas-app/）契约与行为测试：
 * - gpt-node-canvas v20 / Dexie v2 Schema 与项目导入导出无损互通
 * - 仓储原生写锁（彻底退役 IDBDatabase.prototype 猴子补丁）
 * - 原生排列、对比节点防误拖、视口裁剪、运行时桥接插件
 * - 画布状态库（多步撤销/重做、连线顺序、后台事件重载）
 * - Strangler-Fig 引擎切换策略与打包产物零漂移
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

require('fake-indexeddb/auto');

const ROOT = path.join(__dirname, '..');

async function importEsm(relPath) {
  return import(pathToFileURL(path.join(ROOT, relPath)).href);
}

test('gpt-node-canvas JSON Schema 合法且 projectSchema 无损保留未知扩展字段', async () => {
  const schemaPath = path.join(ROOT, 'canvas-app', 'schema', 'gpt-node-canvas.schema.json');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.equal(schema.properties.databaseName.const, 'gpt-node-canvas');
  assert.equal(schema.properties.dexieVersion.const, 2);
  assert.equal(schema.properties.idbVersion.const, 20);
  assert.deepEqual(Object.keys(schema.properties.stores.properties), [
    'projects', 'assets', 'runs', 'libraryItems', 'settings'
  ]);

  const projectSchema = await importEsm('canvas-app/schema/projectSchema.js');
  const record = projectSchema.validateProjectRecord({
    id: 'proj-1',
    name: '测试项目',
    customLegacyFlag: 'preserve-me',
    graph: {
      nodes: [
        { id: 'n1', kind: 'image', assetId: 'a1', position: { x: 10, y: 20 }, extraField: 42 },
        { id: 'n2', kind: 'compare', beforeAssetId: 'a1', afterAssetId: 'a2', position: { x: 300, y: 20 } }
      ],
      edges: [{ id: 'e1', source: 'n1', target: 'n2' }]
    }
  });
  assert.equal(record.customLegacyFlag, 'preserve-me');
  assert.equal(record.graph.nodes[0].extraField, 42);
  assert.deepEqual(projectSchema.collectReferencedAssetIds(record.graph), ['a1', 'a2']);

  assert.throws(() => projectSchema.validateCanvasGraph({
    nodes: [{ id: 'dup', kind: 'text' }, { id: 'dup', kind: 'text' }],
    edges: []
  }), /重复/);

  assert.throws(() => projectSchema.validateProjectExportBundle({
    format: 'wrong',
    version: 1,
    project: record
  }), /格式无效/);
});

test('CoreCanvasRepository 兼容 gpt-node-canvas v20 表索引、支持无损导出导入及原生写锁（无原型补丁）', async () => {
  const { CoreCanvasDatabase, createCoreCanvasRepository } = await importEsm('canvas-app/src/storage/coreRepository.js');
  const origTx = globalThis.IDBDatabase?.prototype?.transaction;

  const dbName = `test-gpt-node-canvas-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const database = new CoreCanvasDatabase(dbName);
  const repo = createCoreCanvasRepository({ database });

  try {
    await database.open();
    // 验证 Dexie v2 === IndexedDB v20 与全部 5 张表索引
    assert.equal(database.verno, 2);
    assert.equal(database.backendDB().version, 20);
    assert.deepEqual(
      database.tables.map((t) => t.name).sort(),
      ['assets', 'libraryItems', 'projects', 'runs', 'settings']
    );
    assert.equal(repo.getWriteGateStatus().prototypePatched, false);
    assert.equal(globalThis.IDBDatabase?.prototype?.transaction, origTx);

    // 写入资产与项目并执行无损导出/导入闭环
    const binaryBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 99, 100]);
    const assetId = await repo.saveAsset(new Blob([binaryBytes], { type: 'image/png' }), { id: 'asset-png-1' });
    const project = await repo.createProject('商业海报画布');
    const saved = await repo.mutateProject(project.id, (p) => ({
      ...p,
      graph: {
        nodes: [
          { id: 'img-1', kind: 'image', assetId, position: { x: 40, y: 60 }, legacyTag: 'keep' }
        ],
        edges: []
      }
    }));
    assert.equal(saved.graph.nodes[0].assetId, 'asset-png-1');

    const exported = await repo.exportProjectJson(project.id);
    assert.equal(exported.format, 'gpt-node-canvas');
    assert.equal(exported.version, 1);
    assert.equal(exported.assets['asset-png-1'].mimeType, 'image/png');

    const imported = await repo.importProjectJson(exported, { newProjectId: 'proj-imported-copy' });
    assert.equal(imported.id, 'proj-imported-copy');
    assert.equal(imported.graph.nodes[0].legacyTag, 'keep');
    const loadedBlob = await repo.loadAsset('asset-png-1');
    assert.deepEqual(new Uint8Array(await loadedBlob.arrayBuffer()), binaryBytes);

    // 原生仓储写锁：pauseWrites 阻止普通写入，withWritePermit 放行便携备份，resumeWrites 恢复
    const lockStatus = await repo.pauseWrites('便携备份进行中');
    assert.equal(lockStatus.locked, true);
    assert.equal(lockStatus.nativeRepositoryGate, true);

    await assert.rejects(
      () => repo.createProject('应被拦截'),
      (err) => err && err.code === 'E_CORE_WRITES_PAUSED'
    );
    await assert.rejects(
      () => repo.setSetting('theme', 'dark'),
      (err) => err && err.code === 'E_CORE_WRITES_PAUSED'
    );

    // 带 permitToken 允许受控备份写入，同时外部无 token 写入依旧被拒
    await repo.withWritePermit(async (permitToken) => {
      await repo.setSetting('portable-checkpoint', 'ok', { permitToken });
      await assert.rejects(
        () => repo.setSetting('rogue-write', 'nope'),
        (err) => err && err.code === 'E_CORE_WRITES_PAUSED'
      );
    });
    assert.equal(await repo.getSetting('portable-checkpoint'), 'ok');

    repo.resumeWrites();
    assert.equal(repo.getWriteGateStatus().locked, false);
    const createdAfterResume = await repo.createProject('恢复后新建');
    assert.equal(createdAfterResume.name, '恢复后新建');

    // 级联删除清理关联资产
    assert.equal(await repo.deleteProject(project.id), true);
    assert.equal(await repo.loadProject(project.id), undefined);
    assert.equal(await repo.loadAsset('asset-png-1'), null);
  } finally {
    await repo.close();
    await database.delete();
  }
});

test('原生插件（排列/避让、对比节点防误拖、视口裁剪、运行时桥接）行为正确且无 DOM 依赖', async () => {
  const {
    createNativeArrangePlugin,
    createNativeCompareNodePlugin,
    createNativeViewportCullingPlugin,
    createNativeRuntimeBridgePlugin
  } = await importEsm('canvas-app/src/plugins/nativePlugins.js');

  // 1. 排列与障碍避让
  const arrange = createNativeArrangePlugin({ defaultGap: 20, defaultSnapGrid: 16 });
  assert.deepEqual(arrange.snapPosition({ x: 25, y: 39 }, { enabled: true }), { x: 32, y: 32 });
  assert.deepEqual(arrange.snapPosition({ x: 25, y: 39 }, { enabled: false }), { x: 25, y: 39 });

  const nodes = [
    { id: 'obstacle', position: { x: 0, y: 0 }, width: 200, height: 200 },
    { id: 'sel-a', position: { x: 10, y: 10 }, width: 100, height: 100 },
    { id: 'sel-b', position: { x: 50, y: 20 }, width: 100, height: 100 }
  ];
  const layout = arrange.computeGridLayout(nodes, ['sel-a', 'sel-b'], { mode: 'row', avoidUnselected: true });
  assert.ok(layout.get('sel-a').x >= 220, '选中排列块应自动避让未选中障碍节点');
  assert.equal(layout.get('sel-b').x, layout.get('sel-a').x + 120);

  // 2. 对比节点滑块防误拖
  const compare = createNativeCompareNodePlugin();
  assert.equal(compare.getRatio('cmp-1'), 0.5);
  assert.equal(compare.setRatio('cmp-1', 1.8), 1);
  assert.equal(compare.setRatio('cmp-1', -0.5), 0);
  assert.equal(compare.isNodeDraggable('cmp-1'), true);
  compare.beginSliderDrag('cmp-1');
  assert.equal(compare.isNodeDraggable('cmp-1'), false);
  compare.endSliderDrag('cmp-1');
  assert.equal(compare.isNodeDraggable('cmp-1'), true);

  // 3. 视口裁剪与负载分级
  const culling = createNativeViewportCullingPlugin({ margin: 100 });
  const sceneNodes = [
    { id: 'in-view', position: { x: 100, y: 100 }, width: 200, height: 200 },
    { id: 'far-away', position: { x: 9000, y: 9000 }, width: 200, height: 200 },
    { id: 'far-selected', position: { x: 9500, y: 9500 }, width: 200, height: 200 }
  ];
  const evalRes = culling.evaluateViewport(
    sceneNodes,
    { x: 0, y: 0, zoom: 1, width: 1200, height: 800 },
    ['far-selected']
  );
  assert.deepEqual(evalRes.visibleIds, ['in-view', 'far-selected']);
  assert.deepEqual(evalRes.offscreenIds, ['far-away']);
  assert.equal(evalRes.loadLevel, 'normal');

  // 4. 运行时桥接
  const sent = [];
  let listener = null;
  const bridge = createNativeRuntimeBridgePlugin({
    sendMessage: async (msg) => { sent.push(msg); return { accepted: true }; },
    subscribe: (fn) => { listener = fn; return () => { listener = null; }; }
  });
  await bridge.runTask('p1', 't1');
  await bridge.cancelTask('p1', 't1');
  await bridge.getProviderHealth();
  assert.deepEqual(sent.map((m) => m.type), ['RUN_TASK', 'CANCEL_TASK', 'GET_PROVIDER_HEALTH']);
  const detach = bridge.attach(() => {});
  assert.equal(typeof listener, 'function');
  detach();
  assert.equal(listener, null);
});

test('canvasStore 支持初始化、节点连线、智能网格、多步撤销重做与后台持久化事件同步', async () => {
  const { CoreCanvasDatabase, createCoreCanvasRepository } = await importEsm('canvas-app/src/storage/coreRepository.js');
  const { createCanvasStore } = await importEsm('canvas-app/src/store/canvasStore.js');

  const dbName = `test-store-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const database = new CoreCanvasDatabase(dbName);
  const repository = createCoreCanvasRepository({ database });
  const store = createCanvasStore({ repository });

  try {
    const initial = await store.init();
    assert.equal(initial.projects.length, 1);
    assert.ok(initial.activeProjectId);

    const img = await store.addNode({ kind: 'image', title: '原图', position: { x: 10, y: 10 } });
    const task = await store.addNode({ kind: 'task', title: '生图', prompt: '海报', position: { x: 400, y: 10 } });
    const edgeId = await store.connectEdge({ source: img.id, target: task.id });
    assert.ok(edgeId);

    const taskAfterEdge = store.getState().activeProject.graph.nodes.find((n) => n.id === task.id);
    assert.deepEqual(taskAfterEdge.inputEdgeOrder, [edgeId]);

    // 选区排列 + 撤销/重做
    store.setSelection([img.id, task.id]);
    assert.equal(await store.arrangeSelection({ mode: 'column' }), true);
    assert.equal(store.getState().canUndo, true);

    assert.equal(await store.undo(), true);
    assert.equal(store.getState().canRedo, true);
    assert.equal(await store.redo(), true);

    // 模拟后台直接落盘 TASK_RESULT 后广播持久化事件，store 自动重载
    const activeId = store.getState().activeProjectId;
    await repository.mutateProject(activeId, (p) => ({
      ...p,
      graph: {
        ...p.graph,
        nodes: [...p.graph.nodes, { id: 'res-bg-1', kind: 'result', assetId: 'asset-bg', position: { x: 800, y: 10 } }]
      }
    }));
    const reloaded = await store.applyRuntimeEvent({ type: 'TASK_RESULT', projectId: activeId, persisted: true });
    assert.equal(reloaded, true);
    assert.ok(store.getState().activeProject.graph.nodes.some((n) => n.id === 'res-bg-1'));
  } finally {
    await repository.close();
    await database.delete();
  }
});

test('canvasEnginePolicy 正确解析 URL 与持久化开关，且 canvas-next 产物零漂移', async () => {
  const policy = await importEsm('renderer/canvas/workbench/canvasEnginePolicy.mjs');
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v))
  };

  assert.equal(policy.resolveCanvasEngine({ search: '', storage }), 'legacy');
  policy.persistCanvasEngine('next', storage);
  assert.equal(policy.resolveCanvasEngine({ search: '', storage }), 'next');
  assert.equal(policy.resolveCanvasEngine({ search: '?canvasEngine=legacy', storage }), 'legacy');
  assert.equal(policy.resolveCanvasEngine({ search: '?foo=1&canvasEngine=next', storage: null }), 'next');

  const { checkCanvasAppDrift } = require('../scripts/build-canvas-app.cjs');
  const drift = await checkCanvasAppDrift(ROOT);
  assert.equal(drift.ok, true, drift.reason || 'canvas-next 产物应与源码零漂移');

  const entrySource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'workbench', 'coreWriteGateEntry.mjs'), 'utf8');
  assert.match(entrySource, /resolveCanvasEngine/);
  assert.match(entrySource, /canvas-next\.js/);
  assert.match(entrySource, /index-DW_kZ87Q\.js/);

  const panelsSource = fs.readFileSync(path.join(ROOT, 'renderer', 'canvas', 'workbench', 'ui', 'studioPanels.mjs'), 'utf8');
  assert.match(panelsSource, /data-canvas-engine-select/);
  assert.match(panelsSource, /set-canvas-engine/);
});
