package com.huajing.canvas.mobile.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import java.util.UUID

data class Project(val id: String, val name: String, val createdAt: Long)

class ProjectRepository(private val dao: ProjectDao) {
    suspend fun createProject(name: String): Project {
        val cleanName = name.trim()
        require(cleanName.isNotEmpty()) { "项目名称不能为空" }
        val project = Project(UUID.randomUUID().toString(), cleanName, System.currentTimeMillis())
        dao.insert(ProjectEntity(project.id, project.name, project.createdAt))
        return project
    }

    fun projects(): Flow<List<Project>> = dao.observeProjects().map { rows -> rows.map { Project(it.id, it.name, it.createdAt) } }

    suspend fun projectsNow(): List<Project> = dao.projectsNow().map { Project(it.id, it.name, it.createdAt) }
}
