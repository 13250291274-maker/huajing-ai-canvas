package com.huajing.canvas.mobile.data

import androidx.room.Room
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Base64

@RunWith(AndroidJUnit4::class)
class GenerationRepositoryTest {
    private lateinit var database: AppDatabase
    private lateinit var imageStore: LocalImageStore
    private lateinit var projects: ProjectRepository
    private lateinit var tasks: GenerationRepository

    @Before
    fun setUp() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        database = Room.inMemoryDatabaseBuilder(context, AppDatabase::class.java).build()
        imageStore = LocalImageStore(context)
        projects = ProjectRepository(database.projectDao())
        tasks = GenerationRepository(database, imageStore)
    }

    @After
    fun tearDown() {
        database.close()
    }

    @Test
    fun repeatedDeliveryDoesNotCreateAnotherImage() = runBlocking {
        val project = projects.createProject("测试项目")
        val task = tasks.createTask(project.id, "蓝色陶杯", "1:1", emptyList())
        database.taskDao().updateTask(requireNotNull(database.taskDao().task(task.id)).copy(status = "Capturing"))
        val png = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

        val first = tasks.saveResult(task.id, "delivery-1", png, "image/png")
        val retry = tasks.saveResult(task.id, "delivery-1", png, "image/png")

        assertEquals(first.id, retry.id)
        assertEquals(1, database.taskDao().observeGallery().first().size)
        assertTrue(imageStore.resolve(first.relativePath).exists())
    }

    @Test
    fun resultCannotBeSavedBeforeCaptureState() = runBlocking {
        val project = projects.createProject("测试项目")
        val task = tasks.createTask(project.id, "蓝色陶杯", "1:1", emptyList())
        val png = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

        val failure = runCatching { tasks.saveResult(task.id, "delivery-2", png, "image/png") }.exceptionOrNull()

        assertNotNull(failure)
        assertTrue(database.taskDao().observeGallery().first().isEmpty())
    }
}
