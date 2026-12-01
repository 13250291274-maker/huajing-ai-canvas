const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function requireId(value, prefix, label) {
  if (typeof value !== "string" || !value.startsWith(prefix + "-") || !SAFE_ID.test(value.slice(prefix.length + 1))) {
    throw new TypeError(label + "编号无效。");
  }
  return value;
}

function requireOpaqueId(value, label) {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new TypeError(label + "编号无效。");
  return value;
}

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function equal(left, right) {
  return canonical(left) === canonical(right);
}

async function fingerprint(blob, digest) {
  if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.size < 1 || blob.type !== "image/png") {
    throw new Error("合成预览 PNG 不可读取。");
  }
  const bytes = await blob.arrayBuffer();
  if (bytes.byteLength !== blob.size) throw new Error("合成预览大小不匹配。");
  const result = await digest(bytes);
  const sha256 = typeof result === "string"
    ? result.toLowerCase()
    : result instanceof ArrayBuffer || ArrayBuffer.isView(result)
      ? [...new Uint8Array(result instanceof ArrayBuffer ? result : result.buffer, result.byteOffset || 0, result.byteLength)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
      : "";
  if (!SHA256.test(sha256)) throw new TypeError("合成预览 SHA-256 摘要无效。");
  return { sha256, size: blob.size, mimeType: blob.type };
}

function expectedMarker(job) {
  return {
    schemaVersion: 1,
    jobId: job.jobId,
    sourceAssetId: job.sourceAssetId,
    sourceHash: job.sourceHash,
    sourceWidth: job.sourceWidth,
    sourceHeight: job.sourceHeight,
    planRevision: job.planRevision
  };
}

function compositionNode(job, attempt, assetId, savedIndex) {
  return {
    id: "image-composition-" + attempt.compositionId,
    kind: "image",
    assetId,
    title: "精修合成 · " + attempt.compositionId.slice(-8),
    position: { x: 80 + (savedIndex % 4) * 300, y: 560 + Math.floor(savedIndex / 4) * 240 },
    refinementComposition: {
      compositionId: attempt.compositionId,
      jobId: job.jobId,
      sourceHash: attempt.sourceHash,
      planRevision: attempt.planRevision,
      selectionRevision: attempt.selectionRevision,
      sha256: attempt.sha256,
      width: attempt.width,
      height: attempt.height,
      mode: attempt.mode,
      featherWidth: attempt.featherWidth
    }
  };
}

function makeReceipt(job, node) {
  return {
    found: true,
    status: "saved",
    compositionId: node.refinementComposition.compositionId,
    projectId: job.projectId,
    nodeId: node.id,
    assetId: node.assetId,
    sha256: node.refinementComposition.sha256
  };
}

function findNode(project, compositionId) {
  return (project?.graph?.nodes || []).find((node) => node?.refinementComposition?.compositionId === compositionId) || null;
}

function validateProject(project, job) {
  if (!project || project.id !== job.projectId || !equal(project.workbenchRefinement, expectedMarker(job))
    || !Array.isArray(project.graph?.nodes) || !Array.isArray(project.graph?.edges)) {
    throw new Error("精修画布不存在或身份不匹配。");
  }
}

async function verifySavedNode({ project, job, attempt, asset, previewMetadata, digest }) {
  const node = findNode(project, attempt.compositionId);
  const expectedAssetId = "asset-" + attempt.compositionId;
  if (!node) return null;
  if (node.id !== "image-composition-" + attempt.compositionId || node.kind !== "image" || node.assetId !== expectedAssetId
    || !equal(node.refinementComposition, {
      compositionId: attempt.compositionId,
      jobId: job.jobId,
      sourceHash: attempt.sourceHash,
      planRevision: attempt.planRevision,
      selectionRevision: attempt.selectionRevision,
      sha256: attempt.sha256,
      width: attempt.width,
      height: attempt.height,
      mode: attempt.mode,
      featherWidth: attempt.featherWidth
    })) {
    throw new Error("同一合成编号已对应不同内容。");
  }
  if (!asset || asset.id !== expectedAssetId) throw new Error("已保存的合成素材缺失。");
  const actual = await fingerprint(asset.blob, digest);
  if (!previewMetadata || previewMetadata.jobId !== job.jobId || previewMetadata.assetId !== attempt.previewAssetId
    || previewMetadata.role !== "composition" || previewMetadata.compositionId !== attempt.compositionId
    || previewMetadata.sha256 !== attempt.sha256 || actual.sha256 !== attempt.sha256
    || actual.size !== previewMetadata.size || actual.mimeType !== "image/png") {
    throw new Error("已保存的合成内容摘要不匹配。");
  }
  return makeReceipt(job, node);
}

function defaultDigest(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") throw new Error("当前环境不支持安全的摘要计算。");
  return subtle.digest("SHA-256", bytes);
}

export function createRefinementCompositionBridge({
  isTrustedSender,
  workbenchDb,
  database,
  projectWrites,
  digest = defaultDigest,
  now = Date.now
} = {}) {
  if (typeof isTrustedSender !== "function"
    || typeof workbenchDb?.getRefinementJob !== "function"
    || typeof workbenchDb?.getCompositionAttempt !== "function"
    || typeof workbenchDb?.getRefinementAssetMetadata !== "function"
    || typeof workbenchDb?.loadRefinementAssetBlob !== "function"
    || typeof database?.transaction !== "function" || !database.projects || !database.assets
    || typeof projectWrites?.run !== "function" || typeof digest !== "function" || typeof now !== "function") {
    throw new TypeError("合成保存桥接服务尚未准备好。");
  }

  async function readIdentity(jobId, compositionId) {
    const [job, attempt] = await Promise.all([
      workbenchDb.getRefinementJob(jobId),
      workbenchDb.getCompositionAttempt(compositionId)
    ]);
    if (!job || job.jobId !== jobId || !attempt || attempt.jobId !== jobId || attempt.compositionId !== compositionId) {
      throw new Error("找不到与当前合成匹配的持久记录。");
    }
    if (attempt.sourceHash !== job.sourceHash || attempt.planRevision !== job.planRevision
      || attempt.selectionRevision !== job.selectionRevision) {
      throw new Error("合成预览已过期，不能保存。");
    }
    return { job, attempt };
  }

  async function loadPreview(jobId, attempt, request) {
    if (attempt.status !== "saving" || attempt.coreCompositionId !== attempt.compositionId
      || attempt.previewAssetId !== request.assetId || attempt.sha256 !== request.sha256) {
      throw new Error("合成预览不是当前保存中的版本。");
    }
    const metadata = await workbenchDb.getRefinementAssetMetadata(attempt.previewAssetId);
    const blob = await workbenchDb.loadRefinementAssetBlob(attempt.previewAssetId);
    if (!metadata || metadata.assetId !== attempt.previewAssetId || metadata.jobId !== jobId
      || metadata.role !== "composition" || metadata.compositionId !== attempt.compositionId
      || metadata.sha256 !== attempt.sha256 || metadata.planRevision !== attempt.planRevision
      || metadata.selectionRevision !== attempt.selectionRevision || metadata.sourceHash !== attempt.sourceHash
      || metadata.mode !== attempt.mode || metadata.featherWidth !== attempt.featherWidth
      || !Number.isSafeInteger(metadata.size) || metadata.size < 1 || metadata.mimeType !== "image/png") {
      throw new Error("合成预览资料与冻结记录不匹配。");
    }
    const actual = await fingerprint(blob, digest);
    if (actual.sha256 !== attempt.sha256 || actual.size !== metadata.size) throw new Error("合成预览摘要校验失败。");
    return { blob, metadata };
  }

  async function readSaved(job, attempt) {
    let project;
    let asset;
    await database.transaction("r", database.projects, database.assets, async () => {
      project = await database.projects.get(job.projectId);
      asset = await database.assets.get("asset-" + attempt.compositionId);
    });
    validateProject(project, job);
    const previewMetadata = await workbenchDb.getRefinementAssetMetadata(attempt.previewAssetId);
    return verifySavedNode({ project, job, attempt, asset, previewMetadata, digest });
  }

  async function query({ sender, jobId, compositionId } = {}) {
    if (!isTrustedSender(sender)) throw new Error("合成状态查询请求来源无效。");
    requireId(jobId, "job", "精修作业");
    requireOpaqueId(compositionId, "合成");
    const { job, attempt } = await readIdentity(jobId, compositionId);
    let project;
    await database.transaction("r", database.projects, async () => { project = await database.projects.get(job.projectId); });
    if (!project) return { found: false, status: "not_found", compositionId };
    validateProject(project, job);
    const receipt = await readSaved(job, attempt);
    return receipt || { found: false, status: "not_found", compositionId };
  }

  async function save(request = {}) {
    const { sender } = request;
    if (!isTrustedSender(sender)) throw new Error("合成保存请求来源无效。");
    const jobId = requireId(request.jobId, "job", "精修作业");
    const compositionId = requireOpaqueId(request.compositionId, "合成");
    if (typeof request.sha256 !== "string" || !SHA256.test(request.sha256)) throw new TypeError("合成摘要无效。");
    const { job, attempt } = await readIdentity(jobId, compositionId);
    const { blob: previewBlob } = await loadPreview(jobId, attempt, request);
    return projectWrites.run(job.projectId, async () => {
      const alreadySaved = await readSaved(job, attempt);
      if (alreadySaved) return alreadySaved;
      const coreAssetId = "asset-" + compositionId;
      let receipt;
      await database.transaction("rw", database.projects, database.assets, async () => {
        const project = await database.projects.get(job.projectId);
        validateProject(project, job);
        const currentNode = findNode(project, compositionId);
        if (currentNode) {
          const asset = await database.assets.get(coreAssetId);
          const previewMetadata = await workbenchDb.getRefinementAssetMetadata(attempt.previewAssetId);
          receipt = await verifySavedNode({ project, job, attempt, asset, previewMetadata, digest });
          return;
        }
        const collision = await database.assets.get(coreAssetId);
        if (collision) throw new Error("合成素材编号已被其他内容占用。");
        await database.assets.add({ id: coreAssetId, blob: previewBlob, createdAt: now() });
        const savedIndex = project.graph.nodes.filter((existing) => existing?.refinementComposition).length;
        const savedNode = compositionNode(job, attempt, coreAssetId, savedIndex);
        project.graph = {
          nodes: [...project.graph.nodes, savedNode],
          edges: project.graph.edges
        };
        project.updatedAt = now();
        await database.projects.put(project);
        receipt = makeReceipt(job, savedNode);
      });
      return receipt;
    });
  }

  return Object.freeze({ save, query });
}
