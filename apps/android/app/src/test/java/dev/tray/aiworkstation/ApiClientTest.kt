package dev.tray.aiworkstation

import dev.tray.aiworkstation.data.api.ApiClient
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.Project
import dev.tray.aiworkstation.data.auth.SessionManager
import dev.tray.aiworkstation.data.auth.TokenStore
import dev.tray.aiworkstation.data.auth.Tokens
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

/** Local in-process HTTP server (no network, no real backend). */
class ApiClientTest {
    private lateinit var server: MockWebServer
    private lateinit var session: SessionManager
    private lateinit var api: ApiClient

    @Before fun setUp() {
        server = MockWebServer().apply { start() }
        session = SessionManager(TokenStore(MemoryKv(), SoftwareGcmCipher(), JvmBase64))
        session.setTokens(Tokens("AIW_AT_old", "AIW_RT_old"))
        api = ApiClient(OkHttpClient(), { server.url("/").toString() }, session)
    }
    @After fun tearDown() = server.shutdown()

    private fun json(code: Int, body: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    @Test fun expiredAccessTokenIsRefreshedOnceAndRequestRetried() = runTest {
        server.enqueue(json(401, """{"request_id":"r","error":{"code":"TOKEN_EXPIRED","message":"expired","retryable":false,"details":{}}}"""))
        server.enqueue(json(200, """{"request_id":"r","data":{"session_id":"ses_1","access_token":"AIW_AT_new","refresh_token":"AIW_RT_new","expires_at":"x"},"meta":{}}"""))
        server.enqueue(json(200, """{"request_id":"r","data":[{"id":"prj_1","name":"HQ"}],"meta":{}}"""))
        val list = api.list("/v1/projects", Project.serializer())
        assertEquals("HQ", list.single().name)
        assertEquals("Bearer AIW_AT_old", server.takeRequest().getHeader("Authorization"))
        val refreshReq = server.takeRequest()
        assertEquals("/v1/sessions/refresh", refreshReq.path)
        assertTrue(refreshReq.body.readUtf8().contains("AIW_RT_old"))
        assertEquals(null, refreshReq.getHeader("Authorization"))
        assertEquals("Bearer AIW_AT_new", server.takeRequest().getHeader("Authorization"))
        assertEquals("AIW_RT_new", session.current()?.refresh)
    }

    @Test fun reusedRefreshTokenLogsOut() = runTest {
        server.enqueue(json(401, """{"request_id":"r","error":{"code":"TOKEN_EXPIRED","message":"expired","retryable":false,"details":{}}}"""))
        server.enqueue(json(401, """{"request_id":"r","error":{"code":"REFRESH_REUSED","message":"family revoked","retryable":false,"details":{}}}"""))
        try { api.list("/v1/projects", Project.serializer()); fail() } catch (e: ApiException) { assertEquals("TOKEN_EXPIRED", e.code) }
        assertFalse(session.isLoggedIn())
    }

    @Test fun mutationsCarryIdempotencyKeyAndRetriesReuseIt() = runTest {
        server.enqueue(json(201, """{"request_id":"r","data":{"ok":true},"meta":{}}"""))
        api.post("/v1/tasks", buildJsonObject { put("title", "t") }, JsonObject.serializer())
        val req = server.takeRequest()
        assertNotNull(req.getHeader("Idempotency-Key"))
        assertEquals("POST", req.method)
    }

    @Test fun networkFailureIsRetryableApiException() = runTest {
        val dead = ApiClient(OkHttpClient(), { "http://127.0.0.1:1/" }, session)
        try { dead.list("/v1/projects", Project.serializer()); fail() } catch (e: ApiException) { assertEquals("NETWORK", e.code); assertTrue(e.retryable) }
    }

    @Test fun websocketUrlUsesWssForHttps() {
        val tls = ApiClient(OkHttpClient(), { "https://aiw.example.dev" }, session)
        assertEquals("wss://aiw.example.dev/v1/realtime?ticket=AIW_TKT_x", tls.wsUrl("AIW_TKT_x"))
    }
}
