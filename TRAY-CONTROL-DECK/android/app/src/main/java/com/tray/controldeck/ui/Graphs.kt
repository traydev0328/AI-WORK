package com.tray.controldeck.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import java.util.Locale
import kotlin.math.abs
import kotlin.math.max

/** Units are formatted explicitly: bytes use binary prefixes (KiB/MiB/GiB), throughput uses MB/s (decimal), never Mbps mixing. */
fun formatValue(v: Double?, unit: String, decimals: Int = 0, status: String = "OK"): String {
    if (status != "OK" && status != "WAITING") return when (status) {
        "UNSUPPORTED" -> "미지원"; "PERMISSION_REQUIRED" -> "권한 필요"; "STALE" -> "지연됨"; "DISCONNECTED" -> "연결 끊김"
        "ERROR" -> "오류"; "UNAVAILABLE" -> "N/A"; else -> status
    }
    if (v == null) return if (status == "WAITING") "…" else "N/A"
    fun f(x: Double, d: Int) = String.format(Locale.US, "%.${d}f", x)
    return when (unit) {
        "B" -> when { abs(v) >= 1 shl 30 -> f(v / (1 shl 30), 1) + " GiB"; abs(v) >= 1 shl 20 -> f(v / (1 shl 20), 0) + " MiB"; else -> f(v / 1024, 0) + " KiB" }
        "B/s" -> when { v >= 1e9 -> f(v / 1e9, 2) + " GB/s"; v >= 1e6 -> f(v / 1e6, 1) + " MB/s"; v >= 1e3 -> f(v / 1e3, 0) + " KB/s"; else -> f(v, 0) + " B/s" }
        "s" -> { val s = v.toLong(); if (s >= 86400) "${s / 86400}일 ${(s % 86400) / 3600}시간" else if (s >= 3600) "${s / 3600}시간 ${(s % 3600) / 60}분" else "${s / 60}분 ${s % 60}초" }
        "bool" -> if (v != 0.0) "예" else "아니오"
        "%" -> f(v, decimals) + "%"
        "" , "count", "level" -> f(v, decimals)
        else -> f(v, decimals) + " " + unit
    }
}

/** Line/area graph. null samples and time gaps > 3 s break the line (no fake 0 interpolation). */
@Composable
fun LineGraph(points: List<Pair<Long, Double?>>, color: Color, windowSec: Int, min: Double?, max: Double?, area: Boolean, modifier: Modifier = Modifier, color2: Color? = null, points2: List<Pair<Long, Double?>>? = null) {
    Canvas(modifier.fillMaxSize()) {
        val now = maxOf(points.lastOrNull()?.first ?: 0, points2?.lastOrNull()?.first ?: 0)
        if (now == 0L) return@Canvas
        val from = now - windowSec * 1000L
        val all = (points + (points2 ?: emptyList())).filter { it.first >= from }.mapNotNull { it.second }
        val lo = min ?: (all.minOrNull()?.let { if (it >= 0) 0.0 else it } ?: 0.0)
        val hi = (max ?: all.maxOrNull()?.let { if (it <= lo) lo + 1 else it * 1.1 }) ?: (lo + 1)
        fun draw(pts: List<Pair<Long, Double?>>, c: Color) {
            val path = Path(); val fill = Path()
            var open = false; var prevT = 0L; var startX = 0f; var lastX = 0f
            for ((t, v) in pts) {
                if (t < from) continue
                val x = ((t - from).toFloat() / (windowSec * 1000f)) * size.width
                if (v == null || (open && t - prevT > 3000)) {
                    if (open && area) { fill.lineTo(lastX, size.height); fill.lineTo(startX, size.height); fill.close() }
                    open = false; if (v == null) continue
                }
                val y = size.height - ((v - lo) / (hi - lo)).toFloat().coerceIn(0f, 1f) * size.height
                if (!open) { path.moveTo(x, y); if (area) { fill.moveTo(x, size.height); fill.lineTo(x, y) }; startX = x; open = true }
                else { path.lineTo(x, y); if (area) fill.lineTo(x, y) }
                prevT = t; lastX = x
            }
            if (open && area) { fill.lineTo(lastX, size.height); fill.lineTo(startX, size.height); fill.close() }
            if (area) drawPath(fill, Brush.verticalGradient(listOf(c.copy(alpha = 0.35f), c.copy(alpha = 0.02f))))
            drawPath(path, c, style = Stroke(width = 2.2.dpPx(), cap = StrokeCap.Round))
        }
        draw(points, color)
        if (points2 != null && color2 != null) draw(points2, color2)
    }
}

private fun Double.dpPx(): Float = (this * android.content.res.Resources.getSystem().displayMetrics.density).toFloat()

@Composable
fun RingGauge(fraction: Float?, color: Color, track: Color, semi: Boolean, modifier: Modifier = Modifier, reduceMotion: Boolean = false) {
    val anim by animateFloatAsState(fraction ?: 0f, tween(if (reduceMotion) 0 else 450), label = "gauge")
    Canvas(modifier.fillMaxSize()) {
        val stroke = size.minDimension * 0.11f
        val d = size.minDimension - stroke
        val topLeft = Offset((size.width - d) / 2, if (semi) (size.height - d / 2) / 2 + stroke / 2 else (size.height - d) / 2)
        val start = if (semi) 180f else 135f
        val sweep = if (semi) 180f else 270f
        drawArc(track, start, sweep, false, topLeft, Size(d, d), style = Stroke(stroke, cap = StrokeCap.Round))
        if (fraction != null) drawArc(color, start, sweep * anim.coerceIn(0f, 1f), false, topLeft, Size(d, d), style = Stroke(stroke, cap = StrokeCap.Round))
    }
}

@Composable
fun BarMeter(fraction: Float?, color: Color, track: Color, vertical: Boolean, modifier: Modifier = Modifier) {
    val anim by animateFloatAsState(fraction ?: 0f, tween(400), label = "bar")
    Canvas(modifier.fillMaxSize()) {
        val r = androidx.compose.ui.geometry.CornerRadius(max(4f, size.minDimension * 0.25f))
        drawRoundRect(track, cornerRadius = r)
        if (fraction != null) {
            if (vertical) { val h = size.height * anim.coerceIn(0f, 1f); drawRoundRect(color, Offset(0f, size.height - h), Size(size.width, h), r) }
            else drawRoundRect(color, size = Size(size.width * anim.coerceIn(0f, 1f), size.height), cornerRadius = r)
        }
    }
}

/** Real spectrum bars; when the PC reports silence (null) nothing is drawn (no fake waveform). */
@Composable
fun SpectrumBars(bands: FloatArray?, color: Color, modifier: Modifier = Modifier) {
    Canvas(modifier.fillMaxSize()) {
        val b = bands ?: return@Canvas
        val n = b.size.coerceAtLeast(1)
        val w = size.width / n
        for (i in 0 until n) {
            val h = (b[i].coerceIn(0f, 1f)) * size.height
            drawRoundRect(Brush.verticalGradient(listOf(color, color.copy(alpha = 0.4f)), startY = size.height - h, endY = size.height),
                Offset(i * w + w * 0.15f, size.height - h), Size(w * 0.7f, h), androidx.compose.ui.geometry.CornerRadius(w * 0.3f))
        }
    }
}
