const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadClassicPolicy(fileName) {
  const context = { module: { exports: {} } };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../renderer/canvas", fileName), "utf8"), context);
  return context.module.exports;
}

const policy = loadClassicPolicy("failureClassifierPolicy.js");

test("classifies transient, rate-limit, manual-pause, result-recovery, and unknown failures safely", () => {
  const transient = [
    "network_error",
    "timeout",
    "page_not_ready",
    "composer_not_ready",
    "selector_missing",
    "conversation_unavailable",
    "tab_closed",
    "server_error"
  ];
  for (const reason of transient) {
    const info = policy.classifyFailure(reason);
    assert.equal(info.category, "auto_backoff", reason);
    assert.equal(info.shouldAutoRetry, true, reason);
    assert.equal(info.legacyClass, "recoverable", reason);
  }

  const rateLimited = policy.classifyFailure("rate_limited", "HTTP 429 too many requests");
  assert.equal(rateLimited.category, "auto_backoff");
  assert.equal(rateLimited.isRateLimit, true);
  assert.equal(rateLimited.shouldAutoRetry, true);

  const manual = [
    "invalid_prompt",
    "invalid_parameter",
    "invalid_aspect_ratio",
    "attachment_invalid",
    "content_policy",
    "safety_policy",
    "login_required",
    "verification_required",
    "usage_limited",
    "submission_unconfirmed",
    "some_brand_new_unknown_error"
  ];
  for (const reason of manual) {
    const info = policy.classifyFailure(reason);
    assert.equal(info.category, "manual_pause", reason);
    assert.equal(info.shouldAutoRetry, false, reason);
    assert.equal(info.autoRetryBlocked, true, reason);
  }

  const recovery = policy.classifyFailure("image_download_failed");
  assert.equal(recovery.category, "result_recovery_only");
  assert.equal(recovery.shouldAutoRetry, false);
  assert.equal(recovery.isResultRecovery, true);
});

test("blocks auto-retry when standardChatOpensDispatched is true even for network errors", () => {
  const info = policy.classifyFailure("network_error", "", { standardChatOpensDispatched: true });
  assert.equal(info.category, "manual_pause");
  assert.equal(info.shouldAutoRetry, false);
  assert.equal(info.autoRetryBlocked, true);
});

test("computes deterministic jittered backoff and aligns rate limits with cooldownUntil", () => {
  const transientDelay = policy.computeBackoffDelayMs({
    reason: "network_error",
    retryCount: 1,
    jitterMs: 250
  });
  assert.equal(transientDelay, 15250);

  const now = 1_000_000;
  const rateDelay = policy.computeBackoffDelayMs({
    reason: "rate_limited",
    retryCount: 0,
    now,
    cooldownUntil: now + 90_000,
    jitterMs: 500
  });
  assert.equal(rateDelay, 90_500);
  assert.equal(policy.computeDegradedConcurrency(4, true), 1);
  assert.equal(policy.computeBackoffDelayMs({ reason: "content_policy", retryCount: 0 }), null);
  assert.equal(policy.computeBackoffDelayMs({ reason: "network_error", retryCount: 3 }), null);
});
