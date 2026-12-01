package com.huajing.canvas.mobile.data

import android.graphics.Bitmap
import android.net.Uri
import android.provider.MediaStore
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MediaStoreExporterTest {
    @Test
    fun savesPrivateResultToGalleryAndReturnsReadableUri() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = LocalImageStore(context)
        val png = ByteArrayOutputStream().use { output ->
            val bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
            try {
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, output)
            } finally {
                bitmap.recycle()
            }
            output.toByteArray()
        }
        val stored = store.saveResult(png, "image/png")
        val image = SavedImageEntity(
            id = stored.id,
            taskId = "task",
            deliveryId = "delivery",
            relativePath = stored.relativePath,
            mimeType = stored.mimeType,
            sha256 = stored.sha256,
            createdAt = 1L,
        )
        var exported: Uri? = null
        try {
            val result = MediaStoreExporter(context, store).save(image)
            exported = result.uri
            assertEquals("content", result.uri.scheme)
            val copied = context.contentResolver.openInputStream(result.uri)?.use { it.readBytes() }
            assertTrue(copied?.contentEquals(png) == true)
        } finally {
            exported?.let { context.contentResolver.delete(it, null, null) }
            store.delete(stored.relativePath)
        }
    }
}
