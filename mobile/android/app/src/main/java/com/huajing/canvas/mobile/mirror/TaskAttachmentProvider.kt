package com.huajing.canvas.mobile.mirror

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

class TaskAttachmentProvider : FileProvider() {
    companion object {
        fun urisFor(context: Context, files: List<File>): Array<Uri> {
            val directory = File(context.filesDir, "task-attachments").canonicalFile
            return files.map { file ->
                val canonical = file.canonicalFile
                require(canonical.toPath().startsWith(directory.toPath()) && canonical.isFile) { "参考图不在任务图片目录中" }
                getUriForFile(context, "${context.packageName}.taskattachments", canonical)
            }.toTypedArray()
        }
    }
}
