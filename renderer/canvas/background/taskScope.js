/** Stable task scope key encoding used by queue persistence. */
export function createTaskScopeKey(projectId, taskId) {
  return JSON.stringify([projectId, taskId]);
}
export function parseTaskScopeKey(key) {
  try {
    const value = JSON.parse(key);
    if (!Array.isArray(value) || value.length !== 2 || value.some((part) => typeof part !== "string")) return void 0;
    return { projectId: value[0], taskId: value[1] };
  } catch {
    return void 0;
  }
}
