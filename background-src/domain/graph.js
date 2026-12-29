
function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}
function findNode(graph, id) {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (!node) throw new Error(`\u627E\u4E0D\u5230\u8282\u70B9\uFF1A${id}`);
  return node;
}
function findTask(graph, id) {
  const node = findNode(graph, id);
  if (node.kind !== "task") throw new Error(`\u8282\u70B9\u4E0D\u662F\u4EFB\u52A1\uFF1A${id}`);
  return node;
}
function getTaskInputs(graph, taskId) {
  const task = findTask(graph, taskId);
  let imageIndex = 0;
  let textIndex = 0;
  let fileIndex = 0;
  const inputs = [];
  for (const edgeId of task.inputEdgeOrder) {
    const edge = graph.edges.find((candidate) => candidate.id === edgeId && candidate.target === taskId);
    if (!edge) continue;
    const node = findNode(graph, edge.source);
    if (node.kind === "task") continue;
    if (node.kind === "file") {
      fileIndex += 1;
      inputs.push({ edgeId, node, label: `\u6587\u4EF6${fileIndex}` });
      continue;
    }
    if (node.kind === "text" || node.kind === "text_result") {
      textIndex += 1;
      inputs.push({ edgeId, node, label: `\u6587\u5B57${textIndex}` });
      continue;
    }
    imageIndex += 1;
    inputs.push({ edgeId, node, label: `\u56FE\u7247${imageIndex}` });
  }
  return inputs;
}
function appendResult(graph, taskId, imageAssetId) {
  const task = findTask(graph, taskId);
  const existingResults = graph.edges.filter(
    (edge) => edge.source === taskId && edge.kind === "output"
  ).length;
  const resultId = makeId("result");
  const result = {
    id: resultId,
    kind: "result",
    assetId: imageAssetId,
    taskId,
    title: `\u751F\u6210\u7ED3\u679C ${existingResults + 1}`,
    position: { x: task.position.x + 560, y: task.position.y + existingResults * 260 }
  };
  return {
    ...graph,
    nodes: [...graph.nodes, result],
    edges: [
      ...graph.edges,
      { id: makeId("edge"), source: taskId, target: resultId, kind: "output" }
    ]
  };
}


export {
  makeId,
  findNode,
  findTask,
  getTaskInputs,
  appendResult
};
