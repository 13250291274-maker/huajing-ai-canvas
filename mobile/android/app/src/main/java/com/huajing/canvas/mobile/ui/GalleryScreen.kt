package com.huajing.canvas.mobile.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.huajing.canvas.mobile.data.SavedImageEntity
import java.io.File

@Composable
fun GalleryScreen(
    images: List<SavedImageEntity>,
    onBack: () -> Unit,
    resolveImage: suspend (String) -> File,
    onSaveToGallery: (SavedImageEntity) -> Unit,
    onShare: (SavedImageEntity) -> Unit,
) {
    var preview by remember { mutableStateOf<SavedImageEntity?>(null) }
    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Text("作品库")
        TextButton(onClick = onBack) { Text("返回") }
        if (images.isEmpty()) {
            Text("生成的图片会保存在这里。", modifier = Modifier.padding(top = 24.dp))
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(images, key = { it.id }) { image ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            StoredImagePreview(
                                relativePath = image.relativePath,
                                contentDescription = "生成图片预览",
                                resolveImage = resolveImage,
                                modifier = Modifier.clickable { preview = image },
                            )
                            Text("${image.mimeType} · ${image.deliveryId}")
                            Text("任务 ${image.taskId}")
                            androidx.compose.foundation.layout.Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                TextButton(onClick = { onSaveToGallery(image) }) { Text("保存到手机相册") }
                                TextButton(onClick = { onShare(image) }) { Text("分享") }
                            }
                        }
                    }
                }
            }
        }
    }
    preview?.let { image ->
        AlertDialog(
            onDismissRequest = { preview = null },
            title = { Text("生成图片") },
            text = {
                StoredImagePreview(
                    relativePath = image.relativePath,
                    contentDescription = "生成图片大图预览",
                    resolveImage = resolveImage,
                )
            },
            confirmButton = { TextButton(onClick = { preview = null }) { Text("关闭") } },
        )
    }
}
