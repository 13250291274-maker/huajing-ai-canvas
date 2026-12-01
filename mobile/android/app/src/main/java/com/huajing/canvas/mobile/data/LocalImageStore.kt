package com.huajing.canvas.mobile.data

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.UUID

data class StoredImage(
    val id: String,
    val relativePath: String,
    val mimeType: String,
    val byteCount: Long,
    val sha256: String,
    val width: Int,
    val height: Int,
)

class LocalImageStore(private val context: Context) {
    fun importUri(uri: Uri): StoredImage {
        val folder = File(context.filesDir, ATTACHMENT_DIRECTORY).apply { mkdirs() }
        val temp = File(folder, ".${UUID.randomUUID()}.tmp")
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0L
        try {
            val input = requireNotNull(context.contentResolver.openInputStream(uri)) { "无法读取所选图片" }
            input.use { source ->
                FileOutputStream(temp).use { output ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val read = source.read(buffer)
                        if (read < 0) break
                        count += read
                        require(count <= MAX_IMAGE_BYTES) { "图片超过 64 MiB 限制" }
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                    }
                }
            }
            val mimeType = detectMimeType(temp)
            require(context.contentResolver.getType(uri).let { it == null || it == mimeType }) { "图片格式与文件类型不一致" }
            return finishFile(temp, folder, mimeType, count, digest.digest().toHex())
        } catch (error: Throwable) {
            temp.delete()
            throw error
        }
    }

    fun saveResult(bytes: ByteArray, mimeType: String): StoredImage {
        require(bytes.size <= MAX_IMAGE_BYTES) { "图片超过 64 MiB 限制" }
        val folder = File(context.filesDir, RESULT_DIRECTORY).apply { mkdirs() }
        val temp = File(folder, ".${UUID.randomUUID()}.tmp")
        try {
            FileOutputStream(temp).use { it.write(bytes) }
            val detected = detectMimeType(temp)
            require(detected == mimeType) { "结果图片格式与 MIME 类型不一致" }
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
            return finishFile(temp, folder, mimeType, bytes.size.toLong(), digest)
        } catch (error: Throwable) {
            temp.delete()
            throw error
        }
    }

    fun delete(relativePath: String) {
        val root = context.filesDir.canonicalFile
        val file = File(root, relativePath).canonicalFile
        require(file.toPath().startsWith(root.toPath())) { "图片路径越界" }
        require(relativePath.startsWith("$ATTACHMENT_DIRECTORY/") || relativePath.startsWith("$RESULT_DIRECTORY/")) {
            "不允许删除此目录中的文件"
        }
        file.delete()
    }

    fun open(relativePath: String) = FileInputStream(resolve(relativePath))

    fun resolve(relativePath: String): File {
        val root = context.filesDir.canonicalFile
        val file = File(root, relativePath).canonicalFile
        require(file.toPath().startsWith(root.toPath())) { "图片路径越界" }
        require(relativePath.startsWith("$ATTACHMENT_DIRECTORY/") || relativePath.startsWith("$RESULT_DIRECTORY/")) {
            "图片路径不在应用图片目录中"
        }
        return file
    }

    private fun finishFile(temp: File, folder: File, mimeType: String, count: Long, sha256: String): StoredImage {
        val extension = when (mimeType) {
            "image/png" -> "png"
            "image/jpeg" -> "jpg"
            "image/webp" -> "webp"
            else -> error("不支持的图片格式")
        }
        val id = UUID.randomUUID().toString()
        val destination = File(folder, "$id.$extension")
        check(temp.renameTo(destination)) { "保存图片文件失败" }
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(destination.absolutePath, options)
        return StoredImage(
            id = id,
            relativePath = "${folder.name}/${destination.name}",
            mimeType = mimeType,
            byteCount = count,
            sha256 = sha256,
            width = options.outWidth,
            height = options.outHeight,
        )
    }

    private fun detectMimeType(file: File): String {
        val header = ByteArray(12)
        val count = file.inputStream().use { it.read(header) }
        return when {
            count >= 8 && header.take(8).toByteArray().contentEquals(PNG_SIGNATURE) -> "image/png"
            count >= 3 && header[0] == 0xff.toByte() && header[1] == 0xd8.toByte() && header[2] == 0xff.toByte() -> "image/jpeg"
            count >= 12 && String(header, 0, 4, Charsets.US_ASCII) == "RIFF" && String(header, 8, 4, Charsets.US_ASCII) == "WEBP" -> "image/webp"
            else -> error("文件内容不是受支持的图片")
        }
    }

    private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }

    companion object {
        const val MAX_IMAGE_BYTES = 64L * 1024 * 1024
        const val ATTACHMENT_DIRECTORY = "task-attachments"
        const val RESULT_DIRECTORY = "results"
        private val PNG_SIGNATURE = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
    }
}
