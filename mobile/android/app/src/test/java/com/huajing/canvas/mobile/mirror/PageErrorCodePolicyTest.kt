package com.huajing.canvas.mobile.mirror

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PageErrorCodePolicyTest {
    @Test
    fun acceptsOnlyAdapterErrorCodes() {
        assertTrue(PageErrorCodePolicy.isAllowed("result_image_not_found"))
        assertTrue(PageErrorCodePolicy.isAllowed("image_fetch_failed"))
        assertTrue(PageErrorCodePolicy.isAllowed("unsupported_image_type"))
        assertFalse(PageErrorCodePolicy.isAllowed("https://untrusted.example/"))
        assertFalse(PageErrorCodePolicy.isAllowed("arbitrary page text"))
    }
}
