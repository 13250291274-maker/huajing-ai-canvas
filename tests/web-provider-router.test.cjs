'use strict';

/**
 * P3（4.0.0-beta.1）全链路单元测试：
 * 1. 验证 4 条网页生图 Provider 契约（仅网页通道，严格不接入 API Key / 付费 API）；
 * 2. 验证幂等键防重入、通道健康度冷却与自动恢复；
 * 3. 验证单通道限流/断网/登录失效/标签关闭按降级链切换备用通道；
 * 4. 验证 submission_unconfirmed / content_policy / result_recovery 严禁自动切换以防重复生图；
 * 5. 验证配方主备通道校验、结果节点 providerId 谱系写入与画廊按通道筛选。
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const modUrl = (...parts) => pathToFileURL(path.join(ROOT, ...parts)).href;

require('../renderer/canvas/failureClassifierPolicy.js');
require('../renderer/canvas/aiProviderPolicy.js');

test('4 条网页生图 Provider 全部满足 ImageProvider 契约且严格拒绝 API 通道', async () => {
  const { assertImageProviderContract, WEB_PROVIDER_IDS } = await import(modUrl('background-src', 'providers', 'providerInterface.js'));
  const { createDefaultWebProviders } = await import(modUrl('background-src', 'providers', 'webProviders.js'));
  const { createProviderRegistry } = await import(modUrl('background-src', 'providers', 'providerRouter.js'));

  const providers = createDefaultWebProviders();
  assert.deepEqual(providers.map((p) => p.id), [...WEB_PROVIDER_IDS]);

  for (const p of providers) {
    assertImageProviderContract(p);
    assert.equal(p.transport, 'web');
    const caps = p.capabilities();
    assert.equal(caps.transport, 'web');
    assert.equal(caps.requiresApiKey, false);
    assert.equal(caps.requiresLogin, true);
    assert.ok(Array.isArray(caps.aspectRatios) && caps.aspectRatios.includes('1:1'));
  }

  const registry = createProviderRegistry(providers);
  assert.equal(registry.list().length, 4);
  assert.equal(registry.listCapabilities().length, 4);

  // 严禁注册任何非网页 / API Key 通道
  assert.throws(() => registry.register({
    id: 'openai-api',
    transport: 'api',
    capabilities: () => ({ transport: 'api', requiresApiKey: true }),
    resolveTargetUrl: async () => '',
    submit: async () => ({}),
    poll: async () => ({}),
    fetchResult: async () => ({}),
    cancel: async () => ({}),
    mapFailure: () => ({})
  }), /不支持的网页生图 Provider/);
});

test('WebImageProvider.submit 按 idempotencyKey 幂等防重入，cancel/fetchResult 后释放锁', async () => {
  const { createChatOpensWebProvider } = await import(modUrl('background-src', 'providers', 'webProviders.js'));
  let dispatchCount = 0;
  const provider = createChatOpensWebProvider({
    dispatchTask: async ({ targetUrl }) => {
      dispatchCount += 1;
      return { tabId: 99, submitted: true, targetUrl };
    },
    fetchTaskResult: async () => ({ images: [{ base64: 'AA==', mimeType: 'image/png' }], responseText: '' })
  });

  const first = await provider.submit({ projectId: 'p1', taskId: 't1', runId: 'r1' }, { idempotencyKey: 'idem-1' });
  const second = await provider.submit({ projectId: 'p1', taskId: 't1', runId: 'r1' }, { idempotencyKey: 'idem-1' });
  assert.equal(dispatchCount, 1);
  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  assert.equal(second.tabId, 99);

  const res = await provider.fetchResult(first);
  assert.equal(res.providerId, 'chatopens');
  assert.equal(res.images.length, 1);

  // fetchResult 结束后同键再次提交可正常派发
  const third = await provider.submit({ projectId: 'p1', taskId: 't1', runId: 'r2' }, { idempotencyKey: 'idem-1' });
  assert.equal(dispatchCount, 2);
  assert.equal(third.deduplicated, false);
});

test('同一任务在 4 条网页 Provider 间切换均可出图，单通道限流/断网/登录失效自动切至备用通道', async () => {
  const { createDefaultWebProviders } = await import(modUrl('background-src', 'providers', 'webProviders.js'));
  const { createProviderHealthTracker, createProviderRegistry, createProviderRouter } = await import(
    modUrl('background-src', 'providers', 'providerRouter.js')
  );

  let nowMs = 1_700_000_000_000;
  const failBehavior = {
    chatopens: Object.assign(new Error('HTTP 429 rate limited'), { reason: 'rate_limited' }),
    chatopensWork: Object.assign(new Error('network timeout'), { reason: 'network_error' }),
    gemini: Object.assign(new Error('please sign in'), { reason: 'login_required' }),
    chatgpt: null
  };

  const makeHooks = (id) => ({
    dispatchTask: async () => {
      if (failBehavior[id]) throw failBehavior[id];
      return { tabId: 10, submitted: true };
    },
    fetchTaskResult: async () => ({
      images: [{ base64: 'iVBORw==', mimeType: 'image/png' }],
      responseText: `from-${id}`
    })
  });

  const registry = createProviderRegistry(createDefaultWebProviders({
    chatopens: makeHooks('chatopens'),
    chatopensWork: makeHooks('chatopensWork'),
    gemini: makeHooks('gemini'),
    chatgpt: makeHooks('chatgpt')
  }));
  const healthTracker = createProviderHealthTracker({ failureThreshold: 2, cooldownMs: 60_000, now: () => nowMs });
  const router = createProviderRouter({ registry, healthTracker });

  const switches = [];
  const exec = await router.executeWithFailover(
    { projectId: 'p1', taskId: 't1', runId: 'r1' },
    {
      primaryProvider: 'chatopens',
      fallbackProviders: ['chatopensWork', 'gemini', 'chatgpt'],
      idempotencyKey: 'batch-item-1',
      onSwitch: (ev) => switches.push(ev)
    }
  );

  assert.equal(exec.ok, true);
  assert.equal(exec.providerId, 'chatgpt');
  assert.equal(exec.isFallback, true);
  assert.equal(exec.result.responseText, 'from-chatgpt');
  assert.equal(switches.length, 3);
  assert.deepEqual(switches.map((s) => `${s.fromProviderId}->${s.toProviderId}`), [
    'chatopens->chatopensWork',
    'chatopensWork->gemini',
    'gemini->chatgpt'
  ]);

  // rate_limited 与 login_required 立即进入冷却；network_error 仅 1 次进入 degraded
  assert.equal(healthTracker.isCooling('chatopens'), true);
  assert.equal(healthTracker.isCooling('gemini'), true);
  assert.equal(healthTracker.isCooling('chatopensWork'), false);

  // 下一任务选路应自动跳过冷却中的 chatopens
  const nextRoute = router.selectRoute({
    primaryProvider: 'chatopens',
    fallbackProviders: ['chatopensWork', 'gemini', 'chatgpt']
  });
  assert.equal(nextRoute.providerId, 'chatopensWork');
  assert.deepEqual(nextRoute.skippedCooling, ['chatopens']);

  // 冷却期过后自动恢复健康
  nowMs += 61_000;
  assert.equal(healthTracker.isCooling('chatopens'), false);
  const recoveredRoute = router.selectRoute({
    primaryProvider: 'chatopens',
    fallbackProviders: ['chatgpt']
  });
  assert.equal(recoveredRoute.providerId, 'chatopens');
});

test('submission_unconfirmed、content_policy 与结果回收失败严禁自动切换备用通道以防重复生图', async () => {
  const { createDefaultWebProviders } = await import(modUrl('background-src', 'providers', 'webProviders.js'));
  const { createProviderHealthTracker, createProviderRegistry, createProviderRouter } = await import(
    modUrl('background-src', 'providers', 'providerRouter.js')
  );

  for (const blockedReason of ['submission_unconfirmed', 'content_policy', 'image_download_failed']) {
    let fallbackCalled = false;
    const registry = createProviderRegistry(createDefaultWebProviders({
      chatopens: {
        dispatchTask: async () => {
          throw Object.assign(new Error(blockedReason), { reason: blockedReason });
        }
      },
      gemini: {
        dispatchTask: async () => {
          fallbackCalled = true;
          return { tabId: 2, submitted: true };
        }
      }
    }));
    const router = createProviderRouter({ registry, healthTracker: createProviderHealthTracker() });

    await assert.rejects(
      () => router.executeWithFailover(
        { projectId: 'p1', taskId: 't1', runId: 'r1' },
        { primaryProvider: 'chatopens', fallbackProviders: ['gemini'] }
      ),
      (err) => err.classification?.isFailoverEligible === false
    );
    assert.equal(fallbackCalled, false, `${blockedReason} 不得触发备用通道重发`);
  }
});

test('配方支持主备网页 Provider 配置并静默过滤非法/API 通道名，同时兼容旧配方', async () => {
  const { validateCreationRecipe, RECIPE_WEB_PROVIDERS } = await import(
    modUrl('renderer', 'canvas', 'workbench', 'domain', 'creationRecipe.mjs')
  );

  assert.deepEqual([...RECIPE_WEB_PROVIDERS], ['chatopens', 'chatopensWork', 'gemini', 'chatgpt']);

  const withRouting = validateCreationRecipe({
    recipeId: 'rcp-p3-1',
    name: '主备降级测试配方',
    generation: {
      promptTemplate: '白底主图 {{产品名}}',
      providerId: 'gemini',
      fallbackProviders: ['gemini', 'openai-api', 'chatopens', 'chatgpt', 'chatopens']
    }
  });
  assert.equal(withRouting.generation.providerId, 'gemini');
  assert.deepEqual([...withRouting.generation.fallbackProviders], ['chatopens', 'chatgpt']);

  // 旧配方未传 providerId / fallbackProviders 保持完全兼容
  const legacy = validateCreationRecipe({
    recipeId: 'rcp-legacy-1',
    name: '历史配方',
    generation: { promptTemplate: '简约产品图' }
  });
  assert.equal(legacy.generation.providerId, '');
  assert.deepEqual([...legacy.generation.fallbackProviders], []);
});

test('结果入库写入 providerId/providerVariant 谱系且画廊索引与搜索支持按通道筛选', async () => {
  const { buildProjectResultIndex, filterAssetMetadata } = await import(
    modUrl('renderer', 'canvas', 'workbench', 'domain', 'assetCatalog.mjs')
  );

  const projects = [
    {
      id: 'proj-p3',
      name: '通道对比项目',
      updatedAt: 1700000000000,
      graph: {
        nodes: [
          { id: 'task-a', kind: 'task', prompt: '香水瓶棚拍', aspectRatio: '1:1', lastProviderId: 'gemini', lastProviderVariant: 'gemini-browser', lastDurationMs: 14200 },
          { id: 'res-a', kind: 'result', taskId: 'task-a', assetId: 'asset-a', providerId: 'gemini', providerVariant: 'gemini-browser', executionDurationMs: 14200 },
          { id: 'task-b', kind: 'task', prompt: '香水瓶棚拍', aspectRatio: '1:1', lastProviderId: 'chatopens' },
          { id: 'res-b', kind: 'result', taskId: 'task-b', assetId: 'asset-b' }
        ],
        edges: []
      }
    }
  ];

  const indexed = buildProjectResultIndex({ projects });
  assert.equal(indexed.length, 2);
  const resA = indexed.find((item) => item.nodeId === 'res-a');
  const resB = indexed.find((item) => item.nodeId === 'res-b');

  assert.equal(resA.providerId, 'gemini');
  assert.equal(resA.providerVariant, 'gemini-browser');
  assert.equal(resA.executionDurationMs, 14200);
  // res-b 节点自身未标时自动继承父任务 lastProviderId
  assert.equal(resB.providerId, 'chatopens');

  assert.deepEqual(filterAssetMetadata(indexed, { providerId: 'gemini' }).map((x) => x.nodeId), ['res-a']);
  assert.deepEqual(filterAssetMetadata(indexed, { providerId: 'chatopens' }).map((x) => x.nodeId), ['res-b']);
  assert.deepEqual(filterAssetMetadata(indexed, { searchText: 'gemini-browser' }).map((x) => x.nodeId), ['res-a']);
});
