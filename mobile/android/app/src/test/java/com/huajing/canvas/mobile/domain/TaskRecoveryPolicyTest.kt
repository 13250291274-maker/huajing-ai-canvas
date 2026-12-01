package com.huajing.canvas.mobile.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class TaskRecoveryPolicyTest {
    @Test
    fun restartNeverCreatesAnotherSend() {
        assertEquals(RecoveryAction.ShowSubmissionUncertain, TaskRecoveryPolicy.afterRestart(TaskStatus.Submitting))
        assertEquals(RecoveryAction.InspectSameConversation, TaskRecoveryPolicy.afterRestart(TaskStatus.WaitingResult))
        assertEquals(RecoveryAction.RetryCapture, TaskRecoveryPolicy.afterRestart(TaskStatus.ResultSaveFailed))
        assertEquals(RecoveryAction.ShowCurrentState, TaskRecoveryPolicy.afterRestart(TaskStatus.Completed))
    }
}
