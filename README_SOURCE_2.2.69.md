# 画境 AI 画布 2.2.69 源码

这是 Windows 桌面版应用的可构建源码，不是安装程序。源码包包含应用源码、画布资源、自动化测试和 Windows 构建配置；不包含 `node_modules/`、构建产物、个人画布数据库、登录状态或认证资料。

## 构建

在 Windows 上安装 Node.js 后，于解压的项目目录运行：

```powershell
npm ci
npm test
npm run build
```

## 2.2.69 更新与验证

- 修复 MCP `huajing_wait` 对处于 `generating` 或 `sending` 状态的任务立即返回的问题；这两种状态现在会继续轮询，最多等待请求的时长（默认 30 秒）。
- 增加回归测试覆盖 `generating` 和 `sending` 两种状态。
- 定向测试 24/24 通过；完整自动化测试 572/572 通过。
- Windows x64 NSIS 安装包已构建并核对包内版本及修复代码；安装包未签名。
- 未安装或重启画境。当前仍有生成任务运行，真实 MCP 等待与 WorkBuddy 生图验收待空闲后进行。
