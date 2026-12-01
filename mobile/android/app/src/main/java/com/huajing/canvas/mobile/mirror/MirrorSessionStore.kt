package com.huajing.canvas.mobile.mirror

import android.content.Context
import android.webkit.CookieManager
import android.webkit.WebStorage
import com.huajing.canvas.mobile.domain.MirrorDomainPolicy
import java.net.URI

class MirrorSessionStore(context: Context) {
    private val preferences = context.getSharedPreferences("mirror-session", Context.MODE_PRIVATE)

    fun selectedUrl(): String = preferences.getString(KEY_URL, DEFAULT_URL) ?: DEFAULT_URL

    fun setSelectedUrl(url: String) {
        require(MirrorDomainPolicy.isAllowed(URI(url))) { "只能选择允许的 ChatOpens HTTPS 镜像网址" }
        preferences.edit().putString(KEY_URL, url).apply()
    }

    fun clearLoginState(onCleared: () -> Unit) {
        CookieManager.getInstance().removeAllCookies {
            CookieManager.getInstance().flush()
            WebStorage.getInstance().deleteAllData()
            onCleared()
        }
    }

    companion object {
        const val DEFAULT_URL = "https://www.chatopens.ai/"
        private const val KEY_URL = "selected_url"
    }
}
