# 画境 AI 画布（Huajing AI Canvas）

**4.0.0（最新正式版）**　[4.0 架构全面升级：后台去产物化、增量更新、网页通道容错路由、新画布内核与样式收敛](docs/releases/README_RELEASE_4.0.0.md)　|　[完整更新日志](CHANGELOG.md)　|　[4.0 升级方案](docs/release-4.0.0/huajing-4.0-upgrade-plan.md)

**4.0.0-beta.2**　[4.0 路线 P4 画布内核绞杀者源码化重建、原生写锁与性能基准](docs/releases/README_RELEASE_4.0.0-beta.2.md)

**4.0.0-beta.1**　[4.0 路线 P3 网页生图 Provider 抽象、主备降级路由与画廊谱系](docs/releases/README_RELEASE_4.0.0-beta.1.md)

**3.13.0（最新稳定版）**　[4.0 路线 P2 交付与运维：应用内增量更新、本地诊断包与资源瘦身](docs/releases/README_RELEASE_3.13.0.md)

**3.12.0**　[4.0 路线 P1 后台去产物化、数据库模块化与漂移门禁](docs/releases/README_RELEASE_3.12.0.md)

**3.11.1**　[4.0 路线 P0 工程护栏：CI、静态检查、类型门禁与指标度量](docs/releases/README_RELEASE_3.11.1.md)

**3.11.0**　[大画布自适应降载、离屏节点减负与本地缓存占用统计](docs/releases/README_RELEASE_3.11.0.md)

**3.10.0**　[批量变量矩阵裂变、ZIP 交付弹窗与清单 CSV](docs/releases/README_RELEASE_3.10.0.md)

**3.8.0 / 3.7.0**　[选图清单生命周期与拖拽审片](docs/releases/README_RELEASE_3.8.0.md)　|　[画廊极速审片快捷键与多步撤销](docs/releases/README_RELEASE_3.7.0.md)

**3.6.0 源码版**　[智能网格、对齐吸附和大画布预览](docs/releases/README_RELEASE_3.6.0.md)

**3.5.0 源码版**　[客户选片、A4 选片册与按编号回选](docs/releases/README_RELEASE_3.5.0.md)

**3.4.0 源码版**　[本机选图清单、跨页全选与恢复校验](docs/releases/README_RELEASE_3.4.0.md)

在 Windows 10/11 x64 上安装 Node.js 24，解压到新目录，双击 `Start-Huajing.cmd`。首次启动会联网安装依赖。打开画布后进入「结果画廊」，通过「本机清单」保存选图顺序，点「客户选片」制作 PDF 或录入回选编号。

**3.3.0 源码版**　[跨页搜索、批次筛选与已选清单排序](docs/releases/README_RELEASE_3.3.0.md)

**3.2.0 源码版**　[批量选图、顺序编号、ZIP 与导出明细](docs/releases/README_RELEASE_3.2.0.md)

**3.1.0 源码版**　[画廊滑杆对比、联动平移与选图导出](docs/releases/README_RELEASE_3.1.0.md)

**3.0.2 测试版**　[ChatOpens 参考图上传修复与安装说明](docs/releases/README_RELEASE_3.0.2.md)

**3.0.1 测试版**　[安装、更新说明与验证范围](docs/releases/README_RELEASE_3.0.1.md)

**3.0.0 正式版**　[试用步骤、版本范围和构建说明](docs/releases/README_RELEASE_3.0.0-rc.1.md)

本分支新增「AI 助手」，支持本地拆镜头、确认后生成、核对商品和多尺寸交付。请用独立目录试用并提前备份，下面的 Releases 链接仍指向公开版本。

**本地开发版**　[Gemini 修复、Chrome / Edge 官网联动、验证与回退](Huajing-Gemini-Guide.md)

**面向电商/品牌设计师的 AI 生图 + 精修桌面画布**

画境 AI 画布是一款专为 Windows 桌面端打造的视觉创作工具，将「自由排版思考的无限画布」「AI 生图与局部切片精修」「结果对比筛选」和「Photoshop 双向传图」整合在同一套流畅的工作台里，帮你更高效地完成电商主图、详情页视觉和品牌物料设计。

---

## 核心功能

- **无限画布与在线生图**
  在可自由缩放、拖拽的无限画布中组织参考图与生成结果，支持接入在线生图服务并直接把画面留在画布里继续创作。
- **智能网格与对齐吸附**
  选中至少两个节点，右键选择「智能网格」或按 `Ctrl+Shift+L`。预览列数、间距、顺序和避让结果后再应用。通过 `Ctrl+Shift+.` 切换拖动吸附，按住 `Ctrl` 临时自由拖动。
- **逐块切片 AI 精修与合成**
  遇到细节不够理想或分辨率要求更高的画面时，可以对局部区域切片送入 AI 精修，再自然合成回原图。
- **持久化结果画廊**
  所有生成与精修结果自动保存，支持分页浏览、跨页关键词搜索、按批次/生成比例/日期组合筛选、网格/列表切换、双图并排与滑杆对比、100% 联动平移、星标收藏、本页全选与反选、跨页全选、按画布保存及恢复选图清单、已选清单排序、顺序编号、ZIP 分卷和导出清单预览，以及一键将任意结果重新作为精修原图使用。
- **客户选片**
  从已保存的本机清单制作带册号和连续编号的 A4 PDF，每页最多 6 张或 12 张。收到回复后核对册号，按编号顺序另存新清单，再预览导出原图。
- **高清看图详情**
  点击大图即可进入专注看图模式，支持「适应窗口 / 100% 原图比例」切换、鼠标拖拽平移、前后翻阅，以及按需展开或折叠对应的提示词信息。
- **Photoshop 双向传图桥接**
  内置与 Photoshop 配套的双向传图插件能力，可直接把选区或图层送到画境处理，再把结果传回 Photoshop，省去反复导出再导入的繁琐步骤。
- **深浅主题与界面密度设置**
  支持工作台深色/浅色主题切换及紧凑/舒适密度调整，适配不同屏幕尺寸和长时间修图习惯。
- **便携备份与恢复**
  支持将当前项目与工作台资料打包为便携备份文件，重装软件或切换电脑时可一键恢复；升级或卸载安装时亦会保留本地数据。
- **素材复用与防误触提交**
  常用参考素材可在画布与任务间直接复用；内置任务防重复提交保护，避免连点造成重复生成与额度浪费。
- **创作配方（Recipe）与变量模板**
  将模型、提示词模板、尺寸、参考图强度、切片精修及合成参数存为可复用配方，支持 `{{产品名}}` / `{{卖点}}` / `{{背景}}` 变量替换与分类导入导出；无变量提示词仍保持原样发送。
- **批量队列与断点续跑**
  支持一次拖入多张原图或导入画布分组套用配方批量生成，支持失败单项重试、暂停/继续、状态区分取消与崩溃后不重复提交的恢复，并在画廊按批次名称筛选查看。
- **一键尺寸裂变与安全区保护**
  一键将结果图裂变为 `1:1` 主图、`3:4` 竖版、`16:9` 横版或自定义尺寸，支持显式选择 AI 扩图补齐或智能留白延展，配合主体安全区框防止裁切主体，并保留父原图谱系。
- **文字层排版与原尺寸合成**
  画布新增独立可编辑文字层（系统字体/字号/颜色/对齐/描边/阴影，支持拖拽与缩放），文字永不拼入 AI 提示词也不回喂 AI；按底图原始分辨率合成导出，换文案可保留旧版并清晰展示同源关系。
- **品牌风格锁定（轻量版）**
  本地从参考图提取 5–8 色主色板 HEX 值，配方可显式勾选色板约束并在预览完整提示词后附带发送；结果详情页展示生成色板供人工比对（无则返回无）。

---

## 界面预览

> 当前为图片 / 动图占位位置，后续可替换为实际录屏或截图（建议放到 `docs/assets/` 目录后更新下方链接）。

| 工作区场景 | 预览占位 |
| :--- | :--- |
| **无限画布与生图工作台** | `![主画布工作区预览](docs/assets/preview-canvas.png)` *(待补充截图，建议 1600×900)* |
| **逐块切片 AI 精修前后对比** | `![切片精修对比](docs/assets/preview-slice-refine.gif)` *(待补充 GIF 动图)* |
| **结果画廊筛选与双图对比** | `![结果画廊与双图对比](docs/assets/preview-gallery-compare.png)` *(待补充截图)* |
| **Photoshop 双向传图联动** | `![Photoshop 双向传图](docs/assets/preview-ps-bridge.gif)` *(待补充 GIF 动图)* |

---

## 下载与安装

### 最新安装包

- **最新版本下载页**：[GitHub Releases（Latest）](https://github.com/13250291274-maker/huajing-ai-canvas/releases/latest)
- 公开安装包的版本以下载页为准；本地源码版可按下方开发者指南直接运行与打包。

### 系统要求

- **操作系统**：Windows 10 / Windows 11（64 位 / x64）

### 关于安装包未签名的提示说明

本软件个人独立发布的安装包暂未购买商业代码签名证书，因此首次下载运行 `.exe` 安装包时，Windows 可能会弹出「**Windows 已保护你的电脑**」（Microsoft Defender SmartScreen）拦截提示：

1. 在提示弹窗中点击 **「更多信息」**；
2. 再点击下方出现的 **「仍要运行」**，即可正常打开安装向导。

> 安装、覆盖升级或卸载过程中会保留你本地已有的项目与设置数据；建议重要项目同时定期使用内置「便携备份」功能另存一份。

---

## 历史版本与更新日志

所有历史版本的发布说明、测试记录与升级方案均已归档至 `docs/` 目录，完整时间线见 [CHANGELOG.md](CHANGELOG.md)：

- **4.0 升级方案**：[3.11.0 → 4.0 升级方案](docs/release-4.0.0/huajing-4.0-upgrade-plan.md)
- **v4.0.0-beta.1**：[v4.0.0-beta.1 更新说明](docs/releases/README_RELEASE_4.0.0-beta.1.md)
- **v3.13.0**：[v3.13.0 更新说明](docs/releases/README_RELEASE_3.13.0.md)
- **v3.12.0**：[v3.12.0 更新说明](docs/releases/README_RELEASE_3.12.0.md)
- **v3.11.1**：[v3.11.1 更新说明](docs/releases/README_RELEASE_3.11.1.md)
- **v3.11.0**：[v3.11.0 更新说明](docs/releases/README_RELEASE_3.11.0.md)
- **v3.10.0**：[v3.10.0 更新说明](docs/releases/README_RELEASE_3.10.0.md)
- **v2.6.1**：[v2.6.1 更新说明](docs/releases/README_RELEASE_2.6.1.md)
- **v2.6.0**：[v2.6.0 更新说明](docs/releases/README_RELEASE_2.6.0.md)
- **v2.5.0**：[全量升级方案](docs/release-2.5.0/huajing-2.5.0-全量升级方案.md)
- **v2.4.5**：[v2.4.5 更新说明](docs/release-2.4.5/README_RELEASE_2.4.5.md)
- **v2.4.4**：[v2.4.4 更新说明](docs/release-2.4.4/README_RELEASE_2.4.4.md)
- **v2.4.3**：[v2.4.3 更新说明](docs/release-2.4.3/README_RELEASE_2.4.3.md)
- **v2.4.0**：[v2.4.0 更新说明](docs/release-2.4.0/README_RELEASE_2.4.0.md)
- **早期版本（v2.2.x – v2.3.x）**：[docs/releases/](docs/releases/)

---

## 本地开发与验证（开发者参考）

> 运行全量测试需要安装完整依赖（含 `devDependencies`，例如 `electron-builder` 的打包模板）。

```bash
npm ci
npm run build:background:check
npm test
npm run verify-release
npm run lint
npm run typecheck
npm run metrics
```
