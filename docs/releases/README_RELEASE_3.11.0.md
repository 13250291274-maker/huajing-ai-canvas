# 画境 AI 画布 3.11.0 发布说明

基准版本：`3.10.0`（`main` 分支基准提交 `9782a7b`）  
本次升级定位：**大画布防卡顿与内存/缓存治理（纯性能与稳定性升级）**，不新增无关功能、不新增顶栏按钮、不修改预构建主包与 IndexedDB 表结构。

## 核心改动

1. **大画布自适应降载与交互瞬时降载**
   - 扩展 `renderer/canvas/effectsController.js`：按 `.react-flow__node` 数量自动分级（`<24 normal`、`24–47 heavy`、`>=48 extreme`）写入 `<html data-canvas-load="...">`，节点减少后自动恢复；用户手动设置 `data-effects="off"` 时严格尊重用户设置。
   - 在画布视口平移、缩放、拖拽期间以节流方式瞬时写入 `<html data-canvas-interacting="1">`，停手约 `180ms` 后自动撤销。
   - 扩展 `renderer/canvas/performance.css`：在 `heavy` / `extreme` / `interacting` 状态下自动关闭 `backdrop-filter`、简化多层大阴影、禁用内部卡片 hover 变形（不触碰 `.react-flow__node` 自身定位 `transform`）并关闭连线粒子流与非必要动画，完整兼容深色与浅色主题（`data-jsb-theme="light"`）。
   - 扩展 `renderer/canvas/canvasBooster.js`：在调度器 `selectors` 中补充 `.react-flow__node`，同步节点数分级并在高负载/交互期间停用 SVG 粒子流与结果揭幕动画。

2. **视口外画布节点渲染减负**
   - 扩展 `renderer/canvas/mediaPipeline.js`：复用 `__jsbDomScheduler`（无新增常驻全树 `MutationObserver`），使用单个 `IntersectionObserver`（`rootMargin: 600px`）仅对离屏且未选中的 `.react-flow__node` 写入 `data-jsb-offscreen="1"`，配合 `performance.css` 启用 `content-visibility: auto` 与动画暂停。
   - 仅安全回收显式标记为 `recyclable: true` 且未被任何在树 `<img>` 引用的临时 `blob:` URL；**严格保留**所有结果图节点的 `src` / `currentSrc` / `naturalWidth` / `naturalHeight`，保证 `zipExport.js`、`sliceTool.js` 与 `canvasClipboard.js` 正常读取和导出。

3. **打通本地缓存空间查看与安全清理**
   - 复用现有 `src/platform/tempCacheCleaner.js`、`renderer/canvas/workbench/domain/storageCleanerPolicy.mjs` 与 `renderer/canvas/workbench/services/storageCleanerService.mjs`（保持两阶段 `ProtectedAssetSet` 二次校验与 `huajing-ai-canvas-agent-test` 目录白名单）。
   - 在 `storageCleanerService.mjs` 中补充已统计占用体积（`usedBytes`）与受保护资产体积（`protectedBytes`），在工作台「磁盘瘦身管家」卡片（`studioPanels.mjs`、`workbench.css`）展示已用空间、受保护资产、可安全清理体积及最近清理记录。
   - 在 `bootstrap.mjs` 中可靠初始化 `storageCleanerService` 并暴露只读桥接 `globalThis.__jsbStorageCleanerBridge`，点击画布顶栏现有「节省内存」按钮（`.memory-save-button`，未新增任何顶栏按钮）时自动触发离屏临时缓存回收并补充本地缓存占用/可清理提示。

## 改动文件清单

- `renderer/canvas/effectsController.js`
- `renderer/canvas/performance.css`
- `renderer/canvas/canvasBooster.js`
- `renderer/canvas/mediaPipeline.js`
- `renderer/canvas/workbench/services/storageCleanerService.mjs`
- `renderer/canvas/workbench/bootstrap.mjs`
- `renderer/canvas/workbench/ui/studioPanels.mjs`
- `renderer/canvas/workbench/workbench.css`
- `package.json`、`package-lock.json`、`renderer/canvas/manifest.json`、`renderer/canvas/BUILD_INFO.json`
- `tests/canvas-perf-and-cache-v311.test.cjs`
- `docs/releases/README_RELEASE_3.11.0.md`

## 验证命令与结果

- `node scripts/verify-release.cjs`：通过（`verify-release: release metadata verified (3.11.0; 233 canvas files)`）。
- `node --test tests/canvas-perf-and-cache-v311.test.cjs tests/temp-cache-cleaner.test.cjs tests/storage-cleaner-policy.test.cjs tests/dom-scheduler-reconnect.test.cjs tests/build-info-files.test.cjs`：12/12 全部通过（0 失败）。
- `npm test`（打包环境 Node v18.20.4，未装 `node_modules`）：总计 1596 项，通过 1538 项（较基准提交 `9782a7b` 新增 5 项测试全部通过，无新增回归失败；原有 57 项失败均由 Node 18 缺少 Node 22+ 内置 API 及未安装 `node_modules` 引起，请在本地 Node 22+ 且已执行 `npm ci` 的环境中复验全量测试）。
