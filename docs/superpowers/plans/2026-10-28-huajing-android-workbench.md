# 画境 Android 独立生图工作台 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Android 手机上交付独立的画境生图工作台，使用应用内 ChatOpens GPT Chat 登录、提交任务、保存生成结果，并恢复本地历史。

**Architecture:** 在现有 Electron 源码旁新增 `mobile/android/` 独立 Kotlin 应用。Jetpack Compose 负责本地工作台，Room 和应用私有文件负责项目、任务、词库和图片；单独的 WebView 会话负责 ChatOpens 网页适配。网页操作通过固定命令、精确 HTTPS 域名白名单和可验证任务状态连接，不改桌面端现有流程。

**Tech Stack:** Kotlin、Jetpack Compose、Room、AndroidX WebKit、Android Photo Picker、Gradle Kotlin DSL、JUnit、Compose UI Test、Android Instrumentation Test。

## Global Constraints

- 交付独立 Android APK；不连接桌面版，不使用 API Key。
- 首版只支持 ChatOpens GPT Chat；ChatOpens Work、Gemini、官方 Gemini、桌面节点画布和云端同步不纳入范围。
- ChatOpens 初始网页为 `https://www.chatopens.ai/`；仅允许 HTTPS 的 `chatopens.com`、`chatopens.ai`、`chatopens.net`、`chatopens.vip` 主域和子域。
- ChatOpens 登录由用户在应用内网页完成；应用不读取或保存密码，不绕过站点登录或安全限制。
- 发送前必须核验提示词和全部参考图；每次任务最多发送一次。发送状态不确定时停止自动发送；结果抓取或保存可重试，但不能重新提交生图。
- 项目、提示词、任务和图片默认仅存手机本地；备份不得包含 WebView Cookie、登录态或认证资料。
- 保留现有 Electron 桌面代码和行为；本计划新增 Android 子项目，不改动桌面生图与回传代码。
- 首版最低支持 Android 8.0（API 26），使用 API 37 编译以满足新版 Compose 要求，targetSdk 暂为稳定版 API 36；使用 Android Gradle Plugin 9.4.1、Gradle 9.6.0、AGP 内置 Kotlin/KGP 2.2.10、Compose Compiler plugin 2.2.10、KSP 2.3.12、JDK 17 bytecode、Compose BOM 2026.09.00、Room 2.8.5 和 AndroidX WebKit 1.17.1，其他 AndroidX 依赖也固定为稳定版，不使用动态版本。

---

## 文件与模块边界

新增的 Android 工程位于 `mobile/android/`，由下列职责清晰的文件组成：

- `settings.gradle.kts`、`build.gradle.kts`、`gradle/libs.versions.toml`、`gradle/wrapper/gradle-wrapper.properties`、`gradle/wrapper/gradle-wrapper.jar`：工程和依赖版本锁定。
- `app/build.gradle.kts`、`app/src/main/AndroidManifest.xml`：APK 配置、权限、备份规则及 Compose/WebKit 依赖。
- `app/src/main/java/com/huajing/canvas/mobile/domain/GenerationTask.kt`、`TaskStateMachine.kt`、`MirrorDomainPolicy.kt`：任务状态和站点边界纯逻辑。
- `app/src/main/java/com/huajing/canvas/mobile/data/AppDatabase.kt`、`ProjectDao.kt`、`TaskDao.kt`、`PromptDao.kt`、`ProjectRepository.kt`、`GenerationRepository.kt`、`PromptLibraryRepository.kt`、`LocalImageStore.kt`、`BackupArchive.kt`：Room、项目/任务/词库读写、本地图片和不含登录态的用户备份。
- `app/src/main/java/com/huajing/canvas/mobile/mirror/MirrorWebViewScreen.kt`、`MirrorWebViewClient.kt`、`MirrorChromeClient.kt`、`MirrorMessageBridge.kt`、`ChatOpensAdapter.kt`：专用 WebView、导航/上传处理和固定 ChatOpens Chat 适配命令。
- `app/src/main/java/com/huajing/canvas/mobile/mirror/TaskAttachmentProvider.kt`、`app/src/main/res/xml/task_attachment_paths.xml`：只读地向网页提供当前任务已选择的参考图。
- `app/src/main/assets/chatopens/adapter.js`：受限网页适配脚本；不接收或执行任意脚本字符串。
- `app/src/main/java/com/huajing/canvas/mobile/ui/`：主工作台、项目/会话侧栏、会话消息、提示词库、作品库、设置和 ViewModel。
- `app/src/main/assets/default-prompts.json`：从桌面当前版本内置默认词条导出的只读种子，不含桌面用户收藏、最近使用、自定义词条或登录资料。
- `app/src/test/`、`app/src/androidTest/`：状态机、仓储、站点白名单、网页适配、文件选择与 UI 测试。
- `mobile/android/README.md`：构建、安装、测试、签名与镜像登录说明。

## Task 1: 建立独立 Android 工程并验证可构建

**Files:**
- Create: `mobile/android/settings.gradle.kts`
- Create: `mobile/android/build.gradle.kts`
- Create: `mobile/android/gradle/libs.versions.toml`
- Create: `mobile/android/gradle.properties`
- Create: `mobile/android/gradle/wrapper/gradle-wrapper.properties`
- Create: `mobile/android/gradle/wrapper/gradle-wrapper.jar`
- Create: `mobile/android/gradlew.bat`
- Create: `mobile/android/app/build.gradle.kts`
- Create: `mobile/android/app/src/main/AndroidManifest.xml`
- Create: `mobile/android/app/src/main/res/drawable/ic_launcher.xml`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/MainActivity.kt`
- Create: `mobile/android/README.md`
- Create: `mobile/android/.gitignore`
- Test: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/BuildSmokeTest.kt`

**Interfaces:**
- Produces: `MainActivity` 启动 Compose 根界面；应用 ID 固定为 `com.huajing.canvas.mobile`，版本号初始为 `1.0.0`。
- Produces: Windows 下可从 `mobile/android/` 执行 `gradlew.bat` 的独立构建入口；不依赖 Electron 的 npm 生命周期。

- [ ] **Step 1: 建立 Android 工程骨架和空工作台。** 在 `settings.gradle.kts` 注册 `:app`；在 `libs.versions.toml` 固定 AGP 9.4.1、Gradle 9.6.0、AGP 内置 Kotlin/KGP 2.2.10、Compose Compiler plugin 2.2.10、KSP 2.3.12、JDK 17 bytecode、Compose BOM 2026.09.00、Room 2.8.5 和 WebKit 1.17.1；配置 `compileSdk = 37`、`targetSdk = 36`、`minSdk = 26`、`usesCleartextTraffic = false` 和 `allowBackup = false`。采用 AGP 内置 Kotlin，不声明 `org.jetbrains.kotlin.android`。添加矢量启动图标；`MainActivity` 仅显示画境标题和空状态工作台。
- [ ] **Step 2: 添加工程启动单测并确认初始失败。** `BuildSmokeTest` 验证应用 ID 和版本常量；先运行 `.\gradlew.bat :app:testDebugUnitTest`，确认测试缺少实现时失败。

```kotlin
@Test fun appIdentityIsStable() {
    assertEquals("com.huajing.canvas.mobile", BuildConfig.APPLICATION_ID)
    assertEquals("1.0.0", BuildConfig.VERSION_NAME)
}
```
- [ ] **Step 3: 完成 wrapper 和启动配置。** 从 `https://services.gradle.org/distributions/gradle-9.6.0-bin.zip` 下载并解压临时 Gradle 9.6.0，然后运行 `gradle-9.6.0\bin\gradle.bat wrapper --gradle-version 9.6.0`，生成 `gradlew.bat`、wrapper JAR 和 properties；添加 manifest 图标引用和 Windows 构建说明。`.gitignore` 忽略 `.gradle/`、`local.properties`、`app/build/`、`*.jks`、`*.keystore` 和 `keystore.properties`；不把 SDK 路径、密钥或 WebView 数据纳入源码。
- [ ] **Step 4: 运行首轮构建和单测。** 在具备 Android SDK 的环境执行 `.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug`；预期 `BUILD SUCCESSFUL`，APK 生成在 `app/build/outputs/apk/debug/app-debug.apk`。若本机 SDK 缺失，先按 README 安装官方 command-line tools、platform-tools 和对应 compile SDK，再重跑同一命令。

## Task 2: 实现本地项目、词库、图片仓储与防重复任务状态机

**Files:**
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/domain/GenerationTask.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/domain/TaskStateMachine.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/domain/TaskRecoveryPolicy.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/AppDatabase.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/ProjectDao.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/TaskDao.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/PromptDao.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/ProjectRepository.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/GenerationRepository.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/PromptLibraryRepository.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/LocalImageStore.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/BackupArchive.kt`
- Create: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/domain/TaskStateMachineTest.kt`
- Create: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/domain/TaskRecoveryPolicyTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/data/GenerationRepositoryTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/data/LocalImageStoreTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/data/BackupArchiveTest.kt`

**Interfaces:**
- `GenerationTask`: `id`, `projectId`, `prompt`, `aspectRatio`, `status`, `createdAt`, `attemptId`, `baselineAssistantTurn`, `errorCode`。
- `TaskStatus`: `Draft`, `WaitingLogin`, `Attaching`, `ReadyToSubmit`, `Submitting`, `WaitingResult`, `Capturing`, `ResultSaveFailed`, `Completed`, `Failed`, `SubmissionUncertain`。
- `TaskStateMachine.transition(task, event): Result<GenerationTask>`：只接受已定义的状态迁移；未知或非法迁移返回明确错误且不改数据库状态。
- `ProjectRepository.createProject(name): Project`、`projects(): Flow<List<Project>>`。
- `PromptLibraryRepository.search(query, goalId): Flow<List<PromptEntry>>`、`setFavorite(promptId, favorite)`、`saveCustom(entry)`、`saveRecipe(recipe)`。
- `GenerationRepository.createTask(projectId, prompt, aspectRatio, references): GenerationTask` 先复制参考图到应用私有目录，再在 Room 事务中创建任务和附件记录。
- `GenerationRepository.saveResult(taskId, deliveryId, bytes, mimeType): SavedImage`：delivery ID 唯一；重复调用返回既有结果，不重复创建记录。
- `LocalImageStore.importUri(uri): StoredImage`、`saveResult(bytes, mimeType): StoredImage`、`exportToGallery(imageId): Uri`、`shareUri(imageId): Uri`。
- `TaskRecoveryPolicy.afterRestart(status): RecoveryAction`：`submitting -> showSubmissionUncertain`、`waitingResult -> inspectSameConversation`、`resultSaveFailed -> retryCapture`，其他状态只恢复为展示状态。

- [ ] **Step 1: 先写状态机与恢复策略测试。** 明确 `submitting` 在进程重启后只能转为 `submissionUncertain`；`waitingResult` 只能恢复到同一会话观察；`resultSaveFailed` 可回到 `capturing`；任何恢复策略都不产生 `send` 事件。运行 `.\gradlew.bat :app:testDebugUnitTest --tests '*TaskStateMachineTest' --tests '*TaskRecoveryPolicyTest'`，预期先因模型/状态机不存在而失败。

```kotlin
@Test fun restartNeverCreatesAnotherSend() {
    assertEquals(RecoveryAction.ShowSubmissionUncertain, TaskRecoveryPolicy.afterRestart(TaskStatus.Submitting))
    assertEquals(RecoveryAction.InspectSameConversation, TaskRecoveryPolicy.afterRestart(TaskStatus.WaitingResult))
    assertEquals(RecoveryAction.RetryCapture, TaskRecoveryPolicy.afterRestart(TaskStatus.ResultSaveFailed))
}
```
- [ ] **Step 2: 实现状态模型和迁移。** 在 `TaskStateMachine.kt` 实现事件表；先持久化 `attemptId` 和网页基线，再允许 `readyToSubmit -> submitting`。应用重启时，遗留 `submitting` 只能显示“不确定，检查网页”，不得自动点击发送。
- [ ] **Step 3: 先写 Room 持久化与 delivery 去重测试。** 使用文件型 Room 测试数据库验证项目、任务、参考图、结果图在关闭并重开数据库后仍存在；用临时数据库验证两次保存同一个 `(taskId, deliveryId)` 只得到一条结果记录。运行 `.\gradlew.bat :app:connectedDebugAndroidTest --tests '*GenerationRepositoryTest'`，预期先因仓储不存在而失败。
- [ ] **Step 4: 实现本地仓储与图片导入。** 将照片选择器 URI 立即复制至应用私有目录以跨进程保存；Room 只记录私有文件相对路径、MIME、尺寸、校验值及任务关联，不存绝对源 URI。保存结果时先按 `deliveryId` 查已有记录；没有时先写临时文件并验证 MIME/格式，再原子改名到私有结果目录，随后在 Room 事务中利用唯一约束插入结果并标记任务完成。并发重复插入若命中既有记录，删除本次多余文件并返回既有结果；数据库失败时清理本次文件，不能留下半条结果。
- [ ] **Step 5: 实现显式导出备份。** `BackupArchive` 只写入项目元数据、提示词条目、配方、收藏和用户选择导出的任务文字；不包含 Cookie、WebView 文件、完整网页缓存或认证资料。导出文件经测试不得包含 `app_webview` 路径、Cookie 字段或令牌字段。
- [ ] **Step 6: 验证数据层。** 运行 `.\gradlew.bat :app:testDebugUnitTest :app:connectedDebugAndroidTest`；预期状态迁移、进程恢复、图片文件原子落盘和 delivery 去重全部通过。

## Task 3: 构建 ChatGPT 风格的原生移动工作台

**Files:**
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/WorkbenchViewModel.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/WorkbenchScreen.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/ProjectDrawer.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/ConversationScreen.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/TaskMessageCard.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/PromptComposer.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/PromptLibraryScreen.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/GalleryScreen.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/ui/SettingsScreen.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/ui/WorkbenchScreenTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/ui/PromptComposerTest.kt`

**Interfaces:**
- `WorkbenchViewModel.uiState: StateFlow<WorkbenchUiState>`：当前项目、会话消息、本地任务、输入草稿、参考图及任务状态。
- `WorkbenchViewModel.createProject(name)`、`appendPrompt(text)`、`replacePrompt(text)`、`submit()`：更新本地工作台状态；`submit()` 调用仓储建任务后进入镜像适配，不直接触碰 WebView。
- `PromptComposer(onPromptChange, onPickImages, onAspectRatioChange, onSubmit, onOpenPromptLibrary)`：无网络职责的受控 Compose 输入栏。
- 首版页面路由固定为 `workbench`, `prompts`, `gallery`, `settings`, `mirror`；`ProjectDrawer` 提供本地项目、最近任务和页面入口。

- [ ] **Step 1: 写 Compose 页面验收测试。** 验证空工作台能显示输入栏；创建任务后任务卡显示准确状态；失败与“图片保存失败”用不同文案；输入栏可打开比例选择、系统多图选择器和提示词库。先运行 `.\gradlew.bat :app:connectedDebugAndroidTest --tests '*WorkbenchScreenTest' --tests '*PromptComposerTest'` 确认失败。

```kotlin
composeRule.onNodeWithTag("prompt-input").assertIsDisplayed()
composeRule.onNodeWithText("提示词库").performClick()
composeRule.onNodeWithTag("prompt-search").performTextInput("不存在的海豚词")
composeRule.onNodeWithText("没有匹配的词条").assertExists()
```
- [ ] **Step 2: 实现工作台和本地会话列表。** 使用 Material 3 `ModalNavigationDrawer` 和单 Activity 导航；顶部显示当前项目，侧栏显示最近本地任务、项目、提示词库、作品库和设置。列表与输入栏由 `WorkbenchViewModel` 驱动，不直接访问 Room。
- [ ] **Step 3: 实现提示词输入与图片选择。** 使用 `ActivityResultContracts.PickMultipleVisualMedia` 选择参考图并立即导入 `LocalImageStore`；输入栏可选择自适应、1:1、3:4、4:3、9:16 和 16:9。键盘出现时使用 `WindowInsets.ime` 将输入栏上移；点击发送只创建本地任务并启动镜像适配流程。

```kotlin
val pickImages = rememberLauncherForActivityResult(
    ActivityResultContracts.PickMultipleVisualMedia(maxItems = MAX_REFERENCE_IMAGES)
) { uris -> viewModel.importReferences(uris) }
```

`MAX_REFERENCE_IMAGES` 固定为 10；若镜像实际拒绝该数量，任务在上传验证阶段停止并显示其支持数量，不发送。
- [ ] **Step 4: 实现任务卡和作品库操作。** 会话中显示用户提示词、参考图缩略图、生成/等待/失败/结果保存状态及结果图片；图片提供保存到系统相册、分享、查看大图。作品库按时间显示已保存的本地结果，支持重新打开。
- [ ] **Step 5: 实现按目标搜索的本地提示词库。** 将 `renderer/canvas/canvasHooks.js` 内置默认词条和 `imageControlPromptTags.js` 的默认短语一次性导出为 `assets/default-prompts.json`；不导出桌面收藏、最近使用、自定义数据。分类首页按商品图、场景、文字包装、参考图改造、人像修图、扩图修复提供入口；搜索以标题/用途优先，覆盖“换背景”“白底图”“包装文字别改”等常见同义词。收藏、最近使用、自建条目和配方落在手机 Room。
- [ ] **Step 6: 接通提示词库与任务输入。** 提供“插入到输入框”和“替换输入框”两种动作；完成后返回工作台并保留项目、参考图和草稿。运行 Compose UI 测试，预期所有页面导航、筛选、插入、替换和空结果提示通过。

## Task 4: 添加独立、受限的 ChatOpens WebView 会话

**Files:**
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/domain/MirrorDomainPolicy.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/MirrorWebViewScreen.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/MirrorWebViewClient.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/MirrorChromeClient.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/TaskAttachmentProvider.kt`
- Create: `mobile/android/app/src/main/res/xml/task_attachment_paths.xml`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/MirrorMessageBridge.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/MirrorSessionStore.kt`
- Create: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/domain/MirrorDomainPolicyTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/mirror/MirrorWebViewTest.kt`
- Modify: `mobile/android/app/src/main/AndroidManifest.xml`

**Interfaces:**
- `MirrorDomainPolicy.isAllowed(uri: Uri): Boolean` 仅接受 HTTPS、无用户名密码段、端口为空或 443、主机名为四个 ChatOpens 主域之一或其子域。
- `MirrorWebViewScreen` 提供同一持久 WebView 实例供登录和任务流程使用；“镜像网址”设置切换后只加载已允许的网址。
- `MirrorMessageBridge.onMessage(origin, json)` 只接受固定消息类型：`pageState`, `uploadState`, `promptState`, `sendState`, `resultChunk`, `pageError`；拒绝未知类型、非允许 origin、错误 taskId 或超大消息。
- `MirrorMessageBridge` 单条 `resultChunk` 最大 256 KiB；单张图最大 64 MiB，超限或缺块时删除临时文件并标记抓取失败。

- [ ] **Step 1: 写 URL 和桥接消息白名单测试。** 接受 `https://www.chatopens.ai/`、其他三个允许站点及其 HTTPS 子域；拒绝 HTTP、相似欺骗域、其他站点、userinfo、非标准端口。消息测试拒绝任意脚本字段和非白名单 origin。先运行纯单测并确认失败。

```kotlin
@Test fun mirrorDomainPolicyRejectsLookalikes() {
    assertTrue(policy.isAllowed(Uri.parse("https://www.chatopens.ai/")))
    assertTrue(policy.isAllowed(Uri.parse("https://app.chatopens.net/")))
    assertFalse(policy.isAllowed(Uri.parse("http://www.chatopens.ai/")))
    assertFalse(policy.isAllowed(Uri.parse("https://chatopens.ai.example.org/")))
}
```
- [ ] **Step 2: 实现导航限制。** `shouldOverrideUrlLoading` 与 `onPageStarted` 都调用 `MirrorDomainPolicy`；阻止不允许域、`file:`、`content:` 和非 HTTPS 导航。只在四个配置的镜像根地址之间切换；错误页说明被拦截的域名。
- [ ] **Step 3: 建立专用持久 WebView。** 开启 ChatOpens 所需 JavaScript 和 DOM 存储；启用安全浏览/安全内容默认值；禁止文件域访问和混合内容；不要注册 `addJavascriptInterface`。仅在 `WebViewCompat.addWebMessageListener` 的 `allowedOriginRules` 限定镜像主域/子域后注册消息接收器，若 WebView 不支持该能力则禁止自动任务并显示兼容性状态。
- [ ] **Step 4: 接通 Android 图片选择回调。** `MirrorChromeClient.onShowFileChooser` 只回传当前待办任务已选图片的只读 `content://` URI；通过限定到 `files/task-attachments/` 的只读 `TaskAttachmentProvider` 发 URI，逐一校验 MIME 为图片并清除一次性回调；不请求全盘存储权限。页面未发起文件选择时不得把图片静默塞入网页。
- [ ] **Step 5: 实现登录与会话持久化控制。** 登录页面保持可见且由用户自行输入账号；应用不读取键盘内容。会话 Cookie 只留在应用自己的 WebView 数据目录；设置中提供显式“清除此应用的镜像登录状态”操作，默认不清理。Android 系统备份关闭，用户数据由应用显式导出。
- [ ] **Step 6: 用本地 HTML fixture 验证 WebView。** Instrumentation test 验证允许域加载、外部域拦截、消息桥 origin 限制、文件选择仅提供当前参考图、横竖屏切换不清除登录会话。运行 `.\gradlew.bat :app:connectedDebugAndroidTest --tests '*MirrorWebViewTest'`。

## Task 5: 实现 ChatOpens Chat 任务适配、结果抓取和保存

**Files:**
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/ChatOpensAdapter.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/ChatOpensCommand.kt`
- Create: `mobile/android/app/src/main/assets/chatopens/adapter.js`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/mirror/ResultTransferAssembler.kt`
- Create: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/mirror/ChatOpensCommandTest.kt`
- Create: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/mirror/ResultTransferAssemblerTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/mirror/ChatOpensAdapterTest.kt`
- Test: `mobile/android/app/src/androidTest/assets/chatopens/chat-mode-fixture.html`

**Interfaces:**
- `ChatOpensAdapter.inspect(): PageState` 返回 `loginRequired`, `mode`, `composerReady`, `promptMatches`, `sendEnabled`, `assistantTurnCount`, `attachmentCount`, `generationActive`；不返回完整网页正文。
- `ChatOpensAdapter.prepare(task): AdapterResult` 确认 Chat 模式、附件上传完成、输入框文字读回匹配、附件数符合预期。
- `ChatOpensAdapter.submitOnce(taskId, attemptId): SubmitResult` 先落盘 `submitting`，调用固定 `send` 命令一次，等待用户轮次/生成状态确认；无法确认时转为 `submissionUncertain`。
- `ChatOpensAdapter.captureResult(taskId, baseline): List<CapturedImage>` 只收集本轮新回复图片；每图含稳定 `deliveryId`、MIME 和按序分块字节。`deliveryId` 由 taskId、assistant turn key、图序号和图片 SHA-256 组成，重抓同一图片得到相同 ID。
- `ChatOpensCommandPolicy.commandsFor(state, task): List<ChatOpensCommand>` 根据登录、模式、提示词读回、附件数和发送按钮状态决定命令；关口未全通过时不返回 `Send`。
- `ResultTransferAssembler.append(taskId, deliveryId, index, total, base64): TransferStatus` 校验分块序号和总数；`finish(taskId, deliveryId): CompletedTransfer` 返回临时文件和 MIME 供 `LocalImageStore` 原子保存。

- [ ] **Step 1: 写发送前关口测试。** 覆盖登录未完成、错误模式、无输入框、提示词读回不符、参考图数量不符、发送按钮禁用时绝不生成 `send` 命令；全部就绪时只输出一个 `send` 命令。运行 `.\gradlew.bat :app:testDebugUnitTest --tests '*ChatOpensCommandTest'` 并确认失败。

```kotlin
@Test fun sendIsAvailableOnlyAfterPromptAndAttachmentsAreVerified() {
    assertEquals(emptyList(), policy.commandsFor(state = state(loginRequired = true), task = task))
    assertEquals(emptyList(), policy.commandsFor(state = state(promptMatches = false, attachmentCount = 1), task = task))
    assertEquals(listOf(ChatOpensCommand.Send), policy.commandsFor(state = state(promptMatches = true, attachmentCount = 1), task = task))
}
```

- [ ] **Step 2: 移植并约束 Chat 适配器。** 参考桌面端 `renderer/canvas/contentScript.js` 和 `renderer/canvas/chatopensAdapterPolicy.js` 的 Chat 模式选择、composer 重查、上传确认和结果判断逻辑；不移植 Work/Gemini 路由。`adapter.js` 仅暴露固定动作，不接受动态 selector、任意 JavaScript 或用户脚本。
- [ ] **Step 3: 先持久化再执行唯一发送。** `prepare` 成功后生成 `attemptId` 并记录网页状态基线；数据库先写 `submitting` 再触发一次发送动作。若进程在发送后、确认前退出，恢复策略转到 `submissionUncertain`，只允许用户检查原会话；不得自动重发。
- [ ] **Step 4: 测试结果数据块和去重。** 单测覆盖乱序块、重复块、缺块、不同 `deliveryId`、MIME 错误、完整块重组以及相同 delivery ID 重放。每块限定 256 KiB、单张结果限定 64 MiB；超限或不完整数据不入库。结果图片先写临时文件并验证格式，再以唯一 delivery ID 入库；同一回复重复观察不会再保存一份。
- [ ] **Step 5: 实现网页结果观察和仅抓取重试。** 页面新 assistant turn 出现后等待生成结束或可用图片，抓取结果并提交本地仓储；无图时明确显示“网页已回复但未找到图片”。结果抓取或文件保存失败时，恢复原 conversation baseline 并重新抓取，不调用 `submitOnce`。
- [ ] **Step 6: 用本地 fixture 验证端到端离线流程。** 模拟登录/未登录、纯提示词、参考图、上传失败、composer 重建、生成无图、结果分块重复、保存失败与抓取重试；断言每项失败都不会发生额外发送。运行 `.\gradlew.bat :app:testDebugUnitTest :app:connectedDebugAndroidTest`。

## Task 6: 恢复、作品保存和 APK 交付验收

**Files:**
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/RecoveryCoordinator.kt`
- Create: `mobile/android/app/src/main/java/com/huajing/canvas/mobile/data/MediaStoreExporter.kt`
- Create: `mobile/android/app/src/main/res/xml/share_paths.xml`
- Create: `mobile/android/app/src/test/java/com/huajing/canvas/mobile/data/RecoveryCoordinatorTest.kt`
- Create: `mobile/android/app/src/androidTest/java/com/huajing/canvas/mobile/ui/TaskRecoveryUiTest.kt`
- Modify: `mobile/android/app/src/main/AndroidManifest.xml`
- Modify: `mobile/android/README.md`

**Interfaces:**
- `RecoveryCoordinator.resume(taskId): RecoveryAction` 只对 `WaitingResult` 返回 `InspectSameConversation`，对 `ResultSaveFailed` 返回 `RetryCapture`，对 `Submitting` 返回 `ShowSubmissionUncertain`；不会返回自动发送动作。
- `MediaStoreExporter.save(image): ExportResult` 通过 Android `MediaStore` 保存到系统相册并返回相册 URI；分享由 AndroidX `FileProvider` 配合 `share_paths.xml` 仅暴露应用结果图片目录，并发放只读 URI 权限。
- 首版个人安装输出 `mobile/android/app/build/outputs/apk/debug/app-debug.apk`；使用 Gradle debug 签名。debug 密钥留在本机 Gradle 用户目录，不放进源码或 APK；未来正式分发前再配置并单独备份 release 签名。

- [ ] **Step 1: 写重启恢复决策测试。** 从持久化的每个非终态测试恢复动作；断言数据库中已有结果时不重新抓取，等待结果任务复用既有会话，发送不确定任务只显示检查提示。先确认测试失败。
- [ ] **Step 2: 实现应用重启恢复。** 启动时读取 Room 中未完成任务；恢复可观察会话并展示当前网页状态；不在后台启动 WebView、不承诺后台生成、不对未知发送状态自动重试。
- [ ] **Step 3: 实现相册保存和分享。** 使用 `MediaStore` 创建待发布图片记录，写入完成后置为可见；失败时保留私有原图并提示“保存失败，可重试”。`FileProvider` 仅暴露 `files/results/` 下的结果图，分享 URI 使用临时只读授权；测试可在 Android 测试设备上重新打开导出的图片。
- [ ] **Step 4: 完成构建说明与签名隔离。** README 写明首次配置 Android SDK 37、`gradlew.bat` 构建/测试、镜像登录和 APK 安装方式；debug APK 使用 Gradle 默认 debug 签名，不把本机签名密钥写入源码包、日志或 APK 资源。当前开发环境此前未发现 Android SDK、Gradle 和 adb；实施开始时先重新检测，再按需安装官方 command-line tools、platform-tools、platform 和 build-tools。
- [ ] **Step 5: 执行全量离线验收。** 运行 `.\gradlew.bat :app:testDebugUnitTest :app:connectedDebugAndroidTest :app:assembleDebug`；预期全部通过并输出可个人安装的 debug APK。安装到模拟器或 Android 设备启动，验证新建项目、词库搜索与插入、附件选择、登录暂停状态、任务状态恢复、作品保存和分享。
- [ ] **Step 6: 进行 ChatOpens 在线验收。** 在用户自己的 Android 应用会话中登录后，逐次确认并执行一项纯提示词生成和一项带参考图生成；两项都确认图片保存到系统相册并可从作品库重开。在线验收只记录最终状态与错误类别；失败时不得自动重复提交。若在线网页控件与离线 fixture 不符，保留任务记录并报告具体阻塞，不用多次生成掩盖适配问题。
- [ ] **Step 7: 核对最终文件。** 对照本计划列出的域名、任务状态、持久化、附件校验、单次发送、delivery 去重、恢复与私有数据限制逐项复核；检查 APK 包名、版本和签名证书与构建记录一致；README 说明 debug 签名只用于该构建环境的个人安装与后续升级。

## 实施前核对

- 本计划覆盖设计说明中的所有页面、本地数据、镜像登录、域名限制、提示词/参考图核验、单次发送、结果抓取/保存、进程恢复、隐私和在线验收要求。
- 桌面端源码仅作为行为参考；移动端只实现 ChatOpens GPT Chat 适配，所有桌面端文件均保持不变。
- WebView 自动化不可确认输入或发送状态时停止；任务恢复永远不能自动补发。
- APK 的在线生图验收依赖用户自己的 ChatOpens 登录和额度；APK 构建成功本身不代表真实网页生图已验收。
- 工程目录当前没有 Git 元数据，因此执行时以逐任务测试、源码差异和构建产物检查作为复核点，不规划 Git commit。

## 当前执行记录（2026-10-28）

- Android 独立应用、ChatOpens Chat 镜像会话、提示词库、本地项目/任务/作品库、图片保存/分享和不自动重发的恢复路径已实现。
- 本机全量离线命令 `:app:testDebugUnitTest :app:compileDebugAndroidTestKotlin :app:assembleDebug` 已成功；单元测试使用 `--rerun-tasks` 强制重跑也成功。
- Android 仪器测试仅完成编译；当前没有连接的设备，也没有已安装的模拟器，因此未执行设备启动/交互测试。ChatOpens 在线生图未提交，也未验收。
- 交付使用个人安装版 Debug APK，不是商店发布签名；Android 首版只支持 ChatOpens GPT Chat。


