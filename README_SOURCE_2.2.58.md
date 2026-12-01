# 画境 AI 画布 2.2.58 源码

这是 Windows 桌面版应用的可构建源码，不是安装程序。源码包包含应用源码、画布资源、自动化测试和 Windows 构建配置；不包含 `node_modules/`、构建产物、个人画布数据库、登录状态或认证资料。

## 构建与检查

在 Windows 上安装 Node.js 后，于解压的项目目录运行：

```powershell
npm ci
npm test
npm run build
node smoke-core.cjs
```

## 2.2.58 更新

- 提示词库主内容区与短语组合列表支持在有限面板高度内滚动。
- 画布支持 Shift 累加框选，以及选中节点的排列、对齐、堆叠和分布菜单。
- 不改变节点内容、尺寸、连线或未选中节点的位置。
