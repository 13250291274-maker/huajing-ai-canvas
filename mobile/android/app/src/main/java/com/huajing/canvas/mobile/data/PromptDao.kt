package com.huajing.canvas.mobile.data

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import kotlinx.coroutines.flow.Flow

@Dao
interface PromptDao {
    @Query("SELECT * FROM prompt_entries ORDER BY favorite DESC, lastUsedAt DESC, title COLLATE NOCASE")
    fun observePrompts(): Flow<List<PromptEntryEntity>>

    @Query("SELECT * FROM prompt_entries WHERE id = :id LIMIT 1")
    suspend fun prompt(id: String): PromptEntryEntity?


    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entry: PromptEntryEntity)

    @Query("UPDATE prompt_entries SET favorite = :favorite WHERE id = :id")
    suspend fun setFavorite(id: String, favorite: Boolean)

    @Query("UPDATE prompt_entries SET lastUsedAt = :usedAt WHERE id = :id")
    suspend fun markUsed(id: String, usedAt: Long)

    @Query("SELECT * FROM prompt_recipes ORDER BY title COLLATE NOCASE")
    fun observeRecipes(): Flow<List<PromptRecipeEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRecipe(recipe: PromptRecipeEntity)
}
