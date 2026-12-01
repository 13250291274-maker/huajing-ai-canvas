import { buildRefinementGeometry } from "./refinementGeometry.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/;
const PROJECT_ID = /^project-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireId(value, prefix, label) {
  if (typeof value !== "string" || !value.startsWith(prefix + "-") || !SAFE_ID.test(value.slice(prefix.length + 1))) {
    throw new TypeError(label + "编号无效。");
  }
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

function digestBytes(bytes, digest) {
  return Promise.resolve(digest(bytes)).then((result) => {
    if (typeof result === "string" && SHA256.test(result)) return result.toLowerCase();
    const view = result instanceof ArrayBuffer
      ? new Uint8Array(result)
      : ArrayBuffer.isView(result)
        ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
        : null;
    if (!view) throw new TypeError("精修素材摘要无效。");
    return [...view].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  });
}

async function fingerprint(blob, digest) {
  if (!(typeof Blob !== "undefined" && blob instanceof Blob) || blob.size <= 0
    || typeof blob.type !== "string" || !/^image\//i.test(blob.type)) {
    throw new Error("精修输入块无法读取。");
  }
  const bytes = await blob.arrayBuffer();
  if (bytes.byteLength !== blob.size) throw new Error("精修输入块大小不匹配。");
  return { sha256: await digestBytes(bytes, digest), size: blob.size, mimeType: blob.type };
}

function normalizedJob(job) {
  if (!job || typeof job !== "object" || Array.isArray(job)) throw new TypeError("精修作业无效。");
  requireId(job.jobId, "job", "精修作业");
  if (typeof job.projectId !== "string" || !PROJECT_ID.test(job.projectId)) throw new TypeError("精修画布编号无效。");
  if (typeof job.promptSnapshot !== "string" || !job.promptSnapshot.trim()) throw new TypeError("精修提示词为空。");
  if (typeof job.sourceHash !== "string" || !SHA256.test(job.sourceHash)
    || !Number.isSafeInteger(job.sourceWidth) || job.sourceWidth < 1
    || !Number.isSafeInteger(job.sourceHeight) || job.sourceHeight < 1
    || !Number.isSafeInteger(job.rows) || !Number.isSafeInteger(job.cols)
    || !Number.isSafeInteger(job.overlap) || !Number.isSafeInteger(job.planRevision) || job.planRevision < 1) {
    throw new TypeError("精修计划信息无效。");
  }
  requireId(job.sourceAssetId, "asset", "源图");
  const geometry = buildRefinementGeometry({
    sourceWidth: job.sourceWidth,
    sourceHeight: job.sourceHeight,
    rows: job.rows,
    cols: job.cols,
    overlap: job.overlap
  });
  return { job, geometry };
}

function normalizedTiles(job, geometry, tiles) {
  if (!Array.isArray(tiles) || tiles.length !== geometry.tiles.length || tiles.length < 1 || tiles.length > 16) {
    throw new RangeError("精修切片列表与计划不匹配。");
  }
  const ordered = [...tiles].sort((left, right) => Number(left?.ordinal) - Number(right?.ordinal));
  for (let index = 0; index < geometry.tiles.length; index += 1) {
    const tile = ordered[index];
    const expected = geometry.tiles[index];
    if (!tile || tile.jobId !== job.jobId || tile.tileId !== expected.tileId || tile.ordinal !== index + 1
      || tile.row !== expected.row || tile.column !== expected.column
      || !equal(tile.coreRect, expected.coreRect) || !equal(tile.expandedRect, expected.expandedRect)
      || !equal(tile.contentRect, expected.contentRect)) {
      throw new Error("精修切片坐标与已保存计划不匹配。");
    }
    requireId(tile.inputAssetId, "asset", "切片输入");
    requireId(tile.coreAssetId, "core-asset", "画布素材");
    requireId(tile.imageNodeId, "image", "切片图像节点");
    requireId(tile.taskId, "task", "切片任务");
  }
  const ids = [
    ordered.map(({ inputAssetId }) => inputAssetId),
    ordered.map(({ coreAssetId }) => coreAssetId),
    ordered.map(({ imageNodeId }) => imageNodeId),
    ordered.map(({ taskId }) => taskId)
  ];
  if (ids.some((items) => new Set(items).size !== items.length)) throw new RangeError("精修切片编号重复。");
  return ordered;
}

function refinementMarker(job) {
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

function buildProject(job, tiles, now) {
  const timestamp = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const imageNodes = [];
  const taskNodes = [];
  const edges = [];
  for (const [index, tile] of tiles.entries()) {
    const position = { x: 80 + (index % 4) * 300, y: 100 + Math.floor(index / 4) * 260 };
    const edgeId = "edge-refinement-" + tile.tileId;
    const geometry = {
      jobId: job.jobId,
      tileId: tile.tileId,
      row: tile.row,
      column: tile.column,
      coreRect: structuredClone(tile.coreRect),
      expandedRect: structuredClone(tile.expandedRect),
      contentRect: structuredClone(tile.contentRect)
    };
    imageNodes.push({
      id: tile.imageNodeId,
      kind: "image",
      assetId: tile.coreAssetId,
      title: tile.tileId + " 输入",
      position,
      refinementTile: geometry
    });
    taskNodes.push({
      id: tile.taskId,
      kind: "task",
      name: "精修 " + String(tile.ordinal).padStart(2, "0"),
      prompt: job.promptSnapshot,
      aspectRatio: "auto",
      aspectRatioEnabled: false,
      transparentBackground: false,
      position: { x: position.x + 190, y: position.y },
      inputEdgeOrder: [edgeId],
      runCount: 0,
      status: "idle",
      refinementTile: geometry
    });
    edges.push({ id: edgeId, source: tile.imageNodeId, target: tile.taskId, kind: "input" });
  }
  const sourceLabel = typeof job.sourceName === "string" && job.sourceName.trim()
    ? job.sourceName.trim().slice(0, 72)
    : job.jobId.slice(-8);
  return {
    id: job.projectId,
    name: ("精修 · " + sourceLabel).slice(0, 100),
    graph: { nodes: [...imageNodes, ...taskNodes], edges },
    createdAt: timestamp,
    updatedAt: timestamp,
    workbenchRefinement: refinementMarker(job)
  };
}

function verifyExistingProject(existing, expected, tiles, existingAssets) {
  if (!existing || existing.id !== expected.id || existing.workbenchRefinement?.schemaVersion !== 1
    || !equal(existing.workbenchRefinement, expected.workbenchRefinement)
    || !Array.isArray(existing.graph?.nodes) || !Array.isArray(existing.graph?.edges)
    || !Array.isArray(existingAssets) || existingAssets.length !== tiles.length) {
    throw new Error("精修目标编号已被占用，且内容无法安全核验。");
  }
  const assetById = new Map(existingAssets.map((asset) => [asset?.id, asset]));
  for (const tile of tiles) {
    const expectedImage = expected.graph.nodes.find((node) => node.id === tile.imageNodeId && node.kind === "image");
    const expectedTask = expected.graph.nodes.find((node) => node.id === tile.taskId && node.kind === "task");
    const image = existing.graph.nodes.find((node) => node.id === tile.imageNodeId && node.kind === "image");
    const task = existing.graph.nodes.find((node) => node.id === tile.taskId && node.kind === "task");
    const edge = existing.graph.edges.find((node) => node.id === "edge-refinement-" + tile.tileId);
    if (!image || image.assetId !== tile.coreAssetId || !equal(image.refinementTile, expectedImage.refinementTile)
      || !task || task.prompt !== expectedTask.prompt || !equal(task.refinementTile, expectedTask.refinementTile)
      || !edge || edge.source !== tile.imageNodeId || edge.target !== tile.taskId || edge.kind !== "input") {
      throw new Error("已有精修画布中的任务或图像身份不匹配。");
    }
    const asset = assetById.get(tile.coreAssetId);
    if (!asset || !(asset.blob instanceof Blob)) throw new Error("已有精修画布缺少切片素材。");
  }
}

function defaultDigest(bytes) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function") throw new Error("当前环境不支持安全的摘要计算。");
  return subtle.digest("SHA-256", bytes);
}

export function createRefinementProjectCommandHandler({
  isTrustedSender,
  workbenchDb,
  database,
  projectWrites,
  digest = defaultDigest,
  now = Date.now
} = {}) {
  if (typeof isTrustedSender !== "function"
    || typeof workbenchDb?.getRefinementJob !== "function"
    || typeof workbenchDb?.listRefinementTiles !== "function"
    || typeof workbenchDb?.getRefinementAssetMetadata !== "function"
    || typeof workbenchDb?.loadRefinementAssetBlob !== "function"
    || typeof database?.transaction !== "function" || !database.projects || !database.assets
    || typeof projectWrites?.run !== "function" || typeof digest !== "function" || typeof now !== "function") {
    throw new TypeError("精修画布创建服务尚未准备好。");
  }

  return async function createRefinementProjectCommand({ sender, jobId } = {}) {
    if (!isTrustedSender(sender)) throw new Error("精修画布创建请求来源无效。");
    requireId(jobId, "job", "精修作业");
    const storedJob = await workbenchDb.getRefinementJob(jobId);
    if (!storedJob || storedJob.jobId !== jobId) throw new Error("找不到已保存的精修作业。");
    const { job, geometry } = normalizedJob(storedJob);
    const tiles = normalizedTiles(job, geometry, await workbenchDb.listRefinementTiles(jobId));
    const sourceMetadata = await workbenchDb.getRefinementAssetMetadata(job.sourceAssetId);
    const sourceBlob = await workbenchDb.loadRefinementAssetBlob(job.sourceAssetId);
    if (!sourceMetadata || sourceMetadata.assetId !== job.sourceAssetId || sourceMetadata.jobId !== jobId
      || sourceMetadata.role !== "source" || sourceMetadata.sha256 !== job.sourceHash) {
      throw new Error("精修原图资料不完整。");
    }
    const sourceFingerprint = await fingerprint(sourceBlob, digest);
    if (!equal(sourceFingerprint, {
      sha256: sourceMetadata.sha256,
      size: sourceMetadata.size,
      mimeType: sourceMetadata.mimeType
    })) throw new Error("精修原图摘要校验失败。");
    const inputs = [];
    for (const tile of tiles) {
      const metadata = await workbenchDb.getRefinementAssetMetadata(tile.inputAssetId);
      const blob = await workbenchDb.loadRefinementAssetBlob(tile.inputAssetId);
      if (!metadata || metadata.assetId !== tile.inputAssetId || metadata.jobId !== jobId
        || metadata.role !== "tile-input" || !SHA256.test(metadata.sha256)) {
        throw new Error("切片输入资料不完整。");
      }
      const actual = await fingerprint(blob, digest);
      if (!equal(actual, { sha256: metadata.sha256, size: metadata.size, mimeType: metadata.mimeType })) {
        throw new Error("切片输入摘要校验失败。");
      }
      inputs.push({ tile, blob, fingerprint: actual });
    }
    const expected = buildProject(job, tiles, now());
    const taskIds = tiles.map(({ taskId }) => taskId);
    return projectWrites.run(job.projectId, async () => {
      let existing;
      let existingAssets = [];
      await database.transaction("r", database.projects, database.assets, async () => {
        existing = await database.projects.get(job.projectId);
        if (existing) existingAssets = await Promise.all(tiles.map(({ coreAssetId }) => database.assets.get(coreAssetId)));
      });
      if (existing) {
        verifyExistingProject(existing, expected, tiles, existingAssets);
        for (let index = 0; index < tiles.length; index += 1) {
          const actual = await fingerprint(existingAssets[index].blob, digest);
          if (!equal(actual, inputs[index].fingerprint)) throw new Error("已有精修画布的输入素材内容不匹配。");
        }
        return { accepted: true, projectId: job.projectId, taskIds, replayed: true };
      }

      try {
        await database.transaction("rw", database.projects, database.assets, async () => {
          const concurrent = await database.projects.get(job.projectId);
          if (concurrent) throw Object.assign(new Error("project already exists"), { name: "ConstraintError" });
          const assetRows = await Promise.all(tiles.map(({ coreAssetId }) => database.assets.get(coreAssetId)));
          if (assetRows.some(Boolean)) throw new Error("精修素材编号已被其他画布占用。");
          await database.assets.bulkAdd(inputs.map(({ tile, blob }) => ({ id: tile.coreAssetId, blob, createdAt: now() })));
          await database.projects.add(expected);
        });
      } catch (error) {
        let replayProject;
        let replayAssets = [];
        await database.transaction("r", database.projects, database.assets, async () => {
          replayProject = await database.projects.get(job.projectId);
          if (replayProject) replayAssets = await Promise.all(tiles.map(({ coreAssetId }) => database.assets.get(coreAssetId)));
        });
        if (!replayProject) throw error;
        verifyExistingProject(replayProject, expected, tiles, replayAssets);
        for (let index = 0; index < tiles.length; index += 1) {
          const actual = await fingerprint(replayAssets[index].blob, digest);
          if (!equal(actual, inputs[index].fingerprint)) throw new Error("已有精修画布的输入素材内容不匹配。");
        }
        return { accepted: true, projectId: job.projectId, taskIds, replayed: true };
      }
      return { accepted: true, projectId: job.projectId, taskIds, replayed: false };
    });
  };
}
