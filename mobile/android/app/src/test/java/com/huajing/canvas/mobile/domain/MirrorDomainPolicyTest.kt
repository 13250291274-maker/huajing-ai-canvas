package com.huajing.canvas.mobile.domain

import java.net.URI
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MirrorDomainPolicyTest {
    @Test
    fun acceptsOnlyHttpsChatOpensDomains() {
        assertTrue(MirrorDomainPolicy.isAllowed(URI("https://www.chatopens.ai/")))
        assertTrue(MirrorDomainPolicy.isAllowed(URI("https://app.chatopens.net/path")))
        assertTrue(MirrorDomainPolicy.isAllowed(URI("https://chatopens.vip")))
        assertTrue(MirrorDomainPolicy.isAllowed(URI("https://chatopens.com:443/")))
        assertFalse(MirrorDomainPolicy.isAllowed(URI("http://www.chatopens.ai/")))
        assertFalse(MirrorDomainPolicy.isAllowed(URI("https://chatopens.ai.example.org/")))
        assertFalse(MirrorDomainPolicy.isAllowed(URI("https://chatopens.ai.attacker.com/")))
        assertFalse(MirrorDomainPolicy.isAllowed(URI("https://user:pass@chatopens.ai/")))
        assertFalse(MirrorDomainPolicy.isAllowed(URI("https://chatopens.ai:444/")))
    }
}
