package com.huajing.canvas.mobile.ui

import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp

@Composable
fun PromptComposer(
    prompt: String,
    references: List<Uri>,
    onPromptChange: (String) -> Unit,
    onPickImages: () -> Unit,
    onAspectRatioChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onOpenPromptLibrary: () -> Unit,
    canSubmit: Boolean = true,
) {
    var ratioMenu by remember { mutableStateOf(false) }
    var ratio by remember { mutableStateOf("自适应") }
    Column(modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
        OutlinedTextField(
            value = prompt,
            onValueChange = onPromptChange,
            modifier = Modifier.fillMaxWidth().testTag("prompt-input"),
            placeholder = { Text("描述你想生成的图片") },
            minLines = 2,
            maxLines = 5,
        )
        if (references.isNotEmpty()) {
            Text("已选参考图 ${references.size} 张", modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp))
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Row {
                TextButton(onClick = onPickImages, enabled = canSubmit) { Text("＋ 图片") }
                TextButton(onClick = onOpenPromptLibrary) { Text("提示词库") }
                TextButton(onClick = { ratioMenu = true }) { Text(ratio) }
                DropdownMenu(expanded = ratioMenu, onDismissRequest = { ratioMenu = false }) {
                    listOf("自适应", "1:1", "3:4", "4:3", "9:16", "16:9").forEach { item ->
                        DropdownMenuItem(text = { Text(item) }, onClick = {
                            ratio = item
                            ratioMenu = false
                            onAspectRatioChange(item)
                        })
                    }
                }
            }
            Button(onClick = onSubmit, enabled = prompt.isNotBlank() && canSubmit) { Text("生成") }
        }
    }
}
