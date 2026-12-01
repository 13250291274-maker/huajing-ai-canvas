package com.huajing.canvas.mobile.data

import com.huajing.canvas.mobile.domain.RecoveryAction
import com.huajing.canvas.mobile.domain.TaskStatus
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class RecoveryCoordinatorTest {
    @Test
    fun resumeUsesPersistedStatusWithoutResubmitting() = runBlocking {
        assertEquals(RecoveryAction.InspectSameConversation, coordinator(TaskStatus.WaitingResult).resume("task-1"))
        assertEquals(RecoveryAction.RetryCapture, coordinator(TaskStatus.ResultSaveFailed).resume("task-1"))
        assertEquals(RecoveryAction.ShowSubmissionUncertain, coordinator(TaskStatus.Submitting).resume("task-1"))
    }

    private fun coordinator(status: TaskStatus) = RecoveryCoordinator(
        TestTaskDao(
            GenerationTaskEntity(
                id = "task-1",
                projectId = "project-1",
                prompt = "prompt",
                aspectRatio = "1:1",
                referenceCount = 0,
                status = status.name,
                createdAt = 1L,
                attemptId = null,
                baselineAssistantTurn = null,
                errorCode = null,
            ),
        )
    )

    private class TestTaskDao(private val taskRecord: GenerationTaskEntity?) : TaskDao {
        override suspend fun task(taskId: String) = taskRecord?.takeIf { it.id == taskId }
        override fun observeTasks(projectId: String): Flow<List<GenerationTaskEntity>> = error("Unused")
        override suspend fun insertTask(task: GenerationTaskEntity) = error("Unused")
        override suspend fun updateTask(task: GenerationTaskEntity) = error("Unused")
        override suspend fun insertAttachments(attachments: List<TaskAttachmentEntity>) = error("Unused")
        override suspend fun attachments(taskId: String): List<TaskAttachmentEntity> = error("Unused")
        override suspend fun savedImage(taskId: String, deliveryId: String): SavedImageEntity? = error("Unused")
        override fun observeSavedImages(taskId: String): Flow<List<SavedImageEntity>> = error("Unused")
        override fun observeGallery(): Flow<List<SavedImageEntity>> = error("Unused")
        override suspend fun insertSavedImage(image: SavedImageEntity): Long = error("Unused")
    }
}
