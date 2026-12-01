package com.huajing.canvas.mobile.ui

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.room.Room
import com.huajing.canvas.mobile.data.AppDatabase
import com.huajing.canvas.mobile.data.GenerationRepository
import com.huajing.canvas.mobile.data.LocalImageStore
import com.huajing.canvas.mobile.data.PromptEntry
import com.huajing.canvas.mobile.data.PromptLibraryRepository
import com.huajing.canvas.mobile.data.PromptRecipe
import com.huajing.canvas.mobile.data.Project
import com.huajing.canvas.mobile.data.ProjectRepository
import com.huajing.canvas.mobile.data.RecoveryCoordinator
import com.huajing.canvas.mobile.data.StoredImage
import com.huajing.canvas.mobile.domain.GenerationTask
import com.huajing.canvas.mobile.domain.TaskEvent
import com.huajing.canvas.mobile.domain.TaskStateMachine
import com.huajing.canvas.mobile.domain.TaskStatus
import com.huajing.canvas.mobile.domain.RecoveryAction
import com.huajing.canvas.mobile.mirror.TaskAttachmentProvider
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray

@OptIn(ExperimentalCoroutinesApi::class)
class WorkbenchViewModel(application: Application) : AndroidViewModel(application) {
    private val database = Room.databaseBuilder(application, AppDatabase::class.java, "huajing-mobile.db").build()
    private val imageStore = LocalImageStore(application)
    private val projectRepository = ProjectRepository(database.projectDao())
    private val generationRepository = GenerationRepository(database, imageStore)
    private val recoveryCoordinator = RecoveryCoordinator(database.taskDao())
    private val promptRepository = PromptLibraryRepository(database.promptDao())
    private val selectedProjectId = MutableStateFlow("")
    private val promptDraft = MutableStateFlow("")
    private val referenceUris = MutableStateFlow<List<Uri>>(emptyList())
    private val draftReferenceImages = MutableStateFlow<List<StoredImage>>(emptyList())
    private val importingReferences = MutableStateFlow(false)
    private val referenceImportMutex = Mutex()
    private val selectedTask = MutableStateFlow<GenerationTask?>(null)

    val projects: StateFlow<List<Project>> = projectRepository.projects()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
    val activeProject: StateFlow<Project?> = kotlinx.coroutines.flow.combine(projects, selectedProjectId) { items, id ->
        items.firstOrNull { it.id == id } ?: items.firstOrNull()
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)
    val tasks = selectedProjectId.flatMapLatest { id ->
        if (id.isBlank()) flowOf(emptyList()) else generationRepository.tasks(id)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
    val gallery = database.taskDao().observeGallery().stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
    val prompt: StateFlow<String> = promptDraft.asStateFlow()
    val references: StateFlow<List<Uri>> = referenceUris.asStateFlow()
    val isImportingReferences: StateFlow<Boolean> = importingReferences.asStateFlow()
    val taskToSubmit: StateFlow<GenerationTask?> = selectedTask.asStateFlow()
    private val lastErrorValue = MutableStateFlow<String?>(null)
    val lastError: StateFlow<String?> = lastErrorValue.asStateFlow()

    fun imageStoreForMirror() = imageStore

    suspend fun attachmentUris(taskId: String): Array<Uri> = TaskAttachmentProvider.urisFor(
        getApplication(),
        database.taskDao().attachments(taskId).map { imageStore.resolve(it.relativePath) },
    )

    suspend fun transitionTask(task: GenerationTask, event: TaskEvent): Result<GenerationTask> {
        val updated = TaskStateMachine.transition(task, event)
        if (updated.isSuccess) {
            val next = updated.getOrThrow()
            generationRepository.updateTask(next)
            selectedTask.value = next
        }
        return updated
    }

    fun resumeTask(taskId: String, onReady: (RecoveryAction) -> Unit = {}) = viewModelScope.launch {
        runCatching {
            val action = recoveryCoordinator.resume(taskId)
            var task = requireNotNull(generationRepository.task(taskId)) { "任务不存在" }
            if (action == RecoveryAction.ShowSubmissionUncertain && task.status == TaskStatus.Submitting) {
                task = TaskStateMachine.transition(task, TaskEvent.SubmissionUnconfirmed).getOrThrow()
                generationRepository.updateTask(task)
            }
            selectedTask.value = task
            action
        }.onSuccess(onReady).onFailure { lastErrorValue.value = it.message ?: "恢复任务失败" }
    }

    suspend fun saveResult(taskId: String, deliveryId: String, bytes: ByteArray, mimeType: String) =
        generationRepository.saveResult(taskId, deliveryId, bytes, mimeType).also {
            selectedTask.value?.takeIf { task -> task.id == taskId }?.let { task ->
                selectedTask.value = task.copy(status = TaskStatus.Completed, errorCode = null)
            }
        }

    init {
        viewModelScope.launch {
            val existing = projectRepository.projectsNow()
            if (existing.isEmpty()) {
                val project = projectRepository.createProject("我的第一个项目")
                selectedProjectId.value = project.id
            } else {
                selectedProjectId.value = existing.first().id
            }
            seedDefaultPrompts()
        }
    }

    fun selectProject(project: Project) { selectedProjectId.value = project.id }
    fun updatePrompt(value: String) { promptDraft.value = value }
    fun setReferences(uris: List<Uri>) {
        if (uris.isEmpty()) return
        if (uris.size > GenerationRepository.MAX_REFERENCE_IMAGES) {
            lastErrorValue.value = "参考图最多 ${GenerationRepository.MAX_REFERENCE_IMAGES} 张"
            return
        }
        viewModelScope.launch {
            referenceImportMutex.withLock {
                importingReferences.value = true
                val imported = mutableListOf<StoredImage>()
                try {
                    withContext(Dispatchers.IO) {
                        uris.forEach { imported += imageStore.importUri(it) }
                        draftReferenceImages.value.forEach { imageStore.delete(it.relativePath) }
                    }
                    draftReferenceImages.value = imported.toList()
                    referenceUris.value = TaskAttachmentProvider.urisFor(
                        getApplication(),
                        imported.map { imageStore.resolve(it.relativePath) },
                    ).toList()
                } catch (error: Throwable) {
                    withContext(Dispatchers.IO) { imported.forEach { imageStore.delete(it.relativePath) } }
                    lastErrorValue.value = error.message ?: "导入参考图失败"
                } finally {
                    importingReferences.value = false
                }
            }
        }
    }
    fun clearTaskToSubmit() { selectedTask.value = null }
    fun clearError() { lastErrorValue.value = null }

    fun createProject(name: String) = viewModelScope.launch {
        runCatching { projectRepository.createProject(name) }
            .onSuccess { selectedProjectId.value = it.id }
            .onFailure { lastErrorValue.value = it.message ?: "创建项目失败" }
    }

    fun createTask(aspectRatio: String, onCreated: (GenerationTask) -> Unit = {}) = viewModelScope.launch {
        val projectId = activeProject.value?.id ?: return@launch
        referenceImportMutex.withLock {
            runCatching {
                withContext(Dispatchers.IO) {
                    generationRepository.createTask(projectId, promptDraft.value, aspectRatio, referenceUris.value)
                }
            }.onSuccess { task ->
                withContext(Dispatchers.IO) { draftReferenceImages.value.forEach { imageStore.delete(it.relativePath) } }
                draftReferenceImages.value = emptyList()
                selectedTask.value = task
                promptDraft.value = ""
                referenceUris.value = emptyList()
                onCreated(task)
            }.onFailure { lastErrorValue.value = it.message ?: "创建任务失败" }
        }
    }

    fun promptSearch(query: String, goalId: String? = null) = promptRepository.search(query, goalId)
    fun promptRecipes() = promptRepository.recipes()
    fun toggleFavorite(entry: PromptEntry, favorite: Boolean) = viewModelScope.launch { promptRepository.setFavorite(entry.id, favorite) }
    fun markPromptUsed(id: String) = viewModelScope.launch { promptRepository.markUsed(id) }

    fun saveCustomPrompt(title: String, prompt: String) = viewModelScope.launch {
        runCatching { promptRepository.saveCustom(PromptEntry("", title, prompt, "product", emptyList(), "自定义短语")) }
            .onFailure { lastErrorValue.value = it.message ?: "保存自定义短语失败" }
    }

    fun savePromptRecipe(title: String, promptIds: List<String>) = viewModelScope.launch {
        runCatching { promptRepository.saveRecipe(PromptRecipe("", title, promptIds)) }
            .onFailure { lastErrorValue.value = it.message ?: "保存配方失败" }
    }

    fun applyPromptRecipe(recipe: PromptRecipe, onReady: (String) -> Unit) = viewModelScope.launch {
        runCatching { promptRepository.textForRecipe(recipe) }
            .onSuccess { text -> if (text.isBlank()) lastErrorValue.value = "配方中的词条已不存在" else onReady(text) }
            .onFailure { lastErrorValue.value = it.message ?: "读取配方失败" }
    }

    fun appendPrompt(text: String) {
        promptDraft.value = listOf(promptDraft.value.trim(), text.trim()).filter(String::isNotBlank).joinToString("\n")
    }

    fun replacePrompt(text: String) { promptDraft.value = text }

    suspend fun exportGalleryImage(relativePath: String): java.io.File = imageStore.resolve(relativePath)

    private suspend fun seedDefaultPrompts() {
        runCatching {
            val source = getApplication<Application>().assets.open("default-prompts.json").bufferedReader().use { it.readText() }
            val rows = JSONArray(source)
            val entries = (0 until rows.length()).map { index ->
                val row = rows.getJSONObject(index)
                val category = row.optString("c", row.optString("cid", "other"))
                val goal = goalFor(category, row.optString("cid"), row.optString("i"))
                val keywords = row.optJSONArray("k")?.let { tags -> (0 until tags.length()).map(tags::getString) }.orEmpty()
                PromptEntry(
                    id = row.optString("i"),
                    title = row.optString("t", "未命名短语"),
                    prompt = row.optString("x"),
                    goalId = row.optString("goalId", goal),
                    keywords = keywords,
                    usage = row.optString("d", row.optString("w")),
                )
            }
            promptRepository.seedDefaults(entries)
        }
    }

    private fun goalFor(category: String, categoryId: String, id: String): String {
        val text = "$category $categoryId $id".lowercase()
        return when {
            listOf("包装", "文字", "标识", "logo", "字体").any(text::contains) -> "text"
            listOf("背景", "场景", "环境").any(text::contains) -> "scene"
            listOf("参考", "重绘", "改造").any(text::contains) -> "reference"
            listOf("人像", "摄影修图", "妆发", "肤质").any(text::contains) -> "portrait"
            listOf("扩图", "画质", "清晰", "修复", "锐度").any(text::contains) -> "repair"
            else -> "product"
        }
    }

    override fun onCleared() {
        database.close()
        super.onCleared()
    }
}
