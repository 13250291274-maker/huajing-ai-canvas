/** Notification IDs are opaque and URL-safe; decode only our own prefix. */
const PREFIX = "task:";
export function createTaskNotificationId(projectId, taskId) {
  return `${PREFIX}${encodeURIComponent(projectId)}:${encodeURIComponent(taskId)}`;
}
export function readNotificationTarget(notificationId) {
  if (typeof notificationId !== "string" || !notificationId.startsWith(PREFIX)) return void 0;
  const [projectId, taskId] = notificationId.slice(PREFIX.length).split(":");
  if (!projectId || !taskId) return void 0;
  try { return { projectId: decodeURIComponent(projectId), taskId: decodeURIComponent(taskId) }; }
  catch { return void 0; }
}
export function notificationIdToCanvasUrl(notificationId, canvasUrl) {
  const target = readNotificationTarget(notificationId);
  if (!target) return canvasUrl;
  const url = new URL(canvasUrl);
  url.searchParams.set("projectId", target.projectId);
  url.searchParams.set("taskId", target.taskId);
  return url.toString();
}
