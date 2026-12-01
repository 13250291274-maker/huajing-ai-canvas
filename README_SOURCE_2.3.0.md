# 画境 AI 画布 2.3.0 源码

此 ZIP 包含可构建源码、测试、画廊浏览器检查脚本和版本说明。不含 `node_modules/`、`dist/`、真实画布数据库、登录状态或认证资料。

在 Windows PowerShell 中运行：

```powershell
npm ci
npm test
npm run build
```

安装程序生成在 `dist/`。如需复查结果画廊，可在 Windows 上运行 `node scripts/gallery-layout-smoke.cjs <输出目录>`；脚本使用临时 Edge 配置和本地合成图片，不连接画境桌面程序或用户账号。

旧切片入口保持直接提交，自定义提示词按原样发送。候选构建和离线测试不代替真实资料、在线生图与 Photoshop 的本人验收。
