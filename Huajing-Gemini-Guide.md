# 画境 2.6.1 · Gemini 修改版使用与验收

这是一个可审查的 Windows 桌面源码包。基于 [原仓库](https://github.com/13250291274-maker/huajing-ai-canvas) 的 [c788549](https://github.com/13250291274-maker/huajing-ai-canvas/commit/c7885499639fd28d18ce88ecfb324cdf2c26be11) 快照。没有推送到 GitHub，没有升级版本，没有发布或安装 Windows 应用。

**只想先试修复时，下载完整源码 ZIP 就够了。** ZIP 已合入两个阶段的改动，单独的 patch 只给有现成 Git 工作区的人使用。不要再叠加旧版 GeminiKit 或交接包，也不要把整个压缩包覆盖到已有开发目录。

## 1　先试你的五张角色图

1. 在原版画境中备份工作台或导出测试项目，关闭原程序。把 ZIP 解压到新的稳定目录。后面加载的浏览器扩展会引用这个位置。
2. 安装 Windows x64 Node.js。项目指定 Node 24.22.2 和 npm 11.19.1。在能看到 package.json 的目录打开 PowerShell，依次执行下面两行。首次运行需联网下载依赖和 Electron。

   ~~~powershell
   npm.cmd ci
   .\node_modules\.bin\electron.cmd .
   ~~~

3. 先用测试项目。任务卡选 **Gemini → 结果 → 对话**。新建一条会话，连接五张参考图，只写一次「这5个角色帮我想大概的故事，用于AI生成视频，50字以内」。点击运行。内置模式会尝试自动发送。没有选择「对话」时，「自动」仍可能根据参考图判断为生图。
4. 查看原会话。应当看到一条提问、正文一份和五张附件。收到正常文字后，任务右边应新增一个文字结果。若显示“需要人工处理”，先核对原会话是否已经有消息。不要连点运行。
5. 想直接使用自己 Chrome 或 Edge 的登录态，按第 3 节配置 **Gemini 官网联动**。没有安装浏览器扩展也可以正常启动画境并使用内置模式。

开发启动使用的本地资料目录可能与原安装版不同。若看不到旧项目，先确认是否使用了不同目录，切勿清空或覆盖原资料。在测试副本中验证导入。

## 2　如何判断为什么拒答

截图能确定一次用户提问中出现了两份相同文字，且同一会话里的简单问候也收到模板答复。截图无法证明 Google 限制了 Electron。原代码有两处可导致重复的路径，一处会拼接连线与任务正文，另一处在浏览器已触发输入事件后仍可能补发合成事件。旧规则也可能把带参考图的故事请求当作生图任务，从而让画布迟迟不接收文字。以上问题与模型实际回答的内容应分别验证。

同一账号、同一网络和同一模型下，各开一个新对话，先输入「请只回答数字，2 加 3 等于几」，再测试五图故事。不要在已有拒答记录的会话里做首轮对照。

| 观察结果 | 需要继续检查的地方 |
| --- | --- |
| Chrome 或 Edge 正常，文件菜单中的「Gemini 对照窗口（无画境脚本）」也正常，画布运行异常 | 对照最终正文、参考图数量、页面脚本及发送时机 |
| 官网正常，无脚本对照窗口也异常 | 检查 Electron 会话和站点兼容性。优先试官网联动。若对照窗口跳转登录，对照无效 |
| 三处都异常 | 检查账号、模型、网络、站点提示和会话，换全新会话重测。请勿反复提交 |
| 官网有正常文字，画布没有节点 | 检查结果模式、当前轮次和回执。官网联动需要在扩展里主动回传 |

对照窗口复用内置 Gemini 分区，不加载画境站点脚本，不负责登录。顶部「Gemini 官网 ↗」只打开系统浏览器。「复制去官网 ↗」只复制任务卡文字，连线文字和附件需手工补充。这两个入口都不会自动回传。

## 3　启用 Chrome 或 Edge 官网联动

本模式使用用户自己的浏览器和官网会话。画境只准备草稿、接收用户确认的结果，发送按钮始终由用户点击。无需 API Key 或浏览器调试端口。

### 第一次安装

1. 关闭画境和旧的联动小窗。可先在源码根目录执行以下命令做独立自检。它在临时目录编译宿主，使用一次性测试密钥验证命名管道和两条消息，然后清理，不写注册表。

   ~~~powershell
   node .\scripts\test-gemini-host.cjs
   ~~~

2. 在 Chrome 地址栏打开 chrome://extensions 或在 Edge 打开 edge://extensions。打开开发人员模式，选择「加载已解压的扩展程序」，定位到 **integrations\gemini-browser\extension** 文件夹。固定扩展图标，复制该浏览器实际显示的 32 位扩展 ID。
3. 在源码根目录打开 **Windows PowerShell 5.1**，只运行所选浏览器对应的一行。按提示粘贴扩展 ID 并回车。若两个浏览器都要用，分别注册各自的 ID。使用当前 Windows 用户，无需管理员权限。若受组织策略限制，请遵守设备管理要求。

   ~~~powershell
   .\integrations\gemini-browser\Install.ps1 -Browser Chrome
   ~~~

   ~~~powershell
   .\integrations\gemini-browser\Install.ps1 -Browser Edge
   ~~~

4. 脚本将 Host.cs 编译为本机 EXE，在 %LOCALAPPDATA%\HuajingGemini 下生成配对密钥、来源清单和对应浏览器的 JSON 文件，写入当前用户的 NativeMessagingHosts 注册项。没有 Google 登录数据。更换扩展目录或 ID 后需重新注册。
5. 重新启动修改版画境。在 Chrome 或 Edge 正常打开 [Gemini 官网](https://gemini.google.com/app)，自行登录。不要把密码、验证码或 Cookie 提交给画境。

### 每次使用

1. 在任务卡选 **Gemini 官网联动**。用「对话」收故事等文字，用「生图」收图片。默认对话。运行后，先核对预览里的编号、会话目标、完整正文和每张参考图，再点「确认准备」。
2. 在对应浏览器打开目标对话页面。首次任务选择空白新对话，续聊打开原会话。预览链接由系统默认浏览器打开，若它不是安装扩展的浏览器，请自行在对应浏览器打开同一目标。保持该标签页在原浏览器窗口中处于选中状态。
3. 点击画境扩展，在独立小窗按画布编号选择任务，点「确认标签与任务」。多个任务请分别用不同的标签页和会话。一个任务同一时间只接受一个有效绑定。
4. 核对缩略图，点「填入官网」。扩展逐张填入并核对数量。若网站不接受粘贴、数目不齐或上传状态无法确认，先检查网页。可以「复制文字」或点击缩略图保存缺少的附件，再手动补齐。**不要重复粘贴或发送不完整的草稿。**
5. 在官网检查实际文字和附件，亲自点击发送。等回答结束，点扩展的「读取本轮提问与回复」。若编辑过文字或网页无法提供附件数，需人工核对。若未识别出本轮新回复，应先检查网页，勿再次发送。
6. **对话**可先在网页选中本轮回复的一段文字，再点读取。默认读取本轮正文。**生图**需从本轮回复下载原图，在小窗选择一个或多个文件并核对缩略图。扩展不会自动抓取受登录保护的图片。不要选择旧图、头像或预览截图。
7. 勾选确认，点「确认并回传画境」。以「画境已确认保存」及画布实际节点为准。要追问，可在原任务修改文字再运行，或使用画境的续对话任务并明确选择「Gemini 官网联动」。检查预览应为原会话。完成一轮回传后再发下一轮。

### 中断和恢复

| 情况 | 处理方法 |
| --- | --- |
| 扩展提示断开 | 核对桌面程序、任务已确认、浏览器 ID 和宿主注册。管道在首次准备任务时才启动。连接恢复后只重试读取或回传 |
| 刷新或关闭联动小窗 | 在同一浏览器会话回到原账号和原对话，重新点扩展并按原编号关联。网页刷新后需重新确认。旧凭据随重新关联失效 |
| 回传超时 | 先看画布。未确认时可在小窗补交相同内容。若已进入保存，不能换另一份结果覆盖本轮。不要点画布重新运行 |
| 会话、账号或轮次变化 | 联动会在检查不一致时暂停。切回原会话。长历史导致页面只加载了部分轮次、登录状态变化或网站结构改变时，可能需要手工导入结果 |
| 取消或彻底重启 | 可在画境取消任务，或在小窗点「取消联动」。官网已发送内容不受影响。完全退出画境会撤销内存凭据，重启整个浏览器也会失去扩展会话。此时请从原网页手动保存，不要重新提交生成请求 |
| 需切回手动 | 取消联动，直接在原网页复制结果或下载原图导入画布。没有后台自动发送、换号或付费 API 降级 |

### 范围与限制

- 支持 Windows 普通任务卡。官网联动不用于批量比例变体或无人确认的代理任务。原站点任务、ChatGPT、Gemini 镜像和 ChatOpens 的默认路由保留。
- 每次最多 10 张，单张 16 MiB，单向合计 48 MiB。接受 PNG、JPEG、WebP、GIF。任务正文上限 64 KiB，回传文字上限 256 KiB。分块按 384 KiB 原始字节处理，使用 SHA-256 校验。联动任务最长 90 分钟，同时最多 12 个，仍受画境自身并发限制。
- 官方网页结构及服务行为会变化。扩展核对活动标签、文档、会话路径、当前提问和可见账号标志的本地摘要。页面未显示账号标志时，无法单靠摘要验证用户身份，必须人工确认。不会读取登录凭据、远程调用 Google 私有接口或伪装浏览器。
- 浏览器接收方和本机管道只在用户授权的本地环境中使用。扩展与宿主是随源码提供的独立组件。单独构建桌面安装程序不会自动安装二者。

## 4　给开发者的修改清单

| 文件 | 改动 |
| --- | --- |
| renderer/canvas/background.js | 组装、去重、对话与生图区分、禁止不确定的补发、官网联动独立分流、队列和持久化回执 |
| renderer/canvas/contentScript.js | 原版站点选择器、草稿保护、逐张附件核对、输入回读、用户气泡确认、稳定拒答转人工处理 |
| renderer/canvas/canvasHooks.js、platformPatch.js | 任务模式、预览与确认、官网快捷入口 |
| src/main.js、src/preload-canvas.js | 无画境脚本对照窗口、受限桌面通信、退出清理 |
| src/platform/gemini-tasks.js、gemini-pipe.js | 任务绑定、传输大小与摘要、回执去重、配对校验、命名管道 |
| integrations/gemini-browser | Manifest V3 扩展、Windows C# 宿主源码、安装及卸载脚本 |
| tests/、scripts/test-gemini-*.cjs | 任务与页面回归、失败恢复、模拟浏览器流程和 Windows 宿主自检 |

内置原版 Gemini 只在单条连线和非空正文去掉首尾空格后相同的情况下合并两者。不同来源、用户有意输入的重复段落及多条连线保留。对话模式不会追加生图比例及透明背景指令。内置短拒答只对本轮稳定回复匹配；长答案、引用和仍在生成的内容不应直接判为拒答。用户已经确认的浏览器结果单独校验。认证后的浏览器事件不冒用站点标签页，普通站点仍使用原有来源校验。

## 5　已有测试与待验收项

| 操作 | 本次结果 |
| --- | --- |
| 第一阶段 npm test | 1,563 通过，0 失败，1 跳过。包括合入的 23 项补丁检查 |
| 第二阶段 npm test | 1,573 通过，0 失败，1 跳过。包括五图文字、过期与取消、错误会话、标签和运行编号、回执丢失、损坏及乱序分块 |
| npm run verify-release | 通过，版本 2.6.1，画布目录清单 212 项 |
| Chromium 158 模拟页面 | 预览与点击确认、保留用户草稿、五图故事回传、原会话下一轮图片回传通过。使用本地 HTML、模拟扩展接口与内存项目，实际运行联动前端及画布节点写入逻辑 |
| Windows 专属进程查询 | 在 Linux 跳过。尚未运行 Windows 宿主编译、注册、卸载或桌面安装包 |
| 真实 Chrome、Edge、Google 账号和其他平台实网回归 | 均待验收。未向外部账号发送消息。当前证据不能证明你的账号一定恢复回答 |

离线环境使用 Node 24.24.0 和 npm 安装锁定依赖，安装时跳过生命周期脚本。实际 Windows 启动需要按第一节正常安装依赖。可在根目录复查。

~~~powershell
npm.cmd test
npm.cmd run verify-release
node .\scripts\test-gemini-host.cjs
~~~

可选浏览器模拟测试使用 Playwright 1.62.1。它不属于应用依赖。可以在单独的测试副本里运行以下命令，避免修改开发目录的依赖。

~~~powershell
npm.cmd install --no-save --package-lock=false playwright@1.62.1
.\node_modules\.bin\playwright.cmd install chromium
node .\scripts\test-gemini-browser.cjs
~~~

建议在 Windows 分别用 Chrome、Edge 做一次「纯文字 → 五图故事 → 续聊 → 生图原图回传 → 取消 → 断开恢复 → 卸载」，并核实镜像、ChatGPT 和 ChatOpens 的旧项目。若需本地构建，在测试副本执行 npm.cmd run build。项目原有构建参数为 --publish never。本次没有执行发布。

## 6　补丁和回退

有 Git 工作区时才需要下面的补丁。把 Huajing-Gemini.patch 放在仓库上一级目录。先保留所有未提交改动，核对基线。工作区不同时如检查失败，先审查差异。

~~~powershell
git status --short
git rev-parse HEAD
git switch -c feature/huajing-gemini-local
git apply --check ..\Huajing-Gemini.patch
git apply ..\Huajing-Gemini.patch
~~~

**只关闭官网联动**时，结束任务，切回内置 Gemini 或原平台，关闭所有联动小窗和画境。在根目录执行卸载命令，再到浏览器扩展页移除画境扩展。只移除某一个浏览器时将 Both 换成 Chrome 或 Edge。

~~~powershell
.\integrations\gemini-browser\Uninstall.ps1 -Browser Both
~~~

**回退代码**时，使用独立 ZIP 的用户可关闭测试副本，重新打开原版。用补丁修改且之后尚未改动相关代码的用户可执行反向检查与还原。不要清空工作台、浏览器资料、项目或原版应用数据。

~~~powershell
git apply -R --check ..\Huajing-Gemini.patch
git apply -R ..\Huajing-Gemini.patch
~~~

参考 [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[Microsoft Edge Native Messaging](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging) 和 [Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting)。
