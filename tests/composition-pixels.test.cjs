const assert = require("node:assert/strict");
const test = require("node:test");

let composeRgbaTiles;

test.before(async () => {
  ({ composeRgbaTiles } = await import("../renderer/canvas/workbench/domain/compositionPixels.mjs"));
  assert.equal(typeof composeRgbaTiles, "function", "模块必须导出 composeRgbaTiles");
});

function makeRect(x, y, width, height) {
  return { x, y, width, height };
}

function makeSolidPixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data.set(color, offset);
  }
  return { width, height, data };
}

function makeGridTiles(width, height, rows, columns, colorAt) {
  const tiles = [];
  const source = new Uint8ClampedArray(width * height * 4);

  for (let row = 0; row < rows; row += 1) {
    const top = Math.floor((row * height) / rows);
    const bottom = Math.floor(((row + 1) * height) / rows);
    for (let column = 0; column < columns; column += 1) {
      const left = Math.floor((column * width) / columns);
      const right = Math.floor(((column + 1) * width) / columns);
      const coreRect = makeRect(left, top, right - left, bottom - top);
      const pixels = new Uint8ClampedArray(coreRect.width * coreRect.height * 4);

      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const color = colorAt(x, y, row, column);
          const sourceOffset = (y * width + x) * 4;
          const tileOffset = ((y - top) * coreRect.width + x - left) * 4;
          source.set(color, sourceOffset);
          pixels.set(color, tileOffset);
        }
      }

      tiles.push({
        tileId: `r${row + 1}c${column + 1}`,
        row,
        column,
        coreRect,
        expandedRect: coreRect,
        rgba: { width: coreRect.width, height: coreRect.height, data: pixels }
      });
    }
  }

  return { tiles, source };
}

function makeContextGrid(width, height, rows, columns, colorForTile) {
  const { tiles } = makeGridTiles(width, height, rows, columns, (_x, _y, row, column) => colorForTile(row, column));
  const expandedRect = makeRect(0, 0, width, height);
  return tiles.map((tile) => ({
    ...tile,
    expandedRect,
    rgba: makeSolidPixels(width, height, colorForTile(tile.row, tile.column))
  }));
}

function pixelAt(image, x, y) {
  const offset = (y * image.width + x) * 4;
  return [...image.data.slice(offset, offset + 4)];
}

test("reconstructs odd-sized 1, 4, 9, and 16 core grids byte-for-byte", async () => {
  for (const [rows, columns] of [[1, 1], [2, 2], [3, 3], [4, 4]]) {
    const { tiles, source } = makeGridTiles(13, 9, rows, columns, (x, y) => [x * 13, y * 23, (x + y) * 7, 255]);
    const result = await composeRgbaTiles({ sourceWidth: 13, sourceHeight: 9, tiles });

    assert.equal(result.width, 13);
    assert.equal(result.height, 9);
    assert.equal(result.mode, "strict");
    assert.ok(result.data instanceof Uint8ClampedArray);
    assert.deepEqual(result.data, source, `${rows}x${columns} core grid must preserve every source pixel`);
  }
});

test("rejects missing core coverage", async () => {
  const { tiles } = makeGridTiles(5, 3, 2, 2, () => [10, 20, 30, 255]);

  await assert.rejects(
    composeRgbaTiles({ sourceWidth: 5, sourceHeight: 3, tiles: tiles.slice(0, 3) }),
    /覆盖/
  );
});

test("rejects more than sixteen candidate tiles", async () => {
  const { tiles } = makeGridTiles(17, 1, 1, 17, () => [10, 20, 30, 255]);

  await assert.rejects(composeRgbaTiles({ sourceWidth: 17, sourceHeight: 1, tiles }), /16/);
});

test("rejects overlapping core coordinates", async () => {
  const tiles = [
    { tileId: "a", row: 0, column: 0, coreRect: makeRect(0, 0, 2, 2), expandedRect: makeRect(0, 0, 2, 2), rgba: makeSolidPixels(2, 2, [0, 0, 0, 255]) },
    { tileId: "b", row: 0, column: 1, coreRect: makeRect(1, 0, 2, 2), expandedRect: makeRect(1, 0, 2, 2), rgba: makeSolidPixels(2, 2, [0, 0, 0, 255]) }
  ];

  await assert.rejects(composeRgbaTiles({ sourceWidth: 3, sourceHeight: 2, tiles }), /重叠/);
});

test("rejects strict tile pixels whose dimensions differ from coreRect", async () => {
  const tiles = [{
    tileId: "only",
    row: 0,
    column: 0,
    coreRect: makeRect(0, 0, 2, 2),
    expandedRect: makeRect(0, 0, 2, 2),
    rgba: makeSolidPixels(1, 2, [80, 90, 100, 255])
  }];

  await assert.rejects(composeRgbaTiles({ sourceWidth: 2, sourceHeight: 2, tiles }), /尺寸/);
});

test("rejects invalid source dimensions and RGBA buffer lengths", async () => {
  const tile = {
    tileId: "only",
    row: 0,
    column: 0,
    coreRect: makeRect(0, 0, 2, 2),
    expandedRect: makeRect(0, 0, 2, 2),
    rgba: { width: 2, height: 2, data: new Uint8ClampedArray(15) }
  };

  await assert.rejects(composeRgbaTiles({ sourceWidth: 0, sourceHeight: 2, tiles: [tile] }), /源图宽度/);
  await assert.rejects(composeRgbaTiles({ sourceWidth: 2, sourceHeight: 2, tiles: [tile] }), /长度/);
});

test("context blending averages overlapping raster bands toward their midpoint", async () => {
  const tiles = makeContextGrid(6, 2, 1, 2, (_row, column) => column === 0 ? [0, 0, 0, 255] : [200, 200, 200, 255]);
  const result = await composeRgbaTiles({ sourceWidth: 6, sourceHeight: 2, tiles, mode: "context", featherWidth: 2 });

  for (const x of [2, 3]) {
    const [red, green, blue] = pixelAt(result, x, 0);
    for (const channel of [red, green, blue]) {
      assert.ok(Math.abs(channel - 100) <= 15, `seam channel ${channel} should be near the 100 midpoint`);
    }
  }
});

test("requires overlapping expanded rectangles in context mode", async () => {
  const { tiles: adjacentTiles } = makeGridTiles(4, 2, 1, 2, () => [40, 50, 60, 255]);
  const { tiles: singleTile } = makeGridTiles(2, 2, 1, 1, () => [40, 50, 60, 255]);

  await assert.rejects(
    composeRgbaTiles({ sourceWidth: 4, sourceHeight: 2, tiles: adjacentTiles, mode: "context", featherWidth: 1 }),
    /expandedRect.*重叠/
  );
  await assert.rejects(
    composeRgbaTiles({ sourceWidth: 2, sourceHeight: 2, tiles: singleTile, mode: "context", featherWidth: 1 }),
    /expandedRect.*重叠/
  );
});

test("normalizes four contributions at a four-tile corner", async () => {
  const colors = [[0, 0, 0, 255], [80, 80, 80, 255], [160, 160, 160, 255], [240, 240, 240, 255]];
  const tiles = makeContextGrid(6, 6, 2, 2, (row, column) => colors[row * 2 + column]);
  const result = await composeRgbaTiles({ sourceWidth: 6, sourceHeight: 6, tiles, mode: "context", featherWidth: 2 });

  assert.deepEqual(pixelAt(result, 3, 3), [137, 137, 137, 255]);
});

test("blends transparent context in premultiplied alpha without a white halo", async () => {
  const tiles = makeContextGrid(4, 2, 1, 2, (_row, column) => column === 0 ? [255, 0, 0, 255] : [255, 255, 255, 0]);
  const result = await composeRgbaTiles({ sourceWidth: 4, sourceHeight: 2, tiles, mode: "context", featherWidth: 2 });
  const [red, green, blue, alpha] = pixelAt(result, 2, 0);

  assert.deepEqual([red, green, blue], [255, 0, 0]);
  assert.ok(alpha > 0 && alpha < 255, `overlap alpha ${alpha} should be partial`);
});

test("keeps source-edge coverage fully weighted", async () => {
  const colors = [[30, 60, 90, 255], [210, 180, 150, 255]];
  const tiles = makeContextGrid(4, 2, 1, 2, (_row, column) => colors[column]).map((tile) => {
    const expandedRect = tile.column === 0 ? makeRect(0, 0, 3, 2) : makeRect(1, 0, 3, 2);
    return {
      ...tile,
      expandedRect,
      rgba: makeSolidPixels(expandedRect.width, expandedRect.height, colors[tile.column])
    };
  });
  const result = await composeRgbaTiles({ sourceWidth: 4, sourceHeight: 2, tiles, mode: "context", featherWidth: 3 });

  assert.deepEqual(pixelAt(result, 0, 0), [30, 60, 90, 255]);
  assert.deepEqual(pixelAt(result, 3, 0), [210, 180, 150, 255]);
});

test("loads context candidates one at a time in tile order", async () => {
  const tiles = makeContextGrid(4, 4, 2, 2, (_row, _column) => [40, 50, 60, 255]);
  const order = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const result = await composeRgbaTiles({
    sourceWidth: 4,
    sourceHeight: 4,
    tiles,
    mode: "context",
    featherWidth: 1,
    loadTilePixels: (tile) => {
      order.push(tile.tileId);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => setTimeout(() => {
        inFlight -= 1;
        resolve(tile.rgba);
      }, 2));
    }
  });

  assert.deepEqual(order, ["r1c1", "r1c2", "r2c1", "r2c2"]);
  assert.equal(maxInFlight, 1);
  assert.deepEqual(pixelAt(result, 0, 0), [40, 50, 60, 255]);
});

test("rejects pixel and working-memory limits before loading candidates", async () => {
  const tiles = makeContextGrid(4, 4, 2, 2, (_row, _column) => [0, 0, 0, 255]);
  let loads = 0;
  const loadTilePixels = (tile) => {
    loads += 1;
    return tile.rgba;
  };

  await assert.rejects(
    composeRgbaTiles({ sourceWidth: 4, sourceHeight: 4, tiles, mode: "context", featherWidth: 1, maxOutputPixels: 15, loadTilePixels }),
    /像素/
  );
  await assert.rejects(
    composeRgbaTiles({ sourceWidth: 4, sourceHeight: 4, tiles, mode: "context", featherWidth: 1, maxWorkingBytes: 447, loadTilePixels }),
    /内存/
  );
  assert.equal(loads, 0);
});

test("requires a positive bounded feather width for context mode", async () => {
  const tiles = makeContextGrid(2, 2, 1, 1, () => [0, 0, 0, 255]);

  await assert.rejects(composeRgbaTiles({ sourceWidth: 2, sourceHeight: 2, tiles, mode: "context" }), /featherWidth/);
  await assert.rejects(composeRgbaTiles({ sourceWidth: 2, sourceHeight: 2, tiles, mode: "context", featherWidth: 4097 }), /featherWidth/);
});

test("rejects context pixels whose dimensions differ from expandedRect", async () => {
  const expandedRect = makeRect(0, 0, 4, 2);
  const tiles = [
    {
      tileId: "left",
      row: 0,
      column: 0,
      coreRect: makeRect(0, 0, 2, 2),
      expandedRect,
      rgba: makeSolidPixels(1, 2, [80, 90, 100, 255])
    },
    {
      tileId: "right",
      row: 0,
      column: 1,
      coreRect: makeRect(2, 0, 2, 2),
      expandedRect,
      rgba: makeSolidPixels(4, 2, [80, 90, 100, 255])
    }
  ];

  await assert.rejects(composeRgbaTiles({ sourceWidth: 4, sourceHeight: 2, tiles, mode: "context", featherWidth: 1 }), /尺寸/);
});

test("reports the estimated peak memory for the largest context tile", async () => {
  const tiles = makeContextGrid(4, 4, 2, 2, (_row, _column) => [100, 110, 120, 255]);
  const result = await composeRgbaTiles({ sourceWidth: 4, sourceHeight: 4, tiles, mode: "context", featherWidth: 1 });

  assert.equal(result.estimatedPeakBytes, 4 * 4 * 4 + 4 * 4 * 5 * 4 + 4 * 4 * 4);
});
