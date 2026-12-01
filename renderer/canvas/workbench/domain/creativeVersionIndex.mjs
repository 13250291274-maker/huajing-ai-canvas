export async function listCreativeProjectVersionIndex({ projects, versionService, projectId } = {}) {
  if (typeof projects?.getProject !== "function" || typeof versionService?.listVersionTree !== "function") {
    throw new TypeError("创作版本查询服务无效。");
  }
  if (typeof projectId !== "string" || !projectId.trim()) throw new TypeError("项目编号不能为空。");
  const project = await projects.getProject(projectId);
  if (!project || project.id !== projectId) throw new Error("项目不存在。");

  const roots = await versionService.listVersionTree(projectId);
  if (!Array.isArray(roots)) throw new TypeError("版本树格式无效。");
  const versions = new Map();
  const pending = [...roots];
  while (pending.length) {
    const node = pending.pop();
    if (!node || !node.version || !Array.isArray(node.children)) throw new TypeError("版本树节点无效。");
    const version = node.version;
    if (typeof version.id !== "string" || !version.id.trim()) throw new TypeError("版本编号无效。");
    if (version.projectId !== projectId) throw new Error("版本不属于该项目。");
    if (versions.has(version.id)) throw new Error("版本树包含重复版本。");
    versions.set(version.id, version);
    for (const child of node.children) pending.push(child);
  }
  return versions;
}
