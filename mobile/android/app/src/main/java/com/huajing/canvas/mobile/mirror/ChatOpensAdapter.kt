package com.huajing.canvas.mobile.mirror

import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import com.huajing.canvas.mobile.domain.GenerationTask
import com.huajing.canvas.mobile.domain.TaskStatus
import org.json.JSONObject

class ChatOpensAdapter(
    private val webView: WebView,
    activeTaskId: String?,
    private val onMessage: (Result<ParsedBridgeMessage>) -> Unit,
) {
    private val bridge = MirrorMessageBridge(activeTaskId)
    private val mainHandler = Handler(Looper.getMainLooper())

    fun acceptMessage(origin: java.net.URI, json: String) = onMessage(bridge.onMessage(origin, json))

    fun inspect(task: GenerationTask?, callback: (Result<PageState>) -> Unit) {
        val expression = if (task == null) {
            "window.__huajingChatOpens?.inspect() || null"
        } else {
            "window.__huajingChatOpens?.inspectTask(${JSONObject.quote(task.id)},${JSONObject.quote(task.prompt)},${task.referenceCount}) || null"
        }
        evaluate(expression) { raw -> callback(parsePageState(raw)) }
    }

    fun prepare(task: GenerationTask, callback: (Result<PageState>) -> Unit) {
        val expression = "window.__huajingChatOpens?.prepare(${JSONObject.quote(task.id)},${JSONObject.quote(task.prompt)},${task.referenceCount}) || null"
        evaluate(expression) { raw ->
            val result = runCatching { JSONObject(raw ?: "null") }
            if (result.isFailure || result.getOrNull()?.optBoolean("ok") != true) {
                callback(Result.failure(IllegalStateException(result.getOrNull()?.optString("error") ?: "网页输入框无法准备")))
            } else {
                pollReady(task, System.currentTimeMillis() + PREPARE_TIMEOUT_MS, callback)
            }
        }
    }

    fun submitOnce(task: GenerationTask, callback: (Result<Unit>) -> Unit) {
        require(task.status == TaskStatus.Submitting) { "发送前必须先保存提交状态" }
        inspect(task) { stateResult ->
            stateResult.fold(
                onSuccess = { state ->
                    if (ChatOpensCommandPolicy.commandsFor(state, task) != listOf(ChatOpensCommand.Send)) {
                        callback(Result.failure(IllegalStateException("网页尚未通过发送前检查")))
                    } else {
                        val expression = "window.__huajingChatOpens?.submitOnce(${JSONObject.quote(task.id)},${JSONObject.quote(task.prompt)},${task.referenceCount}) || null"
                        evaluate(expression) { raw ->
                            val accepted = runCatching { JSONObject(raw ?: "null").optBoolean("ok") }.getOrDefault(false)
                            if (accepted) callback(Result.success(Unit))
                            else callback(Result.failure(IllegalStateException("网页拒绝提交，任务不会自动重发")))
                        }
                    }
                },
                onFailure = { callback(Result.failure(it)) },
            )
        }
    }

    fun captureResult(task: GenerationTask, baselineAssistantTurn: String, callback: (Result<Unit>) -> Unit) {
        val expression = "window.__huajingChatOpens?.capture(${JSONObject.quote(task.id)},${JSONObject.quote(baselineAssistantTurn)}); 'started'"
        evaluate(expression) { raw ->
            if (raw == "\"started\"") callback(Result.success(Unit))
            else callback(Result.failure(IllegalStateException("网页结果抓取未启动")))
        }
    }

    fun waitForResult(task: GenerationTask, baselineAssistantTurn: String, callback: (Result<Unit>) -> Unit) {
        val baseline = baselineAssistantTurn.toIntOrNull()
        if (baseline == null) {
            callback(Result.failure(IllegalStateException("网页结果基线无效；不会重新提交任务。")))
            return
        }
        val deadline = System.currentTimeMillis() + RESULT_TIMEOUT_MS
        var settledPolls = 0
        fun poll() {
            inspect(task) { result ->
                result.fold(
                    onSuccess = { state ->
                        if (state.assistantTurnCount > baseline && !state.generationActive) settledPolls++ else settledPolls = 0
                        when {
                            settledPolls >= SETTLED_POLLS_REQUIRED -> captureResult(task, baselineAssistantTurn, callback)
                            System.currentTimeMillis() >= deadline -> callback(Result.failure(IllegalStateException("仍未发现已完成的网页图片；可检查原会话，不会重新提交。")))
                            else -> mainHandler.postDelayed(::poll, POLL_INTERVAL_MS)
                        }
                    },
                    onFailure = {
                        if (System.currentTimeMillis() >= deadline) callback(Result.failure(it))
                        else mainHandler.postDelayed(::poll, POLL_INTERVAL_MS)
                    },
                )
            }
        }
        poll()
    }

    private fun pollReady(task: GenerationTask, deadline: Long, callback: (Result<PageState>) -> Unit) {
        inspect(task) { stateResult ->
            stateResult.onSuccess { state ->
                if (ChatOpensCommandPolicy.commandsFor(state, task).isNotEmpty()) {
                    callback(Result.success(state))
                } else if (System.currentTimeMillis() < deadline) {
                    mainHandler.postDelayed({ pollReady(task, deadline, callback) }, POLL_INTERVAL_MS)
                } else {
                    callback(Result.failure(IllegalStateException("提示词或参考图未能在网页中核实")))
                }
            }.onFailure { callback(Result.failure(it)) }
        }
    }

    private fun evaluate(expression: String, callback: (String?) -> Unit) {
        webView.evaluateJavascript(expression) { value -> callback(value?.takeUnless { it == "null" }) }
    }

    private fun parsePageState(raw: String?): Result<PageState> = runCatching {
        val json = JSONObject(requireNotNull(raw) { "网页适配器尚未就绪" })
        PageState(
            loginRequired = json.optBoolean("loginRequired", true),
            mode = json.optString("mode").takeIf(String::isNotBlank),
            composerReady = json.optBoolean("composerReady"),
            promptMatches = json.optBoolean("promptMatches"),
            sendEnabled = json.optBoolean("sendEnabled"),
            attachmentCount = json.optInt("attachmentCount"),
            assistantTurnCount = json.optInt("assistantTurnCount"),
            generationActive = json.optBoolean("generationActive"),
        )
    }

    companion object {
        private const val PREPARE_TIMEOUT_MS = 45_000L
        private const val RESULT_TIMEOUT_MS = 5 * 60_000L
        private const val SETTLED_POLLS_REQUIRED = 3
        private const val POLL_INTERVAL_MS = 750L
    }
}
