package com.tray.controldeck.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tray.controldeck.protocol.Tile
import com.tray.controldeck.protocol.num
import com.tray.controldeck.protocol.obj
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.hypot
import kotlin.math.roundToInt

/** Readback from the PC wins whenever the user is not touching the control. */
@Composable
private fun rememberControlValue(tile: Tile, dragging: Boolean): Pair<Double?, Boolean> {
    val deck = LocalDeck.current
    val c = tile.control!!
    val fromAppState = when (tile.stateKey) {
        "audio.master.volume" -> deck.appState?.obj("audio")?.num("volume")?.let { c.min + it / 100.0 * (c.max - c.min) }
        "media.position" -> deck.media?.let { m -> val d = m.num("durationSec"); val p = m.num("positionSec"); if (d != null && d > 0 && p != null) c.min + p / d * (c.max - c.min) else null }
        else -> null
    }
    val rb = deck.readback[tile.tileId]
    return (fromAppState ?: rb) to (fromAppState != null || rb != null)
}

@Composable
fun BoxScope.SliderTile(tile: Tile, env: TileEnv, accent: Color) {
    val deck = LocalDeck.current
    val c = tile.control ?: return
    var dragging by remember { mutableStateOf(false) }
    var local by remember { mutableDoubleStateOf(c.min) }
    val (remote, known) = rememberControlValue(tile, dragging)
    LaunchedEffect(remote, dragging) { if (!dragging && remote != null) local = remote }
    var size by remember { mutableStateOf(IntSize.Zero) }
    val frac = ((local - c.min) / (c.max - c.min)).toFloat().coerceIn(0f, 1f)
    fun valueAt(p: Offset): Double {
        val f = if (c.vertical) 1f - (p.y / size.height.coerceAtLeast(1)) else p.x / size.width.coerceAtLeast(1)
        val raw = c.min + f.coerceIn(0f, 1f) * (c.max - c.min)
        return if (c.step > 0) c.min + ((raw - c.min) / c.step).roundToInt() * c.step else raw
    }
    Column(Modifier.fillMaxSize().padding(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            DeckIcons.of(tile.iconRef)?.let { Icon(it, null, tint = accent, modifier = Modifier.size(16.dp)) }
            Spacer(Modifier.width(6.dp))
            Text(tile.label, color = env.tokens.textDim, fontSize = 12.sp, modifier = Modifier.weight(1f), maxLines = 1)
            Text(if (known || dragging) "${local.roundToInt()}" else "—", color = env.tokens.text, fontSize = 15.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(8.dp))
        Box(Modifier.weight(1f).fillMaxWidth().onSizeChanged { size = it }
            .clip(RoundedCornerShape(env.tokens.radius.coerceAtMost(14).dp)).background(env.tokens.surfaceAlt)
            .semantics {
                progressBarRangeInfo = ProgressBarRangeInfo(local.toFloat(), c.min.toFloat()..c.max.toFloat())
                setProgress { v -> local = v.toDouble(); deck.client.control(tile.tileId, "end", "value" to local); true }
            }
            .pointerInput(tile.tileId, env.online) {
                if (!env.online) return@pointerInput
                awaitEachGesture {
                    val down = awaitFirstDown(); down.consume()
                    dragging = true
                    var lastSent = 0L
                    local = valueAt(down.position); deck.client.control(tile.tileId, "start", "value" to local)
                    try {
                        while (true) {
                            val ev = awaitPointerEvent()
                            val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                            if (!ch.pressed) break
                            ch.consume()
                            local = valueAt(ch.position)
                            val now = System.currentTimeMillis()
                            if (now - lastSent >= 33) { lastSent = now; deck.client.control(tile.tileId, "move", "value" to local) }
                        }
                    } finally {
                        deck.client.control(tile.tileId, "end", "value" to local)
                        dragging = false
                    }
                }
            }) {
            Box(Modifier.align(if (c.vertical) Alignment.BottomCenter else Alignment.CenterStart)
                .then(if (c.vertical) Modifier.fillMaxWidth().fillMaxHeight(frac) else Modifier.fillMaxHeight().fillMaxWidth(frac))
                .background(accent.copy(alpha = if (env.online) 0.9f else 0.35f)))
        }
    }
}

@Composable
fun BoxScope.DialTile(tile: Tile, env: TileEnv, accent: Color) {
    val deck = LocalDeck.current
    val c = tile.control ?: return
    var dragging by remember { mutableStateOf(false) }
    var local by remember { mutableDoubleStateOf(c.min) }
    val (remote, known) = rememberControlValue(tile, dragging)
    LaunchedEffect(remote, dragging) { if (!dragging && remote != null) local = remote }
    val frac = ((local - c.min) / (c.max - c.min)).toFloat().coerceIn(0f, 1f)
    Box(Modifier.fillMaxSize().padding(8.dp).pointerInput(tile.tileId, env.online) {
        if (!env.online) return@pointerInput
        awaitEachGesture {
            val down = awaitFirstDown(); down.consume()
            dragging = true
            val ctr = Offset(size.width / 2f, size.height / 2f)
            var prevAngle = Math.toDegrees(atan2((down.position.y - ctr.y).toDouble(), (down.position.x - ctr.x).toDouble()))
            var lastSent = 0L
            deck.client.control(tile.tileId, "start", "value" to local)
            try {
                while (true) {
                    val ev = awaitPointerEvent()
                    val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                    if (!ch.pressed) break
                    ch.consume()
                    val a = Math.toDegrees(atan2((ch.position.y - ctr.y).toDouble(), (ch.position.x - ctr.x).toDouble()))
                    var d = a - prevAngle; if (d > 180) d -= 360; if (d < -180) d += 360
                    prevAngle = a
                    var nv = (local + d / 270.0 * (c.max - c.min)).coerceIn(c.min, c.max)
                    if (c.step > 0) nv = c.min + ((nv - c.min) / c.step).roundToInt() * c.step
                    local = nv
                    val now = System.currentTimeMillis()
                    if (now - lastSent >= 40) { lastSent = now; deck.client.control(tile.tileId, "move", "value" to local) }
                }
            } finally { deck.client.control(tile.tileId, "end", "value" to local); dragging = false }
        }
    }) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = size.minDimension * 0.1f
            val d = size.minDimension - stroke * 2
            val tl = Offset((size.width - d) / 2, (size.height - d) / 2)
            drawArc(env.tokens.surfaceAlt, 135f, 270f, false, tl, Size(d, d), style = Stroke(stroke, cap = StrokeCap.Round))
            drawArc(accent, 135f, 270f * frac, false, tl, Size(d, d), style = Stroke(stroke, cap = StrokeCap.Round))
        }
        Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(if (known || dragging) "${local.roundToInt()}" else "—", color = env.tokens.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text(tile.label, color = env.tokens.textDim, fontSize = 11.sp)
        }
    }
}

@Composable
fun BoxScope.JoystickTile(tile: Tile, env: TileEnv, accent: Color) {
    val deck = LocalDeck.current
    val c = tile.control ?: return
    val scope = rememberCoroutineScope()
    val knobX = remember { Animatable(0f) }; val knobY = remember { Animatable(0f) }
    Box(Modifier.fillMaxSize().padding(8.dp).pointerInput(tile.tileId, env.online) {
        if (!env.online) return@pointerInput
        awaitEachGesture {
            val down = awaitFirstDown(); down.consume()
            val r = minOf(size.width, size.height) / 2f
            val ctr = Offset(size.width / 2f, size.height / 2f)
            var x = 0f; var y = 0f
            fun upd(p: Offset) {
                var dx = (p.x - ctr.x) / r; var dy = (p.y - ctr.y) / r
                val m = hypot(dx, dy); if (m > 1f) { dx /= m; dy /= m }
                x = dx; y = dy
                scope.launch { knobX.snapTo(dx) }; scope.launch { knobY.snapTo(dy) }
            }
            upd(down.position)
            // heartbeat while held so the PC watchdog keeps the keys; stops → PC releases within 1 s
            val beat = scope.launch { while (isActive) { deck.client.control(tile.tileId, "move", "x" to x.toDouble(), "y" to y.toDouble()); delay(120) } }
            try {
                while (true) {
                    val ev = awaitPointerEvent()
                    val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                    if (!ch.pressed) break
                    ch.consume(); upd(ch.position)
                }
            } finally {
                beat.cancel()
                deck.client.control(tile.tileId, "end")
                scope.launch { knobX.animateTo(0f, spring()) }; scope.launch { knobY.animateTo(0f, spring()) }
            }
        }
    }) {
        Canvas(Modifier.fillMaxSize()) {
            val r = size.minDimension / 2f
            drawCircle(env.tokens.surfaceAlt, r, center)
            drawCircle(accent.copy(alpha = 0.25f), r * c.deadZone.toFloat().coerceIn(0f, 0.9f), center)
            drawCircle(accent, r * 0.32f, Offset(center.x + knobX.value * r * 0.68f, center.y + knobY.value * r * 0.68f))
        }
        Text(tile.label + if (c.target == "arrows") " (방향키)" else " (마우스)", Modifier.align(Alignment.BottomCenter), color = env.tokens.textDim, fontSize = 10.sp)
    }
}

@Composable
fun BoxScope.TouchpadTile(tile: Tile, env: TileEnv, accent: Color) {
    val deck = LocalDeck.current
    var active by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().background(if (active) accent.copy(alpha = 0.08f) else Color.Transparent).pointerInput(tile.tileId, env.online) {
        if (!env.online) return@pointerInput
        awaitEachGesture {
            val down = awaitFirstDown(); down.consume()
            active = true
            val t0 = System.currentTimeMillis()
            var moved = 0f; var maxPointers = 1
            var accX = 0f; var accY = 0f; var accScroll = 0f; var lastSent = 0L
            try {
                while (true) {
                    val ev = awaitPointerEvent(PointerEventPass.Main)
                    val pressed = ev.changes.filter { it.pressed }
                    if (pressed.isEmpty()) break
                    maxPointers = maxOf(maxPointers, pressed.size)
                    ev.changes.forEach { it.consume() }
                    val d = pressed.first().positionChange()
                    moved += abs(d.x) + abs(d.y)
                    if (pressed.size >= 2) accScroll += d.y else { accX += d.x; accY += d.y }
                    val now = System.currentTimeMillis()
                    if (now - lastSent >= 16) {
                        lastSent = now
                        if (accX != 0f || accY != 0f) { deck.client.control(tile.tileId, "move", "dx" to accX.toDouble(), "dy" to accY.toDouble()); accX = 0f; accY = 0f }
                        if (abs(accScroll) >= 8f) { deck.client.control(tile.tileId, "scroll", "dy" to (-accScroll * 6).toDouble()); accScroll = 0f }
                    }
                }
                val short = System.currentTimeMillis() - t0 < 250 && moved < 24
                if (short) deck.client.control(tile.tileId, if (maxPointers >= 2) "tap2" else "tap")
            } finally { active = false; deck.client.control(tile.tileId, "end") }
        }
    }) {
        Text(tile.label + "\n1손가락: 이동/탭 · 2손가락: 스크롤/우클릭", Modifier.align(Alignment.Center), color = env.tokens.textDim, fontSize = 11.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}
