(() => {
  "use strict";

  const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
  const MAX_TRANSFER_CHUNK_CHARS = 256 * 1024;
  const MAX_TRANSFER_CHUNK_BYTES = MAX_TRANSFER_CHUNK_CHARS / 4 * 3;
  const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  function base64Value(code) {
    if (code >= 0x41 && code <= 0x5a) return code - 0x41;
    if (code >= 0x61 && code <= 0x7a) return code - 0x47;
    if (code >= 0x30 && code <= 0x39) return code + 0x04;
    if (code === 0x2b) return 62;
    if (code === 0x2f) return 63;
    return -1;
  }

  function isValidBase64(value) {
    if (!value || (value.length & 3) !== 0) return false;
    const lastQuartet = value.length - 4;

    for (let offset = 0; offset < value.length; offset += 4) {
      const first = base64Value(value.charCodeAt(offset));
      const second = base64Value(value.charCodeAt(offset + 1));
      const thirdCode = value.charCodeAt(offset + 2);
      const fourthCode = value.charCodeAt(offset + 3);
      if (first < 0 || second < 0) return false;

      if (thirdCode === 0x3d) {
        if (offset !== lastQuartet || fourthCode !== 0x3d || (second & 0x0f) !== 0) return false;
        continue;
      }

      const third = base64Value(thirdCode);
      if (third < 0) return false;
      if (fourthCode === 0x3d) {
        if (offset !== lastQuartet || (third & 0x03) !== 0) return false;
        continue;
      }
      if (base64Value(fourthCode) < 0) return false;
    }

    return true;
  }

  function safePngFilename(value) {
    return String(value || "画境-Photoshop.png").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 120) || "画境-Photoshop.png";
  }

  function getTransferChunkCount(sizeBytes) {
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < PNG_SIGNATURE.length || sizeBytes > MAX_IMAGE_BYTES) {
      throw new Error("Photoshop PNG 图片无效或过大");
    }
    return Math.ceil(sizeBytes / MAX_TRANSFER_CHUNK_BYTES);
  }

  function decodeTransferChunk(value, index, chunkCount) {
    const data = String(value || "");
    if (!Number.isInteger(index) || !Number.isInteger(chunkCount) || index < 0 || index >= chunkCount
      || data.length > MAX_TRANSFER_CHUNK_CHARS || !isValidBase64(data)) {
      throw new Error("Photoshop 图片数据块无效或过大");
    }
    const isLast = index === chunkCount - 1;
    if (!isLast && (data.includes("=") || data.length !== MAX_TRANSFER_CHUNK_CHARS)) {
      throw new Error("Photoshop 图片数据块长度无效");
    }
    const binary = atob(data);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (!bytes.length || bytes.length > MAX_TRANSFER_CHUNK_BYTES) throw new Error("Photoshop 图片数据块无效或过大");
    return bytes;
  }

  async function* encodePngBlobChunks(blob) {
    if (!blob || typeof blob.slice !== "function") throw new Error("PNG 图片数据无效");
    const chunkCount = getTransferChunkCount(blob.size);
    for (let index = 0; index < chunkCount; index += 1) {
      const start = index * MAX_TRANSFER_CHUNK_BYTES;
      const bytes = new Uint8Array(await blob.slice(start, Math.min(blob.size, start + MAX_TRANSFER_CHUNK_BYTES)).arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 16_384) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384));
      }
      const data = btoa(binary);
      if (data.length > MAX_TRANSFER_CHUNK_CHARS) throw new Error("PNG 图片数据块超过传输限制");
      yield { index, data };
    }
  }

  function validateIncomingTransferStart(request) {
    if (!request || request.phase !== "start" || typeof request.requestId !== "string"
      || !/^[A-Za-z0-9_-]{1,100}$/.test(request.requestId) || request.mimeType !== "image/png"
      || !["selected-layer", "composite", "selection-crop"].includes(request.mode)) {
      throw new Error("Photoshop 图片传输信息无效");
    }
    const chunkCount = getTransferChunkCount(request.sizeBytes);
    if (request.chunkCount !== chunkCount) throw new Error("Photoshop 图片分块数量无效");
    return {
      requestId: request.requestId,
      filename: safePngFilename(request.filename),
      mimeType: "image/png",
      mode: request.mode,
      sizeBytes: request.sizeBytes,
      chunkCount,
      ...(request.psContext && typeof request.psContext === "object" ? { psContext: request.psContext } : {})
    };
  }

  function appendTransferChunk(transfer, request) {
    if (!transfer || !transfer.metadata || !Array.isArray(transfer.chunks)
      || request?.index !== transfer.nextIndex) {
      throw new Error("Photoshop 图片数据块顺序错误");
    }
    const bytes = decodeTransferChunk(request.data, request.index, transfer.metadata.chunkCount);
    const receivedBytes = transfer.receivedBytes + bytes.length;
    if (receivedBytes > transfer.metadata.sizeBytes) throw new Error("Photoshop 图片总大小超出声明值");
    transfer.chunks.push(bytes);
    transfer.receivedBytes = receivedBytes;
    transfer.nextIndex += 1;
    return bytes.length;
  }

  function createPhotoshopFileFromChunks(request, chunks, FileClass = globalThis.File) {
    if (!request || request.mimeType !== "image/png" || !["selected-layer", "composite", "selection-crop"].includes(request.mode)) {
      throw new Error("Photoshop 图片来源无效");
    }
    const expectedChunkCount = getTransferChunkCount(request.sizeBytes);
    if (request.chunkCount !== expectedChunkCount || !Array.isArray(chunks) || chunks.length !== expectedChunkCount) {
      throw new Error("Photoshop 图片数据块数量不匹配");
    }
    let sizeBytes = 0;
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      if (!(chunk instanceof Uint8Array) || !chunk.length || chunk.length > MAX_TRANSFER_CHUNK_BYTES
        || (index < chunks.length - 1 && chunk.length !== MAX_TRANSFER_CHUNK_BYTES)) {
        throw new Error("Photoshop 图片数据块无效");
      }
      sizeBytes += chunk.length;
    }
    if (sizeBytes !== request.sizeBytes) throw new Error("Photoshop 图片总大小不匹配");
    let signatureOffset = 0;
    for (const chunk of chunks) {
      for (const byte of chunk) {
        if (signatureOffset >= PNG_SIGNATURE.length) break;
        if (byte !== PNG_SIGNATURE[signatureOffset]) throw new Error("Photoshop 图片内容不是 PNG");
        signatureOffset += 1;
      }
      if (signatureOffset >= PNG_SIGNATURE.length) break;
    }
    if (signatureOffset !== PNG_SIGNATURE.length) throw new Error("Photoshop 图片内容不是 PNG");
    if (typeof FileClass !== "function") throw new Error("当前画布无法创建图片文件");
    return new FileClass(chunks, safePngFilename(request.filename), { type: "image/png" });
  }

  function createPhotoshopFile(request, FileClass = globalThis.File) {
    if (!request || request.mimeType !== "image/png") throw new Error("仅支持 PNG 图片");
    const data = String(request.data || "");
    if (!isValidBase64(data)) throw new Error("Photoshop 图片数据无效");
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    const decodedLength = data.length / 4 * 3 - padding;
    if (decodedLength > MAX_IMAGE_BYTES || decodedLength < PNG_SIGNATURE.length) throw new Error("Photoshop PNG 图片无效或过大");
    const binary = atob(data);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) throw new Error("Photoshop 图片内容不是 PNG");
    if (typeof FileClass !== "function") throw new Error("当前画布无法创建图片文件");
    return new FileClass([bytes], safePngFilename(request.filename), { type: "image/png" });
  }

  const api = {
    MAX_IMAGE_BYTES,
    MAX_TRANSFER_CHUNK_CHARS,
    MAX_TRANSFER_CHUNK_BYTES,
    appendTransferChunk,
    createPhotoshopFile,
    createPhotoshopFileFromChunks,
    decodeTransferChunk,
    encodePngBlobChunks,
    getTransferChunkCount,
    safePngFilename,
    validateIncomingTransferStart
  };
  globalThis.__jsbPhotoshopTransferPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
