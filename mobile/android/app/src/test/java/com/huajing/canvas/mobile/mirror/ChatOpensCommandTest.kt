package com.huajing.canvas.mobile.mirror

import com.huajing.canvas.mobile.domain.GenerationTask
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatOpensCommandTest {
    private val task = GenerationTask("t1", "p1", "蓝色陶杯", "1:1", referenceCount = 1)

    @Test
    fun sendRequiresVerifiedChatModePromptAndAllReferences() {
        val policy = ChatOpensCommandPolicy
        assertEquals(emptyList<ChatOpensCommand>(), policy.commandsFor(PageState(loginRequired = true, mode = "chat", composerReady = true, promptMatches = true, sendEnabled = true, attachmentCount = 1), task))
        assertEquals(emptyList<ChatOpensCommand>(), policy.commandsFor(PageState(loginRequired = false, mode = "work", composerReady = true, promptMatches = true, sendEnabled = true, attachmentCount = 1), task))
        assertEquals(emptyList<ChatOpensCommand>(), policy.commandsFor(PageState(loginRequired = false, mode = "chat", composerReady = true, promptMatches = false, sendEnabled = true, attachmentCount = 1), task))
        assertEquals(emptyList<ChatOpensCommand>(), policy.commandsFor(PageState(loginRequired = false, mode = "chat", composerReady = true, promptMatches = true, sendEnabled = true, attachmentCount = 0), task))
        assertEquals(emptyList<ChatOpensCommand>(), policy.commandsFor(PageState(loginRequired = false, mode = "chat", composerReady = true, promptMatches = true, sendEnabled = false, attachmentCount = 1), task))
        assertEquals(listOf(ChatOpensCommand.Send), policy.commandsFor(PageState(loginRequired = false, mode = "chat", composerReady = true, promptMatches = true, sendEnabled = true, attachmentCount = 1), task))
    }
}
