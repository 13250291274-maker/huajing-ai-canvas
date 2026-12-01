package com.huajing.canvas.mobile.data

import androidx.room.Entity
import androidx.room.ForeignKey
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(tableName = "projects")
data class ProjectEntity(
    @PrimaryKey val id: String,
    val name: String,
    val createdAt: Long,
)

@Entity(
    tableName = "generation_tasks",
    foreignKeys = [ForeignKey(entity = ProjectEntity::class, parentColumns = ["id"], childColumns = ["projectId"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("projectId"), Index("createdAt")],
)
data class GenerationTaskEntity(
    @PrimaryKey val id: String,
    val projectId: String,
    val prompt: String,
    val aspectRatio: String,
    val referenceCount: Int,
    val status: String,
    val createdAt: Long,
    val attemptId: String?,
    val baselineAssistantTurn: String?,
    val errorCode: String?,
)

@Entity(
    tableName = "task_attachments",
    foreignKeys = [ForeignKey(entity = GenerationTaskEntity::class, parentColumns = ["id"], childColumns = ["taskId"], onDelete = ForeignKey.CASCADE)],
    indices = [Index("taskId")],
)
data class TaskAttachmentEntity(
    @PrimaryKey val id: String,
    val taskId: String,
    val relativePath: String,
    val mimeType: String,
    val byteCount: Long,
    val sha256: String,
    val width: Int,
    val height: Int,
)

@Entity(
    tableName = "saved_images",
    foreignKeys = [ForeignKey(entity = GenerationTaskEntity::class, parentColumns = ["id"], childColumns = ["taskId"], onDelete = ForeignKey.CASCADE)],
    indices = [Index(value = ["taskId", "deliveryId"], unique = true), Index("createdAt")],
)
data class SavedImageEntity(
    @PrimaryKey val id: String,
    val taskId: String,
    val deliveryId: String,
    val relativePath: String,
    val mimeType: String,
    val sha256: String,
    val createdAt: Long,
)

@Entity(tableName = "prompt_entries", indices = [Index("goalId"), Index("lastUsedAt")])
data class PromptEntryEntity(
    @PrimaryKey val id: String,
    val title: String,
    val prompt: String,
    val goalId: String,
    val keywords: String,
    val usage: String,
    val favorite: Boolean = false,
    val custom: Boolean = false,
    val lastUsedAt: Long? = null,
)

@Entity(tableName = "prompt_recipes")
data class PromptRecipeEntity(
    @PrimaryKey val id: String,
    val title: String,
    val promptIds: String,
)
