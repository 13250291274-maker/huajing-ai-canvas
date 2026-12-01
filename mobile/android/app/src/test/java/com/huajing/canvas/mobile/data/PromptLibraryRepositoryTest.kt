package com.huajing.canvas.mobile.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PromptLibraryRepositoryTest {
    @Test
    fun everydayWhiteBackgroundSearchFindsRelevantPromptFirst() = runBlocking {
        val dao = FakePromptDao(
            listOf(
                entry("1", "商品白底主图", "简洁电商展示", "商品置于纯白背景，保留真实材质"),
                entry("2", "电影感夜景", "城市氛围", "雨夜街道与霓虹灯"),
            ),
        )

        val results = PromptLibraryRepository(dao).search("白底图").first()

        assertEquals("1", results.first().id)
        assertTrue(results.first().title.contains("商品"))
    }

    @Test
    fun customPromptAndRecipeCanBeSavedAndAppliedInOrder() = runBlocking {
        val dao = FakePromptDao(listOf(entry("a", "背景", "", "暖白摄影棚"), entry("b", "光线", "", "柔和自然光")))
        val repository = PromptLibraryRepository(dao)
        repository.saveCustom(PromptEntry("", "我的短语", "保留瓶身标签", "text", emptyList(), "自建"))
        repository.saveRecipe(PromptRecipe("", "产品场景", listOf("b", "a")))

        val custom = repository.search("我的短语").first().single()
        val recipe = repository.recipes().first().single()

        assertTrue(custom.custom)
        assertEquals("柔和自然光\n暖白摄影棚", repository.textForRecipe(recipe))
    }

    private fun entry(id: String, title: String, usage: String, prompt: String) = PromptEntryEntity(
        id = id,
        title = title,
        prompt = prompt,
        goalId = "product",
        keywords = "白底|商品",
        usage = usage,
    )

    private class FakePromptDao(initial: List<PromptEntryEntity>) : PromptDao {
        private val entries = MutableStateFlow(initial)
        private val savedRecipes = MutableStateFlow<List<PromptRecipeEntity>>(emptyList())

        override fun observePrompts(): Flow<List<PromptEntryEntity>> = entries
        override suspend fun prompt(id: String): PromptEntryEntity? = entries.value.firstOrNull { it.id == id }
        override suspend fun upsert(entry: PromptEntryEntity) {
            entries.value = entries.value.filterNot { it.id == entry.id } + entry
        }
        override suspend fun setFavorite(id: String, favorite: Boolean) {
            entries.value = entries.value.map { if (it.id == id) it.copy(favorite = favorite) else it }
        }
        override suspend fun markUsed(id: String, usedAt: Long) {
            entries.value = entries.value.map { if (it.id == id) it.copy(lastUsedAt = usedAt) else it }
        }
        override fun observeRecipes(): Flow<List<PromptRecipeEntity>> = savedRecipes
        override suspend fun upsertRecipe(recipe: PromptRecipeEntity) {
            savedRecipes.value = savedRecipes.value.filterNot { it.id == recipe.id } + recipe
        }
    }
}
