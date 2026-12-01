const CONFIG_KEY = "jsbAutoBackupConfig";
const RUNS_KEY = "jsbAutoBackupRuns";
const CHUNK_BYTES = 1024 * 1024;

function defaultConfig() {
  return {
    enabled: false,
    targetDir: "",
    intervalHours: 12,
    keepN: 5
  };
}

export function createAutoBackupService({
  storage,
  bridge,
  workbenchDb,
  getQueueSnapshot,
  digestBlob,
  now = () => Date.now()
} = {}) {
  if (!storage || !bridge || !workbenchDb) throw new TypeError("自动冷备服务依赖无效。");
  let runningPromise = null;

  function readConfig() {
    try {
      const raw = storage.getItem(CONFIG_KEY);
      if (!raw) return defaultConfig();
      const parsed = JSON.parse(raw);
      return {
        enabled: Boolean(parsed?.enabled),
        targetDir: typeof parsed?.targetDir === "string" ? parsed.targetDir : "",
        intervalHours: Number.isSafeInteger(parsed?.intervalHours) ? Math.max(1, Math.min(168, parsed.intervalHours)) : 12,
        keepN: Number.isSafeInteger(parsed?.keepN) ? Math.max(1, Math.min(30, parsed.keepN)) : 5
      };
    } catch {
      return defaultConfig();
    }
  }

  function saveConfig(patch) {
    const next = { ...readConfig(), ...(patch || {}) };
    next.keepN = Math.max(1, Math.min(30, Number.parseInt(next.keepN, 10) || 5));
    next.intervalHours = Math.max(1, Math.min(168, Number.parseInt(next.intervalHours, 10) || 12));
    storage.setItem(CONFIG_KEY, JSON.stringify(next));
    return next;
  }

  function listRuns() {
    try {
      const raw = storage.getItem(RUNS_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function appendRun(entry) {
    const next = [entry, ...listRuns()].slice(0, 30);
    storage.setItem(RUNS_KEY, JSON.stringify(next));
    return next;
  }

  async function selectTargetDirectory() {
    const res = await bridge.selectAutoBackupDirectory();
    if (!res?.canceled && res?.directory) {
      saveConfig({ targetDir: res.directory });
    }
    return res;
  }

  async function isIdleForAutoBackup() {
    if (typeof getQueueSnapshot === "function") {
      const resp = await getQueueSnapshot();
      const snap = resp?.snapshot || resp;
      if ((snap?.waiting?.length || 0) > 0 || (snap?.running?.length || 0) > 0) return false;
    }
    if (typeof workbenchDb.getActivePortableTransfer === "function") {
      const active = await workbenchDb.getActivePortableTransfer().catch(() => null);
      if (active && ["in_progress", "blocked"].includes(active.status)) return false;
    }
    return true;
  }

  async function runIncrementalBackup({ force = false } = {}) {
    if (runningPromise) return runningPromise;
    const config = readConfig();
    if (!config.targetDir) throw new Error("请先选择外部冷备份目录。");
    if (!force && !(await isIdleForAutoBackup())) {
      return { status: "deferred", reason: "busy" };
    }

    runningPromise = (async () => {
      const startedAt = now();
      const inventory = await workbenchDb.listCleanupInventory();
      const objectBlobs = [];
      for (const fav of inventory.savedFavorites || []) {
        if (!fav?.id) continue;
        const blob = await workbenchDb.loadFavoriteBlob?.(fav.id).catch(() => null);
        if (blob instanceof Blob && blob.size > 0 && fav.sha256) {
          objectBlobs.push({ sha256: fav.sha256, size: blob.size, blob, kind: "favorite", id: fav.id });
        }
      }
      for (const ref of inventory.refinementAssets || []) {
        if (!ref?.assetId || !ref.sha256) continue;
        const blob = await workbenchDb.loadRefinementAssetBlob?.(ref.assetId).catch(() => null);
        if (blob instanceof Blob && blob.size > 0) {
          objectBlobs.push({ sha256: ref.sha256, size: blob.size, blob, kind: "refinement", id: ref.assetId });
        }
      }

      const uniqueBySha = new Map();
      for (const item of objectBlobs) {
        if (!uniqueBySha.has(item.sha256)) uniqueBySha.set(item.sha256, item);
      }
      const digests = [...uniqueBySha.values()].map((item) => ({ sha256: item.sha256, size: item.size }));
      const check = await bridge.checkAutoBackupObjects({ targetDir: config.targetDir, digests });
      const missingSet = new Set(check?.missingSha256 || []);

      const started = await bridge.beginAutoBackup({
        targetDir: config.targetDir,
        keepN: config.keepN
      });
      const jobId = started.jobId;
      let uploadedCount = 0;
      try {
        for (const sha of missingSet) {
          const item = uniqueBySha.get(sha);
          if (!item) continue;
          const actualSha = typeof digestBlob === "function" ? await digestBlob(item.blob) : item.sha256;
          if (actualSha !== sha) continue;
          let offset = 0;
          while (offset < item.blob.size) {
            const chunk = new Uint8Array(await item.blob.slice(offset, Math.min(item.blob.size, offset + CHUNK_BYTES)).arrayBuffer());
            await bridge.writeAutoBackupObjectChunk({ jobId, sha256: sha, offset, totalBytes: item.blob.size, bytes: Array.from(chunk) });
            offset += chunk.length;
          }
          await bridge.finishAutoBackupObject({ jobId, sha256: sha });
          uploadedCount += 1;
        }
        await bridge.writeAutoBackupSnapshotJson({
          jobId,
          name: "inventory.json",
          content: JSON.stringify({
            savedFavorites: inventory.savedFavorites || [],
            refinementJobs: inventory.refinementJobs || [],
            deliverySets: inventory.deliverySets || []
          })
        });
        const finished = await bridge.finishAutoBackup({
          jobId,
          manifest: {
            createdAt: new Date(startedAt).toISOString(),
            objectRefs: digests,
            summary: { totalObjects: digests.length, uploadedObjects: uploadedCount, skippedObjects: digests.length - uploadedCount }
          }
        });
        const runRecord = {
          snapshotId: finished.snapshotId,
          status: "completed",
          createdAt: startedAt,
          totalObjects: digests.length,
          uploadedObjects: uploadedCount,
          skippedObjects: digests.length - uploadedCount,
          gcDeletedObjects: finished.gcDeletedObjects || 0
        };
        appendRun(runRecord);
        return runRecord;
      } catch (error) {
        await bridge.cancelAutoBackup({ jobId }).catch(() => {});
        const failedRecord = {
          snapshotId: started.snapshotId,
          status: "failed",
          createdAt: startedAt,
          error: error instanceof Error ? error.message : String(error)
        };
        appendRun(failedRecord);
        throw error;
      }
    })();

    try {
      return await runningPromise;
    } finally {
      runningPromise = null;
    }
  }

  async function listSnapshots() {
    const config = readConfig();
    if (!config.targetDir) return { snapshots: [] };
    return bridge.listAutoBackupSnapshots({ targetDir: config.targetDir });
  }

  return Object.freeze({
    readConfig,
    saveConfig,
    listRuns,
    selectTargetDirectory,
    runIncrementalBackup,
    listSnapshots
  });
}
