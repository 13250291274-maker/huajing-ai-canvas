const assert = require("node:assert/strict");
const test = require("node:test");

let composeMaskedCandidatePixels;

test.before(async () => {
  ({ composeMaskedCandidatePixels } = await import("../renderer/canvas/workbench/domain/selectionComposition.mjs"));
  assert.equal(typeof composeMaskedCandidatePixels, "function");
});

function pixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set(color, offset);
  return { width, height, data };
}

test("preserves original pixels outside the saved source-coordinate mask", async () => {
  const source = pixels(3, 1, [10, 20, 30, 255]);
  const candidate = pixels(2, 1, [200, 100, 50, 255]);
  const result = composeMaskedCandidatePixels({
    source,
    candidate,
    candidateRect: { x: 1, y: 0, width: 2, height: 1 },
    mask: Uint8Array.from([0, 255, 0])
  });
  assert.deepEqual([...result.data.slice(0, 4)], [10, 20, 30, 255]);
  assert.deepEqual([...result.data.slice(4, 8)], [200, 100, 50, 255]);
  assert.deepEqual([...result.data.slice(8, 12)], [10, 20, 30, 255]);
});

test("blends soft selection alpha with correct straight-alpha output", async () => {
  const result = composeMaskedCandidatePixels({
    source: pixels(1, 1, [0, 0, 200, 255]),
    candidate: pixels(1, 1, [200, 0, 0, 255]),
    candidateRect: { x: 0, y: 0, width: 1, height: 1 },
    mask: Uint8Array.from([128])
  });
  assert.deepEqual([...result.data], [100, 0, 100, 255]);
});

test("keeps transparent candidate pixels from producing black fringes", async () => {
  const source = pixels(1, 1, [37, 91, 143, 255]);
  const result = composeMaskedCandidatePixels({
    source,
    candidate: pixels(1, 1, [0, 0, 0, 0]),
    candidateRect: { x: 0, y: 0, width: 1, height: 1 },
    mask: Uint8Array.from([255])
  });
  assert.deepEqual([...result.data], [...source.data]);
});

test("rejects candidate dimensions that would require an implicit resize", () => {
  assert.throws(() => composeMaskedCandidatePixels({
    source: pixels(2, 2, [0, 0, 0, 255]),
    candidate: pixels(1, 1, [255, 0, 0, 255]),
    candidateRect: { x: 0, y: 0, width: 2, height: 2 },
    mask: new Uint8Array(4).fill(255)
  }), /尺寸.*完全一致|不.*缩放/);
});

test("rejects malformed masks, out-of-bounds rectangles, and excessive output sizes", () => {
  const base = {
    source: pixels(2, 2, [0, 0, 0, 255]),
    candidate: pixels(1, 1, [255, 0, 0, 255]),
    candidateRect: { x: 0, y: 0, width: 1, height: 1 },
    mask: new Uint8Array(4)
  };
  assert.throws(() => composeMaskedCandidatePixels({ ...base, mask: new Uint8Array(3) }), /掩码/);
  assert.throws(() => composeMaskedCandidatePixels({ ...base, candidateRect: { x: 2, y: 0, width: 1, height: 1 } }), /源图范围/);
  assert.throws(() => composeMaskedCandidatePixels({ ...base, maxOutputPixels: 3 }), /像素/);
});
