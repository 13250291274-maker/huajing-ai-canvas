package com.huajing.canvas.mobile.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.UUID

data class PromptEntry(
    val id: String,
    val title: String,
    val prompt: String,
    val goalId: String,
    val keywords: List<String>,
    val usage: String,
    val favorite: Boolean = false,
    val custom: Boolean = false,
    val lastUsedAt: Long? = null,
)

data class PromptRecipe(val id: String, val title: String, val promptIds: List<String>)

class PromptLibraryRepository(private val dao: PromptDao) {
    suspend fun seedDefaults(entries: List<PromptEntry>) {
        entries.forEach { entry -> if (dao.prompt(entry.id) == null) dao.upsert(entry.toEntity()) }
    }

    fun search(query: String, goalId: String? = null): Flow<List<PromptEntry>> = dao.observePrompts().map { entries ->
        val terms = normalizeTerms(query)
        entries.asSequence()
            .filter { goalId.isNullOrBlank() || it.goalId == goalId }
            .map { entry -> entry to score(entry, terms) }
            .filter { (entry, score) -> terms.isEmpty() || score > 0 || entry.favorite }
            .sortedWith(compareByDescending<Pair<PromptEntryEntity, Int>> { it.second }
                .thenByDescending { it.first.favorite }
                .thenByDescending { it.first.lastUsedAt ?: 0L }
                .thenBy { it.first.title.lowercase() })
            .map { it.first.toPromptEntry() }
            .toList()
    }

    suspend fun setFavorite(promptId: String, favorite: Boolean) = dao.setFavorite(promptId, favorite)

    suspend fun saveCustom(entry: PromptEntry) {
        require(entry.title.isNotBlank() && entry.prompt.isNotBlank()) { "词条标题和内容不能为空" }
        dao.upsert(entry.copy(id = entry.id.ifBlank { UUID.randomUUID().toString() }, custom = true).toEntity())
    }

    suspend fun markUsed(promptId: String) = dao.markUsed(promptId, System.currentTimeMillis())

    suspend fun saveRecipe(recipe: PromptRecipe) {
        require(recipe.title.isNotBlank()) { "配方名称不能为空" }
        dao.upsertRecipe(PromptRecipeEntity(recipe.id.ifBlank { UUID.randomUUID().toString() }, recipe.title.trim(), recipe.promptIds.joinToString("\n")))
    }

    fun recipes(): Flow<List<PromptRecipe>> = dao.observeRecipes().map { rows -> rows.map { PromptRecipe(it.id, it.title, it.promptIds.lines().filter(String::isNotBlank)) } }

    suspend fun textForRecipe(recipe: PromptRecipe): String = recipe.promptIds
        .mapNotNull { dao.prompt(it)?.prompt }
        .filter(String::isNotBlank)
        .joinToString("\n")

    private fun score(entry: PromptEntryEntity, terms: Set<String>): Int {
        if (terms.isEmpty()) return 1
        val title = entry.title.lowercase()
        val details = listOf(entry.prompt, entry.keywords, entry.usage).joinToString(" ").lowercase()
        return terms.sumOf { term -> when {
            title.contains(term) -> 4
            details.contains(term) -> 1
            else -> 0
        } }
    }

    private fun normalizeTerms(query: String): Set<String> {
        val cleaned = query.trim().lowercase()
        if (cleaned.isBlank()) return emptySet()
        val aliases = mapOf(
            "换背景" to listOf("背景", "场景", "白底", "抠图"),
            "白底图" to listOf("白底", "背景", "商品图"),
            "包装文字别改" to listOf("包装", "文字", "保留原字", "不改文字"),
            "改字" to listOf("文字", "包装", "替换文字"),
            "修清楚" to listOf("清晰", "画质", "锐化", "修复"),
            "扩图" to listOf("扩展画面", "补全边缘", "画面扩展"),
        )
        return buildSet {
            add(cleaned)
            aliases.forEach { (alias, expanded) ->
                if (cleaned.contains(alias) || alias.contains(cleaned)) addAll(expanded)
            }
        }
    }
}

private fun PromptEntryEntity.toPromptEntry() = PromptEntry(
    id = id,
    title = title,
    prompt = prompt,
    goalId = goalId,
    keywords = keywords.split('|').filter(String::isNotBlank),
    usage = usage,
    favorite = favorite,
    custom = custom,
    lastUsedAt = lastUsedAt,
)

private fun PromptEntry.toEntity() = PromptEntryEntity(
    id = id,
    title = title.trim(),
    prompt = prompt.trim(),
    goalId = goalId,
    keywords = keywords.joinToString("|"),
    usage = usage,
    favorite = favorite,
    custom = custom,
    lastUsedAt = lastUsedAt,
)
