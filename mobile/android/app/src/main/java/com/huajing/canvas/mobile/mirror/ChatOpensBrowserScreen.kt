package com.huajing.canvas.mobile.mirror

import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.ActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.unit.dp

@Composable
fun ChatOpensBrowserScreen(sessionStore: MirrorSessionStore) {
    val context = LocalContext.current
    val selectedUrl = remember { sessionStore.selectedUrl() }
    var webView by remember { mutableStateOf<WebView?>(null) }
    var canGoBack by remember { mutableStateOf(false) }
    var canGoForward by remember { mutableStateOf(false) }
    var pendingFileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result: ActivityResult ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        callback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
    }

    val chromeClient = remember(filePicker) {
        BrowserChromeClient { intent, callback ->
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = callback
            try {
                filePicker.launch(intent)
                true
            } catch (_: ActivityNotFoundException) {
                pendingFileCallback = null
                callback.onReceiveValue(null)
                Toast.makeText(context, "无法打开 Android 文件选择器", Toast.LENGTH_SHORT).show()
                true
            }
        }
    }

    BackHandler(enabled = canGoBack) {
        webView?.takeIf { it.canGoBack() }?.goBack()
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(enabled = canGoBack, onClick = { webView?.goBack() }) { Text("‹") }
            IconButton(enabled = canGoForward, onClick = { webView?.goForward() }) { Text("›") }
            IconButton(onClick = { webView?.reload() }) { Text("↻") }
        }

        AndroidView(
            modifier = Modifier.fillMaxWidth().weight(1f),
            factory = { viewContext ->
                createBrowserWebView(
                    context = viewContext,
                    url = selectedUrl,
                    chromeClient = chromeClient,
                    onHistoryChanged = { view ->
                        canGoBack = view.canGoBack()
                        canGoForward = view.canGoForward()
                    },
                    onWebViewReady = { webView = it },
                )
            },
            update = { view -> view.webChromeClient = chromeClient },
        )
    }

    DisposableEffect(webView) {
        onDispose {
            webView?.stopLoading()
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = null
            CookieManager.getInstance().flush()
        }
    }
}

private class BrowserChromeClient(
    private val openFileChooser: (Intent, ValueCallback<Array<Uri>>) -> Boolean,
) : WebChromeClient() {
    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean = openFileChooser(fileChooserParams.createIntent(), filePathCallback)
}

private fun createBrowserWebView(
    context: Context,
    url: String,
    chromeClient: WebChromeClient,
    onHistoryChanged: (WebView) -> Unit,
    onWebViewReady: (WebView) -> Unit,
): WebView = WebView(context).apply {
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.allowFileAccess = false
    settings.allowContentAccess = true
    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    settings.safeBrowsingEnabled = true
    settings.useWideViewPort = true
    settings.loadWithOverviewMode = false
    settings.userAgentString = MobileUserAgentPolicy.androidMobileUserAgent(WebSettings.getDefaultUserAgent(context))
    webChromeClient = chromeClient
    webViewClient = object : MirrorWebViewClient(
        onBlocked = { Toast.makeText(context, "仅允许 ChatOpens HTTPS 页面", Toast.LENGTH_SHORT).show() },
        onPageFailure = { Toast.makeText(context, "ChatOpens 页面加载失败", Toast.LENGTH_SHORT).show() },
    ) {
        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            super.onPageStarted(view, url, favicon)
            onHistoryChanged(view)
        }

        override fun onPageFinished(view: WebView, url: String) {
            super.onPageFinished(view, url)
            onHistoryChanged(view)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            super.doUpdateVisitedHistory(view, url, isReload)
            onHistoryChanged(view)
        }
    }
    CookieManager.getInstance().setAcceptCookie(true)
    setDownloadListener { downloadUrl, userAgent, contentDisposition, mimeType, _ ->
        startSystemDownload(context, downloadUrl, userAgent, contentDisposition, mimeType)
    }
    loadUrl(url)
    onWebViewReady(this)
}

private fun startSystemDownload(
    context: Context,
    downloadUrl: String,
    userAgent: String,
    contentDisposition: String?,
    mimeType: String?,
) {
    val uri = Uri.parse(downloadUrl)
    val scheme = uri.scheme?.lowercase()
    if (scheme !in setOf("http", "https") || uri.host.isNullOrBlank()) {
        Toast.makeText(context, "下载地址无效", Toast.LENGTH_SHORT).show()
        return
    }

    runCatching {
        val request = DownloadManager.Request(uri)
            .setTitle(URLUtil.guessFileName(downloadUrl, contentDisposition, mimeType))
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        mimeType?.takeIf { it.isNotBlank() }?.let(request::setMimeType)
        userAgent.takeIf { it.isNotBlank() }?.let { request.addRequestHeader("User-Agent", it) }
        if (scheme == "https") {
            CookieManager.getInstance().getCookie(downloadUrl)
                ?.takeIf { it.isNotBlank() }
                ?.let { request.addRequestHeader("Cookie", it) }
        }
        val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        manager.enqueue(request)
    }.onFailure {
        Toast.makeText(context, "无法开始系统下载", Toast.LENGTH_SHORT).show()
    }
}
