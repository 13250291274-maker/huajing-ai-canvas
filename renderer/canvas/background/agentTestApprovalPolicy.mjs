const BINDING_FIELDS = Object.freeze([
  'projectId',
  'taskId',
  'siteId',
  'promptHash',
  'inputNodeIds',
  'referenceHash'
]);
const AMBIGUOUS_FAILURES = new Set([
  'submission_unconfirmed',
  'result_delivery_pending',
  'result_capture_failed',
  'image_download_failed'
]);

function copyBinding(binding) {
  return Object.fromEntries(BINDING_FIELDS.map((field) => [
    field,
    field === 'inputNodeIds' ? [...binding[field]] : binding[field]
  ]));
}

function sameBinding(left, right) {
  return Boolean(left && right)
    && BINDING_FIELDS.every((field) => field === 'inputNodeIds'
      ? Array.isArray(left[field]) && Array.isArray(right[field])
        && left[field].length === right[field].length
        && left[field].every((value, index) => value === right[field][index])
      : left[field] === right[field]);
}

export function canPrepareAgentTestTask(state) {
  return Boolean(state)
    && (state.taskStatus === 'idle' || state.taskStatus === 'failed')
    && typeof state.queueFailure === 'string'
    && !AMBIGUOUS_FAILURES.has(state.queueFailure)
    && state.submissionState === 'not_submitted'
    && state.isRunning !== true
    && state.isWaiting !== true
    && state.hasPendingScope !== true
    && state.hasPendingRetry !== true;
}

export function createAgentTestApprovalRegistry({ ttlMs = 60_000, createId = () => crypto.randomUUID() } = {}) {
  const approvals = new Map();

  function getMatching(approvalId, binding, now) {
    const approval = approvals.get(approvalId);
    if (!approval) return null;
    if (approval.expiresAt <= now || !sameBinding(approval.binding, binding)) {
      approvals.delete(approvalId);
      return null;
    }
    return approval;
  }

  return {
    prepare(binding, summary, now = Date.now()) {
      for (const [approvalId, approval] of approvals) {
        if (approval.expiresAt <= now) approvals.delete(approvalId);
      }
      const approvalId = createId();
      const approval = {
        approvalId,
        binding: copyBinding(binding),
        summary: structuredClone(summary),
        expiresAt: now + ttlMs
      };
      approvals.set(approvalId, approval);
      return { approvalId, expiresAt: approval.expiresAt, summary: structuredClone(approval.summary) };
    },
    read(approvalId, binding, now = Date.now()) {
      const approval = getMatching(approvalId, binding, now);
      return approval
        ? { approvalId: approval.approvalId, expiresAt: approval.expiresAt, summary: structuredClone(approval.summary) }
        : null;
    },
    peek(approvalId, now = Date.now()) {
      const approval = approvals.get(approvalId);
      if (!approval) return null;
      if (approval.expiresAt <= now) {
        approvals.delete(approvalId);
        return null;
      }
      return {
        approvalId: approval.approvalId,
        binding: copyBinding(approval.binding),
        expiresAt: approval.expiresAt,
        summary: structuredClone(approval.summary)
      };
    },
    consume(approvalId, binding, now = Date.now()) {
      const approval = getMatching(approvalId, binding, now);
      approvals.delete(approvalId);
      return approval
        ? { approvalId: approval.approvalId, expiresAt: approval.expiresAt, summary: structuredClone(approval.summary) }
        : null;
    },
    deny(approvalId) {
      return approvals.delete(approvalId);
    }
  };
}
