import { ensureObjectStore } from "./helpers.mjs";

export const v01CoreMigration = Object.freeze({
  version: 1,
  name: "core-workbench-stores",
  up(database) {
    ensureObjectStore(database, "batches", { keyPath: "batchId" }, [
      ["updatedAt", "updatedAt"], ["projectId", "projectId"]
    ]);
    ensureObjectStore(database, "batchItems", { keyPath: "key" }, [
      ["byBatchId", "batchId"], ["projectId", "projectId"], ["taskId", "taskId"]
    ]);
    ensureObjectStore(database, "commandJournal", { keyPath: "commandId" }, [
      ["byBatchId", "batchId"], ["stage", "stage"]
    ]);
    ensureObjectStore(database, "workflowTemplates", { keyPath: "templateId" });
    ensureObjectStore(database, "workflowTemplateRevisions", { keyPath: ["templateId", "revision"] }, [
      ["byTemplateId", "templateId"]
    ]);
    ensureObjectStore(database, "workflowRuns", { keyPath: "workflowId" });
    ensureObjectStore(database, "savedFavorites", { keyPath: "id" }, [
      ["sha256", "sha256"], ["updatedAt", "updatedAt"]
    ]);
    ensureObjectStore(database, "savedFavoriteBlobs", { keyPath: "id" });
    ensureObjectStore(database, "collections", { keyPath: "id" }, [
      ["sortOrder", "sortOrder"]
    ]);
    ensureObjectStore(database, "collectionFavorites", { keyPath: "key" }, [
      ["byFavoriteId", "favoriteId"], ["byCollectionId", "collectionId"]
    ]);
    ensureObjectStore(database, "resultTags", { keyPath: "key" }, [
      ["byProjectId", "projectId"], ["byResultId", "resultId"]
    ]);
    ensureObjectStore(database, "favoriteUses", { keyPath: "key" }, [
      ["byFavoriteId", "favoriteId"]
    ]);
    ensureObjectStore(database, "transferJournal", { keyPath: "transferId" }, [
      ["status", "status"], ["updatedAt", "updatedAt"]
    ]);
  }
});
