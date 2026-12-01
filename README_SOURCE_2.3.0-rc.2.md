# 画境 AI 画布 2.3.0-rc.2 源码

此 ZIP 包含可构建源码、自动化测试、画廊浏览器检查脚本和版本说明；不包含 `node_modules/`、`dist/`、真实画布数据库、登录状态或认证资料。

在 Windows PowerShell 中：

```powershell
npm ci
npm test
npm run build
```

候选安装程序生成在 `dist/`。本候选使用 Electron 44.7.0 和 electron-builder 26.15.3。运行 `node scripts/gallery-layout-smoke.cjs <输出目录>` 可在临时 Edge 配置中复查画廊布局；检查只读取仓库源码和本地样例图片。

旧画布入口继续直接提交精修任务，自定义提示词按原样发送。在线生图、Photoshop 传图、正式安装和真实资料迁移仍需本人验收。
