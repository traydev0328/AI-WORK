package com.tray.controldeck.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.tray.controldeck.DeckApp
import com.tray.controldeck.DeviceStatus
import com.tray.controldeck.net.DeckClient
import com.tray.controldeck.net.DeckEvent
import com.tray.controldeck.net.LinkState
import com.tray.controldeck.protocol.ActionDef
import com.tray.controldeck.protocol.Page
import com.tray.controldeck.protocol.Profile
import com.tray.controldeck.protocol.Tile
import com.tray.controldeck.protocol.bool
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.math.absoluteValue

class DeckUiState(val client: DeckClient, val profile: Profile?, val appState: JsonObject?, val media: JsonObject?, val spectrum: FloatArray?, val readback: Map<String, Double>) {
    val telemetry get() = client.telemetry
    fun clearRun(id: String) = client.clearRun(id)
    fun thumbRequest(h: String) = client.thumbRequest(h)
}

val LocalDeck = compositionLocalOf<DeckUiState> { error("no deck") }

object AmbientUi {
    val brightness = kotlinx.coroutines.flow.MutableStateFlow(-1f) // -1 = system default
    val active = kotlinx.coroutines.flow.MutableStateFlow(false)
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalMaterial3Api::class)
@Composable
fun DeckScreen(app: DeckApp, onOpenSettings: () -> Unit, onOpenDiagnostics: () -> Unit) {
    val client = app.client
    val profile by client.profile.collectAsState()
    val state by client.state.collectAsState()
    val err by client.error.collectAsState()
    val sync by client.sync.collectAsState()
    val appState by client.appState.collectAsState()
    val media by client.mediaState.collectAsState()
    val spectrum by client.spectrum.collectAsState()
    val readback by client.controlReadback.collectAsState()
    val runs by client.tileRuns.collectAsState()
    val host by client.hostName.collectAsState()
    val battery by DeviceStatus.battery.collectAsState()
    val scope = rememberCoroutineScope()
    val snack = remember { SnackbarHostState() }
    val prefs = app.prefs
    val reduceMotion = prefs.reduceMotion || profile?.settings?.reduceMotion == true || profile?.settings?.animationLevel == "none"
    val online = state.canControl

    var confirmFor by remember { mutableStateOf<Pair<Tile, Pair<String, ActionDef>>?>(null) }
    var wolStatus by remember { mutableStateOf<String?>(null) }
    var macroConfirm by remember { mutableStateOf<DeckEvent.ConfirmRequest?>(null) }
    var showPages by remember { mutableStateOf(false) }
    var pinned by remember { mutableStateOf(prefs.pinned) }
    var ambient by remember { mutableStateOf(false) }
    var lastTouch by remember { mutableLongStateOf(System.currentTimeMillis()) }

    val p = profile
    if (p == null) { SyncPlaceholder(state, err?.message, sync, onOpenDiagnostics) { client.retryNow() }; return }
    val pages = p.sortedPages
    if (pages.isEmpty()) { SyncPlaceholder(state, "조작대에 페이지가 없습니다", sync, onOpenDiagnostics) { client.retryNow() }; return }
    val loop = prefs.loopPages ?: p.loopPages
    val virtualCount = if (loop && pages.size > 1) pages.size * 1000 else pages.size
    val startIndex = pages.indexOfFirst { it.pageId == (prefs.lastPage ?: p.homePageId) }.coerceAtLeast(0) + if (loop && pages.size > 1) pages.size * 500 else 0
    val pager = rememberPagerState(initialPage = startIndex) { virtualCount }
    val current = pages[pager.currentPage % pages.size]

    fun indexOf(pageId: String): Int? { val i = pages.indexOfFirst { it.pageId == pageId }; if (i < 0) return null; return if (loop && pages.size > 1) pager.currentPage - (pager.currentPage % pages.size) + i else i }
    fun goTo(pageId: String) { val target = if (pageId == "home") p.homePageId else pageId; indexOf(target)?.let { scope.launch { if (reduceMotion) pager.scrollToPage(it) else pager.animateScrollToPage(it) } } }
    fun goRelative(d: Int) { val t = (pager.currentPage + d).let { if (loop) it else it.coerceIn(0, virtualCount - 1) }; scope.launch { pager.animateScrollToPage(t) } }

    // Page deleted on the PC → move to nearest/home safely; remember manual page across restarts
    LaunchedEffect(current.pageId) { prefs.lastPage = current.pageId; client.pageSelected(current.pageId, manual = true) }

    // Subscribe only to sensors on the visible page ± 1 (+ ambient)
    val subIds = remember(p.revision, pager.currentPage, ambient) {
        val idx = pager.currentPage % pages.size
        val near = listOf(idx - 1, idx, idx + 1).filter { it in pages.indices }.map { pages[it] }
        (near.flatMap { pg -> pg.tiles.flatMap { it.sensor?.sensorIds ?: emptyList() } } + if (ambient) p.ambient.sensorIds else emptyList()).toSet()
    }
    val wantsSpectrum = remember(p.revision, pager.currentPage, ambient) { current.tiles.any { it.kind == "visualizer" } || (ambient && p.ambient.mode == "media") }
    LaunchedEffect(subIds, wantsSpectrum, state) { client.subscribe(subIds, wantsSpectrum) }

    LaunchedEffect(Unit) {
        client.events.collect { e ->
            when (e) {
                is DeckEvent.PageSuggest -> if (!pinned) { when (e.relative) { "next" -> goRelative(1); "prev" -> goRelative(-1); else -> e.pageId?.let { goTo(it) } } }
                is DeckEvent.PageRestore -> {}
                is DeckEvent.Alert -> snack.showSnackbar((if (e.state == "RECOVERED") "✓ 복구: " else "⚠ ") + e.message)
                is DeckEvent.ConfirmRequest -> macroConfirm = e
                DeckEvent.AmbientEnter -> ambient = true
                is DeckEvent.Toast -> snack.showSnackbar(e.message)
            }
        }
    }

    // Idle → ambient (spec §15)
    val ambientSec = prefs.ambientOverrideSec.takeIf { it >= 0 } ?: if (p.ambient.enabled) p.ambient.timeoutSec else 0
    LaunchedEffect(ambientSec, lastTouch, ambient) {
        if (ambient || ambientSec <= 0) return@LaunchedEffect
        delay(ambientSec * 1000L)
        ambient = true
    }
    LaunchedEffect(ambient) { AmbientUi.active.value = ambient; client.reportAmbient(if (ambient) "enter" else "exit") }

    val onGesture: (Tile, String) -> Unit = { tile, gesture ->
        val actId = tile.bindings[gesture]?.actionId
        val act = p.action(actId)
        when {
            act == null -> {}
            act.type == "deck.page" -> when (val target = act.args["pageId"]?.jsonPrimitive?.content ?: "home") { "next" -> goRelative(1); "prev" -> goRelative(-1); else -> goTo(target) }
            act.type == "deck.ambient" -> ambient = true
            act.needsConfirm || act.type == "pc.wake" -> confirmFor = tile to (gesture to act)
            else -> client.invoke(tile.tileId, gesture)
        }
    }

    val tokens = Tokens.of(p.theme(current.themeId))
    val deckState = DeckUiState(client, p, appState, media, spectrum, readback)
    CompositionLocalProvider(LocalDeck provides deckState) {
        Box(Modifier.fillMaxSize().background(tokens.bg)
            .pointerInput(Unit) { awaitEachGesture { awaitFirstDown(pass = PointerEventPass.Initial); lastTouch = System.currentTimeMillis() } }) {
            Column(Modifier.fillMaxSize().systemBarsPadding()) {
                if (p.settings.showStatusBar) StatusBar(host, state, client, current, pages.size, pager.currentPage % pages.size, battery, prefs.showRtt && p.settings.showRtt, pinned, tokens,
                    onPages = { showPages = true }, onPin = { pinned = !pinned; prefs.pinned = pinned; client.setPinned(pinned) }, onSettings = onOpenSettings, onHome = { goTo(p.homePageId) })
                if (!online) OfflineBanner(state, err?.message, tokens, { client.retryNow() }, onOpenDiagnostics)
                sync?.let { s -> LinearProgressIndicator(progress = { if (s.total > 0) (s.received.toFloat() / s.total).coerceIn(0f, 1f) else 0f }, Modifier.fillMaxWidth(), color = tokens.accent) }
                HorizontalPager(pager, Modifier.weight(1f).fillMaxWidth(), beyondViewportPageCount = 1, key = { it },
                    flingBehavior = PagerDefaults.flingBehavior(pager, snapAnimationSpec = if (reduceMotion) androidx.compose.animation.core.snap() else androidx.compose.animation.core.tween(tokens.durationMs))) { index ->
                    val page = pages[index % pages.size]
                    val pt = Tokens.of(p.theme(page.themeId))
                    val offset = (pager.currentPage - index + pager.currentPageOffsetFraction)
                    val visible = offset.absoluteValue < 1f
                    Box(Modifier.fillMaxSize().graphicsLayer {
                        if (!reduceMotion) when (pt.transition) {
                            "fade" -> { alpha = 1f - offset.absoluteValue.coerceIn(0f, 1f); translationX = offset * size.width }
                            "flip" -> { rotationY = offset * -60f; cameraDistance = 12 * density }
                            "parallax", "spring" -> { scaleX = 1f - 0.06f * offset.absoluteValue.coerceIn(0f, 1f); scaleY = scaleX }
                        }
                    }.background(pt.bg)) {
                        PageView(page, pt, TileEnv(pt, online, reduceMotion, p.settings.longPressMs.toLong(), p.settings.doubleTapMs.toLong(), prefs.haptics && p.settings.haptics,
                            visible = visible && pager.currentPage == index && !ambient, onGesture = onGesture, assetPath = { client.assetUrl(it) }), runs)
                    }
                }
                PageDots(pages.size, pager.currentPage % pages.size, tokens)
            }
            SnackbarHost(snack, Modifier.align(Alignment.BottomCenter).padding(bottom = 24.dp))
            AnimatedVisibility(ambient, enter = fadeIn(androidx.compose.animation.core.tween(if (reduceMotion) 0 else 400)), exit = fadeOut(androidx.compose.animation.core.tween(120))) {
                AmbientScreen(p, client, online) { ambient = false; lastTouch = System.currentTimeMillis() }
            }
        }

        if (showPages) PagePicker(pages, current.pageId, tokens, { showPages = false }) { goTo(it); showPages = false }
        confirmFor?.let { (tile, ga) ->
            val (gesture, act) = ga
            ConfirmDialog(act, onDismiss = { confirmFor = null }) {
                confirmFor = null
                if (act.type == "pc.wake") scope.launch {
                    wolStatus = client.wake()
                    wolStatus = if (client.awaitOnline(120_000)) "PC 온라인 확인됨 (인증된 연결 성공)" else "PC 켜짐 미확인 (WOL_UNCONFIRMED): BIOS/NIC Wake-on-LAN 설정과 같은 LAN 여부를 확인해 주세요"
                } else client.invoke(tile.tileId, gesture, confirmed = true)
            }
        }
        wolStatus?.let { s -> AlertDialog(onDismissRequest = { wolStatus = null }, confirmButton = { TextButton({ wolStatus = null }) { Text("확인") } }, title = { Text("PC 켜기 (Wake-on-LAN)") },
            text = { Column { Text(s); if (!s.startsWith("PC")) { Spacer(Modifier.height(8.dp)); LinearProgressIndicator(Modifier.fillMaxWidth()) } } }) }
        macroConfirm?.let { m -> AlertDialog(onDismissRequest = {}, title = { Text("매크로 확인") }, text = { Text(m.message) },
            confirmButton = { TextButton({ client.answerConfirm(m.confirmId, true); macroConfirm = null }) { Text("계속") } },
            dismissButton = { TextButton({ client.answerConfirm(m.confirmId, false); macroConfirm = null }) { Text("중단") } }) }
    }
}

@Composable
private fun ConfirmDialog(act: ActionDef, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(onDismissRequest = onDismiss,
        icon = { Icon(Icons.Filled.Warning, null) },
        title = { Text(act.name ?: act.type) },
        text = {
            Text(when (act.type) {
                "pc.shutdown" -> "PC를 ${act.countdownSec.coerceAtLeast(10)}초 후 종료합니다. 저장하지 않은 문서가 있으면 Windows가 종료를 막을 수 있으며, '종료 취소' 버튼으로 취소할 수 있습니다."
                "pc.restart" -> "PC를 ${act.countdownSec.coerceAtLeast(10)}초 후 재부팅합니다. '종료 취소'로 취소할 수 있습니다."
                "pc.sleep" -> "PC를 절전 모드로 전환합니다. 연결이 끊어집니다."
                "pc.wake" -> "등록된 PC 네트워크 카드로 Wake-on-LAN 매직 패킷을 보냅니다. 패킷 전송은 부팅 성공을 의미하지 않으며, 실제 연결이 확인될 때만 '온라인'으로 표시합니다."
                else -> "이 동작을 실행할까요?"
            })
        },
        confirmButton = { Button(onConfirm) { Text("실행") } },
        dismissButton = { TextButton(onDismiss) { Text("취소") } })
}

@Composable
fun PageView(page: Page, tokens: Tokens, env: TileEnv, runs: Map<String, com.tray.controldeck.net.TileRun>) {
    Box(Modifier.fillMaxSize()) {
        page.background?.let { bg ->
            val path = bg.assetHash?.let { env.assetPath(it) }
            if (path != null) {
                if (bg.kind == "video") BackgroundVideo(path, env.visible)
                else AsyncImage(File(path), null, modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop, imageLoader = LocalImageLoader.current)
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = bg.dim.toFloat().coerceIn(0f, 0.9f))))
            } else bg.color?.let { Box(Modifier.fillMaxSize().background(parseColor(it, tokens.bg))) }
        }
        BoxWithConstraints(Modifier.fillMaxSize().padding(tokens.spacing.dp)) {
            val cols = page.grid.columns.coerceAtLeast(1); val rows = page.grid.rows.coerceAtLeast(1)
            val gap = tokens.spacing.dp
            val cw = (maxWidth - gap * (cols - 1)) / cols
            val ch = (maxHeight - gap * (rows - 1)) / rows
            for (t in page.tiles) {
                if (t.row + t.rowSpan > rows || t.col + t.colSpan > cols) continue
                key(t.tileId) {
                    TileView(t, env, runs[t.tileId], Modifier
                        .offset(x = (cw + gap) * t.col, y = (ch + gap) * t.row)
                        .size(cw * t.colSpan + gap * (t.colSpan - 1), ch * t.rowSpan + gap * (t.rowSpan - 1)))
                }
            }
        }
    }
}

@Composable
private fun StatusBar(host: String?, state: LinkState, client: DeckClient, page: Page, count: Int, index: Int, battery: Int?, showRtt: Boolean, pinned: Boolean, t: Tokens,
                      onPages: () -> Unit, onPin: () -> Unit, onSettings: () -> Unit, onHome: () -> Unit) {
    var rttText by remember { mutableStateOf("") }
    LaunchedEffect(state) { while (true) { rttText = client.rtt.median()?.let { "RTT ${it.toInt()}ms" } ?: ""; delay(2000) } }
    val dot = when (state) { LinkState.ONLINE -> t.success; LinkState.DEGRADED, LinkState.SYNCING -> t.warning; else -> t.danger }
    Row(Modifier.fillMaxWidth().height(40.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(9.dp).clip(CircleShape).background(dot))
        Spacer(Modifier.width(8.dp))
        Text("${host ?: "PC"} · ${state.ko}", color = t.text, fontSize = 13.sp, fontWeight = FontWeight.Medium, maxLines = 1)
        if (showRtt && rttText.isNotEmpty()) Text("  $rttText", color = t.textDim, fontSize = 12.sp)
        Spacer(Modifier.weight(1f))
        Text("${page.name}  ${index + 1}/$count", color = t.textDim, fontSize = 13.sp, modifier = Modifier.clickable(onClick = onPages).padding(6.dp))
        battery?.let { Text("  🔋$it%", color = t.textDim, fontSize = 12.sp) }
        IconButton(onHome) { Icon(Icons.Filled.Home, "홈", tint = t.textDim) }
        IconButton(onPin) { Icon(if (pinned) Icons.Filled.PushPin else Icons.Outlined.PushPin, if (pinned) "페이지 고정 해제" else "페이지 고정(자동 전환 막기)", tint = if (pinned) t.accent else t.textDim) }
        IconButton(onSettings) { Icon(Icons.Filled.Settings, "설정", tint = t.textDim) }
    }
}

@Composable
private fun OfflineBanner(state: LinkState, msg: String?, t: Tokens, onRetry: () -> Unit, onDiag: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(t.danger.copy(alpha = 0.18f)).padding(horizontal = 14.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.CloudOff, null, tint = t.danger, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text("${state.ko} — PC 조작이 비활성화되었습니다. ${msg ?: ""}", color = t.text, fontSize = 12.sp, modifier = Modifier.weight(1f), maxLines = 2)
        if (state !in setOf(LinkState.REVOKED, LinkState.HOST_KEY_CHANGED, LinkState.VERSION_MISMATCH)) TextButton(onRetry) { Text("재시도") }
        TextButton(onDiag) { Text("진단") }
    }
}

@Composable
private fun PageDots(count: Int, index: Int, t: Tokens) {
    Row(Modifier.fillMaxWidth().height(18.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        if (count > 12) Text("${index + 1} / $count", color = t.textDim, fontSize = 11.sp)
        else repeat(count) { i -> Box(Modifier.padding(3.dp).size(if (i == index) 18.dp else 6.dp, 6.dp).clip(CircleShape).background(if (i == index) t.accent else t.textDim.copy(alpha = 0.4f))) }
    }
}

@Composable
private fun PagePicker(pages: List<Page>, current: String, t: Tokens, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    AlertDialog(onDismissRequest = onDismiss, confirmButton = { TextButton(onDismiss) { Text("닫기") } }, title = { Text("페이지 선택") }, text = {
        LazyVerticalGrid(GridCells.Adaptive(140.dp), Modifier.heightIn(max = 420.dp)) {
            items(pages, key = { it.pageId }) { pg ->
                Box(Modifier.padding(4.dp).clip(RoundedCornerShape(12.dp)).background(if (pg.pageId == current) t.accent.copy(alpha = 0.3f) else t.surfaceAlt).clickable { onPick(pg.pageId) }.padding(14.dp)) {
                    Text(pg.name, color = t.text, fontWeight = FontWeight.Bold)
                }
            }
        }
    })
}

@Composable
private fun SyncPlaceholder(state: LinkState, msg: String?, sync: com.tray.controldeck.net.SyncProgress?, onDiag: () -> Unit, onRetry: () -> Unit) {
    Column(Modifier.fillMaxSize().background(Color(0xFF0B0F18)).padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text("TRAY CONTROL DECK", color = Color.White, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(12.dp))
        Text(state.ko, color = Color(0xFF9AA6BD), fontSize = 16.sp)
        sync?.let { s ->
            Spacer(Modifier.height(16.dp))
            Text("${s.phase} ${s.received / 1024} / ${s.total / 1024} KiB", color = Color(0xFF9AA6BD))
            LinearProgressIndicator(progress = { if (s.total > 0) s.received.toFloat() / s.total else 0f }, Modifier.width(320.dp))
        }
        msg?.let { Spacer(Modifier.height(12.dp)); Text(it, color = Color(0xFFF5B23C), fontSize = 13.sp) }
        Spacer(Modifier.height(20.dp))
        Row { Button(onRetry) { Text("다시 연결") }; Spacer(Modifier.width(12.dp)); OutlinedButton(onDiag) { Text("연결 진단") } }
    }
}
