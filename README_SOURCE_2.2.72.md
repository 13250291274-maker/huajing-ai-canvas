# 画境 AI 画布 2.2.72 源码

这是 Windows 桌面版应用的可构建源码，不是安装程序。源码包不包含 `node_modules/`、构建产物、个人画布数据库、登录状态或认证资料。

## 构建

```powershell
npm ci
npm test
npm run build
```

## 本版 MCP 能力

`huajing_create_detail_project` 通过本机受限 MCP 桥接创建新项目和 1–12 个 idle、未连接任务节点。输入仅含项目名称、注册站点和每个任务的名称、提示词及比例。它不会触发生成。Codex 和 WorkBuddy 使用同一个 MCP server 脚本；各客户端需要各自注册该 server。

当前创建接口不能修改已有项目、添加素材，也不能返回原图文件。默认由用户手动点击画境“运行”。

## 验证记录

- 目标 MCP 回归：60/60 通过。
- 完整自动化测试：584/584 通过。
- 实际升级验收和创建验收以 `README_RELEASE_2.2.72.md` 的最终记录为准。
