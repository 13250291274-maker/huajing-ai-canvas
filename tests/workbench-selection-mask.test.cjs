const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/domain/selectionMask.mjs");

async function loadKernel() {
  assert.ok(fs.existsSync(modulePath), "selection mask kernel must exist before its behavior can be checked");
  return import(pathToFileURL(modulePath));
}

test("creates a source-sized Uint8Array alpha mask and clips brush strokes at image edges", async () => {
  const { SelectionMask } = await loadKernel();
  const selection = new SelectionMask(4, 3);

  selection.paintStroke([{ x: -1, y: 1.5 }, { x: 1.5, y: 1.5 }], { size: 1.5, hardness: 1 });
  const mask = selection.toAlphaMask();

  assert.ok(mask instanceof Uint8Array);
  assert.equal(mask.length, 12);
  assert.ok(mask[1 * 4] > 0, "stroke should reach the first source pixel");
  assert.equal(mask[0], 0, "stroke must not wrap or bleed above the image");
  assert.equal(mask[1 * 4 + 3], 0, "stroke must not wrap past the right edge");
});

test("brush hardness creates intermediate alpha on a soft edge", async () => {
  const { SelectionMask } = await loadKernel();
  const selection = new SelectionMask(9, 9);

  selection.paintStroke([{ x: 4.5, y: 4.5 }], { size: 6, hardness: 0, opacity: 1 });
  const mask = selection.toAlphaMask();

  assert.equal(mask[4 * 9 + 4], 255);
  assert.ok(mask[4 * 9 + 2] > 0 && mask[4 * 9 + 2] < 255);
  assert.equal(mask[4 * 9 + 1], 0);
});

test("eraser removes selection alpha and undo restores it", async () => {
  const { SelectionMask } = await loadKernel();
  const selection = new SelectionMask(5, 5);

  selection.paintRectangle({ x: 0, y: 0, width: 5, height: 5 });
  selection.paintStroke([{ x: 2.5, y: 2.5 }], { mode: "erase", size: 2, hardness: 1 });
  assert.equal(selection.toAlphaMask()[2 * 5 + 2], 0);

  assert.equal(selection.undo(), true);
  assert.equal(selection.toAlphaMask()[2 * 5 + 2], 255);
});

test("fills a pixel-aligned rectangle and clips its out-of-bounds portion", async () => {
  const { SelectionMask } = await loadKernel();
  const selection = new SelectionMask(5, 4);

  selection.paintRectangle({ x: -1, y: 1, width: 4, height: 2 });
  const mask = selection.toAlphaMask();

  assert.deepEqual([...mask], [
    0, 0, 0, 0, 0,
    255, 255, 255, 0, 0,
    255, 255, 255, 0, 0,
    0, 0, 0, 0, 0
  ]);
});

test("undo and redo move a rectangle action between history stacks", async () => {
  const { SelectionMask } = await loadKernel();
  const selection = new SelectionMask(3, 2);
  const empty = [...selection.toAlphaMask()];

  selection.paintRectangle({ x: 1, y: 0, width: 1, height: 2 });
  const filled = [...selection.toAlphaMask()];
  assert.equal(selection.undo(), true);
  assert.deepEqual([...selection.toAlphaMask()], empty);
  assert.equal(selection.redo(), true);
  assert.deepEqual([...selection.toAlphaMask()], filled);
  assert.equal(selection.redo(), false);
});

test("maps viewport coordinates through scale and pan to stable source pixel indices", async () => {
  const { SelectionMask, viewportToPixel } = await loadKernel();
  const viewport = { scale: 2, offsetX: 5, offsetY: 1 };
  const mapped = viewportToPixel({ x: 25.9, y: 17.4 }, viewport);

  assert.deepEqual(mapped, { x: 10.5, y: 8.5 });
  const selection = new SelectionMask(12, 10);
  selection.paintStroke([mapped], { size: 1 });
  const mask = selection.toAlphaMask();
  assert.equal(mask[8 * 12 + 10], 255);
  assert.equal(mask[8 * 12 + 9], 0);
  assert.equal(mask[7 * 12 + 10], 0);
});

test("rejects invalid dimensions, brush settings, points, rectangles, and viewport transforms", async () => {
  const { SelectionMask, viewportToPixel } = await loadKernel();

  assert.throws(() => new SelectionMask(0, 4));
  assert.throws(() => new SelectionMask(16_384, 1_025), /pixel|memory|像素|内存/i);
  const selection = new SelectionMask(4, 4);
  const sparsePoints = new Array(2);
  sparsePoints[1] = { x: 2.5, y: 2.5 };
  const sparseSelection = new SelectionMask(4, 4);
  assert.throws(() => sparseSelection.paintStroke(sparsePoints, { size: 1 }));
  assert.deepEqual([...sparseSelection.toAlphaMask()], new Array(16).fill(0));
  assert.throws(() => selection.paintStroke([{ x: Number.NaN, y: 1 }], { size: 2 }));
  assert.throws(() => selection.paintStroke([{ x: 1, y: 1 }], { size: 0 }));
  assert.throws(() => selection.paintStroke([{ x: 1, y: 1 }], { opacity: 1.1 }));
  assert.throws(() => selection.paintStroke([{ x: 1, y: 1 }], { hardness: -0.1 }));
  assert.throws(() => selection.paintStroke([{ x: 1, y: 1 }], { mode: "paint" }));
  assert.throws(() => selection.paintRectangle({ x: 0, y: 0, width: -1, height: 2 }));
  assert.throws(() => viewportToPixel({ x: 1, y: 1 }, { scale: 0, offsetX: 0, offsetY: 0 }));
});


