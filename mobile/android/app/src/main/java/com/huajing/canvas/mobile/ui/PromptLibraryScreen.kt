package com.huajing.canvas.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.huajing.canvas.mobile.data.PromptEntry
import com.huajing.canvas.mobile.data.PromptRecipe
import kotlinx.coroutines.flow.Flow

private val promptGoals = listOf(
    "全部" to null,
    "商品图" to "product",
    "背景场景" to "scene",
    "包装文字" to "text",
    "参考图改造" to "reference",
    "人像修图" to "portrait",
    "扩图修复" to "repair",
)

private val promptViews = listOf("找词", "收藏", "最近", "自建", "配方")

@Composable
fun PromptLibraryScreen(
    search: (String, String?) -> Flow<List<PromptEntry>>,
    recipes: () -> Flow<List<PromptRecipe>>,
    onAppend: (PromptEntry) -> Unit,
    onReplace: (PromptEntry) -> Unit,
    onFavorite: (PromptEntry, Boolean) -> Unit,
    onSaveCustom: (String, String) -> Unit,
    onSaveRecipe: (String, List<String>) -> Unit,
    onApplyRecipe: (PromptRecipe) -> Unit,
    onBack: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var goal by remember { mutableStateOf<String?>(null) }
    var selectedView by remember { mutableStateOf("找词") }
    var selectedPromptIds by remember { mutableStateOf(emptySet<String>()) }
    var showCustomDialog by remember { mutableStateOf(false) }
    var showRecipeDialog by remember { mutableStateOf(false) }
    var customTitle by remember { mutableStateOf("") }
    var customPrompt by remember { mutableStateOf("") }
    var recipeTitle by remember { mutableStateOf("") }
    val entries by remember(query, goal) { search(query, goal) }.collectAsState(initial = emptyList())
    val recipeEntries by remember(recipes) { recipes() }.collectAsState(initial = emptyList())
    val visibleEntries = when (selectedView) {
        "收藏" -> entries.filter { it.favorite }
        "最近" -> entries.filter { it.lastUsedAt != null }
        "自建" -> entries.filter { it.custom }
        else -> entries
    }

    Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text("提示词库")
            TextButton(onClick = onBack) { Text("返回") }
        }
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            modifier = Modifier.fillMaxWidth().testTag("prompt-search"),
            placeholder = { Text("搜索要做的事，例如：换背景、包装文字别改") },
            singleLine = true,
        )
        LazyRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            items(promptViews) { view ->
                TextButton(onClick = { selectedView = view }) { Text(if (view == selectedView) "• $view" else view) }
            }
        }
        if (selectedView != "配方") {
            LazyRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                items(promptGoals) { (label, id) ->
                    TextButton(onClick = { goal = id }) { Text(if (goal == id) "• $label" else label) }
                }
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(if (selectedView == "找词") "按任务目标查找现有短语" else "${selectedView}短语")
                TextButton(onClick = { showCustomDialog = true }) { Text("＋ 新建") }
            }
            if (selectedPromptIds.isNotEmpty()) {
                Button(onClick = { showRecipeDialog = true }) { Text("保存为配方（${selectedPromptIds.size}）") }
            }
            if (visibleEntries.isEmpty()) {
                Column(modifier = Modifier.fillMaxSize().padding(18.dp), verticalArrangement = Arrangement.Center) {
                    Text(if (selectedView == "收藏") "还没有收藏的短语" else "没有匹配的词条")
                    Text("试试“换背景”“白底图”或“包装文字别改”。")
                }
            } else {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(visibleEntries, key = { it.id }) { entry ->
                        Card(modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(entry.title)
                                    Row {
                                        TextButton(onClick = { onFavorite(entry, !entry.favorite) }) { Text(if (entry.favorite) "★" else "☆") }
                                        TextButton(onClick = {
                                            selectedPromptIds = if (entry.id in selectedPromptIds) selectedPromptIds - entry.id else selectedPromptIds + entry.id
                                        }) { Text(if (entry.id in selectedPromptIds) "已选" else "配方＋") }
                                    }
                                }
                                Text(entry.usage.ifBlank { entry.prompt }, maxLines = 3)
                                Text(entry.prompt, maxLines = 4)
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(onClick = { onAppend(entry) }) { Text("追加") }
                                    TextButton(onClick = { onReplace(entry) }) { Text("替换") }
                                }
                            }
                        }
                    }
                }
            }
        } else if (recipeEntries.isEmpty()) {
            Text("还没有配方。先在短语列表选中多条内容，再保存为配方。", modifier = Modifier.padding(top = 24.dp))
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(recipeEntries, key = { it.id }) { recipe ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Row(modifier = Modifier.fillMaxWidth().padding(14.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                            Column {
                                Text(recipe.title)
                                Text("${recipe.promptIds.size} 条短语")
                            }
                            Button(onClick = { onApplyRecipe(recipe) }) { Text("填入") }
                        }
                    }
                }
            }
        }
    }

    if (showCustomDialog) {
        AlertDialog(
            onDismissRequest = { showCustomDialog = false },
            title = { Text("新建自定义短语") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = customTitle, onValueChange = { customTitle = it }, label = { Text("标题") })
                    OutlinedTextField(value = customPrompt, onValueChange = { customPrompt = it }, label = { Text("提示词内容") })
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    onSaveCustom(customTitle, customPrompt)
                    customTitle = ""
                    customPrompt = ""
                    showCustomDialog = false
                    selectedView = "自建"
                }, enabled = customTitle.isNotBlank() && customPrompt.isNotBlank()) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { showCustomDialog = false }) { Text("取消") } },
        )
    }

    if (showRecipeDialog) {
        AlertDialog(
            onDismissRequest = { showRecipeDialog = false },
            title = { Text("保存短语配方") },
            text = { OutlinedTextField(value = recipeTitle, onValueChange = { recipeTitle = it }, label = { Text("配方名称") }) },
            confirmButton = {
                TextButton(onClick = {
                    onSaveRecipe(recipeTitle, selectedPromptIds.toList())
                    recipeTitle = ""
                    selectedPromptIds = emptySet()
                    showRecipeDialog = false
                    selectedView = "配方"
                }, enabled = recipeTitle.isNotBlank()) { Text("保存") }
            },
            dismissButton = { TextButton(onClick = { showRecipeDialog = false }) { Text("取消") } },
        )
    }
}
