package dev.tray.aiworkstation.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.DownloadResult
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.JobOutput
import dev.tray.aiworkstation.ui.Ctx
import dev.tray.aiworkstation.ui.components.ActionButton
import dev.tray.aiworkstation.ui.components.EmptyView
import dev.tray.aiworkstation.ui.components.Load
import dev.tray.aiworkstation.ui.components.LoadView
import dev.tray.aiworkstation.ui.components.SectionCard
import dev.tray.aiworkstation.ui.components.StaleBanner
import dev.tray.aiworkstation.ui.components.StatusChip
import dev.tray.aiworkstation.ui.components.Tone
import dev.tray.aiworkstation.ui.components.bytes
import dev.tray.aiworkstation.ui.components.rememberLoad
import dev.tray.aiworkstation.ui.components.shortTime
import dev.tray.aiworkstation.ui.components.toneForState
import dev.tray.aiworkstation.ui.theme.LocalAurora
import dev.tray.aiworkstation.ui.theme.MonoStyle
import kotlinx.coroutines.delay

@Composable
fun DevScreen(x: Ctx) {
    var seg by rememberSaveable { mutableIntStateOf(0) }
    var task by rememberSaveable { mutableStateOf<String?>(null) }
    var job by rememberSaveable { mutableStateOf<String?>(null) }
    var file by rememberSaveable { mutableStateOf<String?>(null) } // "wid|path"
    BackHandler(task != null || job != null || file != null) { task = null; job = null; file = null }
    when {
        task != null -> TaskDetail(x, task!!)
        job != null -> JobLog(x, job!!)
        file != null -> FileDiff(x, file!!.substringBefore('|'), file!!.substringAfter('|'))
        else -> Column {
            ScrollableTabRow(selectedTabIndex = seg, edgePadding = 8.dp) {
                listOf(R.string.seg_tasks, R.string.seg_files, R.string.seg_jobs, R.string.seg_artifacts).forEachIndexed { i, s -> Tab(seg == i, { seg = i }, text = { Text(stringResource(s)) }) }
            }
            when (seg) {
                0 -> TaskList(x) { task = it }
                1 -> FileBrowser(x) { w, p -> file = "$w|$p" }
                2 -> JobList(x) { job = it }
                else -> ArtifactList(x)
            }
        }
    }
}

@Composable
private fun TaskList(x: Ctx, onOpen: (String) -> Unit) {
    val a = LocalAurora.current
    val tasks by x.c.repo.tasksFlow(x.project.id).collectAsStateWithLifecycle(emptyList())
    var error by remember { mutableStateOf<String?>(null) }
    var nonce by remember { mutableIntStateOf(0) }
    LaunchedEffect(x.project.id, x.tick, nonce) { error = try { x.c.repo.refreshTasks(x.project.id); null } catch (e: ApiException) { "${e.code}: ${e.message}" } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { StaleBanner(tasks.minOfOrNull { it.fetchedAt }.takeIf { error != null }) { nonce++ } }
        error?.let { item { Text(stringResource(R.string.offline_cached, it), color = a.warning, style = MaterialTheme.typography.bodySmall) } }
        if (tasks.isEmpty()) item { EmptyView(stringResource(R.string.no_tasks), stringResource(R.string.no_tasks_hint)) }
        items(tasks, key = { it.id }) { t ->
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(a.surface).clickable { onOpen(t.id) }.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(t.title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f), maxLines = 2)
                    StatusChip(t.state, toneForState(t.state))
                }
                Text("${t.priority} · ${t.assigneeName ?: stringResource(R.string.unassigned)}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                if (t.total > 0) {
                    LinearProgressIndicator(progress = { t.verified.toFloat() / t.total }, modifier = Modifier.fillMaxWidth())
                    Text(stringResource(R.string.verified_criteria, t.verified, t.total), style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
                }
            }
        }
    }
}

@Composable
private fun TaskDetail(x: Ctx, id: String) {
    val a = LocalAurora.current
    val t = rememberLoad(id, tick = x.tick) { x.c.repo.task(id) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            LoadView(t.state, t.reload) {
                val task = (t.state as? Load.Ok)?.value ?: return@LoadView
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SectionCard(task.title, trailing = { StatusChip(task.state, toneForState(task.state)) }) {
                        Text(task.objective, style = MaterialTheme.typography.bodyMedium)
                        Text("${task.priority} · ${stringResource(R.string.attempts, task.attempts, task.max_attempts)}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                        task.branch?.let { Text(it, style = MonoStyle, color = a.textSecondary) }
                        task.submitted_commit?.let { Text("commit $it", style = MonoStyle) }
                        task.lease?.let { Text(stringResource(R.string.lease_info, it.holder_name ?: it.holder_id ?: "?", it.fence, shortTime(it.expires_at)), style = MaterialTheme.typography.bodySmall, color = a.realtime) }
                        task.last_error?.let { Text(it, color = a.danger, style = MaterialTheme.typography.bodySmall) }
                    }
                    SectionCard(stringResource(R.string.acceptance_criteria)) {
                        Text(stringResource(R.string.progress_basis), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                        task.acceptance_criteria.forEachIndexed { i, c -> Text("${i + 1}. $c", style = MaterialTheme.typography.bodyMedium) }
                        Text(stringResource(R.string.verified_criteria, task.progress.verified_criteria, task.progress.total_criteria), style = MaterialTheme.typography.labelMedium)
                    }
                    SectionCard(stringResource(R.string.timeline)) {
                        if (task.timeline.isEmpty()) Text(stringResource(R.string.no_activity), color = a.textSecondary)
                        task.timeline.take(40).forEach { e -> Text("${shortTime(e.occurred_at)}  ${e.type}  ${e.actor?.display_name ?: ""}", style = MonoStyle) }
                    }
                }
            }
        }
    }
}

@Composable
private fun FileBrowser(x: Ctx, onOpen: (String, String) -> Unit) {
    val a = LocalAurora.current
    val ws = rememberLoad(x.project.id, tick = x.tick) { x.c.repo.workspaces(x.project.id) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    val wid = selected ?: (ws.state as? Load.Ok)?.value?.firstOrNull()?.id
    val files = rememberLoad(wid, tick = x.tick) { wid?.let { x.c.repo.files(it) }.orEmpty() }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            LoadView(ws.state, ws.reload) {
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    (ws.state as? Load.Ok)?.value.orEmpty().forEach { w ->
                        TextButton(onClick = { selected = w.id }, modifier = Modifier.heightIn(min = 48.dp)) { Text("${if (w.id == wid) "● " else ""}${w.title} (${w.file_count})") }
                    }
                }
            }
        }
        item {
            LoadView(files.state, files.reload) {
                val list = (files.state as? Load.Ok)?.value.orEmpty()
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (list.isEmpty()) EmptyView(stringResource(R.string.no_files), stringResource(R.string.no_files_hint))
                    list.forEach { f ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { if (wid != null) onOpen(wid, f.path) }.heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(f.path, style = MonoStyle, modifier = Modifier.weight(1f))
                            Text("v${f.version} · ${bytes(f.size)}", style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun FileDiff(x: Ctx, wid: String, path: String) {
    val a = LocalAurora.current
    val hist = rememberLoad(wid, path) { x.c.repo.history(wid, path) }
    var to by remember { mutableIntStateOf(0) }
    val latest = (hist.state as? Load.Ok)?.value?.firstOrNull()?.version ?: 0
    val target = if (to == 0) latest else to
    val diff = rememberLoad(wid, path, target) { if (target > 0) x.c.repo.diff(wid, path, target - 1, target) else null }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { Text(path, style = MonoStyle) }
        item {
            LoadView(hist.state, hist.reload) {
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    (hist.state as? Load.Ok)?.value.orEmpty().forEach { v -> TextButton(onClick = { to = v.version }, modifier = Modifier.heightIn(min = 48.dp)) { Text("${if (v.version == target) "● " else ""}v${v.version} ${v.op}") } }
                }
            }
        }
        item {
            LoadView(diff.state, diff.reload) {
                val d = (diff.state as? Load.Ok)?.value
                if (d == null) EmptyView(stringResource(R.string.no_diff), "")
                else Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(a.surface).horizontalScroll(rememberScrollState()).padding(8.dp)) {
                    Text(stringResource(R.string.diff_summary, d.from, d.to, d.added, d.removed), style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
                    if (d.binary) Text(stringResource(R.string.binary_file), color = a.textSecondary)
                    if (d.truncated) Text(stringResource(R.string.diff_truncated), color = a.warning)
                    d.hunks.take(3000).forEach { l ->
                        val bg = when (l.op) { "+" -> a.success.copy(alpha = 0.12f); "-" -> a.danger.copy(alpha = 0.12f); else -> a.surface }
                        Text("${l.op} ${l.line}", style = MonoStyle, modifier = Modifier.background(bg).padding(horizontal = 4.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun JobList(x: Ctx, onOpen: (String) -> Unit) {
    val a = LocalAurora.current
    val jobs = rememberLoad(x.project.id, tick = x.tick) { x.c.repo.jobs(x.project.id) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            LoadView(jobs.state, jobs.reload) {
                val list = (jobs.state as? Load.Ok)?.value.orEmpty()
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (list.isEmpty()) EmptyView(stringResource(R.string.no_jobs), stringResource(R.string.no_jobs_hint))
                    list.forEach { j ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(a.surface).clickable { onOpen(j.id) }.heightIn(min = 56.dp).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("${j.kind} · ${j.command?.get("executable")?.toString()?.trim('"') ?: ""}", style = MaterialTheme.typography.titleMedium)
                                Text("${shortTime(j.created_at)} · exit ${j.exit_code ?: "—"}${j.state_reason?.let { " · $it" } ?: ""}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary, maxLines = 2)
                            }
                            StatusChip(j.state, toneForState(j.state))
                        }
                    }
                }
            }
        }
    }
}

/** Read-only log view; polls only while visible and while the job is not terminal. */
@Composable
private fun JobLog(x: Ctx, id: String) {
    val a = LocalAurora.current
    val lines = remember { mutableStateListOf<JobOutput>() }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(id) {
        var after = 0L
        while (true) {
            try {
                val more = x.c.repo.jobOutput(id, after)
                if (more.isNotEmpty()) { lines.addAll(more); after = more.last().seq; if (lines.size > 5000) lines.removeRange(0, lines.size - 5000) }
                error = null
            } catch (e: ApiException) { error = "${e.code}: ${e.message}" }
            delay(2000)
        }
    }
    LazyColumn(Modifier.fillMaxSize().background(a.surface), contentPadding = PaddingValues(10.dp)) {
        item { Text(stringResource(R.string.read_only_log), style = MaterialTheme.typography.labelMedium, color = a.textSecondary) }
        error?.let { item { Text(it, color = a.danger) } }
        if (lines.isEmpty()) item { Text(stringResource(R.string.no_output), color = a.textSecondary) }
        items(lines, key = { it.seq }) { l -> Text(l.data, style = MonoStyle, color = if (l.channel == "stderr") a.danger else a.text) }
    }
}

@Composable
private fun ArtifactList(x: Ctx) {
    val a = LocalAurora.current
    val arts = rememberLoad(x.project.id, tick = x.tick) { x.c.repo.artifacts(x.project.id) }
    var result by remember { mutableStateOf<DownloadResult?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        result?.let { r -> item { SectionCard(stringResource(if (r.verified) R.string.download_verified else R.string.download_mismatch)) { Text("sha256 ${r.sha256}", style = MonoStyle); Text(if (r.verified) r.file.absolutePath else stringResource(R.string.download_deleted), style = MaterialTheme.typography.bodySmall, color = a.textSecondary) } } }
        err?.let { item { Text(it, color = a.danger) } }
        item {
            LoadView(arts.state, arts.reload) {
                val list = (arts.state as? Load.Ok)?.value.orEmpty()
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (list.isEmpty()) EmptyView(stringResource(R.string.no_artifacts), stringResource(R.string.no_artifacts_hint))
                    list.forEach { art ->
                        SectionCard(art.name, trailing = { StatusChip(art.signing_state, toneForState(art.signing_state)) }) {
                            Text("${art.format} · ${bytes(art.size)} · ${shortTime(art.created_at)}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                            Text("sha256 ${art.sha256}", style = MonoStyle)
                            ActionButton(stringResource(R.string.download_verify)) {
                                err = null
                                try { result = x.c.repo.download(art) } catch (e: ApiException) { err = "${e.code}: ${e.message}" }
                            }
                        }
                    }
                }
            }
        }
    }
}
@Suppress("unused") private val toneRef = Tone.NEUTRAL
