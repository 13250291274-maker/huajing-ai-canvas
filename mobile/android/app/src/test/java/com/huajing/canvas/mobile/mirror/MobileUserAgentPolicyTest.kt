package com.huajing.canvas.mobile.mirror

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileUserAgentPolicyTest {
    @Test
    fun desktopUserAgentIsConvertedToAndroidMobileUserAgent() {
        val userAgent = MobileUserAgentPolicy.androidMobileUserAgent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        )

        assertTrue(userAgent.contains("Android"))
        assertTrue(userAgent.contains("Mobile"))
        assertFalse(userAgent.contains("Windows NT"))
        assertFalse(userAgent.contains("Macintosh"))
        assertFalse(userAgent.contains("X11"))
    }
}
