# 画境 AI 画布 2.4.5 → 2.5.0 全量分阶段技术升级方案

> **文档状态**：基于 `E:\antigravity\huajing-2.4.5` 只读深度调研生成的工程级落地方案（未修改任何现有源码）  
> **目标版本**：`2.5.0`（拆分为 5 个可独立开发、独立测试、独立回滚的 Phase）  
> **适用对象**：AI 编程助手 / 桌面端研发工程师（可直接按 Phase 顺序逐阶段实施与验收）

---

## 0. 基线架构调研与全局硬约束（2.4.5 实测现状）

在启动任何 Phase 编码前，必须严格遵守以下从 `E:\antigravity\huajing-2.4.5` 源码核实的架构边界与不变量：

### 0.1 运行时与构建交付基线
- **技术栈**：Electron `44.10.2`、`electron-builder` `26.15.3`（Win x64 NSIS）、`ws` `8.22.0`、`npm@11.19.1`；主进程为原生 CommonJS（`src/`），工作台为原生 ES Modules（`renderer/canvas/workbench/**/*.mjs`），画布外挂脚本为传统 IIFE/UMD（`renderer/canvas/*.js`），无额外打包器。
- **双渲染进程 + 主进程架构**：
  - `src/main.js`：主进程入口，注册 `jsb://canvas/*` 协议（`src/protocol.js`）、IPC 白名单（`handleChannel` 严格区分 `assertCanvasSender` 与 `assertBackgroundSender`）、本地持久化（`DesktopStorage`、`DesktopAlarms`）、导出/备份落盘（`workbenchExportSink.js`、`workbenchBackupSink.js`）、PS WebSocket 桥接（`photoshopBridge.js`）及本机自动化测试桥（`agentTestBridge.js`）。
  - `canvasWindow`（`renderer/canvas/index.html` + `src/preload-canvas.js`）：暴露冻结对象 `window.jsbDesktop`，加载画布核心 React Flow Bundle、外挂脚本及工作台壳层（`renderer/canvas/workbench/bootstrap.mjs`）。
  - `backgroundWindow`（`renderer/canvas/desktop-background.html` + `renderer/canvas/background.js`）：Chrome 扩展兼容后台进程，承担**任务调度队列**、**AI 站点标签页控制**以及**工作台数据库（`huajing-workbench`）唯一写入所有者**（通过 `WORKBENCH_STUDIO_RPC` 响应画布请求）。
- **发版元数据强校验约束（极易踩坑）**：
  - `scripts/verify-release.cjs`（`npm run verify-release` / `prebuild`）强制校验 `package.json`、`package-lock.json`、`renderer/canvas/manifest.json`、`renderer/canvas/BUILD_INFO.json` 四处版本号完全一致。
  - `BUILD_INFO.json` 的 `files` 数组必须与 `renderer/canvas/` 下所有非 `.md/.tmp/.bak` 文件的**字典序清单 100% 一致**。因此**任何 Phase 在 `renderer/canvas/` 新增或删除文件后，必须执行 `npm run sync-version`（即 `node scripts/sync-version.cjs --sync-files`）并跑通 `npm run verify-release`**。

### 0.2 数据存储与便携目录边界
- **便携数据目录（`src/platform/installDataPaths.js`）**：
  - 正式打包版所有运行时数据严格落在 `<exe所在目录>/data/` 下：`data/profile`（Electron `userData` / `sessionData`，含 IndexedDB、`extension-storage.json`、`alarms.json`）、`data/downloads`、`data/temp`。
  - 候选/预览版（`-preview` / `-rc`）使用独立 AppUserModelID（`com.jsb.desktop.studio.rc`）且**禁止自动迁移旧版真实资料**。
  - NSIS 升级保留安装目录 `data`，卸载保留到 `.data-retained`。所有新配置、新缓存严禁写入系统 `%APPDATA%` 或源码目录。
- **双 IndexedDB 数据库与版本契约**：
  - **核心画布库 `gpt-node-canvas`**：当前版本 **`v20`**（5 张表：`projects`、`assets`、`runs`、`libraryItems`、`settings`）。**2.5.0 全量升级严禁变更 `gpt-node-canvas` 版本（保持 v20）**；且所有对核心库的写入受 `renderer/canvas/coreWriteGate.js` 的 `IDBDatabase.prototype.transaction` 持久化写锁保护，禁止跨双库假装单事务。
  - **工作台库 `huajing-workbench`**：当前版本 **`v6`**（25 张便携数据表 `PORTABLE_DATA_STORES` + 3 张本机表 `transferJournal`、`resultIndex`、`thumbnailCache`）。
    - **Phase 1 / 2 / 4 / 5 不升库版本**；
    - **仅 Phase 3 将 `huajing-workbench` 升级至 `v7`**（只增不删，新增 3 张配方与批量套娃表）。
  - **便携备份格式（`portableBackup.mjs` + `workbenchBackupSink.js`）**：当前为 `format: "huajing-workbench-backup"`, `formatVersion: 2`（兼容读取 v1 与 v2），采用 `exactKeys()` 严格字段白名单与 SHA-256 全量校验。**Phase 3 升库至 `v7` 时，便携备份须同步升级至 `formatVersion: 3`，且保持 100% 向后兼容恢复 v1 / v2 旧备份**。

### 0.3 自动化测试与验证命令矩阵
- `npm test`：执行 `node --test tests/*.cjs`（当前已有 125+ 份测试文件，覆盖策略、DB、Coordinator、Worker、IPC、Backup、Export、Photoshop Bridge、Release 元数据）。
- `npm run agent-test -- <command>`：通过本机 `127.0.0.1` 随机端口 + Bearer Token（`scripts/agent-test.cjs` + `src/platform/agentTestPolicy.js`）驱动运行中的桌面端执行端到端受控验证。
- `npm run verify-release`：校验版本一致性与 `BUILD_INFO.json` 文件清单完整性。

---

## 1. 全量 5 阶段总览路线图

| 阶段 | 模块主题 | 工作台 DB 版本 | 便携备份格式 | 新增/核心改造层 | 依赖关系 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 1** | 精修与选区“前后对比帘 + 差异热力图” | 保持 `v6` | 保持 `v2` | Workbench UI / Domain / Worker / RefinementCoordinator | 无前置依赖 |
| **Phase 2** | 智能失败诊断与自动降级重试 | 保持 `v6` | 保持 `v2` | `queuePolicy` / `background.js` / `failureDiagFormat` / `commandDeck` / `refinementCoordinator` | 独立可交付 |
| **Phase 3** | “一键套娃/配方复用”预设工作流 | **升至 `v7`** | **升至 `v3`**（兼容 v1/v2） | `creationRecipe` / `recipeBatchService` / `workbenchDb` / `exportPlanner` / `workbenchExportSink` | 复用 Phase 2 失败分类与仅重试失败项能力 |
| **Phase 4** | 自动增量冷备份 + 磁盘瘦身管家 | 保持 `v7` | 扩展增量冷备格式（不破坏便携 v3） | `autoBackupSink` / `autoBackupService` / `storageCleanerService` / `DesktopAlarms` / `workbenchDb` | 资产保护图需覆盖 Phase 3 配方与交付记录 |
| **Phase 5** | Photoshop 深度无感双向同步 | 保持 `v7` | 保持 `v3` | `photoshopBridge`（协议 v2 协商）/ `photoshopTransfer` / `watchFolderService` / `selectionCompositionService` | 复用 Phase 1 选区精修与 Phase 3 批量入口 |

---

## Phase 1｜精修与选区“前后对比帘 + 差异热力图”

### 1.1 目标与边界
- **做什么**：
  1. **左右拖拽卷帘对比（Before/After Slider）**：在逐块精修与画笔/矩形选区精修的“合成预览区”（`refinementPanel.mjs`）升级为可交互对比视口，默认 50% 分割线，支持指针拖拽、快捷重置 50%、缩放/平移同步。
  2. **按住空格瞬切原图（Hold Space to Peek Before）**：在预览视口激活态下，按住 `Space` 立即显示 100% 原图（`job.sourceAssetId` 对应的冻结源图），松开恢复当前卷帘/热力图视图；严格避让输入框与窗口失焦态。
  3. **接缝边界高亮开关 + 像素差异热力图**：
     - 接缝高亮层（SVG/Canvas Overlay）：基于 `tiles[].coreRect`、`expandedRect`、`featherWidth` 或选区模式 `job.selectionRect` 精确绘制分块网格边界与羽化重叠带，并标注 `tileId` 与状态徽章。
     - 像素差异热力图（Diff Heatmap）：在 Worker 内基于原图与合成图逐像素计算加权 RGB 差异（按最大边 2048px 降采样控制内存峰值），映射为伪彩色叠加层，支持开关与灵敏度阈值调节，快速发现接缝色差或溢出伪影。
  4. **点击问题区块直接单块重跑**：在网格模式下点击接缝高亮层上的任意区块（含**已完成但效果不满意的区块**及**失败区块**），弹出轻量确认/操作浮层，直接触发单块重跑；重跑保留历史候选列表（`tile.candidates` 不清空），新结果到达后支持重新挑选并局部刷新合成预览，绝不破坏其他已完成区块。
- **不做什么**：
  - 不修改 `compositionPixels.mjs` 现有的 16M 像素上限（`16_000_000`）与 256MB 工作内存上限（`256 * 1024 * 1024`）。
  - 不重构 `selectionEditor.mjs` 现有画笔/橡皮/矩形绘制逻辑。
  - 不引入多版本对比树（仅对比当前作业冻结源图 vs 最新合成预览图）。
- **数据库结构变更与兼容策略**：
  - **无数据库 schema / 版本变更**（`huajing-workbench` 保持 `v6`，`gpt-node-canvas` 保持 `v20`，便携备份保持 `v2`）。
  - 兼容历史精修作业：所有 2.4.5 已创建的 `refinementJobs` 均已冻结 `sourceAssetId` 与 `refinementTiles`（含 `coreRect` / `expandedRect`），旧作业打开即直接获得卷帘对比与热力图能力；若某些异常旧作业源图 Blob 缺失，自动降级为单图预览并给出温和提示，不崩溃。

### 1.2 涉及文件、核心模块与 IPC 通道设计
- **新增文件**：
  - `renderer/canvas/workbench/domain/refinementDiffHeatmap.mjs`：纯函数像素差异计算核（输入原图与合成图 RGBA，输出归一化热力图 RGBA + 区块级最大/平均色差评分 `tileDiffStats`，便于高亮疑似色差块；含安全尺寸与内存预算校验）。
  - `renderer/canvas/workbench/domain/refinementHitTest.mjs`：纯函数几何计算模块（视口坐标 ↔ 原图像素坐标换算、点击命中 `tileId`、接缝带多边形/线段计算）。
  - `renderer/canvas/workbench/ui/refinementCompareView.mjs`：独立可单测的对比视图组件（卷帘滑块、空格瞬切控制器、热力图 Canvas 叠加、接缝 SVG/Canvas 覆盖层、点击区块回调与 ObjectURL 生命周期托管）。
- **修改文件**：
  - `renderer/canvas/workbench/workers/compositionWorker.mjs`：扩展消息类型 `type: "compute-diff-heatmap"`，在 Worker 线程内通过 `createImageBitmap` + `OffscreenCanvas`（最长边限制 `2048px`）解码源图与合成图并调用 `refinementDiffHeatmap.mjs`，避免阻塞渲染主线程。
  - `renderer/canvas/workbench/services/compositionService.mjs`：新增 `computeDiffHeatmap(jobId, compositionId, { threshold, signal })` 方法，复用现有 Worker 生命周期与 `AbortController` 取消机制。
  - `renderer/canvas/workbench/services/refinementCoordinator.mjs`：新增 `rerunTile(jobId, tileId, { promptOverride } = {})`（或在 `retryTile` 中新增显式能力）：允许对 `completed` 或 `failed` 状态的已选块发起单块重跑，将当前运行记入 `tile.history`，**保留既有 `tile.candidates` 与 `selection`**（直到新候选生成并被选用），严禁在 `activeRun` 存在时并发重跑。
  - `renderer/canvas/workbench/bootstrap.mjs`：
    - `refreshRefinementData()`：当存在 `compositionPreview` 时按需加载 `job.sourceAssetId` 对应 `sourceBlob` 并作为 `compositionSourceBlob` 透传给 `shell.setStudioData`；
    - `handleRefinementAction()`：新增 `compute-refinement-diff-heatmap` 与 `rerun-refinement-tile` 两个 Studio Action。
  - `renderer/canvas/workbench/ui/refinementPanel.mjs` & `renderer/canvas/workbench/workbench.css`：在 `renderComposition()` 中将静态 `<img>` 升级为 `createRefinementCompareView`，新增工具栏（卷帘 / 空格瞬切提示 / 接缝高亮开关 / 差异热力图开关与阈值滑块）及点击区块触发单块重跑浮层。
- **IPC 通道设计**：
  - **无需新增主进程 `ipcMain` 通道**。所有精修资产读取与状态更新继续走既有 `WORKBENCH_STUDIO_RPC`（`workbenchDb.mjs` → `background.js`），保持最小权限面。
  - 新增工作台内部 Action 协议（`bootstrap.mjs` ↔ `refinementPanel.mjs`）：
    - `compute-refinement-diff-heatmap`: `{ jobId, compositionId, threshold?: number }` → `{ blob, width, height, tileDiffStats }`
    - `rerun-refinement-tile`: `{ jobId, tileId }` → `{ jobId, tileId, status }`

### 1.3 潜在风险与防回归注意事项
- **ObjectURL 内存泄漏**：`refinementPanel.mjs` 每次 `render()` 都会回收未激活的 `objectUrlCache`，`refinementCompareView.mjs` 产生的热力图与源图 URL 必须统一注册到该回收周期并在切换作业/卸载时 `revokeObjectURL`。
- **空格快捷键劫持表单输入**：`keydown` 监听必须检查 `event.repeat`、目标元素是否为 `INPUT`/`TEXTAREA`/`SELECT`/`[contenteditable]` 或按钮聚焦态；监听 `window.blur` 与 `visibilitychange` 自动解除按住态，防止切窗后画面永久锁死在原图。
- **单块重跑的并发与状态机守卫**：`refinementCoordinator.mjs` 现有 `withJobLock(jobId)` + `activeRun()` 单活约束严禁放宽；对 `completed` 块重跑时，若重跑失败，必须仍可回退选用旧候选图（不可清空 `tile.candidates`）。
- **选区模式兼容性**：`job.kind === "selection"` 时只有一个 `selection` 运行块及 4 个 `original-*` 保护块，接缝高亮只描边 `selectionRect`（或叠加 `selectionMask` 轮廓），禁止对 `original-*` 块触发单块重跑。

### 1.4 自动化测试与验收标准
- **`npm test` 新增测试文件**：
  - `tests/workbench-refinement-diff-heatmap.test.cjs`：校验完全一致像素输出零差异、已知局部色偏准确触发热力图与 `tileDiffStats` 排序、超限像素安全降采样与异常尺寸拒收。
  - `tests/workbench-refinement-hit-test.test.cjs`：校验不同缩放/容器宽高比下坐标命中精确到 `tileId`，及 `selection` 模式禁止命中 `original-*` 块。
  - `tests/workbench-refinement-compare-ui.test.cjs`：校验卷帘百分比更新、按住空格切原图/松开恢复、焦点在 `<textarea>` 时不拦截空格、`blur` 自动复原、点击区块派发 `rerun-refinement-tile`。
  - 扩展 `tests/workbench-refinement-coordinator.test.cjs`：校验 `rerunTile()` 允许重跑 `completed` 块、保留历史候选、存在活跃任务时拒绝并发重跑。
- **`agent-test` 验收**：运行 `npm run agent-test -- status` 与既有工作台测试脚本确认桌面端后台、画布与精修通道正常；实机核对一张 2x2 精修作业的卷帘拖拽、空格瞬切、接缝高亮、热力图叠加及单块重跑闭环。
- **`verify-release` 验收**：执行 `npm run sync-version && npm run verify-release && npm test`，确认 `BUILD_INFO.json` 包含全部新增 `.mjs` 文件且 0 回归。

---

## Phase 2｜智能失败诊断与自动降级重试

### 2.1 目标与边界
- **做什么**：
  1. **三层错误分类引擎与自动降级重试**：
     - 重构并统一 `queuePolicy.js`、`background.js`（`classifyTaskError`）与 `failureDiagFormat.js` 的分类规则，明确划分三类策略：
       - **可自动指数退避重试类（`auto_backoff`）**：网络抖动/超时（`network_error`/`timeout`）、临时页面未就绪（`page_not_ready`/`composer_not_ready`/`selector_missing`/`tab_closed`）、**网站频率限制（`rate_limited` / HTTP 429 / 冷却）**。
         - 行为：采用带随机抖动（Full Jitter）的指数退避（普通瞬态 `[5s, 15s, 45s]`，限流类优先对齐 `CONCURRENCY_COOLDOWN_UNTIL` 或 `[20s, 60s, 120s]`），触发限流自动将 `EFFECTIVE_CONCURRENCY` 降级至 `1`，连续成功后逐步回升。
       - **不可重试标红熔断类（`manual_pause`）**：参数非法（`invalid_prompt`/`invalid_aspect_ratio`/`attachment_invalid`）、内容/安全审核拦截（`content_policy`/`safety_policy`/`policy_blocked`/`safety_violation`）、登录/人机验证（`login_required`/`verification_required`/`captcha`）、账户额度耗尽（`usage_limited`）、**提交状态未知（`submission_unconfirmed`）**。
         - 行为：**0 次自动重试**，立即标红暂停并展示人类可读诊断原因与排查建议，严禁浪费额度或造成远端重复生图。
       - **仅恢复结果监听类（`result_recovery_only`）**：复用既有 `resultAssetRecoveryPolicy.js`（`image_download_failed`/`result_delivery_pending`/`result_capture_failed`），不重新发送提示词。
  2. **“一键仅重试失败块”**：
     - **精修工作台层**：在 `refinementCoordinator.mjs` 新增 `retryFailedTiles(jobId, { includeManualPaused = false })`，在 `refinementPanel.mjs` 提供“一键仅重试失败格”按钮（默认只重试非 `manual_pause` 的失败格，若全部失败格为审核/参数问题则明确提示需先处理原因，并允许用户确认后单格重试）。
     - **画布队列层**：在 `commandDeck.js` 与 `background.js`（`RETRY_TASKS`）增加智能区分——“一键重试可恢复失败项”（自动跳过 `manual_pause` 标红项，不浪费额度）与逐项“强制重试”按钮。
  3. **单任务耗时与成功率统计**：
     - 在 `background.js` 利用 `runningStartedAt` 记录每次运行的精确耗时（`durationMs`）、重试次数（`retryCount`）、错误分类（`errorCategory`）、Provider 维度及最终结果，持久化至受控环形日志 `jsbTaskMetricsLog`（`extension-storage.json`，上限 500 条）。
     - 在 `commandDeck.js` 队列统计弹窗、`taskProjection.mjs` 工作台任务视图、`refinementPanel.mjs` 精修作业头展示：单任务耗时、作业/批次成功率、自动自愈成功率、按失败分类汇总。
- **不做什么**：
  - 不打破 2.4.5 关键防重发红线：`scope.standardChatOpensDispatched === true` 或 `submission_unconfirmed` 状态下**绝对禁止自动重试**。
  - 不改变 AI 网页 `contentScript.js` 的 DOM 选择器核心逻辑（仅标准化其上报 `TASK_ERROR` 时的 `reason` 枚举覆盖参数/审核错误）。
- **数据库结构变更与兼容策略**：
  - **无 IndexedDB 版本变更**（`huajing-workbench` 保持 `v6`）。
  - 精修切片失败诊断字段（`errorCategory`、`lastDurationMs`、`attemptCount`）以可选纯 JSON 字段附加于现有 `refinementTiles` 与 `tile.history[]`（向后兼容旧记录，`portableBackup.mjs` 的 `assertJsonValue` 天然放行普通字段）。
  - 队列统计持久化于 `DesktopStorage`（`extension-storage.json`）新键 `jsbTaskMetricsLog`，并在 `src/platform/storage.js` 结构校验白名单中兼容缺省为空数组。

### 2.2 涉及文件、核心模块与 IPC 通道设计
- **新增文件**：
  - `renderer/canvas/failureClassifierPolicy.js`：唯一真相源（UMD/Global 导出 `window.__jsbFailureClassifierPolicy` 与 CJS `module.exports`），统一错误分类（`auto_backoff` / `manual_pause` / `result_recovery_only`）、退避延迟计算（含抖动与限流退避档位）、并发降级策略及中文化诊断元数据。
  - `renderer/canvas/taskMetricsPolicy.js`：纯函数指标聚合器（记录单次运行耗时、计算项目/批次/精修作业成功率、P50/平均耗时、按错误分类计数、环形缓冲裁剪）。
- **修改文件**：
  - `renderer/canvas/index.html`、`renderer/canvas/desktop-background.html`、`renderer/canvas/manifest.json`：前置加载 `failureClassifierPolicy.js` 与 `taskMetricsPolicy.js`。
  - `renderer/canvas/queuePolicy.js`：接入 `failureClassifierPolicy.js`，支持按 `errorCategory` 分档的退避延迟（含 `rate_limited` 档位与 `jitterMs` 注入参数便于确定性单测），导出 `filterRetryableFailedKeys(failedEntries, { includeManual })`。
  - `renderer/canvas/failureDiagFormat.js`：复用 `failureClassifierPolicy.js` 规则，新增 `category`（`auto_backoff` / `manual_pause` / `result_recovery_only`）、`severity`（`warning` / `danger`）与“是否禁止自动重试”标记。
  - `renderer/canvas/background.js`：
    - 修正 `classifyTaskError()` 将 `rate_limited`（429/频率限制）与 `usage_limited`（额度耗尽）分离：前者进入 `auto_backoff` + 并发降级与冷却对齐，后者保持 `manual_pause`；
    - 补齐 `invalid_prompt` / `invalid_parameter` / `attachment_invalid` 等参数错误识别，归入 `manual_pause`；
    - 在任务终态（`completed` / `failed`）写入 `jsbTaskMetricsLog` 并通过队列快照 `snapshot.metrics` 广播；
    - `RETRY_TASKS` 支持 `{ taskKeys, mode: "recoverable-only" | "force" }`，返回 `{ retried, skippedManualKeys, recovery }`。
  - `renderer/canvas/commandDeck.js` & `renderer/canvas/taskHud.js`：队列失败项按分类着色（`manual_pause` 标红徽章 + 暂停图标，`auto_backoff` 显示倒计时与第 N 次退避重试），统计弹窗增加单任务耗时列表与成功率面板。
  - `renderer/canvas/workbench/services/refinementCoordinator.mjs`：新增 `retryFailedTiles(jobId, { includeManualPaused })`，并在 `markFailed()` / `captureDelivery()` 记录单格 `errorCategory`、`durationMs`、`attemptCount`。
  - `renderer/canvas/workbench/services/taskProjection.mjs` & `renderer/canvas/workbench/ui/refinementPanel.mjs` & `renderer/canvas/workbench/bootstrap.mjs`：展示单任务耗时/成功率统计，挂载 `retry-failed-refinement-tiles` Action。
- **IPC / Runtime 消息设计**：
  - 无需新增 Electron 主进程 `ipcMain` 通道（复用 `jsb:runtime:send` 与 `jsb:storage:*`）。
  - Runtime 消息扩展（向后兼容旧负载）：
    - `RETRY_TASKS`: `{ type: "RETRY_TASKS", taskKeys, mode?: "recoverable-only" | "force" }` → `{ accepted, retried, skippedManualCount, skippedManualKeys, recovery }`
    - `GET_TASK_METRICS`: `{ type: "GET_TASK_METRICS", scope?: { projectId?, limit? } }` → `{ accepted, summary, recentRuns }`

### 2.3 潜在风险与防回归注意事项
- **严禁误分类导致额度失血**：`failureClassifierPolicy.js` 必须遵守**未知错误默认不自动重试**（Unknown → `manual_pause`）与**单任务硬上限 `MAX_RETRIES = 3`**；凡涉及 `standardChatOpensDispatched === true` 或 `submission_unconfirmed`，最高优先级拦截自动重试。
- **限流重试风暴**：`rate_limited` 自动重试必须读取当前 `CONCURRENCY_COOLDOWN_UNTIL`，确保 `retryAt >= CONCURRENCY_COOLDOWN_UNTIL + jitter`，防止多任务在同一毫秒扎堆重试再次触发 429。
- **既有回归测试保护**：`tests/queue-management.test.cjs`、`tests/rate-limit-cooldown-sync.test.cjs`、`tests/failure-diag-format.test.cjs`、`tests/result-recovery-queue-retry.test.cjs` 对现有函数签名和错误码有严格断言，改造必须保持旧导出签名完全兼容。

### 2.4 自动化测试与验收标准
- **`npm test` 新增/扩展测试**：
  - `tests/failure-classifier-policy.test.cjs`：覆盖网络超时、429 限流、5xx、参数非法、NSFW/审核拦截、登录过期、余额不足、`submission_unconfirmed`、未知错误等 ≥12 种场景，断言 `manual_pause` 类别 `shouldAutoRetry === false`。
  - `tests/task-metrics-policy.test.cjs`：验证单任务耗时、多尝试累加、成功率计算、500 条环形上限裁剪。
  - 扩展 `tests/queue-management.test.cjs` & `tests/workbench-refinement-coordinator.test.cjs`：验证“一键仅重试失败块”严格跳过已完成块与 `manual_pause` 块，并保证串行锁不并发。
- **`agent-test` 验收**：通过 `npm run agent-test -- tasks` 与 `status` 校验新指标字段不破坏脱敏与响应体积限制（`MAX_RESPONSE_BYTES = 1MB`），并在本地跑通失败诊断与仅重试失败块流程。
- **`verify-release` 验收**：`npm run sync-version && npm run verify-release && npm test` 全绿。

---

## Phase 3｜“一键套娃/配方复用”预设工作流

### 3.1 目标与边界
- **做什么**：
  1. **创作配方（Creation Recipe）捕获与复用**：
     - 支持一键从当前画布/精修作业/工作台参数中提取完整配置，保存为版本化“创作配方（Recipe）”，包含三段标准化配置：
       - **提示词与生图规范**：提示词模板（支持 `{{商品名}}` / `{{序号}}` / `{{原图名}}` 等变量）、变量组合模式、画布比例、透明背景、每图生成张数、固定收藏参考图（仅保存 `{ favoriteId, sha256 }` 引用，不存 Blob）；
       - **切片/精修规范**（可选启用）：精修方式（关闭 / 逐块分格 `rows/cols/overlap` / 局部精修模板）、精修提示词、拼接模式（`strict` / `context`）与 `featherWidth`；
       - **后期导出归档规范**：输出格式（目录 / ZIP）、按商品目录归档模板（如 `{{商品名}}`）、文件命名规则、是否附带提示词清单与接触表。
     - 支持配方的增删改查、版本修订（`revision`）及 `.huajing-recipe.json` 导入/导出（导入时严格剥离敏感字段与本地路径）。
  2. **拖入多张商品图一键批量套用**：
     - 提供专属“配方批量套娃”拖放区，支持一次拖入多张商品图（或从素材库多选），自动按原文件名生成商品目录名（`productKey`）并展示执行预演（总商品数、预计总生图数、预算上限拦截：默认上限 100、硬上限 200，沿用 `CREATIVE_FLOW_HARD_LIMIT`）。
  3. **断点续跑（Persistent Checkpointing）**：
     - 每个批量套娃批次冻结 `recipeSnapshot`（防止后续修改配方导致中途漂移），逐商品持久化阶段检查点：
       `pending -> image-imported -> generating -> refining -> composing -> archiving -> completed | failed | paused | submission-unknown`。
     - 应用重启或用户暂停后，自动将未终态的 `running` 批次置为可恢复的 `paused`，用户点击“断点续跑”即精确从上次检查点继续，**已完成商品与已完成子阶段绝不重复消耗额度**；支持“一键仅重试失败商品”。
  4. **按商品目录自动归档交付**：
     - 扩展 `exportPlanner.mjs` 与 `workbenchExportSink.js`，支持按商品目录结构自动落盘（例如 `<导出根目录>/images/<商品安全目录名>/01-成品.png` + `manifest.json`），严格执行 Windows 非法字符清洗、重名自动序号化与 240 字符路径安全校验。
- **不做什么**：
  - 不替代现有 `creativeFlowGraph.mjs` 可视化自由 DAG 编排器（Recipe 定位为面向电商多商品批量复用的“一键模板化三段流水线”，底层可复用到 `batchCreateService` / `refinementCoordinator` / `exportJobService`）。
  - 不做云端配方商店同步，所有配方保存在本机 `huajing-workbench` 数据库。
- **数据库结构变更与兼容策略（本方案唯一升库阶段）**：
  - **工作台数据库 `huajing-workbench`：`v6 → v7`（只增不删）**：
    - `creationRecipes`（`keyPath: "recipeId"`，索引 `updatedAt`）：保存配方元数据与最新快照。
    - `recipeBatchRuns`（`keyPath: "batchRunId"`，索引 `updatedAt`、`recipeId`）：保存批量套娃批次、冻结的 `recipeSnapshot`、导出目标策略、汇总统计与状态。
    - `recipeBatchItems`（`keyPath: "key"`，即 `JSON.stringify([batchRunId, itemId])`，索引 `byBatchRunId`、`byBatchStatus`）：保存单张商品图的源图 SHA-256 引用、商品目录名、当前检查点阶段、关联的 `projectId` / `taskId` / `refinementJobId`、错误分类及交付状态。
  - **核心数据库 `gpt-node-canvas`**：保持 `v20` 不变。
  - **便携备份格式升级：`formatVersion: 2 → 3`**：
    - `workbenchDb.mjs` 的 `PORTABLE_DATA_STORES` 加入上述 3 张新表（共 28 张便携表）。
    - `portableBackup.mjs`、`portableBackupService.mjs`、`src/platform/workbenchBackupSink.js` 同步支持 `formatVersion: 3`（对应 `workbench.nativeVersion === 7`），同时**100% 保留读取与恢复 `formatVersion: 1`（v3/v4/v5）与 `formatVersion: 2`（v6）旧备份的能力**（恢复旧备份时 3 张新表自动补空数组 `[]`）。
  - **回滚说明**：`v6 → v7` 升级前提示用户导出 v2 便携备份与冷备 `data` 目录；2.5.0 导出的 v3 备份在 2.5.0 中恢复，回滚 2.4.5 使用升级前的 v6 资料副本。

### 3.2 涉及文件、核心模块与 IPC 通道设计
- **新增文件**：
  - `renderer/canvas/workbench/domain/creationRecipe.mjs`：Recipe Schema 校验、变量提取与渲染、`assertSerializableRecipeValue`（沿用 `workflowTemplate.mjs` 安全原则，严禁保存 Blob/ObjectURL/Session/绝对路径）、配方从当前项目参数提取器。
  - `renderer/canvas/workbench/domain/recipeBatchPlanner.mjs`：商品列表去重、Windows 安全目录名清洗（`safeProductSlug` + 重名去重）、预算上限检查与检查点状态转移纯函数。
  - `renderer/canvas/workbench/services/recipeBatchService.mjs`：批量套娃编排器（持久化创建批次 → 冻结商品源图至 `creativeAssetBlobs` 内容去重复用 → 串行/受控并发驱动生图 → 可选衔接 `refinementCoordinator` → 衔接 `exportJobService` 按商品目录归档 → 崩溃重启 `restore()` 对账与断点续跑）。
  - `renderer/canvas/workbench/ui/recipePanel.mjs`：配方库管理、一键捕获当前项目为配方弹窗、多商品图拖拽投递区、批次进度看板（按商品显示检查点与“断点续跑 / 仅重试失败商品 / 一键按商品目录归档”）。
- **修改文件**：
  - `renderer/canvas/workbench/storage/workbenchDb.mjs`：`DATABASE_VERSION = 7`，在 `onupgradeneeded` 增量创建 3 张 Store；在 `PORTABLE_DATA_STORES` 和 `WORKBENCH_STUDIO_RPC` 增加 `recipeStore` 方法族（含分页查询与 CAS 修订更新）。
  - `renderer/canvas/workbench/storage/portableBackup.mjs`、`portableBackupService.mjs`、`src/platform/workbenchBackupSink.js`：支持 `formatVersion: 3` 与 `nativeVersion: 7`，加入新表引用完整性校验（`recipeBatchItems` 必须指向存在的 `recipeBatchRuns`）。
  - `renderer/canvas/workbench/domain/exportPlanner.mjs` & `src/platform/workbenchExportSink.js`：
    - 扩展导出计划支持 `grouping: "flat" | "by-product"`（默认 `"flat"` 完全兼容既有逻辑）；
    - 当 `grouping === "by-product"` 时，`item.relativePath` 允许合法 3 段路径 `images/<safeProductDir>/<safeFileName>`，`safeRelativePath()` 与 `assertOutputPathLengths()` 同步放行并严格防路径穿越（禁止 `..`、保留设备名、超 240 字符）。
  - `renderer/canvas/workbench/ui/router.mjs`、`shell.mjs`、`bootstrap.mjs`：在工作台导航中接入配方工作流入口（或在 `workflows` 视图下作为一级主标签，避免左侧栏过度膨胀）并接线所有 `recipe:*` Action。
- **IPC 通道设计**：
  - 复用 `jsb:workbench-export:*` 通道（仅向后兼容扩展 `plan.grouping` 字段与 3 段安全相对路径）。
  - 新增主进程轻量 JSON 文件导入/导出通道（可选，或复用 Renderer `<input type="file">` + Blob 下载避免多余 IPC）：若需支持批量归档直接复用已选定交付根目录而不逐商品弹窗，可在 `workbenchExportSink.js` 中对单个 `recipeBatchRun` 一次 `begin` 提交全部商品子目录文件，**只需弹出一次目录选择框即可完成全批次多商品目录原子落盘**。

### 3.3 潜在风险与防回归注意事项
- **便携备份契约回归（高危）**：`tests/workbench-portable-backup*.test.cjs` 包含大量严格校验测试（`exactKeys`、store 数量、v1/v2 升级恢复）；修改 `workbenchDb.mjs` 到 `v7` 后，必须第一时间跑通全部 5 个备份测试文件并补齐 `v2 → v7` 升级恢复与 `v3` 往返测试。
- **导出路径安全防穿越**：放宽 `workbenchExportSink.js` `safeRelativePath` 至 3 段路径时，必须对 `parts[1]`（商品目录名）和 `parts[2]`（文件名）执行同等严格的非法字符、Windows 保留名（`CON`/`NUL`/`PRN`/`COM1` 等）、尾随点/空格与总路径 240 字符校验。
- **崩溃恢复防重复生图**：若商品在 `generating` 阶段提交状态未明（`submission-unknown`），`restore()` 必须将该商品标记为需人工核对暂停，绝不能自动重发新任务。

### 3.4 自动化测试与验收标准
- **`npm test` 新增/扩展测试**：
  - `tests/workbench-creation-recipe.test.cjs`：验证配方序列化校验（拒绝 Blob/Token/本地路径）、变量替换、修订递增、JSON 导入导出。
  - `tests/workbench-recipe-batch-service.test.cjs`：验证 3 张商品图批量套用、中途模拟崩溃重启 `restore()` 后断点续跑不重跑已完成商品、仅重试失败商品、冻结 `recipeSnapshot` 不受后续配方编辑影响。
  - 扩展 `tests/workbench-export-planner.test.cjs` & `tests/workbench-export-sink.test.cjs`：验证 `grouping: "by-product"` 生成 `images/<商品A>/...`、`images/<商品B>/...` 目录结构，且拦截 `../`、Windows 保留名与超长路径。
  - 扩展 `tests/workbench-db.test.cjs` & `tests/workbench-portable-backup*.test.cjs`：验证 `v6 → v7` 无损迁移、v1/v2 旧备份在 v7 环境恢复成功、v3 备份导出与恢复闭环。
- **`agent-test` & `verify-release`**：跑通 `npm run sync-version && npm run verify-release && npm test`；实机拖入 3 张商品图跑完“生图 → 精修 → 按商品目录归档”并中途重启验证断点续跑。

---

## Phase 4｜自动增量冷备份 + 磁盘瘦身管家

### 4.1 目标与边界
- **做什么**：
  1. **定时静默增量冷备份（Scheduled Incremental Cold Backup）**：
     - 用户在“备份与恢复”页配置：开关、备份目标目录（须在安装目录及 `data` 之外）、执行周期（每 6h / 12h / 24h / 应用空闲时）、保留最近 `N` 份（默认 `5`，范围 `1~30`）。
     - **增量存储机制（内容寻址对象池 + 轻量快照清单）**：
       - 在 `<targetDir>/huajing-cold-backup/` 下建立 `objects/<sha256前2位>/<sha256>.blob` 内容寻址池 + `snapshots/<YYYYMMDD-HHmmss>-<id>/`。
       - 每次备份时，渲染层仅上传 `objects/` 中**尚未存在的增量 Blob**（先传待备份资产的 `sha256` 清单给主进程做存在性检查，已存在且字节数一致的 Blob 直接跳过 IPC 传输！），再原子写入本次快照的 JSON 记录与 `manifest.json`。
       - 仅当本次快照原子提交且校验成功后，才按 `keepN` 删除超出份数的最旧快照，并对 `objects/` 中不再被任何留存快照引用的孤立 Blob 执行垃圾回收。
     - **静默不打扰原则**：由 `DesktopAlarms`（`jsb-auto-backup:tick`）触发，先检查任务队列空闲 + 无进行中精修/导出 + 无活跃 `transferJournal`；若忙则自动顺延 10 分钟，**绝不强行弹窗打断用户或抢占画布写入锁**。
     - 支持在“恢复”入口直接选择任意一份历史冷备快照进行完整恢复（复用到 `portableBackupService` 校验链路）。
  2. **磁盘瘦身管家（未选中候选图 / 孤立缓存一键清理）**：
     - **两阶段设计（先预扫预览，再二次确认执行）**：
       - 阶段一（只读预扫 `scanReclaimableStorage`）：扫描并分组统计可释放文件数与精确字节数：
         1. **未选中的精修候选图**（`refinementAssets` 中 `role === "candidate"` 且未被任何 tile 选中、未被任何已保存合成引用、且创建时间超过 10 分钟保护窗）；
         2. **过期/失败的合成临时预览图**（`refinementAssets` 中 `role === "composition"` 属于已覆盖/失败/取消的 `compositionAttempts`）；
         3. **缩略图与临时磁盘缓存**（IndexedDB `thumbnailCache` + `<dataRoot>/temp` 中超过 1 小时的残留临时文件 + 非当前锁定的 `.partial` 残留目录）。
       - 阶段二（受控执行 `executeStorageCleanup`）：凭预扫生成的 `scanToken` + 实时复核保护集合执行清理，记录审计日志（时间、清理项数、释放字节数），绝不删除受保护资产。
     - **绝对保护铁律（`ProtectedAssetSet`）**：任何清理扫描与执行前必须全量构建受保护集合，强制豁免：
       - 全部 `savedFavorites`、`savedFavoriteBlobs` 及收藏引用的核心画布资产；
       - 全部 `deliverySets`（已冻结与草稿交付成品）及其追溯的 `creativeVersions` / `creativeAssets` / `creativeAssetBlobs`；
       - 全部已保存至核心画布的精修成品、`refinementJobs` 的源图（`source`）与选区蒙版（`selection-mask`）与当前选中的候选图；
       - 全部活跃任务/批次/配方批次正在引用的素材。
       - **Fail-Closed 原则**：构建受保护集合过程中若发生任何读取错误，立即中止清理并报错，**宁可不删，绝不误删**。
- **不做什么**：
  - 不删核心画布 `gpt-node-canvas` 中用户未主动删除的项目原图（避免破坏画布历史节点）。
  - 不做云盘直连同步；严禁清理安装目录 `data/` 之外的任何用户文件。
- **数据库结构变更与兼容策略**：
  - **无 IndexedDB 版本变更**（继续保持 `huajing-workbench` `v7`、`gpt-node-canvas` `v20`）。
  - 定时冷备配置（`jsbAutoBackupConfig`）、冷备运行历史（`jsbAutoBackupRuns`，最近 30 条）与清理审计日志（`jsbStorageCleanupLog`，最近 30 条）存放在 `DesktopStorage`（`extension-storage.json`）。

### 4.2 涉及文件、核心模块与 IPC 通道设计
- **新增文件**：
  - `src/platform/autoBackupSink.js`：主进程增量冷备落盘引擎（复用 `user-data-maintenance.cjs` 的安全路径校验：禁止 UNC/映射网络盘、禁止符号链接、禁止与安装目录/`data` 重叠；实现 `objects/` 去重检查、分块流式写入、原子提交、`keepN` 滚动淘汰与孤立对象 GC、冷备快照读取恢复接口）。
  - `src/platform/tempCacheCleaner.js`：主进程 `<dataRoot>/temp` 安全清理模块（严格限定 `realpath` 位于 `app.getPath('temp')` 内，跳过 1 小时内活跃文件与 `huajing-ai-canvas-agent-test` 目录）。
  - `renderer/canvas/workbench/domain/storageCleanerPolicy.mjs`：纯函数保护集合构建器与可回收资产判定器（根据 DB 元数据全量计算 `ProtectedAssetSet` 与三类待清理清单）。
  - `renderer/canvas/workbench/services/autoBackupService.mjs`：定时增量冷备调度器（对接 `DesktopAlarms`、空闲门控、增量差集计算、仅传缺失 Blob、通知与失败降级）。
  - `renderer/canvas/workbench/services/storageCleanerService.mjs`：两阶段瘦身服务（生成带过期时间的 `scanToken`、执行前实时二次校验 `ProtectedAssetSet`、协调 IndexedDB 清理与主进程 temp 清理）。
- **修改文件**：
  - `src/main.js` & `src/preload-canvas.js`：注册并暴露增量冷备与磁盘瘦身 IPC 通道（全部严格 `assertCanvasSender`，关闭应用 `before-quit` 时优雅 `shutdown()` 中止进行中的冷备，清理 `.partial`）。
  - `renderer/canvas/workbench/storage/workbenchDb.mjs`：在 `WORKBENCH_STUDIO_RPC` 新增只读资产盘点方法（`listCleanupInventory`）与受控删除方法（`deleteUnselectedRefinementAssets`、`clearThumbnailCache`），事务内二次核验状态与 `transferJournal` 写锁。
  - `renderer/canvas/workbench/ui/studioPanels.mjs` & `renderer/canvas/workbench/bootstrap.mjs`：在 `backup` 视图下升级为“备份、自动冷备与磁盘瘦身管家”双卡布局（定时冷备配置 + 最近备份记录 + 立即增量备份；磁盘占用预览 + 分类勾选清理 + 保护项统计展示）。
- **IPC 通道设计（`src/main.js` + `src/preload-canvas.js`）**：
  - `jsb:auto-backup:select-directory`：选择并校验外部冷备目录（拦截安装目录/`data` 重叠与网络路径）。
  - `jsb:auto-backup:check-objects`：入参 `{ targetDir, digests: [{ sha256, size }] }` → 返回 `{ missingSha256: string[] }`（核心增量去重握手）。
  - `jsb:auto-backup:begin` / `chunk` / `finish-file` / `finish` / `cancel`：流式写入缺失对象与本次快照清单，并执行 `keepN` 滚动清理与对象 GC。
  - `jsb:auto-backup:list-snapshots` & `restore-begin`：列出历史快照并接入既有恢复读取流。
  - `jsb:storage-cleaner:scan-temp` & `jsb:storage-cleaner:clean-temp`：仅作用于 `data/temp` 的只读预扫与受控清理。

### 4.3 潜在风险与防回归注意事项
- **冷备路径套娃撑爆磁盘**：必须在选择目录时和每次定时触发执行前都调用 `realpath` + 重叠检测，严禁备份目录位于安装目录或 `data/` 目录内（或反包含安装目录）。
- **静默备份锁死用户正常操作**：自动冷备期间虽需短暂读取一致性快照，但通过“增量跳过未变大文件”可将锁窗压缩至毫秒~秒级；若执行前检测到队列非空或用户正在操作，直接顺延，且**绝不留下未释放的 `coreWriteGate` 锁**（任何异常走 `releaseTerminal` 或 `releaseRejectedBegin` 严格收尾）。
- **误删已收藏或已交付资产（零容忍红线）**：`storageCleanerPolicy.mjs` 在 `scan` 与 `execute` 两次均须独立重算 `ProtectedAssetSet`；若在预扫后、执行前用户刚刚收藏了某张候选图，第二次核验必须将其移出删除列表。
- **Agent 测试目录误删**：`tempCacheCleaner.js` 必须显式排除 `huajing-ai-canvas-agent-test` 子目录，避免清理时把本机自动化测试 `endpoint.json` 删掉。

### 4.4 自动化测试与验收标准
- **`npm test` 新增测试**：
  - `tests/auto-backup-sink.test.cjs`：验证首次全量 + 二次仅传输变更 Blob、保留 `keepN=2` 自动淘汰最旧快照并 GC 孤立对象、新备份失败时不删除旧快照、重叠安装目录/符号链接/UNC 路径全部拒绝。
  - `tests/storage-cleaner-policy.test.cjs`：构造含已收藏图、已交付成品、当前选中候选图、10 分钟内新生成候选图、未选中过期候选图、失败合成预览图、缩略图缓存的混合数据集，断言**受保护资产 100% 留存，仅目标垃圾被清除**，且模拟 DB 读取异常时 Fail-Closed 0 删除。
  - `tests/temp-cache-cleaner.test.cjs`：验证跳过 `huajing-ai-canvas-agent-test` 与 1 小时内文件，拒绝符号链接越界清理。
- **`agent-test` & `verify-release`**：`npm run sync-version && npm run verify-release && npm test` 全绿；实机验证两次增量冷备速度与体积差异、预览释放空间与实际清理一致、已收藏与已交付成品完整可打开。

---

## Phase 5｜Photoshop 深度无感双向同步

### 5.1 目标与边界
- **做什么**：
  1. **PS 图层回填模式（Non-Destructive Layer Backfill）**：
     - 升级本机 Photoshop WebSocket 协议（`127.0.0.1:47831`）支持能力协商（`protocolVersion: 2`，向下完全兼容 2.4.5 `v1` 插件）：
       - **PS → 画境（带选区上下文入画布）**：新增传输模式 `selection-crop`，在 `image-transfer-start` 中附带可选 `psContext` 元数据（`documentId`、`documentName`、`docWidth`、`docHeight`、`dpi`、`colorProfile`、`selectionBounds: { left, top, right, bottom }`、`layerName`）。画境接收后将 `psContext` 绑定到新导入的画布图片节点，并在进入“逐块/选区精修”时自动继承透传。
       - **画境 → PS（透明通道 + 精确坐标非破坏性建新层回填）**：新增传输模式 `layer-backfill`：
         - 在选区精修结果或透明图节点点击“回填到 PS 原画布位置”时，对于选区精修作业自动生成 **Straight-Alpha 透明通道 PNG**（严格按 `selectionRect` 裁剪，选区外像素 `alpha = 0`，选区内按 `alphaMask` 精确写入 Alpha 通道）；
         - 回传载荷携带目标 `targetDocumentId`、精确文档像素坐标 `placement: { left, top, width, height, docWidth, docHeight }`、`layerName`（如 `画境精修_HHmmss`）与 `singleHistoryStep: true`；
         - PS 端插件（UXP BatchPlay / CEP ExtendScript）在**原画布对应像素坐标自动新建独立图层**，绝不覆写原图层，并包裹在单步历史记录中支持一键 `Ctrl+Z` 撤销；若目标文档已关闭或画布尺寸已改变，返回结构化错误码 `DOCUMENT_MISMATCH` / `DIMENSIONS_CHANGED`，画境提示用户改用“放入当前文档作为新图层”或“新建文档”。
  2. **监听文件夹自动入画布（Watch Folder Auto-Ingest）**：
     - 新增本机文件夹监听服务，用户可指定一个外部监听目录（如 PS 快捷导出/联机拍摄目录）并随时开关监听。
     - 当新图片（PNG / JPG / WebP）写入该目录时，经**写入稳定检测（400ms 大小与 mtime 不变）+ 文件头魔数校验 + SHA-256 防重**后，自动流式传入画境当前画布创建图片节点（复用 `photoshopTransfer.js` 的画布导入机制，支持可选“自动挂入当前配方批量队列”），并弹出轻量 Toast 提示。
- **不做什么**：
  - 不直接二进制读写修改磁盘上的 `.psd` / `.psb` 文件（仅通过运行中的 PS 插件安全操作图层）。
  - 严禁将 WebSocket 端口绑定到 `0.0.0.0`（继续硬锁 `127.0.0.1` + 首次弹窗授权 + 32 字节随机 Session Token）。
- **数据库结构变更与兼容策略**：
  - **无 IndexedDB 版本变更**（保持 `huajing-workbench` `v7`、`gpt-node-canvas` `v20`）。
  - `psContext` 仅作为可选纯 JSON 字段存放在 `refinementJobs.sourceRef.psContext`（遵守 `portableBackup` 校验，不含本地文件路径与登录凭证）。
  - 监听文件夹配置（`jsbWatchFolderConfig`：`{ enabled, directory, autoAppendToCanvas, includeExisting: false }`）存放在 `DesktopStorage`（`extension-storage.json`）。

### 5.2 涉及文件、核心模块与 IPC 通道设计
- **新增文件**：
  - `src/platform/watchFolderService.js`：主进程文件夹监听服务（`fs.watch` + Windows 容错轮询兜底、400ms 写入稳定防抖、忽略 `.tmp`/`.~`/隐藏文件、PNG/JPEG/WebP 魔数验证、50MB 单文件限制、单批防雪崩限流、SHA-256 去重窗口、禁止监听安装目录/`data` 与符号链接）。
  - `renderer/canvas/workbench/domain/selectionAlphaExtract.mjs`：纯函数透明选区提取核（根据合成图/候选图 RGBA + `alphaMask` + `selectionRect` 生成 Straight-Alpha 裁剪 PNG 像素数据，确保半透明羽化边缘无黑边/预乘失真）。
  - `renderer/canvas/watchFolderIngest.js`：画布侧监听文件接收器（接收主进程分块推送的稳定图像并导入画布，管理监听状态指示灯与一键暂停/开启开关）。
  - `integrations/photoshop-bridge-spec/protocol-v2.md` & 参考插件更新脚本（UXP BatchPlay + CEP JSX 回填片段）：沉淀给配套 PS 插件的精确 `layer-backfill` 与 `selection-crop` 协议规范与实现模板。
- **修改文件**：
  - `src/platform/photoshopBridge.js`：
    - `hello` 握手支持可选 `protocolVersion` 与 `capabilities` 协商（默认 `1`，兼容旧插件）；
    - `validateTransferMetadata()` 放行 `photoshop-to-canvas` 的 `'selection-crop'` 模式与可选 `psContext` 强校验（正整数宽高、合法整数坐标边界、无路径穿越字符串）；
    - `beginImageTransfer()` 放行 `canvas-to-photoshop` 的 `'layer-backfill'` 模式与可选 `backfill` 强校验（`targetDocumentId`、`placement`、`layerName`、`preserveAlpha`）；
    - `ack` 消息支持结构化 `errorCode`（如 `DOCUMENT_MISMATCH`、`DIMENSIONS_CHANGED`、`UNSUPPORTED_MODE`）透传给渲染层做智能降级提示。
  - `renderer/canvas/photoshopTransferPolicy.js` & `renderer/canvas/photoshopTransfer.js`：
    - 校验并保留接收到的 `psContext` 映射表（绑定到导入后的画布节点/素材）；
    - 菜单新增“**回填到 PS 原画布对应位置（新建图层）**”（当节点携带有效 `psContext` 且插件支持 v2 时高亮可用，支持普通图与透明图回填）。
  - `renderer/canvas/workbench/services/selectionCompositionService.mjs` & `renderer/canvas/workbench/ui/refinementPanel.mjs` & `bootstrap.mjs`：
    - 选区精修完成预览后，新增“**带透明通道回填至 PS**”按钮，调用 `selectionAlphaExtract.mjs` 输出 Straight-Alpha 选区 PNG 并经 `jsbDesktop.beginPhotoshopImageTransfer({ mode: 'layer-backfill', backfill })` 无损落回 PS 原位置。
  - `src/main.js` & `src/preload-canvas.js` & `renderer/canvas/index.html`：注册监听文件夹 IPC、在 `before-quit` 中关闭 `watchFolderService`、在 `index.html` 挂载 `watchFolderIngest.js`。
- **IPC 通道设计（`src/main.js` + `src/preload-canvas.js`）**：
  - 扩展既有 PS 通道（100% 向后兼容）：
    - `jsb:photoshop:transfer-begin`：允许传入 `mode: "layer-backfill"` 及 `backfill` 坐标/文档元数据；
    - `jsb:photoshop:image`（推送）：在 `phase: "start"` 中透传可选 `psContext`。
  - 新增监听文件夹通道（均受 `assertCanvasSender` 保护）：
    - `jsb:watch-folder:select-directory`：弹窗选择外部目录并执行安全路径校验；
    - `jsb:watch-folder:get-status` / `jsb:watch-folder:set-config`（`{ enabled, directory }`）；
    - `jsb:watch-folder:file-chunk` / `jsb:watch-folder:status`（Main → Renderer 推送稳定图像分块与监听态）；
    - `jsb:watch-folder:file-ack`（Renderer → Main 确认画布已接收）。

### 5.3 潜在风险与防回归注意事项
- **选区像素坐标与 DPI 偏移**：严禁使用英寸/厘米或屏幕逻辑像素换算；`psContext.selectionBounds` 与 `backfill.placement` 必须统一采用 **PS 文档绝对像素坐标（整数 px）**，并在 PS 回填前校验 `docWidth`/`docHeight` 完全匹配；若画布被裁切或缩放，主动中止精准回填并由用户决定是否居中置入。
- **Alpha 边缘黑边（Premultiplied 污染）**：Canvas 2D `putImageData` 导出 PNG 时，必须从原始未预乘 RGBA 写入 Straight Alpha，避免 `selectionAlphaExtract.mjs` 羽化半透明过渡区出现灰黑晕边。
- **监听文件夹读到半截文件或循环导入**：
  - 必须等待文件大小连续 400ms 稳定且能成功校验图像魔数后再读取；
  - 严禁监听 `data/downloads` 或当前导出目录，防止“画境导出图 → 监听文件夹触发 → 又导入画境”形成死循环。
- **旧版 PS 插件平滑降级**：若用户暂未更新 PS 端 UXP/CEP 插件（仍为 v1 协议），`photoshopBridge.getStatus()` 明确返回 `protocolVersion: 1`，界面自动置灰“图层坐标回填（需更新 PS 插件）”，原有的“新建文档 / 放入新图层 / 剪贴板复制”100% 正常工作。

### 5.4 自动化测试与验收标准
- **`npm test` 新增/扩展测试**：
  - 扩展 `tests/photoshop-bridge.test.cjs`、`tests/photoshop-transfer-policy.test.cjs`、`tests/photoshop-preload-transfer.test.cjs`、`tests/photoshop-transfer-renderer.test.cjs`：覆盖 v1 旧插件兼容握手、v2 能力协商、`selection-crop` 携带 `psContext` 校验、`layer-backfill` 坐标校验与 `DIMENSIONS_CHANGED` 错误透传。
  - `tests/workbench-selection-alpha-extract.test.cjs`：验证按 `selectionRect` 精确裁剪、选区外像素 `alpha === 0`、羽化边界 Straight Alpha 无黑边失真。
  - `tests/watch-folder-service.test.cjs`：模拟分块慢速写入大图、`.tmp -> rename` 原子落盘、重复触发事件去重、非法非图片文件忽略、安装目录/`data` 重叠拒绝、关闭监听后不再触发。
- **`agent-test` & `verify-release`**：
  - `npm run sync-version && npm run verify-release && npm test` 全绿；
  - 无 Photoshop 运行时，应用启动、所有既有功能与监听文件夹独立工作零报错；
  - 实机联调：在 Photoshop 框选局部 → 发送至画境精修 → 一键带透明通道坐标回填 PS → 验证自动新建独立图层、像素级对齐且原图层完好、`Ctrl+Z` 单步撤回；向监听目录另存 PNG 自动进入画布。

---

## 2. 跨阶段发布总验收门禁（2.5.0 Release Checklist）

每个 Phase 独立合入前，以及最终 `2.5.0` 发版前，必须依次通过以下门禁：

1. **单 Phase 隔离验收**：
   - 新增/修改文件均严格落在当前 Phase 声明范围内；
   - 若涉及 `renderer/canvas/` 新增文件，已执行 `npm run sync-version`；
   - `npm test`（全量历史测试 + 本 Phase 新增测试）100% 通过，0 跳过、0 回归；
   - `npm run verify-release` 通过。
2. **2.5.0-rc.1 独立候选包隔离演练**：
   - 使用 `electron-builder.preview.yml` 构建候选版，安装到空白目录，确认独立 `data/` 目录运行、不触碰正式版资料。
   - 使用 2.4.5 导出的 `v2` 便携备份在 2.5.0 空白环境中完成完整恢复，核验所有项目、收藏、精修作业、工作室项目无损迁移至 `v7`。
3. **正式版升级与回滚文档交付**：
   - 参照 `docs/release-2.4.0/` 产出 `docs/release-2.5.0/`（含 `02-测试记录.md`、`03-本人验收清单.md`、`04-升级与回滚说明.md`、`README_RELEASE_2.5.0.md`），明确记录 `v6 → v7` 与便携备份 `v2 → v3` 的升级前置冷备和回滚步骤。
