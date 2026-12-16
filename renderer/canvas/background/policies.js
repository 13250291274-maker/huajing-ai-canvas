import "../mediaTransfer.js";
/**
 * Background policy dependency boundary reconstructed from the v1.8.6.7 bundle.
 * Policy files remain classic-script compatible and publish their APIs on globalThis;
 * this module makes their dependency set explicit for the MV3 worker entry.
 */
import "../policyUtils.js";
import "../aiProviderPolicy.js";
import "../chatopensAdapterPolicy.js";
import "../featuresPolicy.js";
import "../taskPromptPolicy.js";
import "../promptEnhancerPolicy.js";
import "../failureClassifierPolicy.js";
import "../taskMetricsPolicy.js";
import "../queuePolicy.js";
import "../tabLifecyclePolicy.js";
import "../sequentialBatchPolicy.js";
import "../resultDeliveryPolicy.js";
import "../resultSpool.js";
