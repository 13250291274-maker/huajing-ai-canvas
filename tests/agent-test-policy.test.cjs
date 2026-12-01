const assert = require('node:assert/strict');
const test = require('node:test');
const {
  redactAgentTestSnapshot,
  validateAgentTestRequest
} = require('../src/platform/agentTestPolicy.js');

const projectId = 'project-a1111111-1111-4111-8111-111111111111';
const taskId = 'task-b2222222-2222-4222-8222-222222222222';
const approvalId = 'c3333333-3333-4333-8333-333333333333';

test('accepts only the fixed agent test commands with their allowlisted arguments', () => {
  const requests = [
    { command: 'status' },
    { command: 'sites', args: {} },
    { command: 'tasks' },
    { command: 'open-site', args: { siteId: 'chatopens' } },
    { command: 'open-site', args: { siteId: 'chatopensWork' } },
    { command: 'open-site', args: { siteId: 'geminiMirror' } },
    { command: 'open-site', args: { siteId: 'chatgpt' } },
    { command: 'inspect', args: { projectId, taskId, siteId: 'chatopens' } },
    { command: 'inspect', args: { projectId, taskId, siteId: 'chatopensWork' } },
    { command: 'prepare', args: { projectId, taskId, siteId: 'geminiMirror' } },
    { command: 'prepare', args: { projectId, taskId, siteId: 'chatopensWork' } },
    { command: 'confirm', args: { approvalId } },
    { command: 'wait', args: { projectId, taskId, timeoutMs: 30000 } },
    { command: 'result', args: { projectId, taskId } }
  ];

  for (const request of requests) {
    const result = validateAgentTestRequest(request);
    assert.equal(result.ok, true, `${request.command} should be accepted`);
    assert.equal(result.command, request.command);
    assert.deepEqual(result.args, request.args || {});
  }
});

test('accepts tasks discovery without arguments and rejects added arguments', () => {
  assert.deepEqual(validateAgentTestRequest({ command: 'tasks' }), {
    ok: true,
    command: 'tasks',
    args: {}
  });
  assert.equal(validateAgentTestRequest({ command: 'tasks', args: { projectId } }).ok, false);
  assert.equal(validateAgentTestRequest({ command: 'open-site' }).ok, false);
  assert.equal(validateAgentTestRequest({ command: 'open-site', args: { siteId: 'gemini' } }).ok, false);
  assert.equal(validateAgentTestRequest({ command: 'open-site', args: { siteId: 'chatopens', url: 'https://example.test' } }).ok, false);
});

test('accepts bounded detail-project creation input including eight Chinese prompts', () => {
  const input = {
    projectName: '  白瓷杯详情页  ',
    siteId: 'chatopensWork',
    tasks: Array.from({ length: 8 }, (_, index) => ({
      name: `第 ${index + 1} 屏`,
      prompt: '生成白瓷杯电商详情页场景图。'.repeat(120),
      aspectRatio: index === 0 ? 'auto' : '9:16'
    }))
  };
  const result = validateAgentTestRequest({ command: 'create-detail-project', args: input });

  assert.equal(result.ok, true);
  assert.equal(result.command, 'create-detail-project');
  assert.equal(result.args.projectName, '白瓷杯详情页');
  assert.equal(result.args.siteId, 'chatopensWork');
  assert.equal(result.args.tasks.length, 8);
  assert.equal(result.args.tasks[0].prompt, input.tasks[0].prompt);
  assert.equal(result.args.tasks[0].aspectRatio, 'auto');
});

test('measures detail-project name and prompt limits in Unicode code points', () => {
  const result = validateAgentTestRequest({
    command: 'create-detail-project',
    args: {
      projectName: '📷'.repeat(80),
      siteId: 'chatopens',
      tasks: [{ name: '🎨'.repeat(80), prompt: '🖼️'.repeat(1024), aspectRatio: '1:1' }]
    }
  });

  assert.equal(result.ok, true);
});

test('rejects invalid detail-project fields without echoing prompt contents', () => {
  const secretPrompt = 'private prompt content';
  const validTask = { name: 'Task', prompt: secretPrompt, aspectRatio: '9:16' };
  const invalidRequests = [
    { projectName: 'P'.repeat(81), siteId: 'chatopens', tasks: [validTask] },
    { projectName: 'Project', siteId: 'gemini', tasks: [validTask] },
    { projectName: 'Project', siteId: 'chatopens', tasks: [{ ...validTask, aspectRatio: '2:7' }] },
    { projectName: 'Project', siteId: 'chatopens', tasks: [] },
    { projectName: 'Project', siteId: 'chatopens', tasks: Array(13).fill(validTask) },
    { projectName: 'Project', siteId: 'chatopens', tasks: [{ ...validTask, extra: 'unsupported' }] },
    { projectName: 'Project', siteId: 'chatopens', tasks: [{ ...validTask, name: 'N'.repeat(81) }] },
    { projectName: 'Project', siteId: 'chatopens', tasks: [{ ...validTask, prompt: ` ${secretPrompt} `.padEnd(2049, 'x') }] },
    { projectName: 'Project', siteId: 'chatopens', tasks: [{ ...validTask, prompt: '   ' }] }
  ];

  for (const args of invalidRequests) {
    const result = validateAgentTestRequest({ command: 'create-detail-project', args });
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(result).includes(secretPrompt), false);
  }
});

test('rejects create-detail-project requests over the 64 KiB payload limit', () => {
  const result = validateAgentTestRequest({
    command: 'create-detail-project',
    args: {
      projectName: 'Project',
      siteId: 'chatopens',
      tasks: Array.from({ length: 12 }, (_, index) => ({
        name: `Task ${index}`,
        prompt: '图'.repeat(2048),
        aspectRatio: '9:16'
      }))
    }
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /large|size|limit/i);
});

test('accepts bounded opaque project and task identifiers used by the application', () => {
  const result = validateAgentTestRequest({
    command: 'inspect',
    args: { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopens' }
  });
  const maxLengthResult = validateAgentTestRequest({
    command: 'inspect',
    args: {
      projectId: `project-${'x'.repeat(120)}`,
      taskId: `task-${'x'.repeat(123)}`,
      siteId: 'chatopens'
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.args, { projectId: 'project-1', taskId: 'task-1', siteId: 'chatopens' });
  assert.equal(maxLengthResult.ok, true);
});

test('rejects unknown commands and arbitrary scripts', () => {
  assert.equal(validateAgentTestRequest({ command: 'executeScript', args: {} }).ok, false);
  assert.equal(validateAgentTestRequest({ command: 'inspect', args: { script: 'return document.body.innerText' } }).ok, false);
});

test('rejects sites that are not registered for agent testing', () => {
  const result = validateAgentTestRequest({
    command: 'inspect',
    args: { projectId, taskId, siteId: 'gemini' }
  });
  const openSiteResult = validateAgentTestRequest({
    command: 'open-site',
    args: { siteId: 'gemini' }
  });

  assert.equal(result.ok, false);
  assert.equal(openSiteResult.ok, false);
});

test('rejects malformed project, task, and approval identifiers', () => {
  assert.equal(validateAgentTestRequest({
    command: 'inspect',
    args: { projectId: 'project-1/', taskId, siteId: 'chatopens' }
  }).ok, false);
  assert.equal(validateAgentTestRequest({
    command: 'prepare',
    args: { projectId, taskId: 'task-../secret', siteId: 'chatopens' }
  }).ok, false);
  assert.equal(validateAgentTestRequest({ command: 'confirm', args: { approvalId: 'not-an-id' } }).ok, false);
});

test('rejects empty, unsafe, and oversized opaque project and task identifiers', () => {
  for (const [projectId, taskId] of [
    ['project-', 'task-1'],
    ['project-1', 'task-'],
    ['project-../private', 'task-1'],
    ['project-1', 'task-1/../../private'],
    [`project-${'x'.repeat(121)}`, 'task-1'],
    ['project-1', `task-${'x'.repeat(124)}`]
  ]) {
    assert.equal(validateAgentTestRequest({
      command: 'inspect',
      args: { projectId, taskId, siteId: 'chatopens' }
    }).ok, false, `${projectId} / ${taskId} must be rejected`);
  }
});

test('rejects oversized request arguments', () => {
  const result = validateAgentTestRequest({
    command: 'status',
    padding: 'x'.repeat(70000)
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /large|size|limit/i);
});

test('rejects credential, prompt, and page-body fields without echoing their values', () => {
  for (const field of ['cookies', 'password', 'prompt', 'pageBodyText']) {
    const secret = 'sensitive-value-for-test';
    const result = validateAgentTestRequest({
      command: 'inspect',
      args: { projectId, taskId, siteId: 'chatopens', [field]: secret }
    });

    assert.equal(result.ok, false, `${field} must be rejected`);
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
});

test('returns only safe snapshot metadata and drops page content and media', () => {
  const snapshot = {
    origin: 'https://www.chatopens.ai/chat?prompt=private',
    title: 'ChatOpens',
    composerLabel: 'Message',
    composerState: 'ready',
    visibleControls: [
      { role: 'button', label: 'Upload' },
      { role: 'button', label: 'Send' }
    ],
    uploadMenuLabels: ['Upload image'],
    fileInputs: [{ accept: 'image/*', multiple: true, disabled: false, value: 'C:\\private.png' }],
    attachmentCount: 1,
    diagnosticSteps: ['composer-ready', 'upload-menu-open', 'private prompt text'],
    transcript: 'private transcript',
    prompt: 'private prompt',
    cookies: 'session-secret',
    bodyText: 'page body secret',
    imageBytes: 'encoded-image-secret'
  };

  const result = redactAgentTestSnapshot(snapshot);

  assert.deepEqual(result, {
    origin: 'https://www.chatopens.ai',
    title: 'ChatOpens',
    composerLabel: 'Message',
    composerState: 'ready',
    visibleControls: [
      { role: 'button', label: 'Upload' },
      { role: 'button', label: 'Send' }
    ],
    uploadMenuLabels: ['Upload image'],
    fileInputs: [{ accept: 'image/*', multiple: true, disabled: false }],
    attachmentCount: 1,
    diagnosticSteps: ['composer-ready', 'upload-menu-open']
  });

  const serialized = JSON.stringify(result);
  for (const secret of ['private', 'transcript', 'session-secret', 'page body', 'encoded-image', 'value']) {
    assert.equal(serialized.includes(secret), false);
  }
});
