const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/domain/selectionMaskCodec.mjs");

test("encodes alpha coverage as white PNG pixels and reads alpha back without changes", async () => {
  const { alphaMaskToRgba, rgbaToAlphaMask } = await import(pathToFileURL(modulePath));
  const mask = Uint8Array.from([0, 64, 128, 255]);
  const rgba = alphaMaskToRgba(mask, 2, 2);
  assert.deepEqual([...rgba], [255, 255, 255, 0, 255, 255, 255, 64, 255, 255, 255, 128, 255, 255, 255, 255]);
  assert.deepEqual([...rgbaToAlphaMask(rgba, 2, 2)], [...mask]);
});

test("rejects mask dimensions or packed pixels that do not match", async () => {
  const { alphaMaskToRgba, rgbaToAlphaMask } = await import(pathToFileURL(modulePath));
  assert.throws(() => alphaMaskToRgba(new Uint8Array(3), 2, 2), /长度/);
  assert.throws(() => rgbaToAlphaMask(new Uint8Array(15), 2, 2), /长度/);
});

