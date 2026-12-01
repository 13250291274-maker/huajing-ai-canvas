(function installZipExportPolicy(global) {
  "use strict";

  const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    return value >>> 0;
  });

  function toBytes(value) {
    if (value instanceof Uint8Array) return value;
    // [FIX] ArrayBuffer 不可迭代，原写法 `Uint8Array.from(buffer)` 会得到空数组，
    // 静默产出 0 字节的 ZIP 条目。
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return Uint8Array.from(value || []);
  }

  function crc32(bytes) {
    let value = 0xffffffff;
    for (const byte of toBytes(bytes)) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
  }

  // 与 slicePolicy 共用同一份文件名清洗规则。
  const { sanitizeFilename } = globalThis.__jsbPolicyUtils || {};
  if (typeof sanitizeFilename !== "function") throw new Error("policyUtils.js 未加载：zipExportPolicy 依赖共享工具层");

  function dedupeNames(names) {
    const used = new Set();
    const nextNumbers = new Map();
    return names.map((rawName) => {
      const name = String(rawName ?? "");
      let suffix = nextNumbers.get(name) || 1;
      let candidate = suffix === 1 ? name : `${name}-${suffix}`;
      while (used.has(candidate)) {
        suffix += 1;
        candidate = `${name}-${suffix}`;
      }
      nextNumbers.set(name, suffix + 1);
      used.add(candidate);
      return candidate;
    });
  }

  function writeUint16(view, offset, value) {
    view.setUint16(offset, value, true);
  }

  function writeUint32(view, offset, value) {
    view.setUint32(offset, value >>> 0, true);
  }

  function buildZip(files) {
    const encoder = new TextEncoder();
    const normalized = (Array.isArray(files) ? files : []).map((file) => ({
      name: String(file?.name ?? ""),
      nameBytes: encoder.encode(String(file?.name ?? "")),
      bytes: toBytes(file?.bytes),
      crc: crc32(file?.bytes)
    }));
    const localSize = normalized.reduce((total, file) => total + 30 + file.nameBytes.length + file.bytes.length, 0);
    const centralSize = normalized.reduce((total, file) => total + 46 + file.nameBytes.length, 0);
    if (normalized.length > 65535 || normalized.some((file) => file.nameBytes.length > 65535)
      || localSize + centralSize + 22 > 0xffffffff) {
      throw new RangeError("导出超出 ZIP 格式容量，请分批下载");
    }
    const output = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(output.buffer);
    const centralOffset = localSize;
    let offset = 0;
    const entries = [];

    for (const file of normalized) {
      const localOffset = offset;
      writeUint32(view, offset, 0x04034b50);
      writeUint16(view, offset + 4, 20);
      writeUint16(view, offset + 6, 0x0800);
      writeUint16(view, offset + 8, 0);
      writeUint16(view, offset + 10, 0);
      writeUint16(view, offset + 12, 0);
      writeUint32(view, offset + 14, file.crc);
      writeUint32(view, offset + 18, file.bytes.length);
      writeUint32(view, offset + 22, file.bytes.length);
      writeUint16(view, offset + 26, file.nameBytes.length);
      writeUint16(view, offset + 28, 0);
      output.set(file.nameBytes, offset + 30);
      output.set(file.bytes, offset + 30 + file.nameBytes.length);
      offset += 30 + file.nameBytes.length + file.bytes.length;
      entries.push({ ...file, localOffset });
    }

    for (const file of entries) {
      writeUint32(view, offset, 0x02014b50);
      writeUint16(view, offset + 4, 20);
      writeUint16(view, offset + 6, 20);
      writeUint16(view, offset + 8, 0x0800);
      writeUint16(view, offset + 10, 0);
      writeUint16(view, offset + 12, 0);
      writeUint16(view, offset + 14, 0);
      writeUint32(view, offset + 16, file.crc);
      writeUint32(view, offset + 20, file.bytes.length);
      writeUint32(view, offset + 24, file.bytes.length);
      writeUint16(view, offset + 28, file.nameBytes.length);
      writeUint16(view, offset + 30, 0);
      writeUint16(view, offset + 32, 0);
      writeUint16(view, offset + 34, 0);
      writeUint16(view, offset + 36, 0);
      writeUint32(view, offset + 38, 0);
      writeUint32(view, offset + 42, file.localOffset);
      output.set(file.nameBytes, offset + 46);
      offset += 46 + file.nameBytes.length;
    }

    writeUint32(view, offset, 0x06054b50);
    writeUint16(view, offset + 4, 0);
    writeUint16(view, offset + 6, 0);
    writeUint16(view, offset + 8, entries.length);
    writeUint16(view, offset + 10, entries.length);
    writeUint32(view, offset + 12, centralSize);
    writeUint32(view, offset + 16, centralOffset);
    writeUint16(view, offset + 20, 0);
    return output;
  }

  function buildEntryNames(nodes) {
    const names = (Array.isArray(nodes) ? nodes : []).map((node, position) => {
      const rawIndex = Number(node?.index);
      const serial = Number.isFinite(rawIndex) ? Math.max(1, Math.trunc(rawIndex) + 1) : position + 1;
      const number = String(serial).padStart(2, "0");
      const prompt = String(node?.prompt || node?.title || "未命名").replace(/\s+/g, " ").trim();
      const summary = sanitizeFilename(Array.from(prompt).slice(0, 24).join(""), "未命名");
      const width = Math.max(0, Math.round(Number(node?.width) || 0));
      const height = Math.max(0, Math.round(Number(node?.height) || 0));
      return sanitizeFilename(`${number}-${summary}-${width}x${height}`, `${number}-未命名-${width}x${height}`);
    });
    return dedupeNames(names);
  }

  const api = { crc32, sanitizeFilename, dedupeNames, buildZip, buildEntryNames };
  global.__jsbZipExportPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
