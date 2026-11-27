package com.tray.controldeck.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import kotlin.random.Random

const val PROTOCOL_VERSION = 1
const val MAX_MESSAGE_BYTES = 64 * 1024

data class Envelope(val type: String, val body: JsonObject, val messageId: String, val seq: Long, val sessionId: String?)

object EnvelopeCodec {
    fun encode(type: String, body: JsonObject, seq: Long, sessionId: String?): String = buildJsonObject {
        put("protocolVersion", PROTOCOL_VERSION)
        put("type", type)
        put("messageId", UUID.randomUUID().toString())
        if (sessionId != null) put("sessionId", sessionId)
        put("seq", seq)
        put("sentAt", Instant.now().toString())
        put("body", body)
    }.toString()

    /** Strict parse; returns null for anything malformed, oversized or of an unsupported version. */
    fun parse(text: String): Envelope? {
        if (text.length > MAX_MESSAGE_BYTES * 4) return null
        return try {
            val o = DeckJson.parseToJsonElement(text).jsonObject
            val v = (o["protocolVersion"] as? JsonPrimitive)?.longOrNull ?: return null
            if (v != PROTOCOL_VERSION.toLong()) return null
            val type = (o["type"] as? JsonPrimitive)?.contentOrNull ?: return null
            Envelope(type, (o["body"] as? JsonObject) ?: JsonObject(emptyMap()), o.str("messageId") ?: "", (o["seq"] as? JsonPrimitive)?.longOrNull ?: 0, o.str("sessionId"))
        } catch (_: Exception) { null }
    }
}

fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
fun JsonObject.num(k: String): Double? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.doubleOrNull
fun JsonObject.long(k: String): Long? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.let { it.longOrNull ?: it.doubleOrNull?.toLong() }
fun JsonObject.bool(k: String): Boolean? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.booleanOrNull
fun JsonObject.obj(k: String): JsonObject? = this[k] as? JsonObject
fun JsonElement?.asObj(): JsonObject? = this as? JsonObject

/** Korean user text for error codes (mirrors ErrorCodes.cs; server also sends message/hint). */
object ErrorText {
    private val map = mapOf(
        "AUTH_REQUIRED" to "인증이 필요합니다. 다시 페어링해 주세요.",
        "PAIRING_EXPIRED" to "QR 코드가 만료되었습니다. PC에서 새 QR을 만들어 주세요.",
        "PAIRING_REUSED" to "이미 사용된 QR 코드입니다. 새 QR을 만들어 주세요.",
        "PAIRING_INVALID" to "올바르지 않은 페어링 정보입니다.",
        "PAIRING_DENIED" to "PC에서 연결을 거절했습니다.",
        "DEVICE_REVOKED" to "PC에서 이 기기의 연결이 해제되었습니다. 다시 페어링해 주세요.",
        "HOST_KEY_CHANGED" to "PC 보안 키가 저장된 값과 다릅니다. 의도한 변경이 아니면 연결하지 마세요.",
        "NETWORK_UNREACHABLE" to "PC에 연결할 수 없습니다. 같은 Wi-Fi/LAN, PC 엔진 실행, 방화벽(개인 네트워크)을 확인해 주세요.",
        "DISCOVERY_BLOCKED" to "네트워크에서 PC를 찾지 못했습니다. AP 격리/게스트 Wi-Fi 여부를 확인해 주세요.",
        "VERSION_MISMATCH" to "PC와 태블릿 앱 버전이 호환되지 않습니다. 두 프로그램을 업데이트해 주세요.",
        "REVISION_STALE" to "PC에서 조작대가 변경되었습니다. 최신 화면을 동기화한 뒤 다시 눌러 주세요.",
        "RATE_LIMITED" to "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
        "SESSION_LOCKED" to "PC가 잠겨 있어 입력 명령을 실행할 수 없습니다.",
        "ASSET_HASH_MISMATCH" to "전송된 파일이 손상되었습니다.",
        "DISK_FULL" to "태블릿 저장 공간이 부족합니다.",
        "SYNC_FAILED" to "동기화에 실패했습니다. 이전 조작대를 유지합니다.",
        "MEDIA_DECODER_UNSUPPORTED" to "이 기기에서 재생할 수 없는 영상 형식입니다.",
        "WOL_UNCONFIRMED" to "PC 켜짐을 확인하지 못했습니다. BIOS/NIC Wake-on-LAN 설정을 확인해 주세요.",
        "REMOTE_PAUSED" to "PC에서 원격 조작이 일시 중지되었습니다.",
        "CONFIRMATION_REQUIRED" to "확인이 필요한 동작입니다.",
        "OFFLINE" to "PC와 연결되어 있지 않아 실행하지 않았습니다.",
    )
    fun of(code: String?, fallback: String? = null): String = fallback?.takeIf { it.isNotBlank() } ?: map[code] ?: (code ?: "알 수 없는 오류")
}

/** Spec §04.3 reconnect schedule 0.5/1/2/4/8/15/30 s with ±20% jitter. */
class Backoff(private val random: Random = Random.Default) {
    private val steps = longArrayOf(500, 1000, 2000, 4000, 8000, 15000, 30000)
    var attempt = 0; private set
    fun next(): Long { val base = steps[attempt.coerceAtMost(steps.size - 1)]; attempt++; return (base * (0.8 + random.nextDouble() * 0.4)).toLong() }
    fun reset() { attempt = 0 }
}

class RttStats(private val cap: Int = 60) {
    private val q = ArrayDeque<Double>()
    var last: Double? = null; private set
    @Synchronized fun add(ms: Double) { last = ms; q.addLast(ms); while (q.size > cap) q.removeFirst() }
    @Synchronized fun median(): Double? = q.sorted().let { if (it.isEmpty()) null else it[it.size / 2] }
    @Synchronized fun p95(): Double? = q.sorted().let { if (it.isEmpty()) null else it[(kotlin.math.ceil(it.size * 0.95).toInt() - 1).coerceIn(0, it.size - 1)] }
    @Synchronized fun count() = q.size
}

object Wol {
    /** Standard magic packet: 6 × 0xFF followed by the MAC 16 times. */
    fun magicPacket(mac: String): ByteArray {
        val hex = mac.replace(Regex("[^0-9A-Fa-f]"), "")
        require(hex.length == 12) { "MAC 주소 형식 오류" }
        val m = ByteArray(6) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        return ByteArray(6) { 0xFF.toByte() } + ByteArray(96) { m[it % 6] }
    }
}

object Crockford {
    private const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    fun normalize(s: String) = s.uppercase().replace('O', '0').replace('I', '1').replace('L', '1').filter { it in ALPHABET }
    /** Same as ShortCodeGen.Fingerprint (C#): first 26 base32 chars of SHA-256(SPKI). */
    fun fingerprintFromPin(pinB64: String): String = fingerprint(java.util.Base64.getDecoder().decode(pinB64))
    fun fingerprint(bytes: ByteArray): String {
        val sb = StringBuilder(); var buf = 0; var bits = 0
        for (b in bytes) { buf = (buf shl 8) or (b.toInt() and 0xFF); bits += 8; while (bits >= 5 && sb.length < 26) { sb.append(ALPHABET[(buf shr (bits - 5)) and 31]); bits -= 5 }; buf = buf and 0xFFFF }
        return sb.toString()
    }
}

fun sha256Hex(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

fun jsonOf(vararg pairs: Pair<String, Any?>): JsonObject = buildJsonObject {
    for ((k, v) in pairs) when (v) {
        null -> {}
        is String -> put(k, v)
        is Number -> put(k, v)
        is Boolean -> put(k, v)
        is JsonElement -> put(k, v)
        is Collection<*> -> put(k, kotlinx.serialization.json.JsonArray(v.map { e -> when (e) { is String -> JsonPrimitive(e); is Number -> JsonPrimitive(e); is JsonElement -> e; else -> JsonPrimitive(e.toString()) } }))
        else -> put(k, v.toString())
    }
}
