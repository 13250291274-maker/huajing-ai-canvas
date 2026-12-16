const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const backgroundPath = path.join(__dirname, '..', 'renderer', 'canvas', 'background.js');
const contentScriptPath = path.join(__dirname, '..', 'renderer', 'canvas', 'contentScript.js');
const mainPath = path.join(__dirname, '..', 'src', 'main.js');
const backgroundSource = fs.readFileSync(backgroundPath, 'utf8');
const contentScriptSource = fs.readFileSync(contentScriptPath, 'utf8');
const mainSource = fs.readFileSync(mainPath, 'utf8');
const approvalPolicyPromise = import('../renderer/canvas/background/agentTestApprovalPolicy.mjs');
const projectId = 'project-1';
const taskId = 'task-1';
const approvalId = 'c3333333-3333-4333-8333-333333333333';

function binding(overrides = {}) {
  return {
    projectId,
    taskId,
    siteId: 'chatopens',
    promptHash: 'prompt-hash-a',
    inputNodeIds: ['text-1', 'image-1'],
    referenceHash: 'reference-hash-a',
    ...overrides
  };
}

test('preparation eligibility excludes active, ambiguous, submitted, and result-recovery tasks', async () => {
  const { canPrepareAgentTestTask } = await approvalPolicyPromise;
  const safeFailure = {
    taskStatus: 'failed',
    queueFailure: 'conversation_unavailable',
    submissionState: 'not_submitted'
  };

  assert.equal(canPrepareAgentTestTask(safeFailure), true);
  for (const changes of [
    { taskStatus: 'manual_action' },
    { queueFailure: 'submission_unconfirmed' },
    { queueFailure: 'result_delivery_pending' },
    { submissionState: 'submitted' },
    { submissionState: 'unknown' },
    { isRunning: true },
    { isWaiting: true },
    { hasPendingScope: true },
    { hasPendingRetry: true }
  ]) {
    assert.equal(canPrepareAgentTestTask({ ...safeFailure, ...changes }), false);
  }
});

test('agent test wait keeps generating and sending tasks in progress', async () => {
  const waitSource = backgroundSource.match(/async function waitForAgentTestTask\(projectId, taskId, timeoutMs = 30_000\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(waitSource, 'background must define the agent test wait handler');
  const createWait = new Function(
    'getAgentTestTaskStatus', 'setTimeout', `${waitSource}; return waitForAgentTestTask;`
  );
  const noDelay = (callback) => { callback(); return 0; };

  for (const inProgressStatus of ['generating', 'sending']) {
    const statuses = [inProgressStatus, 'idle'];
    let statusReads = 0;
    const waitForTask = createWait(async () => ({ ok: true, status: statuses[statusReads++] }), noDelay);
    const result = await waitForTask(projectId, taskId, 1000);

    assert.equal(statusReads, 2, `${inProgressStatus} must cause another status poll`);
    assert.equal(result.status, 'idle');
    assert.equal(result.timedOut, undefined);
  }
});

test('creates idle disconnected detail-project tasks with a pinned provider and no submission', async () => {
  const createSource = backgroundSource.match(/async function createAgentTestDetailProject\(projectName, siteId, tasks\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(createSource, 'background must define detail-project creation in the trusted source');
  const trustedStart = backgroundSource.indexOf('if (raw && typeof raw.type === "string" && raw.type.startsWith("AGENT_TEST_"))');
  const trustedEnd = backgroundSource.indexOf('\n  if (!isExtensionMessage(raw))', trustedStart + 1);
  const trustedHandler = trustedStart >= 0 && trustedEnd > trustedStart
    ? backgroundSource.slice(trustedStart, trustedEnd)
    : '';
  assert.match(trustedHandler, /case "AGENT_TEST_CREATE_DETAIL_PROJECT":\s*return await createAgentTestDetailProject\(raw\.projectName, raw\.siteId, raw\.tasks\)/);
  const projects = [];
  const providerWrites = [];
  const queuedWrites = [];
  const ids = ['a1111111-1111-4111-8111-111111111111', 'b2222222-2222-4222-8222-222222222222'];
  const projectRepository = {
    listProjects: async () => projects,
    database: {
      projects: {
        add: async (project) => { projects.push(structuredClone(project)); }
      }
    }
  };
  const agentTestProjectWrites = {
    run: async (key, work) => { queuedWrites.push(key); return work(); }
  };
  const chrome = { storage: { local: { set: async (value) => providerWrites.push(value) } } };
  const create = new Function(
    'projectRepository', 'agentTestProjectWrites', 'chrome', 'crypto', 'agentTestSiteLabel',
    `${createSource}; return createAgentTestDetailProject;`
  )(
    projectRepository,
    agentTestProjectWrites,
    chrome,
    { randomUUID: () => ids.shift() },
    (siteId) => siteId === 'chatopens' ? 'ChatOpens GPT' : undefined
  );
  const result = await create('New detail project', 'chatopens', [
    { name: 'First task', prompt: 'Private prompt one', aspectRatio: '9:16' },
    { name: 'Second task', prompt: 'Private prompt two', aspectRatio: '4:5' }
  ]);

  assert.deepEqual(result, {
    ok: true,
    projectId: projects[0].id,
    projectName: 'New detail project',
    tasks: [
      { id: 'task-a1111111-1111-4111-8111-111111111111', name: 'First task', status: 'idle', aspectRatio: '9:16', referenceCount: 0 },
      { id: 'task-b2222222-2222-4222-8222-222222222222', name: 'Second task', status: 'idle', aspectRatio: '4:5', referenceCount: 0 }
    ]
  });
  assert.deepEqual(projects[0].graph.edges, []);
  assert.deepEqual(projects[0].graph.nodes.map(({ id, kind, name, prompt, aspectRatio, aspectRatioEnabled, position, inputEdgeOrder, runCount, status }) => ({
    id, kind, name, prompt, aspectRatio, aspectRatioEnabled, position, inputEdgeOrder, runCount, status
  })), [
    {
      id: 'task-a1111111-1111-4111-8111-111111111111', kind: 'task', name: 'First task', prompt: 'Private prompt one', aspectRatio: '9:16',
      aspectRatioEnabled: true, position: { x: 80, y: 80 }, inputEdgeOrder: [], runCount: 0, status: 'idle'
    },
    {
      id: 'task-b2222222-2222-4222-8222-222222222222', kind: 'task', name: 'Second task', prompt: 'Private prompt two', aspectRatio: '4:5',
      aspectRatioEnabled: true, position: { x: 840, y: 80 }, inputEdgeOrder: [], runCount: 0, status: 'idle'
    }
  ]);
  assert.deepEqual(providerWrites, [{
    'taskAiProvider:task-a1111111-1111-4111-8111-111111111111': 'chatopens',
    'taskAiProvider:task-b2222222-2222-4222-8222-222222222222': 'chatopens'
  }]);
  assert.deepEqual(queuedWrites, ['create-detail-project']);
  assert.doesNotMatch(createSource, /RUN_TASK|executeTask|runTask|queue\.(?:running|waiting)/);
});

test('rejects duplicate detail-project names before writing projects or provider settings', async () => {
  const createSource = backgroundSource.match(/async function createAgentTestDetailProject\(projectName, siteId, tasks\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(createSource, 'background must define detail-project creation');
  const projects = [{ id: 'project-existing', name: ' Existing detail project ' }];
  let storageWrites = 0;
  const create = new Function(
    'projectRepository', 'agentTestProjectWrites', 'chrome', 'crypto', 'agentTestSiteLabel',
    `${createSource}; return createAgentTestDetailProject;`
  )(
    {
      listProjects: async () => projects,
      database: { projects: { add: async () => assert.fail('duplicate project must not be created') } }
    },
    { run: async (_key, work) => work() },
    { storage: { local: { set: async () => { storageWrites += 1; } } } },
    { randomUUID: () => 'unused' },
    () => 'ChatOpens GPT'
  );
  const result = await create(' Existing detail project ', 'chatopens', [
    { name: 'Task', prompt: 'secret prompt', aspectRatio: '1:1' }
  ]);

  assert.deepEqual(result, { ok: false, error: 'Project name already exists.' });
  assert.equal(storageWrites, 0);
});

test('approval records expire and bind project, task, site, prompt, references, and input IDs', async () => {
  const { createAgentTestApprovalRegistry } = await approvalPolicyPromise;
  const registry = createAgentTestApprovalRegistry({ ttlMs: 5000, createId: () => approvalId });
  const original = binding();
  const summary = {
    taskName: 'Bag task',
    siteLabel: 'ChatOpens GPT',
    promptPreview: 'Create a product image',
    referenceCount: 1
  };
  const approval = registry.prepare(original, summary, 1000);

  assert.deepEqual(original, binding());
  assert.equal(approval.approvalId, approvalId);
  assert.equal(approval.expiresAt, 6000);
  assert.deepEqual(registry.peek(approvalId, 5999).binding, original);
  assert.equal(registry.read(approvalId, original, 5999).approvalId, approvalId);
  assert.equal(registry.peek(approvalId, 6000), null);
  assert.equal(registry.read(approvalId, original, 6000), null);
  assert.equal(registry.read(approvalId, original, 6000), null);
});

test('a valid approval is consumed once, and mismatches or denial consume it too', async () => {
  const { createAgentTestApprovalRegistry } = await approvalPolicyPromise;
  const changes = [
    { taskId: 'task-2' },
    { siteId: 'chatgpt' },
    { promptHash: 'prompt-hash-b' },
    { inputNodeIds: ['text-1'] },
    { referenceHash: 'reference-hash-b' }
  ];

  for (const change of changes) {
    const registry = createAgentTestApprovalRegistry({ ttlMs: 5000, createId: () => approvalId });
    registry.prepare(binding(), {}, 1000);
    assert.equal(registry.consume(approvalId, binding(change), 1001), null);
    assert.equal(registry.consume(approvalId, binding(), 1001), null);
  }

  const registry = createAgentTestApprovalRegistry({ ttlMs: 5000, createId: () => approvalId });
  registry.prepare(binding(), {}, 1000);
  assert.equal(registry.consume(approvalId, binding(), 1001).approvalId, approvalId);
  assert.equal(registry.consume(approvalId, binding(), 1001), null);

  registry.prepare(binding(), {}, 1000);
  assert.equal(registry.deny(approvalId), true);
  assert.equal(registry.consume(approvalId, binding(), 1001), null);
});

test('background inspection maps the task to its execution site before reading sanitized metadata', async () => {
  const start = backgroundSource.indexOf('async function inspectAgentTestTask(');
  const end = backgroundSource.indexOf('\nasync function ', start + 1);
  const inspectSource = start >= 0 && end > start ? backgroundSource.slice(start, end) : '';
  const readinessSource = backgroundSource.match(/async function waitForTabReady\([^)]*\) \{[\s\S]*?\n\}/)?.[0];
  const contentStart = contentScriptSource.indexOf('function createAgentTestSnapshot(');
  const contentEnd = contentScriptSource.indexOf('\n  function ', contentStart + 1);
  const snapshotSource = contentStart >= 0 && contentEnd > contentStart
    ? contentScriptSource.slice(contentStart, contentEnd)
    : '';

  assert.ok(inspectSource, 'background must define the fixed task inspection handler');
  const calls = [];
  const taskContext = {
    key: `${projectId}:${taskId}`,
    siteId: 'chatopens',
    conversationUrl: 'https://chatopens.example/c/1',
    summary: {
      taskName: 'White mug task',
      promptPreview: 'White ceramic mug; 画面比例要求：请生成竖向 9:16 比例的图片。',
      aspectRatio: '9:16',
      referenceCount: 0,
      status: 'idle'
    }
  };
  const tabRegistry = {
    taskTabs: new Map(),
    ensure: async (...args) => {
      calls.push(['ensure', ...args]);
      const mapped = { tabId: 7, conversationUrl: taskContext.conversationUrl };
      tabRegistry.taskTabs.set(taskContext.key, mapped);
      return mapped;
    },
    matchesTargetSite: (tab, siteId) => tab.siteId === siteId,
    matchesTargetConversation: (tab, url) => tab.url === url
  };
  let composerState = 'ready';
  const chrome = { tabs: {
    get: async (tabId) => {
      calls.push(['get', tabId]);
      return { id: tabId, siteId: 'chatopens', url: taskContext.conversationUrl };
    },
    sendMessage: async (tabId, message) => {
      calls.push(['sendMessage', tabId, message]);
      return {
        ok: true,
        origin: 'https://chatopens.example',
        composerLabel: 'Message',
        composerState,
        visibleControls: [],
        uploadMenuLabels: [],
        fileInputs: 0,
        attachmentCount: 0,
        diagnosticSteps: []
      };
    }
  } };
  const createInspectHandler = new Function(
    'schedulerReady', 'agentTestTaskContext', 'tabRegistry', 'chrome', 'agentTestSiteLabel', 'waitForTabReady',
    `${inspectSource}; return inspectAgentTestTask;`
  );
  assert.ok(readinessSource, 'background must define the actual tab readiness wrapper');
  const createWaitForTabReady = (result) => new Function(
    'tabLifecyclePolicy', 'chrome', `${readinessSource}; return waitForTabReady;`
  )({
    waitForTabReady: async ({ tabId, timeoutMs }) => {
      calls.push(['wait', tabId, timeoutMs]);
      return result;
    }
  }, chrome);
  const inspect = createInspectHandler(
    Promise.resolve(),
    async (currentProjectId, currentTaskId, currentSiteId) => {
      assert.deepEqual([currentProjectId, currentTaskId, currentSiteId], [projectId, taskId, 'chatopens']);
      return taskContext;
    },
    tabRegistry,
    chrome,
    (siteId) => siteId === 'chatopens' ? 'ChatOpens GPT' : undefined,
    createWaitForTabReady({ ready: true })
  );
  const result = await inspect(projectId, taskId, 'chatopens');

  assert.deepEqual(calls, [
    ['ensure', taskContext.key, taskContext.conversationUrl, 'chatopens'],
    ['wait', 7, 12_000],
    ['get', 7],
    ['sendMessage', 7, { type: 'AGENT_TEST_INSPECT' }]
  ]);
  assert.equal(result.mapped, true);
  assert.equal(result.ready, true);
  assert.deepEqual(result.summary, taskContext.summary);
  assert.equal(result.snapshot.origin, 'https://chatopens.example');

  composerState = 'missing';
  const inspectMissingComposer = await inspect(projectId, taskId, 'chatopens');
  assert.equal(inspectMissingComposer.mapped, true);
  assert.equal(inspectMissingComposer.ready, false);
  assert.equal(inspectMissingComposer.snapshot.composerState, 'missing');

  const inspectNotReady = createInspectHandler(
    Promise.resolve(),
    async () => taskContext,
    tabRegistry,
    chrome,
    (siteId) => siteId === 'chatopens' ? 'ChatOpens GPT' : undefined,
    createWaitForTabReady({ ready: false, reason: 'timeout' })
  );
  await assert.rejects(inspectNotReady(projectId, taskId, 'chatopens'), (error) =>
    error.message === '任务标签页加载超时'
      && error.errorCode === 'agent_test_inspect_tab_ready_timeout');
  assert.deepEqual(calls.slice(-2), [
    ['ensure', taskContext.key, taskContext.conversationUrl, 'chatopens'],
    ['wait', 7, 12_000]
  ]);

  assert.ok(snapshotSource, 'content script must define a fixed sanitized snapshot collector');
  assert.match(snapshotSource, /location\.origin/);
  assert.match(snapshotSource, /countComposerAttachments\(\)/);
  assert.doesNotMatch(snapshotSource, /document\.title|pageText\(|assistantTurns\(|document\.cookie|\.files\b|\.value\b/);
});

test('preparation and approval preview reject tasks when the target composer is not ready', async () => {
  const prepareSource = backgroundSource.match(/async function prepareAgentTestTask\(projectId, taskId, siteId\) \{[\s\S]*?\n\}/)?.[0];
  const previewSource = backgroundSource.match(/async function previewAgentTestApproval\(approvalId\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(prepareSource);
  assert.ok(previewSource);

  let preparationCount = 0;
  let denialCount = 0;
  const context = { eligible: true, binding: binding(), summary: { taskName: 'White mug task' } };
  const approvals = {
    prepare: () => {
      preparationCount += 1;
      return { approvalId, expiresAt: 1000 };
    },
    peek: () => ({ binding: context.binding, expiresAt: 1000 }),
    read: () => ({ approvalId }),
    deny: () => {
      denialCount += 1;
      return true;
    }
  };
  const createHandlers = new Function(
    'schedulerReady', 'agentTestTaskContext', 'inspectAgentTestTask', 'agentTestApprovals',
    `${prepareSource}; ${previewSource}; return { prepareAgentTestTask, previewAgentTestApproval };`
  );
  const handlers = createHandlers(
    Promise.resolve(),
    async () => context,
    async () => ({ mapped: true, ready: false, snapshot: { composerState: 'missing' } }),
    approvals
  );

  await assert.rejects(handlers.prepareAgentTestTask(projectId, taskId, 'chatopens'), /页面输入框尚未就绪/);
  assert.equal(preparationCount, 0);

  const preview = await handlers.previewAgentTestApproval(approvalId);
  assert.equal(preview.ok, false);
  assert.equal(denialCount, 1);
});

test('task context errors expose a fixed failing stage without raw exception data', async () => {
  const codesSource = backgroundSource.match(/var AGENT_TEST_CONTEXT_ERROR_CODES = new Set\(\[[\s\S]*?\]\);/)?.[0];
  const bridgeSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'platform', 'agentTestBridge.js'), 'utf8');
  const bridgeCodesSource = bridgeSource.match(/const AGENT_TEST_CONTEXT_ERROR_CODES = new Set\(\[[\s\S]*?\]\);/)?.[0];
  const kindSource = backgroundSource.match(/function agentTestContextErrorKind\(error\) \{[\s\S]*?\n\}/)?.[0];
  const failureSource = backgroundSource.match(/function createAgentTestContextFailure\(errorCode, cause\) \{[\s\S]*?\n\}/)?.[0];
  const contextSource = backgroundSource.match(/async function agentTestTaskContext\(projectId, taskId, requestedSiteId\) \{[\s\S]*?\n\}/)?.[0];

  assert.ok(codesSource, 'background must define a fixed allowlist for context-stage errors');
  assert.ok(bridgeCodesSource, 'bridge must define a fixed allowlist for context-stage errors');
  assert.ok(kindSource, 'background must map errors to fixed safe kinds');
  assert.ok(failureSource, 'background must construct sanitized context errors');
  assert.ok(contextSource, 'background must define the shared task context helper');
  const readErrorCodes = (source) => Array.from(source.matchAll(/['"](agent_test_context_[a-z_]+)['"]/g), (match) => match[1]).sort();
  assert.deepEqual(readErrorCodes(bridgeCodesSource), readErrorCodes(codesSource));

  const secret = 'private prompt https://private.example/c/1 token=secret';
  const getTaskContext = new Function(
    'projectRepository', 'resolveAgentTestSiteId', 'resolveTaskExecutionUrl',
    'agentTestSiteLabel', 'getTaskInputs',
    `${codesSource}; ${kindSource}; ${failureSource}; ${contextSource}; return agentTestTaskContext;`
  )(
    { loadProject: async () => ({ graph: { nodes: [{ id: taskId, kind: 'task' }], edges: [] } }) },
    async () => 'chatopens',
    async () => 'https://chatopens.example/c/1',
    (siteId) => siteId === 'chatopens' ? 'ChatOpens GPT' : undefined,
    () => { throw new Error(secret); }
  );

  const error = await getTaskContext(projectId, taskId, 'chatopens').then(() => null, (failure) => failure);
  assert.ok(error);
  assert.equal(error.errorCode, 'agent_test_context_input_collection_failed');
  assert.equal(error.message, 'Agent test task context failed.');
  assert.doesNotMatch(error.stack, /private prompt|https:|token=secret/);
});

test('task context identifies a failing summary name helper without exposing its exception', async () => {
  const codesSource = backgroundSource.match(/var AGENT_TEST_CONTEXT_ERROR_CODES = new Set\(\[[\s\S]*?\]\);/)?.[0];
  const kindSource = backgroundSource.match(/function agentTestContextErrorKind\(error\) \{[\s\S]*?\n\}/)?.[0];
  const failureSource = backgroundSource.match(/function createAgentTestContextFailure\(errorCode, cause\) \{[\s\S]*?\n\}/)?.[0];
  const contextSource = backgroundSource.match(/async function agentTestTaskContext\(projectId, taskId, requestedSiteId\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(codesSource);
  assert.ok(kindSource);
  assert.ok(failureSource);
  assert.ok(contextSource);

  const secret = 'private task content https://private.example/c/1 token=secret';
  const getTaskContext = new Function('dependencies', `
    const {
      projectRepository, resolveAgentTestSiteId, resolveTaskExecutionUrl, agentTestSiteLabel,
      getTaskInputs, composeTaskPrompt, chrome, agentTestSha256, createTaskScopeKey,
      agentTestSubmissionStates, queue, pendingScopes, retryStates, canPrepareAgentTestTask,
      sanitizeAgentTestName, safeAgentTestPromptPreview
    } = dependencies;
    ${codesSource};
    ${kindSource};
    ${failureSource};
    ${contextSource};
    return agentTestTaskContext;
  `)({
    projectRepository: { loadProject: async () => ({ graph: { nodes: [{ id: taskId, kind: 'task', status: 'idle', title: 'Safe name', prompt: 'Safe prompt' }], edges: [] } }) },
    resolveAgentTestSiteId: async () => 'chatopens',
    resolveTaskExecutionUrl: async () => 'https://chatopens.example/c/1',
    agentTestSiteLabel: () => 'ChatOpens GPT',
    getTaskInputs: () => [],
    composeTaskPrompt: () => 'Safe prompt',
    chrome: { storage: { local: { get: async () => ({}) } } },
    agentTestSha256: async () => 'safe-hash',
    createTaskScopeKey: () => 'task-scope',
    agentTestSubmissionStates: new Map(),
    queue: { failed: {}, running: [], waiting: [] },
    pendingScopes: new Map(),
    retryStates: new Map(),
    canPrepareAgentTestTask: () => true,
    sanitizeAgentTestName: () => { throw new Error(secret); },
    safeAgentTestPromptPreview: () => 'Safe preview'
  });

  const error = await getTaskContext(projectId, taskId, 'chatopens').then(() => null, (failure) => failure);
  assert.ok(error);
  assert.equal(error.errorCode, 'agent_test_context_summary_task_name_failed');
  assert.equal(error.message, 'Agent test task context failed.');
  assert.doesNotMatch(error.stack, /private task content|https:|token=secret/);
});

test('task context assembles the current white mug task shape with eligibility metadata', async () => {
  const codesSource = backgroundSource.match(/var AGENT_TEST_CONTEXT_ERROR_CODES = new Set\(\[[\s\S]*?\]\);/)?.[0];
  const kindSource = backgroundSource.match(/function agentTestContextErrorKind\(error\) \{[\s\S]*?\n\}/)?.[0];
  const failureSource = backgroundSource.match(/function createAgentTestContextFailure\(errorCode, cause\) \{[\s\S]*?\n\}/)?.[0];
  const contextSource = backgroundSource.match(/async function agentTestTaskContext\(projectId, taskId, requestedSiteId\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(codesSource);
  assert.ok(kindSource);
  assert.ok(failureSource);
  assert.ok(contextSource);

  const graph = { nodes: [
    {
      id: taskId,
      kind: 'task',
      title: 'White mug product photo',
      prompt: 'Create a clean product photo of a white ceramic mug in 9:16 portrait format.',
      status: 'idle',
      aspectRatio: '9:16',
      aspectRatioEnabled: false,
      transparentBackground: false,
      lastRunId: undefined
    },
    { id: 'text-mug-brief', kind: 'text', text: 'Soft daylight, neutral background.' },
    { id: 'image-mug-reference', kind: 'image', assetId: 'asset-mug-reference' }
  ], edges: [] };
  const getTaskContext = new Function('dependencies', `
    const {
      projectRepository, resolveAgentTestSiteId, resolveTaskExecutionUrl, agentTestSiteLabel,
      getTaskInputs, composeTaskPrompt, chrome, agentTestSha256, createTaskScopeKey,
      agentTestSubmissionStates, queue, pendingScopes, retryStates, canPrepareAgentTestTask,
      sanitizeAgentTestName, safeAgentTestPromptPreview
    } = dependencies;
    ${codesSource};
    ${kindSource};
    ${failureSource};
    ${contextSource};
    return agentTestTaskContext;
  `)({
    projectRepository: { loadProject: async (id) => ({ id, name: 'White mug project', graph }) },
    resolveAgentTestSiteId: async () => 'chatopens',
    resolveTaskExecutionUrl: async () => 'https://chatopens.example/c/white-mug',
    agentTestSiteLabel: () => 'ChatOpens GPT',
    getTaskInputs: (currentGraph, id) => {
      assert.equal(currentGraph, graph);
      assert.equal(id, taskId);
      return currentGraph.nodes.slice(1).map((node) => ({ node }));
    },
    composeTaskPrompt: ({ connectedText, prompt }) => `${prompt} ${connectedText.join(' ')}`,
    chrome: { storage: { local: { get: async () => ({}) } } },
    agentTestSha256: async () => 'a'.repeat(64),
    createTaskScopeKey: (project, task) => `${project}:${task}`,
    agentTestSubmissionStates: new Map(),
    queue: { failed: {}, running: [], waiting: [] },
    pendingScopes: new Map(),
    retryStates: new Map(),
    canPrepareAgentTestTask: () => true,
    sanitizeAgentTestName: (name) => name,
    safeAgentTestPromptPreview: (prompt) => prompt.slice(0, 180)
  });

  const context = await getTaskContext(projectId, taskId, 'chatopens').catch((error) => {
    assert.fail(`expected a complete task context, got ${error.errorCode}`);
  });
  assert.equal(context.eligible, true);
  assert.deepEqual(context.binding.inputNodeIds, ['text-mug-brief', 'image-mug-reference']);
  assert.equal(context.summary.taskName, 'White mug product photo');
  assert.equal(context.summary.aspectRatio, '9:16');
  assert.match(context.summary.promptPreview, /9:16/);
  assert.equal(context.referenceCount, 1);

  graph.nodes[0].aspectRatio = 'unsupported-ratio';
  const invalidRatioContext = await getTaskContext(projectId, taskId, 'chatopens');
  assert.equal(invalidRatioContext.summary.aspectRatio, 'auto');
});

test('task context distinguishes summary, binding, and final result object assembly stages', () => {
  const contextSource = backgroundSource.match(/async function agentTestTaskContext\(projectId, taskId, requestedSiteId\) \{[\s\S]*?\n\}/)?.[0];
  const bridgeSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'platform', 'agentTestBridge.js'), 'utf8');
  assert.ok(contextSource, 'background must define the shared task context helper');

  const stages = [
    ['agent_test_context_summary_aspect_ratio_failed', 'const summaryAspectRatio =', ['agent_test_context_summary_aspect_ratio_failed']],
    ['agent_test_context_summary_object_build_failed', 'const summary = {', ['agent_test_context_summary_object_build_failed']],
    ['agent_test_context_binding_object_build_failed', 'const binding = {', ['agent_test_context_binding_object_build_failed']],
    ['agent_test_context_result_reference_count_failed', 'const resultReferenceCount = summary.referenceCount;', ['agent_test_context_result_reference_count_failed']],
    ['agent_test_context_result_assembly_failed', 'return {', [
      'agent_test_context_result_assembly_failed_type_error',
      'agent_test_context_result_assembly_failed_reference_error',
      'agent_test_context_result_assembly_failed_range_error',
      'agent_test_context_result_assembly_failed_syntax_error',
      'agent_test_context_result_assembly_failed_other_error'
    ]]
  ];
  let previousPosition = -1;
  for (const [errorCode, construction, allowlistedCodes] of stages) {
    const stagePosition = contextSource.indexOf(`errorCode = "${errorCode}";`);
    const constructionPosition = contextSource.indexOf(construction, stagePosition);
    assert.ok(stagePosition > previousPosition, `${errorCode} must follow the prior construction stage`);
    assert.ok(constructionPosition > stagePosition, `${errorCode} must be set before its object construction`);
    previousPosition = constructionPosition;
    for (const allowlistedCode of allowlistedCodes) {
      assert.ok(backgroundSource.includes(`"${allowlistedCode}"`), `background must allowlist ${allowlistedCode}`);
      assert.ok(bridgeSource.includes(`'${allowlistedCode}'`), `bridge must allowlist ${allowlistedCode}`);
    }
  }
  assert.doesNotMatch(backgroundSource.match(/var AGENT_TEST_CONTEXT_ERROR_CODES = new Set\(\[[\s\S]*?\]\);/)?.[0], /['"]agent_test_context_result_assembly_failed['"]/);
});

test('final context assembly maps exception kinds to fixed suffixes without raw details', () => {
  const codesSource = backgroundSource.match(/var AGENT_TEST_CONTEXT_ERROR_CODES = new Set\(\[[\s\S]*?\]\);/)?.[0];
  const kindSource = backgroundSource.match(/function agentTestContextErrorKind\(error\) \{[\s\S]*?\n\}/)?.[0];
  const failureSource = backgroundSource.match(/function createAgentTestContextFailure\(errorCode, cause\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(codesSource, 'background must allowlist context error codes');
  assert.ok(kindSource, 'background must map errors to fixed safe kinds');
  assert.ok(failureSource, 'background must construct sanitized context errors');

  const createFailure = new Function(`${codesSource}; ${kindSource}; ${failureSource}; return createAgentTestContextFailure;`)();
  const privateDetails = 'private prompt https://private.example/c/1 token=secret stack=private';
  for (const [name, suffix] of [
    ['TypeError', 'type_error'],
    ['ReferenceError', 'reference_error'],
    ['RangeError', 'range_error'],
    ['SyntaxError', 'syntax_error'],
    ['PrivateFailure', 'other_error']
  ]) {
    const cause = Object.assign(new Error(privateDetails), { name });
    const failure = createFailure('agent_test_context_result_assembly_failed', cause);

    assert.equal(failure.errorCode, `agent_test_context_result_assembly_failed_${suffix}`);
    assert.equal(failure.message, 'Agent test task context failed.');
    assert.doesNotMatch(`${failure.name} ${failure.message} ${failure.stack}`, /private prompt|https:|token=secret|stack=private/i);
  }

  const nonAssemblyFailure = createFailure(
    'agent_test_context_input_collection_failed',
    Object.assign(new TypeError(privateDetails), { name: 'TypeError' })
  );
  assert.equal(nonAssemblyFailure.errorCode, 'agent_test_context_input_collection_failed');
  assert.doesNotMatch(`${nonAssemblyFailure.message} ${nonAssemblyFailure.stack}`, /private prompt|https:|token=secret|stack=private/i);
});

test('main inspect and prepare commands preserve only coded context failures', () => {
  const helperSource = mainSource.match(/function throwAgentTestCommandError\(response, fallbackMessage\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(helperSource, 'main must preserve coded context errors with a fixed message');
  const throwCommandError = new Function(`${helperSource}; return throwAgentTestCommandError;`)();
  const errorCode = 'agent_test_context_input_collection_failed';

  assert.throws(
    () => throwCommandError({ ok: false, errorCode, error: 'private prompt https://private.example/c/1 token=secret' }, 'fallback'),
    (error) => error.errorCode === errorCode
      && error.message === 'Agent test task context failed.'
      && !/private prompt|https:|token=secret/.test(error.message)
  );

  const handlersStart = mainSource.indexOf('const agentTestBridgeHandlers = {');
  const handlersEnd = mainSource.indexOf('\n};', handlersStart + 1);
  const handlers = handlersStart >= 0 && handlersEnd > handlersStart
    ? mainSource.slice(handlersStart, handlersEnd)
    : '';
  for (const command of ['inspect', 'prepare']) {
    const handler = handlers.match(new RegExp(`${command}: async \\(\\{[\\s\\S]*?\\n  \\},`))?.[0] || '';
    assert.match(handler, /throwAgentTestCommandError\(response,/);
  }
});

test('agent test opens or reuses only an app-owned tab for a registered site without activating it', async () => {
  const helper = backgroundSource.match(/async function openAgentTestSite\(siteId\) \{[\s\S]*?\n\}/)?.[0];
  const mirrorHelpers = [
    backgroundSource.match(/async function getSavedGeminiMirrorSession\(\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/async function rememberGeminiMirrorSession\(tab\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/async function openGeminiMirrorTab\(active = true\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/function isGeminiMirrorConversationUrl\(url(?:, title = "")?\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/function isGeminiMirrorConversationTab\(tab\) \{[\s\S]*?\n\}/)?.[0]
  ];
  assert.ok(helper, 'background must define the fixed site open helper');
  assert.ok(mirrorHelpers.every(Boolean), 'background must define the saved Gemini Mirror helpers');
  const registeredSiteIds = ['chatopens', 'chatopensWork', 'geminiMirror', 'chatgpt'];
  const siteLabel = (siteId) => registeredSiteIds.includes(siteId) ? siteId : undefined;
  const compile = (chrome) => new Function(
    'chrome', 'agentTestSiteLabel', 'preferredMirrorRoot', 'isChatOpensHostname',
    `${mirrorHelpers.join('\n')}; ${helper}; return openAgentTestSite;`
  )({
    ...chrome,
    storage: {
      ...chrome.storage,
      local: {
        get: chrome.storage?.local?.get || (async () => ({})),
        set: chrome.storage?.local?.set || (async () => {})
      }
    }
  }, siteLabel, async () => 'https://www.chatopens.ai/',
    (hostname) => ['chatopens.com', 'chatopens.ai', 'chatopens.net', 'chatopens.vip'].some((host) => hostname === host || hostname.endsWith(`.${host}`)));

  for (const siteId of registeredSiteIds) {
    const otherSiteId = registeredSiteIds.find((candidate) => candidate !== siteId);
    const calls = [];
    const open = compile({ tabs: {
      query: async (query) => { calls.push(['query', query]); return [
        { id: 1, siteId: otherSiteId },
        { id: 2, siteId }
      ]; },
      create: async (properties) => { calls.push(['create', properties]); throw new Error('must reuse'); }
    } });
    const reused = await open(siteId);
    assert.deepEqual(reused, { opened: false, reused: true, siteId });
    assert.deepEqual(calls, [['query', {}]]);
    assert.deepEqual(Object.keys(reused).sort(), ['opened', 'reused', 'siteId']);
  }

  const expectedUrls = {
    chatopens: 'https://www.chatopens.ai/',
    chatopensWork: 'https://www.chatopens.ai/',
    geminiMirror: 'https://www.chatopens.net/Web/List.html',
    chatgpt: 'https://chatgpt.com/'
  };
  for (const siteId of registeredSiteIds) {
    const calls = [];
    const open = compile({ tabs: {
      query: async (query) => { calls.push(['query', query]); return []; },
      create: async (properties) => { calls.push(['create', properties]); return { id: 4, siteId }; }
    } });
    const opened = await open(siteId);
    assert.deepEqual(opened, { opened: true, reused: false, siteId });
    assert.deepEqual(calls, [
      ['query', {}],
      ['create', { url: expectedUrls[siteId], active: false, siteId }]
    ]);
    assert.deepEqual(Object.keys(opened).sort(), ['opened', 'reused', 'siteId']);
  }

  const invalidCalls = [];
  const invalid = compile({ tabs: {
    query: async () => { invalidCalls.push('query'); return []; },
    create: async (properties) => { invalidCalls.push(properties); return {}; }
  } });
  await assert.rejects(invalid('gemini'), /site|platform|registered/i);
  assert.deepEqual(invalidCalls, []);
});

test('agent test opens a saved Gemini Mirror conversation in the background', async () => {
  const helper = backgroundSource.match(/async function openAgentTestSite\(siteId\) \{[\s\S]*?\n\}/)?.[0];
  const savedHelpers = [
    backgroundSource.match(/async function getSavedGeminiMirrorSession\(\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/async function rememberGeminiMirrorSession\(tab\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/async function openGeminiMirrorTab\(active = true\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/function isChatOpensHostname\(hostname\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/function isGeminiMirrorConversationUrl\(url(?:, title = "")?\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/function isGeminiMirrorConversationTab\(tab\) \{[\s\S]*?\n\}/)?.[0]
  ];
  assert.ok(helper && savedHelpers.every(Boolean), 'background must wire the agent test open-site helper to saved Gemini Mirror sessions');

  const calls = [];
  const context = {
    URL,
    chrome: {
      storage: { local: {
        get: async () => ({ geminiMirrorSession: { url: 'https://www.chatopens.net/app/conversation-1', title: 'Google Gemini' } }),
        set: async (value) => calls.push(['storage', value])
      } },
      tabs: {
        query: async (query) => { calls.push(['query', query]); return []; },
        create: async (properties) => { calls.push(['create', properties]); return { id: 12, ...properties }; },
        update: async (tabId, properties) => { calls.push(['update', tabId, properties]); }
      }
    },
    agentTestSiteLabel: (siteId) => siteId === 'geminiMirror' ? 'Gemini Mirror' : undefined,
    isChatOpensHostname: (hostname) => ['chatopens.com', 'chatopens.ai', 'chatopens.net', 'chatopens.vip'].some((host) => hostname === host || hostname.endsWith(`.${host}`))
  };
  vm.createContext(context);
  vm.runInContext([...savedHelpers.slice(0, 3), ...savedHelpers.slice(4), helper, 'this.open = openAgentTestSite;'].join('\n'), context);

  assert.deepEqual(JSON.parse(JSON.stringify(await context.open('geminiMirror'))), { opened: true, reused: false, siteId: 'geminiMirror' });
  assert.equal(JSON.stringify(calls), JSON.stringify([
    ['query', {}],
    ['create', { url: 'https://www.chatopens.net/app/conversation-1', active: false, siteId: 'geminiMirror' }]
  ]));
});

test('main agent test command returns only safe metadata for opening a registered site', () => {
  const handlerStart = mainSource.indexOf("'open-site': async ({ siteId }) => {");
  const handlerEnd = mainSource.indexOf('\n  },', handlerStart + 1);
  const handler = handlerStart >= 0 && handlerEnd > handlerStart
    ? mainSource.slice(handlerStart, handlerEnd)
    : '';

  assert.ok(handler, 'main must define the fixed open-site bridge handler');
  assert.match(handler, /AGENT_TEST_OPEN_SITE/);
  assert.match(handler, /siteId/);
  assert.match(handler, /return \{\s*opened: response\.opened === true,\s*reused: response\.reused === true,\s*siteId\s*\}/);
  assert.doesNotMatch(handler, /response\.url|response\.title|tabId|prompt|cookie|image|RUN_TASK/);
});

test('main detail-project command returns project and task metadata without prompts', () => {
  const handlerStart = mainSource.indexOf("'create-detail-project': async ({ projectName, siteId, tasks }) => {");
  const handlerEnd = mainSource.indexOf('\n  },\n  \'open-site\':', handlerStart + 1);
  const handler = handlerStart >= 0 && handlerEnd > handlerStart
    ? mainSource.slice(handlerStart, handlerEnd)
    : '';

  assert.ok(handler, 'main must define the fixed detail-project bridge handler');
  assert.match(handler, /AGENT_TEST_CREATE_DETAIL_PROJECT/);
  assert.match(handler, /projectId: response\.projectId/);
  assert.match(handler, /projectName: response\.projectName/);
  assert.match(handler, /id, name, status, aspectRatio, referenceCount/);
  assert.doesNotMatch(handler, /prompt|RUN_TASK|executeTask/);
});

test('background exposes the open command only through its trusted agent test request branch', () => {
  const start = backgroundSource.indexOf('if (raw && typeof raw.type === "string" && raw.type.startsWith("AGENT_TEST_"))');
  const end = backgroundSource.indexOf('\n  if (!isExtensionMessage(raw))', start + 1);
  const handler = start >= 0 && end > start ? backgroundSource.slice(start, end) : '';

  assert.ok(handler, 'background must define the trusted agent test request branch');
  assert.match(handler, /if \(!isTrustedAgentTestSender\(sender\)\)/);
  assert.match(handler, /case "AGENT_TEST_OPEN_SITE":[\s\S]*?openAgentTestSite\(raw\.siteId\)/);
});

test('background test runs require a trusted sender, skip focus, and retain the mapped window after delivery', () => {
  assert.match(backgroundSource, /function isTrustedAgentTestSender\(sender\)/);
  assert.match(backgroundSource, /agentTestSubmissionStates/);
  assert.match(backgroundSource, /pendingScopes\.set\(key, \{[^\n]*agentTest:/);
  assert.match(backgroundSource, /executeTask\(scope\.projectId, scope\.taskId, scope\.runId, scope\.agentTest === true\)/);
  assert.match(backgroundSource, /if \(!agentTestRun\) \{\s*try \{\s*await chrome\.tabs\.update\(mapped\.tabId, \{ active: true \}\);/);
  assert.match(backgroundSource, /sendWithCurrentChatOpensAdapter\(tabs, scripting, tabId, message, \{ allowResend = true, onSubmitAttempt \} = \{\}/);
  assert.match(backgroundSource, /if \(!allowResend\) throw new Error/);
  assert.match(backgroundSource, /sendWithCurrentChatOpensAdapter\(chrome\.tabs, chrome\.scripting, mapped\.tabId, message, \{\s*allowResend: !agentTestRun && !officialGemini,\s*onSubmitAttempt: agentTestRun \? \(\) => agentTestSubmissionStates\.set\(key, "submitted"\) : undefined\s*\}\)/);
  assert.match(backgroundSource, /pendingScopes\.get\(key\)\?\.agentTest === true \? "non-recoverable"/);
  assert.match(backgroundSource, /scope\?\.agentTest !== true && classifyTaskError\(message\.reason, message\) === "recoverable"/);
  const runStart = backgroundSource.indexOf('if (message.type === "RUN_TASK")');
  const runEnd = backgroundSource.indexOf('if (message.type === "CANCEL_TASK")', runStart + 1);
  const runHandler = runStart >= 0 && runEnd > runStart ? backgroundSource.slice(runStart, runEnd) : '';
  assert.match(runHandler, /await updateScheduler\(async \(\) => \{[\s\S]*agentTestTaskContext\([\s\S]*agentTestApprovals\.consume/);
  const resultStart = backgroundSource.indexOf('if ((message.type === "TASK_RESULT" || message.type === "TASK_ERROR") && !message.persisted)');
  const resultEnd = backgroundSource.indexOf('if (message.type === "SHOW_NOTIFICATION")', resultStart + 1);
  const resultHandler = resultStart >= 0 && resultEnd > resultStart ? backgroundSource.slice(resultStart, resultEnd) : '';
  assert.match(resultHandler, /if \(!backgroundTestRun\) \{\s*void tabRegistry\.hibernate\(key\)/);
});

test('task and result commands return metadata without prompt text or image payloads', () => {
  const tasksStart = backgroundSource.indexOf('async function listAgentTestTasks()');
  const tasksEnd = backgroundSource.indexOf('\nasync function ', tasksStart + 1);
  const tasksHandler = tasksStart >= 0 && tasksEnd > tasksStart ? backgroundSource.slice(tasksStart, tasksEnd) : '';
  const resultStart = backgroundSource.indexOf('async function getAgentTestResult(');
  const resultEnd = backgroundSource.indexOf('\nfunction ', resultStart + 1);
  const resultHandler = resultStart >= 0 && resultEnd > resultStart ? backgroundSource.slice(resultStart, resultEnd) : '';

  assert.match(tasksHandler, /isSafeAgentTestId\(project\.id, "project"\)/);
  assert.match(tasksHandler, /isSafeAgentTestId\(task\.id, "task"\)/);
  for (const field of ['projectName', 'taskName', 'provider', 'status', 'referenceCount']) {
    assert.match(tasksHandler, new RegExp(`\\b${field}\\b`));
  }
  assert.doesNotMatch(tasksHandler, /promptPreview|responseText|base64|document\.title/);
  assert.match(resultHandler, /lastDeliveryId/);
  assert.match(resultHandler, /resultCount/);
  assert.doesNotMatch(resultHandler, /responseText|base64|\.images\b/);
});

test('site listing and status use saved provider settings without requiring a Gemini Mirror tab', async () => {
  const resolverStart = backgroundSource.indexOf('async function resolveAgentTestSiteId(');
  const resolverEndAsync = backgroundSource.indexOf('\nasync function ', resolverStart + 1);
  const resolverEndSync = backgroundSource.indexOf('\nfunction ', resolverStart + 1);
  const resolverEnd = [resolverEndAsync, resolverEndSync].filter((index) => index >= 0).sort((a, b) => a - b)[0];
  const resolverSource = resolverStart >= 0 && resolverEnd > resolverStart
    ? backgroundSource.slice(resolverStart, resolverEnd)
    : '';
  assert.ok(resolverSource, 'background must resolve the selected test site from saved settings');
  const resolverFactory = new Function(
    'chrome', 'CHATOPENS_MIRROR_ROOTS', 'resolveExecutionConversationUrl', 'providerIdForUrl',
    `${resolverSource}; return resolveAgentTestSiteId;`
  );
  let savedUrlReads = 0;
  const resolveExecutionConversationUrl = (_graph, task) => {
    savedUrlReads += 1;
    return task.conversationUrl;
  };
  const providerIdForUrl = (url) => url?.includes('chatgpt') ? 'chatgpt'
    : url?.includes('gemini.google') ? 'gemini'
      : url?.includes('chatopens') ? 'chatopens' : undefined;
  async function resolve(stored, conversationUrl) {
    const chrome = { storage: { local: { get: async (keys) => {
      const values = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (Object.hasOwn(stored, key)) values[key] = stored[key];
      }
      return values;
    } } } };
    const resolver = resolverFactory(chrome, { legacyMirror: 'https://chatopens.example/' }, resolveExecutionConversationUrl, providerIdForUrl);
    return resolver({}, { id: taskId, conversationUrl });
  }

  savedUrlReads = 0;
  assert.equal(await resolve({ [`taskAiProvider:${taskId}`]: 'geminiMirror' }, 'https://chatopens.example/app/1'), 'geminiMirror');
  assert.equal(savedUrlReads, 0, 'explicit Gemini Mirror selection must not need a live session URL');
  assert.equal(await resolve({ preferredAiProvider: 'geminiMirror' }, 'https://chatopens.example/app/1'), 'geminiMirror');
  assert.equal(await resolve({ [`taskMirror:${taskId}`]: 'legacyMirror', preferredAiProvider: 'geminiMirror' }, 'https://chatopens.example/app/1'), 'chatopens');
  assert.equal(await resolve({ [`taskAiProvider:${taskId}`]: 'chatgpt' }, undefined), 'chatgpt');
  assert.equal(await resolve({}, 'https://chatgpt.com/c/1'), 'chatgpt');
  assert.equal(await resolve({}, undefined), 'chatopens');

  const tasksStart = backgroundSource.indexOf('async function listAgentTestTasks()');
  const tasksEnd = backgroundSource.indexOf('\nasync function ', tasksStart + 1);
  const tasksHandler = backgroundSource.slice(tasksStart, tasksEnd);
  const statusStart = backgroundSource.indexOf('async function getAgentTestTaskStatus(');
  const statusEnd = backgroundSource.indexOf('\nasync function ', statusStart + 1);
  const statusHandler = backgroundSource.slice(statusStart, statusEnd);
  assert.match(tasksHandler, /resolveAgentTestSiteId\(/);
  assert.match(statusHandler, /resolveAgentTestSiteId\(/);
  assert.doesNotMatch(tasksHandler, /resolveTaskExecutionUrl\(/);
  assert.doesNotMatch(statusHandler, /resolveTaskExecutionUrl\(|agentTestTaskContext\(/);
});

test('agent test submission becomes submitted only at the outbound send boundary', async () => {
  const adapterStart = backgroundSource.indexOf('async function sendWithCurrentChatOpensAdapter(');
  const adapterEnd = backgroundSource.indexOf('\n}', adapterStart + 1);
  const adapterSource = adapterStart >= 0 && adapterEnd > adapterStart ? backgroundSource.slice(adapterStart, adapterEnd + 2) : '';
  const executeStart = backgroundSource.indexOf('async function executeTask(');
  const executeEnd = backgroundSource.indexOf('\nasync function failStuckTask(', executeStart + 1);
  const executeSource = executeStart >= 0 && executeEnd > executeStart ? backgroundSource.slice(executeStart, executeEnd) : '';

  assert.match(adapterSource, /async function sendWithCurrentChatOpensAdapter\(tabs, scripting, tabId, message, \{ allowResend = true, onSubmitAttempt \} = \{\}\)/);
  assert.match(adapterSource, /onSubmitAttempt\?\.\(\);\s*return await tabs\.sendMessage\(tabId, outbound\)/);
  assert.match(adapterSource, /onSubmitAttempt\?\.\(\);\s*return await tabs\.sendMessage\(tabId, outbound\)/g);
  assert.match(executeSource, /onSubmitAttempt: agentTestRun \? \(\) => agentTestSubmissionStates\.set\(key, "submitted"\) : undefined/);
  assert.doesNotMatch(executeSource, /agentTestSubmissionStates\.set\(key, "submitted"\);\s*await sendWithCurrentChatOpensAdapter/);
  assert.match(executeSource, /allowResend: !agentTestRun/);

  const createAdapter = new Function(
    'probeAdapter', 'providerIdForUrl', 'jsbDiagWrite', 'setTimeout',
    `${adapterSource}; return sendWithCurrentChatOpensAdapter;`
  );
  const message = { expectedConversationUrl: 'https://chatopens.example/' };
  const noDelay = (callback) => { callback(); return 0; };
  let submissionState = 'not_submitted';
  let sends = 0;
  const preSendFailureAdapter = createAdapter(async () => false, () => 'chatopens', () => {}, noDelay);
  await assert.rejects(preSendFailureAdapter(
    { sendMessage: async () => { sends += 1; } },
    { executeScript: async () => { throw new Error('script injection failed'); } },
    1,
    message,
    { allowResend: false, onSubmitAttempt: () => { submissionState = 'submitted'; } }
  ));
  assert.equal(submissionState, 'not_submitted');
  assert.equal(sends, 0);

  const ambiguousSendAdapter = createAdapter(async () => true, () => 'chatopens', () => {}, noDelay);
  await assert.rejects(ambiguousSendAdapter(
    { sendMessage: async () => { sends += 1; throw new Error('send failed'); } },
    { executeScript: async () => { throw new Error('must not retry'); } },
    1,
    message,
    { allowResend: false, onSubmitAttempt: () => { submissionState = 'submitted'; } }
  ));
  assert.equal(submissionState, 'submitted');
  assert.equal(sends, 1);
});

test('native confirmation is shown in the main process and the caller cannot supply approval', () => {
  const handlerStart = mainSource.indexOf('confirm: async ({ approvalId }) => {');
  const handlerEnd = mainSource.indexOf('\n  },\n  wait:', handlerStart + 1);
  const confirmHandler = handlerStart >= 0 && handlerEnd > handlerStart
    ? mainSource.slice(handlerStart, handlerEnd)
    : '';

  assert.ok(confirmHandler, 'main must define the fixed confirm bridge handler');
  assert.match(confirmHandler, /dialog\.showMessageBox/);
  assert.match(confirmHandler, /response !== 0/);
  assert.match(confirmHandler, /AGENT_TEST_APPROVAL_DENY/);
  assert.match(confirmHandler, /agentTest: true/);
  assert.doesNotMatch(confirmHandler, /request\.approved|args\.approved|approved: request/);
  assert.match(mainSource, /createAgentTestBridge/);
  assert.match(mainSource, /before-quit[\s\S]*agentTestBridge[\s\S]*\.close\(\)/);
});

test('main keeps the stable CLI endpoint and publishes candidate endpoints under isolated temp', () => {
  assert.match(mainSource, /const os = require\(['"]node:os['"]\)/);
  assert.match(mainSource, /const SYSTEM_TEMP_DIRECTORY = os\.tmpdir\(\)/);
  assert.match(mainSource, /isPreviewRelease\(app\.getVersion\(\)\) \? app\.getPath\(['"]temp['"]\) : SYSTEM_TEMP_DIRECTORY,\s*['"]huajing-ai-canvas-agent-test['"], ['"]endpoint\.json['"]/);
  assert.ok(mainSource.indexOf('const SYSTEM_TEMP_DIRECTORY = os.tmpdir()') < mainSource.indexOf('configurePackagedAppPaths(app, process)'));
  assert.doesNotMatch(mainSource, /path\.join\(app\.getPath\(['"]temp['"]\), ['"]huajing-ai-canvas-agent-test['"]\)/);
});

test('Gemini official remains excluded from the background test site list', () => {
  const sitesStart = backgroundSource.indexOf('var AGENT_TEST_SITES = [');
  const sitesEnd = backgroundSource.indexOf('\n];', sitesStart + 1);
  const sites = sitesStart >= 0 && sitesEnd > sitesStart ? backgroundSource.slice(sitesStart, sitesEnd) : '';

  assert.ok(sites, 'background must define the fixed registered site list');
  assert.match(sites, /siteId: "chatopens"/);
  assert.match(sites, /siteId: "chatopensWork", label: "ChatOpens GPT 工作", provider: "chatopens"/);
  assert.match(sites, /siteId: "geminiMirror"/);
  assert.match(sites, /siteId: "chatgpt"/);
  assert.doesNotMatch(sites, /siteId: "gemini"/);
});

test('agent test site and task listings expose Work as a supported ChatOpens provider', async () => {
  const sitesStart = backgroundSource.indexOf('var AGENT_TEST_SITES = [');
  const sitesEnd = backgroundSource.indexOf('\n];', sitesStart + 1);
  const siteListSource = sitesStart >= 0 && sitesEnd > sitesStart ? backgroundSource.slice(sitesStart, sitesEnd + 3) : '';
  const siteLabelSource = backgroundSource.match(/function agentTestSiteLabel\(siteId\) \{[\s\S]*?\n\}/)?.[0];
  const listSitesSource = backgroundSource.match(/function listAgentTestSites\(\) \{[\s\S]*?\n\}/)?.[0];
  const listTasksSource = backgroundSource.match(/async function listAgentTestTasks\(\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(siteListSource && siteLabelSource && listSitesSource && listTasksSource, 'background must define its registered site and listing functions');

  const task = { id: 'task-1', kind: 'task', title: 'Work task', status: 'idle' };
  const project = { id: 'project-1', name: 'Project', graph: { nodes: [task] } };
  const context = {
    schedulerReady: Promise.resolve(),
    projectRepository: { listProjects: async () => [project] },
    isSafeAgentTestId: (value, prefix) => value.startsWith(`${prefix}-`),
    getTaskInputs: () => [],
    chrome: { storage: { local: { get: async () => ({}) } } },
    resolveAgentTestSiteId: async () => 'chatopensWork',
    sanitizeAgentTestName: (value) => value || '未命名任务'
  };
  vm.createContext(context);
  vm.runInContext([
    siteListSource,
    siteLabelSource,
    listSitesSource,
    listTasksSource,
    'this.listSites = listAgentTestSites;',
    'this.listTasks = listAgentTestTasks;'
  ].join('\n'), context);

  const sites = JSON.parse(JSON.stringify(context.listSites()));
  assert.ok(sites.some((site) => site.siteId === 'chatopensWork' && site.label === 'ChatOpens GPT 工作' && site.provider === 'chatopens'));
  assert.deepEqual(JSON.parse(JSON.stringify(await context.listTasks())), [{
    projectId: 'project-1',
    projectName: 'Project',
    taskId: 'task-1',
    taskName: 'Work task',
    siteId: 'chatopensWork',
    provider: 'chatopens',
    status: 'idle',
    referenceCount: 0
  }]);
});
