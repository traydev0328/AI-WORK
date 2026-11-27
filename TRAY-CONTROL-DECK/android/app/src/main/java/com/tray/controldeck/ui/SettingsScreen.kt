package com.tray.controldeck.ui

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tray.controldeck.BuildConfig
import com.tray.controldeck.DeckApp
import com.tray.controldeck.protocol.Crockford
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket

private val Bg = Color(0xFF0B0F18); private val Card = Color(0xFF161C2A); private val Dim = Color(0xFF9AA6BD)

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).background(Card, MaterialTheme.shapes.large).padding(18.dp)) {
        Text(title, color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(8.dp))
        content()
    }
}

@Composable
private fun Row2(label: String, value: String) = Row(Modifier.fillMaxWidth().padding(vertical = 3.dp)) {
    Text(label, color = Dim, fontSize = 13.sp, modifier = Modifier.width(170.dp)); Text(value, color = Color.White, fontSize = 13.sp)
}

@Composable
private fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) = Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
    Text(label, color = Color.White, fontSize = 14.sp, modifier = Modifier.weight(1f)); Switch(checked, onChange)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(app: DeckApp, onBack: () -> Unit, onDiagnostics: () -> Unit) {
    val prefs = app.prefs
    val client = app.client
    var keepOn by remember { mutableStateOf(prefs.keepScreenOn) }
    var reduce by remember { mutableStateOf(prefs.reduceMotion) }
    var rtt by remember { mutableStateOf(prefs.showRtt) }
    var haptic by remember { mutableStateOf(prefs.haptics) }
    var loop by remember { mutableStateOf(prefs.loopPages) }
    var ambientSec by remember { mutableIntStateOf(prefs.ambientOverrideSec) }
    var confirmUnpair by remember { mutableStateOf(false) }
    val host = client.creds.load()
    Column(Modifier.fillMaxSize().background(Bg).systemBarsPadding().padding(20.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "뒤로", tint = Color.White) }
            Text("설정", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        }
        Text("조작대 콘텐츠 편집은 PC Studio에서 합니다. 여기서는 이 태블릿의 표시·연결만 설정합니다.", color = Dim, fontSize = 13.sp)
        Section("화면") {
            Text("화면 켜짐 유지", color = Color.White, fontSize = 14.sp)
            Row { listOf("always" to "항상(앱 사용 중)", "charging" to "충전 중에만", "never" to "시스템 설정 따름").forEach { (k, l) ->
                FilterChip(keepOn == k, { keepOn = k; prefs.keepScreenOn = k }, { Text(l) }, Modifier.padding(end = 8.dp)) } }
            SwitchRow("애니메이션 줄이기 (저모션)", reduce) { reduce = it; prefs.reduceMotion = it }
            SwitchRow("상태 표시줄에 RTT 표시", rtt) { rtt = it; prefs.showRtt = it }
            SwitchRow("터치 햅틱", haptic) { haptic = it; prefs.haptics = it }
            SwitchRow("마지막 페이지에서 처음으로 순환 (PC 설정 무시)", loop == true) { loop = it; prefs.loopPages = it }
            Text("대기 화면 전환", color = Color.White, fontSize = 14.sp)
            Row { listOf(-1 to "PC 설정", 60 to "1분", 180 to "3분", 300 to "5분", 600 to "10분", 0 to "사용 안 함").forEach { (k, l) ->
                FilterChip(ambientSec == k, { ambientSec = k; prefs.ambientOverrideSec = k }, { Text(l) }, Modifier.padding(end = 6.dp)) } }
        }
        Section("연결") {
            if (host != null) {
                Row2("PC", host.hostName)
                Row2("주소", (listOfNotNull(host.lastAddress) + host.addresses).distinct().joinToString() + " : ${host.port}")
                Row2("보안 지문", Crockford.fingerprintFromPin(host.spkiPin))
                Row2("Wake-on-LAN", host.wol?.let { "${it.mac} (${it.adapter ?: "-"}) → ${it.broadcast ?: "255.255.255.255"}" } ?: "정보 없음")
            }
            Row { Button(onDiagnostics) { Text("연결 진단") }; Spacer(Modifier.width(12.dp)); OutlinedButton({ confirmUnpair = true }) { Text("이 PC와 연결 해제") } }
        }
        Section("정보") {
            Row2("앱 버전", "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) · 프로토콜 v1")
            Row2("기기", "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
            val dm = android.content.res.Resources.getSystem().displayMetrics
            Row2("화면", "${dm.widthPixels}×${dm.heightPixels} · ${dm.densityDpi}dpi · ${app.getSystemService(android.hardware.display.DisplayManager::class.java)?.getDisplay(android.view.Display.DEFAULT_DISPLAY)?.refreshRate?.let { "%.0f".format(it) } ?: "?"}Hz (실측 아님, 시스템 보고값)")
            Row2("캐시", "${client.assets.usedBytes() / 1048576} MiB 사용 · 여유 ${client.assets.freeBytes() / 1048576} MiB")
        }
    }
    if (confirmUnpair) AlertDialog(onDismissRequest = { confirmUnpair = false }, title = { Text("연결 해제") },
        text = { Text("이 태블릿의 인증 정보와 조작대 캐시를 삭제합니다. 다시 사용하려면 QR로 다시 페어링해야 합니다. (PC에서도 Studio > 연결 > 등록 기기에서 제거할 수 있습니다)") },
        confirmButton = { Button({ confirmUnpair = false; client.unpair(); onBack() }) { Text("해제") } }, dismissButton = { TextButton({ confirmUnpair = false }) { Text("취소") } })
}

/** Ordered connection diagnosis (spec §20.3-H): network → same LAN → TCP port → TLS pin → auth. */
@Composable
fun DiagnosticsScreen(app: DeckApp, onBack: () -> Unit) {
    val client = app.client
    val state by client.state.collectAsState()
    val err by client.error.collectAsState()
    val scope = rememberCoroutineScope()
    var results by remember { mutableStateOf(listOf<Pair<String, String>>()) }
    var running by remember { mutableStateOf(false) }
    var logs by remember { mutableStateOf(app.logLines.toList()) }
    LaunchedEffect(Unit) { while (true) { logs = app.logLines.toList().takeLast(60); delay(1000) } }
    fun run() {
        running = true; results = emptyList()
        scope.launch(kotlinx.coroutines.Dispatchers.IO) {
            val out = mutableListOf<Pair<String, String>>()
            fun add(a: String, b: String) { out += a to b; results = out.toList() }
            val ifaces = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }
            val mine = ifaces.flatMap { i -> i.interfaceAddresses.filter { it.address is Inet4Address }.map { "${i.name} ${it.address.hostAddress}/${it.networkPrefixLength}" } }
            add("1. 태블릿 네트워크", if (mine.isEmpty()) "✕ Wi-Fi 주소 없음 — Wi-Fi에 연결해 주세요" else "✓ " + mine.joinToString())
            val host = client.creds.load()
            if (host == null) { add("2. 페어링", "✕ 페어링된 PC 없음"); running = false; return@launch }
            val cands = (listOfNotNull(host.lastAddress) + host.addresses).distinct()
            add("2. PC 주소 후보", cands.joinToString() + " : ${host.port}")
            val myPrefixes = ifaces.flatMap { i -> i.interfaceAddresses.filter { it.address is Inet4Address }.map { it.address.hostAddress!!.substringBeforeLast('.') } }
            add("3. 같은 LAN 여부", if (cands.any { c -> myPrefixes.any { c.startsWith(it) } }) "✓ 같은 서브넷(/24 기준)으로 보임" else "△ 서브넷이 다릅니다 — 게스트 Wi-Fi/다른 공유기일 수 있음 (라우팅되면 정상일 수 있음)")
            var tcpOk: String? = null
            for (c in cands) {
                val t0 = System.nanoTime()
                try { Socket().use { s -> s.connect(InetSocketAddress(c, host.port), 2500) }; tcpOk = c; add("4. TCP $c:${host.port}", "✓ 열림 (%.0f ms)".format((System.nanoTime() - t0) / 1e6)); break }
                catch (e: Exception) { add("4. TCP $c:${host.port}", "✕ ${e.javaClass.simpleName} — PC 엔진 실행, Windows 방화벽(개인 네트워크 허용), AP 격리 확인") }
            }
            if (tcpOk == null) {
                val found = try { com.tray.controldeck.NsdDiscovery(app).discover(host.hostId, 4000) } catch (_: Exception) { emptyList() }
                add("5. mDNS 검색", if (found.isEmpty()) "✕ 찾지 못함 (멀티캐스트 차단/AP 격리 가능)" else "✓ 발견: ${found.joinToString()} — 자동으로 새 주소를 사용합니다")
            } else {
                try {
                    val tm = com.tray.controldeck.net.PinnedTrustManager(host.spkiPin)
                    com.tray.controldeck.net.PinnedTrustManager.client(tm).newCall(okhttp3.Request.Builder().url("https://$tcpOk:${host.port}/v1/capabilities").build()).execute().use { r ->
                        add("5. TLS 키 확인", if (r.isSuccessful) "✓ 저장된 PC 보안 키와 일치" else "✕ HTTP ${r.code}")
                    }
                } catch (e: Exception) { add("5. TLS 키 확인", if (e.cause is com.tray.controldeck.net.HostKeyMismatchException || e.message?.contains("HOST_KEY") == true) "✕ PC 보안 키가 다릅니다 — 재페어링 필요 (경고를 무시하지 마세요)" else "✕ ${e.javaClass.simpleName}") }
            }
            add("6. 인증/세션", "${state.ko}${err?.let { " — ${it.code}: ${it.message}" } ?: ""}")
            add("RTT", client.rtt.median()?.let { "median %.0f ms · p95 %.0f ms (%d 샘플, 응용 계층 ping)".format(it, client.rtt.p95(), client.rtt.count()) } ?: "측정 없음")
            running = false
        }
    }
    LaunchedEffect(Unit) { run() }
    Column(Modifier.fillMaxSize().background(Bg).systemBarsPadding().padding(20.dp).verticalScroll(rememberScrollState())) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "뒤로", tint = Color.White) }
            Text("연결 진단", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f)); Button(::run, enabled = !running) { Text(if (running) "진단 중…" else "다시 진단") }
        }
        Section("결과") { results.forEach { (a, b) -> Row2(a, b) } }
        Section("최근 로그") { logs.forEach { Text(it, color = Dim, fontSize = 11.sp, fontFamily = FontFamily.Monospace) } }
    }
}
