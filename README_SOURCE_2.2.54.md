# 画境 AI 画布 2.2.54 源码

这是 Windows 桌面版应用的可构建源码，不是安装程序。源码包包含应用源码、画布资源、自动化测试和 Windows 构建配置；不包含 `node_modules/`、历史构建产物、个人画布数据库、登录状态或认证资料。

## 构建与检查

在 Windows 上安装 Node.js 后，于解压的项目目录运行：

```powershell
npm ci
npm test
npm run build
node smoke-core.cjs dist\win-unpacked
```

## 主要目录

- `src/`：Electron 主进程、窗口、协议、存储与桌面桥接。
- `renderer/canvas/`：无限画布、节点、任务调度、平台适配、Photoshop 传输和提示词库。
- `build/installer.nsh`：安装器脚本。
- `tests/`：自动化回归测试。

2.2.54 限制主进程网络响应的读取量、修复资料迁移中断后的部分写入清理、收紧 ChatOpens 要图任务的超时结果判断，并让 Photoshop 传图确认只匹配新建的图片节点。提示词、参考图上传、发送动作和平台路由保持原样。冒烟检查使用临时用户目录和 Electron 自动分配的调试端口。
