package com.tray.controldeck

import android.app.Application
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import com.tray.controldeck.data.AssetCache
import com.tray.controldeck.data.CredentialStore
import com.tray.controldeck.data.ProfileCache
import com.tray.controldeck.data.SecretBox
import com.tray.controldeck.net.AddressDiscovery
import com.tray.controldeck.net.DeckClient
import com.tray.controldeck.net.DeviceInfo
import com.tray.controldeck.protocol.jsonOf
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File
import java.security.KeyStore
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume

class DeckApp : Application() {
    lateinit var client: DeckClient; private set
    lateinit var prefs: LocalPrefs; private set
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val logLines = CopyOnWriteArrayList<String>()

    override fun onCreate() {
        super.onCreate()
        instance = this
        prefs = LocalPrefs(this)
        val box = KeystoreSecretBox()
        client = DeckClient(
            CredentialStore(File(filesDir, "host/host.json"), box),
            ProfileCache(File(filesDir, "deck")),
            AssetCache(File(filesDir, "assets"), File(cacheDir, "dl")),
            appScope,
            DeviceInfo(deviceName(), "${Build.MANUFACTURER} ${Build.MODEL} (Android ${Build.VERSION.RELEASE}, API ${Build.VERSION.SDK_INT})"),
            NsdDiscovery(this),
        ) { line -> log(line) }
        watchNetwork()
        DeviceMonitor(this).start()
    }

    fun log(line: String) {
        Log.i("TrayDeck", line)
        logLines.add("${java.time.LocalTime.now().withNano(0)} $line")
        while (logLines.size > 300) logLines.removeAt(0)
    }

    private fun deviceName(): String =
        android.provider.Settings.Global.getString(contentResolver, "device_name")?.takeIf { it.isNotBlank() } ?: "${Build.MANUFACTURER} ${Build.MODEL}"

    /** Network recovery triggers an immediate reconnect (spec §04.3). */
    private fun watchNetwork() {
        val cm = getSystemService(ConnectivityManager::class.java)
        cm.registerNetworkCallback(NetworkRequest.Builder().addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build(), object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { log("network available"); client.retryNow() }
            override fun onLost(network: Network) { log("network lost") }
        })
    }

    companion object { lateinit var instance: DeckApp; private set }
}

/** Device-local display preferences (not part of the PC profile). */
class LocalPrefs(ctx: Context) {
    private val sp = ctx.getSharedPreferences("local", Context.MODE_PRIVATE)
    var keepScreenOn: String get() = sp.getString("keepOn", "charging")!!; set(v) = sp.edit().putString("keepOn", v).apply() // always|charging|never
    var loopPages: Boolean? get() = if (sp.contains("loop")) sp.getBoolean("loop", false) else null; set(v) { if (v == null) sp.edit().remove("loop").apply() else sp.edit().putBoolean("loop", v).apply() }
    var reduceMotion: Boolean get() = sp.getBoolean("reduceMotion", false); set(v) = sp.edit().putBoolean("reduceMotion", v).apply()
    var showRtt: Boolean get() = sp.getBoolean("showRtt", true); set(v) = sp.edit().putBoolean("showRtt", v).apply()
    var ambientOverrideSec: Int get() = sp.getInt("ambientSec", -1); set(v) = sp.edit().putInt("ambientSec", v).apply()
    var pinned: Boolean get() = sp.getBoolean("pinned", false); set(v) = sp.edit().putBoolean("pinned", v).apply()
    var lastPage: String? get() = sp.getString("lastPage", null); set(v) = sp.edit().putString("lastPage", v).apply()
    var haptics: Boolean get() = sp.getBoolean("haptics", true); set(v) = sp.edit().putBoolean("haptics", v).apply()
    /** Graphics quality: auto | max | balanced | saver (performance guard in themefx). */
    var gfx: String get() = sp.getString("gfx", "auto") ?: "auto"; set(v) = sp.edit().putString("gfx", v).apply()
}

/** AES-256-GCM key in AndroidKeyStore (non-exportable). Seals the device token. */
class KeystoreSecretBox(private val alias: String = "traydeck_device_secret") : SecretBox {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        kg.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return kg.generateKey()
    }
    override fun seal(plain: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, key())
        return c.iv + c.doFinal(plain)
    }
    override fun open(sealed: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12))
        return c.doFinal(sealed, 12, sealed.size - 12)
    }
}

/** Android NSD discovery of _traydeck._tcp; results are candidates only (trust = TLS pin). */
class NsdDiscovery(private val ctx: Context) : AddressDiscovery {
    override suspend fun discover(hostId: String, timeoutMs: Long): List<String> {
        val nsd = ctx.getSystemService(NsdManager::class.java) ?: return emptyList()
        val wifi = ctx.applicationContext.getSystemService(WifiManager::class.java)
        val lock = wifi?.createMulticastLock("traydeck-mdns")?.apply { setReferenceCounted(false); acquire() }
        val found = CopyOnWriteArrayList<String>()
        val pending = CopyOnWriteArrayList<NsdServiceInfo>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onServiceFound(serviceInfo: NsdServiceInfo) { if (serviceInfo.serviceName.startsWith("TRAY")) pending.add(serviceInfo) }
        }
        return try {
            nsd.discoverServices("_traydeck._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
            withTimeoutOrNull(timeoutMs) {
                while (found.isEmpty()) {
                    val s = pending.removeFirstOrNull()
                    if (s == null) { delay(150); continue }
                    resolve(nsd, s)?.let { info ->
                        val id = info.attributes["id"]?.let { String(it) }
                        @Suppress("DEPRECATION") val ip = info.host?.hostAddress
                        if (ip != null && (id == null || id == hostId)) found.add(ip)
                    }
                }
            }
            found.toList()
        } catch (_: Exception) { emptyList() } finally {
            try { nsd.stopServiceDiscovery(listener) } catch (_: Exception) {}
            lock?.release()
        }
    }

    @Suppress("DEPRECATION")
    private suspend fun resolve(nsd: NsdManager, s: NsdServiceInfo): NsdServiceInfo? = withTimeoutOrNull(3000) {
        suspendCancellableCoroutine { cont ->
            nsd.resolveService(s, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { if (cont.isActive) cont.resume(null) }
                override fun onServiceResolved(serviceInfo: NsdServiceInfo) { if (cont.isActive) cont.resume(serviceInfo) }
            })
        }
    }
}

/** Reports real tablet state (battery, charging, temperature, thermal, storage) to the PC every 30 s and on change. */
class DeviceMonitor(private val app: DeckApp) {
    fun start() {
        app.appScope.launch {
            while (true) { report(); delay(30_000) }
        }
        app.registerReceiver(object : android.content.BroadcastReceiver() {
            override fun onReceive(c: Context?, i: Intent?) { report() }
        }, IntentFilter(Intent.ACTION_POWER_CONNECTED).apply { addAction(Intent.ACTION_POWER_DISCONNECTED) })
    }

    fun snapshot(): Triple<Int?, Boolean?, Int> {
        val i = app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = i?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = i?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        val plugged = i?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
        val thermal = app.getSystemService(PowerManager::class.java)?.currentThermalStatus ?: 0
        return Triple(if (level >= 0 && scale > 0) level * 100 / scale else null, if (i != null) plugged != 0 else null, thermal)
    }

    fun report() {
        val i = app.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val (pct, charging, thermal) = snapshot()
        val temp = i?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Int.MIN_VALUE)?.takeIf { it != Int.MIN_VALUE }?.let { it / 10.0 }
        app.client.setDeviceState(jsonOf("battery" to pct, "charging" to charging, "batteryTemp" to temp, "thermal" to thermal, "storageFree" to app.filesDir.usableSpace))
        DeviceStatus.charging.value = charging == true
        DeviceStatus.battery.value = pct
        DeviceStatus.thermal.value = thermal
    }
}

object DeviceStatus {
    val charging = kotlinx.coroutines.flow.MutableStateFlow(false)
    val battery = kotlinx.coroutines.flow.MutableStateFlow<Int?>(null)
    val thermal = kotlinx.coroutines.flow.MutableStateFlow(0)
}
