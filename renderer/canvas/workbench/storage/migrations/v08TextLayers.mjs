import { ensureObjectStore } from "./helpers.mjs";

export const v08TextLayersMigration = Object.freeze({
  version: 8,
  name: "editable-text-layers",
  up(database) {
    ensureObjectStore(database, "textLayers", { keyPath: "layerId" }, [
      ["byProjectId", "projectId"], ["byTargetKey", "targetKey"], ["updatedAt", "updatedAt"]
    ]);
  }
});
