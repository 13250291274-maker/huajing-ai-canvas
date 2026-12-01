package com.huajing.canvas.mobile.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.huajing.canvas.mobile.data.GenerationTaskEntity
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class TaskRecoveryUiTest {
    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun uncertainSubmissionOffersInspectionAndNeverShowsResend() {
        val opened = AtomicBoolean(false)
        val task = GenerationTaskEntity(
            id = "task-1",
            projectId = "project-1",
            prompt = "蓝色陶杯",
            aspectRatio = "1:1",
            referenceCount = 0,
            status = "SubmissionUncertain",
            createdAt = 1L,
            attemptId = "attempt-1",
            baselineAssistantTurn = "0",
            errorCode = null,
        )
        composeRule.setContent {
            MaterialTheme { TaskMessageCard(task = task, onResume = { opened.set(true) }) }
        }

        composeRule.onNodeWithText("发送状态待核查；请检查原会话，不会自动重发").assertIsDisplayed()
        assertTrue(composeRule.onAllNodesWithText("重新提交").fetchSemanticsNodes().isEmpty())
        composeRule.onNodeWithText("检查任务").performClick()
        assertTrue(opened.get())
    }
}
