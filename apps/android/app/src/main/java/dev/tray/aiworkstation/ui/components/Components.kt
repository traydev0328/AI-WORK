package dev.tray.aiworkstation.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.tray.aiworkstation.R
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.ui.theme.LocalAurora
import kotlinx.coroutines.launch
import kotlin.math.cos
import kotlin.math.sin

/** Result of a network load. Unknown/failed values are never shown as 0. */
sealed interface Load<out T> {
    data object Loading : Load<Nothing>
    data class Ok<T>(val value: T, val at: Long = System.currentTimeMillis()) : Load<T>
    data class Err(val message: String, val code: String?) : Load<Nothing>
}

class Loader<T>(val state: Load<T>, val reload: () -> Unit)

/** Loads on first composition, on [keys] change and whenever [tick] (realtime) changes. */
@Composable
fun <T> rememberLoad(vararg keys: Any?, tick: Int = 0, block: suspend () -> T): Loader<T> {
    var state by remember(*keys) { mutableStateOf<Load<T>>(Load.Loading) }
    var nonce by remember { mutableIntStateOf(0) }
    LaunchedEffect(*keys, tick, nonce) {
        state = try { Load.Ok(block()) } catch (e: ApiException) { Load.Err(e.message ?: e.code, e.code) } catch (e: Exception) { Load.Err(e.message ?: "error", null) }
    }
    return Loader(state) { nonce++ }
}

enum class Tone { NEUTRAL, ACCENT, SUCCESS, WARNING, DANGER, REALTIME }

@Composable
fun toneColor(t: Tone): Color {
    val a = LocalAurora.current
    return when (t) { Tone.NEUTRAL -> a.textSecondary; Tone.ACCENT -> a.accent; Tone.SUCCESS -> a.success; Tone.WARNING -> a.warning; Tone.DANGER -> a.danger; Tone.REALTIME -> a.realtime }
}

/** Status is always text + color (never color alone). */
@Composable
fun StatusChip(text: String, tone: Tone, modifier: Modifier = Modifier) {
    val c = toneColor(tone)
    Row(modifier.clip(RoundedCornerShape(8.dp)).background(c.copy(alpha = 0.12f)).padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(6.dp).clip(RoundedCornerShape(3.dp)).background(c))
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.labelMedium, color = c, maxLines = 1)
    }
}

fun toneForState(s: String): Tone = when (s) {
    "COMPLETED", "VERIFIED", "SUCCEEDED", "APPROVED", "ACTIVE", "ONLINE", "STOP_CONFIRMED", "CLOSED", "SPOKE", "CONNECTED", "HASH_VERIFIED" -> Tone.SUCCESS
    "FAILED", "BLOCKED", "REJECTED", "REVOKED", "DENY", "R4", "R5", "STOP_UNCONFIRMED", "TIMED_OUT", "CANCELED", "EXPIRED" -> Tone.DANGER
    "PENDING", "PENDING_APPROVAL", "REVIEW_REQUESTED", "REVIEWING", "WAITING_DEPENDENCY", "WAITING_WORKER", "RATE_LIMITED", "PAUSED", "HELD", "R3", "FIX_REQUIRED", "CANCEL_REQUESTED", "DECISION_PENDING", "SELF_REPORTED", "UNSIGNED" -> Tone.WARNING
    "RUNNING", "CLAIMED", "IN_PROGRESS", "OPEN", "CONNECTION_VERIFIED" -> Tone.REALTIME
    "READY", "ASSIGNED" -> Tone.ACCENT
    else -> Tone.NEUTRAL
}

@Composable
fun SectionCard(title: String? = null, modifier: Modifier = Modifier, trailing: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val a = LocalAurora.current
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(a.surface).border(1.dp, a.border, RoundedCornerShape(16.dp)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (title != null) Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            trailing?.invoke()
        }
        content()
    }
}

/** Metric tile: null → "— / 미확인" (never rendered as 0). */
@Composable
fun MetricTile(label: String, value: Long?, modifier: Modifier = Modifier, tone: Tone = Tone.NEUTRAL) {
    val a = LocalAurora.current
    val unknown = stringResource(R.string.unknown_value)
    Column(modifier.clip(RoundedCornerShape(14.dp)).background(a.surface).border(1.dp, a.border, RoundedCornerShape(14.dp)).padding(12.dp).semantics { contentDescription = "$label ${value ?: unknown}" }) {
        Text(label, style = MaterialTheme.typography.bodySmall, color = a.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.height(4.dp))
        Text(value?.toString() ?: unknown, style = if (value == null) MaterialTheme.typography.bodyMedium else dev.tray.aiworkstation.ui.theme.NumberStyle, color = if (value == null) a.textSecondary else toneColor(tone))
    }
}

/** Original geometric agent mark (no provider logos). */
@Composable
fun AgentMark(accent: Color, online: Boolean, modifier: Modifier = Modifier.size(36.dp)) {
    val a = LocalAurora.current
    Canvas(modifier) {
        val r = size.minDimension / 2f
        val c = Offset(size.width / 2, size.height / 2)
        val path = Path()
        for (i in 0 until 6) {
            val ang = Math.toRadians((60.0 * i) - 30.0)
            val p = Offset(c.x + r * 0.92f * cos(ang).toFloat(), c.y + r * 0.92f * sin(ang).toFloat())
            if (i == 0) path.moveTo(p.x, p.y) else path.lineTo(p.x, p.y)
        }
        path.close()
        drawPath(path, accent.copy(alpha = 0.18f))
        drawPath(path, accent, style = androidx.compose.ui.graphics.drawscope.Stroke(width = 2.dp.toPx()))
        drawCircle(if (online) a.success else a.textSecondary.copy(alpha = 0.5f), radius = r * 0.22f, center = Offset(c.x + r * 0.62f, c.y + r * 0.62f))
    }
}

@Composable
fun LoadView(state: Load<*>, onRetry: () -> Unit, content: @Composable () -> Unit) {
    AnimatedContent(targetState = state::class, transitionSpec = { fadeIn(tween(180)) togetherWith fadeOut(tween(120)) }, label = "load") { k ->
        when (k) {
            Load.Loading::class -> Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(Modifier.semantics { contentDescription = "loading" }) }
            Load.Err::class -> ErrorView((state as? Load.Err)?.message ?: "", (state as? Load.Err)?.code, onRetry)
            else -> content()
        }
    }
}

@Composable
fun ErrorView(message: String, code: String?, onRetry: () -> Unit) {
    val a = LocalAurora.current
    val friendly = when (code) {
        "NETWORK" -> stringResource(R.string.err_network)
        "FORBIDDEN", "SCOPE_DENIED", "NOT_MEMBER" -> stringResource(R.string.err_forbidden)
        "UNAUTHENTICATED", "TOKEN_REVOKED", "TOKEN_EXPIRED" -> stringResource(R.string.err_auth)
        "NOT_CONFIGURED" -> stringResource(R.string.err_not_configured)
        else -> null
    }
    SectionCard {
        Text(friendly ?: stringResource(R.string.err_generic), style = MaterialTheme.typography.titleMedium, color = a.danger)
        Text("$message${if (code != null) " ($code)" else ""}", style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
        OutlinedButton(onClick = onRetry, modifier = Modifier.height(48.dp)) { Text(stringResource(R.string.retry)) }
    }
}

@Composable
fun EmptyView(title: String, hint: String) {
    val a = LocalAurora.current
    Column(Modifier.fillMaxWidth().padding(vertical = 28.dp, horizontal = 12.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Canvas(Modifier.size(44.dp)) { drawCircle(a.accent.copy(alpha = 0.12f)); drawCircle(a.accent.copy(alpha = 0.35f), radius = size.minDimension / 5) }
        Text(title, style = MaterialTheme.typography.titleMedium)
        Text(hint, style = MaterialTheme.typography.bodySmall, color = a.textSecondary)
    }
}

/** Data age banner for cached values. */
@Composable
fun StaleBanner(fetchedAt: Long?, onRefresh: () -> Unit) {
    if (fetchedAt == null) return
    val ageS = (System.currentTimeMillis() - fetchedAt) / 1000
    if (ageS * 1000 < dev.tray.aiworkstation.data.STALE_AFTER_MS) return
    val a = LocalAurora.current
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(a.warning.copy(alpha = 0.12f)).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.stale_banner, ageS / 60), style = MaterialTheme.typography.bodySmall, color = a.warning, modifier = Modifier.weight(1f))
        OutlinedButton(onClick = onRefresh, modifier = Modifier.height(40.dp)) { Text(stringResource(R.string.refresh)) }
    }
}

@Composable
fun ActionButton(text: String, modifier: Modifier = Modifier, enabled: Boolean = true, danger: Boolean = false, onClick: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    val a = LocalAurora.current
    Button(
        onClick = { if (!busy) scope.launch { busy = true; try { onClick() } finally { busy = false } } },
        enabled = enabled && !busy, modifier = modifier.height(48.dp),
        colors = if (danger) androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = a.danger, contentColor = Color.White) else androidx.compose.material3.ButtonDefaults.buttonColors(),
    ) {
        if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(text)
    }
}

fun shortTime(iso: String?): String = iso?.replace('T', ' ')?.take(16) ?: "—"
fun bytes(n: Long): String = when { n < 1024 -> "$n B"; n < 1024 * 1024 -> "%.1f KB".format(n / 1024.0); n < 1024L * 1024 * 1024 -> "%.1f MB".format(n / 1048576.0); else -> "%.2f GB".format(n / 1073741824.0) }
