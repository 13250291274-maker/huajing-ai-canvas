import { bytesEqual, readBlobFingerprint } from "../domain/assetCatalog.mjs";
import { createBatchPlan } from "../domain/batchPlanner.mjs";

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}无效。`);
  return value;
}

function imageBlob(blob) {
  return typeof Blob !== "undefined" && blob instanceof Blob && blob.size > 0
    && typeof blob.type === "string" && /^image\//i.test(blob.type);
}

function flattenImages(value, output = []) {
  if (Array.isArray(value)) {
    for (const entry of value) flattenImages(entry, output);
  } else if (value && typeof value === "object") {
    output.push(value);
  }
  return output;
}

function normalizeParameters(values) {
  if (!Array.isArray(values)) throw new TypeError("流程参数列表无效。");
  return values.map((entry) => {
    const parameters = entry?.parameters ?? entry;
    if (typeof parameters?.name !== "string" || !parameters.name.trim() || !Array.isArray(parameters.values)) {
      throw new TypeError("流程参数内容无效。");
    }
    return { name: parameters.name, values: [...parameters.values] };
  });
}

function normalizeFingerprint(fingerprint, blob) {
  if (!imageBlob(blob) || fingerprint.size !== blob.size || fingerprint.mimeType !== blob.type
    || typeof fingerprint.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(fingerprint.sha256)) {
    throw new Error("图片内容与保存摘要不一致。");
  }
  return { sha256: fingerprint.sha256.toLowerCase(), size: fingerprint.size, mimeType: fingerprint.mimeType };
}

function assertMetadataMatches(metadata, fingerprint, label) {
  if (!metadata || metadata.sha256?.toLowerCase() !== fingerprint.sha256
    || metadata.size !== fingerprint.size || metadata.mimeType !== fingerprint.mimeType) {
    throw new Error(`${label}摘要与原图不一致。`);
  }
}

function assertPresentMetadataMatches(metadata, fingerprint, label) {
  if (!metadata || (metadata.sha256 !== undefined && metadata.sha256?.toLowerCase() !== fingerprint.sha256)
    || (metadata.size !== undefined && metadata.size !== fingerprint.size)
    || (metadata.mimeType !== undefined && metadata.mimeType !== fingerprint.mimeType)) {
    throw new Error(`${label}摘要与原图不一致。`);
  }
}

function versionFingerprint(version) {
  return { sha256: version?.assetSha256, size: version?.assetSize, mimeType: version?.assetMimeType };
}

export function createCreativeFlowAdapters({
  creative,
  assetService,
  versionService,
  collectionStore,
  batchCreateService,
  workflowCoordinator,
  canvasReader,
  refinementCoordinator,
  workbenchDb,
  deliveryService,
  getImageDimensions,
  uuid = () => globalThis.crypto?.randomUUID?.(),
  now = () => Date.now()
} = {}) {
  if (typeof creative?.projects?.getProject !== "function"
    || typeof creative?.versions?.getVersion !== "function"
    || typeof creative?.versions?.listVersionsByProject !== "function"
    || typeof assetService?.getAsset !== "function" || typeof assetService?.loadBlob !== "function"
    || typeof assetService?.importAsset !== "function" || typeof versionService?.createVersion !== "function"
    || typeof collectionStore?.findFavoritesByHash !== "function" || typeof collectionStore?.getFavorite !== "function"
    || typeof collectionStore?.loadFavoriteBlob !== "function" || typeof collectionStore?.createFavorite !== "function"
    || typeof batchCreateService?.createBatch !== "function" || typeof workflowCoordinator?.startBatch !== "function"
    || typeof workflowCoordinator?.workflowRunService?.getRun !== "function"
    || typeof canvasReader?.queryProject !== "function" || typeof canvasReader?.loadAsset !== "function"
    || typeof refinementCoordinator?.createJob !== "function" || typeof refinementCoordinator?.resume !== "function"
    || typeof workbenchDb?.getRefinementJob !== "function" || typeof workbenchDb?.listCompositionAttempts !== "function"
    || typeof workbenchDb?.loadRefinementAssetBlob !== "function"
    || typeof deliveryService?.freezeDeliverySet !== "function" || typeof getImageDimensions !== "function"
    || typeof uuid !== "function" || typeof now !== "function") {
    throw new TypeError("创作流程适配服务尚未准备好。");
  }

  async function verifiedAssetForVersion(projectId, versionId, expectedSha256) {
    const version = await creative.versions.getVersion(requiredText(versionId, "创作版本编号"));
    if (!version || version.projectId !== projectId) throw new Error("参考版本不存在或不属于当前项目。");
    const asset = await assetService.getAsset(version.assetId);
    if (!asset || asset.projectId !== projectId) throw new Error("参考版本的创作素材不存在。");
    assertPresentMetadataMatches(asset, versionFingerprint(version), "创作版本");
    if (expectedSha256 && expectedSha256.toLowerCase() !== version.assetSha256.toLowerCase()) {
      throw new Error("参考版本与流程图中的摘要不一致。");
    }
    const blob = await assetService.loadBlob(asset.blobId);
    const fingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
    assertMetadataMatches(fingerprint, versionFingerprint(version), "创作版本");
    return { blob, fingerprint, name: asset.name || version.title || "参考图" };
  }

  async function verifiedAssetForFavorite(favoriteId, expectedSha256) {
    const favorite = await collectionStore.getFavorite(requiredText(favoriteId, "收藏素材编号"));
    if (!favorite || favorite.id !== favoriteId || favorite.type !== "image") throw new Error("收藏参考图不存在。");
    const blob = await collectionStore.loadFavoriteBlob(favorite.id);
    const fingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
    assertMetadataMatches(favorite, fingerprint, "收藏素材");
    if (expectedSha256 && expectedSha256.toLowerCase() !== fingerprint.sha256) throw new Error("收藏参考图摘要不匹配。");
    return { favorite, blob, fingerprint, name: favorite.name || "收藏参考图" };
  }

  async function favoriteInputForReference(projectId, reference) {
    const image = reference?.image ?? (reference?.versionId
      ? { sourceType: "version", sourceId: reference.versionId, sha256: reference.sha256 }
      : reference);
    if (!image || !["version", "favorite"].includes(image.sourceType)) throw new TypeError("流程参考图来源无效。");
    const source = image.sourceType === "version"
      ? await verifiedAssetForVersion(projectId, image.sourceId, image.sha256)
      : await verifiedAssetForFavorite(image.sourceId, image.sha256);
    const fingerprint = source.fingerprint;
    const candidates = await collectionStore.findFavoritesByHash(fingerprint.sha256);
    if (!Array.isArray(candidates)) throw new TypeError("收藏参考图索引无效。");
    for (const candidate of candidates) {
      if (candidate.sha256 !== fingerprint.sha256 || candidate.size !== fingerprint.size
        || candidate.mimeType !== fingerprint.mimeType) continue;
      const blob = await collectionStore.loadFavoriteBlob(candidate.id);
      if (!imageBlob(blob)) continue;
      const candidateFingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
      if (candidateFingerprint.sha256 === fingerprint.sha256 && candidateFingerprint.size === fingerprint.size
        && candidateFingerprint.mimeType === fingerprint.mimeType && bytesEqual(candidateFingerprint.bytes, fingerprint.bytes)) {
        return { favoriteId: candidate.id, sha256: fingerprint.sha256, name: candidate.name || source.name };
      }
    }

    const favoriteId = `favorite-creative-${fingerprint.sha256.slice(0, 32)}`;
    const existing = await collectionStore.getFavorite(favoriteId);
    if (existing) {
      const blob = await collectionStore.loadFavoriteBlob(favoriteId);
      const existingFingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
      if (existingFingerprint.sha256 !== fingerprint.sha256 || existingFingerprint.size !== fingerprint.size
        || existingFingerprint.mimeType !== fingerprint.mimeType || !bytesEqual(existingFingerprint.bytes, fingerprint.bytes)) {
        throw new Error("流程自动收藏编号已被不同内容占用。");
      }
      return { favoriteId, sha256: fingerprint.sha256, name: existing.name || source.name };
    }
    const timestamp = now();
    const favorite = {
      id: favoriteId,
      assetId: favoriteId,
      name: source.name,
      type: "image",
      mimeType: fingerprint.mimeType,
      size: fingerprint.size,
      sha256: fingerprint.sha256,
      sourceRefs: [{ kind: image.sourceType, id: image.sourceId, projectId }],
      tags: [],
      savedAt: timestamp,
      updatedAt: timestamp
    };
    const saved = await collectionStore.createFavorite(favorite, new Blob([source.blob], { type: source.blob.type }));
    if (!saved || saved.id !== favoriteId) throw new Error("流程参考图未能安全保存到素材库。");
    return { favoriteId, sha256: fingerprint.sha256, name: saved.name || source.name };
  }

  async function generation({ runId, operationKey, flow, node, inputs }) {
    const project = await creative.projects.getProject(flow.projectId);
    if (!project || project.archived === true) throw new Error("当前个人创作项目不存在或已归档。");
    const references = flattenImages(inputs?.references);
    if (references.length === 0) throw new Error("生图节点至少需要一张已校验的参考图。");
    const favoriteInputs = [];
    for (const reference of references) favoriteInputs.push(await favoriteInputForReference(flow.projectId, reference));
    const uniqueFavoriteInputs = [...new Map(favoriteInputs.map((entry) => [entry.favoriteId, entry])).values()];
    const parameters = normalizeParameters(inputs?.parameters || []);
    if (node.config.aspectRatio !== "auto" && !parameters.some(({ name }) => name === "比例")) {
      parameters.push({ name: "比例", values: [node.config.aspectRatio] });
    }
    const referenceSets = node.config.inputMode === "per-image"
      ? uniqueFavoriteInputs.map(({ favoriteId }) => [favoriteId])
      : [uniqueFavoriteInputs.map(({ favoriteId }) => favoriteId)];
    const plans = referenceSets.map((referenceAssetIds) => createBatchPlan({
      promptTemplate: node.config.promptTemplate,
      variables: parameters,
      mode: node.config.mode,
      repeatCount: node.config.repeatCount,
      referenceAssetIds: referenceAssetIds.map((id) => `favorite:${id}`),
      availableReferenceAssetIds: referenceAssetIds.map((id) => `favorite:${id}`),
      maxItems: node.config.maxItems
    }));
    const errors = plans.flatMap((plan) => plan.errors);
    const items = plans.flatMap((plan) => plan.items);
    if (errors.length || items.length > node.config.maxItems) throw new RangeError(errors[0]?.message || "生图项数超过此节点上限。");
    const plan = { ...plans[0], valid: true, plannedCount: items.length, items: items.map((item, index) => ({
      ...item,
      ordinal: index + 1,
      transparentBackground: node.config.transparentBackground === true
    })) };
    const batch = await batchCreateService.createBatch({
      plan,
      projectName: `${flow.name} · ${node.nodeId}`.slice(0, 100),
      favoriteInputs: uniqueFavoriteInputs,
      operationKey
    });
    if (batch?.status === "creation-unknown") return {
      status: "submission-unknown",
      operation: { kind: "generation", operationKey },
      error: "画布创建状态待核实；系统不会重复提交。"
    };
    if (batch?.status !== "created" || typeof batch.batchId !== "string" || !batch.batchId) {
      return { status: "failed", error: batch?.error || "生图任务未能创建。", safeToRetry: batch?.status === "rejected" };
    }
    try {
      const started = await workflowCoordinator.startBatch(batch.batchId);
      const workflowId = started?.workflow?.workflowId;
      if (started?.status !== "started" || typeof workflowId !== "string" || !workflowId) {
        return {
          status: "submission-unknown",
          operation: { kind: "generation", batchId: batch.batchId, projectId: batch.projectId, operationKey },
          error: "画布已创建，但任务启动状态待核实。"
        };
      }
      return { status: "waiting-output", operation: { kind: "generation", batchId: batch.batchId, workflowId, projectId: batch.projectId } };
    } catch {
      return {
        status: "submission-unknown",
        operation: { kind: "generation", batchId: batch.batchId, projectId: batch.projectId, operationKey },
        error: "画布已创建，但任务启动状态待核实。"
      };
    }
  }

  async function resolveGeneration(operation) {
    let resolvedOperation = operation;
    if (typeof resolvedOperation.workflowId !== "string" || !resolvedOperation.workflowId) {
      let batch = null;
      try {
        if (typeof resolvedOperation.batchId === "string" && resolvedOperation.batchId) {
          batch = { status: "created", batchId: resolvedOperation.batchId, projectId: resolvedOperation.projectId };
        } else if (typeof resolvedOperation.operationKey === "string"
          && typeof batchCreateService.recoverCreateByOperationKey === "function") {
          batch = await batchCreateService.recoverCreateByOperationKey(resolvedOperation.operationKey);
        }
      } catch {
        return { status: "submission-unknown", error: "原画布创建状态仍待核实；不会创建新批次。" };
      }
      if (batch?.status !== "created" || typeof batch.batchId !== "string" || !batch.batchId
        || typeof batch.projectId !== "string" || !batch.projectId) {
        return { status: "submission-unknown", error: "原画布创建状态仍待核实；不会创建新批次。" };
      }
      let started;
      try { started = await workflowCoordinator.startBatch(batch.batchId); } catch { started = null; }
      const workflowId = started?.workflow?.workflowId;
      if (started?.status !== "started" || typeof workflowId !== "string" || !workflowId) {
        return { status: "submission-unknown", error: "已找到原画布，但任务启动状态仍待核实。" };
      }
      resolvedOperation = { kind: "generation", batchId: batch.batchId, workflowId, projectId: batch.projectId };
    }
    let workflow;
    try { workflow = await workflowCoordinator.workflowRunService.getRun(resolvedOperation.workflowId); } catch { workflow = null; }
    if (!workflow) return { status: "waiting-output", operation: resolvedOperation };
    if (workflow.status === "submission-unknown" || workflow.items?.some((item) => item.stage1State === "submission-unknown")) {
      return { status: "submission-unknown", error: "原画布任务状态待核实；请先核对任务页。" };
    }
    if (workflow.status === "failed" || workflow.items?.some((item) => item.stage1State === "failed")) {
      return { status: "failed", error: "生图任务失败。" };
    }
    if (workflow.status !== "completed") return { status: "waiting-output", operation: resolvedOperation };
    const projectId = resolvedOperation.projectId || workflow.upstreamProjectId;
    let project;
    try { project = await canvasReader.queryProject(projectId); } catch { project = null; }
    if (!project || project.id !== projectId) return { status: "waiting-output", operation: resolvedOperation };
    const nodes = Array.isArray(project.graph?.nodes) ? project.graph.nodes : [];
    const candidates = [];
    for (const item of workflow.items || []) {
      const taskId = item.taskId;
      const runId = item.downstream?.sourceRunId || item.stage1RunId;
      const assetIds = item.downstream?.sourceAssetIds;
      if (typeof taskId !== "string" || typeof runId !== "string" || !Array.isArray(assetIds)) continue;
      for (const assetId of assetIds) {
        const node = nodes.find((entry) => entry?.kind === "result" && entry.taskId === taskId
          && entry.runId === runId && entry.assetId === assetId);
        if (!node) continue;
        let blob;
        try { blob = await canvasReader.loadAsset(assetId); } catch { blob = null; }
        if (!imageBlob(blob)) continue;
        const fingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
        candidates.push({
          id: assetId,
          assetId,
          projectId,
          taskId,
          runId,
          title: typeof node.title === "string" && node.title.trim() ? node.title : `候选 ${candidates.length + 1}`,
          ...fingerprint
        });
      }
    }
    return candidates.length > 0
      ? { status: "completed", output: { candidates } }
      : { status: "waiting-output", operation: resolvedOperation };
  }

  async function manualSelection({ flow, inputs, selection }) {
    const candidateList = flattenImages(inputs?.candidates);
    const byId = new Map();
    for (const candidate of candidateList) {
      const id = requiredText(candidate.id, "候选编号");
      if (byId.has(id)) throw new Error("候选编号重复，无法安全选择。");
      byId.set(id, candidate);
    }
    if (!Array.isArray(selection) || selection.length === 0 || new Set(selection).size !== selection.length) {
      throw new TypeError("请选择至少一个不同的生图候选。");
    }
    const versions = await creative.versions.listVersionsByProject(flow.projectId);
    if (!Array.isArray(versions)) throw new TypeError("创作版本列表无效。");
    const selected = [];
    for (const candidateId of selection) {
      const candidate = byId.get(candidateId);
      if (!candidate || candidate.projectId === undefined || candidate.projectId === null
        || typeof candidate.assetId !== "string" || typeof candidate.taskId !== "string") {
        throw new Error("所选候选已失效或缺少来源信息。");
      }
      let version = versions.find((entry) => entry.recipeSnapshot?.sourceCandidateId === candidate.id) || null;
      if (!version) {
        let blob;
        try { blob = await canvasReader.loadAsset(candidate.assetId); } catch { blob = null; }
        if (!imageBlob(blob)) throw new Error("所选候选原图无法读取。");
        const fingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
        if (candidate.sha256 !== undefined || candidate.size !== undefined || candidate.mimeType !== undefined) {
          assertMetadataMatches(candidate, fingerprint, "生图候选");
        }
        const asset = await assetService.importAsset({
          projectId: flow.projectId,
          blob: new Blob([blob], { type: blob.type }),
          name: candidate.title || "生图候选",
          origin: "creative-flow"
        });
        assertMetadataMatches(asset, fingerprint, "导入素材");
        version = await versionService.createVersion({
          projectId: flow.projectId,
          assetId: asset.id,
          title: candidate.title || asset.name || "生图候选",
          recipeSnapshot: {
            schemaVersion: 1,
            kind: "generated-candidate",
            sourceCandidateId: candidate.id,
            sourceProjectId: candidate.projectId,
            sourceAssetId: candidate.assetId,
            runId: candidate.runId || null,
            sha256: fingerprint.sha256,
            size: fingerprint.size,
            mimeType: fingerprint.mimeType
          },
          sourceTask: { taskId: candidate.taskId, ...(candidate.runId ? { runId: candidate.runId } : {}) }
        });
        versions.push(version);
      }
      selected.push({
        id: version.id,
        versionId: version.id,
        assetId: version.assetId,
        sha256: version.assetSha256,
        size: version.assetSize,
        mimeType: version.assetMimeType,
        title: version.title || candidate.title || "生图候选",
        sourceCandidateId: candidate.id,
        taskId: candidate.taskId,
        runId: candidate.runId || null
      });
    }
    return { status: "completed", output: { selected: selected[0], selectedSet: selected } };
  }

  async function refinement({ flow, node, inputs }) {
    const source = inputs?.source;
    const versionId = source?.versionId || (source?.sourceType === "version" ? source.sourceId : null);
    const version = await creative.versions.getVersion(requiredText(versionId, "精修源版本"));
    if (!version || version.projectId !== flow.projectId || (source.assetId && source.assetId !== version.assetId)) {
      throw new Error("精修源版本不存在或不属于当前项目。");
    }
    const sourceAsset = await assetService.getAsset(version.assetId);
    if (!sourceAsset || sourceAsset.projectId !== flow.projectId) throw new Error("精修源素材不存在。");
    assertPresentMetadataMatches(sourceAsset, versionFingerprint(version), "精修源版本");
    const sourceBlob = await assetService.loadBlob(sourceAsset.blobId);
    const fingerprint = normalizeFingerprint(await readBlobFingerprint(sourceBlob), sourceBlob);
    assertMetadataMatches(fingerprint, versionFingerprint(version), "精修源版本");
    if (source.sha256 && source.sha256.toLowerCase() !== fingerprint.sha256) throw new Error("精修源图摘要不匹配。");
    const dimensions = await getImageDimensions(sourceBlob);
    if (!Number.isSafeInteger(dimensions?.width) || dimensions.width < 1
      || !Number.isSafeInteger(dimensions?.height) || dimensions.height < 1) throw new Error("无法读取精修源图尺寸。");
    const job = await refinementCoordinator.createJob({
      sourceBlob,
      sourceRef: { projectId: flow.projectId, versionId: version.id, sha256: fingerprint.sha256 },
      sourceName: source.title || version.title || sourceAsset.name || "精修源图",
      sourceWidth: dimensions.width,
      sourceHeight: dimensions.height,
      rows: node.config.rows,
      cols: node.config.cols,
      overlap: node.config.overlap,
      prompt: node.config.promptTemplate
    });
    if (typeof job?.jobId !== "string" || !job.jobId) throw new Error("精修作业未能保存。");
    await refinementCoordinator.resume(job.jobId);
    return { status: "waiting-output", operation: { kind: "refinement", jobId: job.jobId } };
  }

  async function resolveRefinement(operation, flow) {
    const job = await workbenchDb.getRefinementJob(operation.jobId);
    if (!job || job.jobId !== operation.jobId || job.projectId === undefined) return { status: "pending" };
    const attempts = await workbenchDb.listCompositionAttempts(job.jobId);
    if (!Array.isArray(attempts)) return { status: "pending" };
    const saved = attempts.filter((attempt) => attempt.jobId === job.jobId && attempt.status === "saved"
      && attempt.previewAssetId && attempt.sha256).sort((left, right) => (right.savedAt || 0) - (left.savedAt || 0))[0];
    if (!saved) return { status: "pending" };
    const versions = await creative.versions.listVersionsByProject(flow.projectId);
    const existing = versions.find((entry) => entry.recipeSnapshot?.refinementCompositionId === saved.compositionId);
    if (existing) return { status: "completed", output: { result: {
      id: existing.id, versionId: existing.id, assetId: existing.assetId,
      sha256: existing.assetSha256, size: existing.assetSize, mimeType: existing.assetMimeType,
      title: existing.title || "精修合成成品"
    } } };
    const blob = await workbenchDb.loadRefinementAssetBlob(saved.previewAssetId);
    if (!imageBlob(blob)) return { status: "pending" };
    const fingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
    assertMetadataMatches(saved, fingerprint, "精修合成成品");
    const asset = await assetService.importAsset({
      projectId: flow.projectId,
      blob: new Blob([blob], { type: blob.type }),
      name: "精修合成成品.png",
      origin: "creative-flow-refinement"
    });
    assertMetadataMatches(asset, fingerprint, "精修合成素材");
    const version = await versionService.createVersion({
      projectId: flow.projectId,
      assetId: asset.id,
      parentVersionId: job.sourceRef?.versionId || null,
      title: "精修合成成品",
      recipeSnapshot: {
        schemaVersion: 1,
        kind: "refinement-composition",
        refinementJobId: job.jobId,
        refinementCompositionId: saved.compositionId,
        sha256: fingerprint.sha256,
        size: fingerprint.size,
        mimeType: fingerprint.mimeType
      },
      sourceTask: { taskId: job.jobId }
    });
    return { status: "completed", output: { result: {
      id: version.id, versionId: version.id, assetId: version.assetId,
      sha256: version.assetSha256, size: version.assetSize, mimeType: version.assetMimeType,
      title: version.title || "精修合成成品"
    } } };
  }

  async function delivery({ flow, node, inputs }) {
    const selected = flattenImages(inputs?.images);
    const versionIds = selected.map((entry) => requiredText(entry.versionId, "交付版本编号"));
    if (versionIds.length === 0 || new Set(versionIds).size !== versionIds.length) throw new TypeError("交付至少需要一个不同的正式版本。");
    for (const versionId of versionIds) {
      const version = await creative.versions.getVersion(versionId);
      if (!version || version.projectId !== flow.projectId) throw new Error("交付版本不存在或不属于当前项目。");
      const asset = await assetService.getAsset(version.assetId);
      if (!asset || asset.projectId !== flow.projectId) throw new Error("交付素材不存在。");
      assertPresentMetadataMatches(asset, versionFingerprint(version), "交付版本");
      const blob = await assetService.loadBlob(asset.blobId);
      const fingerprint = normalizeFingerprint(await readBlobFingerprint(blob), blob);
      assertMetadataMatches(fingerprint, versionFingerprint(version), "交付版本");
    }
    const frozen = await deliveryService.freezeDeliverySet({
      projectId: flow.projectId,
      name: node.config.name,
      deliveryNote: node.config.name,
      versionIds,
      outputOrder: [...versionIds],
      privacy: { includePrompts: false }
    });
    return { status: "completed", output: { deliveryId: frozen.id } };
  }

  async function resolveWaitingOperation(run, state) {
    const operation = state?.operation;
    if (operation?.kind === "generation") return resolveGeneration(operation);
    if (state?.type === "image-generation" && typeof state.operationKey === "string") {
      return resolveGeneration({ kind: "generation", operationKey: state.operationKey });
    }
    if (operation?.kind === "refinement") return resolveRefinement(operation, run.snapshot?.graph || run.flow || run);
    return { status: "pending" };
  }

  async function pauseOperation(runOrOperation, nodeState) {
    const operation = nodeState?.operation || runOrOperation?.operation || runOrOperation;
    if (operation?.kind === "generation" && operation.workflowId) {
      return workflowCoordinator.workflowRunService.pause?.(operation.workflowId);
    }
    if (operation?.kind === "refinement" && operation.jobId) return refinementCoordinator.pause?.(operation.jobId);
    return null;
  }

  return Object.freeze({ generation, manualSelection, refinement, delivery, resolveWaitingOperation, pauseOperation });
}
