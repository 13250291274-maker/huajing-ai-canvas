export function matchLegacyGalleryStars({ stars = [], project, visibleImages = [] } = {}) {
  const resultNodes = new Set((Array.isArray(project?.graph?.nodes) ? project.graph.nodes : [])
    .filter((node) => node?.kind === "result" && typeof node.id === "string" && node.id
      && typeof node.assetId === "string" && node.assetId)
    .map((node) => node.id));
  const nodeIdsByUrl = new Map();

  if (typeof project?.id === "string" && project.id) {
    for (const image of Array.isArray(visibleImages) ? visibleImages : []) {
      if (typeof image?.nodeId !== "string" || !resultNodes.has(image.nodeId)
        || typeof image.src !== "string" || !image.src) continue;
      const nodeIds = nodeIdsByUrl.get(image.src) || new Set();
      nodeIds.add(image.nodeId);
      nodeIdsByUrl.set(image.src, nodeIds);
    }
  }

  const candidates = new Map();
  for (const [url, nodeIds] of nodeIdsByUrl) {
    if (nodeIds.size !== 1) continue;
    candidates.set(url, { url, projectId: project.id, resultId: [...nodeIds][0] });
  }
  const sourceStars = Array.isArray(stars) ? stars : [];
  const matchedUrls = new Set(sourceStars.filter((url) => typeof url === "string" && candidates.has(url)));
  return {
    matches: [...matchedUrls].map((url) => candidates.get(url)),
    unresolved: sourceStars.filter((url) => !matchedUrls.has(url))
  };
}
