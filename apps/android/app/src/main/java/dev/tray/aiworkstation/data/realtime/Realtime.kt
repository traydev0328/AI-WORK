package dev.tray.aiworkstation.data.realtime

import dev.tray.aiworkstation.data.api.AiwJson
import dev.tray.aiworkstation.data.api.ApiClient
import dev.tray.aiworkstation.data.api.Ticket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import kotlin.random.Random

/** Bounded LRU set of seen event ids — duplicates after reconnect/replay are dropped. */
class EventDeduper(private val capacity: Int = 4000) {
    private val seen = object : LinkedHashMap<String, Unit>(capacity, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Unit>?): Boolean = size > capacity
    }
    @Synchronized fun accept(eventId: String): Boolean {
        if (seen.containsKey(eventId)) return false
        seen[eventId] = Unit
        return true
    }
    @Synchronized fun size(): Int = seen.size
}

/** Exponential backoff with full jitter, capped. */
class Backoff(private val baseMs: Long = 1_000, private val maxMs: Long = 30_000, private val random: Random = Random.Default) {
    fun delayFor(attempt: Int): Long {
        val exp = (baseMs shl attempt.coerceIn(0, 16)).coerceAtMost(maxMs)
        return (exp / 2) + random.nextLong(0, exp / 2 + 1)
    }
}

data class RtEvent(val eventId: String, val sequence: Long, val type: String, val payload: JsonObject, val actorName: String?)

sealed interface RtSignal {
    data class Event(val event: RtEvent) : RtSignal
    data class Resync(val reason: String, val head: Long) : RtSignal
    data class Revoked(val reason: String) : RtSignal
    data class Presence(val actorId: String, val actorName: String?, val state: String) : RtSignal
}

enum class RtState { DISCONNECTED, CONNECTING, CONNECTED, RESYNCING, REVOKED }

/**
 * Pure protocol state machine (unit-tested): tracks last sequence, dedups events,
 * and converts server frames into signals + outgoing frames.
 */
class RealtimeProtocol(private val stream: String, private val deduper: EventDeduper = EventDeduper()) {
    var lastSequence: Long = 0
        private set

    data class Outcome(val signals: List<RtSignal> = emptyList(), val send: List<String> = emptyList(), val state: RtState? = null)

    fun subscribeFrame(): String = AiwJson.encodeToString(JsonObject.serializer(), buildJsonObject {
        put("type", "subscribe"); put("stream", stream); if (lastSequence > 0) put("last_sequence", lastSequence)
    })
    fun heartbeatFrame(): String = """{"type":"heartbeat"}"""

    fun onFrame(text: String): Outcome {
        val o = try { AiwJson.parseToJsonElement(text).jsonObject } catch (e: Exception) { return Outcome() }
        return when (o["type"]?.jsonPrimitive?.contentOrNull) {
            "welcome" -> Outcome(send = listOf(subscribeFrame()))
            "subscribed" -> Outcome(state = RtState.CONNECTED)
            "event" -> {
                val ev = o["event"]?.jsonObject ?: return Outcome()
                val id = ev["event_id"]?.jsonPrimitive?.contentOrNull ?: return Outcome()
                val seq = ev["sequence"]?.jsonPrimitive?.longOrNull ?: 0
                if (!deduper.accept(id)) return Outcome()
                if (seq > lastSequence) lastSequence = seq
                val actor = ev["actor"] as? JsonObject
                val rt = RtEvent(id, seq, ev["type"]?.jsonPrimitive?.contentOrNull ?: "", (ev["payload"] as? JsonObject) ?: JsonObject(emptyMap()), actor?.get("display_name")?.jsonPrimitive?.contentOrNull)
                Outcome(signals = listOf(RtSignal.Event(rt)), send = listOf("""{"type":"ack","stream":"$stream","sequence":$seq}"""))
            }
            "resync_required" -> {
                val head = o["head_sequence"]?.jsonPrimitive?.longOrNull ?: 0
                lastSequence = head // caller refetches snapshots, then continues from head
                Outcome(signals = listOf(RtSignal.Resync(o["reason"]?.jsonPrimitive?.contentOrNull ?: "", head)), send = listOf(subscribeFrame()), state = RtState.RESYNCING)
            }
            "permission_revoked" -> Outcome(signals = listOf(RtSignal.Revoked(o["reason"]?.jsonPrimitive?.contentOrNull ?: "")), state = RtState.REVOKED)
            "presence" -> {
                val a = o["actor"] as? JsonObject
                Outcome(signals = listOf(RtSignal.Presence(a?.get("id")?.jsonPrimitive?.contentOrNull ?: "", a?.get("display_name")?.jsonPrimitive?.contentOrNull, o["state"]?.jsonPrimitive?.contentOrNull ?: "")))
            }
            else -> Outcome()
        }
    }
}

/** WebSocket client: one-time ticket → wss, subscribe with last_sequence, heartbeat, backoff reconnect. */
class RealtimeClient(private val api: ApiClient, private val http: OkHttpClient, private val scope: CoroutineScope, private val backoff: Backoff = Backoff()) {
    private val _signals = MutableSharedFlow<RtSignal>(extraBufferCapacity = 256)
    val signals: SharedFlow<RtSignal> = _signals
    private val _state = MutableStateFlow(RtState.DISCONNECTED)
    val state: StateFlow<RtState> = _state
    private var loop: Job? = null
    private var socket: WebSocket? = null
    private var protocol: RealtimeProtocol? = null

    fun connect(stream: String) {
        disconnect()
        _state.value = RtState.DISCONNECTED
        val proto = RealtimeProtocol(stream).also { protocol = it }
        loop = scope.launch {
            var attempt = 0
            while (isActive && _state.value != RtState.REVOKED) {
                _state.value = RtState.CONNECTING
                val closed = kotlinx.coroutines.CompletableDeferred<Unit>()
                try {
                    val t = api.post("/v1/realtime/tickets", buildJsonObject { put("stream", stream) }, Ticket.serializer(), idempotent = false)
                    socket = http.newWebSocket(Request.Builder().url(api.wsUrl(t.ticket)).build(), object : WebSocketListener() {
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val out = proto.onFrame(text)
                            out.send.forEach { webSocket.send(it) }
                            out.state?.let { _state.value = it; if (it == RtState.CONNECTED) attempt = 0 }
                            out.signals.forEach { _signals.tryEmit(it) }
                        }
                        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { closed.complete(Unit) }
                        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { closed.complete(Unit) }
                    })
                    val hb = launch { while (isActive) { delay(25_000); socket?.send(proto.heartbeatFrame()) } }
                    closed.await()
                    hb.cancel()
                } catch (e: Exception) {
                    // ticket failure (offline / unauthorised) → retry with backoff
                }
                if (_state.value == RtState.REVOKED) break
                _state.value = RtState.DISCONNECTED
                delay(backoff.delayFor(attempt++))
            }
        }
    }

    fun disconnect() {
        loop?.cancel(); loop = null
        socket?.close(1000, "bye"); socket = null
        if (_state.value != RtState.REVOKED) _state.value = RtState.DISCONNECTED
    }
    fun lastSequence(): Long = protocol?.lastSequence ?: 0
}
