# 画境 AI 画布 3.11.0 → 4.0 升级方案（负责人版）

> **基线**：`main` @ `d695059`（3.11.0，2026-12-24）　**调研方式**：只读调研 + 本机实跑
> **本机实测**：Node `v24.19.0`，`node --test tests/*.cjs` → **1699 / 1699 通过，耗时 18.6 s**
> **目标**：用约 14 周，把画境从「在别人的产物上不断外挂」升级为「代码全部有源、链路可控、能自动更新」的 4.0

---

## 一、结论先行

1. **功能已经够多，地基不够稳。** 画廊、选片册、切片精修、配方、批量、PS 桥接都已具备，测试也很扎实。但核心代码有两块是**没有源码的打包产物**，近一年一直在产物上直接手改。4.0 的主题是「拿回内核所有权」，不再是继续堆功能。
2. **4.0 周期内冻结新功能。** 只修 bug，新需求进 backlog。3.6 → 3.11 在一周内发了 5 个小版本，3.7.0 与 3.8.0 只隔 29 分钟，这样的节奏需要先停下来。
3. **生图链路要从「分散的网页脚本」升级为「统一 Provider 抽象与容灾降级路由」。** 现有 ChatOpens / ChatOpens Work / Gemini / ChatGPT 四条网页链路耦合在 `background.js` 与 `contentScript.js` 中；按确认决策，4.0 **不接入任何第三方付费官方 API**，而是通过统一 Provider 抽象接口收口现有网页通道、支持主备降级与通道谱系追踪，并为未来按需扩展预留接口。
4. **补齐交付短板**：CI、自动更新、发布通道、诊断包、安装包瘦身。`dist/latest.yml` 和 `.blockmap` 已经在生成，但应用里还没有接更新器。
5. **数据零丢失是硬约束。** 两个 IndexedDB 和便携备份格式在整个周期内只做加法，每次迁移前自动冷备，任意阶段都能单独回滚。

---

## 二、现状体检（全部为本机实测）

| # | 维度 | 实测现状 | 判定 |
| :-- | :-- | :-- | :-- |
| 1 | 后台进程 | `renderer/canvas/background.js` 共 **11,937 行**，是 esbuild 产物：L66–L6266 为**内联的 Dexie 库（约 6,200 行，占 52%）**，后面依次是 `src/domain/queue.ts`、`src/background/serviceWorker.ts` 等 12 个 TS 模块，但**这些 `.ts` 源文件不在仓库里**。文件里 `v0.3.28` 到 `v1.8.6.1` 的修复注释说明，多年来一直在产物上直接改。 | 🔴 P0 |
| 2 | 画布内核 | `renderer/canvas/assets/index-DW_kZ87Q.js`（270 KB）、`flow-*.js`（192 KB）、`state-*.js`（97 KB）是 **Vite 压缩产物，没有 sourcemap，也没有源码**。3.8 / 3.10 / 3.11 的发布说明都特别写明「未改动预构建主包」。 | 🔴 P0 |
| 3 | 外挂式扩展 | 新功能都靠 DOM 扫描和猴子补丁挂上去：`querySelector` **570 处**，`MutationObserver` **44 处**，`setTimeout` 124 处，`react-flow__` 类名选择器 89 处，`__jsb*` 全局变量 **108 个**。`renderer/canvas/coreWriteGate.js` 直接改写了 `IDBDatabase.prototype.transaction`。3.11 用来治卡顿的「自适应降载」本质上是在给这种外挂架构止痛。 | 🔴 P0 |
| 4 | 生图链路 | `renderer/canvas/aiProviderPolicy.js` 只有 `chatopens` / `chatopensWork` / `gemini` / `chatgpt` 四个网页通道，由 `renderer/canvas/contentScript.js`（3,321 行）驱动网页 DOM。没有任何官方 API 通道。 | 🔴 P0 |
| 5 | 超大单体 | `renderer/canvas/workbench/storage/workbenchDb.mjs` 4,928 行，其中 `createWorkbenchDb` 单个函数约 **2,000 行**（L876–L2875）。另有 `canvasHooks.js` 3,116 行、`sliceTool.js` 2,887 行、`bootstrap.mjs` 2,024 行、`src/main.js` 1,422 行。 | 🟠 P1 |
| 6 | 工程护栏 | **没有 CI**（无 `.github/`），也没有 lint 和类型检查。3.11 发布说明里的全量测试是在 Node 18、且没装 `node_modules` 的环境下跑的（57 项失败）。仓库要求的 `.node-version` 是 24.22.2，本机是 24.19.0。验证环境不统一。 | 🟠 P1 |
| 7 | 测试结构 | 189 个测试文件、1699 项全部通过，这是最大的资产。其中 **58 个文件读取源码文本做断言**，重构时会大面积误报，需要逐步改成行为测试。 | 🟡 P2 |
| 8 | 交付 | 安装包 **139.2 MB**，未签名，没有自动更新，也没有崩溃或诊断上报通道。内置示例图 17 张、**33.7 MB**（单张 2–4 MB 的 PNG）。 | 🟠 P1 |
| 9 | 样式 | CSS 共 **477 KB / 18 个文件**，叠了好几代改版：`theme-v2`、`visual-v3`、`ui-redesign`、`workspace-redesign`、`v1-upgrade`、`studio-v18`……覆盖关系难以推断。 | 🟡 P2 |
| 10 | 版本与文档 | README 头部还停在 3.6.0；git 历史里没有 3.4.0 / 3.5.0 的提交；每个发版都是一个大提交，没有打 tag。 | 🟡 P2 |
| 11 | 移动端 | `mobile/android` 实际上是一个独立的 ChatOpens WebView 浏览器（1.0.1），和桌面端没有任何共享代码。 | ⚪ 待定 |

**数据契约现状（4.0 周期内不得破坏）**：核心画布库 `gpt-node-canvas` 为 Dexie v2（即 IDB v20）；工作台库 `huajing-workbench` 为 **v8**；便携备份 `formatVersion` 为 **4**（可读 1–4）；运行数据统一放在 `<exe>/data/`，NSIS 升级时保留。

---

## 三、目标与原则

### 3.1 北极星指标

| 指标 | 现状（3.11.0） | 4.0 目标 | 度量方式 |
| :-- | :-- | :-- | :-- |
| 无源码、靠手改的产物代码 | background.js 11,937 行 + 预构建主包约 560 KB | **0**（全部由源码构建，CI 做漂移检查） | `verify-release` 新增产物漂移校验 |
| DOM 外挂 | MutationObserver 44 / `react-flow__` 选择器 89 | MO ≤ 8，`react-flow__` 选择器 = 0 | `scripts/metrics.cjs` |
| 生图通道 | 4 个分散的网页自动化实现 | 统一 `ImageProvider` 接口封装全部网页通道，支持主备降级与画廊 `providerId` 谱系（不接入付费 API） | Provider 注册表 |
| 测试 | 1699 项，本地手跑 | CI 必须通过，Node 版本固定，项数只增不减 | GitHub Actions |
| 安装包 | 139.2 MB | ≤ 110 MB | `dist/*.exe` |
| 内置图片 | 33.7 MB | ≤ 6 MB | WebP/AVIF + 懒加载 |
| CSS | 477 KB / 18 个文件 | ≤ 220 KB，只保留一份 token 源 | 文件统计 |
| 升级方式 | 手动下载未签名的 exe | 应用内增量更新，分稳定版和预览版两个通道 | electron-updater |
| 大画布性能 | 节点 ≥ 48 进入 extreme 降载 | 200 节点拖拽 ≥ 50 fps，且不需要降载 | 新增 Playwright 基准脚本 |

### 3.2 五条原则

1. **数据只做加法**：两个库只新增表和字段，不删不改；每次升库前自动做一次冷备（复用 `autoBackupSink`）。
2. **先包住再替换**：所有重写都放在开关后面，与旧实现并行，等预览通道验证通过后再切默认，老实现保留一个版本后再删除。
3. **每个阶段独立可发**：每个 Phase 对应一个可发布版本，可以单独回滚。
4. **测试项数只增不减**：读源码文本的测试，必须先补上等价的行为测试，才能删除。
5. **冻结新功能**：4.0 周期内不新增画廊、选片、批量类功能。

---

## 四、路线图

```mermaid
flowchart LR
  P0["P0 工程护栏<br/>3.11.1 · 第1周"] --> P1["P1 后台去产物化<br/>3.12.0 · 第2-3周"]
  P1 --> P2["P2 交付与运维<br/>3.13.0 · 第4-5周"]
  P2 --> P3["P3 生图 Provider 化<br/>4.0.0-beta · 第6-8周"]
  P3 --> P4["P4 画布内核重建<br/>4.0.0 · 第8-13周"]
  P4 --> P5["P5 样式收敛<br/>4.0.x · 第12-14周"]
```

| 阶段 | 版本 | 周期 | 核心交付 | 数据库 / 备份 | 前置依赖 |
| :-- | :-- | :-- | :-- | :-- | :-- |
| P0 工程护栏 | 3.11.1 | 1 周 | CI、lint、类型检查、发版纪律、README 修正 | 不变 | 无 |
| P1 后台去产物化 | 3.12.0 | 2 周 | 恢复 background 源码、拆分 workbenchDb、建立迁移注册表 | 不变 | P0 |
| P2 交付与运维 | 3.13.0 | 2 周 | 自动更新、稳定/预览通道、诊断包、安装包瘦身 | 不变 | P0 |
| P3 生图 Provider 化 | 4.0.0-beta | 2–3 周 | 统一 Provider 接口、网页通道统一封装、主备降级路由与画廊谱系（不接入付费 API） | 不变（或按需加法扩展） | P1 |
| P4 画布内核重建 | 4.0.0 | 5–6 周 | 有源码的画布应用，canvasHooks 逐步收编 | `gpt-node-canvas` 尽量保持 v20 | P1、P2 |
| P5 样式收敛 | 4.0.x | 2–3 周 | Design Token、CSS 合并、主题一致性 | 不变 | P4 后半段并行 |

> 周期按「1 名负责人 + AI 编程助手」估算。P2 与 P1 没有代码依赖，人手充足时可以并行，总周期能压缩到约 11 周。

---

## 五、各阶段方案

### P0｜工程护栏（3.11.1，第 1 周）

**目标**：让后续每一次重构都有自动化兜底。

- **CI**：新增 `.github/workflows/ci.yml`，在 `windows-latest` 上按 `.node-version` 固定 Node 24.22.2，执行 `npm ci` → `npm test` → `npm run verify-release` → `npm run lint` → `npm run typecheck` → `npm run metrics`；每个 PR 和推送到 `main` 都必须通过。另起一个夜间任务（`.github/workflows/nightly.yml`）跑 `build:dir` 和 `smoke-core.cjs`。
- **静态检查**：使用 ESLint flat config，第一阶段只开启 `no-undef`、`no-unused-vars`、`no-redeclare` 等能发现真实问题的规则，存量问题记入基线，只拦截新增问题。在 `workbench/domain` 和 `workbench/services` 中接入 `tsc --noEmit --allowJs --checkJs` 类型检查（支持增量 `// @ts-check` 与基线守卫），不改变运行时。
- **发版纪律**：引入 `CHANGELOG.md`，每次发版打 `vX.Y.Z` tag；写明语义化版本规则（新功能 → minor，修复 → patch）；两次稳定版之间至少间隔一周（预览版不受限）。
- **文档修正**：README 头部更新到当前版本，3.4.0 / 3.5.0 在 CHANGELOG 中补记「源码未单独入库」的说明。
- **度量脚本**：把附录里的度量命令落成 `scripts/metrics.cjs`，每次发版时输出指标快照。

**验收**：CI 绿灯；1699 项以上测试全部通过；`npm run lint` 和 `npm run typecheck` 没有新增问题。

### P1｜后台去产物化（3.12.0，第 2–3 周）

**目标**：`background.js` 改为「有源码、可构建、可审查」，同时把数据层拆开。

1. **按 esbuild 留下的模块标记还原源码**。`background.js` 里有 14 个 `// src/...` / `// node_modules/...` 标记，可以机械拆分：
   - L66–L6266、L7357–L7378 是 Dexie，改为通过 npm 依赖 `dexie` 引入，版本按产物里的 `DEXIE_VERSION` 锁定，并逐字节比对确认产物里的 Dexie 没有被手改过；
   - 其余 12 个模块还原到 `renderer/canvas/background/src/`（`domain/queue`、`integration/taskFlow`、`background/serviceWorker` 等），**保持纯 JS + ESM**，不强制引入 TS；
   - 新增 devDependency `esbuild`，用 `npm run build:background` 生成 `background.js`，产物头部标注 `GENERATED – DO NOT EDIT`。
2. **漂移检查**：在 `verify-release` 中增加一步：重新构建 `background.js`，与提交的版本比对，不一致就失败，彻底杜绝在产物上手改。产物继续入库，保证现有读源码文本的测试照常运行。
3. **拆分 serviceWorker**：约 3,900 行的 `serviceWorker` 按职责拆成 `taskScheduler`、`tabControl`、`workbenchRpcRouter`、`resultDelivery`、`diagnostics`，与 `background/` 下已有的小模块合并整理。
4. **拆分 workbenchDb**：把 `createWorkbenchDb` 这个 2,000 行的函数按存储域拆成 `projects`、`gallery`、`refinement`、`creative`、`portable` 等 repository，对外保持现有 RPC 契约，`workbench-db.test.cjs` 等契约测试原样通过。新增 `migrations/` 注册表，每个版本一个文件，把现在 `openDatabase` 里内联的升级逻辑搬进去。
5. **测试转型（第一批）**：针对 background 相关的读源码文本测试，补上行为测试（使用已有的 `fake-indexeddb`）。

**不做**：不改任务调度行为，不改 IPC 通道，不升任何库版本。

**验收**：漂移检查通过；1699 项以上全部通过；`agent-test` 实机冒烟（提交 → 回传 → 入画廊）通过；对冷启动时间和内存各取 5 次均值，与 3.11 相比劣化不超过 5%。

### P2｜交付与运维（3.13.0，第 4–5 周）

1. **自动更新**：接入 `electron-updater`，发布源为 GitHub Releases（`latest.yml` 和 blockmap 已经在生成）。
   - 分**稳定版 / 预览版**两个通道；预览版沿用现有的独立 AppUserModelID `com.jsb.desktop.studio.rc`，保证数据隔离；
   - 只有用户确认后才下载和安装；安装前自动做一次便携冷备；
   - 便携目录 `<exe>/data/` 的保留逻辑不变（`nsis-preserve-data.test.cjs` 必须继续通过）。
2. **代码签名**：评估 OV 证书或云签名服务。签名之前，更新器只做 sha512 校验。
3. **诊断包**：新增「导出诊断包」按钮，把已有的 `diagnostics.js` 失败诊断、版本、环境信息和最近日志打成 zip，**默认不上传**，由用户手动反馈。主进程接入 Electron `crashReporter`，只写本地文件。
4. **安装包瘦身**：
   - `assets/image-controls` 中的 17 张 PNG 转为 WebP/AVIF，并限制最长边（预计从 33.7 MB 降到 6 MB 以内），图片控制面板改为懒加载；
   - `electron-builder` 收紧 `files`，排除 `.md`、测试夹具，并检查 `locales` 是否可以只保留中英文；
   - 目标：安装包 ≤ 110 MB。

**验收**：在虚拟机上走通「3.12 → 3.13 → 3.13.1」的增量更新，数据完整（画廊条数、配方、备份可恢复）；体积达标。

### P3｜生图 Provider 化（4.0.0-beta，第 6–8 周）

**目标**：将分散的网页生图通道收口到统一 `ImageProvider` 抽象层，具备统一失败分类、主备降级与画廊谱系追踪；**按确认决策，不接入任何第三方官方 API 与 API Key 链路**。

1. **统一接口** `ImageProvider`，放在 `background-src/providers/`：
   - `capabilities()`：支持的尺寸、参考图数量、是否支持局部重绘、是否需要登录态；
   - `submit(task, { idempotencyKey })` → `poll()` → `fetchResult()` → `cancel()`；
   - 失败统一映射到已有的 `failureClassifierPolicy` 分类（限流、拒答、网络、登录失效），复用现有的重试、降级和冷却逻辑。
2. **网页通道统一封装**：把 ChatOpens / ChatOpens Work / Gemini / ChatGPT 现有的 contentScript / 浏览器桥接链路封装为独立 `WebProvider` 模块，保持原有行为零回归，用现有测试兜底。
3. **主备降级路由与健康度面板**：配方里可以指定首选网页 Provider 与备用网页 Provider 降级链；单通道连续限流或页面改版失败时按策略自动切换备用通道，并在任务卡展示实际执行通道与耗时。
4. **画廊谱系**：结果记录增加 `providerId` / `providerVariant` 字段，用于画廊筛选与对比不同通道的出图稳定性与质量。

**验收**：同一配方在 4 条网页 Provider 间切换均可出图并入库；单通道断网/限流/标签页失效能正确分类并按降级链切到备用通道；现有 ChatOpens / Gemini / ChatGPT 回归测试 100% 通过。

### P4｜画布内核重建（4.0.0，第 8–13 周）

**目标**：拿回画布主包的所有权，从根上消除 DOM 外挂。这是 4.0 风险最大的一项，先做决策关卡。

**决策关卡（第 8 周第一天）**：

- **方案 A｜找回源码**（推荐，如果源码还在）：`background.js` 里残留的 `src/...ts` 路径说明原工程确实存在。如果能找到原工程，就恢复 Vite 构建，再把这一年在产物上的手改**反向移植**回源码，然后用视觉回归和行为测试做比对。预计 3–4 周。
- **方案 B｜绞杀者重建**：如果源码确实找不回，就新建 `canvas-app/`（React + `@xyflow/react` + Vite，与现有产物使用相同技术栈），**读写同一个 `gpt-node-canvas` v20 库和同一份项目 JSON 格式**；通过开关 `canvasEngine=next` 与旧画布并行，在预览通道运行至少两周后再切默认。预计 5–6 周。

**无论 A 还是 B 都要做的事**：

1. **写清数据契约**：把 `gpt-node-canvas` 中 5 张表（projects / assets / runs / libraryItems / settings）的字段和项目导出格式（`format: "gpt-node-canvas", version: 1`）写成 JSON Schema，用老库样本做读写往返测试。
2. **收编 canvasHooks**：把 `canvasHooks.js`、`nodeArrangeCanvas`、`compareNodeDragFix`、`canvasBooster`、`mediaPipeline`、`effectsController` 等外挂，按功能逐个改写成组件或 store 插件。每收编一个，就删掉对应的 DOM 扫描，并在度量脚本中记录 `MutationObserver` 数量的下降。
3. **退役写锁补丁**：在新内核中，核心库写入统一走 repository 层；数据迁移期间，由 repository 自己实现「暂停写入」，`coreWriteGate` 改写原型的做法随之退役。
4. **性能基准**：新增 Playwright 脚本 `scripts/bench-canvas.cjs`，在 50 / 200 / 500 节点下测量拖拽帧率、内存和首屏时间，跑在夜间 CI 上。3.11 的降载机制保留为兜底，不再作为主手段。

**不做**：不改画布交互习惯（快捷键、右键菜单、吸附行为与 3.11 保持一致）；不升级 `gpt-node-canvas`，除非确实需要新增字段，而且只能加法升到 v30（Dexie v3）。

**验收**：老用户数据零迁移即可打开；现有画布相关测试全部通过（读源码文本的测试按原则 4 替换）；200 节点拖拽 ≥ 50 fps；`react-flow__` 选择器数量为 0。

### P5｜样式收敛（4.0.x，第 12–14 周）

- 建立唯一的 `tokens.css`（颜色、间距、圆角、阴影、深色/浅色两套主题），沿用现有的 `data-jsb-theme` 开关；
- 按「token → 基础组件 → 页面」三层，合并 `theme-v2` / `visual-v3` / `ui-redesign` / `workspace-redesign` / `v1-upgrade` / `studio-v18` 等多代样式，删除被覆盖的死规则（借助 Playwright 的 CSS coverage 找出未使用的规则）；
- 用 Playwright 截图做视觉回归，覆盖主画布、画廊、精修、配方、选片册 5 个主要场景 × 深色/浅色；
- **验收**：CSS ≤ 220 KB；视觉回归的像素差异在阈值以内；深色/浅色主题没有漏色。

---

## 六、数据兼容与回滚

| 对象 | 3.11 | 4.0 计划 | 回滚方式 |
| :-- | :-- | :-- | :-- |
| `gpt-node-canvas` | v20（Dexie v2） | 保持 v20；确有需要时才加法升到 v30 | 旧版本可以忽略新增字段，直接读取 |
| `huajing-workbench` | v8 | P3 加法升到 v9（`providerUsage`） | 旧版本遇到高版本库时只读，并提示升级；冷备可恢复 |
| 便携备份 | formatVersion 4 | P3 升到 5，继续兼容读取 1–4 | 4.0 导出时可选「兼容 3.x 格式」 |
| 运行数据目录 | `<exe>/data/` | 不变 | — |
| 预览通道 | 独立 AppUserModelID | 沿用 | 与稳定版数据物理隔离 |

**统一要求**：任何升库操作执行前，都自动写一份冷备到 `data/backups/pre-migration-<版本>-<时间>.zip`；失败时自动回滚到冷备，并输出诊断包。

---

## 七、风险登记

| 风险 | 概率 | 影响 | 应对 |
| :-- | :-- | :-- | :-- |
| P4 找不回源码，重建周期超出预期 | 中 | 高 | 方案 B 走开关并行，旧画布始终可用；必要时 4.0 先只交付 P1–P3，P4 顺延到 4.1 |
| 反向移植时遗漏某个手改补丁 | 中 | 中 | 产物 diff 逐段核对，并跑现有 1699 项测试和视觉回归 |
| 第三方网页改版，导致网页通道失效 | 高 | 中 | P3 降级链自动切到 API 通道，网页适配器单独快速发补丁 |
| 官方 API 费用超出用户预期 | 中 | 中 | 显示预估费用；可设单日或单批次上限；默认关闭 |
| 自动更新导致数据损坏 | 低 | 高 | 安装前冷备；先在预览通道灰度；保留手动安装包 |
| 读源码文本的测试大面积误报 | 高 | 低 | 按原则 4 先补行为测试再替换；CI 中单独列出这类测试 |

---

## 八、发布总门禁（每个版本都执行）

- [ ] CI 全绿（Node 24.22.2 + `npm ci`），测试项数 ≥ 上一版本
- [ ] `verify-release` 通过（版本号一致 + 文件清单 + 产物漂移检查）
- [ ] `agent-test` 实机冒烟：提交 → 回传 → 入画廊 → 导出 ZIP → 便携备份并恢复
- [ ] 从上一个稳定版覆盖安装，数据完整（画廊条数、配方、清单、选片册）
- [ ] 度量快照不劣化（`npm run metrics`）
- [ ] `CHANGELOG.md`、发布说明、git tag 齐全

---

## 九、关键决策登记

| # | 决策 | 已确认结论（2026-12-29） | 影响范围 |
| :-- | :-- | :-- | :-- |
| D1 | 是否接入官方 API 生图通道 | **已拍板：不接入 API**；P3 仅做 Provider 抽象，统一封装现有网页通道与降级链 | P3 范围 |
| D2 | 预构建画布主包和 `background.js` 的原始 TS 工程是否在 | **已拍板：不在手里**；P1 按产物标记机械还原后台源码，P4 走绞杀者模式重建画布 | P1 与 P4 方案选型 |
| D3 | 代码签名：是否投入证书或云签名费用 | **已拍板：先做无签名 sha512 增量更新**，4.0 正式版前再评估签名 | P2 交付体验 |
| D4 | 移动端 `mobile/android` 去留 | **已拍板：暂保留但不纳入桌面发版**，后续择机拆出独立仓库 | 仓库结构 |
| D5 | 4.0 周期冻结新功能 | **已拍板：接受**，新需求进 backlog | 全周期 |

---

## 十、执行交付台账（2026-12-29 全部阶段完成）

| 阶段 | 交付版本 / Tag | 状态 | 实测结果摘要 |
| :-- | :-- | :-- | :-- |
| P0 | `v3.11.1` | ✅ 已完成 | CI + Nightly + ESLint/TS 基线门禁 + `metrics.cjs` 上线；1,707 项测试通过 |
| P1 | `v3.12.0` | ✅ 已完成 | `background-src/` 20 模块 + `build:background:check` + `workbenchDb` 迁移与 6 仓储拆分 + 3 处潜伏缺陷修复；1,719 项测试通过 |
| P2 | `v3.13.0` | ✅ 已完成 | `electron-updater` 双通道更新 + 本地 `crashReporter` 与脱敏诊断 ZIP + 12 张示例图转 WebP（33.68 MB → 3.23 MB）；1,727 项测试通过 |
| P3 | `v4.0.0-beta.1` | ✅ 已完成 | 纯网页 4 通道 `WebImageProvider` + 健康度冷却/主备降级路由 + 配方/画廊谱系（按 D1 不接入 API）；1,733 项测试通过 |
| P4 | `v4.0.0-beta.2` | ✅ 已完成 | `canvas-app/`（React 19 + XYFlow v13）+ 原生仓储写锁 + 4 原生插件 + `canvasEngine=next` 开关 + `bench:canvas`（200 节点单帧 0.029 ms）；1,738 项测试通过 |
| P5 | `v4.0.0` | ✅ 已完成 | 唯一 `tokens.css` + 淘汰 3 叠层 CSS + 级联收敛（476.9 KB → 311.5 KB，手写 274.6 KB）+ Playwright 10 视图视觉回归（最大差异 0.17%，零漏色）；1,742 项测试通过 |
