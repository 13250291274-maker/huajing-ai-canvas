'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const ICO_PATH = path.join(ROOT, 'icon.ico');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SOURCES = [
  ['renderer/canvas/icon-16.png', 16],
  ['renderer/canvas/icon-32.png', 32],
  ['renderer/canvas/icon-48.png', 48],
  ['renderer/canvas/icon-128.png', 128],
  ['icon-256.png', 256]
];

function readIcoEntries(buffer) {
  assert.equal(buffer.readUInt16LE(0), 0, 'ICO reserved field must be zero');
  assert.equal(buffer.readUInt16LE(2), 1, 'ICO type must be 1');

  const count = buffer.readUInt16LE(4);
  const entries = [];
  for (let index = 0; index < count; index += 1) {
    const offset = 6 + index * 16;
    const width = buffer[offset] || 256;
    const height = buffer[offset + 1] || 256;
    const bytesInRes = buffer.readUInt32LE(offset + 8);
    const imageOffset = buffer.readUInt32LE(offset + 12);
    entries.push({
      width,
      height,
      colorCount: buffer[offset + 2],
      reserved: buffer[offset + 3],
      planes: buffer.readUInt16LE(offset + 4),
      bitCount: buffer.readUInt16LE(offset + 6),
      bytesInRes,
      imageOffset,
      payload: buffer.subarray(imageOffset, imageOffset + bytesInRes)
    });
  }
  return { count, entries };
}

function legacyDibSummary(payload) {
  if (payload.length < 40 || payload.readUInt32LE(0) !== 40) return 'unknown payload';
  const width = payload.readInt32LE(4);
  const height = Math.abs(payload.readInt32LE(8)) / 2;
  const bits = payload.readUInt16LE(14);
  if (bits !== 32 || !Number.isInteger(height)) return `DIB ${width}x${height * 2}, ${bits}bpp`;

  const rowBytes = Math.ceil((Math.abs(width) * bits) / 32) * 4;
  const xorBytes = rowBytes * height;
  const andRowBytes = Math.ceil(Math.abs(width) / 32) * 4;
  const andStart = 40 + xorBytes;
  let alphaNonZero = 0;
  let andOnBits = 0;
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < Math.abs(width); column += 1) {
      if (payload[40 + row * rowBytes + column * 4 + 3] !== 0) alphaNonZero += 1;
      const maskByte = payload[andStart + row * andRowBytes + (column >> 3)];
      if (maskByte & (0x80 >> (column & 7))) andOnBits += 1;
    }
  }
  return `legacy DIB ${Math.abs(width)}x${height}, alphaNonZero=${alphaNonZero}, AND-on bits=${andOnBits}`;
}

test('root Windows ICO is PNG-compressed and embeds each source PNG byte-for-byte', () => {
  const ico = fs.readFileSync(ICO_PATH);
  const { count, entries } = readIcoEntries(ico);
  assert.equal(count, SOURCES.length, 'ICO must contain one frame for each required size');

  SOURCES.forEach(([sourceName, size], index) => {
    const source = fs.readFileSync(path.join(ROOT, sourceName));
    const entry = entries[index];

    assert.deepEqual(
      { width: entry.width, height: entry.height },
      { width: size, height: size },
      `ICO frame ${index + 1} must be ${size}x${size}`
    );
    assert.equal(entry.colorCount, 0, `ICO frame ${size} color count must be zero`);
    assert.equal(entry.reserved, 0, `ICO frame ${size} reserved byte must be zero`);
    assert.equal(entry.planes, 1, `ICO frame ${size} planes must be one`);
    assert.equal(entry.bitCount, 32, `ICO frame ${size} bit depth must be 32`);
    assert.equal(
      entry.payload.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE),
      true,
      `ICO frame ${size} must be PNG-compressed; ${legacyDibSummary(entry.payload)}`
    );
    assert.equal(entry.bytesInRes, source.length, `ICO frame ${size} size must match ${sourceName}`);
    assert.deepEqual(entry.payload, source, `ICO frame ${size} must match ${sourceName}`);
  });
});
