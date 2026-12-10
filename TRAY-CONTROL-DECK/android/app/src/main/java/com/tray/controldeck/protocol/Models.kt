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
    /** Theme JSON passed through untouched to the HTML renderer (format v2 + unknown extension fields are preserved). */
    val themes: List<kotlinx.serialization.json.JsonObject> = emptyList(),
    val ambient: AmbientConfig = AmbientConfig(),
    val settings: DeckSettings = DeckSettings(),
) {
    val sortedPages: List<Page> get() = pages.sortedBy { it.order }
    fun action(id: String?): ActionDef? = actions.firstOrNull { it.actionId == id }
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
    /** Widget config (timer/note/weather/calendar/slideshow) passed through to the HTML renderer. */
    val widget: kotlinx.serialization.json.JsonObject? = null,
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
    // advanced per-tile look (v1.3) — mirrored from the engine model so they survive re-encoding for the WebView
    val background2: String? = null,
    val gradientAngle: Int = 135,
    val borderColor: String? = null,
    val borderWidth: Double = -1.0,
    val radius: Int = -1,
    val iconScale: Double = 1.0,
    val labelPos: String = "center",
    val fontWeight: Int = 700,
    val badge: String? = null,
    val press: String? = null,
    val idle: String? = null,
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
