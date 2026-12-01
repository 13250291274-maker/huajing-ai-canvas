const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

require('../renderer/canvas/policyUtils.js');
require('../renderer/canvas/chatopensAdapterPolicy.js');

const root = path.join(__dirname, '..');
const contentSource = fs.readFileSync(path.join(root, 'renderer', 'canvas', 'contentScript.js'), 'utf8');
const backgroundSource = fs.readFileSync(path.join(root, 'renderer', 'canvas', 'background.js'), 'utf8');

function extractBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing block ${startMarker}..${endMarker}`);
  return source.slice(start, end);
}

test('chatopensAdapterPolicy detects temporary URLs, valid promotions, and confirm timeouts', () => {
  const policy = globalThis.__jsbChatOpensPolicy;
  const tempEncoded = 'https://www.chatopens.ai/c/local-chatgpt%3A5688be29-31e6-42bd-b538-86d3b071a5bd';
  const tempDecoded = 'https://www.chatopens.ai/c/local-chatgpt:5688be29-31e6-42bd-b538-86d3b071a5bd';
  const realUrl = 'https://www.chatopens.ai/c/6b090e07-24a0-83e9-87af-1ddb52b5aaf6';

  assert.equal(policy.isTemporaryConversationUrl(tempEncoded), true);
  assert.equal(policy.isTemporaryConversationUrl(tempDecoded), true);
  assert.equal(policy.isTemporaryConversationUrl(realUrl), false);
  assert.equal(policy.isTemporaryConversationUrl('http://www.chatopens.ai/c/local-chatgpt:123'), false);

  assert.equal(policy.isPromotedConversationTransition(tempEncoded, realUrl), true);
  assert.equal(policy.isPromotedConversationTransition('https://chatopens.ai/c/local-chatgpt%3A1', realUrl), true);
  assert.equal(policy.isPromotedConversationTransition(tempEncoded, 'https://www.chatopens.com/c/other'), false);
  assert.equal(policy.isPromotedConversationTransition(realUrl, 'https://www.chatopens.ai/c/other'), false);
  assert.equal(policy.isPromotedConversationTransition(tempEncoded, 'https://www.chatopens.ai/'), false);

  assert.equal(policy.submissionConfirmTimeoutMs('chatopens'), 15000);
  assert.equal(policy.submissionConfirmTimeoutMs('chatgpt'), 6000);
  assert.equal(policy.submissionConfirmTimeoutMs('gemini'), 6000);
});

test('createCompletionConversationCheck tolerates transient re-mount during temp->real promotion and emits callback', () => {
  const fnBlock = extractBlock(
    contentSource,
    '  function submittedTurnIsStillVisible(',
    '  function isTemporaryRetryError('
  );
  let currentUrl = 'https://www.chatopens.ai/c/local-chatgpt%3Atemp-1';
  let turns = [{ innerText: '请生成一张蓝色陶瓷杯海报' }];
  const promotedEvents = [];

  const context = {
    location: { get href() { return currentUrl; } },
    userTurns: () => turns,
    normalizeTurnText: (text) => String(text || '').replace(/\s+/g, ' ').trim(),
    deliveryPolicy: { sameConversation: (a, b) => a === b },
    sameAiProvider: (a, b) => a.startsWith('https://www.chatopens.ai/') && b.startsWith('https://www.chatopens.ai/'),
    providerIdForUrl: (u) => u.startsWith('https://www.chatopens.ai/') ? 'chatopens' : undefined,
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    globalThis: { __jsbChatOpensPolicy: globalThis.__jsbChatOpensPolicy }
  };
  vm.createContext(context);
  vm.runInContext(`${fnBlock}\nglobalThis.createCheck = createCompletionConversationCheck;`, context);

  const check = context.globalThis.createCheck(
    'https://www.chatopens.ai/',
    0,
    '请生成一张蓝色陶瓷杯海报',
    (nextUrl, prevUrl) => promotedEvents.push({ nextUrl, prevUrl })
  );

  assert.equal(check(), true);

  // Switch to real server URL while DOM temporarily unmounts for 2 polls
  currentUrl = 'https://www.chatopens.ai/c/real-uuid-123';
  turns = [];
  assert.equal(check(), false);
  assert.equal(check(), false);

  // User turn re-mounts; 3 continuity checks stabilize and fire onConversationPromoted
  turns = [{ innerText: '请生成一张蓝色陶瓷杯海报' }];
  assert.equal(check(), false);
  assert.equal(check(), false);
  assert.equal(check(), true);
  assert.deepEqual(promotedEvents, [{
    nextUrl: 'https://www.chatopens.ai/c/real-uuid-123',
    prevUrl: 'https://www.chatopens.ai/c/local-chatgpt%3Atemp-1'
  }]);

  // Switching to an unrelated conversation without the prompt still throws
  currentUrl = 'https://www.chatopens.ai/c/unrelated-999';
  turns = [{ innerText: '别的问题' }];
  assert.throws(() => check(), { reason: 'conversation_unavailable' });
});

test('resumeTaskMonitor adopts promoted real URL when prompt continuity is verified and notifies background', async () => {
  const resumeBlock = contentSource.match(/  async function resumeTaskMonitor\(monitor(?:, deliveryId = monitor\.deliveryId)?\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(resumeBlock, 'resumeTaskMonitor must exist');
  const reports = [];
  const context = {
    location: { href: 'https://www.chatopens.ai/c/real-uuid-123' },
    assertExpectedConversation: (expected) => {
      if (expected !== context.location.href) {
        const err = new Error('mismatch');
        err.reason = 'conversation_unavailable';
        throw err;
      }
    },
    deliveryPolicy: { sameConversation: (a, b) => a === b },
    resultBoundary: () => ({ id: 'user-1' }),
    submittedTurnIsStillVisible: () => true,
    report: async (msg) => { reports.push(msg); return { accepted: true }; },
    waitForCompletion: async () => ({ images: ['https://files.openai.com/content?id=1'], responseText: '' }),
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    globalThis: { __jsbChatOpensPolicy: globalThis.__jsbChatOpensPolicy }
  };
  vm.createContext(context);
  vm.runInContext(`${resumeBlock}\nglobalThis.resume = resumeTaskMonitor;`, context);

  const monitor = {
    projectId: 'p1',
    taskId: 't1',
    runId: 'r1',
    expectedConversationUrl: 'https://www.chatopens.ai/c/local-chatgpt%3Atemp-1',
    previousAssistantTurnCount: 0,
    requiresImageResult: true,
    resultContext: { prompt: '请生成海报' },
    baselineGeneratedImageUrls: []
  };
  const result = await context.globalThis.resume(monitor, 'd1');
  assert.equal(result.rawResult.images[0], 'https://files.openai.com/content?id=1');
  assert.equal(monitor.expectedConversationUrl, 'https://www.chatopens.ai/c/real-uuid-123');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].type, 'TASK_MONITOR_URL_UPDATED');
  assert.equal(reports[0].expectedConversationUrl, 'https://www.chatopens.ai/c/real-uuid-123');
});

test('background TASK_MONITOR_URL_UPDATED syncs activeTaskMonitors, tabRegistry, and task.conversationUrl while blocking unrelated chat switches', async () => {
  const start = backgroundSource.indexOf('  if (message.type === "TASK_MONITOR_URL_UPDATED") {');
  const end = backgroundSource.indexOf('  if (message.type === "TASK_STATUS") {', start);
  assert.ok(start >= 0 && end > start, 'background must handle TASK_MONITOR_URL_UPDATED');
  const handlerSnippet = backgroundSource.slice(start, end);

  const tempUrl = 'https://www.chatopens.ai/c/local-chatgpt%3Atemp-1';
  const realUrl = 'https://www.chatopens.ai/c/real-uuid-123';
  const otherRealUrl = 'https://www.chatopens.ai/c/other-uuid-456';
  const key = 'p1:t1';

  const monitors = new Map([[key, {
    projectId: 'p1',
    taskId: 't1',
    runId: 'run-1',
    expectedConversationUrl: tempUrl,
    resultContext: { prompt: 'hello', conversationUrl: tempUrl }
  }]]);
  const updatedRegistry = [];
  const project = { id: 'p1', graph: { nodes: [{ id: 't1', kind: 'task', conversationUrl: tempUrl }] } };

  const invokeHandler = async (message, senderUrl) => {
    let responseValue;
    const context = {
      message,
      sender: { tab: { id: 9, url: senderUrl } },
      sendResponse: (v) => { responseValue = v; },
      schedulerReady: Promise.resolve(),
      createTaskScopeKey: (p, t) => `${p}:${t}`,
      providerIdForUrl: (u) => /^https:\/\/www\.chatopens\.ai\//.test(u) ? 'chatopens' : undefined,
      expectedAiConversationMatches: globalThis.__jsbChatOpensPolicy.matchesConversation,
      isMirrorRootUrl: (u) => u === 'https://www.chatopens.ai/',
      senderMayReportTask: async () => true,
      pendingScopes: new Map([[key, { projectId: 'p1', taskId: 't1', runId: 'run-1' }]]),
      queue: { running: [key] },
      chrome: { storage: { session: { get: async () => ({ activeTaskMonitors: [...monitors] }) } } },
      rememberActiveTaskMonitor: async (k, val) => { monitors.set(k, val); },
      tabRegistry: { updateConversation: (k, u) => updatedRegistry.push([k, u]) },
      projectWrites: { run: async (_p, fn) => fn() },
      projectRepository: {
        mutateProject: async (_p, updater) => {
          const next = updater(project);
          Object.assign(project, next);
        }
      },
      updateTask: (curr, id, fn) => ({
        ...curr,
        graph: { ...curr.graph, nodes: curr.graph.nodes.map((n) => (n.id === id ? fn(n) : n)) }
      }),
      jsbDiagWrite: () => {},
      globalThis: { __jsbChatOpensPolicy: globalThis.__jsbChatOpensPolicy },
      URL
    };
    vm.createContext(context);
    vm.runInContext(`(function(){ ${handlerSnippet} })()`, context);
    await new Promise((r) => setTimeout(r, 15));
    return responseValue;
  };

  const accepted = await invokeHandler({
    type: 'TASK_MONITOR_URL_UPDATED',
    projectId: 'p1',
    taskId: 't1',
    runId: 'run-1',
    previousConversationUrl: tempUrl,
    expectedConversationUrl: realUrl,
    resultContext: { submittedUserId: 'u1' }
  }, realUrl);

  assert.equal(accepted?.accepted, true);
  assert.equal(monitors.get(key).expectedConversationUrl, realUrl);
  assert.equal(monitors.get(key).resultContext.conversationUrl, realUrl);
  assert.deepEqual(updatedRegistry, [[key, realUrl]]);
  assert.equal(project.graph.nodes[0].conversationUrl, realUrl);

  const rejected = await invokeHandler({
    type: 'TASK_MONITOR_URL_UPDATED',
    projectId: 'p1',
    taskId: 't1',
    runId: 'run-1',
    previousConversationUrl: realUrl,
    expectedConversationUrl: otherRealUrl
  }, otherRealUrl);
  assert.equal(rejected?.accepted, false);
  assert.equal(monitors.get(key).expectedConversationUrl, realUrl);
});
