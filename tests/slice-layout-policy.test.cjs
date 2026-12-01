const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const policyPath = path.join(__dirname, "..", "renderer", "canvas", "sliceLayoutPolicy.js");

function loadPolicy() {
  const source = fs.existsSync(policyPath) ? fs.readFileSync(policyPath, "utf8") : "";
  const context = { globalThis: {} };
  vm.runInNewContext(source, context, { filename: "sliceLayoutPolicy.js" });
  return context.globalThis.__jsbSliceLayoutPolicy || {};
}

function file(row, column) {
  return { rect: { row, column, x: column * 100, y: row * 100, width: 100, height: 100 } };
}

const sourceRect = { left: 80, top: 100, right: 400, bottom: 340, width: 320, height: 240 };

test("plans both single and grid slices in one row ordered by source row and column", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.planSliceLayout, "function", "slice layout policy must be available");

  for (const files of [[file(0, 0)], [file(1, 1), file(0, 0), file(1, 0), file(0, 1)]]) {
    const layout = policy.planSliceLayout({ sourceRect, occupiedRects: [], files, sourceWidth: 200, sourceHeight: 200 });
    assert.deepEqual(JSON.parse(JSON.stringify(layout.tiles.map(({ row, column }) => [row, column]))),
      files.length === 1 ? [[0, 0]] : [[0, 0], [0, 1], [1, 0], [1, 1]]);
    assert.equal(new Set(layout.tiles.map(({ slicePoint }) => slicePoint.y)).size, 1);
    assert.ok(layout.tiles.every((tile, index) => index === 0 || tile.slicePoint.x > layout.tiles[index - 1].slicePoint.x));
  }
});

test("places each refinement tile, task, and result in its own row-major horizontal lane", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.planSliceLayout, "function", "slice layout policy must be available");

  const files = [file(1, 0), file(0, 1), file(0, 0), file(1, 1)];
  const layout = policy.planSliceLayout({ sourceRect, occupiedRects: [], files, refinement: true, sourceWidth: 200, sourceHeight: 200 });

  assert.deepEqual(JSON.parse(JSON.stringify(layout.tiles.map(({ row, column }) => [row, column]))), [[0, 0], [0, 1], [1, 0], [1, 1]]);
  assert.ok(layout.tiles.every((tile) => tile.slicePoint.y === tile.taskPoint.y && tile.taskPoint.y === tile.resultPoint.y));
  assert.ok(layout.tiles.every((tile, index) => index === 0 || tile.slicePoint.y > layout.tiles[index - 1].slicePoint.y));
  assert.ok(layout.tiles.every((tile) => tile.slicePoint.x < tile.taskPoint.x && tile.taskPoint.x < tile.resultPoint.x));
  assert.ok(layout.tiles.every((tile) => tile.resultPoint.x === tile.taskPoint.x + 560));
  const rightmostResult = Math.max(...layout.tiles.map(({ resultPoint }) => resultPoint.x + 320));
  assert.ok(layout.compositePoint.x > rightmostResult);
  assert.ok(layout.reservation.bottom >= layout.tiles[layout.tiles.length - 1].resultPoint.y + policy.TASK_HEIGHT);
});

test("keeps a reserved flow position stable when the viewport transform changes", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.clientPointToFlowPoint, "function", "slice layout policy must convert client coordinates to flow coordinates");
  assert.equal(typeof policy.flowPointToClientPoint, "function", "slice layout policy must convert flow coordinates to current client coordinates");

  const reservedClientPoint = { x: 932, y: 814 };
  const planningPane = { left: 52, top: 124 };
  const planningTransform = { scale: 1.25, translateX: -180, translateY: -90 };
  const reservedFlowPoint = policy.clientPointToFlowPoint(reservedClientPoint, planningPane, planningTransform);

  const currentPane = { left: 48, top: 120 };
  const currentTransform = { scale: 0.75, translateX: 240, translateY: -36 };
  const naiveFlowPoint = policy.clientPointToFlowPoint(reservedClientPoint, currentPane, currentTransform);
  const currentClientPoint = policy.flowPointToClientPoint(reservedFlowPoint, currentPane, currentTransform);
  const currentFlowPoint = policy.clientPointToFlowPoint(currentClientPoint, currentPane, currentTransform);

  assert.ok(Math.abs(naiveFlowPoint.x - reservedFlowPoint.x) > 1);
  assert.ok(Math.abs(naiveFlowPoint.y - reservedFlowPoint.y) > 1);
  assert.notDeepEqual(JSON.parse(JSON.stringify(currentClientPoint)), reservedClientPoint);
  assert.ok(Math.abs(currentFlowPoint.x - reservedFlowPoint.x) < 1e-9);
  assert.ok(Math.abs(currentFlowPoint.y - reservedFlowPoint.y) < 1e-9);
});

test("moves the planned new batch around old nodes without overlapping or moving them", () => {
  const policy = loadPolicy();
  assert.equal(typeof policy.planSliceLayout, "function", "slice layout policy must be available");

  const oldNode = { left: 432, top: 1500, right: 1100, bottom: 1700 };
  const layout = policy.planSliceLayout({
    sourceRect,
    occupiedRects: [oldNode],
    files: [file(0, 0), file(0, 1), file(1, 0), file(1, 1)],
    refinement: true,
    sourceWidth: 200,
    sourceHeight: 200
  });
  const region = layout.reservation;

  assert.equal(region.left >= oldNode.right || region.right <= oldNode.left || region.top >= oldNode.bottom || region.bottom <= oldNode.top, true);
  assert.ok(layout.tiles.every((tile) => tile.slicePoint.y === tile.taskPoint.y && tile.taskPoint.y === tile.resultPoint.y));
  assert.ok(layout.tiles.every((tile, index) => index === 0 || tile.slicePoint.y > layout.tiles[index - 1].slicePoint.y));
  assert.equal(JSON.stringify(oldNode), JSON.stringify({ left: 432, top: 1500, right: 1100, bottom: 1700 }));
});
