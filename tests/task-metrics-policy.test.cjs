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

const metrics = loadClassicPolicy("taskMetricsPolicy.js");

test("appendMetricEntry enforces 500-entry ring buffer cap", () => {
  let log = [];
  for (let i = 0; i < 510; i += 1) {
    log = metrics.appendMetricEntry(log, {
      taskKey: JSON.stringify(["p1", `t-${i}`]),
      projectId: "p1",
      taskId: `t-${i}`,
      status: "completed",
      durationMs: 1000 + i,
      finishedAt: i
    });
  }
  assert.equal(log.length, 500);
  assert.equal(log[0].taskId, "t-10");
  assert.equal(log[499].taskId, "t-509");
});

test("summarizeTaskMetrics computes success rate, p50 duration, auto-recovery, and error categories", () => {
  let log = [];
  log = metrics.appendMetricEntry(log, { projectId: "p1", taskId: "t1", status: "completed", durationMs: 1000, retryCount: 0 });
  log = metrics.appendMetricEntry(log, { projectId: "p1", taskId: "t2", status: "completed", durationMs: 3000, retryCount: 2, autoRecovered: true });
  log = metrics.appendMetricEntry(log, { projectId: "p1", taskId: "t3", status: "failed", errorCategory: "manual_pause", reason: "content_policy", durationMs: 2000, retryCount: 0 });
  log = metrics.appendMetricEntry(log, { projectId: "p2", taskId: "t4", status: "failed", errorCategory: "auto_backoff", reason: "timeout", durationMs: 9000 });

  const summary = metrics.summarizeTaskMetrics(log, { projectId: "p1" });
  assert.equal(summary.total, 3);
  assert.equal(summary.completed, 2);
  assert.equal(summary.failed, 1);
  assert.equal(summary.autoRecoveredCount, 1);
  assert.equal(summary.autoRecoveryRate, 0.5);
  assert.equal(summary.p50DurationMs, 2000);
  assert.equal(summary.avgDurationMs, 2000);
  assert.equal(summary.byCategory.manual_pause, 1);
});
