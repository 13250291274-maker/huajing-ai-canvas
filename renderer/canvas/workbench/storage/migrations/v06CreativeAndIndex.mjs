import { ensureObjectStore } from "./helpers.mjs";

export const v06CreativeAndIndexMigration = Object.freeze({
  version: 6,
  name: "creative-studio-and-local-indexes",
  up(database) {
    ensureObjectStore(database, "creativeProjects", { keyPath: "id" });
    ensureObjectStore(database, "creativeVersions", { keyPath: "id" });
    ensureObjectStore(database, "creativeAssets", { keyPath: "id" }, [["blobId", "blobId"]]);
    ensureObjectStore(database, "creativeAssetBlobs", { keyPath: "blobId" }, [["sha256", "sha256"]]);
    ensureObjectStore(database, "flowDefinitions", { keyPath: "id" });
    ensureObjectStore(database, "creativeRuns", { keyPath: "id" });
    ensureObjectStore(database, "creativeOperations", { keyPath: "id" });
    ensureObjectStore(database, "reviewDecisions", { keyPath: "id" });
    ensureObjectStore(database, "deliverySets", { keyPath: "id" });
    ensureObjectStore(database, "resultIndex", { keyPath: "resultId" }, [
      ["byProjectId", "projectId"], ["updatedAt", "updatedAt"]
    ]);
    ensureObjectStore(database, "thumbnailCache", { keyPath: "cacheKey" }, [
      ["sha256", "sha256"], ["lastUsedAt", "lastUsedAt"]
    ]);
  }
});
