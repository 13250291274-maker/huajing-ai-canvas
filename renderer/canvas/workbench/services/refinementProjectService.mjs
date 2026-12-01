const MESSAGE_TYPE = "WORKBENCH_CREATE_REFINEMENT_PROJECT";

export function createRefinementProjectService({ sendMessage } = {}) {
  if (typeof sendMessage !== "function") throw new TypeError("精修画布通信服务尚未准备好。");

  async function createProject(job, tiles) {
    if (!job || typeof job.jobId !== "string" || !job.jobId || typeof job.projectId !== "string" || !job.projectId
      || !Array.isArray(tiles) || tiles.length < 1 || tiles.length > 16
      || tiles.some((tile) => !tile || typeof tile.taskId !== "string" || !tile.taskId)) {
      throw new TypeError("精修画布创建内容无效。");
    }
    const response = await sendMessage({ type: MESSAGE_TYPE, jobId: job.jobId });
    const expectedTaskIds = tiles.map(({ taskId }) => taskId);
    if (response?.accepted !== true || response.projectId !== job.projectId
      || !Array.isArray(response.taskIds) || response.taskIds.length !== expectedTaskIds.length
      || expectedTaskIds.some((taskId, index) => response.taskIds[index] !== taskId)) {
      throw new Error(response?.error || "后台未确认精修画布创建。");
    }
    return { accepted: true, projectId: response.projectId, taskIds: [...response.taskIds], replayed: response.replayed === true };
  }

  return Object.freeze({ createProject });
}
