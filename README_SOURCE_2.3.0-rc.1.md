# 画境 AI 画布 2.3.0-rc.1 源码

此 ZIP 是可构建源码，不是安装程序。包含应用、工作台、测试、锁文件和版本说明；不包含 `node_modules/`、`dist/`、个人画布数据库、登录状态或认证资料。

## 构建

在 Windows PowerShell 中运行：

```powershell
npm ci
npm test
npm run build
```

构建结果在 `dist/`。本候选使用 Electron 44.7.0 和 electron-builder 26.15.3。

## 提示词与验收边界

旧切片入口保持直接提交，自定义提示词不做逐块预审。候选包与测试通过不等于真实账号在线生图、Photoshop 传图或真实资料迁移已经验收；这些步骤见 `03-本人验收清单.md`。
