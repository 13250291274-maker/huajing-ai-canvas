package com.huajing.canvas.mobile.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskStateMachineTest {
    @Test
    fun submissionIsRecordedOnlyOnceAfterPreparation() {
        val draft = GenerationTask(id = "task-1", projectId = "project-1", prompt = "蓝色陶杯", aspectRatio = "1:1")
        assertTrue(TaskStateMachine.transition(draft, TaskEvent.BeginSubmission("attempt-1", "turn-3")).isFailure)

        val ready = draft.copy(status = TaskStatus.ReadyToSubmit)
        val submitting = TaskStateMachine.transition(
            ready,
            TaskEvent.BeginSubmission("attempt-1", "turn-3"),
        ).getOrThrow()
        assertEquals(TaskStatus.Submitting, submitting.status)
        assertEquals("attempt-1", submitting.attemptId)
        assertEquals("turn-3", submitting.baselineAssistantTurn)
        assertTrue(TaskStateMachine.transition(submitting, TaskEvent.BeginSubmission("attempt-2", "turn-3")).isFailure)
    }

    @Test
    fun submittedTaskCanOnlyWaitOrBecomeUncertain() {
        val submitting = GenerationTask(
            id = "task-1", projectId = "project-1", prompt = "蓝色陶杯", aspectRatio = "1:1",
            status = TaskStatus.Submitting, attemptId = "attempt-1", baselineAssistantTurn = "turn-3",
        )
        assertEquals(TaskStatus.WaitingResult, TaskStateMachine.transition(submitting, TaskEvent.SubmissionAccepted).getOrThrow().status)
        assertEquals(TaskStatus.SubmissionUncertain, TaskStateMachine.transition(submitting, TaskEvent.SubmissionUnconfirmed).getOrThrow().status)
        assertFalse(TaskStateMachine.transition(submitting, TaskEvent.BeginSubmission("attempt-2", "turn-3")).isSuccess)
    }
}
