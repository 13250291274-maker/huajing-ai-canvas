# 画境 AI 画布 4.0.0 正式版发布说明（P0–P5 升级收官）

> 4.0.0 是面向架构可持续性、稳定性与交付体验的里程碑大版本，完整收官升级路线 **P0 → P5** 六个阶段；全周期严格坚守「零数据迁移破坏、零新增画布顶栏按钮、不接入付费 API、便携数据目录 `<exe>/data/` 不变」四条红线。

## 六阶段核心升级成果

| 阶段 | 版本 | 核心交付 |
| :-- | :-- | :-- |
| **P0 工程护栏** | `3.11.1` | GitHub Actions CI + Nightly、`.node-version` 锁定、ESLint & TypeScript `checkJs` 基线门禁、`scripts/metrics.cjs` 架构度量快照 |
| **P1 后台去产物化** | `3.12.0` | `background.js` 还原为 20 个 `background-src/` ESM 模块并剥离 6,200 行内联 Dexie、`build:background:check` 零漂移校验、`workbenchDb.mjs` 拆出版本化迁移注册表与 6 个仓储、修复 3 处潜伏 `ReferenceError` |
| **P2 交付与运维** | `3.13.0` | `electron-updater` 稳定/预览双通道无静默增量更新（安装前强制冷备）、纯本地 `crashReporter` 与脱敏 ZIP 诊断包导出、12 张示例图转 WebP 净省 **30.45 MB（-90.4%）**、安装包语言与文件白名单瘦身 |
| **P3 网页生图容错路由** | `4.0.0-beta.1` | 统一抽象 4 条现有网页生图通道为 `WebImageProvider`（不接入付费 API）、幂等防重入、健康度冷却与主备自动降级路由、配方通道配置、画廊通道谱系筛选与健康度卡片 |
| **P4 新画布内核** | `4.0.0-beta.2` | 独立源码化 `canvas-app/`（React 19 + XYFlow v13 + Dexie v2）、`gpt-node-canvas` v20 Schema、仓储原生写锁（退役 `IDBDatabase.prototype` 补丁）、4 个零 DOM 爬虫原生插件、`canvasEngine=legacy\|next` 绞杀者开关、50/200/500 节点性能基准（200 节点单帧 0.029 ms） |
| **P5 样式与 Token 收敛** | `4.0.0` | 唯一 Design Token 源 `renderer/canvas/tokens.css`（深/浅/霓虹三套统一口径）、淘汰 3 个过时叠层 CSS、级联去重与现代嵌套收敛、Playwright 5 场景 × 深/浅双主题视觉回归（`npm run test:visual`） |

## 3.11.0 → 4.0.0 关键指标实测对比

| 指标项 | 3.11.0 / 3.11.1 基线 | 4.0.0 实测 | 变化 |
| :-- | :-- | :-- | :-- |
| Windows NSIS 安装包体积 | 139.18 MB (`3.11.0`) | **102.61 MB (`4.0.0`)** | **-36.57 MB（-26.3%）** |
| 内置静态图片体积 | 33.68 MB | **3.23 MB** | **-30.45 MB（-90.4%）** |
| CSS 总体积（含旧版预构建 `index-BnKmHxkv.css` 37 KB） | 476.9 KB / 18 文件 | **311.5 KB / 16 文件**（手写 CSS **274.6 KB**） | **-165.4 KB（-34.7%）** |
| Design Token 源 | 8 份样式表各自覆盖 | **唯一 `tokens.css`** | 收敛为 1 份 |
| `background.js` 源码化构建 | 手改 17,679 行产物 | **20 个 `background-src/` ESM 模块 + 漂移校验** | 100% 源码构建 |
| 画布新内核 | 无源码预构建单包 | **`canvas-app/` 源码化 + `canvasEngine=next` 并行切换** | 零 DOM 观察器 / 零原型补丁 |
| 自动化测试资产 | 1,707 项 / 191 文件 | **1,742 项 / 201 文件（0 失败）** | +35 项 / +10 文件 |
| Electron 真机冒烟（源码态 + `dist/win-unpacked` 打包态） | 无 | **双模式 15/15 全部通过，零控制台错误** | 新增真机验证 |
| Playwright 视觉回归（5 场景 × 深/浅） | 无 | **10/10 通过，最大像素差异 0.17%，零漏色** | 新增门禁 |

> **说明**：剩余 37.0 KB 预构建旧版 CSS（`assets/index-BnKmHxkv.css`）与旧版预构建 JS 绑定，待后续 `4.1` 将 `canvasEngine=next` 设为默认并下线 `legacy` 内核后随旧包整体退役，届时总 CSS 将进一步降至 ~200 KB 以下。

## 兼容性保障

- `gpt-node-canvas` 维持 IDB v20（Dexie v2），`huajing-workbench` 维持 v8，便携备份维持 `formatVersion: 4`（向下兼容读取 1–4）。
- 便携运行数据目录维持 `<exe>/data/`，不写入 `%APPDATA%`；NSIS 覆盖安装数据保留机制不变。
