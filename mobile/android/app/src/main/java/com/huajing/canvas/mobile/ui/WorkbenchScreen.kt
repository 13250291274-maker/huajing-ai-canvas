package com.huajing.canvas.mobile.ui

import android.Manifest
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.huajing.canvas.mobile.data.MediaStoreExporter
import com.huajing.canvas.mobile.domain.RecoveryAction
import com.huajing.canvas.mobile.mirror.MirrorWebViewScreen
import com.huajing.canvas.mobile.mirror.MirrorSessionStore
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkbenchScreen(viewModel: WorkbenchViewModel) {
    val context = LocalContext.current
    val mirrorStore = remember(context) { MirrorSessionStore(context) }
    var route by remember { mutableStateOf("workbench") }
    var ratio by remember { mutableStateOf("自适应") }
    var mirrorUrl by remember { mutableStateOf(mirrorStore.selectedUrl()) }
    var showNewProject by remember { mutableStateOf(false) }
    var newProjectName by remember { mutableStateOf("") }
    var pendingGallerySave by remember { mutableStateOf<com.huajing.canvas.mobile.data.SavedImageEntity?>(null) }
    val projects by viewModel.projects.collectAsState()
    val activeProject by viewModel.activeProject.collectAsState()
    val tasks by viewModel.tasks.collectAsState()
    val gallery by viewModel.gallery.collectAsState()
    val prompt by viewModel.prompt.collectAsState()
    val references by viewModel.references.collectAsState()
    val importingReferences by viewModel.isImportingReferences.collectAsState()
    val taskToSubmit by viewModel.taskToSubmit.collectAsState()
    val lastError by viewModel.lastError.collectAsState()
    val drawerState = rememberDrawerState(DrawerValue.Closed)
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    val mediaExporter = remember(context, viewModel) { MediaStoreExporter(context, viewModel.imageStoreForMirror()) }
    val saveImage: (com.huajing.canvas.mobile.data.SavedImageEntity) -> Unit = { image ->
        scope.launch {
            runCatching { withContext(Dispatchers.IO) { mediaExporter.save(image) } }
                .onSuccess { snackbar.showSnackbar("图片已保存到手机相册。") }
                .onFailure { snackbar.showSnackbar(it.message ?: "保存到相册失败，可重试。") }
        }
    }
    val legacyStoragePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val image = pendingGallerySave
        pendingGallerySave = null
        if (granted && image != null) saveImage(image)
        else if (!granted) scope.launch { snackbar.showSnackbar("未获得存储权限，图片仍保存在应用作品库。") }
    }
    val pickImages = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(10)) { uris: List<Uri> ->
        viewModel.setReferences(uris)
    }

    LaunchedEffect(lastError) {
        if (!lastError.isNullOrBlank()) snackbar.showSnackbar(lastError!!)
    }

    ModalNavigationDrawer(
        drawerState = drawerState,
        drawerContent = {
            ProjectDrawer(
                projects = projects,
                activeProjectId = activeProject?.id,
                selectedRoute = route,
                onProjectSelected = { viewModel.selectProject(it); scope.launch { drawerState.close() }; route = "workbench" },
                onRouteSelected = { route = it; scope.launch { drawerState.close() } },
                onNewProject = { showNewProject = true; scope.launch { drawerState.close() } },
            )
        },
    ) {
        Scaffold(
            topBar = {
                TopAppBar(
                    title = { Text(activeProject?.name ?: "画境") },
                    navigationIcon = { IconButton(onClick = { scope.launch { drawerState.open() } }) { Text("☰") } },
                    actions = { TextButton(onClick = { route = "mirror" }) { Text("镜像") } },
                )
            },
            snackbarHost = { SnackbarHost(snackbar) },
            bottomBar = {
                if (route == "workbench") {
                    PromptComposer(
                        prompt = prompt,
                        references = references,
                        onPromptChange = viewModel::updatePrompt,
                        onPickImages = { pickImages.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                        onAspectRatioChange = { ratio = it },
                        onSubmit = {
                            viewModel.createTask(ratio) { route = "mirror" }
                        },
                        onOpenPromptLibrary = { route = "prompts" },
                        canSubmit = !importingReferences,
                    )
                }
            },
        ) { contentPadding ->
            Column(modifier = Modifier.fillMaxSize().padding(contentPadding)) {
                when (route) {
                    "workbench" -> ConversationScreen(
                        tasks,
                        gallery,
                        viewModel::exportGalleryImage,
                        onResumeTask = { task ->
                            viewModel.resumeTask(task.id) { action ->
                                route = "mirror"
                                val message = when (action) {
                                    RecoveryAction.ShowSubmissionUncertain -> "发送状态不确定，请检查原网页；不会自动重发。"
                                    RecoveryAction.InspectSameConversation -> "继续检查原网页会话。"
                                    RecoveryAction.RetryCapture -> "恢复读取已生成图片；不会重新提交。"
                                    RecoveryAction.ShowCurrentState -> "已恢复任务状态。"
                                }
                                scope.launch { snackbar.showSnackbar(message) }
                            }
                        },
                    )
                    "prompts" -> PromptLibraryScreen(
                        search = viewModel::promptSearch,
                        recipes = viewModel::promptRecipes,
                        onAppend = { viewModel.appendPrompt(it.prompt); viewModel.markPromptUsed(it.id); route = "workbench" },
                        onReplace = { viewModel.replacePrompt(it.prompt); viewModel.markPromptUsed(it.id); route = "workbench" },
                        onFavorite = viewModel::toggleFavorite,
                        onSaveCustom = viewModel::saveCustomPrompt,
                        onSaveRecipe = viewModel::savePromptRecipe,
                        onApplyRecipe = { recipe ->
                            viewModel.applyPromptRecipe(recipe) { promptText ->
                                viewModel.replacePrompt(promptText)
                                route = "workbench"
                            }
                        },
                        onBack = { route = "workbench" },
                    )
                    "gallery" -> GalleryScreen(
                        images = gallery,
                        onBack = { route = "workbench" },
                        resolveImage = viewModel::exportGalleryImage,
                        onSaveToGallery = {
                            if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P && context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                                pendingGallerySave = it
                                legacyStoragePermission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                            } else saveImage(it)
                        },
                        onShare = { image ->
                            runCatching {
                                val uri = mediaExporter.shareUri(image)
                                val send = Intent(Intent.ACTION_SEND).apply {
                                    type = image.mimeType
                                    putExtra(Intent.EXTRA_STREAM, uri)
                                    clipData = ClipData.newUri(context.contentResolver, "画境生成图片", uri)
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                }
                                context.startActivity(Intent.createChooser(send, "分享图片"))
                            }.onFailure { scope.launch { snackbar.showSnackbar(it.message ?: "无法分享这张图片。") } }
                        },
                    )
                    "settings" -> SettingsScreen(
                        selectedMirror = mirrorUrl,
                        onMirrorSelected = { mirrorStore.setSelectedUrl(it); mirrorUrl = it },
                        onClearLogin = {
                            mirrorStore.clearLoginState {
                                scope.launch { snackbar.showSnackbar("已清除此应用的 ChatOpens 登录状态。") }
                            }
                        },
                        onBack = { route = "workbench" },
                    )
                    "mirror" -> MirrorWebViewScreen(
                        url = mirrorUrl,
                        task = taskToSubmit,
                        viewModel = viewModel,
                        onBack = { route = "workbench" },
                    )
                    else -> route = "workbench"
                }
            }
        }
    }

    if (showNewProject) {
        AlertDialog(
            onDismissRequest = { showNewProject = false },
            title = { Text("新建项目") },
            text = { OutlinedTextField(value = newProjectName, onValueChange = { newProjectName = it }, label = { Text("项目名称") }) },
            confirmButton = {
                TextButton(onClick = {
                    if (newProjectName.isNotBlank()) viewModel.createProject(newProjectName)
                    newProjectName = ""
                    showNewProject = false
                }) { Text("创建") }
            },
            dismissButton = { TextButton(onClick = { showNewProject = false }) { Text("取消") } },
        )
    }
}
