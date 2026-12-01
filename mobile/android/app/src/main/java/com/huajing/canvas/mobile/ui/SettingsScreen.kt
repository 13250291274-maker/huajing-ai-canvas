package com.huajing.canvas.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

private val mirrorHosts = listOf(
    "https://www.chatopens.ai/" to "ChatOpens · ai",
    "https://www.chatopens.com/" to "ChatOpens · com",
    "https://www.chatopens.net/" to "ChatOpens · net",
    "https://www.chatopens.vip/" to "ChatOpens · vip",
)

@Composable
fun SettingsScreen(selectedMirror: String, onMirrorSelected: (String) -> Unit, onClearLogin: () -> Unit, onBack: () -> Unit) {
    Column(modifier = Modifier.fillMaxSize().padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("设置")
        Text("ChatOpens 镜像网址")
        mirrorHosts.forEach { (url, label) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = selectedMirror == url, onClick = { onMirrorSelected(url) })
                Text(label)
            }
        }
        Text("登录状态只保存在此应用的网页会话中。")
        Button(onClick = onClearLogin) { Text("清除此应用的镜像登录状态") }
        TextButton(onClick = onBack) { Text("返回") }
    }
}
