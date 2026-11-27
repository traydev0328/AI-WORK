package com.tray.controldeck.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

// Mirrors windows/src/TrayDeck.Core/Model/Profile.cs (shared fixture: protocol/fixtures/default-profile.json).
// The tablet is a read-only consumer of the PC-authored profile; unknown fields are ignored.

val DeckJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = true
}

@Serializable
data class Profile(
    val schemaVersion: Int = 1,
    val profileId: String = "default",
    val revision: Long = 0,
    val name: String = "",
    val homePageId: String = "main",
    val loopPages: Boolean = false,
    val pages: List<Page> = emptyList(),
    val actions: List<ActionDef> = emptyList(),
    val themes: List<ThemeDef> = emptyList(),
    val ambient: AmbientConfig = AmbientConfig(),
    val settings: DeckSettings = DeckSettings(),
) {
    val sortedPages: List<Page> get() = pages.sortedBy { it.order }
    fun action(id: String?): ActionDef? = actions.firstOrNull { it.actionId == id }
    fun theme(id: String?): ThemeDef = themes.firstOrNull { it.themeId == id } ?: BuiltinThemes.byId(id)
}

@Serializable
data class DeckSettings(
    val animationLevel: String = "standard",
    val showStatusBar: Boolean = true,
    val autoHideStatusBar: Boolean = false,
    val showRtt: Boolean = true,
    val longPressMs: Int = 500,
    val doubleTapMs: Int = 280,
    val haptics: Boolean = true,
    val reduceMotion: Boolean = false,
)

@Serializable
data class Page(
    val pageId: String,
    val name: String = "",
    val order: Int = 0,
    val grid: GridSpec = GridSpec(),
    val themeId: String = "classic",
    val icon: String? = null,
    val background: PageBackground? = null,
    val tiles: List<Tile> = emptyList(),
)

@Serializable data class GridSpec(val columns: Int = 5, val rows: Int = 3)
@Serializable data class PageBackground(val kind: String = "color", val color: String? = null, val assetHash: String? = null, val dim: Double = 0.35)

@Serializable
data class Tile(
    val tileId: String,
    val kind: String = "action",
    val row: Int = 0,
    val col: Int = 0,
    val rowSpan: Int = 1,
    val colSpan: Int = 1,
    val label: String = "",
    val iconRef: String? = null,
    val a11yLabel: String? = null,
    val style: TileStyle = TileStyle(),
    val bindings: Map<String, Binding> = emptyMap(),
    val sensor: SensorTileConfig? = null,
    val control: ControlConfig? = null,
    val media: MediaTileConfig? = null,
    val debounceMs: Int = 250,
    val stateKey: String? = null,
)

@Serializable data class Binding(val actionId: String = "")

@Serializable
data class TileStyle(
    val accent: String? = null,
    val background: String? = null,
    val foreground: String? = null,
    val imageHash: String? = null,
    val imageMode: String = "icon",
    val imageOpacity: Double = 1.0,
    val fontScale: Double = 1.0,
    val animation: String = "default",
    val showLabel: Boolean = true,
    val states: Map<String, StateStyle>? = null,
)

@Serializable data class StateStyle(val accent: String? = null, val background: String? = null, val iconRef: String? = null, val label: String? = null)

@Serializable
data class SensorTileConfig(
    val sensorIds: List<String> = emptyList(),
    val display: String = "number",
    val min: Double? = null,
    val max: Double? = null,
    val warn: Double? = null,
    val critical: Double? = null,
    val decimals: Int = 0,
    val windowSec: Int = 60,
    val unit: String? = null,
)

@Serializable
data class ControlConfig(
    val target: String = "audio.master",
    val targetArg: String? = null,
    val min: Double = 0.0,
    val max: Double = 100.0,
    val step: Double = 1.0,
    val sensitivity: Double = 1.0,
    val deadZone: Double = 0.15,
    val vertical: Boolean = false,
)

@Serializable data class MediaTileConfig(val assetHash: String? = null, val posterHash: String? = null, val mode: String = "tileLoop", val muted: Boolean = true, val loop: Boolean = true)

@Serializable
data class ActionDef(
    val actionId: String,
    val type: String = "",
    val name: String? = null,
    val args: JsonObject = JsonObject(emptyMap()),
    val enabled: Boolean = true,
    val riskClass: String = "low",
    val confirm: Boolean = false,
    val countdownSec: Int = 0,
) {
    val needsConfirm: Boolean get() = confirm || riskClass == "high"
    val tabletLocal: Boolean get() = type in setOf("deck.page", "deck.ambient", "pc.wake")
}

@Serializable
data class ThemeDef(val themeId: String = "", val name: String = "", val tokens: ThemeTokens = ThemeTokens(), val motion: ThemeMotion = ThemeMotion())

@Serializable
data class ThemeTokens(
    val background: String = "#11151F",
    val surface: String = "#1A2030",
    val surfaceAlt: String = "#232B3E",
    val text: String = "#F2F5FA",
    val textDim: String = "#9AA6BD",
    val accent: String = "#4F7EFF",
    val success: String = "#3CCB7F",
    val warning: String = "#F5B23C",
    val danger: String = "#F2545B",
    val radius: Int = 18,
    val spacing: Int = 10,
    val shadow: Int = 2,
    val glow: Boolean = false,
    val rgb: Boolean = false,
    val outline: Boolean = false,
    val fontScale: Double = 1.0,
    val light: Boolean = false,
)

@Serializable data class ThemeMotion(val pageTransition: String = "slide", val durationMs: Int = 220, val pressScale: Double = 0.96)

@Serializable
data class AmbientConfig(
    val enabled: Boolean = true,
    val timeoutSec: Int = 300,
    val mode: String = "clock",
    val clockStyle: String = "digital",
    val sensorIds: List<String> = emptyList(),
    val photoHashes: List<String> = emptyList(),
    val videoHash: String? = null,
    val slideSec: Int = 10,
    val nightStart: String = "23:00",
    val nightEnd: String = "07:00",
    val nightBrightness: Double = 0.15,
    val brightness: Double = 0.6,
    val keepOnWhileCharging: Boolean = true,
    val burnInShift: Boolean = true,
    val lowBatteryPercent: Int = 20,
    val themeId: String = "futuristic",
)

object BuiltinThemes {
    val classic = ThemeDef("classic", "CLASSIC DARK", ThemeTokens())
    val white = ThemeDef("white", "PREMIUM WHITE", ThemeTokens(background = "#F4F6FA", surface = "#FFFFFF", surfaceAlt = "#EBEEF5", text = "#141A26", textDim = "#5E6A80", accent = "#4276E5", success = "#1FA463", warning = "#D98A00", danger = "#D93A42", radius = 22, shadow = 3, light = true), ThemeMotion("spring", 240, 0.97))
    val rgb = ThemeDef("rgb", "EXTREME RGB", ThemeTokens(background = "#160F28", surface = "#21173A", surfaceAlt = "#2C1F4D", text = "#F7F2FF", textDim = "#B5A6D6", accent = "#B15CFF", radius = 16, shadow = 1, glow = true, rgb = true, outline = true), ThemeMotion("parallax", 260, 0.95))
    val futuristic = ThemeDef("futuristic", "FUTURISTIC", ThemeTokens(background = "#071C28", surface = "#0B2636", surfaceAlt = "#0F3245", text = "#E2FBFF", textDim = "#7FB4C2", accent = "#39CED9", radius = 6, shadow = 0, glow = true, outline = true), ThemeMotion("fade", 200, 0.97))
    fun byId(id: String?): ThemeDef = when (id) { "white" -> white; "rgb" -> rgb; "futuristic" -> futuristic; else -> classic }
}

/** QR payload from Studio (spec §04.2). Contains no long-term secrets. */
@Serializable
data class QrPayload(
    val v: Int,
    val hostId: String,
    val hostName: String = "PC",
    val addresses: List<String> = emptyList(),
    val port: Int = 43728,
    val spkiSha256: String,
    val pairingId: String,
    val nonce: String,
    val expiresAt: String,
) {
    companion object {
        fun parse(text: String): QrPayload? = try {
            val p = DeckJson.decodeFromString(serializer(), text.trim())
            if (p.v != 1 || p.spkiSha256.length < 40 || p.nonce.length < 32 || p.port !in 1..65535) null else p
        } catch (_: Exception) { null }
    }
}
