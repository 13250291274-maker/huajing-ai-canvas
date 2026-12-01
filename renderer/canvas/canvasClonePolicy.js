(() => {
  "use strict";

  const CLICK_OFFSET = { x: 32, y: 32 };

  function cloneNode(node, id, position) {
    const clone = { ...node, id, position };
    if (node.kind !== "task") return clone;
    return {
      ...clone,
      name: `${node.name || "生图任务"} 副本`,
      inputEdgeOrder: [],
      runCount: 0,
      status: "idle",
      runId: undefined,
      lastRunId: undefined,
      lastDeliveryId: undefined,
      runAcceptedAt: undefined,
      statusDetail: undefined,
      conversationUrl: undefined,
      conversationParentTaskId: undefined,
      lastResponseText: undefined
    };
  }

  function cloneNodesForDrop({ nodes, selectedNodeIds, draggedNodeId, dragStartPosition, dropPosition, createId }) {
    const selected = new Set(selectedNodeIds || []);
    const sourceNodes = nodes.filter((node) => selected.has(node.id));
    const originals = sourceNodes.length ? sourceNodes : nodes.filter((node) => node.id === draggedNodeId);
    if (!originals.length) return { clones: [], sourceToClone: [] };
    const delta = {
      x: dropPosition.x - dragStartPosition.x,
      y: dropPosition.y - dragStartPosition.y
    };
    if (Math.abs(delta.x) < 2 && Math.abs(delta.y) < 2) {
      delta.x = CLICK_OFFSET.x;
      delta.y = CLICK_OFFSET.y;
    }
    const sourceToClone = [];
    const clones = originals.map((node) => {
      const id = createId(node.kind);
      sourceToClone.push([node.id, id]);
      return cloneNode(node, id, { x: node.position.x + delta.x, y: node.position.y + delta.y });
    });
    return { clones, sourceToClone };
  }

  function cloneGraphForDrop({ graph, selectedNodeIds, draggedNodeId, dragStartPosition, dropPosition, createId }) {
    const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const edges = Array.isArray(graph?.edges) ? graph.edges : [];
    const selected = new Set(selectedNodeIds || []);
    const originals = nodes.filter((node) => selected.has(node.id));
    const sourceNodes = originals.length ? originals : nodes.filter((node) => node.id === draggedNodeId);
    if (!sourceNodes.length) return { clones: [], edges: [], sourceToClone: [], edgeSourceToClone: [] };

    const sourceIds = new Set(sourceNodes.map((node) => node.id));
    const start = dragStartPosition || sourceNodes.find((node) => node.id === draggedNodeId)?.position || sourceNodes[0].position;
    const end = dropPosition || start;
    const delta = { x: end.x - start.x, y: end.y - start.y };
    if (Math.abs(delta.x) < 2 && Math.abs(delta.y) < 2) {
      delta.x = CLICK_OFFSET.x;
      delta.y = CLICK_OFFSET.y;
    }

    const sourceToClone = [];
    const nodeIdMap = new Map();
    const clones = sourceNodes.map((node) => {
      const id = createId(node.kind);
      sourceToClone.push([node.id, id]);
      nodeIdMap.set(node.id, id);
      return cloneNode(node, id, {
        x: node.position.x + delta.x,
        y: node.position.y + delta.y
      });
    });

    const internalEdges = edges.filter((edge) => sourceIds.has(edge.source) && sourceIds.has(edge.target));
    const edgeSourceToClone = [];
    const edgeIdMap = new Map();
    const clonedEdges = internalEdges.map((edge) => {
      const id = createId("edge");
      edgeSourceToClone.push([edge.id, id]);
      edgeIdMap.set(edge.id, id);
      return { ...edge, id, source: nodeIdMap.get(edge.source), target: nodeIdMap.get(edge.target) };
    });

    const clonedNodes = clones.map((clone, index) => {
      const source = sourceNodes[index];
      if (source.kind !== "task") return clone;
      const orderedInputEdges = (source.inputEdgeOrder || [])
        .filter((edgeId) => edgeIdMap.has(edgeId))
        .map((edgeId) => edgeIdMap.get(edgeId));
      const extraInputEdges = internalEdges
        .filter((edge) => edge.target === source.id && !source.inputEdgeOrder?.includes(edge.id))
        .map((edge) => edgeIdMap.get(edge.id));
      return {
        ...clone,
        inputEdgeOrder: [...orderedInputEdges, ...extraInputEdges],
        conversationParentTaskId: nodeIdMap.get(source.conversationParentTaskId)
      };
    });

    return { clones: clonedNodes, edges: clonedEdges, sourceToClone, edgeSourceToClone };
  }

  globalThis.__jsbCanvasClonePolicy = { cloneNodesForDrop, cloneGraphForDrop };
})();
