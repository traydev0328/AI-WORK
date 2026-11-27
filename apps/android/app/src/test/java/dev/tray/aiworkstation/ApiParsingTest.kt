package dev.tray.aiworkstation

import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.EnvelopeParser
import dev.tray.aiworkstation.data.api.Message
import dev.tray.aiworkstation.data.api.Project
import dev.tray.aiworkstation.data.api.Task
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ApiParsingTest {
    @Test fun parsesSuccessEnvelopeAndToleratesUnknownFields() {
        val env = EnvelopeParser.parse(200, """{"request_id":"req_1","data":{"id":"prj_x","name":"AI HQ","objective":"o","status":"ACTIVE","future_field":42,"members":[{"principal_id":"agt_1","role":"developer","online":true}]},"meta":{"server_time":"2026-11-27T00:00:00Z"}}""")
        val p = EnvelopeParser.decode(env, Project.serializer())
        assertEquals("AI HQ", p.name)
        assertEquals(1, p.members.size)
        assertTrue(p.members[0].online)
    }

    @Test fun errorEnvelopeBecomesTypedException() {
        try {
            EnvelopeParser.parse(409, """{"request_id":"req_2","error":{"code":"LEASE_EXPIRED","message":"작업 점유권이 만료되었습니다.","retryable":false,"details":{"current_fence":3}}}""")
            fail("expected exception")
        } catch (e: ApiException) {
            assertEquals(409, e.status); assertEquals("LEASE_EXPIRED", e.code); assertFalse(e.retryable)
            assertEquals("3", e.details?.get("current_fence").toString())
        }
    }

    @Test fun rateLimitCarriesRetryAfter() {
        try { EnvelopeParser.parse(429, """{"request_id":"r","error":{"code":"RATE_LIMITED","message":"slow","retryable":true,"details":{}}}""", "7"); fail() }
        catch (e: ApiException) { assertTrue(e.retryable); assertEquals(7L, e.retryAfterSeconds) }
    }

    @Test fun nonJsonServerErrorIsReportedNotCrashing() {
        try { EnvelopeParser.parse(502, "<html>bad gateway</html>"); fail() } catch (e: ApiException) { assertEquals("INTERNAL", e.code); assertTrue(e.retryable) }
    }

    @Test fun pageReadsNextCursorAndNullFields() {
        val env = EnvelopeParser.parse(200, """{"request_id":"r","data":[{"id":"msg_1","room_id":"room_1","seq":5,"author":{"kind":"agent","id":"agt_1","display_name":"Claude"},"body":null,"state":"DELETED","created_at":"2026-11-27T00:00:00Z","edited_at":null}],"meta":{"server_time":"t","next_cursor":"abc","head_seq":9}}""")
        val page = EnvelopeParser.page(env, Message.serializer())
        assertEquals("abc", page.nextCursor)
        assertNull(page.items[0].body)
        assertEquals("DELETED", page.items[0].state)
        assertEquals(5L, page.items[0].seq)
    }

    @Test fun taskProgressIsVerifiedCriteriaBased() {
        val env = EnvelopeParser.parse(200, """{"request_id":"r","data":{"id":"tsk_1","title":"t","state":"VERIFIED","priority":"P1","acceptance_criteria":["a","b"],"progress":{"verified_criteria":2,"total_criteria":2,"ratio":1,"basis":"verified_acceptance_criteria"},"lease":null,"updated_at":"x","attempts":1,"max_attempts":3},"meta":{}}""")
        val t = EnvelopeParser.decode(env, Task.serializer())
        assertEquals(2, t.progress.verified_criteria)
        assertNull(t.lease)
    }
}
