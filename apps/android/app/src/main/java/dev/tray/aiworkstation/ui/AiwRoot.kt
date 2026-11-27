package dev.tray.aiworkstation.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Chat
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Hub
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.tray.aiworkstation.AppContainer
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.Project
import dev.tray.aiworkstation.data.realtime.RtSignal
import dev.tray.aiworkstation.data.realtime.RtState
import dev.tray.aiworkstation.ui.components.ActionButton
import dev.tray.aiworkstation.ui.components.Load
import dev.tray.aiworkstation.ui.components.LoadView
import dev.tray.aiworkstation.ui.components.rememberLoad
import dev.tray.aiworkstation.ui.screens.AiScreen
import dev.tray.aiworkstation.ui.screens.ChatScreen
import dev.tray.aiworkstation.ui.screens.DevScreen
import dev.tray.aiworkstation.ui.screens.HomeScreen
import dev.tray.aiworkstation.ui.screens.SettingsScreen
import dev.tray.aiworkstation.ui.screens.SetupScreen
import dev.tray.aiworkstation.ui.theme.AuroraTheme
import dev.tray.aiworkstation.ui.theme.LocalAurora
import dev.tray.aiworkstation.ui.theme.ThemeMode

@Composable
fun AiwRoot(c: AppContainer) {
    var mode by remember { mutableStateOf(ThemeMode.entries.getOrElse(c.uiPrefs.getInt("theme", 0)) { ThemeMode.SYSTEM }) }
    var loggedIn by remember { mutableStateOf(c.repo.isLoggedIn()) }
    AuroraTheme(mode) {
        Box(Modifier.fillMaxSize().background(LocalAurora.current.canvas)) {
            if (!loggedIn) SetupScreen(c) { loggedIn = true }
            else MainScaffold(c, mode, onTheme = { mode = it; c.uiPrefs.edit().putInt("theme", it.ordinal).apply() }, onLoggedOut = { loggedIn = false })
        }
    }
}

data class Ctx(val c: AppContainer, val project: Project, val projects: List<Project>, val tick: Int)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScaffold(c: AppContainer, mode: ThemeMode, onTheme: (ThemeMode) -> Unit, onLoggedOut: () -> Unit) {
    val projects = rememberLoad { c.repo.projects() }
    var projectId by rememberSaveable { mutableStateOf<String?>(null) }
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var tick by remember { mutableIntStateOf(0) }
    var showStop by remember { mutableStateOf(false) }
    var revoked by remember { mutableStateOf<String?>(null) }
    val rt by c.realtime.state.collectAsStateWithLifecycle()
    val list = (projects.state as? Load.Ok)?.value.orEmpty()
    val project = list.firstOrNull { it.id == projectId } ?: list.firstOrNull()

    // Session invalidated server-side → back to login
    LaunchedEffect(projects.state) {
        val e = projects.state as? Load.Err
        if (e?.code in setOf("UNAUTHENTICATED", "TOKEN_REVOKED", "REFRESH_REUSED") && !c.repo.isLoggedIn()) onLoggedOut()
    }
    // Lifecycle-aware realtime: connected only while the app is visible.
    LifecycleStartEffect(project?.id) {
        project?.let { c.realtime.connect(it.id) }
        onStopOrDispose { c.realtime.disconnect() }
    }
    LaunchedEffect(project?.id) {
        val pid = project?.id ?: return@LaunchedEffect
        c.realtime.signals.collect { s ->
            when (s) {
                is RtSignal.Event -> { c.repo.applyEvent(pid, s.event); tick++ }
                is RtSignal.Resync -> { c.repo.resync(pid); tick++ }
                is RtSignal.Revoked -> revoked = s.reason
                is RtSignal.Presence -> Unit
            }
        }
    }
    LaunchedEffect(rt) { if (rt == RtState.CONNECTED) runCatching { c.repo.flushDrafts() } }

    Scaffold(
        containerColor = LocalAurora.current.canvas,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = LocalAurora.current.canvas),
                title = { ProjectPicker(list, project) { projectId = it } },
                actions = {
                    RealtimeDot(rt)
                    Spacer(Modifier.width(8.dp))
                    TextButton(onClick = { showStop = true }, modifier = Modifier.height(48.dp).semantics { contentDescription = "emergency stop" }) {
                        Text(stringResource(R.string.stop_button), color = LocalAurora.current.danger, style = MaterialTheme.typography.labelLarge)
                    }
                },
            )
        },
        bottomBar = {
            NavigationBar(containerColor = LocalAurora.current.surface) {
                val items = listOf(Icons.Outlined.Home to R.string.tab_home, Icons.Outlined.Chat to R.string.tab_chat, Icons.Outlined.Code to R.string.tab_dev, Icons.Outlined.Hub to R.string.tab_ai, Icons.Outlined.Settings to R.string.tab_settings)
                items.forEachIndexed { i, (icon, label) ->
                    NavigationBarItem(selected = tab == i, onClick = { tab = i }, icon = { Icon(icon, contentDescription = null) }, label = { Text(stringResource(label)) })
                }
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            revoked?.let { Text(stringResource(R.string.permission_revoked, it), color = LocalAurora.current.danger, modifier = Modifier.padding(16.dp)) }
            LoadView(projects.state, projects.reload) {
                if (project == null) dev.tray.aiworkstation.ui.components.EmptyView(stringResource(R.string.no_projects), stringResource(R.string.no_projects_hint))
                else {
                    val ctx = Ctx(c, project, list, tick)
                    when (tab) {
                        0 -> HomeScreen(ctx) { tab = it }
                        1 -> ChatScreen(ctx)
                        2 -> DevScreen(ctx)
                        3 -> AiScreen(ctx)
                        else -> SettingsScreen(ctx, mode, onTheme) { onLoggedOut() }
                    }
                }
            }
        }
    }
    if (showStop) StopDialog(c, project) { showStop = false; tick++ }
}

@Composable
private fun ProjectPicker(list: List<Project>, current: Project?, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.clip(CircleShape).padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { open = true }, modifier = Modifier.height(48.dp)) {
                Column {
                    Text(current?.name ?: stringResource(R.string.app_name), style = MaterialTheme.typography.titleMedium, maxLines = 1)
                    if (current?.stopped == true) Text(stringResource(R.string.project_stopped), color = LocalAurora.current.danger, style = MaterialTheme.typography.labelMedium)
                }
                Icon(Icons.Outlined.ArrowDropDown, contentDescription = stringResource(R.string.choose_project))
            }
        }
        DropdownMenu(open, onDismissRequest = { open = false }) {
            list.forEach { p -> DropdownMenuItem(text = { Text(p.name) }, onClick = { onPick(p.id); open = false }) }
        }
    }
}

@Composable
private fun RealtimeDot(s: RtState) {
    val a = LocalAurora.current
    val (color, label) = when (s) {
        RtState.CONNECTED -> a.success to R.string.rt_connected
        RtState.CONNECTING, RtState.RESYNCING -> a.warning to R.string.rt_connecting
        RtState.REVOKED -> a.danger to R.string.rt_revoked
        RtState.DISCONNECTED -> a.textSecondary to R.string.rt_offline
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(4.dp))
        Text(stringResource(label), style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
    }
}

/** Emergency stop: blocks new leases/commands first, then requests cancellation. Shows the real server result. */
@Composable
private fun StopDialog(c: AppContainer, project: Project?, onClose: () -> Unit) {
    var scope by remember { mutableStateOf("global") }
    var reason by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<String?>(null) }
    val doneFmt = stringResource(R.string.stop_done)
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.stop_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.stop_explain), style = MaterialTheme.typography.bodySmall)
                Row(verticalAlignment = Alignment.CenterVertically) { RadioButton(scope == "global", { scope = "global" }); Text(stringResource(R.string.stop_scope_global)) }
                if (project != null) Row(verticalAlignment = Alignment.CenterVertically) { RadioButton(scope == "project", { scope = "project" }); Text(stringResource(R.string.stop_scope_project, project.name)) }
                OutlinedTextField(reason, { reason = it }, label = { Text(stringResource(R.string.reason)) }, modifier = Modifier.fillMaxWidth())
                result?.let { Text(it, color = LocalAurora.current.textSecondary, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = {
            ActionButton(stringResource(R.string.stop_confirm), danger = true, enabled = reason.isNotBlank() && result == null) {
                result = try {
                    val r = c.repo.stop(scope, if (scope == "project") project?.id else null, reason)
                    doneFmt.format(r.scope_type, r.policy_version)
                } catch (e: ApiException) { "${e.code}: ${e.message}" }
            }
        },
        dismissButton = { TextButton(onClick = onClose, modifier = Modifier.height(48.dp)) { Text(stringResource(R.string.close)) } },
    )
}
