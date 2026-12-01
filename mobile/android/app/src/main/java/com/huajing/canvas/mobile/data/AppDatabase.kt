package com.huajing.canvas.mobile.data

import androidx.room.Database
import androidx.room.RoomDatabase

@Database(
    entities = [
        ProjectEntity::class,
        GenerationTaskEntity::class,
        TaskAttachmentEntity::class,
        SavedImageEntity::class,
        PromptEntryEntity::class,
        PromptRecipeEntity::class,
    ],
    version = 1,
    exportSchema = false,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun projectDao(): ProjectDao
    abstract fun taskDao(): TaskDao
    abstract fun promptDao(): PromptDao
}
