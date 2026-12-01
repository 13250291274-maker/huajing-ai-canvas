const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const preloadSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload-canvas.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

function loadCanvasPreload() {
  const calls = [];
  const listeners = new Map();
  let bridge;
  const ipcRenderer = {
    invoke: async (channel, ...args) => {
      calls.push({ channel, args });
      return channel.endsWith('transfer-begin') ? 'request-1' : undefined;
    },
    send: (...args) => calls.push({ send: args }),
    on: (channel, listener) => listeners.set(channel, listener)
  };
  vm.runInNewContext(preloadSource, {
    require: (name) => {
      if (name !== 'electron') throw new Error(`Unexpected require: ${name}`);
      return { contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } }, ipcRenderer };
    },
    console
  }, { filename: 'preload-canvas.js' });
  return { bridge, calls, listeners };
}

test('exposes Photoshop transfer IPC methods and forwards phase events to listeners', async () => {
  const { bridge, calls, listeners } = loadCanvasPreload();
  const metadata = { mimeType: 'image/png', filename: 'canvas.png', mode: 'new-document', sizeBytes: 68, chunkCount: 1 };
  const chunk = { requestId: 'request-1', index: 0, data: 'base64' };
  const phases = [];

  assert.equal(await bridge.beginPhotoshopImageTransfer(metadata), 'request-1');
  await bridge.sendPhotoshopImageChunk(chunk);
  await bridge.finishPhotoshopImageTransfer('request-1');
  await bridge.cancelPhotoshopImageTransfer('request-2', 'cancelled');

  bridge.onPhotoshopImage((event) => phases.push(event));
  const onImage = listeners.get('jsb:photoshop:image');
  const start = { phase: 'start', requestId: 'incoming-1', sizeBytes: 68, chunkCount: 1 };
  const incomingChunk = { phase: 'chunk', requestId: 'incoming-1', index: 0, data: 'base64' };
  const end = { phase: 'end', requestId: 'incoming-1' };
  onImage({}, start);
  onImage({}, incomingChunk);
  onImage({}, end);

  assert.deepEqual(calls, [
    { channel: 'jsb:photoshop:transfer-begin', args: [metadata] },
    { channel: 'jsb:photoshop:transfer-chunk', args: [chunk] },
    { channel: 'jsb:photoshop:transfer-finish', args: ['request-1'] },
    { channel: 'jsb:photoshop:transfer-cancel', args: ['request-2', 'cancelled'] }
  ]);
  assert.deepEqual(phases, [start, incomingChunk, end]);
});

test('registers each Photoshop transfer IPC handler for the canvas sender', () => {
  const channels = [
    ['transfer-begin', 'metadata'],
    ['transfer-chunk', 'payload'],
    ['transfer-finish', 'requestId'],
    ['transfer-cancel', 'requestId, error']
  ];
  for (const [name, args] of channels) {
    const channel = `jsb:photoshop:${name}`;
    const escapedChannel = channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`handleChannel\\('${escapedChannel}', \\(event, ${args.replace(/, /g, ', ')}\\) => \\{\\s*assertCanvasSender\\(event\\);`);
    assert.match(mainSource, pattern, `${channel} must be guarded by assertCanvasSender`);
  }
});

test('routes Photoshop start and chunk phases immediately and awaits the end response', async () => {
  const functionStart = mainSource.indexOf('function deliverPhotoshopImage(');
  const functionEnd = mainSource.indexOf('\nfunction broadcastStorageChange', functionStart);
  assert.notEqual(functionStart, -1);
  assert.notEqual(functionEnd, -1);
  const pending = new Map();
  const sent = [];
  const context = {
    canvasWindow: {
      isDestroyed: () => false,
      webContents: { send: (...args) => sent.push(args) }
    },
    pendingPhotoshopImages: pending,
    setTimeout,
    clearTimeout,
    Promise,
    Error,
    String
  };
  vm.runInNewContext(`${mainSource.slice(functionStart, functionEnd)}\nglobalThis.deliver = deliverPhotoshopImage`, context);

  const deliver = context.deliver;
  await deliver({ phase: 'start', requestId: 'from-ps-1', filename: 'layer.png', mimeType: 'image/png', mode: 'selected-layer', sizeBytes: 68, chunkCount: 1, token: 'secret' });
  await deliver({ phase: 'chunk', requestId: 'from-ps-1', index: 0, data: 'base64', token: 'secret' });
  assert.equal(pending.size, 0);
  const endPromise = deliver({ phase: 'end', requestId: 'from-ps-1' });
  assert.equal(pending.size, 1);
  pending.get('from-ps-1').resolve({ ok: true });
  assert.equal((await endPromise).ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.map(([, request]) => request))), [
    { phase: 'start', requestId: 'from-ps-1', filename: 'layer.png', mimeType: 'image/png', mode: 'selected-layer', sizeBytes: 68, chunkCount: 1 },
    { phase: 'chunk', requestId: 'from-ps-1', index: 0, data: 'base64' },
    { phase: 'end', requestId: 'from-ps-1' }
  ]);
});
