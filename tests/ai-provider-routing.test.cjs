const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const backgroundSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'canvas', 'background.js'),
  'utf8'
);
const backgroundSubmissionFailurePolicyStart = backgroundSource.indexOf('const AUTO_RECOVERABLE_FAIL_REASONS = new Set([');
const backgroundSubmissionFailurePolicyEnd = backgroundSource.indexOf('\nfunction countPendingRetries()', backgroundSubmissionFailurePolicyStart);
const backgroundSubmissionFailurePolicySource = backgroundSubmissionFailurePolicyStart >= 0 && backgroundSubmissionFailurePolicyEnd > backgroundSubmissionFailurePolicyStart
  ? backgroundSource.slice(backgroundSubmissionFailurePolicyStart, backgroundSubmissionFailurePolicyEnd)
  : '';
const scheduleAutomaticRetrySource = backgroundSource.match(/async function scheduleAutomaticRetry\([\s\S]*?(?=\nasync function resumeAutomaticRetry)/)?.[0] || '';
const providerPolicyPath = path.join(__dirname, '..', 'renderer', 'canvas', 'aiProviderPolicy.js');
const providerPolicySource = fs.existsSync(providerPolicyPath) ? fs.readFileSync(providerPolicyPath, 'utf8') : '';
const contentScriptSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'canvas', 'contentScript.js'),
  'utf8'
);
const hostnameHelper = backgroundSource.match(/function isChatOpensHostname\(hostname\) \{[\s\S]*?\n\}/)?.[0];
const providerResolver = backgroundSource.match(/function providerIdForUrl\(url\) \{[\s\S]*?\n\}/)?.[0];
const taskRootResolver = backgroundSource.match(/async function resolveExecutionMirrorRoot\(task, savedUrl\) \{[\s\S]*?\n\}/)?.[0];
const taskExecutionResolver = backgroundSource.match(/async function resolveTaskExecutionUrl\(graph, task\) \{[\s\S]*?\n\}/)?.[0];
const isGeminiMirrorConversationUrlSource = backgroundSource.match(/function isGeminiMirrorConversationUrl\(url(?:, title = "")?\) \{[\s\S]*?\n\}/)?.[0];
const geminiMirrorConversationTabSource = backgroundSource.match(/function isGeminiMirrorConversationTab\(tab\) \{[\s\S]*?\n\}/)?.[0];
const savedGeminiMirrorSessionSource = backgroundSource.match(/async function getSavedGeminiMirrorSession\(\) \{[\s\S]*?\n\}/)?.[0];
const geminiMirrorConversationResolverBody = backgroundSource.match(/async function resolveGeminiMirrorConversationUrl\(savedUrl\) \{[\s\S]*?\n\}/)?.[0];
const geminiMirrorConversationResolver = [savedGeminiMirrorSessionSource, geminiMirrorConversationResolverBody].join('\n');
const sameAiProviderSource = backgroundSource.match(/function sameAiProvider\(actualUrl, expectedUrl\) \{[\s\S]*?\n\}/)?.[0];
const expectedChatOpensConversationMatcher = backgroundSource.match(/function expectedChatOpensConversationMatches\(actualUrl, expectedUrl\) \{[\s\S]*?\n\}/)?.[0];
const expectedAiConversationMatcher = backgroundSource.match(/function expectedAiConversationMatches\(actualUrl, expectedUrl\) \{[\s\S]*?\n\}/)?.[0];
const tabRegistryClass = backgroundSource.match(/var TabRegistry = class \{[\s\S]*?\n\};/)?.[0];
const senderTaskReportGuard = backgroundSource.match(/async function senderMayReportTask\(message, senderTab, key\) \{[\s\S]*?\n\}/)?.[0];
assert.ok(hostnameHelper, 'background must define ChatOpens hostname validation');
assert.ok(providerResolver, 'background must define provider URL routing');
assert.ok(taskRootResolver, 'background must resolve a task platform URL');
assert.ok(taskExecutionResolver, 'background must apply a task platform choice even when the task already has a saved conversation');
assert.ok(isGeminiMirrorConversationUrlSource, 'background must distinguish Gemini Mirror app pages from the vehicle list');
assert.ok(geminiMirrorConversationTabSource, 'background must recognize a Gemini-titled ChatOpens session as Gemini Mirror');
assert.ok(savedGeminiMirrorSessionSource, 'background must validate the saved Gemini Mirror session');
assert.ok(geminiMirrorConversationResolver, 'background must resolve a selected ChatOpens Gemini mirror conversation');
assert.ok(sameAiProviderSource, 'background must define provider identity matching');
assert.ok(expectedChatOpensConversationMatcher, 'background must define ChatOpens conversation matching');
assert.ok(expectedAiConversationMatcher, 'background must define strict AI conversation matching');
assert.ok(tabRegistryClass, 'background must define the task tab registry');
assert.ok(senderTaskReportGuard, 'background must verify the source of task results');

function runProviderIdForUrl(url) {
  const context = { URL };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`var MIRROR_HOST_SUFFIXES = [".chatopens.com", ".chatopens.ai", ".chatopens.net", ".chatopens.vip"];\n${providerPolicySource}\n${hostnameHelper}\n${providerResolver}\nthis.resolve = providerIdForUrl;`, context);
  return context.resolve(url);
}

function loadProviderPolicy() {
  const context = { URL, globalThis: {} };
  vm.createContext(context);
  vm.runInContext(providerPolicySource, context);
  return context.globalThis.__jsbAiProviderPolicy;
}

function createTaskRootResolver(storage, tabs = [], diagnostics = []) {
  const context = {
    URL,
    chrome: {
      storage: { local: { get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, storage[key]])) } },
      tabs: { query: async () => tabs }
    },
    jsbDiagWrite: (src, msg, data) => diagnostics.push({ src, msg, data }),
    CHATOPENS_MIRROR_ROOTS: {
      com: 'https://www.chatopens.com/',
      ai: 'https://www.chatopens.ai/',
      net: 'https://www.chatopens.net/',
      vip: 'https://www.chatopens.vip/'
    },
    MIRROR_HOST_SUFFIXES: [".chatopens.com", ".chatopens.ai", ".chatopens.net", ".chatopens.vip"],
    AI_PROVIDER_ROOTS: {
      gemini: 'https://gemini.google.com/app',
      chatgpt: 'https://chatgpt.com/'
    },
    __jsbAiProviderPolicy: {
      rootForProvider: (provider) => context.AI_PROVIDER_ROOTS[provider]
    },
    DEFAULT_MIRROR_ID: 'ai',
    readPreferredMirrorId: async () => storage.preferredMirror || 'ai',
    defaultMirrorRoot() { return this.CHATOPENS_MIRROR_ROOTS.ai; },
    preferredMirrorRoot: async () => context.CHATOPENS_MIRROR_ROOTS[storage.preferredMirror] || context.CHATOPENS_MIRROR_ROOTS.ai,
    preferredAiProviderRoot: async () => {
      const provider = storage.preferredAiProvider;
      if (context.AI_PROVIDER_ROOTS[provider]) return context.AI_PROVIDER_ROOTS[provider];
      return context.preferredMirrorRoot();
    }
  };
  context.globalThis = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${hostnameHelper}\n${isGeminiMirrorConversationUrlSource}\n${geminiMirrorConversationTabSource || ''}\n${geminiMirrorConversationResolver}\n${taskRootResolver}\nthis.resolve = resolveExecutionMirrorRoot;`, context);
  return context.resolve;
}

function createTaskExecutionResolver(storage, tabs = []) {
  const context = {
    URL,
    chrome: {
      storage: { local: { get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, storage[key]])) } },
      tabs: { query: async () => tabs }
    },
    CHATOPENS_MIRROR_ROOTS: {
      com: 'https://www.chatopens.com/',
      ai: 'https://www.chatopens.ai/',
      net: 'https://www.chatopens.net/',
      vip: 'https://www.chatopens.vip/'
    },
    MIRROR_HOST_SUFFIXES: [".chatopens.com", ".chatopens.ai", ".chatopens.net", ".chatopens.vip"],
    AI_PROVIDER_ROOTS: { gemini: 'https://gemini.google.com/app', chatgpt: 'https://chatgpt.com/' },
    __jsbAiProviderPolicy: { rootForProvider: (provider) => context.AI_PROVIDER_ROOTS[provider] },
    DEFAULT_MIRROR_ID: 'ai',
    preferredMirrorRoot: async () => context.CHATOPENS_MIRROR_ROOTS[storage.preferredMirror] || context.CHATOPENS_MIRROR_ROOTS.ai,
    defaultMirrorRoot() { return this.CHATOPENS_MIRROR_ROOTS.ai; },
    preferredAiProviderRoot: async () => context.AI_PROVIDER_ROOTS[storage.preferredAiProvider] || context.preferredMirrorRoot(),
    resolveExecutionConversationUrl: (_graph, task) => task.conversationUrl,
    providerIdForUrl: (url) => url ? runProviderIdForUrl(url) : undefined
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${hostnameHelper}\n${isGeminiMirrorConversationUrlSource}\n${geminiMirrorConversationTabSource || ''}\n${geminiMirrorConversationResolver}\n${taskRootResolver}\n${taskExecutionResolver}\nthis.resolve = resolveTaskExecutionUrl;`, context);
  return context.resolve;
}

function createTaskReportGuard(expectedConversationUrl) {
  const key = 'project-1:task-1';
  const context = {
    URL,
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    tabRegistry: {
      taskTabs: new Map([[key, { conversationUrl: expectedConversationUrl }]]),
      ownsTab: (_taskKey, tabId) => tabId === 7
    },
    chrome: { storage: { session: { get: async () => { throw new Error('owned task tab must not use fallback lookup'); } } } }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    senderTaskReportGuard,
    'this.canReportTask = senderMayReportTask;'
  ].join('\n'), context);
  return (url) => context.canReportTask(
    { projectId: 'project-1', taskId: 'task-1' },
    { id: 7, url },
    key
  );
}

function createBackgroundConversationMatcher() {
  const context = { URL, __jsbAiProviderPolicy: loadProviderPolicy() };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'policyUtils.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'chatopensAdapterPolicy.js'), 'utf8'), context);
  vm.runInContext([
    providerResolver,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    'this.matchesExpectedConversation = expectedAiConversationMatches;'
  ].join('\n'), context);
  return context.matchesExpectedConversation;
}

function extractContentScriptFunction(signature) {
  const escapedSignature = signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = contentScriptSource.match(new RegExp(`${escapedSignature}[\\s\\S]*?\\n  \\}`));
  assert.ok(match, `contentScript must define ${signature}`);
  return match[0];
}

function extractOptionalContentScriptFunction(signature) {
  const escapedSignature = signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return contentScriptSource.match(new RegExp(`${escapedSignature}[\\s\\S]*?\\n  \\}`))?.[0] || '';
}

function createChatOpensSubmissionHarness({
  addAssistantTurnAfterClick = false,
  activeGeneration = false,
  initialAssistantTurnCount = 0,
  addUserTurnAfterClick = false,
  userTurnText,
  userTurnHasImage = false,
  clearComposerAfterClick = false,
  shrinkComposerAfterClick = false,
  removeAttachmentsAfterClick = false,
  showErrorPageAfterClick = false,
  retryWithEnter = true
} = {}) {
  const calls = { click: 0, enter: 0, diagnostics: [] };
  const prompt = '生成一张蓝色陶瓷杯静物图';
  const composer = { innerText: prompt, textContent: prompt, focus() {}, dispatchEvent() {} };
  const evidence = { userTurns: [], conversationTurnCount: 0, attachmentCount: 1 };
  const state = { errorPage: false };
  let assistantTurnCount = initialAssistantTurnCount;
  let fakeNow = 0;
  let assistantTurnAdded = false;
  const button = {
    disabled: false,
    tagName: 'BUTTON',
    focus() {},
    getAttribute: () => null,
    click() {
      calls.click += 1;
      if (clearComposerAfterClick) {
        composer.innerText = '';
        composer.textContent = '';
      }
      if (shrinkComposerAfterClick) {
        composer.innerText = prompt.slice(0, 12);
        composer.textContent = prompt.slice(0, 12);
      }
      if (removeAttachmentsAfterClick) evidence.attachmentCount = 0;
      if (addUserTurnAfterClick) {
        const text = userTurnText ?? prompt;
        evidence.userTurns.push({ innerText: text, textContent: text, querySelector: (selector) => userTurnHasImage && selector === 'img' ? {} : null });
      }
      if (showErrorPageAfterClick) state.errorPage = true;
    }
  };
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    location: { href: 'https://www.chatopens.net/c/test' },
    document: { querySelector: () => activeGeneration ? {} : null },
    stopSelector: '[data-testid="stop-button"]',
    pageText: () => state.errorPage
      ? 'ChatGPT 遇到了问题 Something went wrong. Please try again later. Go to Home'
      : prompt,
    userTurns: () => evidence.userTurns,
    assistantTurns: () => Array.from({ length: assistantTurnCount }, () => ({})),
    conversationTurnCount: () => evidence.conversationTurnCount,
    findComposer: () => state.errorPage ? null : composer,
    composerText: (target) => target?.innerText || target?.textContent || '',
    countComposerAttachments: () => evidence.attachmentCount,
    findSendButton: () => button,
    dispatchEnterToComposer: () => { calls.enter += 1; },
    __jsbChatOpensPolicy: { shouldRetryWithEnter: () => retryWithEnter },
    jsbDiagWrite: (_source, message, details) => calls.diagnostics.push({ message, details }),
    jsbDiagSnapshot: () => ({}),
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    Date: { now: () => fakeNow },
    setTimeout: (callback, delay) => {
      fakeNow += delay;
      if (addAssistantTurnAfterClick && calls.click > 0 && !assistantTurnAdded) {
        assistantTurnCount += 1;
        assistantTurnAdded = true;
      }
      callback();
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractOptionalContentScriptFunction('function isChatOpensErrorPage('),
    extractOptionalContentScriptFunction('function logChatOpensErrorPage('),
    extractContentScriptFunction('function normalizeTurnText('),
    extractContentScriptFunction('function promptEvidenceSnippet('),
    extractContentScriptFunction('function promptOccurrenceCount('),
    extractContentScriptFunction('function submissionEvidence('),
    extractContentScriptFunction('async function waitForSubmissionEvidence('),
    extractContentScriptFunction('async function sendComposer('),
    'this.send = sendComposer;'
  ].join('\n'), context);
  return { send: context.send, calls, composer, prompt, evidence, getAssistantTurnCount: () => assistantTurnCount };
}

function createGeminiSubmissionHarness({ provider = 'gemini', text = '', loginCta = true, errorPage = false } = {}) {
  const calls = { upload: 0, setComposerText: 0, send: 0 };
  const composer = {};
  const context = {
    CURRENT_PROVIDER: provider,
    location: { href: provider === 'chatopens' ? 'https://www.chatopens.ai/c/error' : 'https://gemini.google.com/app' },
    document: { querySelectorAll: () => [], querySelector: () => null },
    __jsbAiProviderPolicy: loadProviderPolicy(),
    pageText: () => text,
    findComposer: () => errorPage ? null : composer,
    findUploadInput: () => null,
    hasProminentLoginCta: () => loginCta,
    assertExpectedConversation() {},
    jsbDiagWrite() {},
    jsbDiagSnapshot: () => ({}),
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    userTurns: () => [],
    assistantTurns: () => [],
    turnIdentity: () => '',
    deliveryPolicy: { expectsImage: () => false },
    conversationTurnCount: () => 0,
    createUploadDeliveryLedger: () => ({}),
    uploadImages: async () => { calls.upload += 1; },
    captureGeneratedImageCandidateUrls: () => [],
    setComposerText: () => { calls.setComposerText += 1; },
    waitUntil: async () => {},
    sendComposer: async () => { calls.send += 1; throw new Error('send reached'); }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractOptionalContentScriptFunction('function isChatOpensErrorPage('),
    extractOptionalContentScriptFunction('function logChatOpensErrorPage('),
    extractContentScriptFunction('function normalizeTurnText('),
    extractContentScriptFunction('function inspectPage('),
    extractContentScriptFunction('async function waitForReadyPage('),
    extractContentScriptFunction('async function submitTask(input)'),
    'this.runSubmitTask = submitTask;'
  ].join('\n'), context);
  return { runSubmitTask: context.runSubmitTask, calls };
}

function createGeminiMirrorPromptHarness({ replaceComposerAfterUpload = false, acceptPrompt = true, urlAfterSend = '' } = {}) {
  const calls = { upload: 0, setComposerText: 0, send: 0, reports: [], expectedConversationChecks: [] };
  const firstComposer = { innerText: '', textContent: '', focus() {} };
  let currentComposer = firstComposer;
  const location = { href: 'https://www.chatopens.net/app' };
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    location,
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { requiresEnabledSend: (provider) => provider === 'chatopens' },
    pageText: () => '',
    findComposer: () => currentComposer,
    composerText: (composer) => composer.innerText || composer.textContent || '',
    findUploadInput: () => null,
    hasProminentLoginCta: () => false,
    assertExpectedConversation: (url) => calls.expectedConversationChecks.push(url),
    ensureChatOpensWorkMode: async () => {},
    jsbDiagWrite() {},
    jsbDiagSnapshot: () => ({}),
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    userTurns: () => [],
    assistantTurns: () => [],
    turnIdentity: () => '',
    resultBoundary: () => null,
    providerIdForUrl: () => 'chatopens',
    deliveryPolicy: { expectsImage: () => false, sourceKey: (value) => value },
    conversationTurnCount: () => 0,
    createCompletionConversationCheck: (url) => {
      calls.completionExpectedConversationUrl = url;
      return () => true;
    },
    waitForCompletion: async () => ({}),
    report: async (message) => { calls.reports.push(message); return { accepted: true }; },
    createUploadDeliveryLedger: () => ({}),
    uploadImages: async () => {
      calls.upload += 1;
      if (replaceComposerAfterUpload) currentComposer = { innerText: '', textContent: '', focus() {} };
    },
    captureGeneratedImageCandidateUrls: () => [],
    setComposerText: (composer, value) => {
      calls.setComposerText += 1;
      if (acceptPrompt) {
        composer.innerText = value;
        composer.textContent = value;
      }
    },
    waitUntil: async (check, _timeout, failure) => {
      if (!check()) throw failure;
    },
    findSendButton: () => ({ disabled: false, getAttribute: () => null }),
    countComposerAttachments: () => calls.upload,
    sendComposer: async (_userTurnCount, _conversationTurnCount, composer) => {
      calls.composerAtSendIsCurrent = composer === currentComposer;
      if (composer !== currentComposer) return;
      calls.send += 1;
      calls.promptAtSend = composer.innerText || composer.textContent || '';
      if (urlAfterSend) location.href = urlAfterSend;
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractContentScriptFunction('function isChatOpensErrorPage('),
    extractContentScriptFunction('function logChatOpensErrorPage('),
    extractContentScriptFunction('function inspectPage('),
    extractContentScriptFunction('async function waitForReadyPage('),
    extractContentScriptFunction('function normalizeTurnText('),
    extractContentScriptFunction('async function submitTask(input)'),
    'this.runSubmitTask = submitTask;'
  ].join('\n'), context);
  return { runSubmitTask: context.runSubmitTask, calls, firstComposer, location, getCurrentComposer: () => currentComposer };
}

test('routes only official HTTPS provider hosts, while preserving the ChatOpens mirrors', () => {
  assert.equal(runProviderIdForUrl('https://www.chatopens.ai/c/1'), 'chatopens');
  assert.equal(runProviderIdForUrl('https://gemini.google.com/app'), 'gemini');
  assert.equal(runProviderIdForUrl('https://chatgpt.com/'), 'chatgpt');
  assert.equal(runProviderIdForUrl('https://notgemini.google.com/app'), undefined);
  assert.equal(runProviderIdForUrl('https://chatgpt.com.evil.example/'), undefined);
  assert.equal(runProviderIdForUrl('http://gemini.google.com/app'), undefined);
});

test('declares the official sites and provider policy in the extension manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'canvas', 'manifest.json'),
    'utf8'
  ));
  const script = manifest.content_scripts.find((entry) => entry.js.includes('contentScript.js'));

  assert.ok(manifest.host_permissions.includes('https://gemini.google.com/*'));
  assert.ok(manifest.host_permissions.includes('https://chatgpt.com/*'));
  assert.ok(script.matches.includes('https://gemini.google.com/*'));
  assert.ok(script.matches.includes('https://chatgpt.com/*'));
  assert.ok(script.js.includes('aiProviderPolicy.js'));
});

test('defines distinct prompt, upload, send, and image host rules for Gemini and ChatGPT', () => {
  const policyPath = path.join(__dirname, '..', 'renderer', 'canvas', 'aiProviderPolicy.js');
  assert.ok(fs.existsSync(policyPath), 'provider selectors and image-host rules must live in the shared policy');
  const context = { URL, globalThis: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(policyPath, 'utf8'), context);
  const policy = context.globalThis.__jsbAiProviderPolicy;

  assert.ok(policy.selectorsForProvider('gemini', 'composer').some((value) => value.includes('rich-textarea')));
  assert.ok(policy.selectorsForProvider('gemini', 'assistantTurn').includes('model-response'));
  assert.ok(policy.selectorsForProvider('gemini', 'userTurn').includes('user-query'));
  assert.ok(policy.selectorsForProvider('gemini', 'uploadInput').some((value) => value.includes('file')));
  assert.ok(policy.selectorsForProvider('gemini', 'sendButton').some((value) => value.includes('Send')));
  assert.ok(policy.selectorsForProvider('chatgpt', 'composer').includes('#prompt-textarea'));
  assert.equal(policy.isAllowedGeneratedImageUrl('https://lh3.googleusercontent.com/generated/a.png', 'gemini'), true);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://lh3.googleusercontent.com/generated/a.png', 'chatgpt'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://lh3.googleusercontent.com.evil.example/a.png', 'gemini'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.oaiusercontent.com/generated/a.png', 'chatgpt'), true);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.openai.com/content?id=file_123&cdn=1', 'chatopens'), true);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.openai.com/content?id=file_123&cdn=1', 'chatgpt'), true);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.openai.com/content?id=file_123&cdn=1', 'gemini'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('http://files.openai.com/content?id=file_123', 'chatopens'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.openai.com:443/content?id=file_123', 'chatopens'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://user@files.openai.com/content?id=file_123', 'chatopens'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.openai.com/other?id=file_123', 'chatopens'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://files.openai.com.evil.example/content?id=1', 'chatopens'), false);
  assert.equal(policy.isAllowedGeneratedImageUrl('https://lh3.googleusercontent.com:443/generated/a.png', 'gemini'), false);
  assert.equal(policy.matchesConversation('https://chatgpt.com/c/one?model=a', 'https://chatgpt.com/c/one?model=b'), true);
  assert.equal(policy.matchesConversation('https://chatgpt.com/c/two', 'https://chatgpt.com/c/one'), false);
  assert.equal(policy.matchesConversation('https://chatgpt.com/c/new', 'https://chatgpt.com/'), true);
  assert.equal(policy.matchesConversation('https://gemini.google.com/app/new', 'https://gemini.google.com/app'), true);
  assert.equal(policy.hasTaskContent('生成一张图', 0), true);
  assert.equal(policy.hasTaskContent('', 1), true);
  assert.equal(policy.hasTaskContent('  ', 0), false);
  assert.equal(policy.hasRequiredImageResult(true, 0), false);
  assert.equal(policy.hasRequiredImageResult(true, 1), true);
  assert.equal(policy.hasRequiredImageResult(false, 0), true);
  assert.equal(policy.isEmbeddedLoginBlocked('gemini', 'This browser or app may not be secure'), true);
  assert.equal(policy.isEmbeddedLoginBlocked('chatgpt', 'This browser or app may not be secure'), false);
  const regionMessage = 'Gemini 目前不支持你所在的地区。敬请期待！';
  assert.equal(policy.isRegionUnavailable?.('gemini', regionMessage), true);
  assert.equal(policy.isRegionUnavailable?.('chatgpt', regionMessage), false);
  assert.equal(policy.isRegionUnavailable?.('chatopens', regionMessage), false);
});

test('Gemini send selectors include the aria-label used by the current send button', () => {
  const context = { URL, globalThis: {} };
  vm.createContext(context);
  vm.runInContext(providerPolicySource, context);
  const policy = context.globalThis.__jsbAiProviderPolicy;

  assert.ok(policy.selectorsForProvider('gemini', 'sendButton').includes('button[aria-label="发送"]'));
});

test('Gemini login CTA blocks task submission even when the composer is present', async () => {
  const { runSubmitTask, calls } = createGeminiSubmissionHarness();
  let error;

  try {
    await runSubmitTask({
      expectedConversationUrl: 'https://gemini.google.com/app',
      prompt: '生成一张图片',
      images: []
    });
  } catch (caught) {
    error = caught;
  }

  assert.deepEqual(calls, { upload: 0, setComposerText: 0, send: 0 });
  assert.equal(error?.reason, 'login_required');
});

test('Gemini region-unavailable page blocks upload, prompt fill, and send', async () => {
  const { runSubmitTask, calls } = createGeminiSubmissionHarness({
    text: 'Gemini 目前不支持你所在的地区。敬请期待！',
    loginCta: false
  });
  let error;

  try {
    await runSubmitTask({
      expectedConversationUrl: 'https://gemini.google.com/app',
      prompt: '生成一张图片',
      images: [{ data: 'reference-image' }]
    });
  } catch (caught) {
    error = caught;
  }

  assert.deepEqual(calls, { upload: 0, setComposerText: 0, send: 0 });
  assert.equal(error?.reason, 'region_unavailable');
  assert.match(error?.message || '', /地区|region/i);
});

test('Gemini Mirror does not upload a reference image when the task has no prompt', async () => {
  const { runSubmitTask, calls } = createGeminiMirrorPromptHarness();
  let error;

  try {
    await runSubmitTask({
      expectedConversationUrl: 'https://www.chatopens.net/app',
      prompt: '',
      images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
      uiAdapterProfile: 'geminiMirror'
    });
  } catch (caught) {
    error = caught;
  }

  assert.equal(error?.reason, 'prompt_missing');
  assert.equal(calls.upload, 0);
  assert.equal(calls.send, 0);
});

test('Gemini Mirror uses the current composer after upload and verifies prompt text before send', async () => {
  const { runSubmitTask, calls } = createGeminiMirrorPromptHarness({ replaceComposerAfterUpload: true });

  await runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '生成一张蓝色陶瓷杯静物图',
    images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
    uiAdapterProfile: 'geminiMirror'
  });

  assert.equal(calls.upload, 1);
  assert.equal(calls.promptAtSend, '生成一张蓝色陶瓷杯静物图');
  assert.equal(calls.send, 1);
});

test('Gemini Mirror never sends when prompt text did not enter the composer', async () => {
  const { runSubmitTask, calls } = createGeminiMirrorPromptHarness({ acceptPrompt: false });
  let error;

  try {
    await runSubmitTask({
      expectedConversationUrl: 'https://www.chatopens.net/app',
      prompt: '生成一张蓝色陶瓷杯静物图',
      images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
      uiAdapterProfile: 'geminiMirror'
    });
  } catch (caught) {
    error = caught;
  }

  assert.equal(error?.reason, 'composer_not_ready');
  assert.equal(calls.upload, 1);
  assert.equal(calls.send, 0);
});

test('ChatOpens GPT keeps its existing image-only task path', async () => {
  const { runSubmitTask, calls } = createGeminiMirrorPromptHarness();

  await runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '',
    images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
    uiAdapterProfile: 'chatopens'
  });

  assert.equal(calls.upload, 1);
  assert.equal(calls.send, 1);
});

test('ChatOpens Chat refreshes a replaced composer and falls back to the original when it remains current', async () => {
  const { runSubmitTask, calls, firstComposer, getCurrentComposer } = createGeminiMirrorPromptHarness({ replaceComposerAfterUpload: true });
  const prompt = '把参考图做成清晰的商品主图';

  await runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt,
    images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
    uiAdapterProfile: 'chatopens'
  });

  assert.deepEqual({
    detachedComposerText: firstComposer.innerText,
    currentComposerText: getCurrentComposer().innerText,
    send: calls.send,
    sendTargetIsCurrent: calls.composerAtSendIsCurrent,
    promptAtSend: calls.promptAtSend
  }, {
    detachedComposerText: '',
    currentComposerText: prompt,
    send: 1,
    sendTargetIsCurrent: true,
    promptAtSend: prompt
  });

  const fallback = createGeminiMirrorPromptHarness();
  await fallback.runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt,
    images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
    uiAdapterProfile: 'chatopens'
  });
  assert.deepEqual({
    composerText: fallback.firstComposer.innerText,
    send: fallback.calls.send,
    sendTargetIsCurrent: fallback.calls.composerAtSendIsCurrent,
    promptAtSend: fallback.calls.promptAtSend
  }, {
    composerText: prompt,
    send: 1,
    sendTargetIsCurrent: true,
    promptAtSend: prompt
  });
});

test('ChatOpens Chat and Work register the post-send route as their result monitor URL', async () => {
  const originalUrl = 'https://www.chatopens.net/c/WEB:temporary-id';
  const resolvedUrl = 'https://www.chatopens.net/c/formal-conversation-id';
  const matchesExpectedConversation = createBackgroundConversationMatcher();

  assert.equal(matchesExpectedConversation(originalUrl, originalUrl), true);
  assert.equal(matchesExpectedConversation(resolvedUrl, originalUrl), false);

  for (const uiAdapterProfile of ['chatopens', 'chatopensWork']) {
    const harness = createGeminiMirrorPromptHarness({ urlAfterSend: resolvedUrl });
    harness.location.href = originalUrl;

    await harness.runSubmitTask({
      expectedConversationUrl: originalUrl,
      prompt: '生成一张蓝色陶瓷杯静物图',
      images: [],
      uiAdapterProfile
    });

    const monitor = harness.calls.reports.find((message) => message.type === 'TASK_MONITOR_STARTED');
    assert.ok(monitor, `${uiAdapterProfile} should register a monitor after sending`);
    assert.equal(monitor.expectedConversationUrl, resolvedUrl, `${uiAdapterProfile} should monitor the post-send route`);
    assert.equal(matchesExpectedConversation(harness.location.href, monitor.expectedConversationUrl), true);
    assert.equal(matchesExpectedConversation(harness.location.href, originalUrl), false);
    assert.ok(harness.calls.expectedConversationChecks.length > 0);
    assert.ok(harness.calls.expectedConversationChecks.every((url) => url === originalUrl), 'pre-send checks must retain the original expected URL');
    assert.equal(harness.calls.completionExpectedConversationUrl, originalUrl, 'completion checks must retain the original task route');
  }
});

test('recognizes the current ChatGPT user-turn wrapper', () => {
  const context = { URL, globalThis: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(providerPolicyPath, 'utf8'), context);
  const policy = context.globalThis.__jsbAiProviderPolicy;

  assert.ok(policy.selectorsForProvider('chatgpt', 'userTurn').includes('[class~="group/user-message"]'));
});

test('recognizes ChatGPT-style user turns on the ChatOpens mirror', () => {
  const context = { URL, globalThis: {} };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(providerPolicyPath, 'utf8'), context);
  const policy = context.globalThis.__jsbAiProviderPolicy;

  assert.ok(policy.selectorsForProvider('chatopens', 'userTurn').includes('[class~="group/user-message"]'));
});

test('uses the task-specific Gemini or ChatGPT choice before the global default', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'gemini',
    preferredAiProvider: 'chatgpt'
  });

  assert.equal(await resolve({ id: 'task-1' }), 'https://gemini.google.com/app');
  assert.equal(await resolve({ id: 'task-2' }), 'https://chatgpt.com/');
});

test('keeps legacy taskProvider and preferredMirror settings as ChatOpens settings', async () => {
  const resolve = createTaskRootResolver({
    'taskProvider:task-1': 'com',
    preferredMirror: 'com'
  });

  assert.equal(await resolve({ id: 'task-1' }), 'https://www.chatopens.com/');
});

test('rejects invalid provider preferences and falls back to the ChatOpens default', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'evil.example',
    preferredAiProvider: 'evil.example',
    preferredMirror: 'missing'
  });

  assert.equal(await resolve({ id: 'task-1' }), 'https://www.chatopens.ai/');
  assert.equal(await resolve({ id: 'task-2' }), 'https://www.chatopens.ai/');
});

test('allows ChatOpens mirror selection to remain separate from the platform choice', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'chatopens',
    'taskMirror:task-1': 'net',
    preferredAiProvider: 'gemini',
    preferredMirror: 'com'
  });

  assert.equal(await resolve({ id: 'task-1' }), 'https://www.chatopens.net/');
  assert.equal(await resolve({ id: 'task-2' }), 'https://gemini.google.com/app');
});

test('explicit task platform reroutes a saved conversation only when the provider changes', async () => {
  const resolve = createTaskExecutionResolver({ 'taskAiProvider:task-1': 'gemini' });
  assert.equal(await resolve({}, { id: 'task-1', conversationUrl: 'https://chatgpt.com/c/old' }), 'https://gemini.google.com/app');
  assert.equal(await resolve({}, { id: 'task-1', conversationUrl: 'https://gemini.google.com/app/session-1' }), 'https://gemini.google.com/app/session-1');
  assert.equal(await resolve({}, { id: 'task-2', conversationUrl: 'https://chatgpt.com/c/keep' }), 'https://chatgpt.com/c/keep');
});

test('opening a task after its provider changes opens the selected provider instead of its mapped old tab', async () => {
  const storage = {
    'taskAiProvider:task-1': 'gemini',
    preferredAiProvider: 'gemini'
  };
  const resolve = createTaskExecutionResolver(storage);
  const task = { id: 'task-1', conversationUrl: 'https://chatgpt.com/c/old' };
  const expectedUrl = await resolve({}, task);
  assert.equal(expectedUrl, 'https://gemini.google.com/app');

  const calls = { create: [], update: [] };
  const tabs = {
    get: async (tabId) => ({ id: tabId, url: 'https://chatgpt.com/c/old' }),
    query: async () => [],
    create: async (properties) => {
      calls.create.push(properties);
      return { id: 8, url: properties.url };
    },
    update: async (tabId, properties) => calls.update.push({ tabId, ...properties })
  };
  const context = {
    URL,
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: () => false },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    isProviderRootUrl: (url) => url === 'https://gemini.google.com/app',
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null);'
  ].join('\n'), context);
  const registry = context.createRegistry(tabs);
  registry.taskTabs.set('project-1:task-1', { tabId: 7, conversationUrl: task.conversationUrl });

  const opened = await registry.open('project-1:task-1', expectedUrl);
  assert.equal(opened.tabId, 8);
  assert.equal(opened.conversationUrl, expectedUrl);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].url, expectedUrl);
  assert.equal(calls.create[0].active, false);
  assert.deepEqual(calls.update, [{ tabId: 8, active: true }]);
});

test('Gemini Mirror task tabs never reuse a ChatOpens GPT session with the same URL', async () => {
  const candidates = [
    { id: 7, siteId: 'chatopens', url: 'https://www.chatopens.net/app/' },
    { id: 8, siteId: 'geminiMirror', url: 'https://www.chatopens.net/app/' }
  ];
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    geminiMirrorConversationTabSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab'); },
    query: async () => candidates,
    create: async () => { throw new Error('must reuse Gemini Mirror tab'); }
  });

  const selected = await registry.ensure('project-1:task-1', candidates[0].url, 'geminiMirror');

  assert.equal(selected.tabId, 8);
});

test('Gemini Mirror task tabs reuse a Gemini-titled ChatOpens session', async () => {
  const candidate = {
    id: 9,
    siteId: 'chatopens',
    title: 'Google Gemini',
    url: 'https://www.chatopens.net/app'
  };
  const calls = { create: [] };
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    geminiMirrorConversationTabSource || '',
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null); this.matchesGeminiTab = isGeminiMirrorConversationTab; this.matchesConversation = expectedAiConversationMatches;'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab'); },
    query: async () => [candidate],
    create: async (properties) => {
      calls.create.push(properties);
      throw new Error('must reuse Gemini Mirror tab');
    }
  });

  assert.equal(context.matchesGeminiTab(candidate), true);
  assert.equal(context.matchesConversation(candidate.url, candidate.url), true);

  const selected = await registry.ensure('project-1:task-2', candidate.url, 'geminiMirror');

  assert.equal(selected.tabId, candidate.id);
  assert.equal(calls.create.length, 0);
});

test('Gemini Mirror task tabs reopen the validated saved session when no live tab remains', async () => {
  const savedSession = {
    url: 'https://www.chatopens.net/c/conversation-1',
    title: 'Google Gemini'
  };
  const calls = { create: [] };
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    chrome: { storage: { local: { get: async () => ({ geminiMirrorSession: savedSession }) } } },
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    geminiMirrorConversationTabSource,
    savedGeminiMirrorSessionSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab'); },
    query: async () => [],
    create: async (properties) => {
      calls.create.push(properties);
      return { id: 42, ...properties };
    }
  });

  const restored = await registry.ensure('project-1:task-saved', savedSession.url, 'geminiMirror');

  assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
    tabId: 42,
    conversationUrl: savedSession.url
  });
  assert.deepEqual(JSON.parse(JSON.stringify(calls.create)), [{
    url: savedSession.url,
    active: false,
    siteId: 'geminiMirror'
  }]);
});

test('Gemini Mirror reuses its session when the conversation route changes within the app', async () => {
  const candidate = {
    id: 11,
    siteId: 'geminiMirror',
    title: 'Google Gemini',
    url: 'https://www.chatopens.net/app/chat/session-1'
  };
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    geminiMirrorConversationTabSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab'); },
    query: async () => [candidate],
    create: async () => { throw new Error('must reuse the Gemini Mirror session'); }
  });
  registry.taskTabs.set('project-1:previous-task', {
    tabId: candidate.id,
    conversationUrl: 'https://www.chatopens.net/app',
    siteId: 'geminiMirror'
  });

  const selected = await registry.ensure('project-1:task-4', 'https://www.chatopens.net/app', 'geminiMirror');

  assert.equal(selected.tabId, candidate.id);
  assert.equal(selected.conversationUrl, candidate.url);
});

test('Gemini Mirror opens an isolated task page when its selected session is already mapped', async () => {
  const candidate = {
    id: 11,
    siteId: 'geminiMirror',
    title: 'Google Gemini',
    url: 'https://www.chatopens.net/app/chat/session-1'
  };
  const calls = { create: [] };
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    geminiMirrorConversationTabSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs, isTaskRunning) => new TabRegistry(tabs, null, isTaskRunning);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab for this task'); },
    query: async () => [candidate],
    create: async (properties) => {
      calls.create.push(properties);
      return { id: 12, siteId: properties.siteId, url: properties.url };
    }
  }, (taskId) => taskId === 'project-1:previous-task');
  registry.taskTabs.set('project-1:previous-task', {
    tabId: candidate.id,
    conversationUrl: candidate.url,
    siteId: 'geminiMirror'
  });

  const selected = await registry.ensure('project-1:task-5', 'https://www.chatopens.net/app', 'geminiMirror');

  assert.equal(selected.tabId, 12);
  assert.equal(selected.conversationUrl, candidate.url);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].url, candidate.url);
  assert.equal(calls.create[0].active, false);
  assert.equal(calls.create[0].siteId, 'geminiMirror');
});

test('concurrent Gemini Mirror tasks reserve separate pages and release the original after completion', async () => {
  const candidate = {
    id: 16,
    siteId: 'geminiMirror',
    title: 'Google Gemini',
    url: 'https://www.chatopens.net/app'
  };
  const running = new Set(['project-1:task-a', 'project-1:task-b']);
  let queryCalls = 0;
  let nextTabId = 17;
  let releaseQueries;
  const queryGate = new Promise((resolve) => { releaseQueries = resolve; });
  const calls = { create: [] };
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    geminiMirrorConversationTabSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs, isTaskRunning) => new TabRegistry(tabs, null, isTaskRunning);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab for this task'); },
    query: async () => {
      queryCalls += 1;
      if (queryCalls === 2) releaseQueries();
      await queryGate;
      return [candidate];
    },
    create: async (properties) => {
      calls.create.push(properties);
      return { id: nextTabId++, siteId: properties.siteId, url: properties.url };
    }
  }, (taskId) => running.has(taskId));

  const [first, second] = await Promise.all([
    registry.ensure('project-1:task-a', candidate.url, 'geminiMirror'),
    registry.ensure('project-1:task-b', candidate.url, 'geminiMirror')
  ]);

  assert.notEqual(first.tabId, second.tabId);
  assert.equal(calls.create.length, 1);
  running.clear();
  const next = await registry.ensure('project-1:task-c', candidate.url, 'geminiMirror');
  assert.equal(next.tabId, candidate.id);
});

test('ChatOpens GPT task tabs do not reuse a Gemini-titled session', async () => {
  const candidates = [
    { id: 9, siteId: 'chatopens', title: 'Google Gemini', url: 'https://www.chatopens.net/app' },
    { id: 10, siteId: 'chatopens', title: 'ChatGPT', url: 'https://www.chatopens.net/app' }
  ];
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    hostnameHelper,
    isGeminiMirrorConversationUrlSource,
    geminiMirrorConversationTabSource,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab'); },
    query: async () => candidates,
    create: async () => { throw new Error('must reuse the ChatOpens GPT tab'); }
  });

  const selected = await registry.ensure('project-1:task-3', candidates[0].url, 'chatopens');

  assert.equal(selected.tabId, candidates[1].id);
});

test('ChatOpens GPT keeps completed task tabs claimed to preserve separate conversations', async () => {
  const candidate = { id: 14, siteId: 'chatopens', title: 'ChatGPT', url: 'https://www.chatopens.net/c/conversation-1' };
  const calls = { create: [] };
  const context = {
    URL,
    MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
    globalThis: {},
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { matchesConversation: (actual, expected) => actual === expected },
    providerIdForUrl: (url) => runProviderIdForUrl(url),
    safeAiProviderUrl: (url) => url,
    aiProviderSearchPatterns: () => ['https://www.chatopens.net/*'],
    isProviderRootUrl: () => false,
    isMirrorRootUrl: () => false,
    jsbDiagWrite() {},
    ConversationUnavailableError: class extends Error {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    providerResolver,
    sameAiProviderSource,
    expectedChatOpensConversationMatcher,
    expectedAiConversationMatcher,
    tabRegistryClass,
    'this.createRegistry = (tabs) => new TabRegistry(tabs, null);'
  ].join('\n'), context);
  const registry = context.createRegistry({
    get: async () => { throw new Error('no mapped tab for this task'); },
    query: async () => [candidate],
    create: async (properties) => {
      calls.create.push(properties);
      return { id: 15, url: properties.url };
    }
  });
  registry.taskTabs.set('project-1:previous-task', {
    tabId: candidate.id,
    conversationUrl: candidate.url,
    siteId: 'chatopens'
  });

  const selected = await registry.ensure('project-1:task-6', candidate.url, 'chatopens');

  assert.equal(selected.tabId, 15);
  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0].url, candidate.url);
});

test('Gemini UI on a ChatOpens host opens its attachment menu item before assigning files', async () => {
  const calls = { attachmentButton: 0, menuItem: 0, assignedFiles: 0 };
  let menuOpened = false;
  let inputReady = false;
  let attachedCount = 0;
  const fileInput = {
    files: null,
    dispatchEvent(event) {
      if (event.type === 'change') attachedCount = 1;
    }
  };
  const attachmentButton = { click() { calls.attachmentButton += 1; menuOpened = true; } };
  const uploadMenuItem = {
    click() { calls.menuItem += 1; inputReady = true; },
    getAttribute: () => null,
    innerText: 'Upload files'
  };
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'Google Gemini' },
    DataTransfer: class DataTransfer {
      constructor() { this.items = { add() {} }; this.files = []; }
    },
    Event,
    AdapterError: class AdapterError extends Error {},
    findUploadInput: () => inputReady ? fileInput : null,
    findAttachmentButton: () => attachmentButton,
    findUploadMenuAction: () => menuOpened ? uploadMenuItem : null,
    findComposer: () => ({}),
    findComposerRegion: () => ({ querySelectorAll: () => [] }),
    countComposerAttachments: () => attachedCount,
    composerIsUploading: () => false,
    decodeImage: () => ({ name: 'reference.png', type: 'image/png' }),
    createUploadDeliveryLedger: () => ({ next: () => [{ name: 'reference.png' }], markDelivered() {} }),
    pasteUploadImages: async () => ({ ok: false, attached: 0, remaining: [{ name: 'reference.png' }] }),
    dropUploadImages: async () => false,
    waitUntil: async (check, _timeout, failure) => { if (!check()) throw failure; },
    jsbDiagSnapshot: () => ({}),
    jsbDiagWrite() {}
  };
  vm.createContext(context);
  vm.runInContext(`${extractContentScriptFunction('async function uploadImages(')}\nthis.runUploadImages = uploadImages;`, context);

  await context.runUploadImages(null, [{ name: 'reference.png' }], undefined, 'chatopens');

  assert.equal(calls.attachmentButton, 1);
  assert.equal(calls.menuItem, 1);
  assert.ok(fileInput.files);
});

test('Gemini upload menu finder ignores expired-chat titles and distant upload controls', () => {
  const attachmentButton = {
    getAttribute: (name) => name === 'aria-label' ? 'Add file' : null,
    getBoundingClientRect: () => ({ left: 900, top: 500, right: 940, bottom: 540, width: 40, height: 40 })
  };
  const expiredChatTitle = {
    getAttribute: (name) => name === 'aria-label' ? 'Use the four uploaded reference images as multi-angle product references of the' : null,
    getBoundingClientRect: () => ({ left: 20, top: 480, right: 320, bottom: 520, width: 300, height: 40 })
  };
  const uploadMenuItem = {
    getAttribute: (name) => name === 'aria-label' ? 'Upload from computer' : null,
    getBoundingClientRect: () => ({ left: 910, top: 450, right: 1090, bottom: 486, width: 180, height: 36 })
  };
  let candidates = [attachmentButton, expiredChatTitle, uploadMenuItem];
  const context = {
    document: {},
    deepQueryAll: () => candidates,
    isElementVisible: () => true
  };
  vm.createContext(context);
  vm.runInContext(`${extractContentScriptFunction('function findUploadMenuAction(')}\nthis.findAction = findUploadMenuAction;`, context);

  assert.equal(context.findAction(attachmentButton)?.getAttribute('aria-label'), 'Upload from computer');
  candidates = [expiredChatTitle, { ...uploadMenuItem, getBoundingClientRect: () => ({ left: 20, top: 420, right: 180, bottom: 456, width: 160, height: 36 }) }];
  assert.equal(context.findAction(attachmentButton), undefined);
});

test('Gemini Mirror attachment counting includes previews outside the inner form', () => {
  const preview = {};
  const outerComposer = {
    querySelectorAll: (selector) => selector.includes('[class*="attachment"]') ? [preview] : []
  };
  const form = { querySelectorAll: () => [] };
  const composer = {
    closest: (selector) => selector === '[data-testid="composer"], [data-type="unified-composer"]'
      ? outerComposer
      : form
  };
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'Google Gemini' },
    findComposer: () => composer
  };
  vm.createContext(context);
  vm.runInContext([
    extractContentScriptFunction('function findComposerRegion('),
    extractContentScriptFunction('function countComposerAttachments('),
    'this.count = countComposerAttachments;'
  ].join('\n'), context);

  assert.equal(context.count(), 1);

  const chatGptContext = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'ChatGPT' },
    findComposer: () => composer
  };
  vm.createContext(chatGptContext);
  vm.runInContext(`${extractContentScriptFunction('function findComposerRegion(')}\nthis.region = findComposerRegion;`, chatGptContext);
  assert.equal(chatGptContext.region(), form);
});

test('Gemini Mirror composer region includes an attachment preview beside the text editor', () => {
  const preview = {};
  const composerRect = { left: 100, top: 100, right: 300, bottom: 150, width: 200, height: 50 };
  const innerEditorWrapper = {
    parentElement: null,
    contains: () => false,
    querySelectorAll: () => []
  };
  const sendButton = {
    textContent: 'Send',
    disabled: false,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 430, top: 160, right: 470, bottom: 200, width: 40, height: 40 }),
    querySelector: () => null
  };
  const outerComposer = {
    parentElement: null,
    contains: (element) => element === sendButton,
    querySelectorAll: (selector) => selector.includes('[class*="attachment"]') ? [preview] : []
  };
  innerEditorWrapper.parentElement = outerComposer;
  const composer = {
    parentElement: innerEditorWrapper,
    closest: () => null,
    getBoundingClientRect: () => composerRect
  };
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'Google Gemini', querySelectorAll: (selector) => selector === 'button' ? [sendButton] : [] },
    findComposer: () => composer,
    isElementVisible: () => true,
    buttonLabel: (button) => button.textContent,
    HTMLElement: class HTMLElement {}
  };
  vm.createContext(context);
  vm.runInContext([
    extractContentScriptFunction('function findComposerRegion('),
    extractContentScriptFunction('function countComposerAttachments('),
    'this.count = countComposerAttachments;'
  ].join('\n'), context);

  assert.equal(context.count(), 1);
});

test('ChatOpens GPT upload does not activate Gemini Mirror menu handling', async () => {
  let menuItemClicks = 0;
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'ChatGPT' },
    AdapterError: class AdapterError extends Error {},
    findUploadInput: () => null,
    findAttachmentButton: () => ({ click() {} }),
    findUploadMenuAction: () => ({ click() { menuItemClicks += 1; } }),
    findComposer: () => ({}),
    findComposerRegion: () => ({ querySelectorAll: () => [] }),
    countComposerAttachments: () => 0,
    composerIsUploading: () => false,
    createUploadDeliveryLedger: () => ({ next: () => [{ name: 'reference.png' }] }),
    pasteUploadImages: async () => ({ ok: false, attached: 0, remaining: [{ name: 'reference.png' }] }),
    dropUploadImages: async () => false,
    waitUntil: async (check, _timeout, failure) => { if (!check()) throw failure; },
    jsbDiagSnapshot: () => ({}),
    jsbDiagWrite() {}
  };
  vm.createContext(context);
  vm.runInContext(`${extractContentScriptFunction('async function uploadImages(')}\nthis.runUploadImages = uploadImages;`, context);

  await assert.rejects(
    context.runUploadImages(null, [{ name: 'reference.png' }], undefined, 'chatopens'),
    { message: 'upload_failed' }
  );

  assert.equal(menuItemClicks, 0);
});

test('allows ChatOpens task tabs to resolve temporary routes without weakening other provider checks', async () => {
  const chatOpensGuard = createTaskReportGuard('https://www.chatopens.ai/c/WEB:temporary-id');
  assert.equal(await chatOpensGuard('https://www.chatopens.ai/c/formal-conversation-id'), true);
  assert.equal(await chatOpensGuard('https://chatgpt.com/c/formal-conversation-id'), false);

  const geminiGuard = createTaskReportGuard('https://gemini.google.com/app/session-1');
  assert.equal(await geminiGuard('https://gemini.google.com/app/session-1'), true);
  assert.equal(await geminiGuard('https://gemini.google.com/app/session-2'), false);

  const chatGptGuard = createTaskReportGuard('https://chatgpt.com/c/conversation-1');
  assert.equal(await chatGptGuard('https://chatgpt.com/c/conversation-1'), true);
  assert.equal(await chatGptGuard('https://chatgpt.com/c/conversation-2'), false);
});

test('canvas exposes separate platform controls while retaining the ChatOpens.ai mirror default', () => {
  const hooks = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'canvasHooks.js'), 'utf8');
  const topbar = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'platformPatch.js'), 'utf8');
  const background = backgroundSource;
  const content = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'contentScript.js'), 'utf8');

  assert.match(hooks, /taskAiProvider:\$\{nodeId\}/);
  assert.match(hooks, /"gemini", label: "Gemini"/);
  assert.match(topbar, /preferredAiProvider/);
  assert.match(topbar, /const DEFAULT_MIRROR_ID = "ai"/);
  assert.match(background, /"EXECUTE_AI_TASK_V1"/);
  assert.match(content, /"EXECUTE_AI_TASK_V1"/);
  assert.match(content, /providerIdForUrl\(input\.expectedConversationUrl\) === CURRENT_PROVIDER/);
  const conversationAssertion = content.match(/function assertExpectedConversation\(expectedConversationUrl\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(conversationAssertion);
  assert.match(conversationAssertion, /expectedAiConversationMatches\(location\.href, expectedConversationUrl\)/);
  const fullScan = hooks.match(/if \(full\) \{([\s\S]*?)\n    \} else/);
  assert.ok(fullScan);
  assert.match(fullScan[1], /injectAiProviderSelect/);
});

test('Gemini Mirror tasks reuse only an already selected ChatOpens Gemini app tab', async () => {
  const tabs = [
    { id: 1, siteId: 'chatopens', active: true, url: 'https://www.chatopens.com/app/gpt-conversation' },
    { id: 2, siteId: 'geminiMirror', active: false, url: 'https://www.chatopens.net/app/gemini-conversation' }
  ];
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror',
    preferredAiProvider: 'chatopens',
    preferredMirror: 'com'
  }, tabs);

  assert.equal(await resolve({ id: 'task-1' }), tabs[1].url);
  assert.equal(await resolve({ id: 'task-2' }), 'https://www.chatopens.com/');
});

test('Gemini Mirror accepts a selected ChatOpens Gemini conversation at the app root', async () => {
  const conversation = {
    id: 3,
    siteId: 'geminiMirror',
    title: 'Google Gemini',
    url: 'https://www.chatopens.com/app'
  };
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [conversation]);

  assert.equal(await resolve({ id: 'task-1' }), conversation.url);
});

test('Gemini Mirror accepts an alternate ChatOpens conversation route when its page title identifies Gemini', async () => {
  const conversation = {
    id: 6,
    siteId: 'geminiMirror',
    title: 'Google Gemini',
    url: 'https://www.chatopens.net/Web/Gemini.html'
  };
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [conversation]);

  assert.equal(await resolve({ id: 'task-1' }), conversation.url);
});

test('Gemini Mirror task resolution falls back to a validated saved session when no conversation tab is available', async () => {
  const savedSession = {
    url: 'https://www.chatopens.net/c/conversation-1',
    title: 'Google Gemini'
  };
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror',
    geminiMirrorSession: savedSession
  });

  assert.equal(await resolve({ id: 'task-1' }), savedSession.url);
});

test('Gemini Mirror task resolution rejects a saved vehicle-selection page', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror',
    geminiMirrorSession: {
      url: 'https://www.chatopens.net/Web/List.html',
      title: 'Google Gemini'
    }
  });

  await assert.rejects(resolve({ id: 'task-1' }), /Gemini 镜像.*选车.*对话/);
});

test('Gemini Mirror URL validation rejects unsafe origins and requires a saved Gemini title off /app', () => {
  const context = { URL, MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'] };
  vm.createContext(context);
  vm.runInContext(`${hostnameHelper}\n${isGeminiMirrorConversationUrlSource}\nthis.validate = isGeminiMirrorConversationUrl;`, context);

  assert.equal(context.validate('https://www.chatopens.net/app'), true);
  assert.equal(context.validate('http://www.chatopens.net/app'), false);
  assert.equal(context.validate('https://evil.example/app'), false);
  assert.equal(context.validate('https://user@www.chatopens.net/app'), false);
  assert.equal(context.validate('https://www.chatopens.net:444/app'), false);
  assert.equal(context.validate('https://www.chatopens.net/c/conversation-1'), false);
  assert.equal(context.validate('https://www.chatopens.net/c/conversation-1', 'Google Gemini'), true);
  assert.equal(context.validate('https://www.chatopens.net/c/conversation-1', 'ChatGPT'), false);
});

test('Gemini Mirror entry resumes only a locally saved validated session and can fall back to the vehicle page', async () => {
  const helpers = [
    backgroundSource.match(/async function getSavedGeminiMirrorSession\(\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/async function rememberGeminiMirrorSession\(tab\) \{[\s\S]*?\n\}/)?.[0],
    backgroundSource.match(/async function openGeminiMirrorTab\(active = true\) \{[\s\S]*?\n\}/)?.[0]
  ];
  assert.ok(helpers.every(Boolean), 'background must define the saved session read, write, and open helpers');

  const compile = (stored, tabs) => {
    const calls = { storage: [], create: [], update: [] };
    const context = {
      URL,
      chrome: {
        storage: { local: {
          get: async (key) => { calls.storage.push(['get', key]); return { geminiMirrorSession: stored }; },
          set: async (value) => { calls.storage.push(['set', value]); stored = value.geminiMirrorSession; }
        } },
        tabs: {
          query: async (query) => { calls.storage.push(['query', query]); return tabs; },
          create: async (properties) => { calls.create.push(properties); return { id: 9, ...properties }; },
          update: async (tabId, properties) => { calls.update.push({ tabId, ...properties }); return tabs.find((tab) => tab.id === tabId); }
        }
      },
      isChatOpensHostname: (hostname) => ['chatopens.com', 'chatopens.ai', 'chatopens.net', 'chatopens.vip'].some((host) => hostname === host || hostname.endsWith(`.${host}`))
    };
    vm.createContext(context);
    vm.runInContext([
      helpers[0], helpers[1], helpers[2],
      isGeminiMirrorConversationUrlSource,
      geminiMirrorConversationTabSource,
      'this.open = openGeminiMirrorTab; this.remember = rememberGeminiMirrorSession;'
    ].join('\n'), context);
    return { calls, open: context.open, remember: context.remember };
  };

  const savedUrl = 'https://www.chatopens.net/c/conversation-1';
  const savedTitle = 'Google Gemini';
  const savedCase = compile({ url: savedUrl, title: savedTitle }, []);
  await savedCase.remember({ id: 4, siteId: 'geminiMirror', url: savedUrl, title: savedTitle });
  assert.equal(JSON.stringify(savedCase.calls.storage.at(-1)), JSON.stringify(['set', { geminiMirrorSession: { url: savedUrl, title: savedTitle } }]));
  await savedCase.remember({ id: 4, siteId: 'geminiMirror', url: 'https://www.chatopens.net/c/not-gemini', title: 'ChatGPT' });
  assert.equal(savedCase.calls.storage.filter(([method]) => method === 'set').length, 1);
  assert.match(backgroundSource, /chrome\.tabs\.onUpdated\.addListener\([\s\S]*?rememberGeminiMirrorSession\(tab\)/);
  const restored = await savedCase.open(true);
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), { opened: true, reused: false, tabId: 9, url: savedUrl });
  assert.equal(JSON.stringify(savedCase.calls.create), JSON.stringify([{ url: savedUrl, active: true, siteId: 'geminiMirror' }]));

  const reusedCase = compile({ url: savedUrl, title: savedTitle }, [{ id: 5, siteId: 'geminiMirror', url: savedUrl, title: savedTitle, active: false }]);
  const reused = await reusedCase.open(true);
  assert.deepEqual(JSON.parse(JSON.stringify(reused)), { opened: false, reused: true, tabId: 5, url: savedUrl });
  assert.equal(JSON.stringify(reusedCase.calls.update), JSON.stringify([{ tabId: 5, active: true }]));
  assert.deepEqual(reusedCase.calls.create, []);

  const activeSessionUrl = 'https://www.chatopens.net/app/conversation-2';
  const activeCase = compile({ url: savedUrl, title: savedTitle }, [
    { id: 6, siteId: 'geminiMirror', url: activeSessionUrl, title: savedTitle, active: true }
  ]);
  const active = await activeCase.open(true);
  assert.deepEqual(JSON.parse(JSON.stringify(active)), { opened: false, reused: true, tabId: 6, url: activeSessionUrl });
  assert.deepEqual(activeCase.calls.create, []);

  for (const invalidSession of [
    { url: 'http://www.chatopens.net/app', title: 'Google Gemini' },
    { url: 'https://evil.example/app', title: 'Google Gemini' },
    { url: 'https://user@www.chatopens.net/app', title: 'Google Gemini' },
    { url: 'https://www.chatopens.net:444/app', title: 'Google Gemini' },
    { url: 'https://www.chatopens.net/c/not-gemini', title: 'ChatGPT' }
  ]) {
    const invalidCase = compile(invalidSession, []);
    const fallback = await invalidCase.open(true);
    assert.equal(fallback.url, 'https://www.chatopens.net/Web/List.html');
    assert.equal(JSON.stringify(invalidCase.calls.create), JSON.stringify([{ url: 'https://www.chatopens.net/Web/List.html', active: true, siteId: 'geminiMirror' }]));
  }
});

test('Gemini Mirror accepts a ChatOpens app tab whose title identifies the Gemini conversation', async () => {
  const conversation = {
    id: 7,
    siteId: 'chatopens',
    title: 'Google Gemini',
    url: 'https://www.chatopens.net/app'
  };
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [conversation]);

  assert.equal(await resolve({ id: 'task-1' }), conversation.url);
});

test('Gemini Mirror rejects a ChatOpens GPT app session for a Gemini task', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [{
    id: 4,
    siteId: 'chatopens',
    title: 'ChatOpens',
    url: 'https://www.chatopens.com/app'
  }]);

  await assert.rejects(resolve({ id: 'task-1' }), /Gemini 镜像.*选车.*对话/);
});

test('Gemini Mirror does not accept a ChatOpens app tab titled ChatGPT', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [{
    id: 10,
    siteId: 'chatopens',
    title: 'ChatGPT',
    url: 'https://www.chatopens.net/app'
  }]);

  await assert.rejects(resolve({ id: 'task-1' }), /Gemini 镜像.*选车.*对话/);
});

test('Gemini Mirror rejects an app route on an unknown host', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [{
    id: 5,
    siteId: 'geminiMirror',
    title: 'Google Gemini',
    url: 'https://example.invalid/app'
  }]);

  await assert.rejects(resolve({ id: 'task-1' }), /Gemini 镜像.*选车.*对话/);
});

test('Gemini Mirror task resolution rejects the vehicle-selection page and asks for a selected conversation', async () => {
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror',
    preferredMirror: 'com'
  }, [{ siteId: 'geminiMirror', title: 'Gemini 镜像', url: 'https://www.chatopens.net/Web/List.html' }]);

  await assert.rejects(resolve({ id: 'task-1' }), /Gemini 镜像.*选车.*对话/);
});

test('Gemini Mirror route failure records tab identity without conversation URLs', async () => {
  const diagnostics = [];
  const resolve = createTaskRootResolver({
    'taskAiProvider:task-1': 'geminiMirror'
  }, [{
    id: 9,
    siteId: 'chatopens',
    active: true,
    title: 'ChatOpens',
    url: 'https://www.chatopens.com/app/private-conversation-id'
  }], diagnostics);

  await assert.rejects(resolve({ id: 'task-1' }), /Gemini 镜像.*选车.*对话/);

  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].src, 'bg');
  assert.equal(diagnostics[0].msg, 'Gemini 镜像会话路由未找到可用会话');
  const data = JSON.parse(JSON.stringify(diagnostics[0].data));
  assert.equal(data.tabCount, 1);
  assert.deepEqual(data.tabSummary, ['9|chatopens|1|1|1|0|0']);
  assert.equal(JSON.stringify(data).includes('private-conversation-id'), false);
});

test('canvas provides a separate Gemini Mirror entry and task/default platform option', () => {
  const hooks = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'canvasHooks.js'), 'utf8');
  const topbar = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'platformPatch.js'), 'utf8');
  const background = backgroundSource;
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const openMirrorHandler = background.match(/if \(raw && raw\.type === "OPEN_GEMINI_MIRROR"\) \{[\s\S]*?\n  \}/)?.[0];

  assert.match(hooks, /id: "geminiMirror", label: "Gemini 镜像"/);
  assert.match(topbar, /id: "geminiMirror", label: "Gemini 镜像"/);
  assert.match(topbar, /OPEN_GEMINI_MIRROR/);
  assert.match(background, /https:\/\/www\.chatopens\.net\/Web\/List\.html/);
  assert.match(background, /siteId: "geminiMirror"/);
  assert.match(background, /preferredMirror/);
  assert.ok(openMirrorHandler);
  assert.match(openMirrorHandler, /isTrustedSliceBatchSender/);
  assert.match(openMirrorHandler, /openGeminiMirrorTab\(true\)/);
  assert.match(background, /siteId: "geminiMirror"/);
  assert.match(main, /tab: \{ id: record\.id, windowId: record\.id, url: record\.window\.webContents\.getURL\(\), siteId: record\.siteId \}/);
  assert.match(main, /options\.sessionId === 'geminiMirror'[\s\S]*?configureAiProviderSession\(sessionId\)\.fetch/);
});

test('desktop image fetch bridge preserves the provider for isolated-session retrieval', async () => {
  const networkPath = path.join(__dirname, '..', 'renderer', 'canvas', 'background', 'network.js');
  const { fetchBlobWithBudget } = await import(pathToFileURL(networkPath));
  let observed;
  globalThis.__jsbDesktopFetch = async (_url, options) => {
    observed = options;
    return new Response(new Uint8Array([1]), { status: 200 });
  };
  try {
    await fetchBlobWithBudget('https://lh3.googleusercontent.com/generated/a.png', {
      providerId: 'gemini', credentials: 'include', sessionId: 'geminiMirror'
    });
  } finally {
    delete globalThis.__jsbDesktopFetch;
  }
  assert.equal(observed.providerId, 'gemini');
  assert.equal(observed.credentials, 'include');
  assert.equal(observed.sessionId, 'geminiMirror');
});

test('exposes a numeric HTTP status and safe HTTP code from image fetch errors', async () => {
  const networkPath = path.join(__dirname, '..', 'renderer', 'canvas', 'background', 'network.js');
  const { fetchBlobWithBudget } = await import(pathToFileURL(networkPath));
  const previousDesktopFetch = globalThis.__jsbDesktopFetch;
  globalThis.__jsbDesktopFetch = async () => new Response('', { status: 404 });
  try {
    await assert.rejects(
      fetchBlobWithBudget('https://images.invalid/private?token=secret', { timeoutMs: 1000 }),
      (error) => {
        assert.equal(error.status, 404);
        assert.equal(error.code, 'HTTP_404');
        assert.match(error.message, /404/);
        assert.doesNotMatch(error.message, /images\.invalid|secret/);
        return true;
      }
    );
  } finally {
    if (previousDesktopFetch === undefined) delete globalThis.__jsbDesktopFetch;
    else globalThis.__jsbDesktopFetch = previousDesktopFetch;
  }
});

test('reference uploads must finish before submit; upload failure and missing image results cannot fall through', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'contentScript.js'), 'utf8');
  const submit = content.match(/async function submitTask\(input\) \{[\s\S]*?\n  \}/)?.[0];
  const upload = content.match(/async function uploadImages\(fileInput, images,[\s\S]*?\n  \}/)?.[0];
  assert.ok(submit);
  assert.ok(upload);
  assert.ok(submit.indexOf('await uploadImages(page.fileInput, input.images, uploadLedger, input.uiAdapterProfile)')
    < submit.indexOf('await sendComposer('));
  assert.match(upload, /new AdapterError\("upload_failed"/);
  assert.match(upload, /uiAdapterProfile === "geminiMirror"/);
  assert.match(backgroundSource, /uiAdapterProfile: targetSiteId === "geminiMirror" \? "geminiMirror" : targetSiteId === "chatopensWork" \? "chatopensWork" : "chatopens"/);
  assert.match(content, /uiAdapterProfile: message\.uiAdapterProfile/);
  assert.match(content, /hasRequiredImageResult\(context\?\.strictImageResult, result\.images\.length\)/);
});

test('ChatOpens submission is not confirmed by a new assistant turn alone', async () => {
  const harness = createChatOpensSubmissionHarness({ addAssistantTurnAfterClick: true });

  await assert.rejects(
    harness.send(0, 0, harness.composer, harness.prompt),
    (error) => error.reason === 'submission_unconfirmed'
  );

  assert.equal(harness.calls.click, 1);
  assert.equal(harness.calls.enter, 0);
  assert.equal(harness.getAssistantTurnCount(), 1);
  assert.deepEqual(harness.evidence.userTurns, []);
  assert.equal(harness.evidence.conversationTurnCount, 0);
  assert.equal(harness.evidence.attachmentCount, 1);
});

test('ChatOpens submission requires a fresh matching user turn', async () => {
  const harness = createChatOpensSubmissionHarness({ addUserTurnAfterClick: true });

  await harness.send(0, 0, harness.composer, harness.prompt);

  assert.equal(harness.calls.click, 1);
  assert.equal(harness.calls.enter, 0);
  assert.equal(harness.evidence.userTurns.length, 1);
  assert.equal(harness.evidence.userTurns[0].innerText, harness.prompt);
});

for (const userTurnHasImage of [true, false]) {
  test(`ChatOpens image-only submission ${userTurnHasImage ? 'accepts' : 'does not accept'} a new user turn ${userTurnHasImage ? 'with' : 'without'} an image`, async () => {
    const harness = createChatOpensSubmissionHarness({ addUserTurnAfterClick: true, userTurnText: '', userTurnHasImage });
    const submit = harness.send(0, 0, harness.composer, '');
    if (userTurnHasImage) await submit;
    else await assert.rejects(submit, { reason: 'submission_unconfirmed' });
    assert.equal(harness.calls.click, 1);
    assert.equal(harness.calls.enter, 0);
  });
}

test('ChatOpens submission does not accept a new user turn with different text', async () => {
  const harness = createChatOpensSubmissionHarness({ addUserTurnAfterClick: true, userTurnText: 'A different request' });

  await assert.rejects(
    harness.send(0, 0, harness.composer, harness.prompt),
    (error) => error.reason === 'submission_unconfirmed'
  );

  assert.equal(harness.calls.click, 1);
  assert.equal(harness.calls.enter, 0);
});

for (const [description, changes] of [
  ['cleared composer text', { clearComposerAfterClick: true }],
  ['shrunk composer text', { shrinkComposerAfterClick: true }],
  ['removed attachments', { removeAttachmentsAfterClick: true }]
]) {
  test(`ChatOpens submission does not treat ${description} as confirmation`, async () => {
    const harness = createChatOpensSubmissionHarness(changes);

    await assert.rejects(
      harness.send(0, 0, harness.composer, harness.prompt),
      (error) => error.reason === 'submission_unconfirmed'
    );

    assert.equal(harness.calls.click, 1);
    assert.equal(harness.calls.enter, 0);
  });
}

test('ChatOpens submission stops after an uncertain click instead of sending Enter again', async () => {
  const harness = createChatOpensSubmissionHarness({ retryWithEnter: true });

  await assert.rejects(
    harness.send(0, 0, harness.composer, harness.prompt),
    (error) => error.reason === 'submission_unconfirmed'
  );

  assert.equal(harness.calls.click, 1);
  assert.equal(harness.calls.enter, 0);
});

for (const text of ['ChatGPT 遇到了问题 Go to Home', 'Something went wrong. Please try again later. Go to Home']) {
  test(`ChatOpens failed page is an explicit pre-submit error (${text})`, async () => {
    const harness = createGeminiSubmissionHarness({ provider: 'chatopens', text, errorPage: true });

    await assert.rejects(
      harness.runSubmitTask({
        expectedConversationUrl: 'https://www.chatopens.ai/c/error',
        prompt: 'private prompt must not appear in diagnostics',
        images: [],
        uiAdapterProfile: 'chatopens'
      }),
      (error) => error.reason === 'page_error'
        && /尚未提交|未提交/.test(error.message)
        && !error.message.includes('private prompt')
    );

    assert.deepEqual(harness.calls, { upload: 0, setComposerText: 0, send: 0 });
  });
}

test('ChatOpens failed page after click is submission-unconfirmed and records no page contents', async () => {
  const harness = createChatOpensSubmissionHarness({ showErrorPageAfterClick: true });

  await assert.rejects(
    harness.send(0, 0, harness.composer, harness.prompt),
    (error) => error.reason === 'submission_unconfirmed' && /Go to Home|遇到问题/.test(error.message)
  );

  assert.equal(harness.calls.click, 1);
  assert.equal(harness.calls.enter, 0);
  assert.ok(harness.calls.diagnostics.some(({ message }) => /failed page|error page|错误页面/i.test(message)));
  assert.equal(JSON.stringify(harness.calls.diagnostics).includes(harness.prompt), false);
});

test('ChatOpens failed page while waiting for completion is recover-only submission-unconfirmed', async () => {
  let now = 0;
  const state = { errorPage: false };
  const diagnostics = [];
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    location: { href: 'https://www.chatopens.net/c/test' },
    document: { querySelector: () => null },
    pageText: () => state.errorPage
      ? 'ChatGPT 遇到了问题 Something went wrong. Please try again later. Go to Home'
      : 'working',
    findComposer: () => state.errorPage ? null : {},
    assistantTurns: () => [],
    resultTurns: () => [],
    extractResultsAfter: () => ({ images: [], imageGroups: [], responseText: '' }),
    assertConversation: () => true,
    normalizeTurnText: (value) => String(value || '').replace(/\s+/g, ' ').trim(),
    stopSelector: '[data-testid="stop-button"]',
    jsbDiagWrite: (_source, message, details) => diagnostics.push({ message, details }),
    jsbDiagSnapshot: () => ({}),
    __jsbChatOpensPolicy: {
      completionTimeoutMs: () => 1000,
      hasAcceptableResult: () => false,
      canCompleteWhileGenerating: () => false
    },
    __jsbAiProviderPolicy: { hasRequiredImageResult: () => true },
    __jsbFeaturesPolicy: { isRateLimitedText: () => false },
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    Date: { now: () => now },
    setTimeout: (callback, delay) => {
      now += delay;
      state.errorPage = true;
      callback();
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractOptionalContentScriptFunction('function isChatOpensErrorPage('),
    extractOptionalContentScriptFunction('function logChatOpensErrorPage('),
    extractContentScriptFunction('function normalizeTurnText('),
    extractContentScriptFunction('function isTemporaryRetryError('),
    extractContentScriptFunction('async function waitForCompletion('),
    'this.wait = waitForCompletion;'
  ].join('\n'), context);

  await assert.rejects(
    context.wait(0, new Set(), () => true, 1000, false, { chatOpensUi: true }),
    (error) => error.reason === 'submission_unconfirmed'
  );

  assert.ok(diagnostics.some(({ message }) => /failed page|error page|错误页面/i.test(message)));
  assert.equal(JSON.stringify(diagnostics).includes('working'), false);
});

test('ChatOpens submission-unconfirmed is not scheduled by the background automatic retry policy', async () => {
  assert.ok(backgroundSubmissionFailurePolicySource, 'background retry policy must be extractable');
  assert.ok(scheduleAutomaticRetrySource, 'background must define automatic retry scheduling');
  const calls = [];
  const context = {
    retryStates: new Map(),
    queuePolicy: { shouldAutoRetry: () => { calls.push('shouldAutoRetry'); return true; } },
    classifyTaskError: undefined,
    parseTaskScopeKey: () => ({ projectId: 'project-1', taskId: 'task-1' }),
    crypto: { randomUUID: () => 'retry-run' },
    Date,
    jsbDiagWrite() {}
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${backgroundSubmissionFailurePolicySource}\n${scheduleAutomaticRetrySource}\nthis.schedule = scheduleAutomaticRetry;`, context);

  const scheduled = await context.schedule('project-1:task-1', { projectId: 'project-1', taskId: 'task-1', runId: 'run-1' }, 'submission_unconfirmed', 'uncertain click');

  assert.equal(scheduled, false);
  assert.deepEqual(calls, []);
  assert.equal(context.retryStates.size, 0);
});

test('ChatOpens submission remains unconfirmed when no new assistant turn appears', async () => {
  const harness = createChatOpensSubmissionHarness();

  await assert.rejects(
    harness.send(0, 0, harness.composer, harness.prompt),
    (error) => error.reason === 'submission_unconfirmed'
  );

  assert.equal(harness.calls.click, 1);
  assert.equal(harness.calls.enter, 0);
  assert.equal(harness.getAssistantTurnCount(), 0);
  assert.deepEqual(harness.evidence.userTurns, []);
  assert.equal(harness.evidence.conversationTurnCount, 0);
  assert.equal(harness.composer.innerText, harness.prompt);
  assert.equal(harness.evidence.attachmentCount, 1);
});

test('ChatOpens submission ignores assistant turn growth if generation was active before sending', async () => {
  const harness = createChatOpensSubmissionHarness({
    addAssistantTurnAfterClick: true,
    activeGeneration: true,
    initialAssistantTurnCount: 1
  });

  await assert.rejects(
    harness.send(0, 0, harness.composer, harness.prompt),
    (error) => error.reason === 'submission_unconfirmed'
  );

  assert.equal(harness.getAssistantTurnCount(), 2);
});


function createChatOpensWorkModeHarness(controls) {
  const state = { selector: '', queryCount: 0 };
  const context = {
    document: {
      querySelectorAll(selector) {
        state.selector = selector;
        state.queryCount += 1;
        return typeof controls === 'function' ? controls() : controls;
      }
    },
    isElementVisible: (control) => control.visible !== false,
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    waitUntil: async (check, _timeout, failure) => {
      if (!check()) throw failure;
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractContentScriptFunction('function workModeControlName('),
    extractContentScriptFunction('function isWorkModeSelected('),
    extractContentScriptFunction('function findWorkModeControl('),
    extractContentScriptFunction('async function ensureChatOpensWorkMode('),
    'this.ensureWorkMode = ensureChatOpensWorkMode;',
    'this.isWorkModeSelected = isWorkModeSelected;'
  ].join('\n'), context);
  return { context, state };
}

function makeWorkModeControl(label, attributes = {}, onClick) {
  return {
    innerText: label,
    textContent: label,
    visible: true,
    disabled: false,
    clickCount: 0,
    attributes: { ...attributes },
    getAttribute(name) { return this.attributes[name] ?? null; },
    click() {
      this.clickCount += 1;
      onClick?.(this);
    }
  };
}

function createChatOpensWorkPromptHarness({ acceptPrompt = true, uploadFailure = false } = {}) {
  const calls = { modeQueries: 0, upload: 0, setComposerText: 0, send: 0 };
  const composer = { innerText: '', textContent: '', focus() {} };
  const workButton = makeWorkModeControl('工作', { 'aria-pressed': 'true' });
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    location: { href: 'https://www.chatopens.net/app' },
    document: {
      querySelectorAll() {
        calls.modeQueries += 1;
        return [workButton];
      }
    },
    isElementVisible: (control) => control.visible !== false,
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    __jsbAiProviderPolicy: loadProviderPolicy(),
    __jsbChatOpensPolicy: { requiresEnabledSend: (provider) => provider === 'chatopens' },
    jsbDiagWrite() {},
    jsbDiagSnapshot: () => ({}),
    waitForReadyPage: async () => ({ composer, fileInput: null }),
    hasProminentLoginCta: () => false,
    assertExpectedConversation() {},
    findComposer: () => composer,
    composerText: (value) => value?.innerText || value?.textContent || '',
    userTurns: () => [],
    assistantTurns: () => [],
    turnIdentity: () => '',
    deliveryPolicy: { expectsImage: () => false, sourceKey: (value) => value },
    conversationTurnCount: () => 0,
    createUploadDeliveryLedger: () => ({}),
    uploadImages: async (_fileInput, images) => {
      calls.upload += images.length;
      if (uploadFailure) {
        const error = new Error('reference upload incomplete');
        error.reason = 'upload_failed';
        throw error;
      }
    },
    captureGeneratedImageCandidateUrls: () => [],
    setComposerText: (target, value) => {
      calls.setComposerText += 1;
      calls.uploadedAtPrompt = calls.upload;
      if (acceptPrompt) {
        target.innerText = value;
        target.textContent = value;
      }
    },
    waitUntil: async (check, _timeout, failure) => {
      if (!check()) throw failure;
    },
    findSendButton: () => ({ disabled: false, getAttribute: () => null }),
    countComposerAttachments: () => calls.upload,
    sendComposer: async (_userCount, _turnCount, target) => {
      calls.send += 1;
      calls.uploadedAtSend = calls.upload;
      calls.promptAtSend = target.innerText || target.textContent || '';
    },
    resultBoundary: () => null,
    providerIdForUrl: () => 'chatopens',
    createCompletionConversationCheck: () => () => true,
    waitForCompletion: async () => ({ images: [] }),
    report: async () => ({})
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractContentScriptFunction('function workModeControlName('),
    extractContentScriptFunction('function isWorkModeSelected('),
    extractContentScriptFunction('function findWorkModeControl('),
    extractContentScriptFunction('async function ensureChatOpensWorkMode('),
    extractContentScriptFunction('function normalizeTurnText('),
    extractContentScriptFunction('async function submitTask(input)'),
    'this.runSubmitTask = submitTask;'
  ].join('\n'), context);
  return { runSubmitTask: context.runSubmitTask, calls, workButton };
}

test('ChatOpens GPT Work is an independent default and per-task platform choice', () => {
  const hooks = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'canvasHooks.js'), 'utf8');
  const topbar = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'platformPatch.js'), 'utf8');

  assert.match(hooks, /\{ id: "chatopens", label: "ChatOpens" \}/);
  assert.match(hooks, /\{ id: "chatopensWork", label: "ChatOpens GPT 工作" \}/);
  assert.match(topbar, /\{ id: "chatopens", label: "ChatOpens" \}/);
  assert.match(topbar, /\{ id: "chatopensWork", label: "ChatOpens GPT 工作" \}/);
});

test('ChatOpens GPT Work resolves to a configured mirror while old saved Chat tasks remain Chat', async () => {
  const resolve = createTaskExecutionResolver({
    'taskAiProvider:task-1': 'chatopensWork',
    preferredAiProvider: 'gemini',
    preferredMirror: 'net'
  });

  assert.equal(
    await resolve({}, { id: 'task-1', conversationUrl: 'https://chatgpt.com/c/old' }),
    'https://www.chatopens.net/'
  );
  assert.equal(
    await resolve({}, { id: 'task-2', conversationUrl: 'https://www.chatopens.com/c/saved-chat' }),
    'https://www.chatopens.com/c/saved-chat'
  );
});

test('default Work selects Work only for tasks without a saved legacy ChatOpens conversation', async () => {
  const resolverSource = backgroundSource.match(/async function resolveAgentTestSiteId\(graph, task\) \{[\s\S]*?\n\}/)?.[0];
  const conversationResolver = backgroundSource.match(/function resolveExecutionConversationUrl\(graph, task\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(resolverSource, 'background must resolve the selected task platform');
  assert.ok(conversationResolver, 'background must resolve a saved task conversation');

  const resolve = async (storage, task) => {
    const context = {
      MIRROR_HOST_SUFFIXES: ['.chatopens.com', '.chatopens.ai', '.chatopens.net', '.chatopens.vip'],
      CHATOPENS_MIRROR_ROOTS: {
        com: 'https://www.chatopens.com/',
        ai: 'https://www.chatopens.ai/',
        net: 'https://www.chatopens.net/',
        vip: 'https://www.chatopens.vip/'
      },
      __jsbAiProviderPolicy: loadProviderPolicy(),
      chrome: {
        storage: { local: { get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, storage[key]])) } }
      }
    };
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext([
      hostnameHelper,
      providerResolver,
      conversationResolver,
      resolverSource,
      'this.resolve = resolveAgentTestSiteId;'
    ].join('\n'), context);
    return context.resolve({ nodes: [] }, task);
  };

  assert.equal(await resolve({ preferredAiProvider: 'chatopensWork' }, { id: 'task-1' }), 'chatopensWork');
  assert.equal(
    await resolve({ preferredAiProvider: 'chatopensWork' }, { id: 'task-2', conversationUrl: 'https://www.chatopens.ai/c/old-chat' }),
    'chatopens'
  );
});

test('default Work is saved per task only for new Work tasks and Work continuations', async () => {
  const resolverSource = backgroundSource.match(/async function taskUsesChatOpensWorkProfile\(graph, task\) \{[\s\S]*?\n\}/)?.[0];
  const conversationResolver = backgroundSource.match(/function resolveExecutionConversationUrl\(graph, task\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(resolverSource, 'background must identify tasks that require the Work adapter');
  assert.ok(conversationResolver, 'background must resolve parent task conversations');

  const resolve = async (storage, graph, task) => {
    const context = {
      CHATOPENS_MIRROR_ROOTS: {
        com: 'https://www.chatopens.com/',
        ai: 'https://www.chatopens.ai/',
        net: 'https://www.chatopens.net/',
        vip: 'https://www.chatopens.vip/'
      },
      chrome: {
        storage: {
          local: {
            get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, storage[key]])),
            set: async (values) => Object.assign(storage, values)
          }
        }
      }
    };
    context.globalThis = context;
    vm.createContext(context);
    vm.runInContext([conversationResolver, resolverSource, 'this.resolve = taskUsesChatOpensWorkProfile;'].join('\n'), context);
    return context.resolve(graph, task);
  };

  const newWorkStorage = { preferredAiProvider: 'chatopensWork' };
  assert.equal(await resolve(newWorkStorage, { nodes: [] }, { id: 'task-1' }), true);
  assert.equal(newWorkStorage['taskAiProvider:task-1'], 'chatopensWork');

  const oldChatStorage = { preferredAiProvider: 'chatopensWork' };
  assert.equal(
    await resolve(oldChatStorage, { nodes: [] }, { id: 'task-2', conversationUrl: 'https://www.chatopens.net/c/saved-chat' }),
    false
  );
  assert.equal(oldChatStorage['taskAiProvider:task-2'], undefined);

  const continuationStorage = { 'taskAiProvider:parent': 'chatopensWork', preferredAiProvider: 'chatopens' };
  const graph = { nodes: [{ id: 'parent', kind: 'task', conversationUrl: 'https://www.chatopens.net/c/work-session' }] };
  assert.equal(await resolve(continuationStorage, graph, { id: 'child', conversationParentTaskId: 'parent' }), true);
  assert.equal(continuationStorage['taskAiProvider:child'], 'chatopensWork');
});

test('task dispatch gives Work a separate tab target and UI adapter profile', () => {
  const targetMatcher = backgroundSource.match(/matchesTargetSite\(tab, targetSiteId\) \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(targetMatcher, 'task tabs must validate their target platform');
  assert.match(targetMatcher, /targetSiteId === "chatopensWork"/);
  assert.match(backgroundSource, /taskUsesChatOpensWorkProfile/);
  assert.match(
    backgroundSource,
    /uiAdapterProfile: targetSiteId === "geminiMirror" \? "geminiMirror" : targetSiteId === "chatopensWork" \? "chatopensWork" : "chatopens"/
  );
});

test('Work mode detection requires one exact visible Work control and an explicit active signal', async () => {
  const workButton = makeWorkModeControl('Work', { 'aria-pressed': 'false' }, (button) => {
    button.attributes['aria-pressed'] = 'true';
  });
  const hiddenWorkButton = makeWorkModeControl('工作', { 'aria-pressed': 'true' });
  hiddenWorkButton.visible = false;
  const { context, state } = createChatOpensWorkModeHarness([
    makeWorkModeControl('Work mode', { 'aria-pressed': 'true' }),
    hiddenWorkButton,
    workButton
  ]);

  await context.ensureWorkMode();

  assert.equal(workButton.clickCount, 1);
  assert.ok(state.queryCount >= 3, 'mode verification must re-query the current control after clicking');
  assert.match(state.selector, /role="button"/);
  assert.equal(context.isWorkModeSelected(workButton), true);
});

test('Work mode verification follows the unique control when React replaces it after clicking', async () => {
  let currentControls;
  const replacement = makeWorkModeControl('工作', { 'aria-pressed': 'true' });
  const original = makeWorkModeControl('Work', { 'aria-pressed': 'false' }, () => {
    currentControls = [replacement];
  });
  currentControls = [original];
  const { context, state } = createChatOpensWorkModeHarness(() => currentControls);

  await context.ensureWorkMode();

  assert.equal(original.clickCount, 1);
  assert.equal(replacement.clickCount, 0);
  assert.ok(state.queryCount >= 2, 'mode verification must re-query after the page rerenders');
  assert.equal(context.isWorkModeSelected(replacement), true);
});

test('Work mode accepts supported selected-state attributes but rejects ambiguity and unknown state', async () => {
  for (const [attribute, value] of [
    ['aria-pressed', 'true'],
    ['aria-selected', 'true'],
    ['aria-current', 'page'],
    ['data-state', 'active']
  ]) {
    const button = makeWorkModeControl('工作', { [attribute]: value });
    const { context } = createChatOpensWorkModeHarness([button]);
    await context.ensureWorkMode();
    assert.equal(button.clickCount, 0, attribute);
  }

  for (const controls of [
    [],
    [makeWorkModeControl('工作'), makeWorkModeControl('Work')]
  ]) {
    const { context } = createChatOpensWorkModeHarness(controls);
    await assert.rejects(context.ensureWorkMode(), (error) => error.reason === 'work_mode_unverified');
    assert.equal(controls.every((control) => control.clickCount === 0), true);
  }

  const unknownState = makeWorkModeControl('工作');
  const { context } = createChatOpensWorkModeHarness([unknownState]);
  await assert.rejects(context.ensureWorkMode(), (error) => error.reason === 'work_mode_unverified');
  assert.equal(unknownState.clickCount, 1);
});

test('Work mode reports a retryable verification error when the exact control cannot be clicked', async () => {
  const button = makeWorkModeControl('工作', {}, () => { throw new Error('detached control'); });
  const { context } = createChatOpensWorkModeHarness([button]);

  await assert.rejects(
    context.ensureWorkMode(),
    (error) => error.reason === 'work_mode_unverified' && /未上传|未填写|未发送/.test(error.message)
  );
  assert.equal(button.clickCount, 1);
});

test('Work mode verification failure blocks page readiness, upload, prompt entry, and send', async () => {
  const calls = { pageReady: 0, upload: 0, setComposerText: 0, send: 0 };
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    location: { href: 'https://www.chatopens.net/app' },
    document: { querySelectorAll: () => [] },
    isElementVisible: () => true,
    AdapterError: class AdapterError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    },
    jsbDiagWrite() {},
    jsbDiagSnapshot: () => ({}),
    providerIdForUrl: () => 'chatopens',
    waitUntil: async (check, _timeout, failure) => { if (!check()) throw failure; },
    waitForReadyPage: async () => { calls.pageReady += 1; return {}; },
    uploadImages: async () => { calls.upload += 1; },
    setComposerText: () => { calls.setComposerText += 1; },
    sendComposer: async () => { calls.send += 1; }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([
    extractContentScriptFunction('function workModeControlName('),
    extractContentScriptFunction('function isWorkModeSelected('),
    extractContentScriptFunction('function findWorkModeControl('),
    extractContentScriptFunction('async function ensureChatOpensWorkMode('),
    extractContentScriptFunction('async function submitTask(input)'),
    'this.runSubmitTask = submitTask;'
  ].join('\n'), context);

  await assert.rejects(
    context.runSubmitTask({
      expectedConversationUrl: 'https://www.chatopens.net/app',
      prompt: '生成图片',
      images: [{ name: 'reference.png' }],
      uiAdapterProfile: 'chatopensWork'
    }),
    (error) => error.reason === 'work_mode_unverified' && /未上传|未填写|未发送/.test(error.message)
  );
  assert.deepEqual(calls, { pageReady: 0, upload: 0, setComposerText: 0, send: 0 });
});

test('Work profile stops before send when the composer does not contain the exact prompt', async () => {
  const { runSubmitTask, calls } = createChatOpensWorkPromptHarness({ acceptPrompt: false });

  await assert.rejects(
    runSubmitTask({
      expectedConversationUrl: 'https://www.chatopens.net/app',
      prompt: '生成一张蓝色陶瓷杯静物图',
      images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
      uiAdapterProfile: 'chatopensWork'
    }),
    (error) => error.reason === 'composer_not_ready' && /提示词|工作模式/.test(error.message)
  );
  assert.equal(calls.upload, 1);
  assert.equal(calls.setComposerText, 1);
  assert.equal(calls.send, 0);
});

test('Work sends a prompt-only task and waits for every reference before prompt entry and send', async () => {
  const promptOnly = createChatOpensWorkPromptHarness();
  await promptOnly.runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '生成一张海边插画',
    images: [],
    uiAdapterProfile: 'chatopensWork'
  });
  assert.equal(promptOnly.calls.upload, 0);
  assert.equal(promptOnly.calls.send, 1);

  const withReferences = createChatOpensWorkPromptHarness();
  await withReferences.runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '用附件做一张产品图',
    images: [
      { base64: 'AA==', name: 'reference-1.png', mimeType: 'image/png' },
      { base64: 'AQ==', name: 'reference-2.png', mimeType: 'image/png' }
    ],
    uiAdapterProfile: 'chatopensWork'
  });
  assert.equal(withReferences.calls.uploadedAtPrompt, 2);
  assert.equal(withReferences.calls.uploadedAtSend, 2);
  assert.equal(withReferences.calls.send, 1);
});

test('Work upload failure stops before prompt entry and send', async () => {
  const { runSubmitTask, calls } = createChatOpensWorkPromptHarness({ uploadFailure: true });
  await assert.rejects(runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '用附件做一张产品图',
    images: [
      { base64: 'AA==', name: 'reference-1.png', mimeType: 'image/png' },
      { base64: 'AQ==', name: 'reference-2.png', mimeType: 'image/png' }
    ],
    uiAdapterProfile: 'chatopensWork'
  }), (error) => error.reason === 'upload_failed');
  assert.equal(calls.upload, 2);
  assert.equal(calls.setComposerText, 0);
  assert.equal(calls.send, 0);
});

test('ChatOpens Chat profile does not switch mode; Work sends only after prompt verification and only once', async () => {
  const chat = createChatOpensWorkPromptHarness();
  await chat.runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '普通 Chat 任务',
    images: [],
    uiAdapterProfile: 'chatopens'
  });
  assert.equal(chat.calls.modeQueries, 0);
  assert.equal(chat.calls.send, 1);

  const work = createChatOpensWorkPromptHarness();
  await work.runSubmitTask({
    expectedConversationUrl: 'https://www.chatopens.net/app',
    prompt: '生成一张蓝色陶瓷杯静物图',
    images: [{ base64: 'AA==', name: 'reference.png', mimeType: 'image/png' }],
    uiAdapterProfile: 'chatopensWork'
  });
  assert.equal(work.workButton.clickCount, 0);
  assert.equal(work.calls.promptAtSend, '生成一张蓝色陶瓷杯静物图');
  assert.equal(work.calls.send, 1);
});

test('Work reference uploads reuse the ChatOpens GPT path without Gemini Mirror menu handling', async () => {
  let menuItemClicks = 0;
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'ChatGPT' },
    AdapterError: class AdapterError extends Error {},
    findUploadInput: () => null,
    findAttachmentButton: () => ({ click() {} }),
    findUploadMenuAction: () => ({ click() { menuItemClicks += 1; } }),
    findComposer: () => ({}),
    findComposerRegion: () => ({ querySelectorAll: () => [] }),
    countComposerAttachments: () => 0,
    composerIsUploading: () => false,
    createUploadDeliveryLedger: () => ({ next: () => [{ name: 'reference.png' }] }),
    pasteUploadImages: async () => ({ ok: false, attached: 0, remaining: [{ name: 'reference.png' }] }),
    dropUploadImages: async () => false,
    waitUntil: async (check, _timeout, failure) => { if (!check()) throw failure; },
    jsbDiagSnapshot: () => ({}),
    jsbDiagWrite() {}
  };
  vm.createContext(context);
  vm.runInContext(extractContentScriptFunction('async function uploadImages(') + '\nthis.runUploadImages = uploadImages;', context);

  await assert.rejects(
    context.runUploadImages(null, [{ name: 'reference.png' }], undefined, 'chatopensWork'),
    { message: 'upload_failed' }
  );
  assert.equal(menuItemClicks, 0);
});

test('result delivery retries reuse captured image bytes and never submit a second generation', async () => {
  const payload = {
    type: 'TASK_RESULT',
    runId: 'run-1',
    deliveryId: 'delivery-1',
    images: [{ base64: 'AQID', mimeType: 'image/png' }]
  };
  const calls = { resultReports: 0, taskErrors: 0, serialize: 0, submit: 0 };
  const key = 'project-1:task-1';
  const state = {
    payload,
    message: { projectId: 'project-1', taskId: 'task-1', runId: 'run-1', deliveryId: 'delivery-1' },
    conversationUrl: 'https://www.chatopens.net/app',
    busy: false
  };
  const context = {
    activeDeliveries: new Map([[key, state]]),
    report: async (message) => {
      if (message.type === 'TASK_RESULT') {
        calls.resultReports += 1;
        assert.equal(message, payload);
        if (calls.resultReports === 1) throw new Error('temporary delivery failure');
      } else {
        calls.taskErrors += 1;
      }
    },
    serializeTaskResult: async () => { calls.serialize += 1; throw new Error('captured payload should be reused'); },
    showDeliveryRetry() {},
    scheduleDeliveryAutoRetry() {},
    clearTimeout() {},
    jsbDiagWrite() {},
    submitTask: async () => { calls.submit += 1; }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(
    extractContentScriptFunction('async function deliverCapturedResult(') + '\nthis.deliver = deliverCapturedResult;',
    context
  );

  await context.deliver(key, state);
  assert.equal(state.payload, payload);
  assert.equal(state.payload.images[0].base64, 'AQID');
  assert.equal(state.payload.images[0].mimeType, 'image/png');
  await context.deliver(key, state);

  assert.deepEqual(calls, { resultReports: 2, taskErrors: 1, serialize: 0, submit: 0 });
  assert.equal(context.activeDeliveries.has(key), false);
});

test('ChatOpens chat paste upload does not click attachment button', async () => {
  let attachmentClicks = 0;
  let attachedCount = 0;
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    document: { title: 'ChatGPT', querySelector: () => null },
    AdapterError: class AdapterError extends Error {},
    findUploadInput: () => null,
    findAttachmentButton: () => ({ click() { attachmentClicks += 1; } }),
    findUploadMenuAction: () => null,
    findComposer: () => ({}),
    findComposerRegion: () => ({ querySelectorAll: () => [] }),
    countComposerAttachments: () => attachedCount,
    composerIsUploading: () => false,
    decodeImage: () => ({ name: 'reference.png', type: 'image/png' }),
    createUploadDeliveryLedger: () => ({ next: () => [{ name: 'reference.png' }], markDelivered() {} }),
    pasteUploadImages: async () => {
      attachedCount = 1;
      return { ok: true, attached: 1, remaining: [] };
    },
    dropUploadImages: async () => false,
    waitUntil: async (check, _timeout, failure) => { if (!check()) throw failure; },
    jsbDiagSnapshot: () => ({}),
    jsbDiagWrite() {}
  };
  vm.createContext(context);
  vm.runInContext(`${extractContentScriptFunction('async function uploadImages(')}\nthis.runUploadImages = uploadImages;`, context);

  await context.runUploadImages(null, [{ name: 'reference.png' }], undefined, 'chatopens');
  assert.equal(attachmentClicks, 0);
});

test('inspectPage waits while ChatOpens profile is still loading', () => {
  let text = '跳转到内容 首页 正在加载个人资料 ChatGPT';
  const context = {
    CURRENT_PROVIDER: 'chatopens',
    __jsbAiProviderPolicy: loadProviderPolicy(),
    pageText: () => text,
    isChatOpensErrorPage: () => false,
    findComposer: () => ({}),
    findUploadInput: () => null,
    hasProminentLoginCta: () => false
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${extractContentScriptFunction('function inspectPage(')}\nthis.runInspectPage = inspectPage;`, context);

  const loadingResult = context.runInspectPage(true);
  assert.equal(loadingResult.ready, false);
  assert.equal(loadingResult.reason, 'page_not_ready');
  assert.equal(loadingResult.match, '正在加载个人资料');

  text = '跳转到内容 首页 站点 ChatGPT 新聊天';
  assert.equal(context.runInspectPage(true).ready, true);
});

test('resolveExecutionConversationUrl ignores temporary local-chatgpt URLs', () => {
  const conversationResolver = backgroundSource.match(/function resolveExecutionConversationUrl\(graph, task\) \{[\s\S]*?\n\}/)?.[0];
  assert.ok(conversationResolver);
  const context = {
    __jsbChatOpensPolicy: {
      isTemporaryConversationUrl: (url) => /\/c\/local-/i.test(String(url || ''))
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(`${conversationResolver}\nthis.resolve = resolveExecutionConversationUrl;`, context);

  assert.equal(
    context.resolve({ nodes: [] }, { id: 't1', conversationUrl: 'https://www.chatopens.ai/c/local-chatgpt%3A123' }),
    undefined
  );
  assert.equal(
    context.resolve(
      { nodes: [{ id: 'p1', kind: 'task', conversationUrl: 'https://www.chatopens.ai/c/local-chatgpt%3A456' }] },
      { id: 't2', conversationParentTaskId: 'p1' }
    ),
    undefined
  );
  assert.equal(
    context.resolve({ nodes: [] }, { id: 't3', conversationUrl: 'https://www.chatopens.ai/c/6b20d149-ec1c-83e8-8e69-ad65153c37be' }),
    'https://www.chatopens.ai/c/6b20d149-ec1c-83e8-8e69-ad65153c37be'
  );
});

test('upgradeCenter.js avoids innerHTML so Gemini Trusted Types pages do not reject script injection', () => {
  const upgradeCenterSource = fs.readFileSync(
    path.join(__dirname, '..', 'renderer', 'canvas', 'upgradeCenter.js'),
    'utf8'
  );
  assert.doesNotMatch(upgradeCenterSource, /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/);
});



