package com.tray.controldeck.ui

import android.view.HapticFeedbackConstants
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.tray.controldeck.net.RunState
import com.tray.controldeck.net.TileRun
import com.tray.controldeck.protocol.Tile
import com.tray.controldeck.protocol.bool
import com.tray.controldeck.protocol.num
import com.tray.controldeck.protocol.obj
import com.tray.controldeck.protocol.str
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import kotlin.math.cos
import kotlin.math.sin

/** Everything a tile needs from the deck, passed down explicitly (no hidden globals). */
data class TileEnv(
    val tokens: Tokens,
    val online: Boolean,
    val reduceMotion: Boolean,
    val longPressMs: Long,
    val doubleTapMs: Long,
    val haptics: Boolean,
    val visible: Boolean,
    val onGesture: (Tile, String) -> Unit,
    val assetPath: (String) -> String?,
)

@Composable
fun TileView(tile: Tile, env: TileEnv, run: TileRun?, modifier: Modifier = Modifier) {
    val deck = LocalDeck.current
    val shape = RoundedCornerShape(env.tokens.radius.dp)
    val accent = parseColor(tile.style.accent, env.tokens.accent)
    val bg = parseColor(tile.style.background, env.tokens.surface)
    Box(modifier
        .clip(shape)
        .background(bg)
        .then(if (env.tokens.outline || env.tokens.glow) Modifier.border(1.dp, accent.copy(alpha = if (env.tokens.glow) 0.55f else 0.25f), shape) else Modifier)
        .semantics { contentDescription = tile.a11yLabel ?: tile.label }) {
        when (tile.kind) {
            "action" -> ActionTile(tile, env, run, accent)
            "sensor" -> SensorTile(tile, env, accent)
            "slider" -> SliderTile(tile, env, accent)
            "dial" -> DialTile(tile, env, accent)
            "joystick" -> JoystickTile(tile, env, accent)
            "touchpad" -> TouchpadTile(tile, env, accent)
            "video" -> VideoTile(tile, env, accent)
            "image" -> ImageTile(tile, env)
            "clock" -> ClockTile(tile, env, accent)
            "nowPlaying" -> NowPlayingTile(env, accent, deck)
            "visualizer" -> VisualizerTile(env, accent)
            else -> Label(tile.label, env.tokens.text, Modifier.align(Alignment.Center))
        }
    }
}

@Composable
private fun Label(text: String, color: Color, modifier: Modifier = Modifier, size: Int = 15, weight: FontWeight = FontWeight.SemiBold, lines: Int = 2) =
    Text(text, modifier, color = color, fontSize = size.sp, fontWeight = weight, maxLines = lines, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center, lineHeight = (size + 3).sp)

@Composable
fun BoxScope.ActionTile(tile: Tile, env: TileEnv, run: TileRun?, accent: Color) {
    val deck = LocalDeck.current
    val view = LocalView.current
    var pressed by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (pressed) env.tokens.pressScale else 1f, if (env.reduceMotion) tween(0) else spring(dampingRatio = 0.55f, stiffness = 900f), label = "press")
    val bindings = tile.bindings
    val hasLong = bindings.containsKey("longPress")
    val hasDouble = bindings.containsKey("doubleTap")
    val actions = deck.profile?.let { p -> bindings.mapValues { p.action(it.value.actionId) } } ?: emptyMap()
    val local = actions["tap"]?.tabletLocal == true
    val enabled = env.online || local
    val active = stateActive(tile.stateKey, deck)
    var lastTap by remember { mutableLongStateOf(0L) }
    val state = run?.state ?: RunState.NORMAL
    LaunchedEffect(run) { if (run != null && run.state in setOf(RunState.SUCCESS, RunState.FAILED, RunState.UNKNOWN)) { delay(if (run.state == RunState.SUCCESS) 1200 else 3500); deck.clearRun(tile.tileId) } }
    val stateStyle = tile.style.states?.get(if (active) "ACTIVE" else state.name)
    val color = parseColor(stateStyle?.accent, if (active) accent else accent)

    Box(Modifier.fillMaxSize().scale(scale)
        .pointerInput(tile.tileId, hasLong, hasDouble, enabled) {
            awaitEachGesture {
                awaitFirstDown()
                pressed = true
                var cancelled = false
                val finished = withTimeoutOrNull(if (hasLong) env.longPressMs else Long.MAX_VALUE) {
                    if (waitForUpOrCancellation() == null) cancelled = true; true
                }
                try {
                    when {
                        finished == null -> { // long press threshold reached while still down
                            if (env.haptics) view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            env.onGesture(tile, "longPress")
                            waitForUpOrCancellation()
                        }
                        cancelled -> {} // moved away / swipe took the pointer → no command
                        hasDouble -> {
                            pressed = false
                            val second = withTimeoutOrNull(env.doubleTapMs) { awaitFirstDown() }
                            if (second != null) { waitForUpOrCancellation(); env.onGesture(tile, "doubleTap") }
                            else env.onGesture(tile, "tap")
                        }
                        else -> {
                            val now = System.currentTimeMillis()
                            if (now - lastTap >= tile.debounceMs) { lastTap = now; if (env.haptics) view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY); env.onGesture(tile, "tap") }
                        }
                    }
                } finally { pressed = false }
            }
        }
        .semantics { role = Role.Button; stateDescription = when { !enabled -> "오프라인"; active -> "켜짐"; else -> state.name } }
        .alpha(if (enabled) 1f else 0.45f)
        .drawBehind {
            if (env.tokens.glow && !env.reduceMotion) drawRect(Brush.radialGradient(listOf(color.copy(alpha = 0.22f), Color.Transparent), radius = size.maxDimension * 0.75f))
            if (active) drawRect(color.copy(alpha = 0.18f))
        }
    ) {
        val img = tile.style.imageHash?.let { env.assetPath(it) }
        if (img != null && tile.style.imageMode != "icon") {
            AsyncImage(model = java.io.File(img), contentDescription = null, modifier = Modifier.fillMaxSize().alpha(tile.style.imageOpacity.toFloat()),
                contentScale = if (tile.style.imageMode == "fit") ContentScale.Fit else ContentScale.Crop, imageLoader = LocalImageLoader.current)
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.55f)))))
        }
        Column(Modifier.fillMaxSize().padding(10.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            val iconRef = stateStyle?.iconRef ?: tile.iconRef
            if (iconRef?.startsWith("asset:") == true) env.assetPath(iconRef.substring(6))?.let {
                AsyncImage(java.io.File(it), null, modifier = Modifier.fillMaxWidth(0.42f).aspectRatio(1f), imageLoader = LocalImageLoader.current)
            } else if (img != null && tile.style.imageMode == "icon") AsyncImage(java.io.File(img), null, modifier = Modifier.fillMaxWidth(0.42f).aspectRatio(1f), imageLoader = LocalImageLoader.current)
            else DeckIcons.of(iconRef)?.let { Icon(it, null, tint = color, modifier = Modifier.fillMaxWidth(0.34f).aspectRatio(1f)) }
            if (tile.style.showLabel) {
                Spacer(Modifier.height(6.dp))
                Label(stateStyle?.label ?: tile.label, parseColor(tile.style.foreground, env.tokens.text), size = (14 * tile.style.fontScale * env.tokens.fontScale).toInt().coerceIn(10, 30))
            }
        }
        StatusBadge(state, run, active, env, color, Modifier.align(Alignment.TopEnd).padding(6.dp))
        if (!enabled) Text("오프라인", Modifier.align(Alignment.BottomCenter).padding(4.dp), color = env.tokens.textDim, fontSize = 10.sp)
        if (state == RunState.FAILED || state == RunState.UNKNOWN) run?.message?.let {
            Text(it.lines().first(), Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color.Black.copy(alpha = 0.55f)).padding(4.dp),
                color = if (state == RunState.FAILED) env.tokens.danger else env.tokens.warning, fontSize = 10.sp, maxLines = 2, textAlign = TextAlign.Center)
        }
    }
}

/** Status shape + color (never color alone): pending spinner, running ring, ✓, ✕, ?. */
@Composable
private fun StatusBadge(state: RunState, run: TileRun?, active: Boolean, env: TileEnv, accent: Color, modifier: Modifier) {
    when (state) {
        RunState.PENDING -> CircularProgressIndicator(modifier.size(16.dp), color = env.tokens.textDim, strokeWidth = 2.dp)
        RunState.RUNNING -> {
            val total = run?.progress?.num("total"); val done = run?.progress?.num("completed")
            if (total != null && done != null && total > 0) CircularProgressIndicator(progress = { (done / total).toFloat() }, modifier = modifier.size(18.dp), color = accent, strokeWidth = 2.5.dp)
            else CircularProgressIndicator(modifier.size(18.dp), color = accent, strokeWidth = 2.5.dp) // indeterminate: no fake percentage
        }
        RunState.SUCCESS -> Icon(Icons.Filled.CheckCircle, "성공", modifier.size(18.dp), tint = env.tokens.success)
        RunState.FAILED -> Icon(Icons.Filled.Error, "실패", modifier.size(18.dp), tint = env.tokens.danger)
        RunState.UNKNOWN -> Icon(Icons.Filled.Help, "결과 불명", modifier.size(18.dp), tint = env.tokens.warning)
        RunState.NORMAL -> if (active) Icon(Icons.Filled.Circle, "켜짐", modifier.size(10.dp), tint = accent)
    }
}

fun stateActive(key: String?, deck: DeckUiState): Boolean = when (key) {
    "audio.master.mute" -> deck.appState?.obj("audio")?.bool("muted") == true
    "audio.mic.mute" -> deck.appState?.obj("mic")?.bool("muted") == true
    else -> false
}

@Composable
fun BoxScope.SensorTile(tile: Tile, env: TileEnv, accent: Color) {
    val deck = LocalDeck.current
    val cfg = tile.sensor ?: return
    val id = cfg.sensorIds.firstOrNull() ?: return
    val v by deck.telemetry.flow(id).collectAsState()
    val meta = deck.telemetry.catalog.collectAsState().value[id]
    val unit = cfg.unit ?: meta?.unit ?: ""
    val warn = cfg.warn?.let { w -> v.v?.let { it >= w } } == true && v.status == "OK"
    val col = if (warn) env.tokens.danger else accent
    val pulse = if (warn && !env.reduceMotion) rememberInfiniteTransition(label = "warn").animateFloat(0.6f, 1f, infiniteRepeatable(tween(700), RepeatMode.Reverse), label = "w").value else 1f
    val frac = if (v.status == "OK" && v.v != null && cfg.max != null) (((v.v!! - (cfg.min ?: 0.0)) / (cfg.max - (cfg.min ?: 0.0))).toFloat()) else null
    Column(Modifier.fillMaxSize().padding(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(tile.label, color = env.tokens.textDim, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (v.status == "STALE" || v.status == "DISCONNECTED") Icon(Icons.Filled.Schedule, "지연됨", Modifier.size(12.dp), tint = env.tokens.warning)
        }
        when (cfg.display) {
            "line", "area" -> {
                BigValue(formatValue(v.v, unit, cfg.decimals, v.status), env, col.copy(alpha = pulse), 20)
                LineGraph(v.history, col, cfg.windowSec, cfg.min, cfg.max, true, Modifier.weight(1f).fillMaxWidth().padding(top = 4.dp))
            }
            "gauge", "semigauge" -> Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                RingGauge(frac, col, env.tokens.surfaceAlt, cfg.display == "semigauge", reduceMotion = env.reduceMotion)
                BigValue(formatValue(v.v, unit, cfg.decimals, v.status), env, col.copy(alpha = pulse), 18)
            }
            "bar", "vbar" -> {
                val second = cfg.sensorIds.getOrNull(1)?.let { deck.telemetry.flow(it).collectAsState().value }
                val f = if (second?.v != null && v.v != null && second.v!! > 0) (v.v!! / second.v!!).toFloat() else frac
                BigValue(formatValue(v.v, unit, cfg.decimals, v.status) + (second?.v?.let { " / " + formatValue(it, unit, cfg.decimals) } ?: ""), env, col, 16)
                Spacer(Modifier.height(6.dp))
                BarMeter(f, col, env.tokens.surfaceAlt, cfg.display == "vbar", Modifier.fillMaxWidth().weight(1f, fill = false).height(14.dp))
            }
            "netdual" -> {
                val b = cfg.sensorIds.getOrNull(1)?.let { deck.telemetry.flow(it).collectAsState().value }
                val unitB = cfg.sensorIds.getOrNull(1)?.let { deck.telemetry.catalog.collectAsState().value[it]?.unit } ?: unit
                Row { Text("▼ " + formatValue(v.v, unit, 1, v.status), color = accent, fontSize = 14.sp, fontWeight = FontWeight.Bold); Spacer(Modifier.width(10.dp)); Text("▲ " + formatValue(b?.v, unitB, 1, b?.status ?: "UNAVAILABLE"), color = env.tokens.warning, fontSize = 14.sp, fontWeight = FontWeight.Bold) }
                LineGraph(v.history, accent, cfg.windowSec, 0.0, null, true, Modifier.weight(1f).fillMaxWidth(), env.tokens.warning, b?.history)
            }
            "fps" -> {
                val low = cfg.sensorIds.getOrNull(1)?.let { deck.telemetry.flow(it).collectAsState().value }
                BigValue(formatValue(v.v, "", 0, v.status), env, col, 30)
                Text("1% LOW " + formatValue(low?.v, "", 0, low?.status ?: "UNAVAILABLE"), color = env.tokens.textDim, fontSize = 12.sp)
                v.text?.let { Text(it, color = env.tokens.textDim, fontSize = 10.sp, maxLines = 1) }
            }
            "topProcesses" -> {
                val lines = v.text?.lines()?.take(5) ?: emptyList()
                if (lines.isEmpty()) Text(formatValue(null, "", 0, v.status), color = env.tokens.textDim, fontSize = 12.sp)
                lines.forEach { Text(it, color = env.tokens.text, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
            else -> Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) { BigValue(formatValue(v.v, unit, cfg.decimals, v.status), env, col.copy(alpha = pulse), 28) }
        }
    }
}

@Composable
private fun BigValue(text: String, env: TileEnv, color: Color, size: Int) =
    Text(text, color = color, fontSize = (size * env.tokens.fontScale).sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)

@Composable
fun BoxScope.ClockTile(tile: Tile, env: TileEnv, accent: Color) {
    var now by remember { mutableStateOf(LocalDateTime.now()) }
    LaunchedEffect(Unit) { while (true) { now = LocalDateTime.now(); delay(1000L - System.currentTimeMillis() % 1000) } }
    Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(now.format(DateTimeFormatter.ofPattern("HH:mm")), color = env.tokens.text, fontSize = 40.sp, fontWeight = FontWeight.Light)
        Text(now.format(DateTimeFormatter.ofPattern("M월 d일 E요일", java.util.Locale.KOREAN)), color = accent, fontSize = 13.sp)
    }
}

@Composable
fun BoxScope.NowPlayingTile(env: TileEnv, accent: Color, deck: DeckUiState) {
    val m = deck.media
    val title = m?.str("title"); val status = m?.str("status") ?: "None"
    val dur = m?.num("durationSec"); val pos = m?.num("positionSec")
    val posAt = m?.str("positionAt")?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }
    var tick by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(status) { while (status == "Playing") { tick = System.currentTimeMillis(); delay(500) } }
    // Position is extrapolated from the PC's last report only while the PC says it is playing.
    val livePos = if (pos != null && posAt != null && status == "Playing") pos + (tick - posAt) / 1000.0 * (m.num("rate") ?: 1.0) else pos
    Row(Modifier.fillMaxSize().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        val thumb = m?.str("thumbHash")
        Box(Modifier.fillMaxHeight().aspectRatio(1f).clip(RoundedCornerShape(12.dp)).background(env.tokens.surfaceAlt), contentAlignment = Alignment.Center) {
            val req = thumb?.let { deck.thumbRequest(it) }
            if (req != null) AsyncImage(model = req, contentDescription = "앨범 아트", modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop, imageLoader = LocalImageLoader.current)
            else Icon(Icons.Filled.MusicNote, null, tint = env.tokens.textDim, modifier = Modifier.size(36.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title ?: if (env.online) "재생 중인 미디어 없음" else "PC 연결 필요", color = env.tokens.text, fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            m?.str("artist")?.let { Text(it, color = env.tokens.textDim, fontSize = 13.sp, maxLines = 1) }
            m?.str("app")?.let { Text(it.substringAfterLast('\\').substringBefore('!'), color = accent, fontSize = 11.sp, maxLines = 1) }
            if (dur != null && dur > 0 && livePos != null) {
                Spacer(Modifier.height(8.dp))
                BarMeter((livePos / dur).toFloat().coerceIn(0f, 1f), accent, env.tokens.surfaceAlt, false, Modifier.fillMaxWidth().height(5.dp))
                Text("${mmss(livePos)} / ${mmss(dur)} · ${if (status == "Playing") "재생 중" else if (status == "Paused") "일시정지" else status}", color = env.tokens.textDim, fontSize = 11.sp)
            }
        }
    }
}

fun mmss(s: Double): String { val t = s.toLong().coerceAtLeast(0); return "%d:%02d".format(t / 60, t % 60) }

@Composable
fun BoxScope.VisualizerTile(env: TileEnv, accent: Color) {
    val deck = LocalDeck.current
    val bands = deck.spectrum
    Column(Modifier.fillMaxSize().padding(10.dp)) {
        Text("PC 오디오 스펙트럼", color = env.tokens.textDim, fontSize = 11.sp)
        Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
            if (bands == null) Text(if (!env.online) "PC 연결 필요" else "소리 없음 / 시각화 꺼짐\n(PC Studio > 설정에서 동의 시 표시)", color = env.tokens.textDim, fontSize = 11.sp, textAlign = TextAlign.Center)
            else SpectrumBars(bands, accent)
        }
    }
}

@Composable
fun BoxScope.ImageTile(tile: Tile, env: TileEnv) {
    val path = tile.style.imageHash?.let { env.assetPath(it) }
    if (path == null) { Label(tile.label.ifBlank { "이미지 없음" }, env.tokens.textDim, Modifier.align(Alignment.Center)); return }
    AsyncImage(java.io.File(path), tile.label, modifier = Modifier.fillMaxSize().alpha(tile.style.imageOpacity.toFloat()), contentScale = if (tile.style.imageMode == "fit") ContentScale.Fit else ContentScale.Crop, imageLoader = LocalImageLoader.current)
    if (tile.style.showLabel && tile.label.isNotBlank()) Text(tile.label, Modifier.align(Alignment.BottomStart).padding(8.dp), color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
}

/** Analog dial drawing helper used by the ambient clock. */
fun androidx.compose.ui.graphics.drawscope.DrawScope.clockHands(t: LocalDateTime, color: Color, accent: Color) {
    val c = center; val r = size.minDimension / 2 * 0.9f
    drawCircle(color.copy(alpha = 0.25f), r, c, style = Stroke(r * 0.03f))
    fun hand(frac: Double, len: Float, w: Float, col: Color) {
        val a = Math.toRadians(frac * 360 - 90)
        drawLine(col, c, androidx.compose.ui.geometry.Offset(c.x + (cos(a) * r * len).toFloat(), c.y + (sin(a) * r * len).toFloat()), w, androidx.compose.ui.graphics.StrokeCap.Round)
    }
    hand((t.hour % 12 + t.minute / 60.0) / 12, 0.5f, r * 0.06f, color)
    hand((t.minute + t.second / 60.0) / 60, 0.75f, r * 0.04f, color)
    hand(t.second / 60.0, 0.85f, r * 0.015f, accent)
}
