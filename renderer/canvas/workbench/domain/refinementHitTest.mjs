export function isProtectedSelectionTile(job, tile) {
  if (!tile || typeof tile.tileId !== "string") return true;
  if (job?.kind === "selection" && tile.tileId.startsWith("original-")) return true;
  if (tile.selectedForRun === false) return true;
  return false;
}

export function clientToImagePoint({ clientX, clientY, rect, imageWidth, imageHeight } = {}) {
  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height)
    || rect.width <= 0 || rect.height <= 0
    || !Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)
    || imageWidth <= 0 || imageHeight <= 0) {
    return null;
  }
  const relX = (clientX - rect.left) / rect.width;
  const relY = (clientY - rect.top) / rect.height;
  if (!Number.isFinite(relX) || !Number.isFinite(relY) || relX < 0 || relX > 1 || relY < 0 || relY > 1) {
    return null;
  }
  return {
    x: Math.min(imageWidth - 1, Math.max(0, Math.floor(relX * imageWidth))),
    y: Math.min(imageHeight - 1, Math.max(0, Math.floor(relY * imageHeight)))
  };
}

export function hitTestRefinementTile({ x, y, job, tiles } = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(tiles)) return null;
  for (const tile of tiles) {
    if (isProtectedSelectionTile(job, tile)) continue;
    const rect = tile?.coreRect;
    if (!rect) continue;
    if (x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height) {
      return tile;
    }
  }
  return null;
}

export function buildSeamOverlayGeometry({ job, tiles = [], diffStats = [] } = {}) {
  const statsByTileId = new Map(
    (Array.isArray(diffStats) ? diffStats : [])
      .filter((entry) => entry && typeof entry.tileId === "string")
      .map((entry) => [entry.tileId, entry])
  );
  const isSelection = job?.kind === "selection";
  const blocks = [];
  for (const tile of Array.isArray(tiles) ? tiles : []) {
    if (!tile?.coreRect || typeof tile.tileId !== "string") continue;
    const protectedTile = isProtectedSelectionTile(job, tile);
    if (isSelection && protectedTile) continue;
    const rerunAllowed = !protectedTile && ["completed", "failed"].includes(tile.status);
    blocks.push({
      tileId: tile.tileId,
      status: tile.status || "unknown",
      coreRect: tile.coreRect,
      expandedRect: tile.expandedRect || tile.coreRect,
      rerunAllowed,
      diffStat: statsByTileId.get(tile.tileId) || null
    });
  }
  return {
    kind: isSelection ? "selection" : "grid",
    sourceWidth: Number(job?.sourceWidth) || 0,
    sourceHeight: Number(job?.sourceHeight) || 0,
    selectionRect: isSelection && job?.selectionRect ? job.selectionRect : null,
    blocks
  };
}
