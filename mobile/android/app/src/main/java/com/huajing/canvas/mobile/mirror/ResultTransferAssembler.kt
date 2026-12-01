package com.huajing.canvas.mobile.mirror

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.Base64
import java.util.UUID

enum class TransferStatus { Accepted, Duplicate }

data class CompletedTransfer(val tempFile: File, val mimeType: String)

class ResultTransferAssembler(private val tempDirectory: File) {
    private data class Transfer(
        val total: Int,
        val mimeType: String,
        val chunks: MutableMap<Int, ByteArray> = mutableMapOf(),
        var byteCount: Long = 0,
    )

    private val transfers = mutableMapOf<Pair<String, String>, Transfer>()

    @Synchronized
    fun append(taskId: String, deliveryId: String, index: Int, total: Int, mimeType: String, base64: String): TransferStatus {
        require(taskId.isNotBlank() && deliveryId.isNotBlank()) { "回传任务编号无效" }
        require(total in 1..MAX_CHUNKS && index in 0 until total) { "回传分块序号无效" }
        require(mimeType in SUPPORTED_MIME_TYPES) { "不支持的图片类型" }
        require(base64.length <= MAX_BASE64_CHUNK_LENGTH) { "回传分块超过限制" }
        val decoded = try { Base64.getDecoder().decode(base64) } catch (_: IllegalArgumentException) {
            error("回传分块不是有效的 Base64")
        }
        require(decoded.size <= MAX_CHUNK_BYTES) { "回传分块超过限制" }
        val key = taskId to deliveryId
        val transfer = transfers.getOrPut(key) { Transfer(total, mimeType) }
        require(transfer.total == total && transfer.mimeType == mimeType) { "回传分块信息不一致" }
        val old = transfer.chunks[index]
        if (old != null) {
            require(old.contentEquals(decoded)) { "重复回传分块内容不一致" }
            return TransferStatus.Duplicate
        }
        require(transfer.byteCount + decoded.size <= MAX_IMAGE_BYTES) { "结果图片超过 64 MiB 限制" }
        transfer.chunks[index] = decoded
        transfer.byteCount += decoded.size
        return TransferStatus.Accepted
    }

    @Synchronized
    fun finish(taskId: String, deliveryId: String): CompletedTransfer {
        val key = taskId to deliveryId
        val transfer = requireNotNull(transfers[key]) { "回传任务不存在" }
        require(transfer.chunks.size == transfer.total) { "回传图片缺少分块" }
        val output = ByteArrayOutputStream(transfer.byteCount.toInt())
        repeat(transfer.total) { index -> output.write(requireNotNull(transfer.chunks[index])) }
        tempDirectory.mkdirs()
        val tempFile = File(tempDirectory, "transfer-${UUID.randomUUID()}.tmp")
        FileOutputStream(tempFile).use { output.writeTo(it) }
        transfers.remove(key)
        return CompletedTransfer(tempFile, transfer.mimeType)
    }

    @Synchronized
    fun discard(taskId: String, deliveryId: String) { transfers.remove(taskId to deliveryId) }

    companion object {
        const val MAX_CHUNK_BYTES = 256 * 1024
        const val MAX_IMAGE_BYTES = 64L * 1024 * 1024
        const val MAX_BASE64_CHUNK_LENGTH = 4 * ((MAX_CHUNK_BYTES + 2) / 3)
        const val MAX_CHUNKS = (MAX_IMAGE_BYTES / MAX_CHUNK_BYTES).toInt()
        private val SUPPORTED_MIME_TYPES = setOf("image/png", "image/jpeg", "image/webp")
    }
}
