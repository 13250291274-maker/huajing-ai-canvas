# 画境 AI 画布 2.2.71 源码

这是 Windows 桌面版应用的可构建源码，不是安装程序。源码包包含应用源码、画布资源、自动化测试和 Windows 构建配置；不包含 `node_modules/`、构建产物、个人画布数据库、登录状态或认证资料。

## 构建

在 Windows 上安装 Node.js 后，于解压的项目目录运行：

```powershell
npm ci
npm test
npm run build
```

## 2.2.71 更新与验证

- 复制任务与拖拽克隆会清除旧 `runId`、`lastRunId`、`lastDeliveryId` 和 `runAcceptedAt`，同时保留提示词、比例和参考素材连接。
- 副本身份与拖拽回归测试：3/3 通过；完整自动化测试：575/575 通过。
- Windows x64 NSIS 安装包构建成功，版本号核对通过，安装包未签名。
- 打包版启动烟测因固定 Photoshop 桥接端口 `47831` 冲突而未完成；现有画境仍有活跃任务，故未安装或重启。
