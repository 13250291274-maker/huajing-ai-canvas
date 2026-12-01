package com.huajing.canvas.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.huajing.canvas.mobile.data.GenerationTaskEntity
import com.huajing.canvas.mobile.data.SavedImageEntity
import java.io.File

@Composable
fun ConversationScreen(
    tasks: List<GenerationTaskEntity>,
    images: List<SavedImageEntity> = emptyList(),
    resolveImage: suspend (String) -> File = { error("图片仓储未连接") },
    onResumeTask: (GenerationTaskEntity) -> Unit = {},
    modifier: Modifier = Modifier,
) {
    if (tasks.isEmpty()) {
        Column(modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Text("今天想创作什么？")
            Text("输入提示词，或添加参考图片", modifier = Modifier.padding(top = 8.dp))
        }
    } else {
        LazyColumn(modifier = modifier.fillMaxSize().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            items(tasks, key = { it.id }) { task -> TaskMessageCard(task, images.filter { it.taskId == task.id }, resolveImage, onResumeTask) }
        }
    }
}
