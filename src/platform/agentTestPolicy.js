'use strict';

const COMMAND_ARGUMENTS = Object.freeze({
  status: [],
  sites: [],
  tasks: [],
  'create-detail-project': ['projectName', 'siteId', 'tasks'],
  'open-site': ['siteId'],
  inspect: ['projectId', 'taskId', 'siteId'],
  prepare: ['projectId', 'taskId', 'siteId'],
  confirm: ['approvalId'],
  wait: ['projectId', 'taskId', 'timeoutMs'],
  result: ['projectId', 'taskId']
});
const REQUIRED_ARGUMENTS = Object.freeze({
  status: [],
  sites: [],
  tasks: [],
  'create-detail-project': ['projectName', 'siteId', 'tasks'],
  'open-site': ['siteId'],
  inspect: ['projectId', 'taskId', 'siteId'],
  prepare: ['projectId', 'taskId', 'siteId'],
  confirm: ['approvalId'],
  wait: ['projectId', 'taskId'],
  result: ['projectId', 'taskId']
});
const REGISTERED_SITE_IDS = new Set(['chatopens', 'chatopensWork', 'geminiMirror', 'chatgpt']);
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_PROJECT_NAME_LENGTH = 80;
const MAX_TASK_NAME_LENGTH = 80;
const MAX_TASK_PROMPT_LENGTH = 2048;
const UUID_V4 = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const PROJECT_ID = /^project-[A-Za-z0-9][A-Za-z0-9_-]*$/;
const TASK_ID = /^task-[A-Za-z0-9][A-Za-z0-9_-]*$/;
const APPROVAL_ID = new RegExp(`^${UUID_V4}$`, 'i');
const CONTROL_ROLES = new Set(['button', 'textbox', 'menuitem', 'combobox', 'link', 'checkbox', 'radio']);
const COMPOSER_STATES = new Set(['ready', 'disabled', 'missing', 'unknown']);
const DIAGNOSTIC_STEPS = new Set([
  'composer-detected',
  'composer-ready',
  'upload-menu-open',
  'file-input-found',
  'attachment-count',
  'send-control-found',
  'submit-started',
  'result-detected',
  'capture-complete'
]);
const DETAIL_PROJECT_ASPECT_RATIOS = new Set([
  'auto', '1:1', '3:4', '4:3', '4:5', '5:4', '2:3', '3:2', '9:16', '16:9', '21:9'
]);

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value, allowedKeys) {
  return Object.keys(value).every((key) => allowedKeys.includes(key));
}

function requestSize(request) {
  try {
    return Buffer.byteLength(JSON.stringify(request), 'utf8');
  } catch {
    return Infinity;
  }
}

function textLength(value) {
  return [...value].length;
}

function isValidId(value, pattern) {
  return typeof value === 'string'
    && value.length <= MAX_IDENTIFIER_LENGTH
    && pattern.test(value);
}

function validateAgentTestRequest(request) {
  if (!isRecord(request)) return { ok: false, error: 'Invalid request.' };
  if (requestSize(request) > MAX_REQUEST_BYTES) return { ok: false, error: 'Request is too large.' };
  if (!hasOnlyKeys(request, ['command', 'args'])) return { ok: false, error: 'Request contains unsupported fields.' };

  const command = request.command;
  if (typeof command !== 'string' || !Object.hasOwn(COMMAND_ARGUMENTS, command)) {
    return { ok: false, error: 'Unsupported command.' };
  }

  const args = request.args === undefined ? {} : request.args;
  if (!isRecord(args)) return { ok: false, error: 'Invalid command arguments.' };
  const allowed = COMMAND_ARGUMENTS[command];
  const required = REQUIRED_ARGUMENTS[command];
  if (!hasOnlyKeys(args, allowed) || !required.every((key) => Object.hasOwn(args, key))) {
    return { ok: false, error: 'Command arguments are incomplete or unsupported.' };
  }

  const normalizedArgs = {};
  for (const key of required) normalizedArgs[key] = args[key];

  if (command === 'open-site') {
    if (typeof args.siteId !== 'string' || !REGISTERED_SITE_IDS.has(args.siteId)) {
      return { ok: false, error: 'Unregistered site identifier.' };
    }
  } else if (command === 'inspect' || command === 'prepare') {
    if (!isValidId(args.projectId, PROJECT_ID) || !isValidId(args.taskId, TASK_ID)) {
      return { ok: false, error: 'Invalid project or task identifier.' };
    }
    if (typeof args.siteId !== 'string' || !REGISTERED_SITE_IDS.has(args.siteId)) {
      return { ok: false, error: 'Unregistered site identifier.' };
    }
  } else if (command === 'create-detail-project') {
    if (typeof args.projectName !== 'string'
      || !args.projectName.trim()
      || textLength(args.projectName) > MAX_PROJECT_NAME_LENGTH) {
      return { ok: false, error: 'Project name is invalid or too long.' };
    }
    if (typeof args.siteId !== 'string' || !REGISTERED_SITE_IDS.has(args.siteId)) {
      return { ok: false, error: 'Unregistered site identifier.' };
    }
    if (!Array.isArray(args.tasks) || args.tasks.length < 1 || args.tasks.length > 12) {
      return { ok: false, error: 'Detail project must contain between 1 and 12 tasks.' };
    }
    const tasks = [];
    for (const task of args.tasks) {
      if (!isRecord(task) || !hasOnlyKeys(task, ['name', 'prompt', 'aspectRatio'])) {
        return { ok: false, error: 'Detail project task is invalid.' };
      }
      if (typeof task.name !== 'string' || !task.name.trim() || textLength(task.name) > MAX_TASK_NAME_LENGTH) {
        return { ok: false, error: 'Task name is invalid or too long.' };
      }
      if (typeof task.prompt !== 'string' || !task.prompt.trim() || textLength(task.prompt) > MAX_TASK_PROMPT_LENGTH) {
        return { ok: false, error: 'Task prompt is invalid or too long.' };
      }
      if (!DETAIL_PROJECT_ASPECT_RATIOS.has(task.aspectRatio)) {
        return { ok: false, error: 'Task aspect ratio is unsupported.' };
      }
      tasks.push({ name: task.name.trim(), prompt: task.prompt.trim(), aspectRatio: task.aspectRatio });
    }
    normalizedArgs.projectName = args.projectName.trim();
    normalizedArgs.siteId = args.siteId;
    normalizedArgs.tasks = tasks;
  } else if (command === 'confirm') {
    if (!isValidId(args.approvalId, APPROVAL_ID)) {
      return { ok: false, error: 'Invalid approval identifier.' };
    }
  } else if (command === 'wait' || command === 'result') {
    if (!isValidId(args.projectId, PROJECT_ID) || !isValidId(args.taskId, TASK_ID)) {
      return { ok: false, error: 'Invalid project or task identifier.' };
    }
  }

  if (command === 'wait' && Object.hasOwn(args, 'timeoutMs')) {
    if (!Number.isInteger(args.timeoutMs) || args.timeoutMs < 0 || args.timeoutMs > 30000) {
      return { ok: false, error: 'Wait timeout is outside the supported limit.' };
    }
    normalizedArgs.timeoutMs = args.timeoutMs;
  }

  return { ok: true, command, args: normalizedArgs };
}

function safeText(value, maxLength = 160) {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, maxLength);
  return text || undefined;
}

function safeOrigin(value) {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function safeAccept(value) {
  const accept = safeText(value, 160);
  if (!accept) return undefined;
  const token = '(?:\\*\\/\\*|[a-z0-9.+-]+\\/(?:\\*|[a-z0-9.+-]+)|\\.[a-z0-9]+)';
  return new RegExp(`^${token}(?:\\s*,\\s*${token})*$`, 'i').test(accept) ? accept : undefined;
}

function redactAgentTestSnapshot(snapshot) {
  if (!isRecord(snapshot)) return {};
  const result = {};
  const origin = safeOrigin(snapshot.origin);
  const title = safeText(snapshot.title);
  const composerLabel = safeText(snapshot.composerLabel, 120);
  if (origin) result.origin = origin;
  if (title) result.title = title;
  if (composerLabel) result.composerLabel = composerLabel;
  if (COMPOSER_STATES.has(snapshot.composerState)) result.composerState = snapshot.composerState;

  if (Array.isArray(snapshot.visibleControls)) {
    result.visibleControls = snapshot.visibleControls.slice(0, 40).flatMap((control) => {
      if (!isRecord(control) || !CONTROL_ROLES.has(control.role)) return [];
      const label = safeText(control.label, 120);
      return label ? [{ role: control.role, label }] : [];
    });
  }

  if (Array.isArray(snapshot.uploadMenuLabels)) {
    result.uploadMenuLabels = snapshot.uploadMenuLabels.slice(0, 40)
      .map((label) => safeText(label, 120)).filter(Boolean);
  }

  if (Array.isArray(snapshot.fileInputs)) {
    result.fileInputs = snapshot.fileInputs.slice(0, 20).flatMap((input) => {
      if (!isRecord(input)) return [];
      const metadata = {};
      const accept = safeAccept(input.accept);
      if (accept) metadata.accept = accept;
      if (typeof input.multiple === 'boolean') metadata.multiple = input.multiple;
      if (typeof input.disabled === 'boolean') metadata.disabled = input.disabled;
      return [metadata];
    });
  }

  if (Number.isInteger(snapshot.attachmentCount) && snapshot.attachmentCount >= 0 && snapshot.attachmentCount <= 1000) {
    result.attachmentCount = snapshot.attachmentCount;
  }

  if (Array.isArray(snapshot.diagnosticSteps)) {
    result.diagnosticSteps = snapshot.diagnosticSteps.slice(-20)
      .filter((step) => typeof step === 'string' && DIAGNOSTIC_STEPS.has(step));
  }

  return result;
}

module.exports = { validateAgentTestRequest, redactAgentTestSnapshot };
