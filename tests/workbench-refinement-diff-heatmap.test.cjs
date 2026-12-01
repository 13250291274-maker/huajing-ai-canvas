const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const moduleUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/refinementDiffHeatmap.mjs")).href;

test("identical images produce zero hot pixels and zero tile diff stats", async () => {
  const { computePixelDiffHeatmap } = await import(moduleUrl);
  const rgba = new Uint8ClampedArray([
    100, 120, 140, 255, 80, 90, 100, 255,
    50, 60, 70, 255, 10, 20, 30, 255
  ]);
  const res = computePixelDiffHeatmap({
    sourceRgba: rgba,
    composedRgba: new Uint8ClampedArray(rgba),
    width: 2,
    height: 2,
    threshold: 10,
    tiles: [{ tileId: "r1c1", coreRect: { x: 0, y: 0, width: 2, height: 2 } }]
  });
  assert.equal(res.hotPixelCount, 0);
  assert.equal(res.hotPixelRatio, 0);
  assert.equal(res.maxDiff, 0);
  assert.equal(res.tileDiffStats.length, 1);
  assert.equal(res.tileDiffStats[0].maxDiff, 0);
  assert.equal(res.heatmapRgba[3], 0);
});

test("localized color shift triggers heatmap and ranks offending tile first", async () => {
  const { computePixelDiffHeatmap } = await import(moduleUrl);
  const source = new Uint8ClampedArray(4 * 2 * 4);
  const composed = new Uint8ClampedArray(4 * 2 * 4);
  for (let i = 0; i < 8; i += 1) {
    source[i * 4] = 50;
    source[i * 4 + 1] = 50;
    source[i * 4 + 2] = 50;
    source[i * 4 + 3] = 255;
    composed[i * 4] = 50;
    composed[i * 4 + 1] = 50;
    composed[i * 4 + 2] = 50;
    composed[i * 4 + 3] = 255;
  }
  // Introduce large diff in right tile (x >= 2)
  composed[2 * 4] = 250;
  composed[2 * 4 + 1] = 200;
  composed[2 * 4 + 2] = 180;

  const res = computePixelDiffHeatmap({
    sourceRgba: source,
    composedRgba: composed,
    width: 4,
    height: 2,
    threshold: 16,
    tiles: [
      { tileId: "r1c1", coreRect: { x: 0, y: 0, width: 2, height: 2 } },
      { tileId: "r1c2", coreRect: { x: 2, y: 0, width: 2, height: 2 } },
      { tileId: "original-top", coreRect: { x: 0, y: 0, width: 2, height: 1 } }
    ]
  });
  assert.equal(res.hotPixelCount, 1);
  assert.equal(res.tileDiffStats.length, 2);
  assert.equal(res.tileDiffStats[0].tileId, "r1c2");
  assert.ok(res.tileDiffStats[0].maxDiff > 100);
  assert.ok(res.heatmapRgba[2 * 4 + 3] > 0);
});

test("computeScaledDimensions clamps longest edge and rejects invalid dimensions", async () => {
  const { computeScaledDimensions, computePixelDiffHeatmap, MAX_DIFF_PIXELS } = await import(moduleUrl);
  const scaled = computeScaledDimensions(4096, 2048, 2048);
  assert.deepEqual(scaled, { width: 2048, height: 1024, scaleX: 0.5, scaleY: 0.5 });
  assert.throws(() => computeScaledDimensions(0, 100), RangeError);
  assert.throws(() => computePixelDiffHeatmap({
    sourceRgba: new Uint8ClampedArray(16),
    composedRgba: new Uint8ClampedArray(16),
    width: 4096,
    height: 4096
  }), new RegExp(String(MAX_DIFF_PIXELS)));
});
