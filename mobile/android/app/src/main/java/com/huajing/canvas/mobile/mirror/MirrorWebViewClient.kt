package com.huajing.canvas.mobile.mirror

import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceError
import android.webkit.WebView
import android.webkit.WebViewClient
import com.huajing.canvas.mobile.domain.MirrorDomainPolicy
import java.net.URI

open class MirrorWebViewClient(
    private val onBlocked: (String) -> Unit,
    private val onPageFailure: (String) -> Unit,
) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        val allowed = runCatching { MirrorDomainPolicy.isAllowed(URI(uri.toString())) }.getOrDefault(false)
        if (!allowed) onBlocked(uri.host ?: uri.scheme ?: "未知网址")
        return !allowed
    }

    override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
        val allowed = runCatching { MirrorDomainPolicy.isAllowed(URI(url)) }.getOrDefault(false)
        if (!allowed) {
            onBlocked(Uri.parse(url).host ?: Uri.parse(url).scheme ?: "未知网址")
            view.stopLoading()
            return
        }
        super.onPageStarted(view, url, favicon)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) onPageFailure("网页加载失败：${error.description}")
    }
}
