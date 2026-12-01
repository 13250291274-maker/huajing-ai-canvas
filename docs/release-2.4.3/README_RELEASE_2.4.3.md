# 画境 AI 画布 2.4.3 正式版发布说明

发布日期：2026 年 11 月 27 日

## 核心稳定性改进

1. **ChatOpens 登录与选节点交互等待（最长 5 分钟）**
   - 首次打开网页跳转到登录页、首页提示未登录/人机验证或停留在 `/Web/List.html` 选节点页时，不再直接秒判失败，任务卡会提示等待人工操作并在登录后自动单次继续发送；超时安全转入 `manual_action`，绝不自动重发。
   - 仍严格拦截无关 `/c/...` 对话页以及 `page_error` / `usage_limited`。
2. **新对话临时 URL 跳变同步与自愈恢复**
   - 修复 ChatOpens 新建对话从 `/c/local-chatgpt%3A...` 升级为 `/c/<正式UUID>` 后监听与自愈必报 `conversation_unavailable` 的问题。
   - 新增重挂载宽限、`TASK_MONITOR_URL_UPDATED` 后台同步及 `resumeTaskMonitor` / `recoverSubmissionUnconfirmedResult` 对升级地址的安全恢复。
3. **`files.openai.com` 生成图白名单与识别**
   - 为 `chatopens` 与 `chatgpt` 放行 `https://files.openai.com/content...`（维持严格 HTTPS、无端口、无凭据限制）。
4. **发送确认时限调整**
   - ChatOpens 提交确认等待上限由 6 秒提高至 15 秒（维持禁用回车重发防双发）。
5. **独立失败诊断留痕**
   - 新增独立 `jsbFailureDiagLog`（保留最近 50 条脱敏结构化失败记录），不被普通成功日志冲刷，并随 `GET_DIAGNOSTICS` 导出。

## 兼容性与验证状态

- 核心画布库保持 **v20**、工作台库保持 **v6**、便携备份格式保持 **v2**（兼容读取 v1）。
- 旧逐块精修入口保持直接提交，自定义提示词原文发送，不恢复逐块提示词预审。
- `2.4.3-rc.1` 已由用户本人在独立候选环境实机验证通过并卸载清理；`2.4.3` 正式版切号后已完成 `verify-release`（190 个画布文件）与全量 `npm test`（1,465 / 1,465 通过）。
- 安装包未做 Windows Authenticode 代码签名；正式覆盖安装与原有真实资料迁移需由用户退出旧版并备份 `data` 后手动完成。
