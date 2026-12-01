const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
require('../renderer/canvas/policyUtils.js');
require('../renderer/canvas/chatopensAdapterPolicy.js');

const bg = readFileSync(path.join(__dirname, '../renderer/canvas/background.js'), 'utf8');
const content = readFileSync(path.join(__dirname, '../renderer/canvas/contentScript.js'), 'utf8');
const ROOT = 'https://www.chatopens.ai/';
const LIST = ROOT + 'Web/List.html';
const CHAT = ROOT + 'c/chat-1';
const run = { projectId: 'p1', taskId: 't1', runId: 'run-1', expectedConversationUrl: ROOT, prompt: 'four images', images: [1, 2, 3, 4] };

function fixture(pages, { reply = { accepted: true, runId: 'run-1' }, isCurrent = () => true } = {}) {
  const start = bg.indexOf('function chatOpensNodeListMatchesRoot(');
  const end = bg.indexOf('async function sendWithCurrentChatOpensAdapter(', start);
  assert.ok(start >= 0 && end > start, 'background must define the readiness handoff');
  let now = 0;
  const sends = [];
  const probes = [];
  const matches = globalThis.__jsbChatOpensPolicy.matchesConversation;
  const context = { URL,
    Date: { now: () => now },
    setTimeout: (resolve, ms) => { now += ms; resolve(); },
    isMirrorRootUrl: (url) => /^https:\/\/www\.chatopens\.ai\/$/.test(url),
    expectedChatOpensConversationMatches: matches,
    isCurrentAdapter: (value) => value?.adapterVersion === 'test',
    jsbDiagWrite: () => {},
    providerIdForUrl: (url) => /^https:\/\/www\.(chatopens\.ai|chatopens\.com)\//.test(url) ? 'chatopens' : undefined
  };
  const sendReadyChatOpensTask = vm.runInNewContext(`${bg.slice(start, end)}\n sendReadyChatOpensTask`, context);
  const tabs = {
    get: async id => ({ id, ...current() }),
    sendMessage: async (id, payload) => {
      if (payload.type === 'CHECK_CHATOPENS_TASK_READY') {
        probes.push({ id, payload });
        const page = current();
        return { adapterVersion: 'test', url: page.url, ready: page.ready, reason: page.reason, documentId: page.documentId };
      }
      sends.push({ id, payload });
      if (reply instanceof Error) throw reply;
      return reply;
    }
  };
  function current() { return pages[Math.min(Math.floor(now / 500), pages.length - 1)]; }
  const waitReasons = [];
  return {
    sends,
    probes,
    waitReasons,
    dispatch: (message = run, options = {}) => sendReadyChatOpensTask(tabs, 37, message, {
      isCurrent,
      onInteractiveWait: (reason) => { waitReasons.push(reason); },
      timeoutMs: 1600,
      ...options
    })
  };
}

test('waits through the node list and document load, then dispatches once only to the ready fresh composer', async () => {
  const f = fixture([
    { url: LIST, status: 'complete', ready: true, documentId: 'node-list' },
    { url: ROOT, status: 'loading' },
    { url: ROOT, status: 'complete', ready: true, documentId: 'new-chat' }
  ]);
  await f.dispatch();
  assert.equal(f.sends.length, 1);
  assert.equal(f.probes.length, 1);
  assert.equal(f.probes[0].payload.prompt, undefined);
  assert.equal(f.probes[0].payload.images, undefined);
  const { payload } = f.sends[0];
  assert.equal(payload.expectedConversationUrl, ROOT);
  assert.equal(payload.dispatchDocumentId, 'new-chat');
  assert.equal(payload.prompt, run.prompt);
  assert.equal(payload.images, run.images);
});

test('a node list that needs user action is never sent the task and gets a specific error', async () => {
  const f = fixture([{ url: LIST, status: 'complete', ready: true, documentId: 'list' }]);
  await assert.rejects(f.dispatch(), { reason: 'manual_action_required' });
  assert.equal(f.sends.length, 0);
});

test('an unrelated conversation (including the root for an explicit continuation) is not accepted', async () => {
  const fresh = fixture([{ url: CHAT, status: 'complete', ready: true, documentId: 'wrong-chat' }]);
  await assert.rejects(fresh.dispatch(), { reason: 'conversation_unavailable' });
  assert.equal(fresh.sends.length, 0);
  const continued = fixture([{ url: ROOT, status: 'complete', ready: true, documentId: 'wrong-root' }]);
  await assert.rejects(continued.dispatch({ ...run, expectedConversationUrl: CHAT }), { reason: 'conversation_unavailable' });
  assert.equal(continued.sends.length, 0);
  const exact = fixture([{ url: CHAT, status: 'complete', ready: true, documentId: 'right-chat' }]);
  await exact.dispatch({ ...run, expectedConversationUrl: CHAT });
  assert.equal(exact.sends[0].payload.expectedConversationUrl, CHAT);
});

test('continuing readiness after cancellation cannot send the task', async () => {
  let observed = 0;
  const f = fixture([{ url: ROOT, status: 'complete', ready: true, documentId: 'chat' }], { isCurrent: () => observed++ === 0 });
  await assert.rejects(f.dispatch(), { reason: 'task_cancelled' });
  assert.equal(f.sends.length, 0);
});

for (const reply of [new Error('document disappeared after dispatch'), { accepted: false }, { accepted: true, runId: 'another-run' }]) {
  test(`does not resend when the same execution did not acknowledge: ${reply.message || JSON.stringify(reply)}`, async () => {
    const f = fixture([{ url: ROOT, status: 'complete', ready: true, documentId: 'chat' }], { reply });
    await assert.rejects(f.dispatch(), { reason: 'submission_unconfirmed' });
    assert.equal(f.sends.length, 1);
  });
}

test('receiver checks the live document and readiness before consuming the run ID', () => {
  const start = content.indexOf('if (raw.type !== "EXECUTE_IN_CHATOPENS_V5"');
  const end = content.indexOf('sendResponse({ accepted: true, runId: message.runId });', start);
  const receiver = content.slice(start, end);
  assert.match(receiver, /dispatchDocumentId[\s\S]*chatOpensDispatchState\(\)[\s\S]*__jsbRunGatePolicy\.accept/);
});


test('the scheduler does not auto-retry a closed or timed-out tab after ordinary ChatOpens was dispatched', async () => {
  const start = bg.indexOf('async function scheduleAutomaticRetry(');
  const end = bg.indexOf('\n}', start);
  const schedule = vm.runInNewContext(`${bg.slice(start, end + 2)}\nscheduleAutomaticRetry`, {});
  for (const reason of ['timeout', 'tab_closed', 'page_not_ready']) {
    assert.equal(await schedule('task', { standardChatOpensDispatched: true }, reason, ''), false);
  }
});

test('rescheduling keeps an already dispatched in-session agent test active without resending it', async () => {
  const start = bg.indexOf('async function startWaitingTasks()');
  const end = bg.indexOf('\n}', start);
  const failures = [];
  const executions = [];
  const key = 'project::task';
  const context = {
    QUEUE_PAUSED: false,
    schedulerRestorePending: false,
    queue: { running: [key], waiting: [] },
    advance: q => q,
    chrome: { storage: { session: {
      get: async () => ({ activeTaskScopes: [[key, 'project']], activeTaskMonitors: [] }),
      set: async () => {}
    } } },
    pendingScopes: new Map([[key, { projectId: 'project', taskId: 'task', runId: 'run', agentTest: true }]]),
    agentTestSubmissionStates: new Map([[key, 'submitted']]),
    activeTabWrites: { run: (_key, func) => func() },
    runningStartedAt: new Map([[key, 42]]),
    runSafe: async result => result,
    executeTask: (...args) => executions.push(args),
    failStuckTask: (_key, reason) => failures.push(reason)
  };
  const startWaitingTasks = vm.runInNewContext(`${bg.slice(start, end + 2)}\nstartWaitingTasks`, context);
  await startWaitingTasks();
  assert.deepEqual(executions, []);
  assert.deepEqual(failures, []);
});

test('waits through ChatOpens login redirect and query callback, then dispatches once when ready', async () => {
  const f = fixture([
    { url: ROOT + 'Web/Login.html', status: 'complete', ready: false },
    { url: ROOT + 'login?redirect=%2F', status: 'complete', ready: false },
    { url: LIST, status: 'complete', ready: true, documentId: 'node-list' },
    { url: ROOT, status: 'loading' },
    { url: ROOT, status: 'complete', ready: true, documentId: 'ready-after-login' }
  ]);
  await f.dispatch();
  assert.deepEqual(f.waitReasons, ['login_required', 'manual_action_required']);
  assert.equal(f.sends.length, 1);
  assert.equal(f.probes.length, 1);
  assert.equal(f.sends[0].payload.dispatchDocumentId, 'ready-after-login');
});

test('waits through homepage login_required and verification_required probe states until ready', async () => {
  const f = fixture([
    { url: ROOT, status: 'complete', ready: false, reason: 'login_required' },
    { url: ROOT, status: 'complete', ready: false, reason: 'verification_required' },
    { url: ROOT, status: 'complete', ready: true, documentId: 'verified-composer' }
  ]);
  await f.dispatch();
  assert.deepEqual(f.waitReasons, ['login_required', 'verification_required']);
  assert.equal(f.sends.length, 1);
  assert.equal(f.sends[0].payload.dispatchDocumentId, 'verified-composer');
});

test('fails cleanly with login_required when user does not complete login within interactiveTimeoutMs', async () => {
  const f = fixture([{ url: ROOT + 'Web/Login.html', status: 'complete', ready: false }]);
  await assert.rejects(f.dispatch(run, { interactiveTimeoutMs: 2500 }), { reason: 'login_required' });
  assert.equal(f.sends.length, 0);
});

test('still immediately rejects page_error, usage_limited, and unrelated /c/... conversations', async () => {
  const pageError = fixture([{ url: ROOT, status: 'complete', ready: false, reason: 'page_error' }]);
  await assert.rejects(pageError.dispatch(), { reason: 'page_error' });
  assert.equal(pageError.sends.length, 0);

  const limited = fixture([{ url: ROOT, status: 'complete', ready: false, reason: 'usage_limited' }]);
  await assert.rejects(limited.dispatch(), { reason: 'usage_limited' });
  assert.equal(limited.sends.length, 0);

  const wrongChat = fixture([{ url: CHAT, status: 'complete', ready: true, documentId: 'wrong' }]);
  await assert.rejects(wrongChat.dispatch(), { reason: 'conversation_unavailable' });
  assert.equal(wrongChat.sends.length, 0);
});
