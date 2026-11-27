package com.tray.controldeck

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.*
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.tray.controldeck.net.LinkState
import com.tray.controldeck.ui.*
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val app get() = application as DeckApp

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        WindowCompat.getInsetsController(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        val imageLoader = buildImageLoader(this) { app.client.httpClient() }
        // Window-only brightness for ambient/night (never changes the system setting)
        lifecycleScope.launch { AmbientUi.brightness.collect { b -> window.attributes = window.attributes.apply { screenBrightness = if (b < 0) WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE else b.coerceIn(0.02f, 1f) } } }
        // FLAG_KEEP_SCREEN_ON only while this activity is in the foreground and the user policy allows it
        lifecycleScope.launch {
            combine(DeviceStatus.charging, AmbientUi.active) { charging, _ -> charging }.collect { charging -> applyKeepOn(charging) }
        }
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                CompositionLocalProvider(LocalImageLoader provides imageLoader) {
                    val state by app.client.state.collectAsState()
                    val cachedProfile by app.client.profile.collectAsState()
                    val hasCreds = remember(state) { app.client.creds.load() != null }
                    var screen by remember { mutableStateOf("deck") }
                    BackHandler(screen != "deck") { screen = "deck" }
                    when {
                        screen == "settings" -> SettingsScreen(app, { screen = "deck" }, { screen = "diag" })
                        screen == "diag" -> DiagnosticsScreen(app) { screen = "deck" }
                        state == LinkState.UNPAIRED || state == LinkState.REVOKED && !hasCreds && cachedProfile == null -> PairingScreen(app) { screen = "diag" }
                        else -> DeckScreen(app, { screen = "settings" }, { screen = "diag" })
                    }
                    if (state == LinkState.REVOKED && !hasCreds && screen == "deck" && cachedProfile != null) {
                        androidx.compose.material3.AlertDialog(onDismissRequest = {}, title = { androidx.compose.material3.Text("연결이 해제되었습니다") },
                            text = { androidx.compose.material3.Text("PC에서 이 기기의 연결을 해제했습니다. 다시 사용하려면 새로 페어링해 주세요.") },
                            confirmButton = { androidx.compose.material3.Button({ app.client.unpair() }) { androidx.compose.material3.Text("새로 페어링") } })
                    }
                }
            }
        }
    }

    private fun applyKeepOn(charging: Boolean) {
        val on = when (app.prefs.keepScreenOn) { "always" -> true; "charging" -> charging; else -> false }
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    override fun onStart() { super.onStart(); app.client.start(); applyKeepOn(DeviceStatus.charging.value) }

    /** Background: stop the connection (no polling), release continuous inputs on the PC via disconnect. */
    override fun onStop() {
        super.onStop()
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (!isChangingConfigurations) { app.client.stop(); app.client.telemetry.markDisconnected() }
    }
}
