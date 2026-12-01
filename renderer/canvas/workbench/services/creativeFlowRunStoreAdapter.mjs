function serviceRecord(record) {
  if (!record) return null;
  const { id, revision, ...run } = record;
  return run;
}

function assertRecord(record, runId) {
  if (!record || typeof record !== "object" || Array.isArray(record)
    || record.runId !== runId) {
    throw new TypeError("创作流程运行记录无效。");
  }
}

function assertStoredRecord(record, runId) {
  assertRecord(record, runId);
  if (record.id !== runId || !Number.isSafeInteger(record.revision) || record.revision < 1) {
    throw new TypeError("创作流程运行数据库记录无效。");
  }
}

function assertDependencies(runs) {
  if (!runs || ["createRun", "getRun", "updateRun"].some((method) => typeof runs[method] !== "function")) {
    throw new TypeError("创作流程运行适配需要创作运行存储服务。");
  }
}

export function createCreativeFlowRunStoreAdapter({ runs } = {}) {
  assertDependencies(runs);

  async function createRun(run) {
    if (!run || typeof run !== "object" || Array.isArray(run)
      || typeof run.runId !== "string" || !run.runId) {
      throw new TypeError("创作流程运行记录无效。");
    }
    const created = await runs.createRun({ ...run, id: run.runId, revision: 1 });
    if (created) assertStoredRecord(created, run.runId);
    return serviceRecord(created);
  }

  async function getRun(runId) {
    const stored = await runs.getRun(runId);
    if (!stored) return null;
    assertStoredRecord(stored, runId);
    return serviceRecord(stored);
  }

  async function updateRun(runId, updater) {
    if (typeof updater !== "function") throw new TypeError("创作流程运行更新需要同步回调。");
    const stored = await runs.getRun(runId);
    if (!stored) return null;
    assertStoredRecord(stored, runId);

    const current = structuredClone(serviceRecord(stored));
    const next = updater(current);
    if (next && typeof next.then === "function") {
      throw new TypeError("创作流程运行更新回调必须同步完成。");
    }
    if (next === undefined) return serviceRecord(stored);
    assertRecord(next, runId);

    const patch = { ...next };
    delete patch.id;
    delete patch.revision;
    const updated = await runs.updateRun(runId, stored.revision, patch);
    if (!updated) return null;
    assertStoredRecord(updated, runId);
    return serviceRecord(updated);
  }

  return Object.freeze({ createRun, getRun, updateRun });
}
