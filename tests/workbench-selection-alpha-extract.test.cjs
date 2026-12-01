const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadModule() {
  const modPath = path.join(__dirname, '..', 'renderer', 'canvas', 'workbench', 'domain', 'selectionAlphaExtract.mjs');
  return import(pathToFileURL(modPath).href);
}

test('extractStraightAlphaSelection crops exact rect, zeroes outside mask, and preserves straight-alpha RGB', async () => {
  const { extractStraightAlphaSelection } = await loadModule();
  // 4x4 RGBA image, semi-transparent pure red edge pixels (straight alpha: 255, 0, 0, 128)
  const sourceWidth = 4;
  const sourceHeight = 4;
  const sourceRgba = new Uint8ClampedArray(sourceWidth * sourceHeight * 4);
  const alphaMask = new Uint8Array(sourceWidth * sourceHeight);

  // Fill pixel (1,1) as interior opaque cyan (0, 255, 255, 255), mask=255
  const setPixel = (x, y, r, g, b, a, maskVal) => {
    const idx = (y * sourceWidth + x) * 4;
    sourceRgba[idx] = r;
    sourceRgba[idx + 1] = g;
    sourceRgba[idx + 2] = b;
    sourceRgba[idx + 3] = a;
    alphaMask[y * sourceWidth + x] = maskVal;
  };
  setPixel(1, 1, 0, 255, 255, 255, 255);
  // Edge pixel (2,1): straight-alpha white (255, 255, 255) with mask feather 128
  setPixel(2, 1, 255, 255, 255, 255, 128);
  // Outside mask pixel (1,2): mask=0 even though sourceRgba has color
  setPixel(1, 2, 10, 20, 30, 255, 0);
  // Lower alpha in sourceRgba capped by mask (2,2): srcAlpha=90, mask=200 => outAlpha=90
  setPixel(2, 2, 200, 100, 50, 90, 200);

  const result = extractStraightAlphaSelection({
    sourceRgba,
    sourceWidth,
    sourceHeight,
    selectionRect: { x: 1, y: 1, width: 2, height: 2 },
    alphaMask
  });

  assert.equal(result.width, 2);
  assert.equal(result.height, 2);
  assert.deepEqual(result.placement, {
    left: 1,
    top: 1,
    width: 2,
    height: 2,
    docWidth: 4,
    docHeight: 4
  });

  const out = result.rgba;
  // (0,0) -> (1,1)
  assert.deepEqual(Array.from(out.slice(0, 4)), [0, 255, 255, 255]);
  // (1,0) -> (2,1): RGB stays pure (255,255,255) without premultiplied dark haloing!
  assert.deepEqual(Array.from(out.slice(4, 8)), [255, 255, 255, 128]);
  // (0,1) -> (1,2): mask=0 => RGBA [0,0,0,0]
  assert.deepEqual(Array.from(out.slice(8, 12)), [0, 0, 0, 0]);
  // (1,1) -> (2,2): alpha = min(90, 200) = 90
  assert.deepEqual(Array.from(out.slice(12, 16)), [200, 100, 50, 90]);
});

test('extractStraightAlphaSelection validates out-of-bounds rects and mismatched buffers', async () => {
  const { extractStraightAlphaSelection } = await loadModule();
  const sourceRgba = new Uint8ClampedArray(16 * 4);
  const alphaMask = new Uint8Array(16);

  assert.throws(() => extractStraightAlphaSelection({
    sourceRgba,
    sourceWidth: 4,
    sourceHeight: 4,
    selectionRect: { x: 2, y: 2, width: 3, height: 2 },
    alphaMask
  }), /超出源图像素边界/);

  assert.throws(() => extractStraightAlphaSelection({
    sourceRgba: new Uint8ClampedArray(4),
    sourceWidth: 4,
    sourceHeight: 4,
    selectionRect: { x: 0, y: 0, width: 2, height: 2 },
    alphaMask
  }), /RGBA/);

  assert.throws(() => extractStraightAlphaSelection({
    sourceRgba,
    sourceWidth: 4,
    sourceHeight: 4,
    selectionRect: { x: 0, y: 0, width: 2, height: 2 },
    alphaMask: new Uint8Array(4)
  }), /Alpha/);
});
