# 更新日志（CHANGELOG）

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。

## 发版纪律（自 3.11.1 起执行）

- **版本号规则**：破坏性架构/协议变更升 `major`，新增向后兼容功能升 `minor`，纯缺陷修复与工程/稳定性改进升 `patch`。
- **发布节奏**：两次稳定版之间至少间隔 7 天，避免高频连发；预览版（`-beta` / `-rc`）不受此限制。
- **版本标记**：每次正式发版必须在对应提交上打 `vX.Y.Z` Git Tag，并同步更新本文件与 `docs/releases/README_RELEASE_X.Y.Z.md`。
- **发版门禁**：CI 全绿（Node 版本与 `.node-version` 对齐）+ `npm test` + `npm run verify-release` + `npm run lint` + `npm run typecheck` + `npm run metrics`。

---

## [4.0.0] - 2026-12-29

> **4.0 正式版（收官 P5 样式收敛 + 汇聚 P0–P5 全部升级成果）**

### Added
- **唯一 Design Token 源（P5）**：新增 `renderer/canvas/tokens.css`（统一深色默认 / 浅色 `[data-jsb-theme="light"]` / 霓虹 `[data-jsb-theme="neon"]` 全量设计令牌），在 `renderer/canvas/index.html` 最先加载，彻底消除 8 个主题文件重复声明 `:root` 令牌的问题。
- **视觉回归与主题无漏色校验（P5）**：新增 `scripts/visual-regression.cjs`（`npm run test:visual`）与 `tests/design-tokens-and-css.test.cjs`，覆盖主画布、结果画廊、逐块精修、创作配方、客户选片册 5 大场景 × 深/浅双主题（10 组视图）像素差异与无漏色门禁，并接入 Nightly CI。

### Changed
- **多代 CSS 收敛与死规则清理（P5）**：
  - 淘汰并删除 `v1-upgrade.css`、`studio-v18.css`、`huajing-canvas-theme.css` 三个历史叠层文件，按精确浏览器级联顺序归并存活规则至统一延迟视觉层 `huajing-panels-theme.css`；`visual-v3.css` 由 90.8 KB 收敛为 0.2 KB 契约薄层。
  - 对 16 份留存样式表完成级联覆盖剪枝、冗余 `var(--*, fallback)` 清理、无效 `@keyframes` / 过时 `-webkit-` 前缀清理与现代 CSS Nesting 收敛，总 CSS 体积由 **476.9 KB 降至 311.5 KB（净省 165.4 KB / -34.7%；手写 CSS 由 439.9 KB 降至 274.6 KB / -37.6%）**；Playwright 10 组视觉回归最大像素差异 **0.17%**，深/浅双主题零漏色。
- **4.0 全周期（P0–P5）能力汇合**：工程护栏（CI/ESLint/TS checkJs/metrics）、后台 `background-src/` 去产物化与 `workbenchDb` 模块化、应用内双通道增量更新与本地脱敏诊断包、纯网页生图 `WebImageProvider` 主备降级路由与画廊谱系、`canvas-app/` 绞杀者新画布内核与原生写锁、以及唯一 Design Token 与样式收敛全部合入 `4.0.0`。
- 同步版本号至 `4.0.0`。

---

## [4.0.0-beta.2] - 2026-12-29

> **4.0 升级路线 P4｜画布内核绞杀者（Strangler-Fig）源码化重建、原生写锁与性能基准**

### Added
- 新增独立源码目录 `canvas-app/`（React 19.3.1 + `@xyflow/react@13.1.0` + `dexie@4.4.5`），完整实现 `gpt-node-canvas` v20 JSON Schema（`canvas-app/schema/gpt-node-canvas.schema.json`、`projectSchema.js`）、`CoreCanvasRepository`、`canvasStore` 及 4 个零 DOM 爬虫原生插件（智能网格排列避让、对比节点滑块防误拖、视口裁剪降载、后台运行时桥接）。
- 新增构建与漂移校验脚本 `scripts/build-canvas-app.cjs`（`npm run build:canvas-app` / `build:canvas-app:check`），构建输出 `renderer/canvas/assets/canvas-next.js` 与 `canvas-next.css`，并纳入 `verify-release` 与 GitHub Actions CI 门禁。
- 新增 `renderer/canvas/workbench/canvasEnginePolicy.mjs` 与工作台「备份与维护」内「画布内核引擎（Strangler 渐进切换）」卡片，支持通过 `?canvasEngine=next` 或持久化开关在 `legacy` / `next` 内核间无损互切（零顶部按钮侵入，共享同一 `gpt-node-canvas` v20 数据库）。
- `CoreCanvasRepository` 内置原生写锁（`pauseWrites` / `resumeWrites` / `withWritePermit`），新内核彻底摆脱对 `IDBDatabase.prototype.transaction` 的原型补丁依赖。
- 新增 50 / 200 / 500 节点性能基准脚本 `scripts/bench-canvas.cjs`（`npm run bench:canvas`）并接入 Nightly CI，以及全链路契约测试 `tests/canvas-app-next.test.cjs`。

### Changed
- 更新 `eslint.config.mjs` 纳入 `canvas-app/**/*.{js,jsx}` 校验；更新 `scripts/metrics.cjs` 将源码构建产物（`canvas-next.js` / `canvas-next.css`）与无源码历史产物分离度量。
- 同步版本号至 `4.0.0-beta.2`。

---

## [4.0.0-beta.1] - 2026-12-29

> **4.0 升级路线 P3｜网页生图 Provider 抽象、主备降级路由与画廊谱系（纯网页通道，不接入付费 API）**

### Added
- 新增 `background-src/providers/` 统一网页生图抽象层（`providerInterface.js`、`webProviders.js`、`providerRouter.js`），将 ChatOpens / ChatOpens 工作版 / Gemini 网页 / ChatGPT 网页统一封装为 `WebImageProvider`，含幂等键防重入、通道健康度冷却与主备降级路由器。
- 新增后台消息 `GET_PROVIDER_HEALTH` / `RESET_PROVIDER_HEALTH` 与工作台「网页生图通道健康度」卡片。
- 配方 `generation` 新增可选 `providerId` 与 `fallbackProviders` 字段（仅允许四条网页通道，兼容历史配方）。
- 结果入库与画廊索引新增 `providerId` / `providerVariant` / `executionDurationMs` 谱系字段，画廊搜索栏新增按通道筛选下拉框。
- 新增全链路单元测试 `tests/web-provider-router.test.cjs`。

### Changed
- `src/platform/installDataPaths.js` 的 `isPreviewRelease` 补充识别 `-beta` 预发布后缀，保障 beta 版与正式版数据隔离。
- 同步版本号至 `4.0.0-beta.1`。

---

## [3.13.0] - 2026-12-29

> **4.0 升级路线 P2｜交付与运维（自动更新、本地诊断包、崩溃本地落盘与安装包瘦身）**

### Added
- 新增主进程自动更新服务 `src/platform/autoUpdaterService.js`（接入 `electron-updater@6.8.11`），支持 `stable` / `preview` 双通道持久化、人工确认下载、无签名 sha512 校验、安装前强制冷备门禁与非静默 NSIS 升级。
- 新增 `src/platform/diagnosticBundleSink.js`，主进程启用纯本地 `crashReporter`（`uploadToServer: false`，写入便携 `<temp>/crashes`）并提供纯 Node 脱敏 ZIP 诊断包本地导出（剥离 Cookie/Token/密钥/图片 Base64，绝不自动上传）。
- 预加载桥接 `src/preload-canvas.js` 与工作台「备份与维护」页签（`studioPanels.mjs`、`bootstrap.mjs`）新增应用更新与本地诊断包入口，不新增顶栏按钮。
- 新增单元测试 `tests/auto-updater-service.test.cjs` 与 `tests/diagnostic-bundle-sink.test.cjs`。

### Changed
- 将 `renderer/canvas/assets/image-controls/` 12 张示例/精灵 PNG 转为高画质 WebP（1440px，q=84），内置图片体积由 **33.68 MB 降至 3.24 MB（净省 30.44 MB）**，并开启 `loading="lazy"` + `decoding="async"`。
- 收紧 `electron-builder.yml` 与 `electron-builder.preview.yml`：配置 `electronLanguages: [zh-CN, en-US]`、排除非运行时文档/临时文件，并配置 GitHub Releases `publish`。
- 同步版本号至 `3.13.0`。

---

## [3.12.0] - 2026-12-29

> **4.0 升级路线 P1｜后台去产物化、数据层模块化与潜伏缺陷修复（无新增业务功能，DB/备份版本不变）**

### Added
- 新增 `background-src/` 后台 ESM 源码目录（20 个模块）与 `scripts/build-background.cjs` 构建脚本，移除手改产物中的 6,200 行内联 Dexie，改为由 `dexie@4.4.5` + `esbuild@0.28.2` 确定性构建 `renderer/canvas/background.js`。
- `scripts/verify-release.cjs` 新增 `background.js` 字节级产物漂移校验。
- 新增 `renderer/canvas/workbench/storage/migrations/` 版本化迁移注册表（v1 / v5 / v6 / v7 / v8）与 `repositories/` 6 个零耦合存储域仓储。
- 新增 `tests/build-background.test.cjs`、`tests/background-src-modules.test.cjs` 与 `tests/workbench-migrations.test.cjs`（直接 ESM + `fake-indexeddb` 行为测试与迁移/缺陷回归测试）。
- 更新 `docs/release-4.0.0/huajing-4.0-upgrade-plan.md` 记录已拍板决策（D1 不接入官方 API；D2–D5 按推荐推进）。

### Changed
- 将后台 4,300 行 `serviceWorker` 拆分为 `taskScheduler`、`workbenchRpcAndRouter`、`promptEnhancerBridge`、`lifecycleWatchdog`、`imageFetchAndVariants`、`failureAndMetrics` 6 个职责模块。
- 将 `workbenchDb.mjs` 从 4,929 行精简至 2,793 行门面层，对外 RPC 与存储契约保持 100% 兼容。
- 同步 `package.json`、`package-lock.json`、`renderer/canvas/manifest.json`、`renderer/canvas/BUILD_INFO.json` 至 `3.12.0`，并收紧 `.eslint-baseline.json`（78 → 74）。

### Fixed
- 修复 `renderer/canvas/workbench/bootstrap.mjs` 导出配方引用未定义 `documentObject` 的 `ReferenceError`。
- 修复 `galleryCatalogRepo.mjs`（原 `workbenchDb.mjs`）`findStaleProjectIndexes` 错误回调遗漏 `abort` 形参的 `ReferenceError`。
- 修复 `background-src/background/taskScheduler.js` `executeTask` 异常处理分支误引用未定义 `message` 的 `ReferenceError`。

---

## [3.11.1] - 2026-12-28

> **4.0 升级路线 P0｜工程护栏（纯工程质量与发版基础设施升级，无业务运行时改动）**

### Added
- 归档 4.0 升级总方案至 `docs/release-4.0.0/huajing-4.0-upgrade-plan.md`。
- 新增 GitHub Actions CI（`.github/workflows/ci.yml`），在 `windows-latest` 上按 `.node-version` 固定 Node 版本，自动执行 `npm ci`、`npm test`、`npm run verify-release`、`npm run lint`、`npm run typecheck`、`npm run metrics`。
- 新增夜间构建冒烟工作流（`.github/workflows/nightly.yml`），自动执行 `npm run build:dir` 与 `node smoke-core.cjs dist/win-unpacked`。
- 新增 ESLint 扁平配置（`eslint.config.mjs`）及存量基线门禁（`scripts/lint-check.cjs`、`.eslint-baseline.json`），仅拦截新增违规，避免存量噪声。
- 新增 TypeScript `allowJs + checkJs` 类型检查配置（`tsconfig.check.json`）及存量基线门禁（`scripts/typecheck.cjs`、`.typecheck-baseline.json`），覆盖 `workbench/domain` 与 `workbench/services`。
- 新增工程架构指标度量脚本（`scripts/metrics.cjs`），采集产物规模、DOM 外挂计数、资源体积、数据契约版本与测试结构快照，并支持 `--json` 与 `--check-against`。
- 新增本次门禁脚本单元测试（`tests/metrics-script.test.cjs`、`tests/lint-check.test.cjs`、`tests/typecheck.test.cjs`）。
- 新增本 `CHANGELOG.md` 并确立语义化版本与发版纪律。

### Changed
- 更新 `README.md` 头部版本入口至 `3.11.1`（补齐 3.7.0–3.11.1 说明链接），并补充开发者门禁命令与 4.0 升级方案入口。
- 同步 `package.json`、`package-lock.json`、`renderer/canvas/manifest.json`、`renderer/canvas/BUILD_INFO.json` 至 `3.11.1`。

---

## [3.11.0] - 2026-12-24
- 大画布自适应降载（`<24 normal` / `24–47 heavy` / `>=48 extreme`）与交互瞬时降载。
- 视口外画布节点 `IntersectionObserver` 渲染减负与安全回收临时 `blob:` URL。
- 打通工作台「磁盘瘦身管家」占用/受保护资产统计展示与顶栏「节省内存」联动。
- 详见 `docs/releases/README_RELEASE_3.11.0.md`。

## [3.10.0] - 2026-12-23
- 批量建任务新增「变量矩阵裂变」（全组合 / 按行配对 + 多画幅比例同步裂变）。
- ZIP 导出交付弹窗升级与导出清单 CSV 增强。
- 详见 `docs/releases/README_RELEASE_3.10.0.md`。

## [3.9.0] - 2026-12-23
- 增强手工切片合成：自动网格、适应缩放、接缝模式与实时预览（对应提交 `b5f02d8`）。

## [3.8.0] - 2026-12-22
- 本机选图清单全生命周期管理（原地更新、原地重命名、跨机 JSON 导入导出）、拖拽排序审片及选片册复制/自动填充。
- 详见 `docs/releases/README_RELEASE_3.8.0.md`。

## [3.7.0] - 2026-12-22
- 结果画廊极速审片快捷键、Shift 连选、画布行列智能排列与多步撤销。
- 详见 `docs/releases/README_RELEASE_3.7.0.md`。

## [3.6.0] - 2026-12-18
- 智能网格排列、拖动对齐吸附、大画布预览与缩略图调度；同步合并 3.4.0 / 3.5.0 功能。
- 详见 `docs/releases/README_RELEASE_3.6.0.md`。

## [3.5.0] & [3.4.0] - 历史源码包说明
- **说明**：3.4.0（本机选图清单、跨页全选与恢复校验）与 3.5.0（客户选片、A4 选片册与按编号回选）在当年以源码包形式发布，**未在 Git 历史中保留独立提交**，其源码变更统一合入 `3.6.0` 提交 `d6955e1`。
- 发布说明仍完整保留于 `docs/releases/README_RELEASE_3.4.0.md` 与 `docs/releases/README_RELEASE_3.5.0.md`。

## [3.3.0] - 2026-12-17
- 结果画廊双图滑杆对比、多页导出、跨页搜索、批次筛选与已选清单排序（合并 3.1.0 / 3.2.0 演进）。
- 详见 `docs/releases/README_RELEASE_3.3.0.md`。

## [3.0.2] - 2026-12-17
- ChatOpens 参考图上传修复、结果回传稳定性增强与重叠切片支持。
- 详见 `docs/releases/README_RELEASE_3.0.2.md`。

## [3.0.0] - 2026-12-17
- 新增 AI 助手、画布 v3、电商工作流套件及 Gemini 浏览器联动修复。
- 详见 `docs/releases/README_RELEASE_3.0.0-rc.1.md`。

## [2.6.1] - 2026-12-07
- 提示词增强器清理过期草稿修复；Git Tag `v2.6.1`。
- 详见 `docs/releases/README_RELEASE_2.6.1.md`。

## [2.6.0] - 2026-12-02
- 创作配方升级（变量槽/分类/导入导出）、批量队列与断点续跑、一键尺寸裂变、可编辑文字层（DB v8 / Backup v4）、品牌色板提取与约束。
- 详见 `docs/releases/README_RELEASE_2.6.0.md`。

## [2.5.0] - 2026-12-01
- 仓库初始基线版本；Git Tag `v2.5.0`；升级方案归档于 `docs/release-2.5.0/huajing-2.5.0-全量升级方案.md`。
