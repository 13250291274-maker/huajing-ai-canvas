# 画境 AI 画布 4.0.0-beta.1 发布说明

基准版本：`3.13.0`（`main` 分支基准提交 `02bc3cd` / 标签 `v3.13.0`）  
本次升级定位：**4.0 升级路线 P3｜网页生图 Provider 抽象、主备降级路由与画廊谱系**（按 D1 已拍板决策：**不接入任何第三方官方 API 与 API Key 链路**；不升 IndexedDB / 便携备份版本号）。

## 核心改动

1. **统一 `ImageProvider` 接口与四条网页通道封装（`background-src/providers/`）**
   - 新增 `providerInterface.js`：确立统一 `ImageProvider` 契约（`capabilities` / `resolveTargetUrl` / `submit` / `poll` / `fetchResult` / `cancel` / `mapFailure`），强制要求 `transport="web"` 且 `requiresApiKey=false`，严禁注册付费 API 通道。
   - 新增 `webProviders.js`：将现有 ChatOpens、ChatOpens 工作版、Gemini 网页、ChatGPT 网页四条网页链路统一封装为 `WebImageProvider`，支持按 `idempotencyKey` 防重入提交，原有 DOM 适配器与回传逻辑零回归。
   - 失败分类统一映射至既有 `failureClassifierPolicy`，并明确故障切换安全边界：`rate_limited` / `usage_limited` / `login_required` / `network_error` / `tab_closed` / `selector_missing` 等允许切至备用通道；`submission_unconfirmed` / `content_policy` / `result_recovery_only` 等严格禁止自动切换以防重复生图。

2. **通道健康度追踪与主备降级路由**
   - 新增 `providerRouter.js`：实时统计四条网页通道的成功/失败次数、平均耗时、连续失败数与冷却期（限流/登录失效即时冷却，到期自动恢复），支持按主备链跳过冷却通道选路及手动解除冷却。
   - 后台调度器与路由新增 `GET_PROVIDER_HEALTH` / `RESET_PROVIDER_HEALTH` 消息，并在工作台「备份与维护」页签新增「网页生图通道健康度」视图卡片（未新增画布顶栏按钮）。
   - `installDataPaths.js` 扩展 `-beta` 预览版本号识别，确保 `4.0.0-beta.1` 自动启用独立 `com.jsb.desktop.studio.rc` 隔离目录，不影响正式版资料。

3. **配方主备通道配置与画廊 `providerId` 谱系筛选**
   - 扩展 `creationRecipe.mjs`：配方 `generation` 新增可选的 `providerId`（首选网页通道）与 `fallbackProviders`（有序备用网页通道列表），自动去重并过滤非法/API 通道名，100% 兼容历史配方。
   - 扩展 `taskFlow.js`、`assetCatalog.mjs`、`workbenchDb.mjs` 与 `gallerySearch.mjs`：结果节点与任务节点自动记录 `providerId` / `providerVariant` / `executionDurationMs`，画廊支持按生图通道下拉筛选与关键词搜索对比不同通道出图质量。

## 验证命令

```bash
npm run build:background:check
npm run verify-release
npm run lint
npm run typecheck
npm test
npm run metrics
```
