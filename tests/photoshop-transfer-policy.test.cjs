const test = require('node:test');
const assert = require('node:assert/strict');
require('../renderer/canvas/photoshopTransferPolicy');
const { appendTransferChunk, createPhotoshopFile, createPhotoshopFileFromChunks, decodeTransferChunk, encodePngBlobChunks, getTransferChunkCount } = globalThis.__jsbPhotoshopTransferPolicy;

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/q0cAAAAASUVORK5CYII=',
  'base64'
);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createLargePngBase64() {
  const png = Buffer.alloc(5 * 1024 * 1024);
  PNG_SIGNATURE.copy(png);
  return png.toString('base64');
}

test('turns an authenticated PNG transfer into a named image File for the canvas paste flow', async () => {
  const file = createPhotoshopFile({
    mimeType: 'image/png',
    filename: 'layer.png',
    data: ONE_PIXEL_PNG.toString('base64')
  });

  assert.equal(file.name, 'layer.png');
  assert.equal(file.type, 'image/png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), ONE_PIXEL_PNG);
});

test('rejects non-PNG and malformed Photoshop transfer payloads', () => {
  assert.throws(() => createPhotoshopFile({ mimeType: 'image/jpeg', filename: 'bad.jpg', data: 'AAAA' }), /PNG/);
  assert.throws(() => createPhotoshopFile({ mimeType: 'image/png', filename: 'bad.png', data: 'not base64' }), /无效/);
});

test('accepts a 5 MiB PNG payload without overflowing the stack', async () => {
  const data = createLargePngBase64();
  const file = createPhotoshopFile({ mimeType: 'image/png', filename: 'large.png', data });

  assert.equal(file.size, 5 * 1024 * 1024);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()).subarray(0, PNG_SIGNATURE.length), PNG_SIGNATURE);
});

test('rejects a large malformed Base64 payload without overflowing the stack', () => {
  const data = createLargePngBase64();
  const malformed = `${data.slice(0, -1)}!`;

  assert.throws(() => createPhotoshopFile({ mimeType: 'image/png', filename: 'bad.png', data: malformed }), /无效/);
});

test('rejects a large payload with a non-PNG signature', () => {
  const data = Buffer.alloc(5 * 1024 * 1024);
  data.fill(0x41);

  assert.throws(() => createPhotoshopFile({
    mimeType: 'image/png',
    filename: 'bad.png',
    data: data.toString('base64')
  }), /不是 PNG/);
});

test('rejects non-canonical Base64 padding bits', () => {
  const doublePadding = Buffer.concat([PNG_SIGNATURE, Buffer.from([0, 0])]).toString('base64');
  const nonCanonicalDoublePadding = `${doublePadding.slice(0, -4)}AB==`;
  assert.throws(() => createPhotoshopFile({ mimeType: 'image/png', filename: 'bad.png', data: nonCanonicalDoublePadding }), /无效/);

  const singlePadding = Buffer.concat([PNG_SIGNATURE, Buffer.from([0, 0, 0])]).toString('base64');
  const nonCanonicalSinglePadding = `${singlePadding.slice(0, -4)}AAB=`;
  assert.throws(() => createPhotoshopFile({ mimeType: 'image/png', filename: 'bad.png', data: nonCanonicalSinglePadding }), /无效/);
});

test('decodes bounded ordered Base64 chunks and builds one PNG File after validating total size', async () => {
  const first = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(192 * 1024 - PNG_SIGNATURE.length, 7)]);
  const last = Buffer.from([1, 2, 3, 4, 5]);
  const request = {
    requestId: 'from-ps-chunked', mimeType: 'image/png', filename: 'layer.png', mode: 'selected-layer',
    sizeBytes: first.length + last.length, chunkCount: 2
  };
  const chunks = [decodeTransferChunk(first.toString('base64'), 0, 2), decodeTransferChunk(last.toString('base64'), 1, 2)];
  const file = createPhotoshopFileFromChunks(request, chunks);
  assert.equal(file.size, request.sizeBytes);
  assert.equal(file.name, 'layer.png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.concat([first, last]));
  assert.equal(getTransferChunkCount(request.sizeBytes), 2);
});

test('rejects malformed, oversized, missing, or size-mismatched transfer chunks', () => {
  assert.throws(() => decodeTransferChunk('!!!!', 0, 1), /无效/);
  assert.throws(() => decodeTransferChunk('AAAA', 0, 2), /无效/);
  assert.throws(() => decodeTransferChunk('A'.repeat(256 * 1024 + 4), 0, 1), /过大/);
  const request = { mimeType: 'image/png', filename: 'bad.png', mode: 'composite', sizeBytes: 9, chunkCount: 1 };
  assert.throws(() => createPhotoshopFileFromChunks(request, []), /数量/);
  assert.throws(() => createPhotoshopFileFromChunks(request, [PNG_SIGNATURE]), /大小/);
  assert.throws(() => createPhotoshopFileFromChunks({ ...request, mode: 'write-file' }, [PNG_SIGNATURE, Uint8Array.of(1)]), /来源/);
});

test('encodes a PNG Blob as bounded Base64 chunks with contiguous indexes', async () => {
  const png = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(192 * 1024 + 5, 3)]);
  const chunks = [];
  for await (const chunk of encodePngBlobChunks(new Blob([png], { type: 'image/png' }))) chunks.push(chunk);

  assert.deepEqual(chunks.map((chunk) => chunk.index), [0, 1]);
  assert.equal(chunks[0].data.length, 256 * 1024);
  assert.ok(chunks.every((chunk) => chunk.data.length <= 256 * 1024));
  assert.deepEqual(Buffer.concat(chunks.map((chunk, index) => Buffer.from(decodeTransferChunk(chunk.data, index, chunks.length)))), png);
});

test('appends only the next chunk and rejects declared-size overflow', () => {
  const first = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(192 * 1024 - PNG_SIGNATURE.length, 1)]);
  const request = { sizeBytes: first.length + 1, chunkCount: 2 };
  const transfer = { chunks: [], receivedBytes: 0, nextIndex: 0, metadata: request };
  assert.throws(() => appendTransferChunk(transfer, { index: 1, data: Buffer.from([2]).toString('base64') }), /顺序/);
  appendTransferChunk(transfer, { index: 0, data: first.toString('base64') });
  assert.equal(transfer.receivedBytes, first.length);
  assert.throws(() => appendTransferChunk(transfer, { index: 1, data: Buffer.from([2, 3]).toString('base64') }), /大小/);
});

test('allows selection-crop mode in createPhotoshopFileFromChunks while still blocking arbitrary modes', async () => {
  const request = {
    requestId: 'sel-crop-1',
    mimeType: 'image/png',
    filename: 'sel.png',
    mode: 'selection-crop',
    sizeBytes: ONE_PIXEL_PNG.length,
    chunkCount: 1,
    psContext: {
      documentId: 'doc-9',
      docWidth: 500,
      docHeight: 500,
      selectionBounds: { left: 10, top: 20, right: 110, bottom: 120 }
    }
  };
  const file = createPhotoshopFileFromChunks(request, [Uint8Array.from(ONE_PIXEL_PNG)]);
  assert.equal(file.name, 'sel.png');
  assert.equal(file.size, ONE_PIXEL_PNG.length);

  assert.throws(
    () => createPhotoshopFileFromChunks({ ...request, mode: 'unknown-mode' }, [Uint8Array.from(ONE_PIXEL_PNG)]),
    /来源/
  );
});

