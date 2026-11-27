package dev.tray.aiworkstation.data.api

import dev.tray.aiworkstation.data.auth.SessionManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.UUID

/** Server error in the standard envelope (code is stable and safe to show). */
class ApiException(val status: Int, val code: String, message: String, val retryable: Boolean = false, val details: JsonObject? = null, val retryAfterSeconds: Long? = null) : Exception(message)

data class Envelope(val data: JsonElement, val meta: JsonObject)
data class Page<T>(val items: List<T>, val nextCursor: String?, val meta: JsonObject)

object EnvelopeParser {
    /** Parses `{request_id,data,meta}` or throws ApiException for `{request_id,error}`. Pure → unit-testable. */
    fun parse(status: Int, text: String, retryAfter: String? = null): Envelope {
        val root: JsonObject = try {
            AiwJson.parseToJsonElement(text).jsonObject
        } catch (e: Exception) {
            throw ApiException(status, if (status >= 500) "INTERNAL" else "BAD_RESPONSE", "서버 응답을 해석할 수 없습니다 (HTTP $status)", retryable = status >= 500)
        }
        val err = root["error"]
        if (err != null && err !is JsonNull) {
            val o = err.jsonObject
            throw ApiException(
                status = status,
                code = o["code"]?.jsonPrimitive?.contentOrNull ?: "UNKNOWN",
                message = o["message"]?.jsonPrimitive?.contentOrNull ?: "오류",
                retryable = o["retryable"]?.jsonPrimitive?.booleanOrNull ?: false,
                details = o["details"] as? JsonObject,
                retryAfterSeconds = retryAfter?.toLongOrNull(),
            )
        }
        if (status >= 400) throw ApiException(status, "HTTP_$status", "HTTP $status")
        return Envelope(root["data"] ?: JsonNull, (root["meta"] as? JsonObject) ?: JsonObject(emptyMap()))
    }

    fun <T> decode(env: Envelope, serializer: KSerializer<T>): T = AiwJson.decodeFromJsonElement(serializer, env.data)
    fun <T> page(env: Envelope, serializer: KSerializer<T>): Page<T> =
        Page(AiwJson.decodeFromJsonElement(ListSerializer(serializer), env.data), env.meta["next_cursor"]?.jsonPrimitive?.contentOrNull, env.meta)
}

/**
 * Thin REST client for /v1. Tokens come from [SessionManager]; an expired access token
 * is refreshed once (rotation) and the request retried. Mutations carry an Idempotency-Key
 * so a retried network call cannot create duplicates. Secrets are never logged.
 */
class ApiClient(
    private val http: OkHttpClient,
    private val baseUrl: () -> String?,
    private val session: SessionManager,
) {
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    fun url(path: String, query: Map<String, String?> = emptyMap()): HttpUrl {
        val base = baseUrl()?.trimEnd('/') ?: throw ApiException(0, "NOT_CONFIGURED", "서버 주소가 설정되지 않았습니다")
        val b = (base + path).toHttpUrlOrNull()?.newBuilder() ?: throw ApiException(0, "NOT_CONFIGURED", "잘못된 서버 주소")
        query.forEach { (k, v) -> if (v != null) b.addQueryParameter(k, v) }
        return b.build()
    }

    suspend fun call(method: String, path: String, body: JsonElement? = null, query: Map<String, String?> = emptyMap(), auth: Boolean = true, idempotent: Boolean = true, headers: Map<String, String> = emptyMap()): Envelope =
        withContext(Dispatchers.IO) {
            val idemKey = if (method != "GET" && idempotent) "and-" + UUID.randomUUID().toString() else null
            var attempt = 0
            while (true) {
                attempt++
                val token = if (auth) session.accessToken() ?: throw ApiException(401, "UNAUTHENTICATED", "로그인이 필요합니다") else null
                val rb = Request.Builder().url(url(path, query))
                if (token != null) rb.header("Authorization", "Bearer $token")
                if (idemKey != null) rb.header("Idempotency-Key", idemKey)
                headers.forEach { (k, v) -> rb.header(k, v) }
                val payload = when {
                    body != null -> AiwJson.encodeToString(JsonElement.serializer(), body).toRequestBody(jsonType)
                    method == "GET" || method == "DELETE" -> null
                    else -> "{}".toRequestBody(jsonType)
                }
                rb.method(method, payload)
                val result = try {
                    http.newCall(rb.build()).execute().use { res -> Triple(res.code, res.body?.string() ?: "", res.header("Retry-After")) }
                } catch (e: IOException) {
                    throw ApiException(0, "NETWORK", "네트워크에 연결할 수 없습니다", retryable = true)
                }
                try {
                    return@withContext EnvelopeParser.parse(result.first, result.second, result.third)
                } catch (e: ApiException) {
                    if (auth && attempt == 1 && e.status == 401 && e.code == "TOKEN_EXPIRED" && session.refresh(this@ApiClient)) continue
                    throw e
                }
            }
            @Suppress("UNREACHABLE_CODE") throw IllegalStateException()
        }

    suspend fun <T> get(path: String, s: KSerializer<T>, query: Map<String, String?> = emptyMap()): T = EnvelopeParser.decode(call("GET", path, query = query), s)
    suspend fun <T> list(path: String, s: KSerializer<T>, query: Map<String, String?> = emptyMap()): List<T> = EnvelopeParser.decode(call("GET", path, query = query), ListSerializer(s))
    suspend fun <T> page(path: String, s: KSerializer<T>, query: Map<String, String?> = emptyMap()): Page<T> = EnvelopeParser.page(call("GET", path, query = query), s)
    suspend fun <T> post(path: String, body: JsonElement?, s: KSerializer<T>, auth: Boolean = true, idempotent: Boolean = true): T = EnvelopeParser.decode(call("POST", path, body, auth = auth, idempotent = idempotent), s)

    /** Raw download (single-use ticket URL) — returns bytes + server-declared SHA-256. */
    suspend fun download(relativeUrl: String): Pair<ByteArray, String?> = withContext(Dispatchers.IO) {
        val req = Request.Builder().url(url(relativeUrl)).get().build()
        try {
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) EnvelopeParser.parse(res.code, res.body?.string() ?: "")
                (res.body?.bytes() ?: ByteArray(0)) to res.header("X-Content-SHA256")
            }
        } catch (e: IOException) {
            throw ApiException(0, "NETWORK", "다운로드 중 네트워크 오류", retryable = true)
        }
    }

    fun wsUrl(ticket: String): String {
        val u = url("/v1/realtime", mapOf("ticket" to ticket)).toString()
        return if (u.startsWith("https://")) "wss://" + u.removePrefix("https://") else "ws://" + u.removePrefix("http://")
    }
}
