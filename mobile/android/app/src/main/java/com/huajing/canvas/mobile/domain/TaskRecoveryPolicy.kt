package com.huajing.canvas.mobile.domain

enum class RecoveryAction {
    ShowCurrentState,
    ShowSubmissionUncertain,
    InspectSameConversation,
    RetryCapture,
}

object TaskRecoveryPolicy {
    fun afterRestart(status: TaskStatus): RecoveryAction = when (status) {
        TaskStatus.Submitting -> RecoveryAction.ShowSubmissionUncertain
        TaskStatus.WaitingResult -> RecoveryAction.InspectSameConversation
        TaskStatus.ResultSaveFailed -> RecoveryAction.RetryCapture
        else -> RecoveryAction.ShowCurrentState
    }
}
