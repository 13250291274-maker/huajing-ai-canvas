'use strict';

/**
 * 画境 AI 画布 本地诊断包导出与本地崩溃转储配置（P2 / 3.13.0）。
 *
 * 硬约束：
 * - 崩溃转储仅写入便携目录（data/temp/crashes），严禁联网自动上传（uploadToServer: false）；
 * - 诊断包为纯本地 ZIP 文件（无额外第三方压缩依赖），默认仅落盘到用户选定路径，不上传；
 * - 严格脱敏：剥离 Cookie、Token、密钥、Base64/DataURL 图片等敏感或巨型字段。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');

const BUNDLE_FORMAT = 'huajing-diagnostic-bundle';
const BUNDLE_FORMAT_VERSION = 1;
const MAX_STRING_LENGTH = 4096;
const MAX_ARRAY_ITEMS = 500;
const MAX_OBJECT_DEPTH = 10;

const SENSITIVE_KEY_RE = /(?:cookie|authorization|token|password|passwd|secret|apikey|api_key|sessionid|set-cookie|base64|dataurl|imagebytes|blob)/i;
const DATA_URL_RE = /^data:[^;,\s]+;base64,/i;

// 预计算 IEEE 802.3 CRC32 查找表
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimeDate(date) {
  const d = date instanceof Date ? date : new Date();
  const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const year = Math.max(1980, d.getFullYear()) - 1980;
  const dosDate = ((year & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * 纯 Node 构建标准 PKZIP（Deflate + UTF-8 文件名标志），零外部运行时依赖。
 * @param {Array<{ name: string, content: Buffer|string }>} entries
 * @returns {Buffer}
 */
function buildZipBuffer(entries, nowDate = new Date()) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { dosTime, dosDate } = dosTimeDate(nowDate);

  for (const entry of entries) {
    const cleanName = String(entry.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanName || cleanName.includes('..')) {
      throw new TypeError(`Invalid zip entry path: ${entry.name}`);
    }
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content ?? ''), 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // Deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // Deflate
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralSize = centralParts.reduce((sum, buf) => sum + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function sanitizeDiagnosticValue(value, depth = 0) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isNaN(value) ? null : value;
  }
  if (typeof value === 'string') {
    if (DATA_URL_RE.test(value)) return `[redacted-data-url:${value.length}B]`;
    if (value.length > MAX_STRING_LENGTH) return `${value.slice(0, MAX_STRING_LENGTH)}...[truncated:${value.length}B]`;
    return value;
  }
  if (depth >= MAX_OBJECT_DEPTH) return '[max-depth]';
  if (Array.isArray(value)) {
    const sliced = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeDiagnosticValue(item, depth + 1));
    if (value.length > MAX_ARRAY_ITEMS) sliced.push(`[truncated:${value.length - MAX_ARRAY_ITEMS} more items]`);
    return sliced;
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[redacted]';
      } else {
        out[k] = sanitizeDiagnosticValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function configureLocalCrashReporter({ app, crashReporter, crashesDirectory, productName = '画境 AI 画布' } = {}) {
  if (!crashReporter || typeof crashReporter.start !== 'function') {
    return { configured: false, crashesDirectory: null };
  }
  const targetDir = crashesDirectory || (app?.getPath ? path.join(app.getPath('temp'), 'crashes') : null);
  if (targetDir) {
    try {
      fs.mkdirSync(targetDir, { recursive: true });
      if (typeof app?.setPath === 'function') {
        app.setPath('crashDumps', targetDir);
      }
    } catch {
      /* 回退到 Electron 默认本地目录 */
    }
  }
  try {
    crashReporter.start({
      productName,
      companyName: 'Huajing',
      submitURL: '',
      uploadToServer: false,
      compress: true
    });
    return { configured: true, crashesDirectory: targetDir, uploadToServer: false };
  } catch (error) {
    return {
      configured: false,
      crashesDirectory: targetDir,
      uploadToServer: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function listLocalCrashDumps(crashesDirectory) {
  if (!crashesDirectory) return [];
  const results = [];
  async function walk(dir, depth = 0) {
    if (depth > 3) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && /\.(dmp|log|txt|meta)$/i.test(entry.name)) {
        try {
          const stat = await fsp.stat(full);
          results.push({
            name: path.relative(crashesDirectory, full).split(path.sep).join('/'),
            bytes: stat.size,
            modifiedAt: new Date(stat.mtimeMs).toISOString()
          });
        } catch {
          /* ignore vanished file */
        }
      }
    }
  }
  await walk(crashesDirectory);
  return results.sort((a, b) => (b.modifiedAt > a.modifiedAt ? 1 : -1)).slice(0, 50);
}

function createDiagnosticBundleSink({
  app,
  dialog,
  getOwner = () => undefined,
  getCrashesDirectory = () => null,
  getUpdaterStatus = () => null,
  now = () => new Date()
} = {}) {
  async function exportBundle(payload = {}) {
    const timestamp = now();
    const version = typeof app?.getVersion === 'function' ? app.getVersion() : '0.0.0';
    const stamp = timestamp.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const defaultName = `huajing-diagnostics-v${version}-${stamp}.zip`;

    let outputPath = typeof payload.targetPath === 'string' && payload.targetPath.trim()
      ? payload.targetPath.trim()
      : null;

    if (!outputPath) {
      if (!dialog || typeof dialog.showSaveDialog !== 'function') {
        throw new Error('当前环境不支持保存文件对话框。');
      }
      const chosen = await dialog.showSaveDialog(getOwner(), {
        title: '导出本地诊断包（不自动上传）',
        defaultPath: defaultName,
        filters: [{ name: 'ZIP 诊断包', extensions: ['zip'] }]
      });
      if (chosen.canceled || !chosen.filePath) {
        return { canceled: true, exported: false };
      }
      outputPath = chosen.filePath;
    }

    const crashesDirectory = getCrashesDirectory();
    const crashDumps = await listLocalCrashDumps(crashesDirectory);
    const updaterStatus = sanitizeDiagnosticValue(getUpdaterStatus());

    const manifest = {
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      createdAt: timestamp.toISOString(),
      uploadPolicy: 'local-only-never-auto-uploaded',
      app: {
        version,
        name: typeof app?.getName === 'function' ? app.getName() : '画境 AI 画布',
        isPackaged: Boolean(app?.isPackaged)
      },
      environment: {
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        nodeVersion: process.version,
        electronVersion: process.versions?.electron || null
      },
      updaterStatus,
      crashDumpCount: crashDumps.length,
      crashDumps
    };

    const readme = [
      '画境 AI 画布 本地诊断包',
      `生成时间: ${manifest.createdAt}`,
      `软件版本: ${manifest.app.version}`,
      '',
      '隐私说明：',
      '1. 本诊断包仅保存在你选择的本地路径，软件默认绝不自动上传；',
      '2. 导出过程已自动剥离 Cookie、Token、密钥与图片 Base64/原图二进制数据；',
      '3. 如需排查问题，可将此 ZIP 文件手动发送给开发者。'
    ].join('\r\n');

    const entries = [
      { name: 'README.txt', content: readme },
      { name: 'manifest.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
      { name: 'diagnostics/general.json', content: `${JSON.stringify(sanitizeDiagnosticValue(payload.diagnostics || []), null, 2)}\n` },
      { name: 'diagnostics/return-trace.json', content: `${JSON.stringify(sanitizeDiagnosticValue(payload.returnTrace || []), null, 2)}\n` },
      { name: 'diagnostics/failures.json', content: `${JSON.stringify(sanitizeDiagnosticValue(payload.failures || []), null, 2)}\n` },
      { name: 'diagnostics/queue-snapshot.json', content: `${JSON.stringify(sanitizeDiagnosticValue(payload.queueSnapshot || null), null, 2)}\n` }
    ];

    const zipBuffer = buildZipBuffer(entries, timestamp);
    await fsp.mkdir(path.dirname(outputPath), { recursive: true });
    const tempPath = `${outputPath}.tmp-${randomUUID()}`;
    try {
      await fsp.writeFile(tempPath, zipBuffer);
      await fsp.rename(tempPath, outputPath);
    } catch (error) {
      await fsp.unlink(tempPath).catch(() => {});
      throw error;
    }

    return {
      canceled: false,
      exported: true,
      filePath: outputPath,
      bytes: zipBuffer.length,
      entryCount: entries.length,
      crashDumpCount: crashDumps.length
    };
  }

  return Object.freeze({
    exportBundle
  });
}

module.exports = {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  buildZipBuffer,
  configureLocalCrashReporter,
  createDiagnosticBundleSink,
  listLocalCrashDumps,
  sanitizeDiagnosticValue
};
