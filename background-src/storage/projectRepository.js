
import { database } from "./database.js";

function newId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}
var ProjectRepository = class {
  constructor(database2) {
    this.database = database2;
  }
  async createProject(name) {
    const now = Date.now();
    const project = {
      id: newId("project"),
      name: name.trim() || "\u672A\u547D\u540D\u753B\u5E03",
      graph: { nodes: [], edges: [] },
      createdAt: now,
      updatedAt: now
    };
    await this.database.projects.add(project);
    return structuredClone(project);
  }
  async listProjects() {
    return this.database.projects.orderBy("updatedAt").reverse().toArray();
  }
  async loadProject(id) {
    return this.database.projects.get(id);
  }
  async saveProject(project) {
    await this.database.projects.put({ ...structuredClone(project), updatedAt: project.updatedAt });
  }
  async mutateProject(projectId, update) {
    return this.database.transaction("rw", this.database.projects, this.database.assets, async () => {
      const current = await this.database.projects.get(projectId);
      if (!current) throw new Error("\u627E\u4E0D\u5230\u753B\u5E03\u9879\u76EE");
      const updated = { ...await update(structuredClone(current)), updatedAt: Date.now() };
      await this.database.projects.put(structuredClone(updated));
      return structuredClone(updated);
    });
  }
  async renameProject(projectId, name) {
    return this.mutateProject(projectId, (project) => ({
      ...project,
      name: name.trim() || project.name
    }));
  }
  async deleteProject(projectId) {
    await this.database.transaction(
      "rw",
      this.database.projects,
      this.database.assets,
      this.database.runs,
      async () => {
        const project = await this.database.projects.get(projectId);
        if (!project) return;
        const assetIds = [...new Set(project.graph.nodes.flatMap((node) => node.kind === "image" || node.kind === "result" || node.kind === "file" ? [node.assetId] : []))];
        await this.database.projects.delete(projectId);
        await this.database.runs.where("projectId").equals(projectId).delete();
        await this.database.assets.bulkDelete(assetIds);
      }
    );
  }
  async saveAsset(blob) {
    const id = newId("asset");
    await this.database.assets.add({ id, blob, createdAt: Date.now() });
    return id;
  }
  async loadAsset(id) {
    return (await this.database.assets.get(id))?.blob;
  }
  async deleteLocalTask(projectId, taskId) {
    return this.database.transaction("rw", this.database.projects, this.database.runs, async () => {
      const project = await this.database.projects.get(projectId);
      if (!project) throw new Error("\u627E\u4E0D\u5230\u753B\u5E03\u9879\u76EE");
      const task = project.graph.nodes.find((node) => node.id === taskId);
      if (!task || task.kind !== "task") throw new Error("\u627E\u4E0D\u5230\u4EFB\u52A1\u8282\u70B9");
      project.graph = {
        nodes: project.graph.nodes.filter((node) => node.id !== taskId),
        edges: project.graph.edges.filter(
          (edge) => edge.source !== taskId && edge.target !== taskId
        )
      };
      project.updatedAt = Date.now();
      await this.database.projects.put(project);
      await this.database.runs.where("[projectId+taskId]").equals([projectId, taskId]).delete();
      return {
        conversationUrl: task.conversationUrl,
        onlineConversationDeleted: false
      };
    });
  }
};
var projectRepository = new ProjectRepository(database);


export { newId, ProjectRepository, projectRepository };
