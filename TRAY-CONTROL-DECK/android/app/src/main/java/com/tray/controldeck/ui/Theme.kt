package com.tray.controldeck.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import com.tray.controldeck.protocol.ThemeDef

fun parseColor(hex: String?, fallback: Color = Color.Gray): Color {
    if (hex == null) return fallback
    return try {
        val h = hex.removePrefix("#")
        when (h.length) {
            6 -> Color(("FF$h").toLong(16))
            8 -> Color(h.substring(6, 8).plus(h.substring(0, 6)).toLong(16)) // #RRGGBBAA → AARRGGBB
            else -> fallback
        }
    } catch (_: Exception) { fallback }
}

/** Resolved design tokens for one page (spec §13: page > profile > builtin precedence; tile style overrides on top). */
data class Tokens(
    val bg: Color, val surface: Color, val surfaceAlt: Color, val text: Color, val textDim: Color, val accent: Color,
    val success: Color, val warning: Color, val danger: Color, val radius: Int, val spacing: Int, val shadow: Int,
    val glow: Boolean, val rgb: Boolean, val outline: Boolean, val light: Boolean, val fontScale: Float,
    val transition: String, val durationMs: Int, val pressScale: Float,
) {
    companion object {
        fun of(t: ThemeDef) = with(t.tokens) {
            Tokens(parseColor(background), parseColor(surface), parseColor(surfaceAlt), parseColor(text), parseColor(textDim), parseColor(accent),
                parseColor(success), parseColor(warning), parseColor(danger), radius.coerceIn(4, 32), spacing.coerceIn(4, 24), shadow, glow, rgb, outline, light,
                fontScale.toFloat().coerceIn(0.7f, 1.6f), t.motion.pageTransition, t.motion.durationMs.coerceIn(120, 400), t.motion.pressScale.toFloat().coerceIn(0.9f, 1f))
        }
    }
}

object DeckIcons {
    private val map: Map<String, ImageVector> = mapOf(
        "globe" to Icons.Filled.Public, "folder" to Icons.Filled.Folder, "activity" to Icons.Filled.Insights, "settings" to Icons.Filled.Settings,
        "terminal" to Icons.Filled.Terminal, "volume" to Icons.Filled.VolumeUp, "mute" to Icons.Filled.VolumeOff, "mic" to Icons.Filled.Mic,
        "play" to Icons.Filled.PlayArrow, "next" to Icons.Filled.SkipNext, "prev" to Icons.Filled.SkipPrevious, "copy" to Icons.Filled.ContentCopy,
        "paste" to Icons.Filled.ContentPaste, "chip" to Icons.Filled.Memory, "rewind" to Icons.Filled.Replay10, "clock" to Icons.Filled.Schedule,
        "youtube" to Icons.Filled.SmartDisplay, "music" to Icons.Filled.MusicNote, "code" to Icons.Filled.Code, "hammer" to Icons.Filled.Build,
        "check" to Icons.Filled.TaskAlt, "gamepad" to Icons.Filled.SportsEsports, "record" to Icons.Filled.FiberManualRecord, "video" to Icons.Filled.Videocam,
        "camera" to Icons.Filled.PhotoCamera, "lock" to Icons.Filled.Lock, "moon" to Icons.Filled.Bedtime, "refresh" to Icons.Filled.RestartAlt,
        "power" to Icons.Filled.PowerSettingsNew, "x" to Icons.Filled.Cancel, "zap" to Icons.Filled.Bolt, "monitor" to Icons.Filled.DesktopWindows,
        "sun" to Icons.Filled.LightMode, "sun-dim" to Icons.Filled.BrightnessLow, "home" to Icons.Filled.Home, "open" to Icons.AutoMirrored.Filled.OpenInNew,
        "keyboard" to Icons.Filled.Keyboard, "mouse" to Icons.Filled.Mouse, "star" to Icons.Filled.Star, "app" to Icons.Filled.Apps,
    )
    fun of(ref: String?): ImageVector? = ref?.removePrefix("builtin:")?.let { map[it] }
    val names get() = map.keys
}
