export function createRefinementCompositionBridgeService({ sendMessage } = {}) {
  if (typeof sendMessage !== "function") throw new TypeError("合成保存通信服务尚未准备好。");

  async function saveCoreComposition({ job, attempt, blob } = {}) {
    if (!job || typeof job.jobId !== "string" || typeof attempt?.compositionId !== "string"
      || typeof attempt.previewAssetId !== "string" || typeof attempt.sha256 !== "string"
      || !blob || blob.type !== "image/png") {
      throw new TypeError("待保存合成内容无效。");
    }
    const response = await sendMessage({
      type: "WORKBENCH_SAVE_REFINEMENT_COMPOSITION",
      jobId: job.jobId,
      compositionId: attempt.compositionId,
      assetId: attempt.previewAssetId,
      sha256: attempt.sha256
    });
    const receipt = response?.result;
    if (response?.accepted !== true || receipt?.status !== "saved"
      || receipt.compositionId !== attempt.compositionId || receipt.projectId !== job.projectId
      || receipt.sha256 !== attempt.sha256) {
      throw new Error(response?.error || "核心画布未确认保存合成。");
    }
    return receipt;
  }

  async function queryCoreComposition(jobId, compositionId) {
    if (typeof jobId !== "string" || !jobId || typeof compositionId !== "string" || !compositionId) {
      throw new TypeError("合成状态查询编号无效。");
    }
    const response = await sendMessage({
      type: "WORKBENCH_QUERY_REFINEMENT_COMPOSITION",
      jobId,
      compositionId
    });
    if (response?.accepted !== true) throw new Error(response?.error || "核心合成状态查询失败。");
    return response.result;
  }

  return Object.freeze({ saveCoreComposition, queryCoreComposition });
}
