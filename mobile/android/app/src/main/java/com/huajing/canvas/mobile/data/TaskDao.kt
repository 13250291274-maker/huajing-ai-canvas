package com.huajing.canvas.mobile.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

@Dao
interface TaskDao {
    @Query("SELECT * FROM generation_tasks WHERE id = :taskId LIMIT 1")
    suspend fun task(taskId: String): GenerationTaskEntity?

    @Query("SELECT * FROM generation_tasks WHERE projectId = :projectId ORDER BY createdAt DESC")
    fun observeTasks(projectId: String): Flow<List<GenerationTaskEntity>>

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertTask(task: GenerationTaskEntity)

    @Update
    suspend fun updateTask(task: GenerationTaskEntity)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertAttachments(attachments: List<TaskAttachmentEntity>)

    @Query("SELECT * FROM task_attachments WHERE taskId = :taskId ORDER BY id")
    suspend fun attachments(taskId: String): List<TaskAttachmentEntity>

    @Query("SELECT * FROM saved_images WHERE taskId = :taskId AND deliveryId = :deliveryId LIMIT 1")
    suspend fun savedImage(taskId: String, deliveryId: String): SavedImageEntity?

    @Query("SELECT * FROM saved_images WHERE taskId = :taskId ORDER BY createdAt")
    fun observeSavedImages(taskId: String): Flow<List<SavedImageEntity>>

    @Query("SELECT * FROM saved_images ORDER BY createdAt DESC")
    fun observeGallery(): Flow<List<SavedImageEntity>>

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    suspend fun insertSavedImage(image: SavedImageEntity): Long
}
