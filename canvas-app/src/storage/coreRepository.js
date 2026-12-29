/**
 * 新画布内核核心数据仓储（P4 / 4.0.0-beta.2）。
 *
 * 关键特性：
 * 1. 直接基于 Dexie v2（IDB v20）读写同一 `gpt-node-canvas` 数据库，5 张表索引与旧内核 100% 兼容；
 * 2. 原生内置写锁（pauseWrites / resumeWrites / withWritePermit），在便携备份/数据迁移期间由仓储自身暂停写入，
 *    彻底退役 `coreWriteGate.js` 改写 `IDBDatabase.prototype.transaction` 的原型补丁做法。
 */

import Dexie from "dexie";
import {
  CORE_DATABASE_NAME,
  PROJECT_EXPORT_FORMAT,
  PROJECT_EXPORT_VERSION,
  collectReferencedAssetIds,
  validateProjectExportBundle,
  validateProjectRecord
} from "../../schema/projectSchema.js";

export class CoreCanvasDatabase extends Dexie {
  constructor(name = CORE_DATABASE_NAME) {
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
}

function makeId(prefix) {
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}

function bytesToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return globalThis.btoa(binary);
}

function base64ToBlob(base64, mimeType) {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType || "application/octet-stream" });
}

export function createCoreCanvasRepository({
  database = new CoreCanvasDatabase(),
  now = () => Date.now()
} = {}) {
  let writesPaused = false;
  let pauseReason = "";
  let activePermitToken = null;
  const inflightWrites = new Set();

  function assertWritable(permitToken = null) {
    if (!writesPaused) return;
    if (permitToken && permitToken === activePermitToken) return;
    const error = new Error(pauseReason || "便携备份或数据迁移进行中，核心画布库写入已暂停。");
    error.code = "E_CORE_WRITES_PAUSED";
    throw error;
  }

  async function runGuardedWrite(work, permitToken = null) {
    assertWritable(permitToken);
    const task = Promise.resolve().then(work);
    inflightWrites.add(task);
    try {
      return await task;
    } finally {
      inflightWrites.delete(task);
    }
  }

  async function pauseWrites(reason = "数据迁移进行中，画布写入已暂停。") {
    writesPaused = true;
    pauseReason = reason;
    await Promise.allSettled([...inflightWrites]);
    return getWriteGateStatus();
  }

  function resumeWrites() {
    writesPaused = false;
    pauseReason = "";
    activePermitToken = null;
    return getWriteGateStatus();
  }

  async function withWritePermit(work) {
    const token = Symbol("portable-write-permit");
    const prev = activePermitToken;
    activePermitToken = token;
    try {
      return await work(token);
    } finally {
      activePermitToken = prev;
    }
  }

  function getWriteGateStatus() {
    return {
      locked: writesPaused,
      error: pauseReason,
      nativeRepositoryGate: true,
      prototypePatched: false
    };
  }

  async function listProjects() {
    return database.projects.orderBy("updatedAt").reverse().toArray();
  }

  async function loadProject(projectId) {
    return database.projects.get(projectId);
  }

  async function createProject(name = "未命名画布", { permitToken = null } = {}) {
    return runGuardedWrite(async () => {
      const ts = now();
      const project = validateProjectRecord({
        id: makeId("project"),
        name: String(name || "").trim() || "未命名画布",
        graph: { nodes: [], edges: [] },
        createdAt: ts,
        updatedAt: ts
      });
      await database.projects.add(project);
      return structuredClone(project);
    }, permitToken);
  }

  async function saveProject(project, { permitToken = null } = {}) {
    return runGuardedWrite(async () => {
      const validated = validateProjectRecord({
        ...structuredClone(project),
        updatedAt: Number.isFinite(Number(project?.updatedAt)) ? Number(project.updatedAt) : now()
      });
      await database.projects.put(validated);
      return structuredClone(validated);
    }, permitToken);
  }

  async function mutateProject(projectId, updater, { permitToken = null } = {}) {
    return runGuardedWrite(() => database.transaction("rw", database.projects, database.assets, async () => {
      const current = await database.projects.get(projectId);
      if (!current) throw new Error(`找不到画布项目：${projectId}`);
      const next = await updater(structuredClone(current));
      const validated = validateProjectRecord({ ...next, id: projectId, updatedAt: now() });
      await database.projects.put(structuredClone(validated));
      return structuredClone(validated);
    }), permitToken);
  }

  async function deleteProject(projectId, { permitToken = null } = {}) {
    return runGuardedWrite(() => database.transaction("rw", database.projects, database.assets, database.runs, async () => {
      const project = await database.projects.get(projectId);
      if (!project) return false;
      const assetIds = collectReferencedAssetIds(project.graph);
      await database.projects.delete(projectId);
      await database.runs.where("projectId").equals(projectId).delete();
      if (assetIds.length > 0) await database.assets.bulkDelete(assetIds);
      return true;
    }), permitToken);
  }

  async function saveAsset(blob, { id = makeId("asset"), permitToken = null } = {}) {
    return runGuardedWrite(async () => {
      await database.assets.put({ id, blob, createdAt: now() });
      return id;
    }, permitToken);
  }

  async function loadAsset(assetId) {
    return (await database.assets.get(assetId))?.blob ?? null;
  }

  async function getSetting(key) {
    const row = await database.settings.get(key);
    return row ? row.value : undefined;
  }

  async function setSetting(key, value, { permitToken = null } = {}) {
    return runGuardedWrite(async () => {
      await database.settings.put({ key, value });
    }, permitToken);
  }

  async function exportProjectJson(projectId) {
    const project = await loadProject(projectId);
    if (!project) throw new Error(`找不到画布项目：${projectId}`);
    const assetIds = collectReferencedAssetIds(project.graph);
    const assets = {};
    for (const assetId of assetIds) {
      const blob = await loadAsset(assetId);
      if (!blob) continue;
      const buffer = await blob.arrayBuffer();
      assets[assetId] = {
        mimeType: blob.type || "application/octet-stream",
        base64: bytesToBase64(buffer)
      };
    }
    return {
      format: PROJECT_EXPORT_FORMAT,
      version: PROJECT_EXPORT_VERSION,
      project: structuredClone(project),
      assets
    };
  }

  async function importProjectJson(rawBundle, { newProjectId = null, permitToken = null } = {}) {
    const bundle = validateProjectExportBundle(rawBundle);
    return runGuardedWrite(async () => {
      for (const [assetId, entry] of Object.entries(bundle.assets)) {
        const blob = base64ToBlob(entry.base64, entry.mimeType);
        await database.assets.put({ id: assetId, blob, createdAt: now() });
      }
      const imported = validateProjectRecord({
        ...structuredClone(bundle.project),
        id: newProjectId || bundle.project.id,
        updatedAt: now()
      });
      await database.projects.put(imported);
      return structuredClone(imported);
    }, permitToken);
  }

  async function close() {
    database.close();
  }

  return Object.freeze({
    database,
    pauseWrites,
    resumeWrites,
    withWritePermit,
    getWriteGateStatus,
    listProjects,
    loadProject,
    createProject,
    saveProject,
    mutateProject,
    deleteProject,
    saveAsset,
    loadAsset,
    getSetting,
    setSetting,
    exportProjectJson,
    importProjectJson,
    close
  });
}
