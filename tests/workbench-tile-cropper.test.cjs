const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/tileCropper.mjs");

function fakeCanvas({ blob = new Blob(["png"], { type: "image/png" }), failContext = false } = {}) {
  const draws = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return failContext ? null : { drawImage(...args) { draws.push(args); } };
    },
    async convertToBlob() { return blob; }
  };
  return { canvas, draws };
}

test("reads decoded pixel dimensions and closes the temporary bitmap", async () => {
  const { readImageDimensions } = await import(pathToFileURL(modulePath));
  let closed = 0;
  const result = await readImageDimensions(new Blob(["source"], { type: "image/png" }), {
    async createImageBitmap() { return { width: 4097, height: 3073, close() { closed += 1; } }; }
  });
  assert.deepEqual(result, { width: 4097, height: 3073 });
  assert.equal(closed, 1);
});

test("crops the requested source pixels into PNG and releases bitmap and canvas memory", async () => {
  const { createImageTileCropper } = await import(pathToFileURL(modulePath));
  const { canvas, draws } = fakeCanvas();
  let closed = 0;
  class TestCanvas {
    constructor(width, height) { Object.assign(canvas, { width, height }); return canvas; }
  }
  const crop = createImageTileCropper({
    OffscreenCanvasClass: TestCanvas,
    document: null,
    async createImageBitmap() { return { width: 10, height: 8, close() { closed += 1; } }; }
  });
  const result = await crop(new Blob(["source"], { type: "image/png" }), { x: 2, y: 1, width: 4, height: 3 });
  assert.equal(result.type, "image/png");
  assert.deepEqual(draws[0].slice(1), [2, 1, 4, 3, 0, 0, 4, 3]);
  assert.equal(closed, 1);
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});

test("rejects an out-of-bounds tile and still releases its bitmap", async () => {
  const { createImageTileCropper } = await import(pathToFileURL(modulePath));
  const { canvas } = fakeCanvas();
  class TestCanvas { constructor() { return canvas; } }
  let closed = 0;
  const crop = createImageTileCropper({
    OffscreenCanvasClass: TestCanvas,
    document: null,
    async createImageBitmap() { return { width: 3, height: 3, close() { closed += 1; } }; }
  });
  await assert.rejects(crop(new Blob(["source"], { type: "image/png" }), { x: 2, y: 0, width: 2, height: 2 }), /超出原图/);
  assert.equal(closed, 1);
});

test("rejects invalid files, coordinates, and unavailable canvas contexts", async () => {
  const { createImageTileCropper } = await import(pathToFileURL(modulePath));
  const blob = new Blob(["source"], { type: "image/png" });
  const { canvas } = fakeCanvas({ failContext: true });
  class TestCanvas { constructor() { return canvas; } }
  const crop = createImageTileCropper({
    OffscreenCanvasClass: TestCanvas,
    document: null,
    async createImageBitmap() { return { width: 4, height: 4, close() {} }; }
  });
  await assert.rejects(crop(new Blob(["not an image"]), { x: 0, y: 0, width: 1, height: 1 }), /图片文件/);
  await assert.rejects(crop(blob, { x: -1, y: 0, width: 1, height: 1 }), /有效像素/);
  await assert.rejects(crop(blob, { x: 0, y: 0, width: 1, height: 1 }), /无法裁切/);
});
