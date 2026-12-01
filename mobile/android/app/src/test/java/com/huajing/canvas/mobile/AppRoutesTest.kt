package com.huajing.canvas.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class AppRoutesTest {
    @Test
    fun browserIsTheInitialRoute() {
        assertEquals("browser", RootRoute.startDestination)
        assertEquals("ChatOpens GPT", RootRoute.appName)
    }
}
