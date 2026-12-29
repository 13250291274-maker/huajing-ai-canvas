'use strict';

/**
 * P1 测试转型（第一批）：直接通过原生 ESM 导入 `background-src/` 模块做行为测试，
 * 覆盖纯领域模块、协议校验、镜像路由以及基于 `fake-indexeddb` + `dexie` 的项目/资产存储层。
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const BG_SRC = path.join(__dirname, '..', 'background-src');
const modUrl = (rel) => pathToFileURL(path.join(BG_SRC, rel)).href;

test('background-src/domain/graph.js 能按输入边顺序提取任务输入并追加结果节点', async () => {
  const { makeId, findTask, getTaskInputs, appendResult } = await import(modUrl('domain/graph.js'));
  assert.match(makeId('task'), /^task-[0-9a-f-]+$/i);

  const graph = {
    nodes: [
      { id: 'img-1', kind: 'image', title: '产品图', assetId: 'asset-1' },
      { id: 'txt-1', kind: 'text', title: '卖点', text: '高亮柔光棚拍' },
      { id: 'task-1', kind: 'task', position: { x: 100, y: 200 }, inputEdgeOrder: ['e-txt', 'e-img'] }
    ],
    edges: [
      { id: 'e-img', source: 'img-1', target: 'task-1' },
      { id: 'e-txt', source: 'txt-1', target: 'task-1' }
    ]
  };

  assert.equal(findTask(graph, 'task-1').id, 'task-1');
  assert.throws(() => findTask(graph, 'img-1'), /节点不是任务/);

  const inputs = getTaskInputs(graph, 'task-1');
  assert.equal(inputs.length, 2);
  assert.equal(inputs[0].node.id, 'txt-1');
  assert.equal(inputs[1].node.id, 'img-1');

  const nextGraph = appendResult(graph, 'task-1', 'asset-res-1');
  const created = nextGraph.nodes.find((n) => n.assetId === 'asset-res-1');
  assert.ok(created, 'appendResult 应追加结果节点');
  assert.equal(created.kind, 'result');
  assert.equal(created.taskId, 'task-1');
  assert.equal(created.title, '生成结果 1');
  assert.equal(nextGraph.edges.length, graph.edges.length + 1);
  assert.equal(nextGraph.edges.at(-1).kind, 'output');
});

test('background-src/domain/resultText.js 过滤纯图片确认文案并保留有效文本', async () => {
  const { compactText, isImageOnlyAcknowledgement, normalizeResultText } = await import(modUrl('domain/resultText.js'));
  assert.equal(compactText('  你好   世界  '), '你好 世界');
  assert.equal(isImageOnlyAcknowledgement('已完成本次生成。'), true);
  assert.equal(isImageOnlyAcknowledgement('已为你生成！'), true);
  assert.equal(isImageOnlyAcknowledgement('主视觉文案：清透控油精华液'), false);
  assert.equal(normalizeResultText('图片已完成。', true), '');
  assert.equal(normalizeResultText('主视觉文案：清透控油精华液', true), '主视觉文案：清透控油精华液');
  assert.equal(normalizeResultText('图片已完成。', false), '图片已完成。');
});

test('background-src/shared/protocol.js 校验扩展消息与诊断白名单', async () => {
  const { isExtensionMessage, safeResultPreviewDiagnostic } = await import(modUrl('shared/protocol.js'));

  assert.equal(isExtensionMessage({ type: 'OPEN_GEMINI_MIRROR' }), true);
  assert.equal(isExtensionMessage({ type: 'RUN_TASK', projectId: 'p1', taskId: 't1' }), true);
  assert.equal(isExtensionMessage({ type: 'RUN_TASK', projectId: 'p1' }), false);
  assert.equal(isExtensionMessage({ type: 'UNKNOWN_OP', projectId: 'p1', taskId: 't1' }), false);

  const sanitized = safeResultPreviewDiagnostic({
    type: 'RESULT_PREVIEW_DIAGNOSTIC',
    projectId: 'proj-1',
    taskId: 'task-1',
    runId: 'run-1',
    deliveryId: 'del-1',
    diagnostic: {
      stage: 'canvas-ack',
      imageCount: 2,
      persisted: true,
      secretPrompt: 'MUST_BE_DROPPED',
      durationMs: 120
    }
  });
  assert.ok(sanitized);
  assert.equal(sanitized.diagnostic.stage, 'canvas-ack');
  assert.equal(sanitized.diagnostic.imageCount, 2);
  assert.equal(sanitized.diagnostic.secretPrompt, undefined);

  assert.equal(safeResultPreviewDiagnostic({
    type: 'RESULT_PREVIEW_DIAGNOSTIC',
    projectId: 'bad id with space',
    taskId: 'task-1',
    deliveryId: 'del-1',
    diagnostic: { stage: 'canvas-ack' }
  }), null);
});

test('background-src/shared/chatopensMirror.js 正确识别域名、Provider 与会话匹配规则', async () => {
  require('../renderer/canvas/policyUtils.js');
  require('../renderer/canvas/aiProviderPolicy.js');
  require('../renderer/canvas/chatopensAdapterPolicy.js');
  const {
    isChatOpensHostname,
    providerIdForUrl,
    isGeminiLoginUrl,
    expectedAiConversationMatches,
    mirrorFallbackOrder
  } = await import(modUrl('shared/chatopensMirror.js'));

  assert.equal(isChatOpensHostname('www.chatopens.ai'), true);
  assert.equal(isChatOpensHostname('chatopens.net'), true);
  assert.equal(isChatOpensHostname('evil-chatopens.ai'), false);

  assert.equal(providerIdForUrl('https://www.chatopens.ai/c/abc'), 'chatopens');
  assert.equal(providerIdForUrl('https://gemini.google.com/app/xyz'), 'gemini');
  assert.equal(providerIdForUrl('https://chatgpt.com/c/123'), 'chatgpt');
  assert.equal(providerIdForUrl('https://example.com/'), undefined);

  assert.equal(isGeminiLoginUrl('https://accounts.google.com/ServiceLogin'), true);
  assert.equal(isGeminiLoginUrl('https://gemini.google.com/app'), false);

  assert.equal(
    expectedAiConversationMatches('https://chatopens.ai/c/abc/', 'https://www.chatopens.ai/c/abc'),
    true
  );
  assert.equal(
    expectedAiConversationMatches('https://www.chatopens.ai/c/abc?foo=1', 'https://www.chatopens.ai/c/abc'),
    false
  );
  assert.equal(
    expectedAiConversationMatches('https://www.chatopens.ai/c/other', 'https://www.chatopens.ai/c/abc'),
    false
  );

  const fallback = mirrorFallbackOrder('ai');
  assert.equal(fallback[0], 'ai');
  assert.equal(fallback.length, 4);
});

test('background-src/storage/database.js 与 projectRepository.js 在 fake-indexeddb + dexie 4.4.5 上可完整读写项目与资产', async () => {
  require('fake-indexeddb/auto');
  const { NodeCanvasDatabase } = await import(modUrl('storage/database.js'));
  const { ProjectRepository } = await import(modUrl('storage/projectRepository.js'));

  const dbName = `gpt-node-canvas-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const db = new NodeCanvasDatabase(dbName);
  const repo = new ProjectRepository(db);

  try {
    await db.open();
    // Dexie v2 -> IDB v20，保持与 3.11 历史数据 100% 兼容
    assert.equal(db.verno, 2);

    const blob = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });
    const assetId = await repo.saveAsset(blob);
    assert.ok(assetId);
    const loadedAsset = await repo.loadAsset(assetId);
    assert.ok(loadedAsset);
    assert.equal(loadedAsset.type, 'image/png');
    assert.equal(loadedAsset.size, 8);

    const project = await repo.createProject('P1 行为测试项目');
    const mutated = await repo.mutateProject(project.id, (current) => ({
      ...current,
      name: 'P1 行为测试项目（已更新）'
    }));
    assert.equal(mutated.name, 'P1 行为测试项目（已更新）');

    const reloaded = await repo.loadProject(project.id);
    assert.equal(reloaded.name, 'P1 行为测试项目（已更新）');

    await repo.deleteProject(project.id);
    assert.equal(await repo.loadProject(project.id), undefined);
  } finally {
    await db.delete();
  }
});
