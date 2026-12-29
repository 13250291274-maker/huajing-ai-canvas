# 画境 AI 画布 4.0.0-beta.2 发布说明（4.0 升级路线 P4）

> 本版本是 4.0 升级路线第四阶段（**P4：画布内核绞杀者源码化重建**）预览版。在保持既有 `legacy` 稳定内核默认运行与全部数据 100% 兼容的前提下，提供可随时切换的 4.0 源码化新内核 `canvas-app/`。

## 本次核心改动

1. **核心画布数据契约与无损仓储（`canvas-app/schema/`、`canvas-app/src/storage/coreRepository.js`）**
   - 固化 `gpt-node-canvas.schema.json`（IDB v20 / Dexie v2，完整覆盖 `projects` / `assets` / `runs` / `libraryItems` / `settings` 五张表索引）及项目导入导出 v1 契约，保留全部历史未知扩展字段。
   - 仓储内置原生写锁（`pauseWrites` / `resumeWrites` / `withWritePermit`），便携备份与迁移期间不再依赖改写 `IDBDatabase.prototype.transaction` 原型补丁。
2. **源码化 React 19 + XYFlow v13 画布内核与原生插件（`canvas-app/src/`）**
   - 以原生插件重构排列避让（`createNativeArrangePlugin`）、对比节点防误拖（`createNativeCompareNodePlugin`）、视口裁剪与负载分级（`createNativeViewportCullingPlugin`）及后台消息桥接（`createNativeRuntimeBridgePlugin`），实现 **0 DOM 观察器、0 `.react-flow__*` DOM 爬虫选择器**。
   - 自动对接现有 `__jsbCanvasWorkbenchBridge` 契约，无缝衔接工作台画廊、配方与导出能力。
3. **绞杀者双内核切换开关（`canvasEngine=legacy|next`）**
   - 通过 `renderer/canvas/workbench/canvasEnginePolicy.mjs` 与 `coreWriteGateEntry.mjs` 按需动态加载 `canvas-next.js`/`canvas-next.css` 或旧版主包。
   - 在工作台「备份与维护」页签新增「画布内核引擎」切换卡片（不增加画布顶栏按钮），也支持 URL 参数 `?canvasEngine=next` 临时启用。
4. **构建漂移校验与 50 / 200 / 500 节点性能基准**
   - 新增 `npm run build:canvas-app` / `build:canvas-app:check` 并接入 `verify-release` 与 CI。
   - 新增 `npm run bench:canvas` 性能基准测试并接入 Nightly CI（Node v24.19.0 实测：200 节点单帧视口裁剪+拖拽计算 **0.042 ms**，100 节点智能网格重排 **0.156 ms**，远优于 16.6 ms / 60 fps 门禁）。

## 兼容性与验证

- **数据兼容**：`gpt-node-canvas` 维持 IDB v20 / Dexie v2，`huajing-workbench` 维持 v8，便携备份维持 v4，预发布 `-beta` 数据目录与稳定版自动隔离。
- **验证清单**：`npm run build:background:check`、`npm run build:canvas-app:check`、`npm run verify-release`、`npm run lint`、`npm run typecheck`、`npm run bench:canvas`、`npm run metrics` 基线无回退检查与全量 `npm test` 全部通过。
