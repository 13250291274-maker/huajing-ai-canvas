# 历史审查记录：杰视帮 GPT 压榨器桌面版 2.2.27

> 历史存档：以下审查、验证数字和构建说明只适用于当时的 2.2.27 源码，不代表当前 2.2.54 版本。当前源码说明请查看 `README_SOURCE_2.2.54.md`，当前版本变更请查看 `README_RELEASE_2.2.54.md`。

这是基于原始 2.2.17 源码、结合经核对的 2.2.18 改动后形成的审查升级版。原始 ZIP 与同事 ZIP 均未修改。该次审查的详细记录未包含在本源码包中。

源码包不包含 `node_modules/`、`dist/`、个人画布数据库、登录状态或认证资料。

## 构建与验证

```powershell
npm ci
node --test --test-concurrency=1 tests/*.cjs
node smoke-core.cjs
npm run build
node smoke-core.cjs dist\win-unpacked
```

该次审查记录的测试数字、安装包名称和功能说明仅是当时的历史记录。资料迁移说明应以当前 `README_SOURCE_2.2.54.md` 和 `README_RELEASE_2.2.54.md` 为准。

## 架构

| 路径 | 职责 |
| --- | --- |
| `src/main.js` | Electron 主进程、窗口、自定义协议、IPC、安全策略、下载与抓图代理 |
| `src/platform/` | storage、alarms、tabs、notifications 等桌面平台能力适配 |
| `src/preload-*.js` | 经 `contextBridge` 暴露最小 IPC 桥接，隔离页面与 Node.js |
| `renderer/canvas/index.html` | React 画布及脚本入口 |
| `renderer/canvas/background.js` | 后台任务调度、并发、重试、超时、限流及结果持久化 |
| `renderer/canvas/contentScript.js` | ChatOpens 页面交互、任务发送、状态与结果回传 |
| `renderer/canvas/*Policy.js` | 可单测的纯策略模块；通用工具集中在 `policyUtils.js` |
| `tests/` | Node.js 自动化回归测试 |

## 本版本合并要点

- 修复通知堆栈在淘汰淡出节点时可能触发的同步死循环。
- DOM 观察器扩展属性范围并重挂时，保留积压记录并执行全量补扫。
- preload 丢弃缺少有效 requestId 的异常消息，避免 IPC 回调中抛错。
- 构建前同步版本并重建 `BUILD_INFO.files`；文件排序不依赖机器语言区域。
- 保留并验证原版升级中的队列调度、存储原子性、闹钟并发、资源生命周期、下载约束、权限来源校验与启动清理等改动。
- 安装目录资料与旧资料不一致时保留两边，并使用安装目录资料继续启动。
- 切片精修按格收集唯一结果；同格有多个 AI 结果时暂停等待人工选择，整批取消后不继续合成。
- 结果画廊以完整图片缩略图为主，点击后再单独浏览大图，并修正缩略图与大图视图的隐藏状态。
- 切片 AI 精修固定切片构图并禁止挪动或重排元素；创建批次时先原子保存实际提示词，再启动任务。
- 所有内置精修模板和自定义模板都只引用当前切片图片，不附带整张原图；内置目标更简短，自定义提示词按原文发送。

