import { ensureObjectStore, refinementJobTimestamp } from "./helpers.mjs";

export const v05RefinementMigration = Object.freeze({
  version: 5,
  name: "refinement-jobs-and-tiles",
  up(database, event) {
    const hadRefinementJobs = database.objectStoreNames.contains("refinementJobs");
    ensureObjectStore(database, "refinementJobs", { keyPath: "jobId" }, [["updatedAt", "updatedAt"]]);
    if (hadRefinementJobs) {
      const store = event?.target?.transaction?.objectStore("refinementJobs");
      if (store && !store.indexNames.contains("updatedAt")) {
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
      if (store && Number(event?.oldVersion || 0) < 5) {
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          if (typeof cursor.value?.updatedAt !== "number" || !Number.isFinite(cursor.value.updatedAt)) {
            cursor.update({ ...cursor.value, updatedAt: refinementJobTimestamp(cursor.value) });
          }
          cursor.continue();
        };
      }
    }
    ensureObjectStore(database, "refinementTiles", { keyPath: "key" }, [
      ["byJobId", "jobId"], ["byJobStatus", ["jobId", "status"]]
    ]);
    ensureObjectStore(database, "refinementAssets", { keyPath: "assetId" }, [
      ["byJobId", "jobId"], ["sha256", "sha256"], ["role", "role"]
    ]);
    ensureObjectStore(database, "compositionAttempts", { keyPath: "compositionId" }, [
      ["byJobId", "jobId"], ["status", "status"]
    ]);
  }
});
