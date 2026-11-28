package com.tray.controldeck.net

import com.tray.controldeck.data.AssetCache
import com.tray.controldeck.data.CredentialStore
import com.tray.controldeck.data.HostRecord
import com.tray.controldeck.data.ProfileCache
import com.tray.controldeck.data.WolInfo
import com.tray.controldeck.data.assetHashes
import com.tray.controldeck.protocol.Backoff
import com.tray.controldeck.protocol.DeckJson
import com.tray.controldeck.protocol.EnvelopeCodec
import com.tray.controldeck.protocol.ErrorText
import com.tray.controldeck.protocol.Profile
import com.tray.controldeck.protocol.QrPayload
import com.tray.controldeck.protocol.RttStats
import com.tray.controldeck.protocol.Wol
import com.tray.controldeck.protocol.bool
import com.tray.controldeck.protocol.jsonOf
import com.tray.controldeck.protocol.long
import com.tray.controldeck.protocol.num
import com.tray.controldeck.protocol.obj
import com.tray.controldeck.protocol.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLHandshakeException

enum class LinkState(val ko: String, val canControl: Boolean = false) {
    UNPAIRED("페어링 필요"), DISCOVERING("PC 찾는 중"), CONNECTING("연결 중"), AUTHENTICATING("인증 중"),
    SYNCING("동기화 중", true), ONLINE("연결됨", true), DEGRADED("연결 불안정", true), RECONNECTING("재연결 중"), OFFLINE("오프라인"),
    REVOKED("연결 해제됨"), VERSION_MISMATCH("버전 불일치"), PERMISSION_DENIED("권한 필요"), HOST_KEY_CHANGED("보안 키 변경됨")
}

data class LinkError(val code: String, val message: String, val hint: String? = null)
data class SyncProgress(val phase: String, val received: Long, val total: Long)

enum class RunState { NORMAL, PENDING, RUNNING, SUCCESS, FAILED, UNKNOWN }
data class TileRun(val state: RunState, val message: String? = null, val code: String? = null, val atMs: Long = System.currentTimeMillis(), val progress: JsonObject? = null)

sealed interface DeckEvent {
    data class PageSuggest(val pageId: String?, val relative: String?, val source: String) : DeckEvent
    data class PageRestore(val pageId: String) : DeckEvent
    data class Alert(val message: String, val level: String, val state: String?) : DeckEvent
    data class ConfirmRequest(val confirmId: String, val message: String) : DeckEvent
    data object AmbientEnter : DeckEvent
    data class Toast(val message: String) : DeckEvent
}

data class DeviceInfo(val name: String, val model: String)
data class PairResult(val ok: Boolean, val code: String? = null, val message: String? = null)

/** Address source besides stored addresses (Android NSD). Returns candidate IPs for the given hostId. */
fun interface AddressDiscovery { suspend fun discover(hostId: String, timeoutMs: Long): List<String> }

class DeckClient(
    val creds: CredentialStore,
    val profiles: ProfileCache,
    val assets: AssetCache,
    private val scope: CoroutineScope,
    private val device: DeviceInfo,
    private val discovery: AddressDiscovery = AddressDiscovery { _, _ -> emptyList() },
    private val log: (String) -> Unit = {},
) {
    val telemetry = TelemetryStore()
    private val _state = MutableStateFlow(if (creds.load() == null) LinkState.UNPAIRED else LinkState.OFFLINE)
    val state: StateFlow<LinkState> = _state.asStateFlow()
    private val _error = MutableStateFlow<LinkError?>(null)
    val error: StateFlow<LinkError?> = _error.asStateFlow()
    private val _profile = MutableStateFlow(profiles.load())
    val profile: StateFlow<Profile?> = _profile.asStateFlow()
    private val _sync = MutableStateFlow<SyncProgress?>(null)
    val sync: StateFlow<SyncProgress?> = _sync.asStateFlow()
    val appState = MutableStateFlow<JsonObject?>(null)
    val mediaState = MutableStateFlow<JsonObject?>(null)
    val spectrum = MutableStateFlow<FloatArray?>(null)
    val automation = MutableStateFlow<JsonObject?>(null)
    val controlReadback = MutableStateFlow<Map<String, Double>>(emptyMap())
    val tileRuns = MutableStateFlow<Map<String, TileRun>>(emptyMap())
    private val _events = MutableSharedFlow<DeckEvent>(extraBufferCapacity = 32)
    val events: SharedFlow<DeckEvent> = _events
    val rtt = RttStats()
    val hostName = MutableStateFlow(creds.load()?.hostName)
    @Volatile var connectedAddress: String? = null; private set
    @Volatile var reconnects = 0; private set
    @Volatile var lastSyncAt: Long = profiles.loadMeta()?.appliedAt ?: 0; private set
    @Volatile var httpToken: String? = null; private set
    @Volatile var remotePaused = false; private set

    private var http: OkHttpClient? = null
    private var ws: WebSocket? = null
    private var loopJob: Job? = null
    private val kick = Channel<Unit>(Channel.CONFLATED)
    private val seq = AtomicLong()
    private var sessionId: String? = null
    private val pendingRequests = ConcurrentHashMap<String, String>() // requestId → tileId
    private val controlSeq = ConcurrentHashMap<String, AtomicLong>()
    @Volatile private var subscription: Pair<Set<String>, Boolean> = emptySet<String>() to false
    @Volatile private var deviceState: JsonObject? = null
    @Volatile private var lastInbound = System.currentTimeMillis()
    private val backoff = Backoff()
    @Volatile private var stopped = true

    // ───────────── pairing ─────────────

    /** Claim the QR's one-time nonce over the pinned TLS channel, then wait for approval on the PC (up to 3 min). */
    suspend fun pair(qr: QrPayload, onStatus: (String) -> Unit = {}): PairResult = withContext(Dispatchers.IO) {
        val tm = PinnedTrustManager(qr.spkiSha256)
        val client = PinnedTrustManager.client(tm)
        val deviceId = creds.load()?.deviceId ?: UUID.randomUUID().toString()
        var lastErr = PairResult(false, "NETWORK_UNREACHABLE", ErrorText.of("NETWORK_UNREACHABLE"))
        for (addr in qr.addresses.ifEmpty { listOf() }) {
            onStatus("$addr 에 연결 중…")
            val r = claimAndWait(client, addr, qr.port, jsonOf("pairingId" to qr.pairingId, "nonce" to qr.nonce, "deviceId" to deviceId, "deviceName" to device.name, "model" to device.model), qr.spkiSha256, deviceId, onStatus)
            if (r.ok || r.code != "NETWORK_UNREACHABLE") return@withContext r
            lastErr = r
        }
        lastErr
    }

    /** Camera-less flow: address + port + host key fingerprint (shown in Studio) + one-time code. Never IP alone. */
    suspend fun pairManual(address: String, port: Int, fingerprint: String, code: String, onStatus: (String) -> Unit = {}): PairResult = withContext(Dispatchers.IO) {
        val tm = PinnedTrustManager(null, fingerprint)
        val client = PinnedTrustManager.client(tm)
        try { client.newCall(Request.Builder().url("https://$address:$port/v1/capabilities").build()).execute().use { } }
        catch (e: Exception) { return@withContext classify(e) }
        val pin = tm.observedPin ?: return@withContext PairResult(false, "HOST_KEY_CHANGED", "보안 지문이 일치하지 않습니다")
        val pinned = PinnedTrustManager.client(PinnedTrustManager(pin))
        val deviceId = creds.load()?.deviceId ?: UUID.randomUUID().toString()
        claimAndWait(pinned, address, port, jsonOf("shortCode" to code, "deviceId" to deviceId, "deviceName" to device.name, "model" to device.model), pin, deviceId, onStatus)
    }

    private suspend fun claimAndWait(client: OkHttpClient, addr: String, port: Int, claimBody: JsonObject, pin: String, deviceId: String, onStatus: (String) -> Unit): PairResult {
        val base = "https://$addr:$port"
        val claim = try { postJson(client, "$base/v1/pair/claim", claimBody) } catch (e: Exception) { return classify(e) }
        if (claim.str("status") != "PENDING") return PairResult(false, claim.str("code"), claim.str("message") ?: ErrorText.of(claim.str("code")))
        val claimId = claim.str("claimId")!!; val secret = claim.str("claimSecret")!!
        val hostId = claim.str("hostId") ?: ""; val hostName = claim.str("hostName") ?: "PC"
        onStatus("PC 화면에서 '$hostName' 연결 요청을 승인해 주세요")
        val deadline = System.currentTimeMillis() + 180_000
        while (System.currentTimeMillis() < deadline) {
            delay(1000)
            val st = try { postJson(client, "$base/v1/pair/status", jsonOf("claimId" to claimId, "claimSecret" to secret)) } catch (e: Exception) { continue }
            when (st.str("status")) {
                "APPROVED" -> {
                    val token = st.str("deviceToken") ?: return PairResult(false, "PAIRING_INVALID", "토큰 없음")
                    val wol = st.obj("wol")?.let { w -> w.str("mac")?.let { WolInfo(it, w.str("broadcast"), w.str("ip"), w.str("adapter"), w.long("port")?.toInt() ?: 9) } }
                    profiles.clear()
                    _profile.value = null
                    creds.save(HostRecord(hostId, hostName, listOf(addr), port, pin, st.str("deviceId") ?: deviceId, creds.seal(token), wol, lastAddress = addr))
                    hostName.also { this.hostName.value = it }
                    _state.value = LinkState.OFFLINE; _error.value = null
                    start()
                    return PairResult(true)
                }
                "DENIED" -> return PairResult(false, "PAIRING_DENIED", ErrorText.of("PAIRING_DENIED"))
                "UNKNOWN", "EXPIRED" -> return PairResult(false, "PAIRING_EXPIRED", ErrorText.of("PAIRING_EXPIRED"))
            }
        }
        return PairResult(false, "PAIRING_EXPIRED", "승인 대기 시간이 초과되었습니다")
    }

    private fun postJson(client: OkHttpClient, url: String, body: JsonObject): JsonObject =
        client.newCall(Request.Builder().url(url).post(body.toString().toRequestBody("application/json".toMediaType())).build()).execute().use { r ->
            DeckJson.parseToJsonElement(r.body?.string() ?: "{}").jsonObject
        }

    private fun classify(e: Exception): PairResult = when {
        e is SSLHandshakeException && (e.cause is HostKeyMismatchException || e.message?.contains("HOST_KEY_CHANGED") == true) -> PairResult(false, "HOST_KEY_CHANGED", ErrorText.of("HOST_KEY_CHANGED"))
        else -> PairResult(false, "NETWORK_UNREACHABLE", ErrorText.of("NETWORK_UNREACHABLE") + " (${e.javaClass.simpleName})")
    }

    fun unpair() {
        stop()
        creds.clear(); profiles.clear(); _profile.value = null
        _state.value = LinkState.UNPAIRED
    }

    // ───────────── connection loop ─────────────

    fun start() {
        if (creds.load() == null) { _state.value = LinkState.UNPAIRED; return }
        if (loopJob?.isActive == true) { kick.trySend(Unit); return }
        stopped = false
        loopJob = scope.launch(Dispatchers.IO) { runLoop() }
    }

    fun stop() {
        stopped = true
        loopJob?.cancel(); loopJob = null
        ws?.close(1000, "bye"); ws = null
        if (_state.value.canControl) _state.value = LinkState.OFFLINE
    }

    /** Network-available callback / user retry: skip the remaining backoff. */
    fun retryNow() { backoff.reset(); kick.trySend(Unit) }

    private suspend fun runLoop() {
        while (scope.isActive && !stopped) {
            val rec = creds.load() ?: run { _state.value = LinkState.UNPAIRED; return }
            val token = creds.token(rec) ?: run { fail(LinkState.PERMISSION_DENIED, "AUTH_REQUIRED", "저장된 인증 정보를 읽을 수 없습니다 (Keystore)"); return }
            _state.value = if (backoff.attempt == 0) LinkState.CONNECTING else LinkState.RECONNECTING
            val client = PinnedTrustManager.client(PinnedTrustManager(rec.spkiPin))
            http = client
            var candidates = (listOfNotNull(rec.lastAddress) + rec.addresses).distinct()
            var outcome = trySession(client, rec, token, candidates)
            if (outcome == Outcome.UNREACHABLE) {
                _state.value = LinkState.DISCOVERING
                val found = try { discovery.discover(rec.hostId, 4000) } catch (_: Exception) { emptyList() }
                val extra = found.filter { it !in candidates }
                if (extra.isNotEmpty()) { candidates = extra; outcome = trySession(client, rec, token, candidates) }
            }
            when (outcome) {
                Outcome.TERMINAL -> return
                Outcome.ENDED -> { reconnects++; backoff.reset() }
                Outcome.UNREACHABLE -> if (_error.value?.code != "HOST_KEY_CHANGED") _error.value = LinkError("NETWORK_UNREACHABLE", ErrorText.of("NETWORK_UNREACHABLE"))
            }
            if (_state.value !in setOf(LinkState.REVOKED, LinkState.HOST_KEY_CHANGED, LinkState.VERSION_MISMATCH)) _state.value = LinkState.OFFLINE
            val wait = backoff.next()
            withTimeoutOrNull(wait) { kick.receive() }
        }
    }

    private enum class Outcome { TERMINAL, ENDED, UNREACHABLE }

    private suspend fun trySession(client: OkHttpClient, rec: HostRecord, token: String, addrs: List<String>): Outcome {
        for (addr in addrs) {
            val r = session(client, rec, token, addr)
            if (r != Outcome.UNREACHABLE) return r
            if (stopped) return Outcome.TERMINAL
        }
        return Outcome.UNREACHABLE
    }

    private sealed interface WsMsg { data class Text(val t: String) : WsMsg; data class Closed(val code: Int, val reason: String) : WsMsg; data class Failed(val e: Throwable) : WsMsg; data object Open : WsMsg }

    private suspend fun session(client: OkHttpClient, rec: HostRecord, token: String, addr: String): Outcome {
        val inbox = Channel<WsMsg>(Channel.UNLIMITED)
        val req = Request.Builder().url("wss://$addr:${rec.port}/v1/ws").build()
        val socket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { inbox.trySend(WsMsg.Open) }
            override fun onMessage(webSocket: WebSocket, text: String) { inbox.trySend(WsMsg.Text(text)) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null); inbox.trySend(WsMsg.Closed(code, reason)) }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { inbox.trySend(WsMsg.Closed(code, reason)) }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { inbox.trySend(WsMsg.Failed(t)) }
        })
        val first = withTimeoutOrNull(5000) { inbox.receive() }
        if (first !is WsMsg.Open) {
            socket.cancel()
            if (first is WsMsg.Failed && (first.e is SSLHandshakeException || first.e.cause is HostKeyMismatchException) && isPinFailure(first.e)) {
                fail(LinkState.HOST_KEY_CHANGED, "HOST_KEY_CHANGED", ErrorText.of("HOST_KEY_CHANGED")); return Outcome.TERMINAL
            }
            log("connect $addr failed: ${(first as? WsMsg.Failed)?.e?.javaClass?.simpleName ?: "timeout"}")
            return Outcome.UNREACHABLE
        }
        ws = socket
        connectedAddress = addr
        _state.value = LinkState.AUTHENTICATING
        sendRaw("hello", jsonOf("protocolVersions" to listOf(1), "deviceId" to rec.deviceId, "appVersion" to com.tray.controldeck.BuildConfig.VERSION_NAME, "model" to device.model))
        lastInbound = System.currentTimeMillis()
        val hb = scope.launch(Dispatchers.IO) { heartbeat() }
        try {
            while (true) {
                val m = withTimeoutOrNull(1000) { inbox.receive() }
                if (m == null) {
                    if (System.currentTimeMillis() - lastInbound > 16_000) { log("heartbeat lost"); socket.cancel(); return Outcome.ENDED }
                    continue
                }
                when (m) {
                    is WsMsg.Text -> {
                        lastInbound = System.currentTimeMillis()
                        val env = EnvelopeCodec.parse(m.t) ?: continue
                        val r = handle(env.type, env.body, rec, token)
                        if (r != null) return r
                    }
                    is WsMsg.Closed -> return if (_state.value in setOf(LinkState.REVOKED, LinkState.VERSION_MISMATCH, LinkState.HOST_KEY_CHANGED)) Outcome.TERMINAL else Outcome.ENDED
                    is WsMsg.Failed -> return if (_state.value in setOf(LinkState.REVOKED, LinkState.VERSION_MISMATCH)) Outcome.TERMINAL else Outcome.ENDED
                    WsMsg.Open -> {}
                }
            }
        } catch (e: CancellationException) { socket.close(1000, "bye"); throw e }
        finally {
            hb.cancel()
            ws = null; connectedAddress = null; httpToken = null; sessionId = null
            failPending()
            if (_state.value.canControl) _state.value = LinkState.OFFLINE
        }
    }

    private fun isPinFailure(t: Throwable): Boolean {
        var c: Throwable? = t
        while (c != null) { if (c is HostKeyMismatchException || c.message?.contains("HOST_KEY_CHANGED") == true) return true; c = c.cause }
        return false
    }

    private fun fail(s: LinkState, code: String, msg: String) { _error.value = LinkError(code, msg); _state.value = s }

    private suspend fun heartbeat() {
        var t = 0
        while (true) {
            delay(5000)
            sendRaw("ping", jsonOf("t" to System.nanoTime()))
            if (++t % 6 == 1) deviceState?.let { sendRaw("device.state", it) }
            val p95 = rtt.p95()
            if (_state.value == LinkState.ONLINE && p95 != null && p95 > 400) _state.value = LinkState.DEGRADED
            else if (_state.value == LinkState.DEGRADED && (p95 ?: 0.0) <= 300) _state.value = LinkState.ONLINE
        }
    }

    /** Returns non-null to end the session. */
    private suspend fun handle(type: String, b: JsonObject, rec: HostRecord, token: String): Outcome? {
        when (type) {
            "hello.ok" -> b.str("hostName")?.let { hostName.value = it }
            "auth.challenge" -> sendRaw("auth.proof", jsonOf("deviceId" to rec.deviceId, "deviceToken" to token, "challenge" to b.str("challenge")))
            "auth.ok" -> {
                sessionId = b.str("sessionId"); httpToken = b.str("httpToken")
                remotePaused = b.bool("remotePaused") == true
                b.obj("wol")?.let { w -> w.str("mac")?.let { creds.updateWol(WolInfo(it, w.str("broadcast"), w.str("ip"), w.str("adapter"), w.long("port")?.toInt() ?: 9)) } }
                connectedAddress?.let { creds.updateAddresses(it) }
                backoff.reset(); _error.value = null
                _state.value = LinkState.ONLINE
                resendSubscription()
                deviceState?.let { sendRaw("device.state", it) }
            }
            "error" -> {
                val code = b.str("code") ?: "INTERNAL_ERROR"
                val e = LinkError(code, b.str("message") ?: ErrorText.of(code), b.str("hint"))
                when (code) {
                    "DEVICE_REVOKED" -> { fail(LinkState.REVOKED, code, e.message); creds.clear(); return Outcome.TERMINAL }
                    "AUTH_REQUIRED" -> if (httpToken == null) { fail(LinkState.REVOKED, code, e.message); return Outcome.TERMINAL }
                    "VERSION_MISMATCH" -> { fail(LinkState.VERSION_MISMATCH, code, e.message); return Outcome.TERMINAL }
                    else -> {
                        b.str("requestId")?.let { rid -> pendingRequests.remove(rid)?.let { tile -> setRun(tile, TileRun(RunState.FAILED, e.message, code)) } }
                        _events.tryEmit(DeckEvent.Toast(e.message + (e.hint?.let { "\n$it" } ?: "")))
                    }
                }
            }
            "ping" -> sendRaw("pong", jsonOf("t" to b["t"]))
            "pong" -> b.long("echo")?.let { rtt.add((System.nanoTime() - it) / 1e6) }
            "profile.manifest" -> scope.launch(Dispatchers.IO) { syncTo(b) }
            "page.suggest" -> _events.tryEmit(DeckEvent.PageSuggest(b.str("pageId"), b.str("relative"), b.str("source") ?: ""))
            "page.select" -> b.str("pageId")?.let { _events.tryEmit(DeckEvent.PageRestore(it)) }
            "action.accepted" -> b.str("tileId")?.let { setRun(it, TileRun(RunState.RUNNING)) }
            "action.progress" -> {
                val cid = b.str("confirmId")
                if (cid != null) _events.tryEmit(DeckEvent.ConfirmRequest(cid, b.str("message") ?: "계속할까요?"))
                else b.str("tileId")?.let { setRun(it, TileRun(RunState.RUNNING, progress = b)) }
            }
            "action.result" -> {
                val rid = b.str("requestId")
                val tile = b.str("tileId") ?: rid?.let { pendingRequests[it] }
                rid?.let { pendingRequests.remove(it) }
                val st = b.str("status")
                if (tile != null) setRun(tile, when (st) {
                    "SUCCESS" -> TileRun(RunState.SUCCESS, b.str("message"))
                    "UNKNOWN_OUTCOME" -> TileRun(RunState.UNKNOWN, ErrorText.of("UNKNOWN_OUTCOME", b.str("message")), st)
                    else -> TileRun(RunState.FAILED, ErrorText.of(b.str("code"), b.str("message")) + (b.str("hint")?.takeIf { it.isNotBlank() }?.let { "\n$it" } ?: ""), b.str("code"))
                })
                if (b.str("code") == "REVISION_STALE") _events.tryEmit(DeckEvent.Toast(ErrorText.of("REVISION_STALE")))
            }
            "control.state" -> {
                val tile = b.str("tileId"); val v = b.num("value")
                if (tile != null && v != null) controlReadback.value = controlReadback.value + (tile to v)
            }
            "telemetry.catalog" -> telemetry.setCatalog(b)
            "telemetry.snapshot" -> telemetry.applySnapshot(b)
            "telemetry.delta" -> telemetry.applyDelta(b)
            "app.state" -> { appState.value = b; remotePaused = b.bool("remotePaused") == true }
            "media.state" -> mediaState.value = b
            "media.spectrum" -> spectrum.value = if (b.bool("silent") == true) null else (b["bands"] as? JsonArray)?.map { it.jsonPrimitive.content.toFloat() }?.toFloatArray()
            "automation.state" -> automation.value = b
            "ambient.state" -> if (b.str("mode") == "enter") _events.tryEmit(DeckEvent.AmbientEnter)
            "alert" -> _events.tryEmit(DeckEvent.Alert(b.str("message") ?: "", b.str("level") ?: "info", b.str("state")))
        }
        return null
    }

    private fun failPending() {
        for ((rid, tile) in pendingRequests) setRun(tile, TileRun(RunState.UNKNOWN, "연결이 끊겨 결과를 확인하지 못했습니다. 자동으로 다시 실행하지 않습니다.", "UNKNOWN_OUTCOME"))
        pendingRequests.clear()
    }

    private fun sendRaw(type: String, body: JsonObject): Boolean = ws?.send(EnvelopeCodec.encode(type, body, seq.incrementAndGet(), sessionId)) ?: false

    // ───────────── profile sync (spec §16.3) ─────────────

    private val syncLock = kotlinx.coroutines.sync.Mutex()

    private suspend fun syncTo(man: JsonObject) = syncLock.lock().let {
        try { doSync(man) } finally { syncLock.unlock() }
    }

    private suspend fun doSync(man: JsonObject) {
        val profileId = man.str("profileId") ?: return
        val revision = man.long("revision") ?: return
        val hash = man.str("snapshotHash") ?: return
        val meta = profiles.loadMeta()
        if (meta != null && meta.profileId == profileId && meta.revision == revision && meta.snapshotHash == hash && _profile.value != null &&
            _profile.value!!.assetHashes().all { assets.has(it) }) {
            sendRaw("profile.ack", jsonOf("profileId" to profileId, "revision" to revision, "cached" to true))
            return
        }
        val client = http ?: return
        val addr = connectedAddress ?: return
        val port = creds.load()?.port ?: return
        val tok = httpToken ?: return
        val prev = _state.value
        _state.value = LinkState.SYNCING
        try {
            _sync.value = SyncProgress("구성 받는 중", 0, man.long("snapshotBytes") ?: 0)
            val json = client.newCall(Request.Builder().url("https://$addr:$port/v1/profile/$profileId/revision/$revision").header("Authorization", "Bearer $tok").build()).execute().use { r ->
                if (!r.isSuccessful) throw IllegalStateException("SYNC_FAILED")
                r.body!!.bytes()
            }
            if (ProfileCache.sha256(json) != hash) throw IllegalStateException("ASSET_HASH_MISMATCH")
            val incoming = DeckJson.decodeFromString(Profile.serializer(), String(json))
            val list = (man["assets"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()
            val missing = list.filter { a -> a.str("hash")?.let { !assets.has(it) } == true }
            val needBytes = missing.sumOf { it.long("bytes") ?: 0 }
            if (needBytes > 0 && assets.freeBytes() < needBytes + 64L * 1024 * 1024) {
                sendRaw("profile.nack", jsonOf("revision" to revision, "code" to "DISK_FULL", "reason" to "필요 ${needBytes / 1048576}MiB, 여유 ${assets.freeBytes() / 1048576}MiB"))
                _error.value = LinkError("DISK_FULL", ErrorText.of("DISK_FULL"))
                return
            }
            var done = 0L
            for (a in missing) {
                val h = a.str("hash")!!
                var attempt = 0
                while (true) {
                    try {
                        client.newCall(Request.Builder().url("https://$addr:$port/v1/assets/$h").header("Authorization", "Bearer $tok").build()).execute().use { r ->
                            if (!r.isSuccessful) throw IllegalStateException("SYNC_FAILED")
                            val base = done
                            assets.store(h, a.long("bytes"), r.body!!.byteStream()) { n -> _sync.value = SyncProgress("파일 받는 중", base + n, needBytes) }
                        }
                        break
                    } catch (e: Exception) { if (++attempt >= 3) throw e; delay(500L * attempt) }
                }
                done += a.long("bytes") ?: 0
            }
            if (!incoming.assetHashes().all { assets.has(it) }) throw IllegalStateException("SYNC_FAILED")
            val p = profiles.commit(json, hash) // atomic switch
            _profile.value = p
            lastSyncAt = System.currentTimeMillis()
            assets.prune(p.assetHashes())
            sendRaw("profile.ack", jsonOf("profileId" to profileId, "revision" to revision))
            resendSubscription()
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            val code = e.message?.takeIf { it.matches(Regex("[A-Z_]+")) } ?: "SYNC_FAILED"
            log("sync failed: $code ${e.javaClass.simpleName}")
            sendRaw("profile.nack", jsonOf("revision" to revision, "code" to code, "reason" to (e.message ?: e.javaClass.simpleName)))
            _error.value = LinkError(code, ErrorText.of(code))
        } finally {
            _sync.value = null
            if (_state.value == LinkState.SYNCING) _state.value = if (ws != null) (if (prev == LinkState.DEGRADED) prev else LinkState.ONLINE) else LinkState.OFFLINE
        }
    }

    // ───────────── commands ─────────────

    private fun setRun(tileId: String, r: TileRun) { tileRuns.value = tileRuns.value + (tileId to r) }
    fun clearRun(tileId: String) { tileRuns.value = tileRuns.value - tileId }

    /** Sends action.invoke for a PC-authored tile binding. Never queued: offline taps fail immediately. */
    fun invoke(tileId: String, gesture: String, confirmed: Boolean = false): Boolean {
        val p = _profile.value
        if (p == null || !_state.value.canControl || ws == null) { setRun(tileId, TileRun(RunState.FAILED, ErrorText.of("OFFLINE"), "OFFLINE")); return false }
        val rid = UUID.randomUUID().toString()
        pendingRequests[rid] = tileId
        setRun(tileId, TileRun(RunState.PENDING))
        val ok = sendRaw("action.invoke", jsonOf("requestId" to rid, "profileId" to p.profileId, "revision" to p.revision, "tileId" to tileId, "gesture" to gesture, "confirmed" to confirmed))
        if (!ok) { pendingRequests.remove(rid); setRun(tileId, TileRun(RunState.FAILED, ErrorText.of("OFFLINE"), "OFFLINE")); return false }
        scope.launch {
            delay(20_000)
            if (pendingRequests.remove(rid) != null) setRun(tileId, TileRun(RunState.UNKNOWN, "응답이 없어 결과를 확인하지 못했습니다", "UNKNOWN_OUTCOME"))
        }
        return true
    }

    fun cancelRequest(tileId: String) { pendingRequests.entries.firstOrNull { it.value == tileId }?.let { sendRaw("action.cancel", jsonOf("requestId" to it.key)) } }

    /** Continuous control (slider/dial/joystick/touchpad). Monotonic per-tile seq lets the PC drop late input. */
    fun control(tileId: String, phase: String, vararg values: Pair<String, Any?>): Boolean {
        val p = _profile.value ?: return false
        if (!_state.value.canControl) return false
        val s = controlSeq.getOrPut(tileId) { AtomicLong() }.incrementAndGet()
        val type = if (phase == "end") "control.end" else "control.update"
        return sendRaw(type, jsonOf("tileId" to tileId, "revision" to p.revision, "seq" to s, "phase" to phase, *values))
    }

    fun subscribe(ids: Set<String>, spectrumOn: Boolean) {
        if (subscription == (ids to spectrumOn)) return
        subscription = ids to spectrumOn
        resendSubscription()
    }

    private fun resendSubscription() {
        val (ids, sp) = subscription
        if (ws != null && httpToken != null) sendRaw("telemetry.subscribe", jsonOf("sensorIds" to ids.toList(), "spectrum" to sp, "historySamples" to 120))
    }

    fun pageSelected(pageId: String, manual: Boolean) = sendRaw("page.select", jsonOf("pageId" to pageId, "manual" to manual))
    fun setPinned(pinned: Boolean) = sendRaw("page.pin", jsonOf("pinned" to pinned))
    fun answerConfirm(id: String, accept: Boolean) = sendRaw("action.confirm", jsonOf("confirmId" to id, "accept" to accept))
    fun reportAmbient(mode: String) = sendRaw("ambient.state", jsonOf("mode" to mode))
    fun setDeviceState(o: JsonObject) { deviceState = o; if (_state.value.canControl) sendRaw("device.state", o) }

    fun assetUrl(hash: String): String? = assets.file(hash).takeIf { it.exists() }?.absolutePath
    fun thumbRequest(hash: String): Request? {
        val addr = connectedAddress ?: return null; val port = creds.load()?.port ?: return null; val t = httpToken ?: return null
        return Request.Builder().url("https://$addr:$port/v1/media/thumb/$hash").header("Authorization", "Bearer $t").build()
    }
    fun httpClient(): OkHttpClient? = http

    // ───────────── Wake-on-LAN (spec §17.2) ─────────────

    /** Sends the magic packet to the paired NIC only. Delivery ≠ boot: success is shown only after authenticated reconnect. */
    suspend fun wake(): String = withContext(Dispatchers.IO) {
        val w = creds.load()?.wol ?: return@withContext "PC의 Wake-on-LAN 정보가 없습니다. PC가 켜진 상태에서 한 번 연결해 주세요."
        val pkt = Wol.magicPacket(w.mac)
        val targets = listOfNotNull(w.broadcast, "255.255.255.255").distinct()
        DatagramSocket().use { s ->
            s.broadcast = true
            repeat(3) { for (t in targets) for (port in setOf(w.port, 9, 7)) try { s.send(DatagramPacket(pkt, pkt.size, InetAddress.getByName(t), port)) } catch (_: Exception) {} ; delay(150) }
        }
        retryNow()
        "매직 패킷 전송 완료 (${targets.joinToString()}) — 부팅 확인 대기 중"
    }

    /** Waits up to timeout for an authenticated session; true only on real reconnect. */
    suspend fun awaitOnline(timeoutMs: Long): Boolean = withTimeoutOrNull(timeoutMs) {
        while (!_state.value.canControl) { retryNow(); delay(3000) }
        true
    } ?: false
}

/** Per-sensor values + short history. Each sensor has its own flow so tiles recompose independently. */
class TelemetryStore {
    data class Meta(val id: String, val name: String, val unit: String, val group: String, val status: String)
    data class Value(val v: Double?, val status: String, val ts: Long, val text: String?, val history: List<Pair<Long, Double?>>)

    val catalog = MutableStateFlow<Map<String, Meta>>(emptyMap())
    /** UI hook: (sensorId, value, isSnapshotWithHistory). */
    @Volatile var listener: ((String, Value, Boolean) -> Unit)? = null
    private val flows = ConcurrentHashMap<String, MutableStateFlow<Value>>()

    fun flow(id: String): StateFlow<Value> = flows.getOrPut(id) { MutableStateFlow(Value(null, if (catalog.value.isEmpty() || id in catalog.value) "WAITING" else "UNSUPPORTED", 0, null, emptyList())) }

    fun setCatalog(b: JsonObject) {
        catalog.value = (b["sensors"] as? JsonArray)?.mapNotNull { it as? JsonObject }?.associate { s ->
            val id = s.str("id") ?: ""
            id to Meta(id, s.str("name") ?: id, s.str("unit") ?: "", s.str("group") ?: "", s.str("status") ?: "OK")
        } ?: emptyMap()
        for ((id, f) in flows) if (id !in catalog.value && f.value.v == null) f.value = f.value.copy(status = "UNSUPPORTED")
    }

    fun applySnapshot(b: JsonObject) {
        for (s in (b["sensors"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()) {
            val id = s.str("id") ?: continue
            val hist = (s["history"] as? JsonArray)?.mapNotNull { e -> (e as? JsonArray)?.let { a -> a[0].jsonPrimitive.content.toLong() to (a[1] as? JsonPrimitive)?.content?.toDoubleOrNull() } } ?: emptyList()
            val value = Value(s.num("v"), s.str("status") ?: "OK", s.long("ts") ?: 0, s.str("text"), hist.takeLast(900))
            (flows.getOrPut(id) { MutableStateFlow(Value(null, "WAITING", 0, null, emptyList())) }).value = value
            listener?.invoke(id, value, true)
        }
    }

    fun applyDelta(b: JsonObject) {
        for (s in (b["samples"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()) {
            val id = s.str("id") ?: continue
            val v = s.num("v"); val ts = s.long("ts") ?: System.currentTimeMillis()
            val st = s.str("s") ?: "OK"
            listener?.invoke(id, Value(v, st, ts, s.str("t"), emptyList()), false)
            val f = flows[id] ?: continue // no native observer
            val h = f.value.history
            f.value = Value(v, st, ts, s.str("t"), (if (h.size >= 900) h.drop(h.size - 899) else h) + (ts to (if (st == "OK") v else null)))
        }
    }

    fun markDisconnected() { for (f in flows.values) if (f.value.status == "OK") f.value = f.value.copy(status = "DISCONNECTED") }
}
