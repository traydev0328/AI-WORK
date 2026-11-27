package dev.tray.aiworkstation.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import dev.tray.aiworkstation.BuildConfig
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.Approval
import dev.tray.aiworkstation.ui.Ctx
import dev.tray.aiworkstation.ui.components.ActionButton
import dev.tray.aiworkstation.ui.components.Load
import dev.tray.aiworkstation.ui.components.LoadView
import dev.tray.aiworkstation.ui.components.SectionCard
import dev.tray.aiworkstation.ui.components.StatusChip
import dev.tray.aiworkstation.ui.components.rememberLoad
import dev.tray.aiworkstation.ui.components.shortTime
import dev.tray.aiworkstation.ui.components.toneForState
import dev.tray.aiworkstation.ui.theme.LocalAurora
import dev.tray.aiworkstation.ui.theme.MonoStyle
import dev.tray.aiworkstation.ui.theme.ThemeMode

@Composable
fun SettingsScreen(x: Ctx, mode: ThemeMode, onTheme: (ThemeMode) -> Unit, onLoggedOut: () -> Unit) {
    val a = LocalAurora.current
    val approvals = rememberLoad(tick = x.tick) { x.c.repo.approvals() }
    var deciding by remember { mutableStateOf<Approval?>(null) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            SectionCard(stringResource(R.string.approvals_title)) {
                Text(stringResource(R.string.approvals_note), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                LoadView(approvals.state, approvals.reload) {
                    val list = (approvals.state as? Load.Ok)?.value.orEmpty()
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (list.isEmpty()) Text(stringResource(R.string.no_pending_approvals), color = a.textSecondary)
                        list.forEach { ap ->
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(ap.action, style = MaterialTheme.typography.titleMedium)
                                    Text("${ap.actor_name ?: ap.actor_id} · ${shortTime(ap.created_at)}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                                }
                                StatusChip(ap.risk, toneForState(ap.risk)); StatusChip(ap.state, toneForState(ap.state))
                            }
                            if (ap.state == "PENDING" || ap.state == "HELD") ActionButton(stringResource(R.string.review_decide)) { deciding = ap }
                        }
                    }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.theme)) {
                listOf(ThemeMode.SYSTEM to R.string.theme_system, ThemeMode.LIGHT to R.string.theme_light, ThemeMode.DARK to R.string.theme_dark).forEach { (m, s) ->
                    Row(verticalAlignment = Alignment.CenterVertically) { RadioButton(mode == m, { onTheme(m) }); Text(stringResource(s)) }
                }
            }
        }
        item {
            SectionCard(stringResource(R.string.about)) {
                Text(stringResource(R.string.server_info, x.c.repo.serverUrl ?: "—"), style = MaterialTheme.typography.bodySmall)
                Text(stringResource(R.string.owner_info, x.c.repo.ownerName() ?: "—"), style = MaterialTheme.typography.bodySmall)
                Text("v${BuildConfig.VERSION_NAME} (${BuildConfig.BUILD_TYPE})", style = MonoStyle)
                Text(stringResource(R.string.build_signing_note), style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
                ActionButton(stringResource(R.string.logout), danger = true) { x.c.realtime.disconnect(); x.c.repo.logout(); onLoggedOut() }
            }
        }
    }
    deciding?.let { ap -> DecideDialog(x, ap, onClose = { deciding = null; approvals.reload() }) }
}

/** Shows the exact request (hash, action, risk, summary, expiry); owner re-auth via owner key is required. */
@Composable
private fun DecideDialog(x: Ctx, ap: Approval, onClose: () -> Unit) {
    val a = LocalAurora.current
    var key by remember { mutableStateOf("") }
    var reason by remember { mutableStateOf("") }
    var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(ap.action) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("${stringResource(R.string.risk)}: ${ap.risk} · ${stringResource(R.string.expires)}: ${shortTime(ap.expires_at)}", style = MaterialTheme.typography.bodySmall)
                Text("request_hash ${ap.request_hash.take(16)}…", style = MonoStyle)
                Text(ap.summary?.toString()?.take(1200) ?: "", style = MonoStyle, color = a.textSecondary)
                OutlinedTextField(reason, { reason = it }, label = { Text(stringResource(R.string.reason)) }, modifier = Modifier.fillMaxWidth())
                OutlinedTextField(key, { key = it.trim() }, label = { Text(stringResource(R.string.owner_key_reauth)) }, singleLine = true, visualTransformation = PasswordVisualTransformation(), modifier = Modifier.fillMaxWidth())
                err?.let { Text(it, color = a.danger, style = MaterialTheme.typography.bodySmall) }
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(stringResource(R.string.reject), danger = true, enabled = key.isNotEmpty()) { err = decide(x, ap, "reject", key, reason); if (err == null) onClose() }
                ActionButton(stringResource(R.string.approve), enabled = key.isNotEmpty()) { err = decide(x, ap, "approve", key, reason); if (err == null) onClose() }
            }
        },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.close)) } },
    )
}

private suspend fun decide(x: Ctx, ap: Approval, d: String, key: String, reason: String): String? = try {
    x.c.repo.decideApproval(ap, d, key, reason); null
} catch (e: ApiException) { "${e.code}: ${e.message}" }
