package com.huajing.canvas.mobile.data

import com.huajing.canvas.mobile.domain.RecoveryAction
import com.huajing.canvas.mobile.domain.TaskRecoveryPolicy
import com.huajing.canvas.mobile.domain.TaskStatus

class RecoveryCoordinator(private val taskDao: TaskDao) {
    suspend fun resume(taskId: String): RecoveryAction {
        val task = taskDao.task(taskId) ?: return RecoveryAction.ShowCurrentState
        return TaskRecoveryPolicy.afterRestart(TaskStatus.valueOf(task.status))
    }
}
