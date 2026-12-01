package com.huajing.canvas.mobile

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.huajing.canvas.mobile.mirror.ChatOpensBrowserScreen
import com.huajing.canvas.mobile.mirror.MirrorSessionStore

class MainActivity : ComponentActivity() {
    private val mirrorSessionStore by lazy { MirrorSessionStore(applicationContext) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { ChatOpensBrowserScreen(mirrorSessionStore) }
    }
}
