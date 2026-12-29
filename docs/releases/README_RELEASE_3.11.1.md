# 画境 AI 画布 3.11.1 发布说明

基准版本：`3.11.0`（`main` 分支基准提交 `d695059`）  
本次升级定位：**4.0 升级路线 P0｜工程护栏（纯工程质量与发版基础设施升级）**，不新增业务功能、不修改运行时业务代码、不修改预构建主包与 IndexedDB / 便携备份格式。

## 核心改动

1. **自动化 CI 与夜间构建冒烟**
   - 新增 `.github/workflows/ci.yml`：在 `windows-latest` 上按 `.node-version`（`24.22.2`）固定运行环境，每次推送到 `main` 或提交 PR 时自动执行 `npm ci` → `npm test` → `npm run verify-release` → `npm run lint` → `npm run typecheck` → `npm run metrics`。
   - 新增 `.github/workflows/nightly.yml`：每日定时执行未打包目录构建（`npm run build:dir`）与真实 Electron 核心冒烟（`node smoke-core.cjs dist/win-unpacked`）。

2. **ESLint 扁平配置与存量基线门禁**
   - 新增 `eslint.config.mjs`（覆盖 `src/`、`scripts/`、`tests/`、`renderer/canvas/`，暂排除 P1 待源码化的 `background.js` 与预构建 `assets/`），首阶段聚焦 `no-undef`、`no-unused-vars`、`no-redeclare` 等高信噪比缺陷规则。
   - 新增 `scripts/lint-check.cjs` 与 `.eslint-baseline.json`：锁定存量 78 项问题，任何新增违规立即拦截；存量减少时提示收紧基线。
   - 首次扫描即暴露 2 处既有潜伏 `ReferenceError`（`bootstrap.mjs` 导出配方引用未定义 `documentObject`；`workbenchDb.mjs` 索引读取错误回调遗漏 `abort` 形参），已记录基线并转入 P1/缺陷队列跟进。

3. **TypeScript JS 类型检查门禁（`allowJs + checkJs`）**
   - 新增 `tsconfig.check.json`、`scripts/typecheck.cjs` 与 `.typecheck-baseline.json`，覆盖 `renderer/canvas/workbench/domain/**/*.mjs` 与 `renderer/canvas/workbench/services/**/*.mjs`，不改变运行时。
   - 锁定存量 495 项诊断，要求新增文件保持 0 错误，已有文件只减不增。

4. **工程架构指标度量脚本**
   - 新增 `scripts/metrics.cjs`（`npm run metrics`），可重复采集产物规模、DOM 外挂计数、CSS/图片/安装包体积、数据库与备份契约版本及测试结构，并支持 `--json`、`--write` 与 `--check-against` 回归门禁。

5. **发版纪律与文档同步**
   - 归档 4.0 全量升级方案至 `docs/release-4.0.0/huajing-4.0-upgrade-plan.md`。
   - 新增 `CHANGELOG.md`，确立语义化版本规则、稳定版至少 7 天发布间隔与 `vX.Y.Z` Tag 纪律，并补记 3.4.0 / 3.5.0 历史源码合并说明。
   - 更新 `README.md` 版本入口至 `3.11.1` 并补充开发者门禁命令。

## 新增与改动文件清单

- `.github/workflows/ci.yml`、`.github/workflows/nightly.yml`
- `eslint.config.mjs`、`.eslint-baseline.json`、`scripts/lint-check.cjs`、`tests/lint-check.test.cjs`
- `tsconfig.check.json`、`.typecheck-baseline.json`、`scripts/typecheck.cjs`、`tests/typecheck.test.cjs`
- `scripts/metrics.cjs`、`tests/metrics-script.test.cjs`
- `CHANGELOG.md`、`README.md`、`docs/release-4.0.0/huajing-4.0-upgrade-plan.md`、`docs/releases/README_RELEASE_3.11.1.md`
- `package.json`、`package-lock.json`、`renderer/canvas/manifest.json`、`renderer/canvas/BUILD_INFO.json`

## 验证命令

```bash
npm test
npm run verify-release
npm run lint
npm run typecheck
npm run metrics
```
