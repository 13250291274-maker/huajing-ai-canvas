const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'canvas', 'background.js'), 'utf8');
const start = SOURCE.indexOf('if (message.type === "DOWNLOAD_ASSET") {');
const end = SOURCE.indexOf('if ((message.type === "TASK_RESULT"', start);
const handler = SOURCE.slice(start, end);

test('画布图片下载在读取前限额，并以字节传输避免 Base64 扩容', () => {
  assert.ok(start >= 0 && end > start, '必须定位到 DOWNLOAD_ASSET 处理器');
  const sizeGuard = handler.indexOf('blob.size > CANVAS_DOWNLOAD_MAX_BYTES');
  const readBytes = handler.indexOf('await blob.arrayBuffer()');
  assert.ok(sizeGuard >= 0 && sizeGuard < readBytes, 'Blob 大小必须在 arrayBuffer 分配前校验');
  assert.match(handler, /url:\s*"",\s*bytes/);
  assert.doesNotMatch(handler, /bytesToBase64\s*\(/);
});
