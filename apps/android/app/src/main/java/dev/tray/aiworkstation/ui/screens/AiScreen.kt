package dev.tray.aiworkstation.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SecondaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.api.Agent
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.InvitationCreated
import dev.tray.aiworkstation.ui.Ctx
import dev.tray.aiworkstation.ui.components.ActionButton
import dev.tray.aiworkstation.ui.components.AgentMark
import dev.tray.aiworkstation.ui.components.EmptyView
import dev.tray.aiworkstation.ui.components.Load
import dev.tray.aiworkstation.ui.components.LoadView
import dev.tray.aiworkstation.ui.components.SectionCard
import dev.tray.aiworkstation.ui.components.StatusChip
import dev.tray.aiworkstation.ui.components.rememberLoad
import dev.tray.aiworkstation.ui.components.shortTime
import dev.tray.aiworkstation.ui.components.toneForState
import dev.tray.aiworkstation.ui.theme.AgentAccents
import dev.tray.aiworkstation.ui.theme.LocalAurora
import dev.tray.aiworkstation.ui.theme.MonoStyle

@Composable
fun AgentRow(ag: Agent) {
    val a = LocalAurora.current
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        AgentMark(AgentAccents.parse(ag.accent), ag.presence == "ONLINE")
        Column(Modifier.weight(1f)) {
            Text(ag.display_name, style = MaterialTheme.typography.titleMedium)
            Text("${ag.claimed_provider ?: "—"} / ${ag.claimed_model ?: "—"} · ${ag.connection_method}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
            Text(stringResource(R.string.last_seen, shortTime(ag.last_seen_at)), style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            StatusChip(ag.presence, toneForState(ag.presence))
            StatusChip(ag.identity_status, toneForState(ag.identity_status))
        }
    }
}

@Composable
fun AiScreen(x: Ctx) {
    var seg by rememberSaveable { mutableIntStateOf(0) }
    Column {
        SecondaryTabRow(selectedTabIndex = seg) {
            listOf(R.string.seg_agents, R.string.seg_invites, R.string.seg_devices).forEachIndexed { i, s -> Tab(seg == i, { seg = i }, text = { Text(stringResource(s)) }) }
        }
        when (seg) { 0 -> Agents(x); 1 -> Invitations(x); else -> Devices(x) }
    }
}

@Composable
private fun Agents(x: Ctx) {
    val a = LocalAurora.current
    val agents = rememberLoad(tick = x.tick) { x.c.repo.agents() }
    val regs = rememberLoad(tick = x.tick) { x.c.repo.registrations() }
    var role by remember { mutableStateOf("developer") }
    var msg by remember { mutableStateOf<String?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            SectionCard(stringResource(R.string.pending_registrations)) {
                Text(stringResource(R.string.self_reported_note), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                LoadView(regs.state, regs.reload) {
                    val list = (regs.state as? Load.Ok)?.value.orEmpty()
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (list.isEmpty()) Text(stringResource(R.string.no_pending_registrations), color = a.textSecondary, style = MaterialTheme.typography.bodySmall)
                        if (list.isNotEmpty()) OutlinedTextField(role, { role = it.trim() }, label = { Text(stringResource(R.string.role)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                        list.forEach { r ->
                            Text("${r.display_name ?: r.agent_id} · ${r.claimed_provider ?: "—"}/${r.claimed_model ?: "—"} · ${shortTime(r.created_at)}", style = MaterialTheme.typography.bodyMedium)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                ActionButton(stringResource(R.string.approve)) { msg = try { x.c.repo.decideRegistration(r.id, true, role, listOf(x.project.id)); regs.reload(); null } catch (e: ApiException) { "${e.code}: ${e.message}" } }
                                ActionButton(stringResource(R.string.reject), danger = true) { msg = try { x.c.repo.decideRegistration(r.id, false, role, emptyList()); regs.reload(); null } catch (e: ApiException) { "${e.code}: ${e.message}" } }
                            }
                        }
                        msg?.let { Text(it, color = a.danger) }
                    }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.agents_title)) {
                LoadView(agents.state, agents.reload) {
                    val list = (agents.state as? Load.Ok)?.value.orEmpty()
                    Column {
                        if (list.isEmpty()) EmptyView(stringResource(R.string.no_agents), stringResource(R.string.no_agents_hint))
                        list.forEach { AgentRow(it) }
                    }
                }
            }
        }
    }
}

@Composable
private fun Invitations(x: Ctx) {
    val a = LocalAurora.current
    val clip = LocalClipboardManager.current
    val invites = rememberLoad(tick = x.tick) { x.c.repo.invitations() }
    var label by remember { mutableStateOf("") }
    var hours by remember { mutableStateOf("72") }
    var uses by remember { mutableStateOf("1") }
    val selected = remember { mutableStateOf(setOf(x.project.id)) }
    var created by remember { mutableStateOf<InvitationCreated?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        created?.let { c ->
            item {
                SectionCard(stringResource(R.string.invite_created)) {
                    Text(stringResource(R.string.invite_once_warning), color = a.warning, style = MaterialTheme.typography.bodySmall)
                    Text(c.code, style = MonoStyle)
                    ActionButton(stringResource(R.string.copy)) { clip.setText(AnnotatedString(c.code)) }
                    Text(stringResource(R.string.clipboard_warning), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                    ActionButton(stringResource(R.string.hide_code)) { created = null }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.new_invite)) {
                OutlinedTextField(label, { label = it }, label = { Text(stringResource(R.string.label)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(hours, { hours = it.filter(Char::isDigit).take(3) }, label = { Text(stringResource(R.string.hours)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f))
                    OutlinedTextField(uses, { uses = it.filter(Char::isDigit).take(3) }, label = { Text(stringResource(R.string.max_uses)) }, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.weight(1f))
                }
                Text(stringResource(R.string.allowed_projects), style = MaterialTheme.typography.labelLarge)
                x.projects.forEach { p ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Checkbox(p.id in selected.value, { on -> selected.value = if (on) selected.value + p.id else selected.value - p.id })
                        Text(p.name)
                    }
                }
                err?.let { Text(it, color = a.danger) }
                ActionButton(stringResource(R.string.create_invite), enabled = selected.value.isNotEmpty()) {
                    err = null
                    try { created = x.c.repo.createInvitation(label, hours.toIntOrNull() ?: 72, uses.toIntOrNull() ?: 1, selected.value.toList()); invites.reload() } catch (e: ApiException) { err = "${e.code}: ${e.message}" }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.invitations)) {
                LoadView(invites.state, invites.reload) {
                    val list = (invites.state as? Load.Ok)?.value.orEmpty()
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (list.isEmpty()) Text(stringResource(R.string.no_invites), color = a.textSecondary)
                        list.forEach { inv ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(inv.label ?: inv.id, style = MaterialTheme.typography.bodyMedium)
                                    Text(stringResource(R.string.invite_usage, inv.consumed, inv.max_uses, shortTime(inv.expires_at)), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                                }
                                StatusChip(inv.state, toneForState(inv.state))
                            }
                            if (inv.state == "ACTIVE") ActionButton(stringResource(R.string.revoke), danger = true) { try { x.c.repo.revokeInvitation(inv.id); invites.reload() } catch (e: ApiException) { err = "${e.code}: ${e.message}" } }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Devices(x: Ctx) {
    val a = LocalAurora.current
    val ws = rememberLoad(tick = x.tick) { x.c.repo.workers() }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            LoadView(ws.state, ws.reload) {
                val list = (ws.state as? Load.Ok)?.value.orEmpty()
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (list.isEmpty()) EmptyView(stringResource(R.string.no_devices), stringResource(R.string.no_devices_hint))
                    list.forEach { w ->
                        SectionCard(w.display_name, trailing = { StatusChip(if (w.online) "ONLINE" else "OFFLINE", if (w.online) toneForState("ONLINE") else toneForState("OFFLINE")) }) {
                            Text("${w.platform} ${w.arch} · ${w.trust_state}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                            Text(stringResource(R.string.last_seen, shortTime(w.last_heartbeat)), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                            if (w.resources_stale) Text(stringResource(R.string.telemetry_stale), style = MaterialTheme.typography.bodySmall, color = a.warning)
                            Text(w.capabilities.joinToString(" · "), style = MonoStyle)
                        }
                    }
                }
            }
        }
    }
}
