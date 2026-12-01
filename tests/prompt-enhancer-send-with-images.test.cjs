const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sourcePath = path.join(__dirname, '..', 'renderer', 'canvas', 'promptEnhancerCanvas.js');
const source = fs.readFileSync(sourcePath, 'utf8');

// 提取按钮注入与同步相关的一段（syncButton / syncButtons / ensureSingleButton / ensureButton）
const buttonStart = source.indexOf('  function syncButton(button, card, isSendButton');
const buttonEnd = source.indexOf('  function scan(roots = [], full = false)');
assert.ok(buttonStart > 0 && buttonEnd > buttonStart, '必须能定位按钮注入相关代码');
const buttonSource = source.slice(buttonStart, buttonEnd);

// 提取结果处理相关的一段（sendWithImagesAndRun / handleEnhancementResult）
const resultStart = source.indexOf('  async function sendWithImagesAndRun(');
const resultEnd = source.indexOf('  if (globalThis.chrome?.runtime?.onMessage)', resultStart);
assert.ok(resultStart > 0 && resultEnd > resultStart, '必须能定位结果处理相关代码');
const resultSource = source.slice(resultStart, resultEnd);

/** `[data-jsb-prompt-enhancer-send-button]` -> `jsbPromptEnhancerSendButton` */
function selectorToDatasetKey(selector) {
  return String(selector)
    .replace(/^\[data-/, '')
    .replace(/\]$/, '')
    .replace(/-([a-z])/g, (_m, char) => char.toUpperCase());
}

function createButtonContext() {
  const state = { busy: false, optimized: '', taskId: 'task-1' };
  const created = [];
  const context = {
    // vm 沙箱没有宿主定时器，写回草稿后的等待需要它。
    setTimeout,
    state,
    ICON: '<svg data-role="enhance"></svg>',
    SEND_ICON: '<svg data-role="send"></svg>',
    // 顶部常量不在提取片段里，测试上下文需要补上。
    BUTTON_SELECTOR: '[data-jsb-prompt-enhancer-button]',
    SEND_BUTTON_SELECTOR: '[data-jsb-prompt-enhancer-send-button]',
    created,
    requestCalls: [],
    requestEnhancement(card, button, options = {}) {
      context.requestCalls.push({ card, button, options });
    },
    document: {
      // syncButtons 会按选择器全量同步，这里用 created 数组模拟。
      querySelectorAll(selector) {
        const key = selectorToDatasetKey(selector);
        return created.filter((element) => element.dataset[key]);
      },
      createElement() {
        const element = {
          dataset: {},
          classList: { toggle() {} },
          setAttribute(name, value) { element[name] = value; },
          getAttribute(name) { return element[name]; },
          addEventListener(type, handler) { element.handler = handler; },
          closest: () => context.currentCard,
          isConnected: true
        };
        created.push(element);
        return element;
      }
    }
  };
  context.globalThis = context;
  return context;
}

/** 造一个够用的假任务卡：只支持代码里用到的 querySelector / closest / dataset。 */
function createCard(context, { running = false, hasPrompt = true } = {}) {
  const actions = {
    children: [],
    querySelector(selector) {
      const key = selectorToDatasetKey(selector);
      return actions.children.find((child) => child.dataset[key]) || null;
    },
    appendChild(element) { actions.children.push(element); return element; },
    closest: () => card
  };
  const card = {
    dataset: {},
    querySelector(selector) {
      if (selector === '.task-card__actions') return actions;
      if (selector === 'textarea.task-prompt') return { value: hasPrompt ? 'draft prompt' : '' };
      if (selector === '.task-status') return { getAttribute: () => (running ? 'generating' : 'idle') };
      return null;
    },
    closest: () => card
  };
  context.taskInput = (target) => (target === card ? { value: hasPrompt ? 'draft prompt' : '' } : null);
  context.taskIsRunning = () => running;
  // 按钮的 closest('.task-card') 需要能定位回这张卡，供 syncButtons 使用。
  context.currentCard = card;
  return card;
}

function loadButtons(context) {
  return vm.runInNewContext(
    `(function(){ ${buttonSource}\n return { ensureButton, syncButtons }; })()`,
    context,
    { filename: sourcePath }
  );
}

test('only the send-with-images entry asks the background for reference images', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const policyPath = path.join(__dirname, '..', 'renderer', 'canvas', 'promptEnhancerPolicy.js');
  const context = { globalThis: null };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(policyPath, 'utf8'), context, { filename: policyPath });
  const policy = context.__jsbPromptEnhancerPolicy;

  // 普通增强未声明该字段 -> false
  const plain = policy.validateEnhanceRequest({
    type: 'ENHANCE_CANVAS_PROMPT', projectId: 'p1', taskId: 't1', text: 'draft'
  });
  assert.equal(plain.ok, true);
  assert.equal(plain.withImages, false, '提示词增强默认不带参考图');

  // 带参考图发送显式声明 -> true
  const withImages = policy.validateEnhanceRequest({
    type: 'ENHANCE_CANVAS_PROMPT', projectId: 'p1', taskId: 't1', text: 'draft', withImages: true
  });
  assert.equal(withImages.withImages, true);

  // 字符串等非布尔值不能误开
  const spoofed = policy.validateEnhanceRequest({
    type: 'ENHANCE_CANVAS_PROMPT', projectId: 'p1', taskId: 't1', text: 'draft', withImages: 'true'
  });
  assert.equal(spoofed.withImages, false);
});

test('injects the send-with-images entry right next to the prompt enhancer entry', () => {
  const context = createButtonContext();
  const card = createCard(context);
  const { ensureButton } = loadButtons(context);

  ensureButton(card);

  const enhance = card.querySelector('.task-card__actions').querySelector('[data-jsb-prompt-enhancer-button]');
  const send = card.querySelector('.task-card__actions').querySelector('[data-jsb-prompt-enhancer-send-button]');
  assert.ok(enhance, '必须保留原有的提示词增强按钮');
  assert.ok(send, '必须新增带参考图发送按钮');
  // 视觉一致性：同一个 class、紧邻排列
  assert.equal(send.className, enhance.className);
  assert.equal(card.querySelector('.task-card__actions').children.length, 2);
  assert.match(String(send.innerHTML), /data-role="send"/);
  assert.match(String(enhance.innerHTML), /data-role="enhance"/);
  // 文案风格一致，只是动作不同
  assert.equal(enhance.title, '提示词增强');
  assert.equal(send.title, '带参考图发送');
  assert.equal(send.getAttribute('aria-label'), '带参考图发送');
});

test('reuses the send-with-images entry instead of duplicating it on rescan', () => {
  const context = createButtonContext();
  const card = createCard(context);
  const { ensureButton } = loadButtons(context);

  ensureButton(card);
  ensureButton(card);

  assert.equal(card.querySelector('.task-card__actions').children.length, 2, '重复扫描不应产生重复按钮');
});

test('both entries are disabled together while an enhancement is running', () => {
  const context = createButtonContext();
  const card = createCard(context);
  const { ensureButton, syncButtons } = loadButtons(context);
  ensureButton(card);
  const actions = card.querySelector('.task-card__actions');

  context.state.busy = true;
  syncButtons();
  assert.equal(actions.querySelector('[data-jsb-prompt-enhancer-button]').disabled, true);
  assert.equal(actions.querySelector('[data-jsb-prompt-enhancer-send-button]').disabled, true);

  context.state.busy = false;
  syncButtons();
  assert.equal(actions.querySelector('[data-jsb-prompt-enhancer-send-button]').disabled, false);
});

function createResultContext({ sendResponse, draftWritten = true } = {}) {
  const state = {
    busy: true,
    requestId: 'req-1',
    card: null,
    input: null,
    optimized: '',
    original: 'old prompt',
    taskId: 'task-1',
    sendWithImages: false
  };
  const calls = { compare: 0, errors: [], messages: [], toast: [] };
  const input = { value: 'old prompt' };
  const card = {
    isConnected: true,
    querySelector(selector) {
      if (selector === '.task-status') return { getAttribute: () => 'idle' };
      return null;
    }
  };
  const context = {
    setTimeout,
    state,
    card,
    input,
    RUN_AFTER_DRAFT_DELAY_MS: 1,
    calls,
    // 这两个函数在 IIFE 里与提取片段同级，测试里用桩替代并记录调用。
    disarmResultTimeout() { calls.disarmed = (calls.disarmed || 0) + 1; },
    closeModal(ignorePending) { calls.closedWith = ignorePending; },
    syncButtons() {},
    showCompare() { calls.compare += 1; },
    showError(message) { calls.errors.push(String(message)); },
    cardForTaskId: () => card,
    taskInput: () => input,
    taskIdForCard: () => 'task-1',
    currentProjectId: () => 'project-1',
    taskIsRunning: () => false,
    setCanvasDraft(target, text) {
      if (!draftWritten) return false;
      target.value = text;
      calls.draft = text;
      return true;
    },
    chrome: {
      runtime: {
        async sendMessage(message) {
          calls.messages.push(message);
          return sendResponse ?? { accepted: true, duplicate: false };
        }
      }
    },
    globalThis: null
  };
  context.globalThis = context;
  return { context, state, calls, input };
}

function loadResult(context) {
  return vm.runInNewContext(
    `(function(){ ${resultSource}\n return { sendWithImagesAndRun, handleEnhancementResult }; })()`,
    context,
    { filename: sourcePath }
  );
}

async function flush() {
  // 让 sendWithImagesAndRun 内部的 await 有机会跑完
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

test('send-with-images writes the enhanced draft back and starts the task', async () => {
  const { context, state, calls, input } = createResultContext();
  const { handleEnhancementResult } = loadResult(context);
  state.sendWithImages = true;

  handleEnhancementResult({ type: 'PROMPT_ENHANCEMENT_RESULT', requestId: 'req-1', ok: true, text: 'enhanced prompt' });
  await flush();

  // 写回草稿（与弹窗「采用」一致）+ 走标准 RUN_TASK（后台会自动带上全部参考图）
  assert.equal(input.value, 'enhanced prompt');
  assert.equal(calls.messages.length, 1);
  assert.equal(calls.messages[0].type, 'RUN_TASK');
  assert.equal(calls.messages[0].projectId, 'project-1');
  assert.equal(calls.messages[0].taskId, 'task-1');
  // 该模式不需要用户再确认，因此不应弹出对比框
  assert.equal(calls.compare, 0);
  // 发送前应先收起加载框，且已撤掉超时兜底
  assert.equal(calls.closedWith, false);
  assert.ok(calls.disarmed >= 1);
  assert.deepEqual(calls.errors, []);
});

test('plain enhancement keeps showing the compare dialog and never runs the task', async () => {
  const { context, calls } = createResultContext();
  const { handleEnhancementResult } = loadResult(context);

  handleEnhancementResult({ type: 'PROMPT_ENHANCEMENT_RESULT', requestId: 'req-1', ok: true, text: 'enhanced prompt' });
  await flush();

  assert.equal(calls.compare, 1, '原有链路必须仍然弹出对比框');
  assert.deepEqual(calls.messages, [], '原有链路不应擅自运行任务');
});

test('send-with-images reports the error and skips the run when enhancement fails', async () => {
  const { context, state, calls } = createResultContext();
  const { handleEnhancementResult } = loadResult(context);
  state.sendWithImages = true;

  handleEnhancementResult({ type: 'PROMPT_ENHANCEMENT_RESULT', requestId: 'req-1', ok: false, error: '网页验证失败' });
  await flush();

  assert.equal(calls.errors.length, 1);
  assert.match(calls.errors[0], /验证失败/);
  assert.deepEqual(calls.messages, [], '增强失败时不应发送任务');
});

test('send-with-images aborts when the task is already running', async () => {
  const { context, state, calls } = createResultContext();
  context.taskIsRunning = () => true;
  const { handleEnhancementResult } = loadResult(context);
  state.sendWithImages = true;

  handleEnhancementResult({ type: 'PROMPT_ENHANCEMENT_RESULT', requestId: 'req-1', ok: true, text: 'enhanced prompt' });
  await flush();

  assert.deepEqual(calls.messages, [], '任务运行中不应重复发送');
  assert.equal(calls.errors.length, 1);
});

test('send-with-images surfaces a rejected run request', async () => {
  const { context, state, calls } = createResultContext({ sendResponse: { accepted: false, error: '队列已满' } });
  const { handleEnhancementResult } = loadResult(context);
  state.sendWithImages = true;

  handleEnhancementResult({ type: 'PROMPT_ENHANCEMENT_RESULT', requestId: 'req-1', ok: true, text: 'enhanced prompt' });
  await flush();

  assert.equal(calls.errors.length, 1);
  assert.match(calls.errors[0], /队列已满/);
});

test('stale or unrelated results are ignored', async () => {
  const { context, calls } = createResultContext();
  const { handleEnhancementResult } = loadResult(context);

  handleEnhancementResult({ type: 'PROMPT_ENHANCEMENT_RESULT', requestId: 'other-request', ok: true, text: 'x' });
  handleEnhancementResult({ type: 'TASK_STATUS', requestId: 'req-1', ok: true, text: 'x' });
  await flush();

  assert.equal(calls.compare, 0);
  assert.deepEqual(calls.messages, []);
});
