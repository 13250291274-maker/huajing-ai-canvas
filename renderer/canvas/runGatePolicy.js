(function installRunGatePolicy(global) {
  const MAX_KEYS = 256;
  const entries = new Map();
  function key(projectId, taskId, runId) {
    return [projectId, taskId, runId].join('\u0000');
  }
  function accept(projectId, taskId, runId) {
    if (!runId) return true;
    const token = key(projectId, taskId, runId);
    if (entries.has(token)) return false;
    entries.set(token, Date.now());
    while (entries.size > MAX_KEYS) entries.delete(entries.keys().next().value);
    return true;
  }
  global.__jsbRunGatePolicy = global.__jsbRunGatePolicy || { accept, has: (projectId, taskId, runId) => entries.has(key(projectId, taskId, runId)) };
})(typeof globalThis !== 'undefined' ? globalThis : this);
