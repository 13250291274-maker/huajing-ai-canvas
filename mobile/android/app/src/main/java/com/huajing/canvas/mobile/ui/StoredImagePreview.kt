package com.huajing.canvas.mobile.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

@Composable
fun StoredImagePreview(
    relativePath: String,
    contentDescription: String,
    resolveImage: suspend (String) -> File,
    modifier: Modifier = Modifier,
) {
    val bitmap = produceState<Bitmap?>(null, relativePath) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                val file = resolveImage(relativePath)
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.absolutePath, bounds)
                var sampleSize = 1
                while (bounds.outWidth / sampleSize > MAX_PREVIEW_SIZE || bounds.outHeight / sampleSize > MAX_PREVIEW_SIZE) {
                    sampleSize *= 2
                }
                BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sampleSize })
            }.getOrNull()
        }
    }.value
    if (bitmap == null) {
        Box(modifier.fillMaxWidth().heightIn(min = 72.dp, max = 300.dp), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
        }
    } else {
        Image(
            bitmap = bitmap.asImageBitmap(),
            contentDescription = contentDescription,
            contentScale = ContentScale.Fit,
            modifier = modifier.fillMaxWidth().heightIn(max = 300.dp),
        )
    }
}

private const val MAX_PREVIEW_SIZE = 1400
