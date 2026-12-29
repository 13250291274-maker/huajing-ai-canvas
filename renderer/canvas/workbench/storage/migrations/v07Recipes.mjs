import { ensureObjectStore } from "./helpers.mjs";

export const v07RecipesMigration = Object.freeze({
  version: 7,
  name: "creation-recipes-and-batch-runs",
  up(database) {
    ensureObjectStore(database, "creationRecipes", { keyPath: "recipeId" }, [["updatedAt", "updatedAt"]]);
    ensureObjectStore(database, "recipeBatchRuns", { keyPath: "batchRunId" }, [
      ["updatedAt", "updatedAt"], ["recipeId", "recipeId"]
    ]);
    ensureObjectStore(database, "recipeBatchItems", { keyPath: "key" }, [
      ["byBatchRunId", "batchRunId"], ["byBatchStatus", ["batchRunId", "stage"]]
    ]);
  }
});
