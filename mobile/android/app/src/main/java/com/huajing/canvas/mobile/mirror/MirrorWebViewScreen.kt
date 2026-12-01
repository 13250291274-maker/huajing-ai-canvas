package com.huajing.canvas.mobile.mirror

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.huajing.canvas.mobile.domain.GenerationTask
import com.huajing.canvas.mobile.domain.MirrorDomainPolicy
import com.huajing.canvas.mobile.domain.TaskEvent
import com.huajing.canvas.mobile.domain.TaskStatus
import com.huajing.canvas.mobile.ui.WorkbenchViewModel
import java.io.File
import java.net.URI
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

@Composable
fun MirrorWebViewScreen(
    url: String,
    task: GenerationTask?,
    viewModel: WorkbenchViewModel,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var pageStatus by remember { mutableStateOf("正在打开 ChatOpens…") }
    var pageState by remember { mutableStateOf<PageState?>(null) }
    var adapter by remember { mutableStateOf<ChatOpensAdapter?>(null) }
    var webView by remember { mutableStateOf<WebView?>(null) }
    var attachmentUris by remember(task?.id) { mutableStateOf(emptyArray<Uri>()) }
    var askSubmit by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var completedDeliveries by remember(task?.id) { mutableStateOf(emptySet<String>()) }
    val assembler = remember(task?.id) { ResultTransferAssembler(File(context.cacheDir, "result-transfer")) }

    LaunchedEffect(task?.id) {
        attachmentUris = if (task == null) emptyArray() else runCatching { viewModel.attachmentUris(task.id) }
            .getOrElse { pageStatus = it.message ?: "读取参考图失败"; emptyArray() }
    }

    fun handleBridgeMessage(result: Result<ParsedBridgeMessage>) {
        result.onFailure { pageStatus = it.message ?: "忽略了不可信的网页消息" }
            .onSuccess { message ->
                when (message.type) {
                    "pageState" -> {
                        pageState = message.fields.toPageState()
                        pageStatus = when {
                            pageState?.loginRequired == true -> "请在网页中登录 ChatOpens。登录信息只保存在本应用。"
                            pageState?.mode != "chat" -> "已打开镜像页面；当前未确认 Chat 模式。"
                            else -> "ChatOpens 镜像已就绪。"
                        }
                    }
                    "promptState" -> if (message.fields["matches"] != true) pageStatus = "提示词未能在网页中核实。"
                    "uploadState" -> pageStatus = "参考图上传状态：${message.fields["uploadedCount"] ?: 0}/${message.fields["expectedCount"] ?: 0}"
                    "sendState" -> if (message.fields["accepted"] == true) {
                        pageStatus = "已提交，等待网页生成结果。"
                        val submitted = task
                        if (submitted?.status == TaskStatus.Submitting) scope.launch {
                            viewModel.transitionTask(submitted, TaskEvent.SubmissionAccepted)
                        }
                    }
                    "pageError" -> pageStatus = message.fields["code"]?.toString() ?: "网页操作失败"
                    "resultChunk" -> handleResultChunk(
                        message = message,
                        expectedTaskId = task?.id,
                        assembler = assembler,
                        completed = completedDeliveries,
                        viewModel = viewModel,
                        scope = scope,
                        onFailure = { pageStatus = it },
                        onSaved = { id ->
                            completedDeliveries = completedDeliveries + id
                            pageStatus = "图片已保存到作品库。"
                        },
                    )
                }
            }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(onClick = onBack) { Text("返回画境") }
            Text("ChatOpens GPT Chat")
        }
        Card(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(pageStatus)
                if (task != null) {
                    Text("当前任务：${task.prompt}")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (task.status == TaskStatus.Draft || task.status == TaskStatus.Failed) {
                            Button(enabled = !busy, onClick = {
                                busy = true
                                scope.launch {
                                    val attaching = if (task.status == TaskStatus.Draft) viewModel.transitionTask(task, TaskEvent.BeginAttachment)
                                        else Result.success(task)
                                    attaching.fold(
                                        onSuccess = { current ->
                                            adapter?.prepare(current) { prepared ->
                                                busy = false
                                                prepared.fold(
                                                    onSuccess = { state ->
                                                        pageState = state
                                                        scope.launch {
                                                            viewModel.transitionTask(current.copy(status = TaskStatus.Attaching), TaskEvent.AttachmentsVerified)
                                                            pageStatus = "提示词和 ${state.attachmentCount} 张参考图已核对，可确认提交。"
                                                        }
                                                    },
                                                    onFailure = { error ->
                                                        pageStatus = error.message ?: "网页输入校验失败，未提交任务。"
                                                        scope.launch { viewModel.transitionTask(current.copy(status = TaskStatus.Attaching), TaskEvent.Fail("prepare_failed")) }
                                                    },
                                                )
                                            } ?: run { busy = false; pageStatus = "网页适配器尚未就绪。" }
                                        },
                                        onFailure = { busy = false; pageStatus = it.message ?: "任务状态更新失败" },
                                    )
                                }
                            }) { Text("填写并核对") }
                        }
                        if (task.status == TaskStatus.ReadyToSubmit) {
                            Button(onClick = { askSubmit = true }) { Text("确认提交") }
                        }
                        if (task.status == TaskStatus.WaitingResult || task.status == TaskStatus.Capturing || task.status == TaskStatus.ResultSaveFailed) {
                            Button(enabled = !busy, onClick = {
                                scope.launch {
                                    val current = when (task.status) {
                                        TaskStatus.WaitingResult -> viewModel.transitionTask(task, TaskEvent.ResultFound).getOrNull()
                                        TaskStatus.ResultSaveFailed -> viewModel.transitionTask(task, TaskEvent.RetryCapture).getOrNull()
                                        else -> task
                                    }
                                    if (current == null) { pageStatus = "无法恢复图片读取状态"; return@launch }
                                    busy = true
                                    val baseline = current.baselineAssistantTurn ?: task.baselineAssistantTurn
                                    if (baseline == null) {
                                        busy = false
                                        pageStatus = "缺少网页结果基线；不会重新提交生图。"
                                    } else {
                                        adapter?.captureResult(current, baseline) { captured ->
                                            busy = false
                                            pageStatus = if (captured.isSuccess) "正在读取本轮新图片…" else (captured.exceptionOrNull()?.message ?: "图片读取失败，可重试读取")
                                        } ?: run { busy = false; pageStatus = "网页适配器尚未就绪。" }
                                    }
                                }
                            }) { Text(if (task.status == TaskStatus.ResultSaveFailed) "重试保存图片" else "检查并回传图片") }
                        }
                    }
                }
            }
        }
        AndroidView(
            modifier = Modifier.weight(1f),
            factory = { createMirrorWebView(context, url, task, attachmentUris, ::handleBridgeMessage, { adapter = it }, { webView = it }, { pageStatus = it }) },
            update = { view ->
                if (view.url != url) view.loadUrl(url)
                view.webChromeClient = MirrorChromeClient(attachmentUris)
            },
        )
    }

    if (askSubmit && task != null) {
        AlertDialog(
            onDismissRequest = { askSubmit = false },
            title = { Text("确认提交生图") },
            text = { Text("将把当前提示词和 ${task.referenceCount} 张参考图提交到 ChatOpens。提交后不会自动重复发送。") },
            confirmButton = {
                TextButton(onClick = {
                    askSubmit = false
                    val state = pageState
                    if (state == null || ChatOpensCommandPolicy.commandsFor(state, task) != listOf(ChatOpensCommand.Send)) {
                        pageStatus = "网页状态未通过发送核验；没有提交。"
                        return@TextButton
                    }
                    busy = true
                    val baseline = state.assistantTurnCount.toString()
                    val attempt = task.copy(status = TaskStatus.ReadyToSubmit)
                    scope.launch {
                        val submitting = viewModel.transitionTask(attempt, TaskEvent.BeginSubmission(java.util.UUID.randomUUID().toString(), baseline))
                        submitting.fold(
                            onSuccess = { saved ->
                                adapter?.submitOnce(saved) { sent ->
                                    busy = false
                                    if (sent.isSuccess) {
                                        pageStatus = "已提交，正在等待网页图片。"
                                        scope.launch {
                                            viewModel.transitionTask(saved, TaskEvent.SubmissionAccepted)
                                            adapter?.waitForResult(saved, baseline) { result ->
                                                pageStatus = if (result.isSuccess) "已发现本轮回复，正在读取图片。" else (result.exceptionOrNull()?.message ?: "图片仍未就绪；可手动检查原会话。")
                                            }
                                        }
                                    } else {
                                        pageStatus = sent.exceptionOrNull()?.message ?: "提交结果不确定，请检查网页；不会自动重发。"
                                        scope.launch { viewModel.transitionTask(saved, TaskEvent.SubmissionUnconfirmed) }
                                    }
                                } ?: run {
                                    busy = false
                                    pageStatus = "网页适配器尚未就绪；提交状态需要检查。"
                                    viewModel.transitionTask(saved, TaskEvent.SubmissionUnconfirmed)
                                }
                            },
                            onFailure = { busy = false; pageStatus = it.message ?: "任务无法提交" },
                        )
                    }
                }) { Text("提交一次") }
            },
            dismissButton = { TextButton(onClick = { askSubmit = false }) { Text("取消") } },
        )
    }

    DisposableEffect(webView) {
        onDispose { webView?.stopLoading() }
    }
}

private fun createMirrorWebView(
    context: Context,
    url: String,
    task: GenerationTask?,
    attachmentUris: Array<Uri>,
    onMessage: (Result<ParsedBridgeMessage>) -> Unit,
    onAdapterReady: (ChatOpensAdapter) -> Unit,
    onWebViewReady: (WebView) -> Unit,
    onStatus: (String) -> Unit,
): WebView = WebView(context).apply {
    settings.javaScriptEnabled = true
    settings.domStorageEnabled = true
    settings.allowFileAccess = false
    settings.allowContentAccess = true
    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
    settings.safeBrowsingEnabled = true
    val currentAdapter = ChatOpensAdapter(this, task?.id, onMessage)
    webChromeClient = MirrorChromeClient(attachmentUris)
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
        val listener = WebViewCompat.WebMessageListener { _, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame, _ ->
            if (isMainFrame) {
                currentAdapter.acceptMessage(URI(sourceOrigin.toString()), message.data ?: "")
            }
        }
        WebViewCompat.addWebMessageListener(this, "huajingApp", MirrorDomainPolicy.allowedOriginRules(), listener)
    } else {
        onStatus("当前 Android System WebView 不支持安全网页通道，自动生图已禁用。")
    }
    webViewClient = object : MirrorWebViewClient(
        onBlocked = { host -> onStatus("已阻止跳转到不允许的网址：$host") },
        onPageFailure = onStatus,
    ) {
        override fun onPageFinished(view: WebView, finishedUrl: String) {
            if (runCatching { MirrorDomainPolicy.isAllowed(URI(finishedUrl)) }.getOrDefault(false).not()) return
            val adapterJs = context.assets.open("chatopens/adapter.js").bufferedReader().use { it.readText() }
            view.evaluateJavascript(adapterJs) {
                if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                    onAdapterReady(currentAdapter)
                    onStatus(if (task == null) "镜像页面已打开。请登录或创建任务。" else "镜像页面已打开。请核对任务后确认提交。")
                }
            }
        }
    }
    CookieManager.getInstance().setAcceptCookie(true)
    loadUrl(url)
    onWebViewReady(this)
}

private fun Map<String, Any?>.toPageState() = PageState(
    loginRequired = this["loginRequired"] as? Boolean ?: false,
    mode = this["mode"] as? String,
    composerReady = this["composerReady"] as? Boolean ?: false,
    promptMatches = this["promptMatches"] as? Boolean ?: false,
    sendEnabled = this["sendEnabled"] as? Boolean ?: false,
    attachmentCount = (this["attachmentCount"] as? Number)?.toInt() ?: 0,
    assistantTurnCount = (this["assistantTurnCount"] as? Number)?.toInt() ?: 0,
    generationActive = this["generationActive"] as? Boolean ?: false,
)

private fun handleResultChunk(
    message: ParsedBridgeMessage,
    expectedTaskId: String?,
    assembler: ResultTransferAssembler,
    completed: Set<String>,
    viewModel: WorkbenchViewModel,
    scope: kotlinx.coroutines.CoroutineScope,
    onFailure: (String) -> Unit,
    onSaved: (String) -> Unit,
) {
    val taskId = message.taskId ?: return
    val deliveryId = message.fields["deliveryId"] as? String ?: return
    if (expectedTaskId != taskId || deliveryId in completed) return
    val base64 = message.fields["base64"] as? String ?: return
    val mimeType = message.fields["mimeType"] as? String ?: return
    val index = (message.fields["index"] as? Number)?.toInt() ?: return
    val total = (message.fields["total"] as? Number)?.toInt() ?: return
    val appendResult = runCatching { assembler.append(taskId, deliveryId, index, total, mimeType, base64) }
    appendResult.exceptionOrNull()?.let { error ->
        assembler.discard(taskId, deliveryId)
        onFailure(error.message ?: "图片回传数据无效；可重新检查原会话。")
        return
    }
    val transfer = runCatching { assembler.finish(taskId, deliveryId) }.getOrNull() ?: return
    scope.launch {
        var current = viewModel.taskToSubmit.value?.takeIf { it.id == taskId }
        val waiting = current
        if (waiting?.status == TaskStatus.WaitingResult) {
            current = viewModel.transitionTask(waiting, TaskEvent.ResultFound).getOrNull()
        }
        val capturing = current?.takeIf { it.id == taskId }
        if (capturing?.status != TaskStatus.Capturing) {
            transfer.tempFile.delete()
            return@launch
        }
        runCatching {
            withContext(Dispatchers.IO) {
                viewModel.saveResult(taskId, deliveryId, transfer.tempFile.readBytes(), transfer.mimeType)
            }
        }
            .onSuccess { onSaved(deliveryId) }
            .onFailure {
                val current = viewModel.taskToSubmit.value
                if (current?.status == TaskStatus.Capturing) viewModel.transitionTask(current, TaskEvent.ResultSaveFailed("save_failed"))
                onFailure(it.message ?: "图片保存失败；可重试读取原结果。")
            }
        transfer.tempFile.delete()
    }
}
