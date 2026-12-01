package com.huajing.canvas.mobile.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.ZipInputStream

class BackupArchiveTest {
    @Test
    fun archiveContainsOnlyUserSelectedLocalData() {
        val output = ByteArrayOutputStream()
        BackupArchive.write(
            output,
            BackupPayload(
                projects = listOf(BackupProject("p1", "我的项目", 1L)),
                prompts = listOf(BackupPrompt("w1", "白底商品图", "白色背景", "product", true)),
                recipes = listOf(BackupRecipe("r1", "配方", listOf("w1"))),
                taskTexts = listOf(BackupTaskText("t1", "一杯蓝色陶杯", "1:1", 2L)),
            ),
        )
        val archiveText = ZipInputStream(ByteArrayInputStream(output.toByteArray())).use { zip ->
            assertTrue(zip.nextEntry.name == "backup.json")
            zip.readBytes().toString(Charsets.UTF_8)
        }

        assertTrue(archiveText.contains("白底商品图"))
        assertFalse(archiveText.contains("cookie"))
        assertFalse(archiveText.contains("token"))
        assertFalse(archiveText.contains("app_webview"))
    }
}
