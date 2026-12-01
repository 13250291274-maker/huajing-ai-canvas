package com.huajing.canvas.mobile.data

import java.io.OutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

data class BackupPayload(
    val projects: List<BackupProject>,
    val prompts: List<BackupPrompt>,
    val recipes: List<BackupRecipe>,
    val taskTexts: List<BackupTaskText>,
)

data class BackupProject(val id: String, val name: String, val createdAt: Long)
data class BackupPrompt(val id: String, val title: String, val prompt: String, val goalId: String, val favorite: Boolean)
data class BackupRecipe(val id: String, val title: String, val promptIds: List<String>)
data class BackupTaskText(val id: String, val prompt: String, val aspectRatio: String, val createdAt: Long)

object BackupArchive {
    fun write(output: OutputStream, payload: BackupPayload) {
        ZipOutputStream(output).use { zip ->
            zip.putNextEntry(ZipEntry("backup.json"))
            zip.write(payload.toJson().toByteArray(Charsets.UTF_8))
            zip.closeEntry()
        }
    }

    private fun BackupPayload.toJson() = """
        {"formatVersion":1,"projects":[${projects.joinToString(",") { "{\"id\":${it.id.json()},\"name\":${it.name.json()},\"createdAt\":${it.createdAt}}" }}],
        "prompts":[${prompts.joinToString(",") { "{\"id\":${it.id.json()},\"title\":${it.title.json()},\"prompt\":${it.prompt.json()},\"goalId\":${it.goalId.json()},\"favorite\":${it.favorite}}" }}],
        "recipes":[${recipes.joinToString(",") { "{\"id\":${it.id.json()},\"title\":${it.title.json()},\"promptIds\":[${it.promptIds.joinToString(",") { id -> id.json() }}]}" }}],
        "taskTexts":[${taskTexts.joinToString(",") { "{\"id\":${it.id.json()},\"prompt\":${it.prompt.json()},\"aspectRatio\":${it.aspectRatio.json()},\"createdAt\":${it.createdAt}}" }}]}
    """.trimIndent()

    private fun String.json(): String = buildString {
        append('"')
        this@json.forEach { char ->
            when (char) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (char.code < 0x20) append("\\u%04x".format(char.code)) else append(char)
            }
        }
        append('"')
    }
}
