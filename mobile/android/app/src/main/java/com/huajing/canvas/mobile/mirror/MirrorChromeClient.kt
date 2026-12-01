package com.huajing.canvas.mobile.mirror

import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebChromeClient.FileChooserParams

class MirrorChromeClient(private val selectedAttachments: Array<Uri>) : WebChromeClient() {
    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams,
    ): Boolean {
        val acceptsImages = fileChooserParams.acceptTypes.any { it.isBlank() || it.startsWith("image/") || it == "*/*" }
        if (!acceptsImages || selectedAttachments.isEmpty()) {
            filePathCallback.onReceiveValue(emptyArray())
            return true
        }
        filePathCallback.onReceiveValue(selectedAttachments.copyOf())
        return true
    }
}
