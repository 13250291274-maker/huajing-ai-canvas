package com.huajing.canvas.mobile.domain

data class GenerationTask(
    val id: String,
    val projectId: String,
    val prompt: String,
    val aspectRatio: String,
    val referenceCount: Int = 0,
    val status: TaskStatus = TaskStatus.Draft,
    val createdAt: Long = System.currentTimeMillis(),
    val attemptId: String? = null,
    val baselineAssistantTurn: String? = null,
    val errorCode: String? = null,
)

enum class TaskStatus {
    Draft,
    WaitingLogin,
    Attaching,
    ReadyToSubmit,
    Submitting,
    WaitingResult,
    Capturing,
    ResultSaveFailed,
    Completed,
    Failed,
    SubmissionUncertain,
}

sealed interface TaskEvent {
    data object BeginLogin : TaskEvent
    data object LoginReady : TaskEvent
    data object BeginAttachment : TaskEvent
    data object AttachmentsVerified : TaskEvent
    data class BeginSubmission(val attemptId: String, val baselineAssistantTurn: String) : TaskEvent
    data object SubmissionAccepted : TaskEvent
    data object SubmissionUnconfirmed : TaskEvent
    data object ResultFound : TaskEvent
    data object ResultSaved : TaskEvent
    data class ResultSaveFailed(val errorCode: String) : TaskEvent
    data object RetryCapture : TaskEvent
    data class Fail(val errorCode: String) : TaskEvent
}
