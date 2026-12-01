const assert = require("node:assert/strict");
const test = require("node:test");

let buildRefinementGeometry;

test.before(async () => {
  ({ buildRefinementGeometry } = await import("../renderer/canvas/workbench/domain/refinementGeometry.mjs"));
  assert.equal(typeof buildRefinementGeometry, "function", "模块必须导出 buildRefinementGeometry");
});

test("calculates the r2c2 core and overlap geometry from the source pixels", () => {
  const result = buildRefinementGeometry({ sourceWidth: 4097, sourceHeight: 3073, rows: 2, cols: 3, overlap: 32 });
  const tile = result.tiles.find(({ tileId }) => tileId === "r2c2");

  assert.deepEqual(tile, {
    tileId: "r2c2",
    row: 1,
    column: 1,
    coreRect: { x: 1365, y: 1536, width: 1366, height: 1537 },
    expandedRect: { x: 1333, y: 1504, width: 1430, height: 1569 },
    contentRect: { x: 32, y: 32, width: 1366, height: 1537 }
  });
});

test("partitions every source pixel exactly once when overlap is zero", () => {
  const width = 10;
  const height = 7;
  const result = buildRefinementGeometry({ sourceWidth: width, sourceHeight: height, rows: 3, cols: 4 });
  const coverage = new Uint8Array(width * height);

  for (const { coreRect } of result.tiles) {
    for (let y = coreRect.y; y < coreRect.y + coreRect.height; y += 1) {
      for (let x = coreRect.x; x < coreRect.x + coreRect.width; x += 1) {
        coverage[y * width + x] += 1;
      }
    }
  }

  assert.deepEqual([...coverage], Array(width * height).fill(1));
  assert.deepEqual(result.tiles.map(({ expandedRect }) => expandedRect), result.tiles.map(({ coreRect }) => coreRect));
});

test("returns stable row-major tile identifiers and default settings", () => {
  const args = { sourceWidth: 9, sourceHeight: 5 };
  const first = buildRefinementGeometry(args);
  const second = buildRefinementGeometry(args);

  assert.equal(first.rows, 2);
  assert.equal(first.cols, 2);
  assert.equal(first.overlap, 0);
  assert.deepEqual(first.tiles.map(({ tileId, row, column }) => [tileId, row, column]), [
    ["r1c1", 0, 0],
    ["r1c2", 0, 1],
    ["r2c1", 1, 0],
    ["r2c2", 1, 1]
  ]);
  assert.deepEqual(second, first);
});

test("keeps boundaries exact for maximum safe integer dimensions", () => {
  const result = buildRefinementGeometry({
    sourceWidth: Number.MAX_SAFE_INTEGER,
    sourceHeight: 1,
    rows: 1,
    cols: 3
  });

  assert.deepEqual(result.tiles.map(({ coreRect }) => coreRect), [
    { x: 0, y: 0, width: 3002399751580330, height: 1 },
    { x: 3002399751580330, y: 0, width: 3002399751580330, height: 1 },
    { x: 6004799503160660, y: 0, width: 3002399751580331, height: 1 }
  ]);
});

test("clips overlap at all source edges and reports the core offset inside each expanded tile", () => {
  const result = buildRefinementGeometry({ sourceWidth: 5, sourceHeight: 3, rows: 2, cols: 2, overlap: 2 });

  assert.deepEqual(result.tiles[0], {
    tileId: "r1c1",
    row: 0,
    column: 0,
    coreRect: { x: 0, y: 0, width: 2, height: 1 },
    expandedRect: { x: 0, y: 0, width: 4, height: 3 },
    contentRect: { x: 0, y: 0, width: 2, height: 1 }
  });
  assert.deepEqual(result.tiles[3], {
    tileId: "r2c2",
    row: 1,
    column: 1,
    coreRect: { x: 2, y: 1, width: 3, height: 2 },
    expandedRect: { x: 0, y: 0, width: 5, height: 3 },
    contentRect: { x: 2, y: 1, width: 3, height: 2 }
  });
});

test("rejects invalid dimensions, grid sizes, cell counts, and overlaps with readable errors", () => {
  const invalidInputs = [
    { sourceWidth: 0, sourceHeight: 1 },
    { sourceWidth: -1, sourceHeight: 1 },
    { sourceWidth: 1.5, sourceHeight: 1 },
    { sourceWidth: Number.NaN, sourceHeight: 1 },
    { sourceWidth: Number.POSITIVE_INFINITY, sourceHeight: 1 },
    { sourceWidth: Number.MAX_SAFE_INTEGER + 1, sourceHeight: 1 },
    { sourceWidth: 1, sourceHeight: 0 },
    { sourceWidth: 1, sourceHeight: Number.MAX_SAFE_INTEGER + 1 },
    { sourceWidth: 1, sourceHeight: 1, rows: 0 },
    { sourceWidth: 1, sourceHeight: 1, rows: 11 },
    { sourceWidth: 1, sourceHeight: 1, rows: 1.5 },
    { sourceWidth: 1, sourceHeight: 1, cols: 0 },
    { sourceWidth: 1, sourceHeight: 1, cols: 11 },
    { sourceWidth: 1, sourceHeight: 1, cols: Number.NaN },
    { sourceWidth: 1, sourceHeight: 1, rows: 5, cols: 4 },
    { sourceWidth: 1, sourceHeight: 1, overlap: -1 },
    { sourceWidth: 1, sourceHeight: 1, overlap: 4097 },
    { sourceWidth: 1, sourceHeight: 1, overlap: 1.5 },
    { sourceWidth: 1, sourceHeight: 1, overlap: Number.NaN }
  ];

  for (const input of invalidInputs) {
    assert.throws(() => buildRefinementGeometry(input), (error) => {
      assert.ok(error instanceof TypeError || error instanceof RangeError);
      assert.match(error.message, /[\u4e00-\u9fff]/);
      return true;
    });
  }
});

test("accepts at most sixteen tiles and rejects a larger grid", () => {
  const result = buildRefinementGeometry({ sourceWidth: 16, sourceHeight: 16, rows: 4, cols: 4 });
  assert.equal(result.tiles.length, 16);

  assert.throws(
    () => buildRefinementGeometry({ sourceWidth: 20, sourceHeight: 20, rows: 4, cols: 5 }),
    (error) => error instanceof RangeError && /16/.test(error.message)
  );
});

test("rejects grids that would produce a core tile smaller than one pixel", () => {
  assert.throws(
    () => buildRefinementGeometry({ sourceWidth: 1, sourceHeight: 2, rows: 1, cols: 2 }),
    (error) => error instanceof RangeError && /像素/.test(error.message)
  );
  assert.throws(
    () => buildRefinementGeometry({ sourceWidth: 2, sourceHeight: 1, rows: 2, cols: 1 }),
    (error) => error instanceof RangeError && /像素/.test(error.message)
  );
  assert.equal(buildRefinementGeometry({ sourceWidth: 2, sourceHeight: 2, rows: 2, cols: 2 }).tiles.length, 4);
});
