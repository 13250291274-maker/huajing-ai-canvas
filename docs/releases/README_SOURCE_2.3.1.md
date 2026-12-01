# 画境 AI 画布 2.3.1 源码

源码包包含程序源码、测试、发布清单、版本说明和升级/回滚说明；不包含 `node_modules/`、构建输出、真实画布资料、登录状态或认证信息。

## 构建环境

- Windows x64
- Node.js 24.22.2
- npm 11.19.1
- Electron 44.10.2
- electron-builder 26.15.3

## 构建稳定版

在源码目录运行：

```powershell
npm ci --no-audit --no-fund
npm test
npm run verify-release
npm run build
```

Windows x64 安装包输出到 `dist/`。不要在有真实资料的安装目录做卸载或恢复试验；先使用独立副本和临时资料。

旧切片入口保持直接提交，自定义提示词按原样发送。候选构建与离线测试不能代替真实资料、在线生图和 Photoshop 的本人验收。
