# 画境 AI 画布 3.13.0 发布说明

基准版本：`3.12.0`（`main` 分支基准提交 `08b3061` / 标签 `v3.12.0`）  
本次升级定位：**4.0 升级路线 P2｜交付与运维（自动更新、本地诊断包与安装包瘦身）**，不改动 IndexedDB / 便携备份版本号、不新增画布顶栏按钮、不接入第三方 API。

## 核心改动

1. **应用内增量更新（稳定版 / 预览版双通道，无静默、安装前强制冷备）**
   - 接入 `electron-updater@6.8.11`，新增主进程服务 `src/platform/autoUpdaterService.js`，发布源指向 GitHub Releases（`latest.yml` + `.blockmap`）。
   - 支持 `stable`（稳定版）与 `preview`（预览版）双通道切换与持久化（写入便携 `data/profile/updater-config.json`），预览安装包继续沿用独立 `com.jsb.desktop.studio.rc` 数据隔离。
   - 严格禁用静默下载与静默安装（`autoDownload=false`、`autoInstallOnAppQuit=false`）；按 D3 决策在 4.0 正式版前采用无签名 sha512 校验模式，且升级前强制执行一次自动冷备或便携备份确认，并以非静默 NSIS 模式启动安装向导以完整触发 `build/installer.nsh` 的 `data/` 原子保留逻辑。

2. **本地诊断包导出与本地崩溃转储落盘**
   - 新增 `src/platform/diagnosticBundleSink.js`：主进程启动时配置 Electron `crashReporter`（`uploadToServer: false`，仅本地写入便携 `<temp>/crashes` 目录）。
   - 提供纯 Node 零外部依赖的标准 ZIP 诊断包导出，汇集后台常规诊断、回传追踪、失败诊断、队列快照、版本/系统环境与崩溃转储文件清单，导出前自动剥离 Cookie、Token、密钥与图片 Base64/DataURL，默认仅落盘到本地选定路径、绝不自动上传。
   - 在工作台「备份与维护」页签新增「应用更新」与「本地诊断包」两张卡片，未新增任何画布顶栏按钮。

3. **安装包与内置静态资源瘦身**
   - 将 `renderer/canvas/assets/image-controls/` 下 12 张 2–4 MB PNG 示例/精灵图无损对齐地转换为高画质 WebP（最长边 1440px，质量 84），内置图片总体积由 **33.68 MB 降至 3.24 MB（净省 30.44 MB，降幅 90.4%）**，远优于 4.0 ≤ 6 MB 的目标，并为图片控制面板补齐 `loading="lazy"` 与 `decoding="async"`。
   - 收紧 `electron-builder.yml` 与 `electron-builder.preview.yml`：`electronLanguages` 仅保留 `zh-CN` / `en-US`（裁剪 50+ 个多余 Chromium 语言包），排除 `.md` / `.tmp` / `.bak` 非运行时文件，并补齐 GitHub Releases `publish` 配置。

## 验证命令

```bash
npm run build:background:check
npm run verify-release
npm run lint
npm run typecheck
npm test
npm run metrics
```
