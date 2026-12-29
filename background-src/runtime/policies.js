
import "../../renderer/canvas/background/policies.js";
import "../../renderer/canvas/batchCreatePolicy.js";
import "../../renderer/canvas/sliceLayoutPolicy.js";
import "../../renderer/canvas/sliceBatchPolicy.js";
import "../../renderer/canvas/sliceBatchStore.js";

export const resultDeliveryPolicy = globalThis.__jsbResultDeliveryPolicy;
export const { composeTaskPrompt } = globalThis.__jsbTaskPromptPolicy;
export const promptEnhancerPolicy = globalThis.__jsbPromptEnhancerPolicy;
export const failureClassifierPolicy = globalThis.__jsbFailureClassifierPolicy;
export const taskMetricsPolicy = globalThis.__jsbTaskMetricsPolicy;
export const queuePolicy = globalThis.__jsbQueuePolicy;
export const tabLifecyclePolicy = globalThis.__jsbTabLifecyclePolicy;
export const sequentialBatchPolicy = globalThis.__jsbSequentialBatchPolicy;
export const featuresPolicy = globalThis.__jsbFeaturesPolicy;

// v0.4.1：比例变体与普通任务共用同一套提示词策略，仅替换比例并强制启用比例注入。
export function composeAspectVariantPrompt(task, connectedText, ratio, transparentBackground) {
  return composeTaskPrompt({
    connectedText,
    prompt: task.prompt,
    aspectRatio: ratio,
    aspectRatioEnabled: true,
    transparentBackground
  });
}
