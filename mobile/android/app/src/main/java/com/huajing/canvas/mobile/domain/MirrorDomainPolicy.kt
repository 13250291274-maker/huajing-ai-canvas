package com.huajing.canvas.mobile.domain

import java.net.URI
import java.util.Locale

object MirrorDomainPolicy {
    private val domains = setOf("chatopens.com", "chatopens.ai", "chatopens.net", "chatopens.vip")

    fun isAllowed(uri: URI): Boolean {
        if (!uri.scheme.equals("https", ignoreCase = true) || uri.userInfo != null) return false
        if (uri.port != -1 && uri.port != 443) return false
        val host = uri.host?.lowercase(Locale.ROOT)?.takeIf { it.isNotBlank() } ?: return false
        if (host.endsWith('.')) return false
        return domains.any { host == it || host.endsWith(".$it") }
    }

    fun allowedOriginRules(): Set<String> = buildSet {
        domains.forEach { domain ->
            add("https://$domain")
            add("https://*.$domain")
        }
    }
}
