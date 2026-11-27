package dev.tray.aiworkstation.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.ui.Ctx
import dev.tray.aiworkstation.ui.components.EmptyView
import dev.tray.aiworkstation.ui.components.Load
import dev.tray.aiworkstation.ui.components.LoadView
import dev.tray.aiworkstation.ui.components.MetricTile
import dev.tray.aiworkstation.ui.components.SectionCard
import dev.tray.aiworkstation.ui.components.StatusChip
import dev.tray.aiworkstation.ui.components.Tone
import dev.tray.aiworkstation.ui.components.rememberLoad
import dev.tray.aiworkstation.ui.components.shortTime
import dev.tray.aiworkstation.ui.components.toneForState
import dev.tray.aiworkstation.ui.theme.LocalAurora

@Composable
fun HomeScreen(x: Ctx, goTab: (Int) -> Unit) {
    val a = LocalAurora.current
    val summary = rememberLoad(x.project.id, tick = x.tick) { x.c.repo.summary(x.project.id) }
    val agents = rememberLoad(x.project.id, tick = x.tick) { x.c.repo.agents(x.project.id) }
    val approvals = rememberLoad(tick = x.tick) { x.c.repo.approvals("PENDING") }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text(x.project.objective, style = MaterialTheme.typography.bodyMedium, color = a.textSecondary)
        }
        item {
            val ag = (agents.state as? Load.Ok)?.value
            val ap = (approvals.state as? Load.Ok)?.value
            val sm = (summary.state as? Load.Ok)?.value
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MetricTile(stringResource(R.string.metric_agents_online), ag?.count { it.presence == "ONLINE" }?.toLong(), Modifier.weight(1f), Tone.SUCCESS)
                MetricTile(stringResource(R.string.metric_approvals), ap?.size?.toLong(), Modifier.weight(1f), if ((ap?.size ?: 0) > 0) Tone.WARNING else Tone.NEUTRAL)
                MetricTile(stringResource(R.string.metric_running), sm?.let { s -> listOf("CLAIMED", "RUNNING", "TESTING", "CHECKPOINTING").sumOf { s.tasks_by_state[it] ?: 0 }.toLong() }, Modifier.weight(1f), Tone.REALTIME)
            }
        }
        item {
            SectionCard(stringResource(R.string.pending_approvals), trailing = { TextButton(onClick = { goTab(4) }) { Text(stringResource(R.string.open)) } }) {
                LoadView(approvals.state, approvals.reload) {
                    val list = (approvals.state as? Load.Ok)?.value.orEmpty()
                    if (list.isEmpty()) Text(stringResource(R.string.no_pending_approvals), color = a.textSecondary, style = MaterialTheme.typography.bodySmall)
                    list.take(5).forEach { ap ->
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            StatusChip(ap.risk, toneForState(ap.risk))
                            Column(Modifier.weight(1f)) {
                                Text(ap.action, style = MaterialTheme.typography.bodyMedium)
                                Text("${ap.actor_name ?: ap.actor_id} · ${shortTime(ap.created_at)}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                            }
                        }
                    }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.agents_title)) {
                LoadView(agents.state, agents.reload) {
                    val list = (agents.state as? Load.Ok)?.value.orEmpty()
                    if (list.isEmpty()) EmptyView(stringResource(R.string.no_agents), stringResource(R.string.no_agents_hint))
                    list.forEach { ag -> AgentRow(ag) }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.recent_activity)) {
                LoadView(summary.state, summary.reload) {
                    val ev = (summary.state as? Load.Ok)?.value?.recent_events.orEmpty()
                    if (ev.isEmpty()) Text(stringResource(R.string.no_activity), color = a.textSecondary, style = MaterialTheme.typography.bodySmall)
                    ev.take(20).forEach { e ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(shortTime(e.occurred_at).takeLast(5), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                            Text(e.type, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            Text(e.actor?.display_name ?: e.actor?.kind ?: "", style = MaterialTheme.typography.bodySmall, color = a.textSecondary, maxLines = 1)
                        }
                    }
                }
            }
        }
    }
}
