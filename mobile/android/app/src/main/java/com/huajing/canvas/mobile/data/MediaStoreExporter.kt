package com.huajing.canvas.mobile.data

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File

data class ExportResult(val uri: Uri, val displayName: String)

class MediaStoreExporter(context: Context, private val imageStore: LocalImageStore) {
    private val appContext = context.applicationContext

    fun save(image: SavedImageEntity): ExportResult {
        require(image.mimeType in SUPPORTED_MIME_TYPES) { "不支持的图片格式" }
        val source = imageStore.resolve(image.relativePath)
        require(source.isFile) { "作品图片不存在" }
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P) {
            check(appContext.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                "需要授予存储权限才能保存到手机相册"
            }
        }

        val extension = image.mimeType.substringAfter('/')
        val displayName = "Huajing-${image.createdAt}-${image.id}.$extension"
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, displayName)
            put(MediaStore.Images.Media.MIME_TYPE, image.mimeType)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Huajing")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            } else {
                val directory = File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                    "Huajing",
                ).apply { mkdirs() }
                put(MediaStore.Images.Media.DATA, File(directory, displayName).absolutePath)
            }
        }
        val uri = requireNotNull(appContext.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)) {
            "无法创建相册图片"
        }
        try {
            appContext.contentResolver.openOutputStream(uri, "w").use { output ->
                requireNotNull(output) { "无法写入相册图片" }
                source.inputStream().use { it.copyTo(output) }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                appContext.contentResolver.update(uri, ContentValues().apply {
                    put(MediaStore.Images.Media.IS_PENDING, 0)
                }, null, null)
            }
            return ExportResult(uri, displayName)
        } catch (error: Throwable) {
            appContext.contentResolver.delete(uri, null, null)
            throw error
        }
    }

    fun shareUri(image: SavedImageEntity): Uri {
        require(image.mimeType in SUPPORTED_MIME_TYPES) { "不支持的图片格式" }
        return FileProvider.getUriForFile(
            appContext,
            "${appContext.packageName}.results",
            imageStore.resolve(image.relativePath),
        )
    }

    private companion object {
        val SUPPORTED_MIME_TYPES = setOf("image/png", "image/jpeg", "image/webp")
    }
}
