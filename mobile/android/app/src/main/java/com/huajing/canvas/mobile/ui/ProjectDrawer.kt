package com.huajing.canvas.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.NavigationDrawerItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.huajing.canvas.mobile.data.Project

@Composable
fun ProjectDrawer(
    projects: List<Project>,
    activeProjectId: String?,
    selectedRoute: String,
    onProjectSelected: (Project) -> Unit,
    onRouteSelected: (String) -> Unit,
    onNewProject: () -> Unit,
) {
    ModalDrawerSheet {
        Column(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("画境", modifier = Modifier.padding(vertical = 10.dp))
            NavigationDrawerItem(label = { Text("新建会话") }, selected = selectedRoute == "workbench", onClick = { onRouteSelected("workbench") })
            HorizontalDivider()
            Text("项目", modifier = Modifier.padding(top = 8.dp))
            projects.forEach { project ->
                NavigationDrawerItem(
                    label = { Text(project.name) },
                    selected = activeProjectId == project.id,
                    onClick = { onProjectSelected(project) },
                )
            }
            NavigationDrawerItem(label = { Text("＋ 新建项目") }, selected = false, onClick = onNewProject)
            HorizontalDivider()
            NavigationDrawerItem(label = { Text("提示词库") }, selected = selectedRoute == "prompts", onClick = { onRouteSelected("prompts") })
            NavigationDrawerItem(label = { Text("作品库") }, selected = selectedRoute == "gallery", onClick = { onRouteSelected("gallery") })
            NavigationDrawerItem(label = { Text("设置") }, selected = selectedRoute == "settings", onClick = { onRouteSelected("settings") })
        }
    }
}
