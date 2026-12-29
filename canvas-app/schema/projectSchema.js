/**
 * gpt-node-canvas v20（Dexie v2）与项目导出格式（format: "gpt-node-canvas", version: 1）校验与无损归一化。
 *
 * 原则：未知扩展字段全部原样保留，确保新旧画布引擎读写同一个 IndexedDB 库零数据丢失。
 */

export const CORE_DATABASE_NAME = "gpt-node-canvas";
export const CORE_DEXIE_VERSION = 2;
export const CORE_IDB_VERSION = 20;
export const CORE_STORES = Object.freeze(["projects", "assets", "runs", "libraryItems", "settings"]);
export const PROJECT_EXPORT_FORMAT = "gpt-node-canvas";
export const PROJECT_EXPORT_VERSION = 1;
export const KNOWN_NODE_KINDS = Object.freeze([
  "image", "text", "file", "task", "result", "text_result", "compare", "group"
]);

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function validateCanvasGraph(graph) {
  if (!isPlainObject(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError("画布图数据结构无效：必须包含 nodes 与 edges 数组。");
  }
  const seenNodeIds = new Set();
  for (let i = 0; i < graph.nodes.length; i += 1) {
    const node = graph.nodes[i];
    if (!isPlainObject(node) || typeof node.id !== "string" || !node.id.trim()) {
      throw new TypeError(`画布节点[${i}] 缺少有效 id。`);
    }
    if (typeof node.kind !== "string" || !node.kind.trim()) {
      throw new TypeError(`画布节点 ${node.id} 缺少有效 kind。`);
    }
    if (seenNodeIds.has(node.id)) {
      throw new TypeError(`画布节点 id 重复：${node.id}`);
    }
    seenNodeIds.add(node.id);
    if (node.position !== undefined) {
      if (!isPlainObject(node.position)
        || typeof node.position.x !== "number" || !Number.isFinite(node.position.x)
        || typeof node.position.y !== "number" || !Number.isFinite(node.position.y)) {
        throw new TypeError(`画布节点 ${node.id} 坐标 position 无效。`);
      }
    }
  }
  const seenEdgeIds = new Set();
  for (let i = 0; i < graph.edges.length; i += 1) {
    const edge = graph.edges[i];
    if (!isPlainObject(edge) || typeof edge.id !== "string" || !edge.id.trim()
      || typeof edge.source !== "string" || !edge.source.trim()
      || typeof edge.target !== "string" || !edge.target.trim()) {
      throw new TypeError(`画布连线[${i}] 缺少有效 id / source / target。`);
    }
    if (seenEdgeIds.has(edge.id)) {
      throw new TypeError(`画布连线 id 重复：${edge.id}`);
    }
    seenEdgeIds.add(edge.id);
  }
  return graph;
}

export function validateProjectRecord(project) {
  if (!isPlainObject(project) || typeof project.id !== "string" || !project.id.trim()) {
    throw new TypeError("画布项目记录缺少有效 id。");
  }
  if (typeof project.name !== "string") {
    throw new TypeError(`画布项目 ${project.id} 缺少有效名称。`);
  }
  validateCanvasGraph(project.graph);
  const now = Date.now();
  return {
    ...project,
    createdAt: Number.isFinite(Number(project.createdAt)) ? Number(project.createdAt) : now,
    updatedAt: Number.isFinite(Number(project.updatedAt)) ? Number(project.updatedAt) : now
  };
}

export function validateProjectExportBundle(raw) {
  if (!isPlainObject(raw) || raw.format !== PROJECT_EXPORT_FORMAT || raw.version !== PROJECT_EXPORT_VERSION) {
    throw new TypeError("项目导出文件格式无效（需为 gpt-node-canvas v1）。");
  }
  const project = validateProjectRecord(raw.project);
  const assets = isPlainObject(raw.assets) ? raw.assets : {};
  for (const [assetId, asset] of Object.entries(assets)) {
    if (!isPlainObject(asset) || typeof asset.base64 !== "string" || typeof asset.mimeType !== "string") {
      throw new TypeError(`项目导出资产 ${assetId} 缺少有效 base64 或 mimeType。`);
    }
  }
  return {
    format: PROJECT_EXPORT_FORMAT,
    version: PROJECT_EXPORT_VERSION,
    project,
    assets
  };
}

export function collectReferencedAssetIds(graph) {
  if (!graph || !Array.isArray(graph.nodes)) return [];
  const ids = new Set();
  for (const node of graph.nodes) {
    if (typeof node?.assetId === "string" && node.assetId) ids.add(node.assetId);
    if (typeof node?.beforeAssetId === "string" && node.beforeAssetId) ids.add(node.beforeAssetId);
    if (typeof node?.afterAssetId === "string" && node.afterAssetId) ids.add(node.afterAssetId);
  }
  return [...ids];
}
