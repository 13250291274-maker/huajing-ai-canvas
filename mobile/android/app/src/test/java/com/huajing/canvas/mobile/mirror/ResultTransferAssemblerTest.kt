package com.huajing.canvas.mobile.mirror

import java.nio.file.Files
import java.util.Base64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ResultTransferAssemblerTest {
    @Test
    fun assemblesOutOfOrderChunksAndIgnoresExactDuplicates() {
        val directory = Files.createTempDirectory("transfer-test").toFile()
        try {
            val assembler = ResultTransferAssembler(directory)
            val one = byteArrayOf(1, 2, 3)
            val two = byteArrayOf(4, 5)
            assertEquals(TransferStatus.Accepted, assembler.append("t", "d", 1, 2, "image/png", Base64.getEncoder().encodeToString(two)))
            assertEquals(TransferStatus.Duplicate, assembler.append("t", "d", 1, 2, "image/png", Base64.getEncoder().encodeToString(two)))
            assertEquals(TransferStatus.Accepted, assembler.append("t", "d", 0, 2, "image/png", Base64.getEncoder().encodeToString(one)))
            val completed = assembler.finish("t", "d")
            assertEquals("image/png", completed.mimeType)
            assertArrayEquals(byteArrayOf(1, 2, 3, 4, 5), completed.tempFile.readBytes())
            completed.tempFile.delete()
        } finally {
            directory.deleteRecursively()
        }
    }

    @Test
    fun rejectsMissingChunks() {
        val directory = Files.createTempDirectory("transfer-test").toFile()
        try {
            val assembler = ResultTransferAssembler(directory)
            assembler.append("t", "d", 0, 2, "image/png", Base64.getEncoder().encodeToString(byteArrayOf(1)))
            assertTrue(runCatching { assembler.finish("t", "d") }.isFailure)
        } finally {
            directory.deleteRecursively()
        }
    }
}
