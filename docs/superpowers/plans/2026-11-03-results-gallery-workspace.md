# 结果画廊与工作区改版实施计划

> **执行方式：**在本机隔离副本内按任务顺序内联实施；每一项都先补回归检查，再修改实现。候选版交付前执行全量验证和 Windows x64 构建。

**目标：**把结果画廊接入持久项目结果与收藏数据，修复窄条布局，并统一现有工作台入口与外观，同时保留可用的旧界面回退。

**架构：**复用 `#jsb-workbench` 的视图路由和已有任务/素材/精修服务，不移动 React 画布 DOM。新增图库视图组件、独立本机 UI 偏好与末尾加载的主题样式；旧画廊保留作回退。

**技术栈：**Electron 44.7、原生 ES modules、Node `node:test`、现有 IndexedDB 与桌面 bridge；不新增运行时依赖或数据库 schema。

## 全局约束

- 数据基线为 2.3.0-rc.1；只在隔离目录中改动。
- 浏览画廊、筛选、返回和对比不能发起生成任务。
- 收藏必须保存可校验的原图；无法对应的旧 URL 星标保持原样并说明。
- 用户定义的逐块提示词边界不变，继续直接提交。
- 不修改压缩后的 React 核心 bundle；不触碰正式安装和真实资料。

## 文件边界

- `renderer/canvas/workbench/domain/galleryPreferences.mjs`：读取、校验和保存版本化 UI 偏好。
- `renderer/canvas/workbench/ui/galleryPanel.mjs`：图库卡片、选择、详情、大图与对比交互。
- `renderer/canvas/workbench/ui/router.mjs`、`shell.mjs`：注册图库视图并将它放入现有工作台导航。
- `renderer/canvas/workbench/services/studioController.mjs`、`bootstrap.mjs`：复用稳定项目结果、收藏、缩略图和导出服务。
- `renderer/canvas/resultTools.js`：统一画布快捷入口与工作台入口；旧版开关关闭时走原画廊。
- `renderer/canvas/workbench/workbench.css` 与新建 `renderer/canvas/workspace-redesign.css`：整理工作区比例、断点、主题、图库卡片和图片查看器。
- `renderer/canvas/lazyLoader.js`、`index.html`：确保新样式在旧延迟样式之后就位。
- `tests/gallery-preferences.test.cjs`、图库 UI/服务测试和 `scripts/gallery-runtime-smoke.cjs`：覆盖偏好、数据/交互与真实 Electron 布局。
- `README_RELEASE_2.3.0-rc.2.md` 与交付记录：记录变更、验证、回滚和待用户实机验收项。

### Task 1：偏好与回退策略

- 先为默认值、已知字段、损坏 JSON、未知字段和保存失败写 `tests/gallery-preferences.test.cjs`，运行 `node --test tests/gallery-preferences.test.cjs` 确认新增行为失败。
- 在 `galleryPreferences.mjs` 实现只接受 `version: 1` 的偏好：`newGalleryEnabled`、`theme`、`density`、`sidebarCollapsed`、`detailsVisible`。未知字段不回写；坏记录返回默认值。
- 重跑专项测试，验证默认值不清除任何业务数据。

### Task 2：持久数据与缩略图

- 为 `studioController.refresh({view:"gallery"})`、项目范围、收藏筛选和 50 条分页先写服务测试；对 500 条结果验证只读取当前页元数据，不一次性解码全部原图。
- 复用 `collectionService.listProjectResults()`、`listFavorites()`、`favoriteResult()`、`loadOriginal()` 和 `thumbnailService.loadThumbnail()`；图库读取不扫描 DOM 作为数据源。
- 为详情原图、可见卡片缩略图、原图缺失和缩略图失败写测试；仅详情请求原图，卡片缩略图保持延迟加载。
- 通过 `npm test -- --test-name-pattern="gallery|asset|thumbnail"` 和 `node --check` 验证修改模块。

### Task 3：图库视图与交互

- 为路由、空图库、分页、两项选择、详情、关闭恢复和未知/失败资源先写 UI 测试，再实现 `galleryPanel.mjs`。
- 在 `router.mjs` 增加 `gallery`；在 `shell.mjs` 中渲染图库，并在进入详情时按需显示右侧信息面板。
- 卡片以稳定结果 ID 为身份；选择与收藏分开。最多两个选中项可进入并排对比；导出只传所选稳定 metadata 给现有导出计划服务。
- 大图支持适应窗口、100%（按原图 naturalWidth/Height 的 CSS 像素显示）、滚动/拖动平移、上一张/下一张和折叠提示词。仅大图上下文响应方向键；表单聚焦时不抢键。
- 结果用于精修时先通过既有收藏接口校验并保存独立原图，再调用现有精修入口；不创建逐块提示词确认。

### Task 4：导航、旧收藏与旧界面回退

- 为画布入口打开同一图库视图、关闭后保留画布状态、偏好关闭时打开旧画廊和旧 URL 标记保留写回归测试。
- 更新 `resultTools.js` 与 `bootstrap.mjs`：新界面启用时由画布快捷入口打开工作台 `gallery`；关闭时使用原 `openGallery()`。
- 仅在当前 DOM 图片 URL 与稳定项目/结果节点精确匹配，且原图读取成功后，调用 `favoriteResult()`；匹配或保存失败时保留旧 URL 星标并显示未解析数量。
- 工作台关闭保持现有 React root 隐藏/恢复逻辑，不重新载入项目、不变更后台队列。现有任务、素材、备份和精修服务只接新样式与导航。

### Task 5：布局、主题和性能

- 新增 `workspace-redesign.css`，使用 `.hj-*` 类与根版本标记；四角布局检查覆盖 gallery shell、主图框与图片内容，避免超宽/超窄卡片。
- 画廊 4:3 图片框、`object-fit: contain`、标题/尺寸/来源在图下；舒适密度目标列宽 224–300 px。1426×953 下显示 3–4 列；窄窗口折叠导航和详情。
- 新样式列在 `lazyLoader.js` 的 deferred styles 最后；检查并记录最终 `document.styleSheets` 顺序，不用追加全局 `!important` 解决覆盖问题。
- 深色默认、浅色复用布局；偏好加载失败回默认。连续进出 20 次后移除监听器、IntersectionObserver 并释放临时 object URL。

### Task 6：真实浏览器验证与截图

- 扩展 `scripts/gallery-runtime-smoke.cjs`，复用 `smoke-core.cjs` 的隔离临时 userData 与 CDP 连接，不连接正式资料、不运行生图。
- 在 Electron 画布实际加载的最终 CSS 下测量 `window.innerWidth`、主题顺序、图库 panel/grid/card/image 的 bounding rect、gridTemplateColumns、objectFit、naturalWidth/naturalHeight 与裁切边界。
- 覆盖 1426×953、1366×768、1920×1080、窄窗口以及 DPR 1/1.25/1.5；使用 1:1、4:5、16:9、3:1、高竖图样例；断言卡片高宽不成为几十像素条带。
- 记录首次打开、延迟样式完成、二次打开、返回画布、失败缩略图与 20 次开关的检查结果，并输出可查看截图。

### Task 7：候选构建与交付

- 更新 `BUILD_INFO.json` 和版本文件到 `2.3.0-rc.2` 后运行 `npm run sync-version`、`npm run verify-release`。
- 运行全量 `npm test`，再执行隔离 Electron runtime smoke 和 `npm run build`。
- 在交付目录生成源码 ZIP、Windows x64 NSIS 候选包、版本说明、测试日志、源码/安装包 SHA-256、回滚说明、本人验收清单和运行时截图。
- 用 ZIP 目录清单、ASAR 内容、候选 EXE 存在性和校验值复核交付物；明确标记正式安装、真实资料、在线生图和 PS 实机项为待本人验收。
