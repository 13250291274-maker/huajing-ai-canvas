package com.huajing.canvas.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.huajing.canvas.mobile.data.GenerationTaskEntity
import com.huajing.canvas.mobile.data.SavedImageEntity
import java.io.File

@Composable
fun TaskMessageCard(
    task: GenerationTaskEntity,
    images: List<SavedImageEntity> = emptyList(),
    resolveImage: suspend (String) -> File = { error("图片仓储未连接") },
    onResume: (GenerationTaskEntity) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val (label, color) = when (task.status) {
        "Completed" -> "已完成" to MaterialTheme.colorScheme.primary
        "Failed" -> "生成失败" to MaterialTheme.colorScheme.error
        "ResultSaveFailed" -> "图片已生成，保存失败；可重试保存" to MaterialTheme.colorScheme.error
        "SubmissionUncertain" -> "发送状态待核查；请检查原会话，不会自动重发" to MaterialTheme.colorScheme.tertiary
        "WaitingResult" -> "等待网页生成结果" to MaterialTheme.colorScheme.secondary
        "Submitting" -> "正在提交" to MaterialTheme.colorScheme.secondary
        else -> "准备任务" to MaterialTheme.colorScheme.secondary
    }
    Card(modifier = modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(task.prompt, style = MaterialTheme.typography.bodyLarge)
                Text(task.aspectRatio)
            }
            Text(label, color = color, style = MaterialTheme.typography.labelMedium)
            images.forEach { image ->
                StoredImagePreview(
                    relativePath = image.relativePath,
                    contentDescription = "已生成图片",
                    resolveImage = resolveImage,
                )
            }
            if (task.status != "Completed") {
                Button(onClick = { onResume(task) }) {
                    Text(if (task.status == "Draft" || task.status == "Failed") "继续任务" else "检查任务")
                }
            }
        }
    }
}
