const assert = require("node:assert/strict");
const test = require("node:test");

let createSelectionRefinementPlan;
test.before(async () => {
  ({ createSelectionRefinementPlan } = await import("../renderer/canvas/workbench/domain/selectionRefinementPlan.mjs"));
});

test("plans one generated selection tile and original-only tiles that cover the source", () => {
  const alpha = new Uint8Array(8 * 6);
  alpha[2 * 8 + 3] = 255;
  alpha[3 * 8 + 4] = 128;
  const plan = createSelectionRefinementPlan({ sourceWidth: 8, sourceHeight: 6, alphaMask: alpha, contextPixels: 1 });

  assert.deepEqual(plan.selectionRect, { x: 3, y: 2, width: 2, height: 2 });
  assert.deepEqual(plan.expandedRect, { x: 2, y: 1, width: 4, height: 4 });
  assert.equal(plan.tiles.length, 5);
  assert.equal(plan.tiles.filter((tile) => tile.selectedForRun).length, 1);
  assert.deepEqual(plan.tiles[0], {
    tileId: "selection",
    selectedForRun: true,
    selection: { candidateAssetId: null, keepOriginal: false },
    coreRect: { x: 3, y: 2, width: 2, height: 2 },
    expandedRect: { x: 2, y: 1, width: 4, height: 4 },
    contentRect: { x: 1, y: 1, width: 2, height: 2 }
  });
  assert.equal(plan.tiles.filter((tile) => !tile.selectedForRun).every((tile) => tile.selection.keepOriginal), true);
  assert.equal(plan.coveredPixels, 48);
});

test("clips context at image edges and preserves soft mask values", () => {
  const alpha = new Uint8Array(5 * 4);
  alpha[0] = 37;
  const plan = createSelectionRefinementPlan({ sourceWidth: 5, sourceHeight: 4, alphaMask: alpha, contextPixels: 8 });

  assert.deepEqual(plan.selectionRect, { x: 0, y: 0, width: 1, height: 1 });
  assert.deepEqual(plan.expandedRect, { x: 0, y: 0, width: 5, height: 4 });
  assert.deepEqual([...plan.alphaMask], [...alpha]);
  assert.equal(plan.alphaMask[0], 37);
  assert.equal(plan.tiles.filter((tile) => tile.selectedForRun).length, 1);
});

test("rejects empty or malformed masks, bad context, and pixel limit excess", () => {
  assert.throws(() => createSelectionRefinementPlan({ sourceWidth: 2, sourceHeight: 2, alphaMask: new Uint8Array(4) }), /没有选区/);
  assert.throws(() => createSelectionRefinementPlan({ sourceWidth: 2, sourceHeight: 2, alphaMask: new Uint8Array(3) }), /长度/);
  assert.throws(() => createSelectionRefinementPlan({ sourceWidth: 2, sourceHeight: 2, alphaMask: Uint8Array.from([255, 0, 0, 0]), contextPixels: -1 }), /上下文/);
  assert.throws(() => createSelectionRefinementPlan({ sourceWidth: 5000, sourceHeight: 5000, alphaMask: new Uint8Array(1) }), /像素/);
});

