# ChatOpens GPT Android 浏览器

这是一个专用的 ChatOpens GPT 镜像网页浏览器。应用打开后加载上次选择的 ChatOpens HTTPS 地址；首次打开默认进入 `https://www.chatopens.ai/`。当前应用版本为 `1.0.1`，包名保持 `com.huajing.canvas.mobile`，用于保留原应用数据和 WebView 登录会话。

应用只提供网页浏览、网页前进/后退/刷新，以及网页请求时的 Android 文件选择器和系统下载。打开时沿用已有保存的镜像地址，不在应用里切换地址。登录、提示词输入、图片上传、任务提交和结果查看都由 ChatOpens 网页完成；应用不提供账号密码表单，不自动填写、提交、读取或判断网页任务，也不抓取网页图片。网页本身仍可能显示它自己的登录或任务状态。

WebView 使用 Android 手机 User-Agent 和 viewport 宽度适配，网页占用应用内容区的完整宽度。网页选择文件时由 Android 文件选择器返回结果；取消选择会把取消结果交还网页。网页发起的 HTTP(S) 下载由 Android `DownloadManager` 接管，只有 HTTPS 下载会附带当前 WebView 对应网址的 Cookie。

应用只允许现有 ChatOpens HTTPS 域名及其子域名内导航。系统返回键在网页有历史记录时返回上一页，没有历史记录时执行 Android 默认退出行为。应用不清除 Cookie 或 WebView 网站数据；请通过同签名应用内更新安装新版本，以保留已有应用资料和网页登录状态。登录会话属于本应用的 WebView，不与 Chrome 共用。

## 环境

- Windows 10/11
- JDK 17
- Android SDK Platform 37、Build-Tools 36.0.0 和 Platform Tools
- Android Gradle Plugin 所需网络依赖首次构建时需要下载

通过 Android Studio 安装对应 Android SDK，或设置 `ANDROID_HOME`/`ANDROID_SDK_ROOT`。本机 `local.properties` 只用于保存本机 SDK 路径，不应加入源码包。

## 构建与检查

在本目录的 PowerShell 中运行：

```powershell
.\gradlew.bat :app:testDebugUnitTest :app:compileDebugAndroidTestKotlin :app:assembleDebug
```

APK 输出到 `app\build\outputs\apk\debug\app-debug.apk`。Debug APK 使用本机构建生成的 debug 签名，适合个人安装和同一签名环境下更新，不是商店发布签名。可用 `adb install -r <APK路径>` 安装；Android 可能要求用户允许当前来源安装应用。

离线单元测试和构建不能验证真实设备上的登录会话、网页文件选择器、系统下载或 ChatOpens 在线网页表现；这些需要在 Android 设备或模拟器上单独验收。
