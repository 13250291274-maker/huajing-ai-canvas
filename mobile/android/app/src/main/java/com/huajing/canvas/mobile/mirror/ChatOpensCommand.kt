package com.huajing.canvas.mobile.mirror

import com.huajing.canvas.mobile.domain.GenerationTask

data class PageState(
    val loginRequired: Boolean,
    val mode: String?,
    val composerReady: Boolean,
    val promptMatches: Boolean,
    val sendEnabled: Boolean,
    val attachmentCount: Int,
    val assistantTurnCount: Int = 0,
    val generationActive: Boolean = false,
)

enum class ChatOpensCommand { Send }

object ChatOpensCommandPolicy {
    fun commandsFor(state: PageState, task: GenerationTask): List<ChatOpensCommand> {
        val ready = !state.loginRequired &&
            state.mode == "chat" &&
            state.composerReady &&
            state.promptMatches &&
            state.attachmentCount == task.referenceCount &&
            state.sendEnabled &&
            !state.generationActive
        return if (ready) listOf(ChatOpensCommand.Send) else emptyList()
    }
}
