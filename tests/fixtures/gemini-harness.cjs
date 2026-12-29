'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { GeminiTasks } = require('../../src/platform/gemini-tasks');
const read = file => fs.readFileSync(path.join(__dirname, '../../renderer/canvas', file), 'utf8').replaceAll('\r\n', '\n');
const src = read('background.js');
function section(a, b) {
  const start = src.indexOf(a), end = src.indexOf(b, start + a.length);
  if (start < 0 || end < 0) throw Error(a);
  return src.slice(start, end);
}
const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image = { base64, mimeType: 'image/png' };
const app = 'https://gemini.google.com/app';
const prompt = '这5个角色帮我想大概的故事，用于AI生成视频，50字以内';
async function create({ mode = 'text', count = 5, url, failAck = false } = {}) {
  const key = 'p:t', scope = { projectId: 'p', taskId: 't', runId: 'r' };
  const task = { id: 't', kind: 'task', lastRunId: 'r', status: 'queued', prompt, runCount: 0,
    conversationUrl: url, position: { x: 1, y: 2 } };
  let project = { id: 'p', graph: { nodes: [task], edges: [] } }, id;
  const reports = [], assets = [], events = [];
  const tasks = new GeminiTasks(async m => {
    events.push(m);
    const accepted = await context.handleBrowserEvent(m);
    return { accepted };
  });
  const context = vm.createContext({
    crypto, atob, Blob, queue: { running: [key], failed: {} }, pendingScopes: new Map([[key, scope]]),
    chrome: { storage: { local: { get: async k => ({ [k]: mode }) } } },
    jsbDesktop: { geminiBrowser: async (action, data) => {
      if (action !== 'prepare') throw Error('Unexpected IPC');
      id = tasks.prepare(data);
    } },
    collectTaskReferenceImages: async () => ({ images: Array(count).fill(image), inputs: [{ node: { kind: 'text', text: prompt } }] }),
    projectWrites: { run: (id, fn) => fn() }, updateScheduler: async fn => fn(), schedulerReady: Promise.resolve(),
    projectRepository: { loadProject: async () => project,
      mutateProject: async (id, change) => project = await change(project), saveAsset: async blob => String(assets.push(blob)) },
    jsbDiagWrite() {}, jsbReturnTraceWrite() {}, recordDailyStats() {}, createTaskScopeKey: (p,t) => p + ':' + t,
    providerIdForUrl: s => s?.startsWith('https://gemini.google.com/') ? 'gemini' : undefined,
    resultDeliveryPolicy: { isCanvasQueuedAck: response => response.canvasQueued },
    aspectVariantTasks: new Map(), RESULT_RECOVERY_REASONS: new Set(), RECOVERABLE_FAIL_REASONS: new Set(),
    senderMayReportTask() { throw Error('Browser never reports as a site tab'); },
    classifyTaskError: () => 'manual', retryStates: new Map(),
    clearTaskTimeoutAlarm() {}, clearTaskRetryAlarm() {}, noteTaskSuccess() {}, advanceSequentialBatch: async () => null,
    complete: q => ({ ...q, running: [] }), fail: q => ({ ...q, running: [] }),
    removeActiveScope() { tasks.revoke(key, 'r'); },
    broadcast: async m => {
      reports.push(m);
      if (failAck && m.type === 'TASK_RESULT') { failAck = false; return { canvasQueued: false }; }
      return { canvasQueued: true };
    }
  });
  vm.runInContext([
    read('taskPromptPolicy.js'), 'const { composeTaskPrompt } = globalThis.__jsbTaskPromptPolicy;',
    section('function makeId(prefix)', 'function isGeminiMirrorConversationUrl('),
    section('function decodeBase64(base64, mimeType)', '// background-src/shared/protocol.js'),
    section('function taskResultMetadata(', 'async function removeActiveScope('),
    section('const geminiBrowserRuns = ', 'async function executeTask('),
    section('async function handlePageTaskMessage(', 'function isAllowedGeneratedImageUrl(')
  ].join('\n'), context);
  await context.prepareBrowserTask(project, task, key, 'r');
  return { tasks, context, reports, events, assets, get project() { return project; }, id };
}
module.exports = { create, app, image, prompt };
