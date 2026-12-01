'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const EventEmitter = require('node:events');
const WebSocket = require('ws');

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 47831;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_MESSAGE_BYTES = Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 1024 * 1024;
const MAX_TRANSFER_CHUNK_CHARS = 256 * 1024;
const ACK_TIMEOUT_MS = 60_000;
const HELLO_TIMEOUT_MS = 5_000;
const AUTH_RETRY_COOLDOWN_MS = 5_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PLUGIN_IDS = new Set(['huajing-photoshop-uxp', 'huajing-photoshop-cep']);

function safeFilename(value) {
  return String(value || 'image.png')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .slice(0, 120) || 'image.png';
}

function decodePngBase64(value) {
  const data = String(value || '');
  if (!data || data.length > MAX_MESSAGE_BYTES || data.length % 4 !== 0) {
    throw new Error('PNG 图片数据无效或过大');
  }
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const contentLength = data.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = data.charCodeAt(index);
    const isBase64Character = (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57)
      || code === 43
      || code === 47;
    if (!isBase64Character) throw new Error('PNG 图片数据无效或过大');
  }
  for (let index = contentLength; index < data.length; index += 1) {
    if (data.charCodeAt(index) !== 61) throw new Error('PNG 图片数据无效或过大');
  }
  if (padding) {
    const code = data.charCodeAt(contentLength - 1);
    const value = code >= 65 && code <= 90
      ? code - 65
      : code >= 97 && code <= 122
        ? code - 71
        : code >= 48 && code <= 57
          ? code + 4
          : code === 43
            ? 62
            : 63;
    const unusedBits = padding === 2 ? 4 : 2;
    if ((value & ((1 << unusedBits) - 1)) !== 0) throw new Error('PNG 图片数据无效或过大');
  }
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES || bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error('仅支持不超过 50 MB 的 PNG 图片');
  }
  return bytes;
}

function normalizeImageDataUrl(dataUrl, filename, mode) {
  if (!['new-document', 'new-layer', 'layer-backfill'].includes(mode)) throw new Error('Photoshop 接收模式无效');
  const prefix = 'data:image/png;base64,';
  const source = String(dataUrl || '');
  if (!source.startsWith(prefix)) throw new Error('发送到 Photoshop 需要 PNG 图片');
  const bytes = decodePngBase64(source.slice(prefix.length));
  return { mimeType: 'image/png', data: bytes.toString('base64'), filename: safeFilename(filename), mode };
}

function safeShortText(value, maxLen = 120) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f]/g, '').trim().slice(0, maxLen);
}

function validatePsContext(ctx) {
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) {
    throw new Error('Photoshop psContext 上下文无效');
  }
  const documentId = safeShortText(String(ctx.documentId ?? ''), 120);
  const docWidth = Number(ctx.docWidth);
  const docHeight = Number(ctx.docHeight);
  if (!documentId || !Number.isSafeInteger(docWidth) || docWidth < 1 || !Number.isSafeInteger(docHeight) || docHeight < 1) {
    throw new Error('Photoshop psContext 文档尺寸或编号无效');
  }
  let selectionBounds = null;
  if (ctx.selectionBounds != null) {
    const b = ctx.selectionBounds;
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('Photoshop 选区边界无效');
    for (const k of ['left', 'top', 'right', 'bottom']) {
      if (!Number.isSafeInteger(b[k])) throw new Error(`Photoshop 选区边界 ${k} 必须为整数`);
    }
    if (b.left < 0 || b.top < 0 || b.right <= b.left || b.bottom <= b.top || b.right > docWidth || b.bottom > docHeight) {
      throw new Error('Photoshop 选区边界超出文档范围');
    }
    selectionBounds = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  return {
    documentId,
    documentName: safeShortText(ctx.documentName || '', 120),
    docWidth,
    docHeight,
    ...(Number.isFinite(Number(ctx.dpi)) && Number(ctx.dpi) > 0 ? { dpi: Number(ctx.dpi) } : {}),
    ...(typeof ctx.colorProfile === 'string' && ctx.colorProfile ? { colorProfile: safeShortText(ctx.colorProfile, 80) } : {}),
    ...(typeof ctx.layerName === 'string' && ctx.layerName ? { layerName: safeShortText(ctx.layerName, 120) } : {}),
    ...(selectionBounds ? { selectionBounds } : {})
  };
}

function validateBackfill(backfill) {
  if (!backfill || typeof backfill !== 'object' || Array.isArray(backfill)) {
    throw new Error('Photoshop layer-backfill 元数据无效');
  }
  const targetDocumentId = safeShortText(String(backfill.targetDocumentId ?? ''), 120);
  const placement = backfill.placement;
  if (!targetDocumentId || !placement || typeof placement !== 'object' || Array.isArray(placement)) {
    throw new Error('Photoshop 回填目标文档或坐标无效');
  }
  for (const k of ['left', 'top', 'width', 'height', 'docWidth', 'docHeight']) {
    if (!Number.isSafeInteger(placement[k])) throw new Error(`Photoshop 回填坐标 ${k} 必须为整数`);
  }
  if (placement.width < 1 || placement.height < 1 || placement.docWidth < 1 || placement.docHeight < 1
    || placement.left < 0 || placement.top < 0
    || placement.left + placement.width > placement.docWidth
    || placement.top + placement.height > placement.docHeight) {
    throw new Error('Photoshop 回填选区坐标超出文档范围');
  }
  return {
    targetDocumentId,
    layerName: safeShortText(backfill.layerName || '画境精修回填', 120) || '画境精修回填',
    preserveAlpha: backfill.preserveAlpha !== false,
    singleHistoryStep: backfill.singleHistoryStep !== false,
    placement: {
      left: placement.left,
      top: placement.top,
      width: placement.width,
      height: placement.height,
      docWidth: placement.docWidth,
      docHeight: placement.docHeight
    }
  };
}

function validateTransferMetadata(message, direction, modes) {
  if (message.direction !== direction) throw new Error('Photoshop 图片传输方向无效');
  if (typeof message.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(message.requestId)) throw new Error('Photoshop 请求编号无效');
  if (typeof message.filename !== 'string' || !message.filename.trim() || message.filename.length > 512) throw new Error('Photoshop 图片文件名无效');
  if (message.mimeType !== 'image/png') throw new Error('仅支持 PNG 图片');
  if (!modes.includes(message.mode)) throw new Error('Photoshop 图片模式无效');
  if (!Number.isInteger(message.sizeBytes) || message.sizeBytes < PNG_SIGNATURE.length || message.sizeBytes > MAX_IMAGE_BYTES) {
    throw new Error('PNG 图片大小无效或超过 50 MB');
  }
  const base64Length = Math.ceil(message.sizeBytes / 3) * 4;
  const minimumChunkCount = Math.ceil(base64Length / MAX_TRANSFER_CHUNK_CHARS);
  const maximumChunkCount = Math.ceil(base64Length / 4);
  if (!Number.isInteger(message.chunkCount)
    || message.chunkCount < minimumChunkCount
    || message.chunkCount > maximumChunkCount) {
    throw new Error('Photoshop 图片分块数量无效');
  }
  const psContext = direction === 'photoshop-to-canvas' && message.psContext != null
    ? validatePsContext(message.psContext)
    : undefined;
  const backfill = direction === 'canvas-to-photoshop' && message.mode === 'layer-backfill'
    ? validateBackfill(message.backfill)
    : undefined;
  return {
    requestId: message.requestId,
    direction,
    filename: safeFilename(message.filename),
    mimeType: 'image/png',
    mode: message.mode,
    sizeBytes: message.sizeBytes,
    chunkCount: message.chunkCount,
    base64Length,
    nextIndex: 0,
    totalChars: 0,
    prefix: '',
    padding: 0,
    ...(psContext ? { psContext } : {}),
    ...(backfill ? { backfill } : {})
  };
}

function base64Sextet(code) {
  return code >= 65 && code <= 90
    ? code - 65
    : code >= 97 && code <= 122
      ? code - 71
      : code >= 48 && code <= 57
        ? code + 4
        : code === 43
          ? 62
          : code === 47
            ? 63
            : -1;
}

function validateTransferChunk(message, transfer) {
  if (message.type !== 'image-transfer-chunk' || message.direction !== transfer.direction || message.requestId !== transfer.requestId) {
    throw new Error('Photoshop 图片分块消息无效');
  }
  if (!Number.isInteger(message.index) || message.index !== transfer.nextIndex || message.index >= transfer.chunkCount) {
    throw new Error('Photoshop 图片分块顺序无效');
  }
  const data = message.data;
  if (typeof data !== 'string' || !data || data.length > MAX_TRANSFER_CHUNK_CHARS || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new Error('Photoshop 图片分块数据无效');
  }
  const finalChunk = message.index === transfer.chunkCount - 1;
  if (data.length % 4 !== 0 || (!finalChunk && data.includes('='))) {
    throw new Error('Photoshop 图片分块边界无效');
  }
  if (finalChunk) {
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const expectedPadding = transfer.sizeBytes % 3 === 0 ? 0 : transfer.sizeBytes % 3 === 1 ? 2 : 1;
    if (padding !== expectedPadding) throw new Error('PNG 图片数据无效或过大');
    if (padding) {
      const value = base64Sextet(data.charCodeAt(data.length - padding - 1));
      const unusedBits = padding === 2 ? 4 : 2;
      if (value < 0 || (value & ((1 << unusedBits) - 1)) !== 0) throw new Error('PNG 图片数据无效或过大');
    }
    transfer.padding = padding;
  }
  transfer.totalChars += data.length;
  if (transfer.totalChars > transfer.base64Length) throw new Error('Photoshop 图片分块数据超过声明大小');
  transfer.prefix += data.slice(0, Math.max(0, 12 - transfer.prefix.length));
  transfer.nextIndex += 1;
}

function validateTransferPayload(transfer) {
  if (transfer.nextIndex !== transfer.chunkCount || transfer.totalChars !== transfer.base64Length) {
    throw new Error('Photoshop 图片分块数量或大小不匹配');
  }
  const byteCount = transfer.totalChars / 4 * 3 - transfer.padding;
  if (byteCount !== transfer.sizeBytes) throw new Error('Photoshop PNG 图片大小与声明不匹配');
  const signature = Buffer.from(transfer.prefix, 'base64');
  if (signature.length < PNG_SIGNATURE.length || !signature.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error('仅支持不超过 50 MB 的 PNG 图片');
  }
}

function validateTransferEnd(message, transfer) {
  if (message.direction !== transfer.direction || message.requestId !== transfer.requestId) {
    throw new Error('Photoshop 图片结束消息无效');
  }
  validateTransferPayload(transfer);
}

function canvasTransferEvent(message, transfer) {
  if (message.type === 'image-transfer-start') {
    return {
      phase: 'start', requestId: transfer.requestId, filename: transfer.filename,
      mimeType: transfer.mimeType, mode: transfer.mode, sizeBytes: transfer.sizeBytes,
      chunkCount: transfer.chunkCount,
      ...(transfer.psContext ? { psContext: transfer.psContext } : {})
    };
  }
  if (message.type === 'image-transfer-chunk') {
    return { phase: 'chunk', requestId: transfer.requestId, index: message.index, data: message.data };
  }
  return { phase: 'end', requestId: transfer.requestId };
}

function sendSocketMessage(client, message) {
  return new Promise((resolve, reject) => {
    if (client.socket.readyState !== WebSocket.OPEN) {
      reject(new Error('Photoshop 插件已断开连接'));
      return;
    }
    client.socket.send(JSON.stringify(message), (error) => error ? reject(error) : resolve());
  });
}

class PhotoshopBridge extends EventEmitter {
  constructor({ host = DEFAULT_HOST, port = DEFAULT_PORT, onImage, authorizeConnection } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.onImage = onImage;
    this.authorizeConnection = authorizeConnection;
    this.server = null;
    this.client = null;
    this.lastDeniedAt = 0;
    this.approvedPluginIds = new Set();
  }

  async start() {
    if (this.server) return this.getStatus();
    const server = new WebSocket.Server({
      host: this.host,
      port: this.port,
      maxPayload: MAX_MESSAGE_BYTES,
      perMessageDeflate: false
    });
    this.server = server;
    server.on('connection', (socket, request) => this.acceptConnection(socket, request));
    server.on('error', (error) => this.emit('server-error', error));
    await new Promise((resolve, reject) => {
      const onListening = () => {
        server.off('error', onError);
        const address = server.address();
        if (address && typeof address === 'object') this.port = address.port;
        resolve();
      };
      const onError = (error) => {
        server.off('listening', onListening);
        server.close();
        this.server = null;
        reject(error);
      };
      server.once('listening', onListening);
      server.once('error', onError);
    });
    return this.getStatus();
  }

  getStatus() {
    const connected = Boolean(this.client?.token && this.client.socket.readyState === WebSocket.OPEN);
    return {
      connected,
      pluginId: connected ? this.client.pluginId : '',
      version: connected ? this.client.version : '',
      protocolVersion: connected ? (this.client.protocolVersion || 1) : 0,
      capabilities: connected ? (this.client.capabilities || []) : [],
      host: this.host,
      port: this.port
    };
  }

  publishStatus() {
    this.emit('status', this.getStatus());
  }

  acceptConnection(socket, request) {
    const remoteAddress = String(request?.socket?.remoteAddress || '');
    const loopback = remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1';
    if (!loopback || this.client) {
      socket.close(1008, '画境仅接受本机的单个 Photoshop 插件连接');
      return;
    }
    const client = {
      socket, token: '', pluginId: '', version: '', pending: new Map(),
      incomingTransfers: new Map(), incomingQueue: Promise.resolve(), helloTimer: null, authorizing: false
    };
    this.client = client;
    client.helloTimer = setTimeout(() => socket.close(1008, 'Photoshop 插件握手超时'), HELLO_TIMEOUT_MS);
    socket.on('message', (raw) => {
      void this.handleMessage(client, raw).catch((error) => {
        this.emit('client-error', error);
        if (socket.readyState === WebSocket.OPEN) socket.close(1011, '处理消息失败');
      });
    });
    socket.once('close', () => {
      clearTimeout(client.helloTimer);
      for (const pending of client.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Photoshop 插件已断开连接'));
      }
      client.pending.clear();
      client.incomingTransfers.clear();
      if (this.client === client) this.client = null;
      this.publishStatus();
    });
    socket.on('error', (error) => this.emit('client-error', error));
    this.publishStatus();
  }

  async handleMessage(client, raw) {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      client.socket.close(1007, '消息格式无效');
      return;
    }
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      client.socket.close(1007, '消息格式无效');
      return;
    }
    if (!client.token) {
      if (message.type !== 'hello' || !PLUGIN_IDS.has(message.pluginId) || client.authorizing) {
        client.socket.close(1008, 'Photoshop 插件握手无效');
        return;
      }
      if (Date.now() - this.lastDeniedAt < AUTH_RETRY_COOLDOWN_MS) {
        client.socket.close(1008, 'Photoshop 连接请求刚被拒绝，请稍后重试');
        return;
      }
      clearTimeout(client.helloTimer);
      client.authorizing = true;
      const peer = {
        pluginId: message.pluginId,
        version: String(message.version || '').slice(0, 32),
        protocolVersion: message.protocolVersion === 2 ? 2 : 1,
        capabilities: Array.isArray(message.capabilities)
          ? message.capabilities.filter((c) => typeof c === 'string' && c.length <= 40).slice(0, 16)
          : []
      };
      let approved = this.approvedPluginIds.has(peer.pluginId);
      try {
        if (!approved) {
          approved = typeof this.authorizeConnection === 'function'
            && await this.authorizeConnection(peer) === true;
        }
      } finally {
        client.authorizing = false;
      }
      if (!approved) {
        this.lastDeniedAt = Date.now();
        client.socket.close(1008, 'Photoshop 连接请求未获批准');
        return;
      }
      if (this.client !== client || client.socket.readyState !== WebSocket.OPEN) return;
      this.approvedPluginIds.add(peer.pluginId);
      client.pluginId = peer.pluginId;
      client.version = peer.version;
      client.protocolVersion = peer.protocolVersion;
      client.capabilities = peer.capabilities;
      client.token = randomBytes(32).toString('hex');
      client.socket.send(JSON.stringify({ type: 'session', token: client.token, protocolVersion: client.protocolVersion }));
      this.publishStatus();
      return;
    }
    if (message.token !== client.token) {
      client.socket.close(1008, 'Photoshop 会话凭证无效');
      return;
    }
    if (message.type === 'ack') {
      const pending = client.pending.get(message.requestId);
      if (!pending) return;
      if (message.ok === true && !pending.endSent) return;
      clearTimeout(pending.timer);
      client.pending.delete(message.requestId);
      if (message.ok === true) pending.resolve({ ok: true });
      else {
        const err = new Error(String(message.error || 'Photoshop 操作失败').slice(0, 300));
        if (typeof message.errorCode === 'string' && /^[A-Z0-9_]{1,40}$/.test(message.errorCode)) {
          err.code = message.errorCode;
        }
        pending.reject(err);
      }
      return;
    }
    if (['image-transfer-start', 'image-transfer-chunk', 'image-transfer-end'].includes(message.type)) {
      await this.queueIncomingTransfer(client, message);
      return;
    }
    await this.handleIncomingTransfer(client, message);
  }

  queueIncomingTransfer(client, message) {
    const result = client.incomingQueue.then(() => this.handleIncomingTransfer(client, message));
    client.incomingQueue = result.catch((error) => this.emit('client-error', error));
    return result;
  }

  async handleIncomingTransfer(client, message) {
    const requestId = typeof message.requestId === 'string' ? message.requestId : '';
    try {
      if (!['image-transfer-start', 'image-transfer-chunk', 'image-transfer-end'].includes(message.type)) {
        throw new Error('Photoshop 图片消息类型无效');
      }
      if (typeof this.onImage !== 'function') throw new Error('画布图片接收服务尚未就绪');
      if (message.type === 'image-transfer-start') {
        if (client.incomingTransfers.size && !client.incomingTransfers.has(requestId)) {
          throw new Error('Photoshop 图片传输正在进行');
        }
        const transfer = validateTransferMetadata(message, 'photoshop-to-canvas', ['selected-layer', 'composite', 'selection-crop']);
        client.incomingTransfers.set(requestId, transfer);
        await this.onImage(canvasTransferEvent(message, transfer));
        return;
      }
      const transfer = client.incomingTransfers.get(requestId);
      if (!transfer) throw new Error('Photoshop 图片传输未开始');
      if (message.type === 'image-transfer-chunk') {
        validateTransferChunk(message, transfer);
        await this.onImage(canvasTransferEvent(message, transfer));
        return;
      }
      validateTransferEnd(message, transfer);
      await this.onImage(canvasTransferEvent(message, transfer));
      client.incomingTransfers.delete(requestId);
      this.sendTransferAck(client, requestId, true);
    } catch (error) {
      client.incomingTransfers.delete(requestId);
      this.sendTransferAck(client, requestId, false, error);
    }
  }

  sendTransferAck(client, requestId, ok, error) {
    if (client.socket.readyState !== WebSocket.OPEN) return;
    const ack = { type: 'ack', requestId, token: client.token, ok };
    if (!ok) ack.error = String(error?.message || error || 'Photoshop 图片传输失败').slice(0, 300);
    client.socket.send(JSON.stringify(ack), (sendError) => {
      if (sendError) this.emit('client-error', sendError);
    });
  }

  getConnectedClient() {
    const client = this.client;
    if (!client?.token || client.socket.readyState !== WebSocket.OPEN) {
      throw new Error('Photoshop 未连接，请先打开并连接插件面板');
    }
    return client;
  }

  #refreshAckTimeout(requestId, pending) {
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      this.cancelImageTransfer(requestId, new Error('等待 Photoshop 完成传图超时'));
    }, ACK_TIMEOUT_MS);
  }

  async beginImageTransfer(metadata) {
    const client = this.getConnectedClient();
    const transfer = validateTransferMetadata({
      ...metadata,
      requestId: 'pending',
      direction: 'canvas-to-photoshop'
    }, 'canvas-to-photoshop', ['new-document', 'new-layer', 'layer-backfill']);
    if (transfer.mode === 'layer-backfill' && (client.protocolVersion || 1) < 2) {
      const err = new Error('当前 Photoshop 插件版本过低（v1），请更新插件以支持精确图层回填');
      err.code = 'UNSUPPORTED_MODE';
      throw err;
    }
    const requestId = randomUUID();
    transfer.requestId = requestId;
    const start = {
      type: 'image-transfer-start',
      direction: 'canvas-to-photoshop',
      requestId,
      token: client.token,
      mimeType: transfer.mimeType,
      filename: transfer.filename,
      mode: transfer.mode,
      sizeBytes: transfer.sizeBytes,
      chunkCount: transfer.chunkCount,
      ...(transfer.backfill ? { backfill: transfer.backfill } : {})
    };
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    promise.catch(() => {});
    const pending = {
      resolve,
      reject,
      promise,
      endSent: false,
      transfer,
      timer: null
    };
    this.#refreshAckTimeout(requestId, pending);
    client.pending.set(requestId, pending);
    try {
      await sendSocketMessage(client, start);
    } catch (error) {
      clearTimeout(pending.timer);
      client.pending.delete(requestId);
      reject(error);
      throw error;
    }
    return requestId;
  }

  async sendImageChunk({ requestId, index, data }) {
    const client = this.getConnectedClient();
    const pending = client.pending.get(requestId);
    if (!pending || pending.endSent) throw new Error('Photoshop 图片传输请求不存在');
    const transfer = pending.transfer;
    try {
      validateTransferChunk({
        type: 'image-transfer-chunk', direction: 'canvas-to-photoshop', requestId, index, data
      }, transfer);
      await sendSocketMessage(client, {
        type: 'image-transfer-chunk', direction: 'canvas-to-photoshop',
        requestId, token: client.token, index, data
      });
      if (client.pending.get(requestId) === pending && !pending.endSent) {
        this.#refreshAckTimeout(requestId, pending);
      }
    } catch (error) {
      this.cancelImageTransfer(requestId, error);
      throw error;
    }
  }

  async finishImageTransfer(requestId) {
    const client = this.getConnectedClient();
    const pending = client.pending.get(requestId);
    if (!pending || pending.endSent) throw new Error('Photoshop 图片传输请求不存在');
    try {
      const transfer = pending.transfer;
      validateTransferPayload(transfer);
      pending.endSent = true;
      await sendSocketMessage(client, {
        type: 'image-transfer-end', direction: 'canvas-to-photoshop', requestId, token: client.token
      });
      if (client.pending.get(requestId) === pending) this.#refreshAckTimeout(requestId, pending);
    } catch (error) {
      this.cancelImageTransfer(requestId, error);
      throw error;
    }
    return pending.promise;
  }

  async cancelImageTransfer(requestId, error = 'Photoshop 图片传输已取消') {
    const client = this.client;
    const pending = client?.pending.get(requestId);
    if (!pending) return false;
    if (client.token && client.socket.readyState === WebSocket.OPEN && !pending.endSent) {
      pending.endSent = true;
      void sendSocketMessage(client, {
        type: 'image-transfer-end', direction: 'canvas-to-photoshop', requestId, token: client.token
      }).catch((sendError) => this.emit('client-error', sendError));
    }
    clearTimeout(pending.timer);
    client.pending.delete(requestId);
    pending.reject(new Error(String(error?.message || error).slice(0, 300)));
    return true;
  }

  async sendImage({ dataUrl, filename, mode, backfill }) {
    const image = normalizeImageDataUrl(dataUrl, filename, mode);
    const padding = image.data.endsWith('==') ? 2 : image.data.endsWith('=') ? 1 : 0;
    const sizeBytes = image.data.length / 4 * 3 - padding;
    const chunkCount = Math.ceil(image.data.length / MAX_TRANSFER_CHUNK_CHARS);
    const requestId = await this.beginImageTransfer({
      mimeType: image.mimeType,
      filename: image.filename,
      mode: image.mode,
      sizeBytes,
      chunkCount,
      ...(backfill ? { backfill } : {})
    });
    try {
      for (let index = 0; index < chunkCount; index += 1) {
        const offset = index * MAX_TRANSFER_CHUNK_CHARS;
        await this.sendImageChunk({ requestId, index, data: image.data.slice(offset, offset + MAX_TRANSFER_CHUNK_CHARS) });
      }
      return await this.finishImageTransfer(requestId);
    } catch (error) {
      await this.cancelImageTransfer(requestId, error);
      throw error;
    }
  }

  async close() {
    const server = this.server;
    this.server = null;
    if (!server) return;
    if (this.client?.socket.readyState === WebSocket.OPEN) this.client.socket.close(1001, '画境已关闭');
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
    this.client = null;
    this.publishStatus();
  }
}

module.exports = {
  PhotoshopBridge,
  normalizeImageDataUrl,
  DEFAULT_HOST,
  DEFAULT_PORT,
  MAX_IMAGE_BYTES,
  MAX_TRANSFER_CHUNK_CHARS
};
