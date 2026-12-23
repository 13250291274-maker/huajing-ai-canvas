(function installZipExportPolicy(global) {
  "use strict";

  const NAMING_TEMPLATES = Object.freeze(["summary", "project", "serial"]);
  const ORIENTATION_FILTERS = Object.freeze(["all", "portrait", "landscape", "square"]);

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

  function classifyOrientation(width, height) {
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    if (w <= 0 || h <= 0) return "unknown";
    const ratio = w / h;
    if (Math.abs(ratio - 1) <= 0.03) return "square";
    return h > w ? "portrait" : "landscape";
  }

  function orientationLabel(orientation) {
    return {
      portrait: "竖图",
      landscape: "横图",
      square: "方图",
      unknown: "未知"
    }[orientation] || "未知";
  }

  function filterResultEntries(entries, options = {}) {
    const source = Array.isArray(entries) ? entries : [];
    const orientation = ORIENTATION_FILTERS.includes(options.orientation) ? options.orientation : "all";
    const minShortSide = Math.max(0, Math.trunc(Number(options.minShortSide) || 0));
    const dedupeBySrc = options.dedupeBySrc !== false;

    const seenSrc = new Set();
    const deduped = [];
    for (const entry of source) {
      if (!entry) continue;
      const src = String(entry.src || "");
      if (dedupeBySrc && src) {
        if (seenSrc.has(src)) continue;
        seenSrc.add(src);
      }
      deduped.push(entry);
    }

    const stats = { total: deduped.length, portrait: 0, landscape: 0, square: 0, unknown: 0 };
    const matched = [];
    for (const entry of deduped) {
      const w = Math.max(0, Math.round(Number(entry.width) || 0));
      const h = Math.max(0, Math.round(Number(entry.height) || 0));
      const orient = classifyOrientation(w, h);
      stats[orient] = (stats[orient] || 0) + 1;

      if (orientation !== "all" && orient !== orientation) continue;
      if (minShortSide > 0) {
        const shortSide = Math.min(w, h);
        if (shortSide <= 0 || shortSide < minShortSide) continue;
      }
      matched.push(entry);
    }

    return {
      matched,
      excludedCount: Math.max(0, deduped.length - matched.length),
      stats
    };
  }

  function buildEntryNames(nodes, options = {}) {
    const list = Array.isArray(nodes) ? nodes : [];
    const template = NAMING_TEMPLATES.includes(options?.namingTemplate) ? options.namingTemplate : "summary";
    const hasCustomStart = Number.isSafeInteger(options?.startIndex) && options.startIndex >= 1;
    const startIndex = hasCustomStart ? options.startIndex : 1;
    const maxSerial = hasCustomStart
      ? startIndex + Math.max(0, list.length - 1)
      : Math.max(list.length, ...list.map((n, pos) => {
        const raw = Number(n?.index);
        return Number.isFinite(raw) ? Math.max(1, Math.trunc(raw) + 1) : pos + 1;
      }));
    const padWidth = Math.max(2, String(Math.max(1, maxSerial)).length);
    const projectPrefix = sanitizeFilename(
      Array.from(String(options?.projectName || "").replace(/\s+/g, " ").trim()).slice(0, 24).join(""),
      "画境成品"
    );

    const names = list.map((node, position) => {
      const rawIndex = Number(node?.index);
      const serial = hasCustomStart
        ? startIndex + position
        : (Number.isFinite(rawIndex) ? Math.max(1, Math.trunc(rawIndex) + 1) : position + 1);
      const number = String(serial).padStart(padWidth, "0");

      if (template === "serial") {
        return number;
      }
      if (template === "project") {
        return sanitizeFilename(`${projectPrefix}-${number}`, `画境成品-${number}`);
      }

      const prompt = String(node?.prompt || node?.title || "未命名").replace(/\s+/g, " ").trim();
      const summary = sanitizeFilename(Array.from(prompt).slice(0, 24).join(""), "未命名");
      const width = Math.max(0, Math.round(Number(node?.width) || 0));
      const height = Math.max(0, Math.round(Number(node?.height) || 0));
      return sanitizeFilename(`${number}-${summary}-${width}x${height}`, `${number}-未命名-${width}x${height}`);
    });
    return dedupeNames(names);
  }

  function escapeCsvCell(value) {
    const text = String(value ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (/[",\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function buildManifestCsv(records) {
    const header = ["序号", "导出文件名", "原节点标题", "宽(px)", "高(px)", "画幅方向", "提示词"];
    const lines = [header.map(escapeCsvCell).join(",")];
    const list = Array.isArray(records) ? records : [];
    list.forEach((record, index) => {
      const w = Math.max(0, Math.round(Number(record?.width) || 0));
      const h = Math.max(0, Math.round(Number(record?.height) || 0));
      const orient = orientationLabel(classifyOrientation(w, h));
      const row = [
        index + 1,
        String(record?.fileName || ""),
        String(record?.title || ""),
        w,
        h,
        orient,
        String(record?.prompt || "")
      ];
      lines.push(row.map(escapeCsvCell).join(","));
    });
    return `\uFEFF${lines.join("\r\n")}\r\n`;
  }

  function buildZipFilename(options = {}) {
    const parts = ["画境结果"];
    const rawProject = String(options.projectName || "").replace(/\s+/g, " ").trim();
    if (rawProject) {
      parts.push(sanitizeFilename(Array.from(rawProject).slice(0, 24).join(""), ""));
    }
    if (options.selectedOnly) parts.push("已选");
    const count = Math.max(0, Math.trunc(Number(options.count) || 0));
    if (count > 0) parts.push(`${count}张`);
    const ts = String(options.timestamp || "").trim();
    if (ts) parts.push(ts);
    const stem = sanitizeFilename(parts.filter(Boolean).join("-"), "画境结果");
    return `${stem}.zip`;
  }

  const api = {
    NAMING_TEMPLATES,
    ORIENTATION_FILTERS,
    crc32,
    sanitizeFilename,
    dedupeNames,
    buildZip,
    buildEntryNames,
    classifyOrientation,
    orientationLabel,
    filterResultEntries,
    buildManifestCsv,
    buildZipFilename
  };
  global.__jsbZipExportPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
