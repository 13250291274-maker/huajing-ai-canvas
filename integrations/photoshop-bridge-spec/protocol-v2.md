# 画境 ↔ Photoshop WebSocket 桥接协议 v2 规范

- **监听地址**：硬锁定本机回环 `127.0.0.1:47831`
- **向下兼容**：若插件未发送 `protocolVersion` 或发送 `protocolVersion: 1`，画境按 v1 兼容模式运行；仅支持 `v2` 能力协商的插件启用 `selection-crop` 与 `layer-backfill`。

---

## 1. 握手协商（`hello` → `session`）

插件连接后发送：
```json
{
  "type": "hello",
  "pluginId": "huajing-photoshop-uxp",
  "version": "2.5.0",
  "protocolVersion": 2,
  "capabilities": ["selection-crop", "layer-backfill"]
}
```
画境授权后返回：
```json
{
  "type": "session",
  "token": "<64-hex>",
  "protocolVersion": 2
}
```

---

## 2. PS → 画境：`selection-crop`（携带选区上下文）

`image-transfer-start` 允许 `mode: "selection-crop"` 并附带可选 `psContext`：
```json
{
  "type": "image-transfer-start",
  "direction": "photoshop-to-canvas",
  "requestId": "req-1",
  "token": "...",
  "mimeType": "image/png",
  "filename": "产品精修.png",
  "mode": "selection-crop",
  "sizeBytes": 123456,
  "chunkCount": 1,
  "psContext": {
    "documentId": "doc-42",
    "documentName": "主图.psd",
    "docWidth": 1600,
    "docHeight": 1600,
    "dpi": 72,
    "colorProfile": "sRGB IEC61966-2.1",
    "layerName": "图层 1",
    "selectionBounds": { "left": 200, "top": 300, "right": 800, "bottom": 900 }
  }
}
```

---

## 3. 画境 → PS：`layer-backfill`（Straight-Alpha 非破坏性坐标建新层回填）

`image-transfer-start` 允许 `mode: "layer-backfill"` 并附带 `backfill`：
```json
{
  "type": "image-transfer-start",
  "direction": "canvas-to-photoshop",
  "requestId": "req-2",
  "token": "...",
  "mimeType": "image/png",
  "filename": "画境精修_120000.png",
  "mode": "layer-backfill",
  "sizeBytes": 98765,
  "chunkCount": 1,
  "backfill": {
    "targetDocumentId": "doc-42",
    "layerName": "画境精修_120000",
    "preserveAlpha": true,
    "singleHistoryStep": true,
    "placement": {
      "left": 200,
      "top": 300,
      "width": 600,
      "height": 600,
      "docWidth": 1600,
      "docHeight": 1600
    }
  }
}
```

### PS 端结构化失败 `ack` 错误码
当无法精准回填时，插件应返回：
```json
{
  "type": "ack",
  "requestId": "req-2",
  "token": "...",
  "ok": false,
  "errorCode": "DIMENSIONS_CHANGED",
  "error": "目标文档尺寸已改变，无法按原坐标回填"
}
```
支持的标准错误码：
- `DOCUMENT_MISMATCH`：目标 `documentId` 未打开或已关闭
- `DIMENSIONS_CHANGED`：文档像素宽高与 `placement.docWidth/docHeight` 不一致
- `UNSUPPORTED_MODE`：旧版插件不支持 `layer-backfill`

---

## 4. UXP BatchPlay 回填核心参考片段
```js
// 在单一 historyState 内执行非破坏性新建图层 + 按绝对像素坐标平移落位
await core.executeAsModal(async () => {
  const doc = app.documents.find((d) => String(d.id) === backfill.targetDocumentId);
  if (!doc) throw Object.assign(new Error("目标文档已关闭"), { code: "DOCUMENT_MISMATCH" });
  if (doc.width !== backfill.placement.docWidth || doc.height !== backfill.placement.docHeight) {
    throw Object.assign(new Error("目标文档像素尺寸已变化"), { code: "DIMENSIONS_CHANGED" });
  }
  await doc.suspendHistory(backfill.layerName || "画境精修回填", async () => {
    // 1. Place embedded Straight-Alpha PNG as new smart/pixel layer
    // 2. Translate/align layer bounds to exact { left, top } in doc pixels
  });
}, { commandName: "画境精确回填图层" });
```
