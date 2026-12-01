(function installSliceBatchStore(global) {
  "use strict";

  function createSliceBatchStore({ projectRepository, projectWrites, policy, decodeImage, encodeImage, notifyProjectUpdated } = {}) {
    if (!projectRepository?.loadProject || !projectRepository?.mutateProject || !projectRepository?.loadAsset
      || !projectRepository?.saveAsset || !projectWrites?.run || !policy?.listBatches || !policy?.upsertBatch || !policy?.getTileSnapshot || !policy?.removeBatch
      || typeof decodeImage !== "function" || typeof encodeImage !== "function") {
      throw new TypeError("切片批次存储依赖未就绪");
    }

    function isImageSource(node) {
      return node?.kind === "image" || node?.kind === "result"
        || (node?.kind === "file" && /^image\//i.test(node.mimeType || ""));
    }

    function assertCurrentTileResults(project, batch, tileResults) {
      if (!Array.isArray(tileResults) || tileResults.length !== batch.tiles.length) {
        throw new Error("AI 精修切片结果身份无效");
      }
      const identities = new Map();
      for (const identity of tileResults) {
        if (!identity || [identity.taskId, identity.runId, identity.deliveryId, identity.assetId]
          .some((value) => typeof value !== "string" || !value.trim()) || identities.has(identity.taskId)) {
          throw new Error("AI 精修切片结果身份无效");
        }
        identities.set(identity.taskId, identity);
      }
      const nodes = project.graph?.nodes || [];
      for (const tile of batch.tiles) {
        const identity = identities.get(tile.taskId);
        const task = nodes.find((node) => node.id === tile.taskId && node.kind === "task");
        const resultExists = identity && nodes.some((node) => node.kind === "result"
          && node.taskId === tile.taskId
          && node.runId === identity.runId
          && node.deliveryId === identity.deliveryId
          && node.assetId === identity.assetId);
        if (!identity || task?.lastRunId !== identity.runId
          || task.lastDeliveryId !== identity.deliveryId || !resultExists) {
          throw new Error(`第 ${tile.row + 1} 行第 ${tile.column + 1} 列任务结果已变化或已重试，批次保留，请重新合成`);
        }
        identities.delete(tile.taskId);
      }
      if (identities.size > 0) throw new Error("AI 精修切片结果身份无效");
    }

    async function save(projectId, input) {
      const batch = policy.normalizeBatch({ ...input, projectId }, projectId);
      await projectWrites.run(projectId, () => projectRepository.mutateProject(
        projectId,
        (project) => policy.upsertBatch(project, batch)
      ));
      return { accepted: true, batchId: batch.id };
    }

    async function list(projectId) {
      const project = await projectRepository.loadProject(projectId);
      return { accepted: true, batches: project ? policy.listBatches(project) : [] };
    }

    async function readTile(projectId, batchId, taskId) {
      const project = await projectRepository.loadProject(projectId);
      const snapshot = project && policy.getTileSnapshot(project, batchId, taskId);
      if (!snapshot) return null;
      let lastImageError;
      const images = [];
      for (const assetId of snapshot.assetIds) {
        const blob = await projectRepository.loadAsset(assetId);
        if (!blob || blob.size <= 0 || !/^image\//i.test(blob.type || "")) continue;
        let decoded;
        try {
          decoded = await decodeImage(blob);
          if (!decoded) throw new Error("结果图片无法解码");
          decoded.close?.();
          decoded = undefined;
          const base64 = await encodeImage(blob);
          images.push({ assetId, base64, mimeType: blob.type || "image/png" });
        } catch (error) {
          lastImageError = error;
        } finally {
          decoded?.close?.();
        }
      }
      if (images.length === 0 && lastImageError) {
        const detail = lastImageError instanceof Error ? lastImageError.message : String(lastImageError);
        throw new Error(`第 ${snapshot.tile.row + 1} 行第 ${snapshot.tile.column + 1} 列结果图片读取失败：${detail}`);
      }
      const result = { ...snapshot, images, assetId: undefined, image: undefined };
      if (images.length === 1) {
        result.assetId = images[0].assetId;
        result.image = { base64: images[0].base64, mimeType: images[0].mimeType };
      }
      return result;
    }

    async function remove(projectId, batchId) {
      const updated = await projectWrites.run(projectId, () => projectRepository.mutateProject(
        projectId,
        (project) => (project.graph?.nodes || []).some((node) => node.sliceRefinementBatchId === batchId)
          ? project
          : policy.removeBatch(project, batchId)
      ));
      const completed = (updated?.graph?.nodes || []).some((node) => node.sliceRefinementBatchId === batchId);
      return { cancelled: !completed, completed };
    }

    async function complete(projectId, batchId, blob, title, tileResults) {
      if (!blob || blob.size <= 0 || !/^image\//i.test(blob.type || "")) throw new Error("AI 精修合成结果不是有效图片");
      const updated = await projectWrites.run(projectId, () => projectRepository.mutateProject(projectId, async (project) => {
        const existing = project.graph.nodes.find((node) => node.sliceRefinementBatchId === batchId);
        if (existing) return policy.removeBatch(project, batchId);
        const batch = policy.listBatches(project).find((item) => item.id === batchId);
        if (!batch) throw new Error("AI 精修批次已不存在，无法保存合成结果");
        assertCurrentTileResults(project, batch, tileResults);
        const source = project.graph.nodes.find((node) => node.id === batch.sourceNodeId && isImageSource(node));
        if (!source) throw new Error("找不到原图节点，无法保存 AI 精修合成结果");
        const compositePoint = global.__jsbSliceLayoutPolicy?.findCompositePoint(batch, project.graph.nodes, tileResults);
        if (!compositePoint) throw new Error("找不到 AI 精修切片结果位置，无法保存合成结果");
        const id = `image-slice-refinement-${batch.id}`;
        if (project.graph.nodes.some((node) => node.id === id)) throw new Error("AI 精修合成节点 ID 冲突");
        const assetId = await projectRepository.saveAsset(blob);
        const output = {
          id,
          kind: "image",
          assetId,
          title: String(title || "AI 精修合成结果.png"),
          position: compositePoint,
          sliceRefinementBatchId: batch.id
        };
        return {
          ...policy.removeBatch(project, batchId),
          graph: { ...project.graph, nodes: [...project.graph.nodes, output] }
        };
      }));
      const output = updated.graph.nodes.find((node) => node.sliceRefinementBatchId === batchId);
      if (!output) throw new Error("AI 精修合成结果未能持久化");
      if (typeof notifyProjectUpdated === "function") await notifyProjectUpdated(projectId, batchId);
      return { accepted: true, batchId, outputNodeId: output.id };
    }

    return { save, list, readTile, remove, complete };
  }

  const api = { createSliceBatchStore };
  global.__jsbSliceBatchStore = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
