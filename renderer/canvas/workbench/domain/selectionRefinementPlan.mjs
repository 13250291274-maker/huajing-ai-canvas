const DEFAULT_MAX_SOURCE_PIXELS = 16_000_000;
const MAX_CONTEXT_PIXELS = 4096;

function positiveDimension(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${label}必须是正整数。`);
}

function rectangle(x, y, width, height) {
  return { x, y, width, height };
}

function freezeTile(tile) {
  return Object.freeze({
    ...tile,
    coreRect: Object.freeze({ ...tile.coreRect }),
    expandedRect: Object.freeze({ ...tile.expandedRect }),
    contentRect: Object.freeze({ ...tile.contentRect }),
    selection: Object.freeze({ ...tile.selection })
  });
}

export function createSelectionRefinementPlan({
  sourceWidth,
  sourceHeight,
  alphaMask,
  contextPixels = 128,
  maxSourcePixels = DEFAULT_MAX_SOURCE_PIXELS
} = {}) {
  positiveDimension(sourceWidth, "源图宽度");
  positiveDimension(sourceHeight, "源图高度");
  positiveDimension(maxSourcePixels, "源图像素上限");
  if (!Number.isSafeInteger(contextPixels) || contextPixels < 0 || contextPixels > MAX_CONTEXT_PIXELS) {
    throw new RangeError(`上下文像素必须在 0 到 ${MAX_CONTEXT_PIXELS} 之间。`);
  }
  const pixelCount = BigInt(sourceWidth) * BigInt(sourceHeight);
  if (pixelCount > BigInt(maxSourcePixels)) throw new RangeError(`源图像素超过限制 ${maxSourcePixels}。`);
  if (!(alphaMask instanceof Uint8Array || alphaMask instanceof Uint8ClampedArray)
    || BigInt(alphaMask.length) !== pixelCount) {
    throw new RangeError("选区掩码长度必须与源图像素数一致。");
  }

  let left = sourceWidth;
  let top = sourceHeight;
  let right = -1;
  let bottom = -1;
  let selectedPixelCount = 0;
  for (let index = 0; index < alphaMask.length; index += 1) {
    if (alphaMask[index] === 0) continue;
    selectedPixelCount += 1;
    const x = index % sourceWidth;
    const y = Math.floor(index / sourceWidth);
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  if (selectedPixelCount === 0) throw new RangeError("画布上还没有选区。");

  const selectionRect = rectangle(left, top, right - left + 1, bottom - top + 1);
  const expandedLeft = Math.max(0, left - contextPixels);
  const expandedTop = Math.max(0, top - contextPixels);
  const expandedRight = Math.min(sourceWidth, right + 1 + contextPixels);
  const expandedBottom = Math.min(sourceHeight, bottom + 1 + contextPixels);
  const expandedRect = rectangle(expandedLeft, expandedTop, expandedRight - expandedLeft, expandedBottom - expandedTop);
  const tiles = [freezeTile({
    tileId: "selection",
    selectedForRun: true,
    selection: { candidateAssetId: null, keepOriginal: false },
    coreRect: selectionRect,
    expandedRect,
    contentRect: rectangle(selectionRect.x - expandedRect.x, selectionRect.y - expandedRect.y, selectionRect.width, selectionRect.height)
  })];

  const originals = [
    ["original-top", rectangle(0, 0, sourceWidth, selectionRect.y)],
    ["original-bottom", rectangle(0, selectionRect.y + selectionRect.height, sourceWidth, sourceHeight - selectionRect.y - selectionRect.height)],
    ["original-left", rectangle(0, selectionRect.y, selectionRect.x, selectionRect.height)],
    ["original-right", rectangle(selectionRect.x + selectionRect.width, selectionRect.y,
      sourceWidth - selectionRect.x - selectionRect.width, selectionRect.height)]
  ];
  for (const [tileId, coreRect] of originals) {
    if (coreRect.width < 1 || coreRect.height < 1) continue;
    tiles.push(freezeTile({
      tileId,
      selectedForRun: false,
      selection: { candidateAssetId: null, keepOriginal: true },
      coreRect,
      expandedRect: { ...coreRect },
      contentRect: rectangle(0, 0, coreRect.width, coreRect.height)
    }));
  }

  const coveredPixels = tiles.reduce((sum, tile) => sum + tile.coreRect.width * tile.coreRect.height, 0);
  if (coveredPixels !== Number(pixelCount)) throw new Error("局部精修分块没有完整覆盖源图。");
  return Object.freeze({
    sourceWidth,
    sourceHeight,
    selectedPixelCount,
    selectionRect: Object.freeze(selectionRect),
    expandedRect: Object.freeze(expandedRect),
    alphaMask: new Uint8Array(alphaMask),
    tiles: Object.freeze(tiles),
    coveredPixels
  });
}

export { DEFAULT_MAX_SOURCE_PIXELS, MAX_CONTEXT_PIXELS };
