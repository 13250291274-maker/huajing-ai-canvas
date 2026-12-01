const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const SOURCE = fs.readFileSync(path.join(__dirname, '../renderer/canvas/photoshopTransfer.js'), 'utf8');
const POLICY_SOURCE = fs.readFileSync(path.join(__dirname, '../renderer/canvas/photoshopTransferPolicy.js'), 'utf8');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createRenderer({ pasteAddsImage = true } = {}) {
  const sends = [];
  const listeners = {};
  const responses = [];
  const observers = new Set();
  const files = [];
  const canvasNodes = [];
  const addCanvasNode = (isImage) => {
    canvasNodes.push({ isImage });
    for (const observer of observers) observer.callback([]);
  };
  class MutationObserver {
    constructor(callback) { this.callback = callback; }
    observe() { observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  class DataTransfer {
    constructor() { this.items = { add: (file) => files.push(file) }; }
  }
  class ClipboardEvent {
    constructor(type, options) { this.type = type; this.clipboardData = options.clipboardData; }
  }
  const canvas = {
    querySelectorAll: (selector) => selector === '.react-flow__node'
      ? canvasNodes
      : selector === '.react-flow__node .media-node:not(.result-node), .react-flow__node [data-testid="image-node"]'
        ? canvasNodes.filter((node) => node.isImage)
        : [],
    dispatchEvent: () => {
      if (pasteAddsImage) addCanvasNode(true);
    }
  };
  const bridge = {
    beginPhotoshopImageTransfer: async (metadata) => {
      sends.push({ type: 'start', metadata });
      return 'test-transfer';
    },
    sendPhotoshopImageChunk: async (chunk) => sends.push({ type: 'chunk', ...chunk }),
    finishPhotoshopImageTransfer: async (requestId) => sends.push({ type: 'end', requestId }),
    cancelPhotoshopImageTransfer: async () => {},
    photoshopStatus: async () => ({ connected: true }),
    onPhotoshopImage: (listener) => { listeners.image = listener; },
    onPhotoshopStatus: (listener) => { listeners.status = listener; },
    respondPhotoshopImage: (requestId, response) => responses.push({ requestId, response })
  };
  const document = {
    body: {},
    documentElement: {},
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (selector) => selector === '.canvas-app' ? canvas : null
  };
  class Element {}
  const context = vm.createContext({
    jsbDesktop: bridge,
    document,
    Element,
    MutationObserver,
    Node: { ELEMENT_NODE: 1 },
    Blob,
    Uint8Array,
    DataTransfer,
    ClipboardEvent,
    File,
    fetch: async () => ({ ok: true, blob: async () => pngBlob }),
    btoa,
    atob,
    setTimeout,
    clearTimeout,
    console
  });
  vm.runInContext(POLICY_SOURCE, context);
  vm.runInContext(SOURCE, context);
  return { api: context.__jsbPhotoshopTransfer, sends, listeners, responses, files, addCanvasNode };
}

let pngBlob;
test('sends a large canvas PNG as bounded chunks and finishes only after the receiver ACK', async () => {
  const bytes = Buffer.concat([PNG_SIGNATURE, Buffer.alloc(192 * 1024 + 11, 9)]);
  pngBlob = new Blob([bytes], { type: 'image/png' });
  const { api, sends } = createRenderer();
  await api.sendToPhotoshop({ currentSrc: 'test://image.png' }, 'new-document');

  assert.equal(sends[0].type, 'start');
  assert.equal(sends[0].metadata.sizeBytes, bytes.length);
  assert.equal(sends[0].metadata.chunkCount, 2);
  assert.deepEqual(sends.slice(1, -1).map(({ index }) => index), [0, 1]);
  assert.ok(sends.slice(1, -1).every(({ data }) => data.length <= 256 * 1024));
  assert.equal(sends.at(-1).type, 'end');
  assert.equal(sends.some((entry) => Object.hasOwn(entry, 'dataUrl')), false);
});

test('receives ordered Photoshop PNG chunks and acknowledges only after the canvas node appears', async () => {
  pngBlob = new Blob([PNG_SIGNATURE], { type: 'image/png' });
  const { listeners, responses, files } = createRenderer();
  const requestId = 'from-photoshop';
  const bytes = pngBlob;
  await listeners.image({ phase: 'start', requestId, filename: 'retouched.png', mode: 'composite', mimeType: 'image/png', sizeBytes: bytes.size, chunkCount: 1 });
  await listeners.image({ phase: 'chunk', requestId, index: 0, data: Buffer.from(await bytes.arrayBuffer()).toString('base64') });
  await listeners.image({ phase: 'end', requestId });

  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'retouched.png');
  assert.equal(files[0].type, 'image/png');
  assert.equal(responses.length, 1);
  assert.equal(responses[0].requestId, requestId);
  assert.equal(responses[0].response.ok, true);
});

test('does not acknowledge Photoshop transfer when only an unrelated ReactFlow node appears', async () => {
  pngBlob = new Blob([PNG_SIGNATURE], { type: 'image/png' });
  const { listeners, responses, addCanvasNode } = createRenderer({ pasteAddsImage: false });
  const requestId = 'from-photoshop-with-unrelated-node';
  await listeners.image({ phase: 'start', requestId, filename: 'retouched.png', mode: 'composite', mimeType: 'image/png', sizeBytes: pngBlob.size, chunkCount: 1 });
  await listeners.image({ phase: 'chunk', requestId, index: 0, data: Buffer.from(await pngBlob.arrayBuffer()).toString('base64') });

  const endPromise = listeners.image({ phase: 'end', requestId });
  addCanvasNode(false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(responses.length, 0);

  addCanvasNode(true);
  await endPromise;
  assert.equal(responses.length, 1);
  assert.equal(responses[0].response.ok, true);
});
