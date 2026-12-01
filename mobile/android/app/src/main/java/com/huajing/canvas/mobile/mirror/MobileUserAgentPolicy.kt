package com.huajing.canvas.mobile.mirror

object MobileUserAgentPolicy {
    private val desktopMarkers = listOf("Windows NT", "Macintosh", "X11", "CrOS", "Win64")
    private val webKitVersionPattern = Regex("AppleWebKit/([0-9.]+)")
    private val chromeVersionPattern = Regex("Chrome/([0-9.]+)")

    fun androidMobileUserAgent(systemUserAgent: String): String {
        val isAndroidMobile = systemUserAgent.contains("Android", ignoreCase = true) &&
            systemUserAgent.contains("Mobile", ignoreCase = true) &&
            desktopMarkers.none { systemUserAgent.contains(it, ignoreCase = true) }
        if (isAndroidMobile) return systemUserAgent

        val webKitVersion = webKitVersionPattern.find(systemUserAgent)?.groupValues?.get(1) ?: "537.36"
        val chromeVersion = chromeVersionPattern.find(systemUserAgent)?.groupValues?.get(1) ?: "120.0.0.0"
        return "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/$webKitVersion " +
            "(KHTML, like Gecko) Chrome/$chromeVersion Mobile Safari/$webKitVersion"
    }
}
