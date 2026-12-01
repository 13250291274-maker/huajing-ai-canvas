package com.huajing.canvas.mobile.domain

object TaskStateMachine {
    fun transition(task: GenerationTask, event: TaskEvent): Result<GenerationTask> {
        val next = when (event) {
            TaskEvent.BeginLogin -> task.copy(status = TaskStatus.WaitingLogin, errorCode = null)
                .takeIf { task.status == TaskStatus.Draft }
            TaskEvent.LoginReady -> task.copy(status = TaskStatus.Attaching)
                .takeIf { task.status == TaskStatus.WaitingLogin }
            TaskEvent.BeginAttachment -> task.copy(status = TaskStatus.Attaching, errorCode = null)
                .takeIf { task.status == TaskStatus.Draft }
            TaskEvent.AttachmentsVerified -> task.copy(status = TaskStatus.ReadyToSubmit)
                .takeIf { task.status == TaskStatus.Attaching }
            is TaskEvent.BeginSubmission -> task.copy(
                status = TaskStatus.Submitting,
                attemptId = event.attemptId,
                baselineAssistantTurn = event.baselineAssistantTurn,
                errorCode = null,
            ).takeIf {
                task.status == TaskStatus.ReadyToSubmit &&
                    event.attemptId.isNotBlank() && event.baselineAssistantTurn.isNotBlank()
            }
            TaskEvent.SubmissionAccepted -> task.copy(status = TaskStatus.WaitingResult)
                .takeIf { task.status == TaskStatus.Submitting }
            TaskEvent.SubmissionUnconfirmed -> task.copy(status = TaskStatus.SubmissionUncertain)
                .takeIf { task.status == TaskStatus.Submitting }
            TaskEvent.ResultFound -> task.copy(status = TaskStatus.Capturing)
                .takeIf { task.status == TaskStatus.WaitingResult }
            TaskEvent.ResultSaved -> task.copy(status = TaskStatus.Completed, errorCode = null)
                .takeIf { task.status == TaskStatus.Capturing }
            is TaskEvent.ResultSaveFailed -> task.copy(status = TaskStatus.ResultSaveFailed, errorCode = event.errorCode)
                .takeIf { task.status == TaskStatus.Capturing }
            TaskEvent.RetryCapture -> task.copy(status = TaskStatus.Capturing, errorCode = null)
                .takeIf { task.status == TaskStatus.ResultSaveFailed }
            is TaskEvent.Fail -> task.copy(status = TaskStatus.Failed, errorCode = event.errorCode)
                .takeIf { task.status in setOf(TaskStatus.Draft, TaskStatus.WaitingLogin, TaskStatus.Attaching, TaskStatus.ReadyToSubmit) }
        }

        return next?.let { Result.success(it) }
            ?: Result.failure(IllegalStateException("非法任务状态迁移：${task.status} + $event"))
    }
}
