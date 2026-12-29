# 画境 AI 画布 3.12.0 发布说明

基准版本：`3.11.1`（`main` 分支基准提交 `4e5c93b` / 标签 `v3.11.1`）  
本次升级定位：**4.0 升级路线 P1｜后台去产物化与数据层模块化**，不新增业务功能、不改变 IPC 通道与 IndexedDB / 便携备份版本号（`gpt-node-canvas` 保持 v20，`huajing-workbench` 保持 v8，便携备份保持 v4）。

## 核心改动

1. **还原 `background.js` 源码并接入构建与漂移门禁**
   - 核实原 `renderer/canvas/background.js` 内联的 6,200 行 Dexie 与官方 `dexie@4.4.5` 无任何语义差异，改为通过 npm `dexie@4.4.5` 依赖引入并由 `esbuild@0.28.2` 构建。
   - 按原产物模块标记完整还原全部自有源码至 `background-src/`（共 20 个 ESM 模块），新增 `scripts/build-background.cjs`（`npm run build:background` / `npm run build:background:check`），构建过程执行四重门禁：esbuild ESM 依赖图校验 → Dexie 供应商打包 → 按入口顺序拼接并合并外部相对导入 → 最终产物语法校验。
   - 在 `scripts/verify-release.cjs` 中内置字节级产物漂移检查，彻底杜绝后续直接手改 `renderer/canvas/background.js` 产物。
   - 纳入 `eslint.config.mjs` 全覆盖校验，`background-src/` 全部 20 个模块达到 0 ESLint 错误。

2. **拆分 `serviceWorker` 单体与补齐后台直接行为测试**
   - 将原 4,300 行后台协调器拆分为 6 个职责清晰的模块：`taskScheduler.js`、`workbenchRpcAndRouter.js`、`promptEnhancerBridge.js`、`lifecycleWatchdog.js`、`imageFetchAndVariants.js`、`failureAndMetrics.js`。
   - 新增 `tests/background-src-modules.test.cjs` 与 `tests/build-background.test.cjs`，直接通过原生 ESM + `fake-indexeddb` + `dexie@4.4.5` 验证图结构、文本过滤、协议白名单、镜像路由、核心库读写以及构建漂移门禁。

3. **拆分 `workbenchDb.mjs` 与建立版本化迁移注册表**
   - 将 `openDatabase` 内联建表逻辑提取至 `renderer/canvas/workbench/storage/migrations/`（`v01Core`、`v05Refinement`、`v06CreativeAndIndex`、`v07Recipes`、`v08TextLayers` 及统一注册表 `index.mjs`）。
   - 将原 2,000 行 `createWorkbenchDb` 函数按存储域拆分为 6 个零耦合仓储（`renderer/canvas/workbench/storage/repositories/`）：`batchWorkflowRepo`、`refinementRepo`、`galleryCatalogRepo`、`portableTransferRepo`、`creativeRepo`、`recipeTextMaintenanceRepo`；`workbenchDb.mjs` 精简为门面与 RPC 路由（4,929 行 → 2,793 行），对外 API 与所有 RPC 契约零变更。

4. **修复静态检查暴露的 3 处潜伏 `ReferenceError`**
   - 修复 `renderer/canvas/workbench/bootstrap.mjs` 导出配方 JSON 分支引用未定义 `documentObject` 的问题（改为 `document`）。
   - 修复 `galleryCatalogRepo.mjs`（原 `workbenchDb.mjs`）`findStaleProjectIndexes` 错误回调遗漏 `abort` 形参的问题。
   - 修复 `background-src/background/taskScheduler.js` `executeTask` 异常捕获分支误引用 `message.type` / `message.reason` 导致的 `ReferenceError`（改为 `RESULT_RECOVERY_REASONS.has(reason)`）。
   - 收紧 `.eslint-baseline.json` 存量基线（78 → 74）。

## 验证命令

```bash
npm run build:background:check
npm run verify-release
npm run lint
npm run typecheck
npm test
npm run metrics
node smoke-core.cjs
```
