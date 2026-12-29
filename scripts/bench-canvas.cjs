'use strict';

/**
 * 画布新内核（canvas-app/）50 / 200 / 500 节点性能基准测试（P4 / 4.0.0-beta.2）。
 *
 * 覆盖：图数据初始化写入、视口裁剪（60 帧平移/缩放）、拖拽坐标吸附更新、智能网格重排、堆内存增量。
 * 门禁：200 节点单帧裁剪 + 拖拽计算 < 16.6 ms（对应 ≥ 60 fps），网格重排 < 16.6 ms。
 *
 * 用法：
 *   node scripts/bench-canvas.cjs
 *   node scripts/bench-canvas.cjs --json
 */

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');

const NODE_COUNTS = [50, 200, 500];
const FRAME_BUDGET_MS = 16.6;

function buildSyntheticGraph(count) {
  const nodes = [];
  const edges = [];
  const cols = Math.ceil(Math.sqrt(count));
  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const kind = i % 3 === 0 ? 'task' : (i % 3 === 1 ? 'result' : 'image');
    const id = `bench-node-${i}`;
    nodes.push({
      id,
      kind,
      title: `节点 ${i}`,
      position: { x: col * 320, y: row * 260 },
      width: 280,
      height: 220,
      ...(kind === 'task' ? { status: 'idle', prompt: `合成测试提示词 ${i}`, aspectRatio: '1:1' } : {})
    });
    if (i > 0 && i % 3 === 1) {
      edges.push({
        id: `bench-edge-${i}`,
        source: `bench-node-${i - 1}`,
        target: id,
        kind: 'output'
      });
    }
  }
  return { nodes, edges };
}

async function runBenchmark() {
  require('fake-indexeddb/auto');
  const root = path.resolve(__dirname, '..');
  const repoMod = await import(pathToFileURL(path.join(root, 'canvas-app', 'src', 'storage', 'coreRepository.js')).href);
  const storeMod = await import(pathToFileURL(path.join(root, 'canvas-app', 'src', 'store', 'canvasStore.js')).href);
  const pluginMod = await import(pathToFileURL(path.join(root, 'canvas-app', 'src', 'plugins', 'nativePlugins.js')).href);

  const results = [];
  const failures = [];

  for (const count of NODE_COUNTS) {
    const dbName = `bench-gpt-node-canvas-${count}-${Date.now()}`;
    const database = new repoMod.CoreCanvasDatabase(dbName);
    const repository = repoMod.createCoreCanvasRepository({ database });
    const arrange = pluginMod.createNativeArrangePlugin();
    const culling = pluginMod.createNativeViewportCullingPlugin();
    const store = storeMod.createCanvasStore({ repository, arrangePlugin: arrange, cullingPlugin: culling });

    const heapBefore = process.memoryUsage().heapUsed;
    const graph = buildSyntheticGraph(count);

    const tSeed0 = performance.now();
    const project = await repository.createProject(`基准画布-${count}`);
    await repository.saveProject({ ...project, graph });
    await store.init();
    const seedAndInitMs = performance.now() - tSeed0;

    // 1. 60 帧视口平移/缩放裁剪 + 选区拖拽坐标吸附（纯主线程帧预算）
    const dragBatchIds = graph.nodes.slice(0, Math.min(20, count)).map((n) => n.id);
    const tFrames0 = performance.now();
    let lastCull = null;
    for (let frame = 0; frame < 60; frame += 1) {
      const vp = {
        x: -(frame * 35),
        y: -(frame * 20),
        zoom: 0.6 + (frame % 10) * 0.08,
        width: 1600,
        height: 900
      };
      lastCull = culling.evaluateViewport(graph.nodes, vp, dragBatchIds);
      for (const id of dragBatchIds) {
        arrange.snapPosition({ x: frame * 7 + id.length, y: frame * 5 });
      }
    }
    const perFrameViewportAndDragMs = (performance.now() - tFrames0) / 60;

    // 2. 智能网格排列（选中前 50% 节点并避让未选中障碍节点）
    const selectedIds = graph.nodes.slice(0, Math.ceil(count / 2)).map((n) => n.id);
    const tArrange0 = performance.now();
    const layoutMap = arrange.computeGridLayout(graph.nodes, selectedIds, { mode: 'grid', avoidUnselected: true });
    const arrangeMs = performance.now() - tArrange0;

    // 3. 一次完整 store 拖拽落盘事务
    const dragUpdates = {};
    for (let i = 0; i < Math.min(10, count); i += 1) {
      dragUpdates[graph.nodes[i].id] = { x: i * 48 + 16, y: i * 32 + 16 };
    }
    const tCommit0 = performance.now();
    await store.updateNodePositions(dragUpdates);
    const dragPersistMs = performance.now() - tCommit0;

    const heapAfter = process.memoryUsage().heapUsed;
    const heapDeltaMB = (heapAfter - heapBefore) / (1024 * 1024);

    await repository.close();
    await database.delete();

    const entry = {
      nodes: count,
      seedAndInitMs: Number(seedAndInitMs.toFixed(2)),
      perFrameViewportAndDragMs: Number(perFrameViewportAndDragMs.toFixed(3)),
      arrangeMs: Number(arrangeMs.toFixed(3)),
      arrangedCount: layoutMap.size,
      dragPersistMs: Number(dragPersistMs.toFixed(2)),
      lastVisibleCount: lastCull?.visibleCount || 0,
      loadLevel: lastCull?.loadLevel || 'normal',
      heapDeltaMB: Number(heapDeltaMB.toFixed(2))
    };
    results.push(entry);

    if (count === 200) {
      if (entry.perFrameViewportAndDragMs >= FRAME_BUDGET_MS) {
        failures.push(`200-node frame budget exceeded: ${entry.perFrameViewportAndDragMs}ms >= ${FRAME_BUDGET_MS}ms`);
      }
      if (entry.arrangeMs >= FRAME_BUDGET_MS) {
        failures.push(`200-node arrange budget exceeded: ${entry.arrangeMs}ms >= ${FRAME_BUDGET_MS}ms`);
      }
    }
  }

  return {
    frameBudgetMs: FRAME_BUDGET_MS,
    nodeVersion: process.version,
    results,
    failures,
    passed: failures.length === 0
  };
}

async function main(argv = process.argv.slice(2)) {
  const asJson = argv.includes('--json');
  const report = await runBenchmark();
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`=== 画布新内核性能基准 (Node ${report.nodeVersion} | 60fps 帧预算 ${report.frameBudgetMs}ms) ===`);
    for (const r of report.results) {
      console.log(
        `[${r.nodes} 节点] 初始化=${r.seedAndInitMs}ms | 单帧裁剪+拖拽=${r.perFrameViewportAndDragMs}ms | `
        + `网格重排(${r.arrangedCount})=${r.arrangeMs}ms | 拖拽落盘=${r.dragPersistMs}ms | `
        + `负载=${r.loadLevel} | 堆变化=${r.heapDeltaMB}MB`
      );
    }
    if (report.passed) {
      console.log('bench-canvas: PASS (200 节点帧预算与智能重排均满足 ≥60fps 门槛)');
    } else {
      for (const f of report.failures) console.error(`bench-canvas: FAIL — ${f}`);
    }
  }
  if (!report.passed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`bench-canvas: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { buildSyntheticGraph, runBenchmark };
