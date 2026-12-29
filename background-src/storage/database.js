
import Dexie from "dexie";

var NodeCanvasDatabase = class extends Dexie {
  projects;
  assets;
  runs;
  libraryItems;
  settings;
  constructor(name = "gpt-node-canvas") {
    super(name);
    this.version(1).stores({
      projects: "id, updatedAt, name",
      assets: "id, createdAt",
      runs: "id, [projectId+taskId], startedAt"
    });
    this.version(2).stores({
      projects: "id, updatedAt, name",
      assets: "id, createdAt",
      runs: "id, [projectId+taskId], startedAt",
      libraryItems: "id, updatedAt, name, sourceKey",
      settings: "key"
    });
  }
};
var database = new NodeCanvasDatabase();


export { NodeCanvasDatabase, database };
