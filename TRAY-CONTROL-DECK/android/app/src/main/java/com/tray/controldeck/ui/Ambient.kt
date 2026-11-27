package com.tray.controldeck.ui

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.tray.controldeck.DeviceStatus
import com.tray.controldeck.net.DeckClient
import com.tray.controldeck.protocol.Profile
import com.tray.controldeck.protocol.str
import kotlinx.coroutines.delay
import java.io.File
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.util.Locale

fun isNight(start: String, end: String, now: LocalTime = LocalTime.now()): Boolean = try {
    val s = LocalTime.parse(start); val e = LocalTime.parse(end)
    if (s <= e) now >= s && now < e else now >= s || now < e
} catch (_: Exception) { false }

/**
 * Ambient screen (spec §15). The first touch only dismisses it: the whole gesture is consumed so nothing reaches tiles.
 * Brightness is applied to this window only (no system setting changes).
 */
@Composable
fun AmbientScreen(p: Profile, client: DeckClient, online: Boolean, onExit: () -> Unit) {
    val cfg = p.ambient
    val t = Tokens.of(p.theme(cfg.themeId))
    var now by remember { mutableStateOf(LocalDateTime.now()) }
    var shift by remember { mutableStateOf(0 to 0) }
    val charging by DeviceStatus.charging.collectAsState()
    val battery by DeviceStatus.battery.collectAsState()
    val thermal by DeviceStatus.thermal.collectAsState()
    LaunchedEffect(Unit) { while (true) { now = LocalDateTime.now(); delay(1000) } }
    LaunchedEffect(cfg.burnInShift) { var i = 0; while (cfg.burnInShift) { delay(60_000); i++; shift = listOf(0 to 0, 6 to 4, -5 to 6, 4 to -5, -6 to -3)[i % 5] } }
    val night = isNight(cfg.nightStart, cfg.nightEnd, now.toLocalTime())
    val lowBattery = !charging && (battery ?: 100) <= cfg.lowBatteryPercent
    val hot = thermal >= android.os.PowerManager.THERMAL_STATUS_SEVERE
    val brightness = when { night -> cfg.nightBrightness; lowBattery || hot -> minOf(cfg.brightness, 0.25); else -> cfg.brightness }.toFloat()
    DisposableEffect(brightness) { AmbientUi.brightness.value = brightness; onDispose { AmbientUi.brightness.value = -1f } }
    val heavyAllowed = !hot && !lowBattery

    Box(Modifier.fillMaxSize().background(if (night) Color.Black else t.bg)
        .pointerInput(Unit) {
            awaitEachGesture {
                val d = awaitFirstDown(pass = PointerEventPass.Initial)
                d.consume()
                // swallow the rest of this gesture so it can never trigger a PC command
                do { val ev = awaitPointerEvent(PointerEventPass.Initial); ev.changes.forEach { it.consume() } } while (ev.changes.any { it.pressed })
                onExit()
            }
        }) {
        Box(Modifier.fillMaxSize().offset(shift.first.dp, shift.second.dp).padding(40.dp)) {
            when (cfg.mode) {
                "sensor" -> SensorAmbient(cfg.sensorIds, client, t, now)
                "media" -> MediaAmbient(client, t, now, heavyAllowed)
                "slideshow" -> Slideshow(cfg.photoHashes, cfg.slideSec, client, t, now)
                "video" -> {}
                else -> ClockAmbient(cfg.clockStyle, t, now, night)
            }
            if (cfg.mode == "video") {
                val path = cfg.videoHash?.let { client.assetUrl(it) }
                if (path != null && heavyAllowed) BackgroundVideo(path, true) else ClockAmbient(cfg.clockStyle, t, now, night) // static fallback
            }
        }
        val status = if (online) "PC 연결됨" else "PC 오프라인 · 마지막 값 표시"
        Text(status + (if (hot) " · 기기 과열로 효과 축소" else "") + (if (lowBattery) " · 저전력" else ""), Modifier.align(Alignment.BottomCenter).padding(12.dp), color = t.textDim.copy(alpha = 0.7f), fontSize = 12.sp)
    }
}

@Composable
private fun ClockAmbient(style: String, t: Tokens, now: LocalDateTime, night: Boolean) {
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        val col = if (night) t.textDim else t.text
        if (style == "analog") Canvas(Modifier.size(320.dp)) { clockHands(now, col, t.accent) }
        else Text(now.format(DateTimeFormatter.ofPattern("HH:mm")), color = col, fontSize = 150.sp, fontWeight = FontWeight.Thin)
        Text(now.format(DateTimeFormatter.ofPattern("yyyy년 M월 d일 EEEE", Locale.KOREAN)), color = t.accent.copy(alpha = if (night) 0.5f else 1f), fontSize = 24.sp)
    }
}

@Composable
private fun SensorAmbient(ids: List<String>, client: DeckClient, t: Tokens, now: LocalDateTime) {
    val cat by client.telemetry.catalog.collectAsState()
    Column(Modifier.fillMaxSize()) {
        Text(now.format(DateTimeFormatter.ofPattern("HH:mm")), color = t.text, fontSize = 64.sp, fontWeight = FontWeight.Light)
        Spacer(Modifier.height(20.dp))
        Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            for (id in ids.take(4)) {
                val v by client.telemetry.flow(id).collectAsState()
                val m = cat[id]
                Column(Modifier.weight(1f).fillMaxHeight().background(t.surface.copy(alpha = 0.6f), androidx.compose.foundation.shape.RoundedCornerShape(t.radius.dp)).padding(16.dp)) {
                    Text(m?.name ?: id, color = t.textDim, fontSize = 14.sp, maxLines = 1)
                    Text(formatValue(v.v, m?.unit ?: "", 0, v.status), color = t.accent, fontSize = 40.sp, fontWeight = FontWeight.Bold)
                    LineGraph(v.history, t.accent, 300, null, null, true, Modifier.weight(1f).fillMaxWidth())
                }
            }
        }
    }
}

@Composable
private fun MediaAmbient(client: DeckClient, t: Tokens, now: LocalDateTime, heavy: Boolean) {
    val m by client.mediaState.collectAsState()
    val bands by client.spectrum.collectAsState()
    Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
        val req = m?.str("thumbHash")?.let { client.thumbRequest(it) }
        Box(Modifier.fillMaxHeight(0.7f).aspectRatio(1f).background(t.surface, androidx.compose.foundation.shape.RoundedCornerShape(24.dp)), contentAlignment = Alignment.Center) {
            if (req != null) AsyncImage(req, "앨범 아트", modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop, imageLoader = LocalImageLoader.current)
            else Text("♪", color = t.textDim, fontSize = 80.sp)
        }
        Spacer(Modifier.width(40.dp))
        Column(Modifier.weight(1f)) {
            Text(now.format(DateTimeFormatter.ofPattern("HH:mm")), color = t.textDim, fontSize = 28.sp)
            Text(m?.str("title") ?: "재생 중인 미디어 없음", color = t.text, fontSize = 36.sp, fontWeight = FontWeight.Bold, maxLines = 2)
            m?.str("artist")?.let { Text(it, color = t.accent, fontSize = 22.sp) }
            Spacer(Modifier.height(24.dp))
            if (heavy) SpectrumBars(bands, t.accent, Modifier.fillMaxWidth().height(160.dp))
        }
    }
}

@Composable
private fun Slideshow(hashes: List<String>, sec: Int, client: DeckClient, t: Tokens, now: LocalDateTime) {
    val files = remember(hashes) { hashes.mapNotNull { client.assetUrl(it) } }
    if (files.isEmpty()) { ClockAmbient("digital", t, now, false); return }
    var i by remember { mutableIntStateOf(0) }
    LaunchedEffect(files) { while (true) { delay(sec.coerceIn(3, 600) * 1000L); i = (i + 1) % files.size } }
    Box(Modifier.fillMaxSize()) {
        Crossfade(files[i], animationSpec = tween(800), label = "slide") { f -> AsyncImage(File(f), null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop, imageLoader = LocalImageLoader.current) }
        Text(now.format(DateTimeFormatter.ofPattern("HH:mm")), Modifier.align(Alignment.BottomEnd).background(Color.Black.copy(alpha = 0.4f)).padding(12.dp), color = Color.White, fontSize = 48.sp, fontWeight = FontWeight.Light)
    }
}
