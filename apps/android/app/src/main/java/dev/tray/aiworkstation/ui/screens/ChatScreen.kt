package dev.tray.aiworkstation.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SecondaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.db.CachedMessage
import dev.tray.aiworkstation.data.db.CachedRoom
import dev.tray.aiworkstation.ui.Ctx
import dev.tray.aiworkstation.ui.components.ActionButton
import dev.tray.aiworkstation.ui.components.EmptyView
import dev.tray.aiworkstation.ui.components.Load
import dev.tray.aiworkstation.ui.components.LoadView
import dev.tray.aiworkstation.ui.components.SectionCard
import dev.tray.aiworkstation.ui.components.StaleBanner
import dev.tray.aiworkstation.ui.components.StatusChip
import dev.tray.aiworkstation.ui.components.Tone
import dev.tray.aiworkstation.ui.components.rememberLoad
import dev.tray.aiworkstation.ui.components.shortTime
import dev.tray.aiworkstation.ui.components.toneForState
import dev.tray.aiworkstation.ui.theme.LocalAurora
import kotlinx.coroutines.launch

@Composable
fun ChatScreen(x: Ctx) {
    var seg by rememberSaveable { mutableIntStateOf(0) }
    var openRoom by rememberSaveable { mutableStateOf<String?>(null) }
    var openMeeting by rememberSaveable { mutableStateOf<String?>(null) }
    BackHandler(openRoom != null || openMeeting != null) { if (openRoom != null) openRoom = null else openMeeting = null }
    when {
        openRoom != null -> ChatRoom(x, openRoom!!) { openRoom = null }
        openMeeting != null -> MeetingDetail(x, openMeeting!!, onOpenRoom = { openRoom = it })
        else -> Column {
            SecondaryTabRow(selectedTabIndex = seg) {
                Tab(seg == 0, { seg = 0 }, text = { Text(stringResource(R.string.rooms)) })
                Tab(seg == 1, { seg = 1 }, text = { Text(stringResource(R.string.meetings)) })
            }
            if (seg == 0) RoomList(x) { openRoom = it } else MeetingList(x) { openMeeting = it }
        }
    }
}

@Composable
private fun RoomList(x: Ctx, onOpen: (String) -> Unit) {
    val a = LocalAurora.current
    val rooms by x.c.repo.roomsFlow(x.project.id).collectAsStateWithLifecycle(emptyList())
    var error by remember { mutableStateOf<String?>(null) }
    var nonce by remember { mutableIntStateOf(0) }
    LaunchedEffect(x.project.id, x.tick, nonce) { error = try { x.c.repo.refreshRooms(x.project.id); null } catch (e: ApiException) { "${e.code}: ${e.message}" } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item { StaleBanner(rooms.minOfOrNull { it.fetchedAt }.takeIf { error != null }) { nonce++ } }
        error?.let { item { Text(stringResource(R.string.offline_cached, it), color = a.warning, style = MaterialTheme.typography.bodySmall) } }
        if (rooms.isEmpty()) item { EmptyView(stringResource(R.string.no_rooms), stringResource(R.string.no_rooms_hint)) }
        items(rooms, key = { it.id }) { r -> RoomRow(r) { onOpen(r.id) } }
    }
}

@Composable
private fun RoomRow(r: CachedRoom, onClick: () -> Unit) {
    val a = LocalAurora.current
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(a.surface).clickable(onClick = onClick).heightIn(min = 56.dp).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(r.title, style = MaterialTheme.typography.titleMedium, maxLines = 1)
            Text(r.lastText ?: stringResource(R.string.no_messages_yet), style = MaterialTheme.typography.bodySmall, color = a.textSecondary, maxLines = 1)
        }
        if (r.unread > 0) StatusChip(r.unread.toString(), Tone.ACCENT)
    }
}

@Composable
private fun ChatRoom(x: Ctx, roomId: String, onBack: () -> Unit) {
    val a = LocalAurora.current
    val repo = x.c.repo
    val msgs by repo.messagesFlow(roomId).collectAsStateWithLifecycle(emptyList())
    val drafts by repo.draftsFlow(roomId).collectAsStateWithLifecycle(emptyList())
    var text by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    LaunchedEffect(roomId, x.tick) { error = try { repo.refreshMessages(roomId); null } catch (e: ApiException) { "${e.code}: ${e.message}" } }
    LaunchedEffect(msgs.size, drafts.size) {
        val total = msgs.size + drafts.size
        if (total > 0) listState.animateScrollToItem(total - 1)
        msgs.lastOrNull()?.let { repo.markRead(roomId, it.seq) }
    }
    Column(Modifier.fillMaxSize().imePadding()) {
        Row(Modifier.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack, modifier = Modifier.heightIn(min = 48.dp)) { Text("← " + stringResource(R.string.back)) }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = { scope.launch { runCatching { repo.loadOlder(roomId) } } }, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.load_older)) }
        }
        error?.let { Text(stringResource(R.string.offline_cached, it), color = a.warning, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp)) }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = listState, contentPadding = PaddingValues(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (msgs.isEmpty() && drafts.isEmpty()) item { EmptyView(stringResource(R.string.no_messages_yet), stringResource(R.string.no_messages_hint)) }
            items(msgs, key = { it.id }) { MessageBubble(it) }
            items(drafts, key = { "d" + it.localId }) { d ->
                Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
                    Column(Modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(14.dp)).background(a.accent.copy(alpha = 0.10f)).padding(10.dp)) {
                        Text(d.body, style = MaterialTheme.typography.bodyMedium)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            StatusChip(d.state, if (d.state == "FAILED") Tone.DANGER else Tone.WARNING)
                            if (d.state != "SENDING") TextButton(onClick = { scope.launch { if (d.state == "FAILED") repo.discardDraft(d) else repo.flushDrafts() } }) { Text(stringResource(if (d.state == "FAILED") R.string.discard else R.string.retry)) }
                        }
                        d.error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = a.textSecondary) }
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(text, { if (it.length <= 32000) text = it }, modifier = Modifier.weight(1f), placeholder = { Text(stringResource(R.string.message_hint)) }, maxLines = 5)
            ActionButton(stringResource(R.string.send), enabled = text.isNotBlank()) { val t = text; text = ""; repo.sendMessage(roomId, t) }
        }
    }
}

@Composable
private fun MessageBubble(m: CachedMessage) {
    val a = LocalAurora.current
    val mine = m.authorKind == "owner"
    val system = m.authorKind == "system"
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            // actor kinds are distinct: USER / real AI / SYSTEM
            StatusChip(when (m.authorKind) { "owner" -> stringResource(R.string.kind_user); "agent" -> stringResource(R.string.kind_ai); else -> "SYSTEM" }, if (system) Tone.NEUTRAL else if (mine) Tone.ACCENT else Tone.REALTIME)
            Text(m.authorName, style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
            Text("#${m.seq} · ${shortTime(m.createdAt).takeLast(5)}", style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
        }
        Column(Modifier.padding(top = 2.dp).widthIn(max = 330.dp).clip(RoundedCornerShape(14.dp)).background(if (system) a.canvas else if (mine) a.accent.copy(alpha = 0.14f) else a.surface).padding(10.dp)) {
            // rendered as plain text: no HTML/links are executed
            Text(if (m.state == "DELETED") stringResource(R.string.message_deleted) else m.body.orEmpty(), style = MaterialTheme.typography.bodyMedium, color = if (m.state == "DELETED") a.textSecondary else a.text)
            if (m.state == "EDITED") Text(stringResource(R.string.edited), style = MaterialTheme.typography.labelMedium, color = a.textSecondary)
        }
    }
}

@Composable
private fun MeetingList(x: Ctx, onOpen: (String) -> Unit) {
    val a = LocalAurora.current
    val ms = rememberLoad(x.project.id, tick = x.tick) { x.c.repo.meetings(x.project.id) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            LoadView(ms.state, ms.reload) {
                val list = (ms.state as? Load.Ok)?.value.orEmpty()
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (list.isEmpty()) EmptyView(stringResource(R.string.no_meetings), stringResource(R.string.no_meetings_hint))
                    list.forEach { m ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(a.surface).clickable { onOpen(m.id) }.heightIn(min = 56.dp).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(m.title, style = MaterialTheme.typography.titleMedium)
                                Text("${m.type} · ${stringResource(R.string.spoke_count, m.members.count { it.spoke_count > 0 }, m.members.size)}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                            }
                            StatusChip(m.state, toneForState(m.state))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MeetingDetail(x: Ctx, id: String, onOpenRoom: (String) -> Unit) {
    val a = LocalAurora.current
    val m = rememberLoad(id, tick = x.tick) { x.c.repo.meeting(id) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            LoadView(m.state, m.reload) {
                val mt = (m.state as? Load.Ok)?.value ?: return@LoadView
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SectionCard(mt.title, trailing = { StatusChip(mt.state, toneForState(mt.state)) }) {
                        Text(mt.purpose, style = MaterialTheme.typography.bodyMedium)
                        Text(stringResource(R.string.meeting_budget, mt.budget.messages_used, mt.budget.messages), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                        mt.halt_reason?.let { Text(stringResource(R.string.meeting_halted, it), color = a.warning, style = MaterialTheme.typography.bodySmall) }
                        ActionButton(stringResource(R.string.open_meeting_room)) { onOpenRoom(mt.room_id) }
                    }
                    SectionCard(stringResource(R.string.attendance)) {
                        Text(stringResource(R.string.attendance_note), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                        if (mt.members.isEmpty()) Text(stringResource(R.string.no_participants), color = a.textSecondary)
                        mt.members.forEach { mm ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(mm.display_name ?: mm.agent_id, modifier = Modifier.weight(1f))
                                StatusChip(mm.attendance, toneForState(mm.attendance))
                            }
                        }
                    }
                    SectionCard(stringResource(R.string.agenda)) { mt.agenda.forEach { ag -> Text("${ag.ordinal}. ${ag.topic} — ${ag.state}", style = MaterialTheme.typography.bodyMedium) } }
                    SectionCard(stringResource(R.string.decisions)) {
                        if (mt.decisions.isEmpty()) Text(stringResource(R.string.no_decisions), color = a.textSecondary, style = MaterialTheme.typography.bodySmall)
                        mt.decisions.forEach { d ->
                            Row(verticalAlignment = Alignment.CenterVertically) { Text(d.proposition, modifier = Modifier.weight(1f)); StatusChip(d.state, toneForState(d.state)) }
                            Text(stringResource(R.string.votes_summary, d.votes.count { it.choice == "approve" }, d.votes.count { it.choice == "reject" }, d.votes.count { it.choice == "abstain" }), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                        }
                    }
                }
            }
        }
    }
}
