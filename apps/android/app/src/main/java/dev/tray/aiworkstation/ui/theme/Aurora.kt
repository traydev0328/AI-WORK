package dev.tray.aiworkstation.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** AURORA INFINITY tokens (spec §14.1). Contrast pairs are WCAG AA for body text on their surface. */
@Immutable
data class AuroraColors(
    val canvas: Color, val surface: Color, val raised: Color, val border: Color, val text: Color, val textSecondary: Color,
    val accent: Color, val success: Color, val warning: Color, val danger: Color, val realtime: Color, val onAccent: Color,
)

val WhiteTokens = AuroraColors(
    canvas = Color(0xFFF5F7FB), surface = Color(0xFFFFFFFF), raised = Color(0xFFFFFFFF), border = Color(0xFFE1E6EF),
    text = Color(0xFF172033), textSecondary = Color(0xFF536176), accent = Color(0xFF5267ED), success = Color(0xFF087A56),
    warning = Color(0xFF9A5C00), danger = Color(0xFFB42318), realtime = Color(0xFF087E9B), onAccent = Color.White,
)
val MidnightTokens = AuroraColors(
    canvas = Color(0xFF090D16), surface = Color(0xFF151C2A), raised = Color(0xFF1B2535), border = Color(0xFF2D394C),
    text = Color(0xFFF1F5F9), textSecondary = Color(0xFFA9B7CC), accent = Color(0xFF818CF8), success = Color(0xFF34D399),
    warning = Color(0xFFFBBF24), danger = Color(0xFFF87171), realtime = Color(0xFF22D3EE), onAccent = Color(0xFF0B1020),
)

/** Provider accents are used only for borders/series — never as the only status signal. */
object AgentAccents {
    val chatgpt = Color(0xFF10A37F); val claude = Color(0xFFD97757); val gemini = Color(0xFF4285F4); val other = Color(0xFF8B5CF6)
    fun parse(hex: String?): Color = try { if (hex != null && hex.length == 7) Color(android.graphics.Color.parseColor(hex)) else other } catch (e: IllegalArgumentException) { other }
}

val LocalAurora = staticCompositionLocalOf { WhiteTokens }

private val Tabular = "tnum"
val AuroraTypography = Typography(
    headlineSmall = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.SemiBold, lineHeight = 32.sp),
    titleLarge = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, lineHeight = 28.sp),
    titleMedium = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, lineHeight = 24.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 24.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 21.sp),
    bodySmall = TextStyle(fontSize = 13.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium),
    labelMedium = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium),
    displaySmall = TextStyle(fontSize = 32.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = Tabular),
)
val MonoStyle = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp)
val NumberStyle = TextStyle(fontSize = 28.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = Tabular)

enum class ThemeMode { SYSTEM, LIGHT, DARK }

@Composable
fun AuroraTheme(mode: ThemeMode, content: @Composable () -> Unit) {
    val dark = when (mode) { ThemeMode.SYSTEM -> isSystemInDarkTheme(); ThemeMode.LIGHT -> false; ThemeMode.DARK -> true }
    val t = if (dark) MidnightTokens else WhiteTokens
    val scheme = if (dark) darkColorScheme(
        primary = t.accent, onPrimary = t.onAccent, background = t.canvas, onBackground = t.text, surface = t.surface, onSurface = t.text,
        surfaceVariant = t.raised, onSurfaceVariant = t.textSecondary, outline = t.border, outlineVariant = t.border, error = t.danger, secondary = t.realtime,
        surfaceContainer = t.surface, surfaceContainerHigh = t.raised, surfaceContainerLow = t.surface,
    ) else lightColorScheme(
        primary = t.accent, onPrimary = t.onAccent, background = t.canvas, onBackground = t.text, surface = t.surface, onSurface = t.text,
        surfaceVariant = Color(0xFFEEF1F7), onSurfaceVariant = t.textSecondary, outline = t.border, outlineVariant = t.border, error = t.danger, secondary = t.realtime,
        surfaceContainer = t.surface, surfaceContainerHigh = Color(0xFFF0F3F9), surfaceContainerLow = t.surface,
    )
    CompositionLocalProvider(LocalAurora provides t) {
        MaterialTheme(colorScheme = scheme, typography = AuroraTypography, shapes = Shapes(small = RoundedCornerShape(10.dp), medium = RoundedCornerShape(14.dp), large = RoundedCornerShape(18.dp)), content = content)
    }
}
