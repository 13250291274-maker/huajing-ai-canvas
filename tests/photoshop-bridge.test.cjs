const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { PhotoshopBridge, normalizeImageDataUrl } = require('../src/platform/photoshopBridge');

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/q0cAAAAASUVORK5CYII=',
  'base64'
);
const ONE_PIXEL_DATA_URL = `data:image/png;base64,${ONE_PIXEL_PNG.toString('base64')}`;
const MAX_CHUNK_CHARS = 256 * 1024;

function splitBase64(data) {
  const chunks = [];
  for (let offset = 0; offset < data.length; offset += MAX_CHUNK_CHARS) {
    chunks.push(data.slice(offset, offset + MAX_CHUNK_CHARS));
  }
  return chunks;
}

function collectTransfer(socket) {
  return new Promise((resolve, reject) => {
    const messages = [];
    const onMessage = (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch (error) { reject(error); return; }
      if (!message.type.startsWith('image-transfer-')) return;
      messages.push(message);
      if (message.type === 'image-transfer-end') {
        socket.off('message', onMessage);
        resolve(messages);
      }
    };
    socket.on('message', onMessage);
    socket.once('error', reject);
  });
}

function sendIncomingTransfer(socket, token, requestId, options = {}) {
  const bytes = options.bytes || ONE_PIXEL_PNG;
  const data = bytes.toString('base64');
  const chunks = options.chunks || splitBase64(data);
  const metadata = {
    direction: 'photoshop-to-canvas',
    requestId,
    token,
    mimeType: 'image/png',
    filename: options.filename || `${requestId}.png`,
    mode: options.mode || 'selected-layer',
    sizeBytes: options.sizeBytes ?? bytes.length,
    chunkCount: options.chunkCount ?? chunks.length
  };
  const ackPromise = waitForMessage(socket, (message) => message.type === 'ack' && message.requestId === requestId);
  socket.send(JSON.stringify({ type: 'image-transfer-start', ...metadata }));
  chunks.forEach((chunk, index) => socket.send(JSON.stringify({
    type: 'image-transfer-chunk', direction: metadata.direction, requestId, token, index, data: chunk
  })));
  socket.send(JSON.stringify({ type: 'image-transfer-end', direction: metadata.direction, requestId, token }));
  return ackPromise;
}

function waitForMessage(socket, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      socket.off('message', onMessage);
      socket.off('error', onError);
    };
    const onMessage = (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch (error) { cleanup(); reject(error); return; }
      if (!predicate(message)) return;
      cleanup();
      resolve(message);
    };
    const onError = (error) => { cleanup(); reject(error); };
    socket.on('message', onMessage);
    socket.on('error', onError);
  });
}

async function connectPlugin(bridge, pluginId = 'huajing-photoshop-uxp') {
  const socket = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const sessionPromise = waitForMessage(socket, (message) => message.type === 'session');
  socket.send(JSON.stringify({ type: 'hello', pluginId, version: '1.1.0' }));
  const session = await sessionPromise;
  return { socket, token: session.token };
}

function openPluginSocket(bridge, pluginId = 'huajing-photoshop-uxp') {
  const socket = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  return new Promise((resolve, reject) => {
    socket.once('open', () => resolve({
      socket,
      sendHello: () => socket.send(JSON.stringify({ type: 'hello', pluginId, version: '1.1.0' }))
    }));
    socket.once('error', reject);
  });
}

function waitForSessionOrClose(socket) {
  return new Promise((resolve, reject) => {
    const onMessage = (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch (error) { reject(error); return; }
      if (message.type !== 'session') return;
      cleanup();
      resolve({ type: 'session', message });
    };
    const onClose = (code) => {
      cleanup();
      resolve({ type: 'close', code });
    };
    const cleanup = () => {
      socket.off('message', onMessage);
      socket.off('close', onClose);
    };
    socket.on('message', onMessage);
    socket.once('close', onClose);
  });
}

async function withCapturedTimeouts(callback) {
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const scheduled = [];
  const cleared = [];
  global.setTimeout = (fn, delay, ...args) => {
    const timer = { fn, delay, args };
    scheduled.push(timer);
    return timer;
  };
  global.clearTimeout = (timer) => { cleared.push(timer); };
  try {
    return await callback({ scheduled, cleared });
  } finally {
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
  }
}

test('accepts only bounded PNG data URLs and constrains Photoshop send modes', () => {
  assert.deepEqual(
    normalizeImageDataUrl(ONE_PIXEL_DATA_URL, 'product.png', 'new-layer'),
    { mimeType: 'image/png', data: ONE_PIXEL_PNG.toString('base64'), filename: 'product.png', mode: 'new-layer' }
  );
  assert.throws(() => normalizeImageDataUrl('data:image/jpeg;base64,AAAA', 'a.jpg', 'new-document'), /PNG/);
  assert.throws(() => normalizeImageDataUrl(ONE_PIXEL_DATA_URL, 'a.png', 'write-file'), /模式/);
});

test('validates multi-megabyte PNG base64 without overflowing the call stack', () => {
  const largePng = Buffer.alloc(4 * 1024 * 1024);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(largePng);
  const data = largePng.toString('base64');
  const result = normalizeImageDataUrl(`data:image/png;base64,${data}`, 'large.png', 'new-document');
  assert.equal(result.data, data);
});

test('rejects malformed PNG and base64 data', () => {
  const data = ONE_PIXEL_PNG.toString('base64');
  const malformedValues = [
    `${data.slice(0, -2)}J=`,
    `${data.slice(0, 8)}!${data.slice(9)}`,
    Buffer.from('not a png').toString('base64')
  ];
  assert.equal(Buffer.from(malformedValues[0], 'base64').equals(ONE_PIXEL_PNG), true);
  for (const malformed of malformedValues) {
    assert.throws(
      () => normalizeImageDataUrl(`data:image/png;base64,${malformed}`, 'malformed.png', 'new-document'),
      /PNG/
    );
  }
});

test('reports a clear disconnected state before a Photoshop panel connects', async () => {
  const bridge = new PhotoshopBridge({ port: 0 });
  assert.equal(bridge.getStatus().connected, false);
  await assert.rejects(
    bridge.sendImage({ dataUrl: ONE_PIXEL_DATA_URL, filename: 'canvas.png', mode: 'new-document' }),
    /Photoshop 未连接/
  );
});

test('receives a chunked Photoshop PNG and waits for the canvas to insert it before acknowledging', async (t) => {
  const received = [];
  let finishInsertion;
  let endReceived;
  const endReceivedPromise = new Promise((resolve) => { endReceived = resolve; });
  const bridge = new PhotoshopBridge({
    port: 0,
    authorizeConnection: async () => true,
    onImage: async (image) => {
      received.push(image);
      if (image.phase === 'end') {
        endReceived();
        return new Promise((resolve) => { finishInsertion = resolve; });
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(bridge.getStatus().connected, true);

  const ackPromise = sendIncomingTransfer(socket, token, 'from-ps-1', { filename: 'layer.png' });
  const firstSignal = await Promise.race([
    endReceivedPromise.then(() => 'end-received'),
    ackPromise.then(() => 'ack-received'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 1_000))
  ]);
  assert.equal(firstSignal, 'end-received');
  const incomingState = bridge.client.incomingTransfers.get('from-ps-1');
  assert.equal(incomingState.chunks, undefined);
  assert.ok(incomingState.prefix.length <= 12);
  assert.equal(incomingState.totalChars, ONE_PIXEL_PNG.toString('base64').length);
  const ackBeforeInsertion = await Promise.race([
    ackPromise.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 20))
  ]);
  assert.equal(ackBeforeInsertion, false);
  finishInsertion({ ok: true });
  const ack = await ackPromise;
  assert.equal(ack.ok, true);
  assert.deepEqual(received.map((image) => image.phase), ['start', 'chunk', 'end']);
  assert.equal(received[0].sizeBytes, ONE_PIXEL_PNG.length);
  assert.equal(received[1].data, ONE_PIXEL_PNG.toString('base64'));
  assert.equal(received[2].requestId, 'from-ps-1');
  assert.deepEqual(Object.keys(ack).sort(), ['ok', 'requestId', 'token', 'type']);
});

test('processes an outgoing Photoshop acknowledgement while an incoming end waits for canvas insertion', async (t) => {
  let finishInsertion;
  let endReceived;
  const endReceivedPromise = new Promise((resolve) => { endReceived = resolve; });
  const bridge = new PhotoshopBridge({
    port: 0,
    authorizeConnection: async () => true,
    onImage: async (image) => {
      if (image.phase === 'end') {
        endReceived();
        return new Promise((resolve) => { finishInsertion = resolve; });
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const incomingAckPromise = sendIncomingTransfer(socket, token, 'incoming-waits-for-canvas');
  await endReceivedPromise;

  const data = ONE_PIXEL_PNG.toString('base64');
  const startPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-start' && message.direction === 'canvas-to-photoshop');
  const requestId = await bridge.beginImageTransfer({
    mimeType: 'image/png', filename: 'outgoing.png', mode: 'new-document',
    sizeBytes: ONE_PIXEL_PNG.length, chunkCount: 1
  });
  await startPromise;
  const chunkPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-chunk');
  await bridge.sendImageChunk({ requestId, index: 0, data });
  await chunkPromise;
  const endPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-end' && message.requestId === requestId);
  const outgoingResultPromise = bridge.finishImageTransfer(requestId);
  await endPromise;
  socket.send(JSON.stringify({ type: 'ack', requestId, token, ok: true }));
  const outgoingAckProcessedBeforeCanvasInsertion = await Promise.race([
    outgoingResultPromise.then(() => true, () => false),
    new Promise((resolve) => setTimeout(() => resolve(false), 100))
  ]);

  finishInsertion({ ok: true });
  assert.equal((await incomingAckPromise).ok, true);
  assert.deepEqual(await outgoingResultPromise, { ok: true });
  assert.equal(outgoingAckProcessedBeforeCanvasInsertion, true);
});

test('rejects an invalid chunk index without closing the socket and accepts the next transfer', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true, onImage: async () => {} });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const badRequestId = 'bad-index';
  const badAckPromise = waitForMessage(socket, (message) => message.type === 'ack' && message.requestId === badRequestId);
  const data = ONE_PIXEL_PNG.toString('base64');
  socket.send(JSON.stringify({
    type: 'image-transfer-start', direction: 'photoshop-to-canvas', requestId: badRequestId, token,
    mimeType: 'image/png', filename: 'bad.png', mode: 'selected-layer', sizeBytes: ONE_PIXEL_PNG.length, chunkCount: 1
  }));
  socket.send(JSON.stringify({
    type: 'image-transfer-chunk', direction: 'photoshop-to-canvas', requestId: badRequestId, token, index: 1, data
  }));
  const badAck = await badAckPromise;
  assert.equal(badAck.ok, false);
  assert.equal(socket.readyState, WebSocket.OPEN);

  const goodAck = await sendIncomingTransfer(socket, token, 'after-bad-index');
  assert.equal(goodAck.ok, true);
});

test('rejects invalid transfer mode, chunk count, declared size, and PNG signature', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true, onImage: async () => {} });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const invalidTransfers = [
    ['bad-mode', { mode: 'write-file' }],
    ['bad-count', { chunkCount: 2 }],
    ['bad-size', { sizeBytes: ONE_PIXEL_PNG.length + 1 }],
    ['bad-signature', { bytes: Buffer.alloc(8) }]
  ];
  for (const [requestId, options] of invalidTransfers) {
    const ack = await sendIncomingTransfer(socket, token, requestId, options);
    assert.equal(ack.ok, false, requestId);
    assert.equal(socket.readyState, WebSocket.OPEN, requestId);
  }
  assert.equal((await sendIncomingTransfer(socket, token, 'after-invalid-transfers')).ok, true);
});

test('keeps the socket usable after the canvas rejects an imported image', async (t) => {
  let rejectOnce = true;
  const bridge = new PhotoshopBridge({
    port: 0,
    authorizeConnection: async () => true,
    onImage: async (image) => {
      if (image.phase === 'end' && rejectOnce) {
        rejectOnce = false;
        throw new Error('canvas rejected image');
      }
    }
  });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const rejected = await sendIncomingTransfer(socket, token, 'canvas-rejected');
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /canvas rejected image/);
  assert.equal(socket.readyState, WebSocket.OPEN);
  assert.equal((await sendIncomingTransfer(socket, token, 'after-canvas-rejected')).ok, true);
});

test('reuses an approved plugin after reconnect with a fresh token and no repeated authorization', async (t) => {
  const authorizedPlugins = [];
  const receivedRequests = [];
  const bridge = new PhotoshopBridge({
    port: 0,
    authorizeConnection: async (peer) => {
      authorizedPlugins.push(peer.pluginId);
      return true;
    },
    onImage: async (image) => {
      if (image.phase === 'end') receivedRequests.push(image.requestId);
      return { ok: true };
    }
  });
  await bridge.start();
  t.after(() => bridge.close());

  const sendImage = (socket, token, requestId) => sendIncomingTransfer(socket, token, requestId);

  const first = await connectPlugin(bridge);
  t.after(() => first.socket.close());
  assert.equal((await sendImage(first.socket, first.token, 'from-ps-before-reconnect')).ok, true);

  const closePromise = new Promise((resolve) => first.socket.once('close', resolve));
  const disconnectedPromise = new Promise((resolve) => {
    const onStatus = (status) => {
      if (status.pluginId) return;
      bridge.off('status', onStatus);
      resolve();
    };
    bridge.on('status', onStatus);
  });
  first.socket.close();
  await Promise.all([closePromise, disconnectedPromise]);

  const reconnected = await connectPlugin(bridge);
  t.after(() => reconnected.socket.close());
  assert.notEqual(reconnected.token, first.token);
  assert.equal(authorizedPlugins.length, 1);
  assert.equal((await sendImage(reconnected.socket, reconnected.token, 'from-ps-after-reconnect')).ok, true);
  assert.deepEqual(authorizedPlugins, ['huajing-photoshop-uxp']);
  assert.deepEqual(receivedRequests, ['from-ps-before-reconnect', 'from-ps-after-reconnect']);
});

test('does not cache a rejected Photoshop authorization', async (t) => {
  let authorizationCalls = 0;
  const bridge = new PhotoshopBridge({
    port: 0,
    authorizeConnection: async () => {
      authorizationCalls += 1;
      return authorizationCalls > 1;
    }
  });
  await bridge.start();
  t.after(() => bridge.close());

  const first = await openPluginSocket(bridge);
  t.after(() => first.socket.close());
  const rejectedPromise = waitForSessionOrClose(first.socket);
  first.sendHello();
  assert.deepEqual(await rejectedPromise, { type: 'close', code: 1008 });

  const retry = await openPluginSocket(bridge);
  t.after(() => retry.socket.close());
  const sessionPromise = waitForSessionOrClose(retry.socket);
  const originalNow = Date.now;
  Date.now = () => bridge.lastDeniedAt + 5_001;
  try {
    retry.sendHello();
    assert.equal((await sessionPromise).type, 'session');
  } finally {
    Date.now = originalNow;
  }
  assert.equal(authorizationCalls, 2);
});

test('sends a canvas PNG as start, chunk, and end messages and waits for plugin acknowledgement', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const transferPromise = collectTransfer(socket);
  const resultPromise = bridge.sendImage({ dataUrl: ONE_PIXEL_DATA_URL, filename: 'canvas.png', mode: 'new-document' });
  void resultPromise.catch(() => {});
  const transfer = await Promise.race([
    transferPromise,
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 1_000))
  ]);
  assert.notEqual(transfer, 'timeout');
  const [start, chunk, end] = transfer;
  assert.equal(start.type, 'image-transfer-start');
  assert.equal(start.direction, 'canvas-to-photoshop');
  assert.equal(start.mode, 'new-document');
  assert.equal(start.token, token);
  assert.equal(start.mimeType, 'image/png');
  assert.equal(start.sizeBytes, ONE_PIXEL_PNG.length);
  assert.equal(start.chunkCount, 1);
  assert.deepEqual(Object.keys(start).sort(), [
    'chunkCount', 'direction', 'filename', 'mimeType', 'mode', 'requestId', 'sizeBytes', 'token', 'type'
  ]);
  assert.deepEqual(chunk, {
    type: 'image-transfer-chunk', direction: 'canvas-to-photoshop', requestId: start.requestId,
    token, index: 0, data: ONE_PIXEL_PNG.toString('base64')
  });
  assert.deepEqual(end, {
    type: 'image-transfer-end', direction: 'canvas-to-photoshop', requestId: start.requestId, token
  });
  socket.send(JSON.stringify({ type: 'ack', requestId: start.requestId, token, ok: true }));
  assert.deepEqual(await resultPromise, { ok: true });
});

test('refreshes Photoshop acknowledgement timeout after every successfully sent chunk', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const data = ONE_PIXEL_PNG.toString('base64');
  const splitIndex = Math.floor(data.length / 2 / 4) * 4;
  const chunks = [data.slice(0, splitIndex), data.slice(splitIndex)];

  await withCapturedTimeouts(async ({ cleared }) => {
    const startPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-start');
    const requestId = await bridge.beginImageTransfer({
      mimeType: 'image/png', filename: 'progress.png', mode: 'new-document',
      sizeBytes: ONE_PIXEL_PNG.length, chunkCount: chunks.length
    });
    await startPromise;
    const pending = bridge.client.pending.get(requestId);
    let previousTimer = pending.timer;
    assert.equal(previousTimer.delay, 60_000);

    for (let index = 0; index < chunks.length; index += 1) {
      const chunkPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-chunk' && message.index === index);
      await bridge.sendImageChunk({ requestId, index, data: chunks[index] });
      await chunkPromise;
      assert.notEqual(pending.timer, previousTimer, `chunk ${index} should start a fresh timeout`);
      assert.equal(pending.timer.delay, 60_000);
      assert.ok(cleared.includes(previousTimer), `chunk ${index} should clear the previous timeout`);
      previousTimer = pending.timer;
    }

    await bridge.cancelImageTransfer(requestId, new Error('test complete'));
  });
});

test('starts a fresh Photoshop acknowledgement timeout after transfer-end is sent', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const data = ONE_PIXEL_PNG.toString('base64');
  let requestId;
  let resultPromise;

  await withCapturedTimeouts(async ({ cleared }) => {
    const startPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-start');
    requestId = await bridge.beginImageTransfer({
      mimeType: 'image/png', filename: 'ack-window.png', mode: 'new-document',
      sizeBytes: ONE_PIXEL_PNG.length, chunkCount: 1
    });
    await startPromise;
    const pending = bridge.client.pending.get(requestId);
    const chunkPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-chunk');
    await bridge.sendImageChunk({ requestId, index: 0, data });
    await chunkPromise;
    const beforeEndTimer = pending.timer;

    const endPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-end' && message.requestId === requestId);
    resultPromise = bridge.finishImageTransfer(requestId);
    void resultPromise.catch(() => {});
    await endPromise;
    for (let attempt = 0; attempt < 10 && pending.timer === beforeEndTimer; attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    assert.notEqual(pending.timer, beforeEndTimer);
    assert.equal(pending.timer.delay, 60_000);
    assert.ok(cleared.includes(beforeEndTimer));
  });

  socket.send(JSON.stringify({ type: 'ack', requestId, token, ok: true }));
  assert.deepEqual(await resultPromise, { ok: true });
});

test('limits outgoing base64 chunks and validates the plugin acknowledgement', async (t) => {
  const largePng = Buffer.alloc(4 * 1024 * 1024);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(largePng);
  const data = largePng.toString('base64');
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, token } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const chunks = splitBase64(data);
  const requestIdPromise = bridge.beginImageTransfer({
    mimeType: 'image/png', filename: 'large.png', mode: 'new-document',
    sizeBytes: largePng.length, chunkCount: chunks.length
  });
  const startPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-start');
  const requestId = await requestIdPromise;
  const start = await startPromise;
  await assert.rejects(bridge.beginImageTransfer({
    mimeType: 'image/png', filename: 'invalid.png', mode: 'write-file', sizeBytes: ONE_PIXEL_PNG.length, chunkCount: 1
  }), /模式/);
  assert.equal(start.requestId, requestId);
  assert.equal(start.sizeBytes, largePng.length);
  assert.equal(start.chunkCount, chunks.length);
  const sentChunks = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const chunkPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-chunk' && message.index === index);
    await bridge.sendImageChunk({ requestId, index, data: chunks[index] });
    sentChunks.push(await chunkPromise);
  }
  const outgoingState = bridge.client.pending.get(requestId).transfer;
  assert.equal(outgoingState.chunks, undefined);
  assert.ok(outgoingState.prefix.length <= 12);
  assert.equal(outgoingState.totalChars, data.length);
  const endPromise = waitForMessage(socket, (message) => message.type === 'image-transfer-end');
  const resultPromise = bridge.finishImageTransfer(requestId);
  const end = await endPromise;
  assert.equal(end.requestId, requestId);
  assert.equal(sentChunks.length, chunks.length);
  assert.ok(sentChunks.every((message) => message.data.length <= MAX_CHUNK_CHARS));
  assert.ok(sentChunks.slice(0, -1).every((message) => message.data.length % 4 === 0));
  assert.equal(sentChunks.map((message) => message.data).join(''), data);
  socket.send(JSON.stringify({ type: 'ack', requestId, token, ok: true }));
  assert.deepEqual(await resultPromise, { ok: true });
});

test('does not issue a Photoshop session token until the desktop user approves the plugin', async (t) => {
  let approve;
  const authorizationPending = new Promise((resolve) => { approve = resolve; });
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: () => authorizationPending });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, sendHello } = await openPluginSocket(bridge);
  t.after(() => socket.close());
  const resultPromise = waitForSessionOrClose(socket);
  sendHello();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(bridge.getStatus().connected, false);
  approve(false);

  assert.deepEqual(await resultPromise, { type: 'close', code: 1008 });
  assert.equal(bridge.getStatus().connected, false);
});

test('keeps a valid Photoshop request open while the desktop user reviews the connection prompt', async (t) => {
  let approve;
  const authorizationPending = new Promise((resolve) => { approve = resolve; });
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: () => authorizationPending });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket, sendHello } = await openPluginSocket(bridge);
  t.after(() => socket.close());
  const resultPromise = waitForSessionOrClose(socket);
  sendHello();
  await new Promise((resolve) => setTimeout(resolve, 5_100));
  assert.equal(socket.readyState, WebSocket.OPEN);
  approve(true);

  const result = await resultPromise;
  assert.equal(result.type, 'session');
  assert.match(result.message.token, /^[a-f0-9]{64}$/);
});

test('closes a Photoshop connection that sends JSON null without an uncaught handler failure', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0 });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket } = await openPluginSocket(bridge);
  t.after(() => socket.close());
  const resultPromise = waitForSessionOrClose(socket);
  socket.send('null');
  assert.deepEqual(await resultPromise, { type: 'close', code: 1007 });
});

test('rejects JSON null after Photoshop session authentication', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket } = await connectPlugin(bridge);
  t.after(() => socket.close());
  const resultPromise = new Promise((resolve) => socket.once('close', (code) => resolve({ code })));
  socket.send('null');
  assert.deepEqual(await resultPromise, { code: 1007 });
});

test('negotiates protocol v2 capabilities, passes selection-crop psContext, and accepts layer-backfill', async (t) => {
  const receivedEvents = [];
  const bridge = new PhotoshopBridge({
    port: 0,
    authorizeConnection: async () => true,
    onImage: async (evt) => {
      receivedEvents.push(evt);
    }
  });
  await bridge.start();
  t.after(() => bridge.close());

  const socket = new WebSocket(`ws://127.0.0.1:${bridge.port}`);
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  t.after(() => socket.close());

  const sessionPromise = waitForMessage(socket, (m) => m.type === 'session');
  socket.send(JSON.stringify({
    type: 'hello',
    pluginId: 'huajing-photoshop-uxp',
    version: '2.5.0',
    protocolVersion: 2,
    capabilities: ['selection-crop', 'layer-backfill', 'straight-alpha']
  }));
  const session = await sessionPromise;
  assert.equal(session.protocolVersion, 2);
  assert.equal(bridge.getStatus().protocolVersion, 2);
  assert.deepEqual(bridge.getStatus().capabilities, ['selection-crop', 'layer-backfill', 'straight-alpha']);

  // 1) selection-crop incoming with psContext
  const data = ONE_PIXEL_PNG.toString('base64');
  const ackPromise = waitForMessage(socket, (m) => m.type === 'ack' && m.requestId === 'sel-1');
  socket.send(JSON.stringify({
    type: 'image-transfer-start',
    direction: 'photoshop-to-canvas',
    requestId: 'sel-1',
    token: session.token,
    mimeType: 'image/png',
    filename: 'crop.png',
    mode: 'selection-crop',
    sizeBytes: ONE_PIXEL_PNG.length,
    chunkCount: 1,
    psContext: {
      documentId: 'doc-42',
      documentName: 'hero.psd',
      docWidth: 1000,
      docHeight: 800,
      selectionBounds: { left: 100, top: 200, right: 500, bottom: 600 }
    }
  }));
  socket.send(JSON.stringify({
    type: 'image-transfer-chunk', direction: 'photoshop-to-canvas', requestId: 'sel-1', token: session.token, index: 0, data
  }));
  socket.send(JSON.stringify({
    type: 'image-transfer-end', direction: 'photoshop-to-canvas', requestId: 'sel-1', token: session.token
  }));
  const ack = await ackPromise;
  assert.equal(ack.ok, true);
  assert.equal(receivedEvents.length, 3);
  assert.equal(receivedEvents[0].phase, 'start');
  assert.equal(receivedEvents[0].mode, 'selection-crop');
  assert.equal(receivedEvents[0].psContext.documentId, 'doc-42');
  assert.deepEqual(receivedEvents[0].psContext.selectionBounds, { left: 100, top: 200, right: 500, bottom: 600 });

  // 2) layer-backfill outgoing with backfill metadata
  const transferPromise = collectTransfer(socket);
  const sendPromise = bridge.sendImage({
    dataUrl: ONE_PIXEL_DATA_URL,
    filename: 'refined.png',
    mode: 'layer-backfill',
    backfill: {
      targetDocumentId: 'doc-42',
      layerName: '画境局部重绘',
      preserveAlpha: true,
      singleHistoryStep: true,
      placement: { left: 100, top: 200, width: 400, height: 400, docWidth: 1000, docHeight: 800 }
    }
  });
  const messages = await transferPromise;
  assert.equal(messages[0].mode, 'layer-backfill');
  assert.equal(messages[0].backfill.targetDocumentId, 'doc-42');
  assert.deepEqual(messages[0].backfill.placement, {
    left: 100, top: 200, width: 400, height: 400, docWidth: 1000, docHeight: 800
  });
  socket.send(JSON.stringify({
    type: 'ack', direction: 'canvas-to-photoshop', requestId: messages[0].requestId, token: session.token, ok: true
  }));
  await sendPromise;

  // 3) ack errorCode propagation (DIMENSIONS_CHANGED)
  const errTransferPromise = collectTransfer(socket);
  const errSendPromise = bridge.sendImage({
    dataUrl: ONE_PIXEL_DATA_URL,
    filename: 'refined-err.png',
    mode: 'layer-backfill',
    backfill: {
      targetDocumentId: 'doc-42',
      placement: { left: 0, top: 0, width: 10, height: 10, docWidth: 100, docHeight: 100 }
    }
  });
  const errMsgs = await errTransferPromise;
  socket.send(JSON.stringify({
    type: 'ack',
    direction: 'canvas-to-photoshop',
    requestId: errMsgs[0].requestId,
    token: session.token,
    ok: false,
    errorCode: 'DIMENSIONS_CHANGED',
    error: '目标文档尺寸已变更'
  }));
  await assert.rejects(errSendPromise, (err) => err.code === 'DIMENSIONS_CHANGED' && /目标文档尺寸已变更/.test(err.message));
});

test('rejects layer-backfill with UNSUPPORTED_MODE when connected to v1 plugin', async (t) => {
  const bridge = new PhotoshopBridge({ port: 0, authorizeConnection: async () => true });
  await bridge.start();
  t.after(() => bridge.close());

  const { socket } = await connectPlugin(bridge);
  t.after(() => socket.close());
  assert.equal(bridge.getStatus().protocolVersion, 1);

  await assert.rejects(
    bridge.sendImage({
      dataUrl: ONE_PIXEL_DATA_URL,
      filename: 'v1-fail.png',
      mode: 'layer-backfill',
      backfill: {
        targetDocumentId: 'doc-1',
        placement: { left: 0, top: 0, width: 10, height: 10, docWidth: 100, docHeight: 100 }
      }
    }),
    (err) => err.code === 'UNSUPPORTED_MODE'
  );
});

