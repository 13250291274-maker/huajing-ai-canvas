import { readBlobFingerprint } from "../domain/assetCatalog.mjs";

const ACTIVE_PROJECT_KEY = "huajing.creative.activeProject.v1";

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}不能为空。`);
  return value.trim();
}

function flattenTree(nodes, output = []) {
  for (const entry of Array.isArray(nodes) ? nodes : []) {
    if (!entry?.version || typeof entry.version.id !== "string") continue;
    output.push(entry.version);
    flattenTree(entry.children, output);
  }
  return output;
}

function dependenciesValid({ creative, assetService, versionService, reviewService, deliveryService, canvasReader, setStudioData, onStatus, uuid, now }) {
  const required = [
    [creative?.projects, "listProjects"], [creative?.projects, "createProject"], [creative?.projects, "getProject"], [creative?.projects, "updateProject"],
    [creative?.assets, "listAssetsByProject"], [creative?.assets, "getAsset"],
    [creative?.reviewDecisions, "listDecisionsByProject"], [creative?.deliverySets, "listDeliverySetsByProject"],
    [assetService, "importAsset"], [assetService, "listAssets"], [assetService, "getAsset"], [assetService, "loadBlob"],
    [versionService, "createVersion"], [versionService, "listVersionTree"],
    [reviewService, "appendDecision"], [deliveryService, "freezeDeliverySet"]
  ];
  if (required.some(([target, method]) => typeof target?.[method] !== "function")
    || canvasReader && (typeof canvasReader.listProjects !== "function" || typeof canvasReader.queryProject !== "function")
    || typeof setStudioData !== "function" || typeof onStatus !== "function"
    || typeof uuid !== "function" || typeof now !== "function") {
    throw new TypeError("个人工作室的数据服务或界面回调不可用。");
  }
}

export function createCreativeStudioController({
  creative,
  assetService,
  versionService,
  reviewService,
  deliveryService,
  canvasReader = null,
  exportDelivery = null,
  storage = globalThis.localStorage,
  setStudioData,
  onStatus = () => {},
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now()
} = {}) {
  dependenciesValid({ creative, assetService, versionService, reviewService, deliveryService, canvasReader, setStudioData, onStatus, uuid, now });
  if (exportDelivery !== null && typeof exportDelivery !== "function") throw new TypeError("交付导出服务无效。");
  let activeProjectId = null;
  let comparisonPreviews = new Map();

  function savedProjectId() {
    try { return storage?.getItem?.(ACTIVE_PROJECT_KEY) || null; } catch { return null; }
  }

  function saveProjectId(projectId) {
    activeProjectId = projectId || null;
    try {
      if (activeProjectId) storage?.setItem?.(ACTIVE_PROJECT_KEY, activeProjectId);
      else storage?.removeItem?.(ACTIVE_PROJECT_KEY);
    } catch {}
  }

  async function refresh() {
    const creativeProjects = await creative.projects.listProjects();
    if (!Array.isArray(creativeProjects)) throw new TypeError("创作项目列表格式无效。");
    let sourceCanvasProjects = [];
    if (canvasReader) {
      const summaries = await canvasReader.listProjects();
      if (!Array.isArray(summaries) || summaries.some((entry) => typeof entry?.id !== "string" || !entry.id.trim())) {
        throw new TypeError("旧画布项目列表无效。");
      }
      sourceCanvasProjects = summaries.map(({ id, name, updatedAt }) => ({ id, name: typeof name === "string" ? name : id, updatedAt }));
    }
    const preferredId = activeProjectId || savedProjectId();
    let project = creativeProjects.find((entry) => entry.id === preferredId && entry.archived !== true);
    if (!project) project = creativeProjects.find((entry) => entry.archived !== true) || null;
    saveProjectId(project?.id || null);
    if (!project) {
      comparisonPreviews = new Map();
      setStudioData({ creativeProjects, sourceCanvasProjects, activeCreativeProjectId: null, creativeAssets: [], creativeVersions: [],
        creativeVersionTree: [], creativeReviewDecisions: [], creativeReviewBoard: [], creativeFlows: [], creativeFlowRuns: [],
        deliverySets: [], comparisonPreviews });
      return { creativeProjects, project: null };
    }

    const [creativeAssets, creativeVersionTree, creativeReviewDecisions, deliverySets, creativeReviewBoard, flowRecords, flowRuns] = await Promise.all([
      assetService.listAssets(project.id),
      versionService.listVersionTree(project.id),
      creative.reviewDecisions.listDecisionsByProject(project.id),
      creative.deliverySets.listDeliverySetsByProject(project.id),
      typeof reviewService.listBoard === "function" ? reviewService.listBoard({ projectId: project.id }) : Promise.resolve([]),
      typeof creative.flows?.listFlowsByProject === "function" ? creative.flows.listFlowsByProject(project.id) : Promise.resolve([]),
      typeof creative.runs?.listRunsByProject === "function" ? creative.runs.listRunsByProject(project.id) : Promise.resolve([])
    ]);
    if (!Array.isArray(flowRecords) || !Array.isArray(flowRuns)) throw new TypeError("工程流程或运行记录列表无效。");
    const creativeFlows = flowRecords.map((flow) => ({
      id: flow.id, projectId: flow.projectId, name: flow.name, updatedAt: flow.updatedAt
    }));
    const creativeFlowRuns = flowRuns.map((run) => ({
      runId: run.runId, flowId: run.flowId, status: run.status, updatedAt: run.updatedAt
    }));
    const creativeVersions = flattenTree(creativeVersionTree);
    let currentVersionPreview = null;
    if (typeof project.currentVersionId === "string") {
      const currentVersion = creativeVersions.find((entry) => entry.id === project.currentVersionId);
      if (currentVersion) {
        try { currentVersionPreview = await loadVerifiedVersionBlob(project.id, currentVersion); }
        catch { currentVersionPreview = null; }
      }
    }
    comparisonPreviews = new Map([...comparisonPreviews].filter(([versionId]) => creativeVersions.some((entry) => entry.id === versionId)));
    setStudioData({ creativeProjects, sourceCanvasProjects, activeCreativeProjectId: project.id, creativeAssets, creativeVersions, creativeVersionTree,
      creativeReviewDecisions, creativeReviewBoard, creativeFlows, creativeFlowRuns, deliverySets, comparisonPreviews, currentVersionPreview });
    return { creativeProjects, sourceCanvasProjects, project, creativeAssets, creativeVersions, creativeVersionTree,
      creativeReviewDecisions, creativeReviewBoard, creativeFlows, creativeFlowRuns, deliverySets };
  }

  async function loadVerifiedVersionBlob(projectId, version) {
    const asset = await assetService.getAsset(requiredText(version.assetId, "素材编号"));
    if (!asset || asset.id !== version.assetId || asset.projectId !== projectId
      || asset.sha256 !== version.assetSha256 || asset.size !== version.assetSize || asset.mimeType !== version.assetMimeType) {
      throw new Error("版本原图摘要与素材记录不一致。");
    }
    const blob = await assetService.loadBlob(asset.blobId);
    const fingerprint = await readBlobFingerprint(blob);
    if (fingerprint.sha256 !== version.assetSha256 || fingerprint.size !== version.assetSize
      || fingerprint.mimeType !== version.assetMimeType) throw new Error("版本原图校验失败。");
    return blob;
  }

  async function validateSourceCanvasIds(value, { allowMissing = false } = {}) {
    if (!Array.isArray(value)) throw new TypeError("旧画布关联必须是列表。");
    const ids = value.map((id) => requiredText(id, "旧画布编号"));
    if (new Set(ids).size !== ids.length) throw new TypeError("旧画布关联不能重复。");
    if (ids.length === 0) return [];
    if (!canvasReader) throw new Error("旧画布读取服务暂不可用。");
    for (const id of ids) {
      const project = await canvasReader.queryProject(id);
      if ((!project || project.id !== id) && !allowMissing) throw new Error(`找不到旧画布“${id}”；未保存关联。`);
    }
    return ids;
  }

  async function updateProject(project, patch) {
    const updatedAt = now();
    if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new TypeError("创作项目时间无效。");
    const updated = await creative.projects.updateProject(project.id, project.revision, { ...patch, updatedAt });
    if (!updated || updated.id !== project.id) throw new Error("创作项目更新回执无效。");
    return updated;
  }

  async function touchProject(projectId) {
    const project = await creative.projects.getProject(projectId);
    if (!project || project.archived === true) return;
    try { await updateProject(project, {}); } catch {}
  }

  function remapGraphIds(graph) {
    if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new TypeError("要复制的流程图格式无效。");
    const nodeMap = new Map(graph.nodes.map((node) => [node.nodeId, `flow-node-${requiredText(uuid(), "节点编号")}`]));
    const nodes = graph.nodes.map((node) => ({ ...structuredClone(node), nodeId: nodeMap.get(node.nodeId) }));
    const edges = graph.edges.map((edge) => ({
      ...structuredClone(edge),
      edgeId: `flow-edge-${requiredText(uuid(), "连线编号")}`,
      from: { ...edge.from, nodeId: nodeMap.get(edge.from?.nodeId) },
      to: { ...edge.to, nodeId: nodeMap.get(edge.to?.nodeId) }
    }));
    if (nodes.some((node) => !node.nodeId) || edges.some((edge) => !edge.from.nodeId || !edge.to.nodeId)) {
      throw new TypeError("要复制的流程图包含无效节点关系。");
    }
    return { nodes, edges, revision: 1 };
  }

  async function copyProjectSettings(sourceProjectId) {
    if (typeof creative.flows?.listFlowsByProject !== "function" || typeof creative.flows?.createFlow !== "function"
      || typeof creative.versions?.getVersion !== "function") throw new Error("流程复制服务暂不可用。");
    const source = await creative.projects.getProject(sourceProjectId);
    if (!source || source.archived === true) throw new Error("要复制的工程不存在或已归档。");
    const sourceFlows = await creative.flows.listFlowsByProject(source.id);
    if (!Array.isArray(sourceFlows)) throw new TypeError("工程流程列表无效。");
    const frozenReferences = new Map();
    for (const flow of sourceFlows) {
      if (!flow || flow.projectId !== source.id || !Array.isArray(flow.graph?.nodes)) throw new TypeError("工程流程记录无效。");
      for (const node of flow.graph.nodes) {
        if (node?.type !== "reference-input" || node.config?.sourceType !== "version") continue;
        const versionId = requiredText(node.config.sourceId, "参考版本编号");
        if (frozenReferences.has(versionId)) continue;
        const version = await creative.versions.getVersion(versionId);
        if (!version || version.projectId !== source.id) throw new Error(`流程引用的版本“${versionId}”不属于原工程。`);
        const blob = await loadVerifiedVersionBlob(source.id, version);
        frozenReferences.set(versionId, { version, asset: await assetService.getAsset(version.assetId), blob });
      }
    }

    const timestamp = now();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new TypeError("创作项目时间无效。");
    const newProjectId = `creative-project-${requiredText(uuid(), "创作项目编号")}`;
    let copiedProject = await creative.projects.createProject({
      id: newProjectId,
      name: `${source.name} 副本`.slice(0, 512),
      archived: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      sourceCanvasIds: await validateSourceCanvasIds(Array.isArray(source.sourceCanvasIds) ? source.sourceCanvasIds : [], { allowMissing: true }),
      copiedFromProjectId: source.id
    });
    if (!copiedProject || copiedProject.id !== newProjectId) throw new Error("复制工程未能创建。");
    try {
      const versionIds = new Map();
      for (const [versionId, sourceRecord] of frozenReferences) {
        const newAsset = await assetService.importAsset({
          projectId: copiedProject.id,
          blob: sourceRecord.blob,
          name: sourceRecord.asset?.name || sourceRecord.version.title || "流程参考图",
          origin: "project-copy"
        });
        const copiedVersion = await versionService.createVersion({
          projectId: copiedProject.id,
          assetId: newAsset.id,
          title: sourceRecord.version.title || sourceRecord.asset?.name || "参考版本副本",
          notes: sourceRecord.version.notes || "",
          recipeSnapshot: {
            schemaVersion: 1,
            kind: "project-copy",
            sourceProjectId: source.id,
            sourceVersionId: versionId,
            sourceRecipeSnapshot: sourceRecord.version.recipeSnapshot || {}
          }
        });
        versionIds.set(versionId, copiedVersion.id);
      }
      for (const flow of sourceFlows) {
        const graph = remapGraphIds(flow.graph);
        for (const node of graph.nodes) {
          if (node.type === "reference-input" && node.config?.sourceType === "version") {
            const copiedVersionId = versionIds.get(node.config.sourceId);
            if (!copiedVersionId) throw new Error("复制流程的参考版本没有对应的工作室副本。");
            const sourceVersion = frozenReferences.get(node.config.sourceId).version;
            node.config = { ...node.config, sourceId: copiedVersionId, sha256: sourceVersion.assetSha256 };
          }
        }
        const id = `flow-${requiredText(uuid(), "流程编号")}`;
        const copiedFlow = await creative.flows.createFlow({
          id,
          projectId: copiedProject.id,
          name: `${flow.name || "未命名流程"} 副本`.slice(0, 512),
          graph,
          createdAt: timestamp,
          updatedAt: timestamp,
          revision: 1
        });
        if (!copiedFlow || copiedFlow.id !== id || copiedFlow.projectId !== copiedProject.id) throw new Error("复制流程保存回执无效。");
      }
      saveProjectId(copiedProject.id);
      await refresh();
      onStatus("工程设置已复制；流程和参考素材使用新编号，运行记录不会复制或自动提交。");
      return copiedProject;
    } catch (error) {
      try { copiedProject = await updateProject(copiedProject, { archived: true, copyIncomplete: true }); } catch {}
      saveProjectId(null);
      await refresh();
      throw new Error(`工程复制未完成；不完整副本已归档保留。${error instanceof Error ? ` ${error.message}` : ""}`);
    }
  }

  async function selectProject(projectId) {
    const project = await creative.projects.getProject(requiredText(projectId, "创作项目编号"));
    if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
    saveProjectId(project.id);
    comparisonPreviews = new Map();
    return refresh();
  }

  async function compareVersions({ projectId, versionIds } = {}) {
    const project = await creative.projects.getProject(requiredText(projectId, "创作项目编号"));
    if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
    if (!Array.isArray(versionIds) || versionIds.length < 2 || versionIds.length > 4 || new Set(versionIds).size !== versionIds.length) {
      throw new RangeError("一次比较需要选择 2 到 4 个不同版本。");
    }
    const tree = await versionService.listVersionTree(project.id);
    const versions = flattenTree(tree);
    const byId = new Map(versions.map((entry) => [entry.id, entry]));
    const previews = new Map();
    for (const versionId of versionIds) {
      const version = byId.get(versionId);
      if (!version) throw new Error("比较版本不属于当前项目。");
      const asset = await assetService.getAsset(version.assetId);
      if (!asset || asset.projectId !== project.id || asset.sha256 !== version.assetSha256
        || asset.size !== version.assetSize || asset.mimeType !== version.assetMimeType) throw new Error("版本原图摘要与素材记录不一致。");
      const blob = await assetService.loadBlob(asset.blobId);
      const fingerprint = await readBlobFingerprint(blob);
      if (fingerprint.sha256 !== version.assetSha256 || fingerprint.size !== version.assetSize
        || fingerprint.mimeType !== version.assetMimeType) throw new Error("版本原图校验失败，未载入比较预览。");
      previews.set(versionId, blob);
    }
    saveProjectId(project.id);
    comparisonPreviews = previews;
    setStudioData({ activeCreativeProjectId: project.id, comparisonPreviews });
    return { status: "ready", versionIds: [...versionIds] };
  }

  async function requireProjectVersion(projectId, versionId) {
    const id = requiredText(versionId, "版本编号");
    const tree = await versionService.listVersionTree(projectId);
    if (!Array.isArray(tree)) throw new TypeError("版本树格式无效。");
    const version = flattenTree(tree).find((entry) => entry.id === id);
    if (!version || version.projectId !== projectId) throw new Error("版本不属于当前项目。");
    return version;
  }

  async function setCurrentVersion(project, versionId) {
    const version = await requireProjectVersion(project.id, versionId);
    const updatedAt = now();
    if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new TypeError("创作项目时间无效。");
    const updated = await creative.projects.updateProject(project.id, project.revision, {
      currentVersionId: version.id,
      updatedAt
    });
    if (!updated || updated.id !== project.id || updated.currentVersionId !== version.id) {
      throw new Error("当前版本保存回执无效。");
    }
    return { version, project: updated };
  }

  async function handleAction(action, payload = {}) {
    try {
      switch (action) {
        case "creative:create-project": {
          const name = requiredText(payload.name, "创作项目名称");
          const sourceCanvasIds = await validateSourceCanvasIds(payload.sourceCanvasIds || []);
          const id = `creative-project-${requiredText(uuid(), "创作项目编号")}`;
          const timestamp = now();
          if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new TypeError("创作项目时间无效。");
          const project = await creative.projects.createProject({ id, name, archived: false, sourceCanvasIds,
            createdAt: timestamp, updatedAt: timestamp });
          if (!project || project.id !== id) throw new Error("创作项目保存回执无效。");
          saveProjectId(id);
          await refresh();
          onStatus("创作项目已建立；可以导入图片素材。");
          return project;
        }
        case "creative:select-project": {
          const result = await selectProject(payload.projectId);
          onStatus(`已打开创作项目“${result.project.name}”。`);
          return result.project;
        }
        case "creative:update-source-canvases": {
          const project = await creative.projects.getProject(requiredText(payload.projectId || activeProjectId, "创作项目编号"));
          if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
          const sourceCanvasIds = await validateSourceCanvasIds(payload.sourceCanvasIds || []);
          const updated = await updateProject(project, { sourceCanvasIds });
          await refresh();
          onStatus("旧画布关联已保存；原画布内容没有改动。");
          return updated;
        }
        case "creative:archive-project": {
          const project = await creative.projects.getProject(requiredText(payload.projectId, "创作项目编号"));
          if (!project) throw new Error("创作项目不存在。");
          const updated = await updateProject(project, { archived: true });
          if (activeProjectId === project.id) saveProjectId(null);
          await refresh();
          onStatus("工程已归档；项目、素材、流程和旧画布关联都保留。");
          return updated;
        }
        case "creative:restore-project": {
          const project = await creative.projects.getProject(requiredText(payload.projectId, "创作项目编号"));
          if (!project) throw new Error("创作项目不存在。");
          const updated = await updateProject(project, { archived: false });
          saveProjectId(project.id);
          await refresh();
          onStatus("工程已恢复到项目列表。");
          return updated;
        }
        case "creative:copy-project-settings":
          return await copyProjectSettings(requiredText(payload.projectId, "创作项目编号"));
        case "creative:import-asset": {
          const projectId = requiredText(payload.projectId || activeProjectId, "创作项目编号");
          const asset = await assetService.importAsset({ projectId, blob: payload.blob, name: payload.name || "导入图片", origin: "import" });
          await touchProject(projectId);
          await refresh();
          onStatus("图片已导入并校验；相同内容会复用本地素材文件。");
          return asset;
        }
        case "creative:create-version": {
          const projectId = requiredText(payload.projectId || activeProjectId, "创作项目编号");
          const project = await creative.projects.getProject(projectId);
          if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
          const asset = await assetService.getAsset(requiredText(payload.assetId, "素材编号"));
          if (!asset || asset.projectId !== projectId) throw new Error("所选素材不属于当前项目。");
          const version = await versionService.createVersion({
            projectId,
            assetId: asset.id,
            parentVersionId: payload.parentVersionId || null,
            title: typeof payload.title === "string" ? payload.title.trim() : asset.name,
            recipeSnapshot: { schemaVersion: 1, kind: "creative-asset", assetId: asset.id, sha256: asset.sha256, size: asset.size, mimeType: asset.mimeType }
          });
          await setCurrentVersion(project, version.id);
          saveProjectId(project.id);
          await refresh();
          onStatus("正式版本已保存；原有版本不会被覆盖。");
          return version;
        }
        case "creative:branch-version": {
          const projectId = requiredText(payload.projectId || activeProjectId, "创作项目编号");
          const project = await creative.projects.getProject(projectId);
          if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
          const parent = await requireProjectVersion(project.id, payload.versionId);
          const asset = await assetService.getAsset(requiredText(parent.assetId, "素材编号"));
          if (!asset || asset.id !== parent.assetId || asset.projectId !== project.id
            || asset.sha256 !== parent.assetSha256 || asset.size !== parent.assetSize
            || asset.mimeType !== parent.assetMimeType) throw new Error("版本原图摘要与素材记录不一致。");
          const blob = await assetService.loadBlob(asset.blobId);
          const fingerprint = await readBlobFingerprint(blob);
          if (fingerprint.sha256 !== parent.assetSha256 || fingerprint.size !== parent.assetSize
            || fingerprint.mimeType !== parent.assetMimeType) throw new Error("版本原图校验失败，未创建分支。");
          const versionInput = {
            projectId: project.id,
            assetId: parent.assetId,
            parentVersionId: parent.id,
            title: typeof payload.title === "string" ? payload.title.trim() : (parent.title || asset.name),
            recipeSnapshot: parent.recipeSnapshot
          };
          if (payload.notes !== undefined) versionInput.notes = payload.notes;
          const version = await versionService.createVersion(versionInput);
          if (!version || version.projectId !== project.id || version.assetId !== parent.assetId
            || version.parentVersionId !== parent.id) throw new Error("分支版本保存回执无效。");
          await setCurrentVersion(project, version.id);
          saveProjectId(project.id);
          await refresh();
          onStatus("新分支已保存并设为当前版本；原有版本保持不变。");
          return version;
        }
        case "creative:set-current-version": {
          const projectId = requiredText(payload.projectId || activeProjectId, "创作项目编号");
          const project = await creative.projects.getProject(projectId);
          if (!project || project.archived === true) throw new Error("创作项目不存在或已归档。");
          const result = await setCurrentVersion(project, payload.versionId);
          saveProjectId(project.id);
          await refresh();
          onStatus("当前版本已切换。");
          return result.project;
        }
        case "creative:compare-versions":
          return compareVersions(payload);
        case "creative:save-review": {
          const decision = await reviewService.appendDecision({
            ...payload,
            note: payload.notes,
            tags: Array.isArray(payload.tags) ? [...payload.tags] : []
          });
          await touchProject(payload.projectId || activeProjectId);
          await refresh();
          onStatus("评审记录已追加保存。");
          return decision;
        }
        case "creative:save-board-record": {
          if (typeof reviewService.appendBoardRecord !== "function") throw new Error("选片看板服务暂不可用。");
          const record = await reviewService.appendBoardRecord({
            projectId: requiredText(payload.projectId || activeProjectId, "创作项目编号"),
            versionId: requiredText(payload.versionId, "版本编号"),
            status: payload.status,
            score: payload.score,
            tags: Array.isArray(payload.tags) ? [...payload.tags] : [],
            notes: payload.notes
          });
          await touchProject(payload.projectId || activeProjectId);
          await refresh();
          onStatus("选片状态已追加保存；之前的决定仍保留在历史中。");
          return record;
        }
        case "creative:create-delivery": {
          const projectId = requiredText(payload.projectId || activeProjectId, "创作项目编号");
          const delivery = await deliveryService.freezeDeliverySet({
            projectId,
            name: requiredText(payload.name, "交付名称"),
            deliveryNote: payload.name.trim(),
            versionIds: [...payload.versionIds],
            outputOrder: [...payload.versionIds],
            privacy: { includePrompts: payload.includePrompts === true }
          });
          await touchProject(projectId);
          await refresh();
          onStatus("交付清单已冻结；素材摘要和顺序已固定。");
          return delivery;
        }
        case "creative:export-delivery": {
          if (!exportDelivery) throw new Error("交付包导出通道暂不可用。");
          const result = await exportDelivery({ projectId: requiredText(payload.projectId, "创作项目编号"),
            deliveryId: requiredText(payload.deliveryId, "交付编号") }, { mode: payload.mode || "directory" });
          onStatus(result?.status === "completed" || result?.status === "completed-partial" ? "交付包已导出并由系统校验。" : "交付包导出未完成。");
          return result;
        }
        default:
          throw new RangeError("未知个人工作室操作。");
      }
    } catch (error) {
      onStatus(error instanceof Error ? error.message : "个人工作室操作未完成。");
      return { status: "rejected", error: error instanceof Error ? error.message : String(error) };
    }
  }

  return Object.freeze({ refresh, restore: refresh, handleAction, selectProject });
}
