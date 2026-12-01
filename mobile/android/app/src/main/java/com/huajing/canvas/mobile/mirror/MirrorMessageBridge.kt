package com.huajing.canvas.mobile.mirror

import com.huajing.canvas.mobile.domain.MirrorDomainPolicy
import java.net.URI
import org.json.JSONObject

data class ParsedBridgeMessage(val type: String, val taskId: String?, val fields: Map<String, Any?>)

object PageErrorCodePolicy {
    private val allowedCodes = setOf("result_image_not_found", "image_fetch_failed", "unsupported_image_type")

    fun isAllowed(code: String) = code in allowedCodes
}

class MirrorMessageBridge(private val activeTaskId: String?) {
    fun onMessage(origin: URI, json: String): Result<ParsedBridgeMessage> = runCatching {
        require(MirrorDomainPolicy.isAllowed(origin)) { "网页消息来源不在允许范围" }
        require(json.toByteArray(Charsets.UTF_8).size <= MAX_MESSAGE_BYTES) { "网页消息超过限制" }
        val objectValue = JSONObject(json)
        val type = objectValue.getString("type")
        val taskId = objectValue.optString("taskId").takeIf(String::isNotBlank)
        val allowed = when (type) {
            "pageState" -> setOf("type", "taskId", "loginRequired", "mode", "composerReady", "promptMatches", "sendEnabled", "attachmentCount", "assistantTurnCount", "generationActive")
            "uploadState" -> setOf("type", "taskId", "uploadedCount", "expectedCount", "complete")
            "promptState" -> setOf("type", "taskId", "matches", "length")
            "sendState" -> setOf("type", "taskId", "accepted", "assistantTurnKey")
            "resultChunk" -> setOf("type", "taskId", "deliveryId", "mimeType", "index", "total", "base64")
            "pageError" -> setOf("type", "taskId", "code")
            else -> error("未知网页消息类型")
        }
        val keys = objectValue.keys().asSequence().toSet()
        require(keys.all { it in allowed }) { "网页消息包含未允许字段" }
        require(activeTaskId == null || taskId == activeTaskId || type == "pageState") { "网页消息任务编号不匹配" }
        if (type == "pageError") {
            require(PageErrorCodePolicy.isAllowed(objectValue.getString("code"))) { "网页返回了未知错误代码" }
        }
        if (type == "resultChunk") {
            require(objectValue.getString("base64").length <= MAX_BASE64_CHUNK_CHARS) { "图片分块超过限制" }
        }
        val fields = buildMap { keys.filter { it != "type" && it != "taskId" }.forEach { put(it, objectValue.get(it)) } }
        ParsedBridgeMessage(type, taskId, fields)
    }

    companion object {
        const val MAX_MESSAGE_BYTES = 384 * 1024
        const val MAX_BASE64_CHUNK_CHARS = ResultTransferAssembler.MAX_BASE64_CHUNK_LENGTH
    }
}
