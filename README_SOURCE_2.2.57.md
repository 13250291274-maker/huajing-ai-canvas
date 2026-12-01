# 画境 AI 画布 2.2.57 源码

这是 Windows 桌面版应用的可构建源码，不是安装程序。源码包包含应用源码、画布资源、自动化测试和 Windows 构建配置；不包含 `node_modules/`、构建产物、个人画布数据库、登录状态或认证资料。

## 构建与检查

在 Windows 上安装 Node.js 后，于解压的项目目录运行：

```powershell
npm ci
npm test
npm run build
node smoke-core.cjs
```

## 主要目录

- `src/`：Electron 主进程、窗口、协议、存储与桌面桥接。
- `renderer/canvas/`：无限画布、节点、任务调度、平台适配、Photoshop 传输和提示词库。
- `build/installer.nsh`：安装器脚本。
- `tests/`：自动化回归测试。

2.2.57 将提示词库首页改为按任务目标查找，增加本地口语同义词搜索，并保留完整词库、短语组合、收藏、最近使用、自定义词条和备份功能。现有提示词内容和个人资料结构不变。
