package com.huajing.canvas.mobile.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class PromptComposerTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun sendRequiresPromptAndPromptLibraryOpens() {
        val libraryOpened = AtomicBoolean(false)
        composeRule.setContent {
            MaterialTheme {
                PromptComposer(
                    prompt = "",
                    references = emptyList(),
                    onPromptChange = {},
                    onPickImages = {},
                    onAspectRatioChange = {},
                    onSubmit = {},
                    onOpenPromptLibrary = { libraryOpened.set(true) },
                )
            }
        }

        composeRule.onNodeWithTag("prompt-input").assertIsDisplayed()
        composeRule.onNodeWithText("生成").assertIsNotEnabled()
        composeRule.onNodeWithText("提示词库").performClick()
        assertTrue(libraryOpened.get())
    }

    @Test
    fun sendIsEnabledForNonEmptyPrompt() {
        composeRule.setContent {
            MaterialTheme {
                PromptComposer(
                    prompt = "生成蓝色陶杯",
                    references = emptyList(),
                    onPromptChange = {},
                    onPickImages = {},
                    onAspectRatioChange = {},
                    onSubmit = {},
                    onOpenPromptLibrary = {},
                )
            }
        }

        composeRule.onNodeWithText("生成").assertIsEnabled()
    }
}
