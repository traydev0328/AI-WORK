package dev.tray.aiworkstation

import dev.tray.aiworkstation.data.realtime.Backoff
import dev.tray.aiworkstation.data.realtime.EventDeduper
import dev.tray.aiworkstation.data.realtime.RealtimeProtocol
import dev.tray.aiworkstation.data.realtime.RtSignal
import dev.tray.aiworkstation.data.realtime.RtState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class RealtimeProtocolTest {
    private fun ev(id: String, seq: Long) = """{"type":"event","event":{"protocol_version":1,"event_id":"$id","stream_id":"prj_x","sequence":$seq,"type":"message.created","occurred_at":"t","actor":{"kind":"agent","id":"agt_1","display_name":"Claude"},"payload":{"room_id":"room_1"}}}"""

    @Test fun welcomeTriggersSubscribeWithoutCursorThenWithCursorAfterEvents() {
        val p = RealtimeProtocol("prj_x")
        val first = p.onFrame("""{"type":"welcome","protocol_version":1}""")
        assertEquals(1, first.send.size)
        assertFalse(first.send[0].contains("last_sequence"))
        p.onFrame(ev("evt_a", 41))
        val again = p.onFrame("""{"type":"welcome"}""")
        assertTrue(again.send[0].contains("\"last_sequence\":41"))
    }

    @Test fun duplicateEventsAfterReplayAreDropped() {
        val p = RealtimeProtocol("prj_x")
        assertEquals(1, p.onFrame(ev("evt_a", 1)).signals.size)
        assertEquals(1, p.onFrame(ev("evt_b", 2)).signals.size)
        assertEquals(0, p.onFrame(ev("evt_a", 1)).signals.size) // replayed duplicate
        assertEquals(2L, p.lastSequence)
    }

    @Test fun eventsAreAcked() {
        val out = RealtimeProtocol("prj_x").onFrame(ev("evt_c", 7))
        assertTrue(out.send.single().contains("\"type\":\"ack\""))
        assertTrue(out.send.single().contains("\"sequence\":7"))
    }

    @Test fun resyncMovesCursorToHeadAndResubscribes() {
        val p = RealtimeProtocol("prj_x")
        val out = p.onFrame("""{"type":"resync_required","stream":"prj_x","reason":"cursor older than retention window","head_sequence":900}""")
        assertTrue(out.signals.single() is RtSignal.Resync)
        assertEquals(RtState.RESYNCING, out.state)
        assertEquals(900L, p.lastSequence)
        assertTrue(out.send.single().contains("\"last_sequence\":900"))
    }

    @Test fun permissionRevokedStopsTheClient() {
        val out = RealtimeProtocol("prj_x").onFrame("""{"type":"permission_revoked","reason":"agent REVOKED"}""")
        assertEquals(RtState.REVOKED, out.state)
        assertEquals("agent REVOKED", (out.signals.single() as RtSignal.Revoked).reason)
    }

    @Test fun malformedFramesAreIgnored() {
        val p = RealtimeProtocol("prj_x")
        assertTrue(p.onFrame("not json").signals.isEmpty())
        assertTrue(p.onFrame("""{"type":"event"}""").signals.isEmpty())
        assertTrue(p.onFrame("""{"type":"event","event":{"sequence":3}}""").signals.isEmpty())
    }

    @Test fun deduperIsBounded() {
        val d = EventDeduper(capacity = 3)
        listOf("a", "b", "c", "d").forEach { assertTrue(d.accept(it)) }
        assertEquals(3, d.size())
        assertTrue(d.accept("a")) // evicted oldest → accepted again (bounded memory)
        assertFalse(d.accept("d"))
    }

    @Test fun backoffIsExponentialJitteredAndCapped() {
        val b = Backoff(1000, 30_000, Random(1))
        repeat(20) { attempt ->
            val v = b.delayFor(attempt)
            val cap = minOf(30_000L, 1000L shl minOf(attempt, 16))
            assertTrue("attempt $attempt → $v", v in (cap / 2)..cap)
        }
        assertTrue(b.delayFor(100) <= 30_000)
    }
}
