
import { queuePolicy } from "../runtime/policies.js";

// 有效并发解析统一入口：策略缺失时按「配置值」兜底，绝不默默退回单任务串行。
export function resolveEffectiveConcurrency(options) {
  const source = options || {};
  const policy = globalThis.__jsbFeaturesPolicy;
  if (policy?.resolveEffectiveConcurrency) return policy.resolveEffectiveConcurrency(source);
  const configured = Number(source.configured);
  return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 1;
}

export function emptyQueue() {
  return { waiting: [], running: [], completed: [], failed: {} };
}

/** 队列完成记录最多保留的条数，避免快照无限膨胀。 */
export const COMPLETED_HISTORY_LIMIT = 200;

export function advanceQueueWithConcurrency(queueState, effectiveConcurrency) {
  return queuePolicy.advanceQueue(queueState, effectiveConcurrency);
}
