package com.huajing.canvas.mobile.data

import android.net.Uri
import androidx.room.withTransaction
import com.huajing.canvas.mobile.domain.GenerationTask
import com.huajing.canvas.mobile.domain.TaskStatus
import com.huajing.canvas.mobile.domain.TaskStateMachine
import com.huajing.canvas.mobile.domain.TaskEvent
import java.util.UUID
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class SavedImage(
    val id: String,
    val taskId: String,
    val deliveryId: String,
    val relativePath: String,
    val mimeType: String,
    val sha256: String,
    val createdAt: Long,
)

class GenerationRepository(
    private val database: AppDatabase,
    private val imageStore: LocalImageStore,
) {
    private val saveMutex = Mutex()
    private val taskDao get() = database.taskDao()

    fun tasks(projectId: String) = taskDao.observeTasks(projectId)

    suspend fun task(taskId: String): GenerationTask? = taskDao.task(taskId)?.toGenerationTask()

    suspend fun updateTask(task: GenerationTask) = taskDao.updateTask(task.toEntity())

    suspend fun createTask(projectId: String, prompt: String, aspectRatio: String, references: List<Uri>): GenerationTask {
        require(prompt.isNotBlank()) { "提示词不能为空" }
        require(references.size <= MAX_REFERENCE_IMAGES) { "参考图最多 $MAX_REFERENCE_IMAGES 张" }
        val task = GenerationTask(UUID.randomUUID().toString(), projectId, prompt.trim(), aspectRatio, referenceCount = references.size)
        val imported = mutableListOf<StoredImage>()
        try {
            references.forEach { imported += imageStore.importUri(it) }
            database.withTransaction {
                taskDao.insertTask(task.toEntity())
                taskDao.insertAttachments(imported.map { image ->
                    TaskAttachmentEntity(
                        id = image.id,
                        taskId = task.id,
                        relativePath = image.relativePath,
                        mimeType = image.mimeType,
                        byteCount = image.byteCount,
                        sha256 = image.sha256,
                        width = image.width,
                        height = image.height,
                    )
                })
            }
            return task
        } catch (error: Throwable) {
            imported.forEach { imageStore.delete(it.relativePath) }
            throw error
        }
    }

    suspend fun saveResult(taskId: String, deliveryId: String, bytes: ByteArray, mimeType: String): SavedImage = saveMutex.withLock {
        require(deliveryId.isNotBlank()) { "回传编号不能为空" }
        taskDao.savedImage(taskId, deliveryId)?.let { return@withLock it.toSavedImage() }
        val task = requireNotNull(taskDao.task(taskId)) { "任务不存在" }
        require(task.status == TaskStatus.Capturing.name) { "当前任务状态不允许保存图片" }
        val image = imageStore.saveResult(bytes, mimeType)
        val entity = SavedImageEntity(
            id = image.id,
            taskId = taskId,
            deliveryId = deliveryId,
            relativePath = image.relativePath,
            mimeType = image.mimeType,
            sha256 = image.sha256,
            createdAt = System.currentTimeMillis(),
        )
        try {
            val inserted = database.withTransaction {
                val rowId = taskDao.insertSavedImage(entity)
                if (rowId >= 0) {
                    taskDao.updateTask(task.copy(status = TaskStatus.Completed.name, errorCode = null))
                    entity
                } else {
                    requireNotNull(taskDao.savedImage(taskId, deliveryId))
                }
            }
            if (inserted.id != entity.id) imageStore.delete(image.relativePath)
            inserted.toSavedImage()
        } catch (error: Throwable) {
            imageStore.delete(image.relativePath)
            throw error
        }
    }

    companion object {
        const val MAX_REFERENCE_IMAGES = 10
    }
}

private fun GenerationTask.toEntity() = GenerationTaskEntity(
    id = id,
    projectId = projectId,
    prompt = prompt,
    aspectRatio = aspectRatio,
    referenceCount = referenceCount,
    status = status.name,
    createdAt = createdAt,
    attemptId = attemptId,
    baselineAssistantTurn = baselineAssistantTurn,
    errorCode = errorCode,
)

private fun GenerationTaskEntity.toGenerationTask() = GenerationTask(
    id = id,
    projectId = projectId,
    prompt = prompt,
    aspectRatio = aspectRatio,
    referenceCount = referenceCount,
    status = TaskStatus.valueOf(status),
    createdAt = createdAt,
    attemptId = attemptId,
    baselineAssistantTurn = baselineAssistantTurn,
    errorCode = errorCode,
)

private fun SavedImageEntity.toSavedImage() = SavedImage(id, taskId, deliveryId, relativePath, mimeType, sha256, createdAt)
