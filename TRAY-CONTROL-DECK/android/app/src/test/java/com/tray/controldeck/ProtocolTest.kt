package com.tray.controldeck

import com.tray.controldeck.data.AssetCache
import com.tray.controldeck.data.ProfileCache
import com.tray.controldeck.data.assetHashes
import com.tray.controldeck.protocol.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files

/** Shared fixtures live in /protocol/fixtures and are also parsed by the .NET tests (schema parity). */
class ProtocolTest {
    private val fixtures = File("../../protocol/fixtures")

    /** Revisions now embed v2 theme definitions (fx, tile, …); the native model must accept them. */
    @Test fun builtinThemesV2ParseInProfile() {
        val themes = File("../../themes/builtin").listFiles { f -> f.extension == "json" }!!.sortedBy { it.name }.map { it.readText() }
        assertTrue(themes.size >= 36)
        val json = File(fixtures, "default-profile.json").readText().replaceFirst("\"themes\": []", "\"themes\": [" + themes.joinToString(",") + "]")
        val p = DeckJson.decodeFromString(Profile.serializer(), json)
        assertEquals(themes.size, p.themes.size)
    }

    @Test fun defaultProfileFixtureParses() {
        val p = DeckJson.decodeFromString(Profile.serializer(), File(fixtures, "default-profile.json").readText())
        assertEquals(listOf("MAIN", "SYSTEM", "MEDIA", "DEV", "GAMING", "POWER"), p.sortedPages.map { it.name })
        // built-in themes are bundled with the app; the profile only references them by id
        assertEquals(listOf("midnight-glass", "futuristic", "neon-city", "digital-rain", "gamer-pro", "storm-breaker"), p.sortedPages.map { it.themeId })
        val vol = p.pages[0].tiles.first { it.tileId == "t-volume" }
        assertEquals("slider", vol.kind); assertEquals("audio.master", vol.control!!.target)
        assertTrue(p.action("pc-shutdown")!!.needsConfirm)
        assertTrue(p.action("go-home")!!.tabletLocal)
    }

    @Test fun envelopesRoundTrip() {
        for (f in fixtures.listFiles()!!.filter { it.name.endsWith(".envelope.json") }) assertNotNull(f.name, EnvelopeCodec.parse(f.readText()))
        val enc = EnvelopeCodec.encode("ping", jsonOf("t" to 5L), 3, "s1")
        val e = EnvelopeCodec.parse(enc)!!
        assertEquals("ping", e.type); assertEquals(5L, e.body.long("t")); assertEquals(3L, e.seq)
        assertNull(EnvelopeCodec.parse("""{"protocolVersion":2,"type":"x","messageId":"m"}"""))
        assertNull(EnvelopeCodec.parse("not json"))
    }

    @Test fun qrPayloadParsesAndRejectsGarbage() {
        val q = QrPayload.parse(File(fixtures, "qr-payload.json").readText())!!
        assertEquals(43728, q.port); assertEquals(listOf("192.168.1.10"), q.addresses)
        assertNull(QrPayload.parse("""{"v":1,"hostId":"x","spkiSha256":"short","pairingId":"p","nonce":"n","expiresAt":"z"}"""))
        assertNull(QrPayload.parse("https://example.com"))
    }

    @Test fun fingerprintMatchesDotNet() = assertEquals("WERC8GMRZGE196QVYK49JVXS4G", Crockford.fingerprintFromPin("47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="))

    @Test fun wolMagicPacket() {
        val p = Wol.magicPacket("D8:BB:C1:12:34:56")
        assertEquals(102, p.size)
        assertTrue(p.take(6).all { it == 0xFF.toByte() })
        assertEquals(0xD8.toByte(), p[6]); assertEquals(0x56.toByte(), p[101])
    }

    @Test fun backoffScheduleWithJitter() {
        val b = Backoff(kotlin.random.Random(1))
        val v = List(9) { b.next() }
        val base = listOf(500L, 1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000)
        v.zip(base).forEach { (x, y) -> assertTrue("$x vs $y", x >= y * 0.8 - 1 && x <= y * 1.2 + 1) }
        b.reset(); assertTrue(b.next() <= 600)
    }

    @Test fun rttStats() {
        val r = RttStats(); listOf(10.0, 12.0, 11.0, 200.0, 9.0).forEach(r::add)
        assertEquals(11.0, r.median()!!, 0.01); assertEquals(200.0, r.p95()!!, 0.01)
    }

    @Test fun profileCacheRejectsBadHashKeepsPrevious() {
        val dir = Files.createTempDirectory("pc").toFile()
        val c = ProfileCache(dir)
        val good = File(fixtures, "default-profile.json").readBytes()
        c.commit(good, ProfileCache.sha256(good))
        val rev = c.load()!!.revision
        val tampered = String(good).replace("\"MAIN\"", "\"EVIL\"").toByteArray()
        assertThrows(IllegalArgumentException::class.java) { c.commit(tampered, ProfileCache.sha256(good)) }
        assertEquals("MAIN", c.load()!!.sortedPages[0].name)
        assertEquals(rev, c.loadMeta()!!.revision)
    }

    @Test fun assetCacheVerifiesHash() {
        val d = Files.createTempDirectory("ac").toFile()
        val a = AssetCache(File(d, "a"), File(d, "t"))
        val data = "hello asset".toByteArray(); val h = sha256Hex(data)
        a.store(h, data.size.toLong(), data.inputStream()) {}
        assertTrue(a.has(h))
        val bad = "0".repeat(64)
        assertThrows(IllegalStateException::class.java) { a.store(bad, null, data.inputStream()) {} }
        assertFalse(a.has(bad))
        assertThrows(IllegalStateException::class.java) { a.store(h.reversed(), 3, data.inputStream()) {} } // size overrun
    }

    /** Slideshow photos and theme background assets must be kept by the tablet cache (parity with the engine). */
    @Test fun widgetAndThemeAssetsCollected() {
        val a = "a".repeat(64); val b = "b".repeat(64)
        var json = File(fixtures, "default-profile.json").readText()
        json = json.replaceFirst("\"tiles\": [", "\"tiles\": [{\"tileId\":\"t-show\",\"kind\":\"slideshow\",\"row\":0,\"col\":0,\"widget\":{\"assetHashes\":[\"$a\"],\"intervalSec\":5}},")
        json = json.replaceFirst("\"themes\": []", "\"themes\": [{\"themeId\":\"x\",\"name\":\"X\",\"fx\":{\"background\":\"stars\",\"assetHash\":\"$b\"}}]")
        val p = DeckJson.decodeFromString(Profile.serializer(), json)
        assertTrue(p.assetHashes().containsAll(listOf(a, b)))
        // the widget config survives re-encoding for the WebView
        assertTrue(DeckJson.encodeToString(Profile.serializer(), p).contains("\"intervalSec\":5"))
    }

    @Test fun assetHashesCollected() {
        val p = DeckJson.decodeFromString(Profile.serializer(), File(fixtures, "default-profile.json").readText())
        assertTrue(p.assetHashes().isEmpty())
    }
}
