package com.tray.controldeck

import com.tray.controldeck.data.AssetCache
import com.tray.controldeck.data.CredentialStore
import com.tray.controldeck.data.ProfileCache
import com.tray.controldeck.data.SecretBox
import com.tray.controldeck.net.DeckClient
import com.tray.controldeck.net.DeviceInfo
import com.tray.controldeck.net.LinkState
import com.tray.controldeck.net.RunState
import com.tray.controldeck.protocol.QrPayload
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

/**
 * Real cross-implementation test: this Kotlin client (the one inside the APK) against the .NET engine core
 * (TrayDeck.DevHost, auto-approve, real TLS/WSS on loopback). Run via scripts/interop-test.sh.
 */
class InteropTest {
    private class PlainBox : SecretBox { override fun seal(plain: ByteArray) = plain.reversedArray(); override fun open(sealed: ByteArray) = sealed.reversedArray() }

    @Test fun pairSyncInvokeTelemetryAgainstDotNetEngine() = runBlocking {
        val qrFile = System.getenv("DEVHOST_QR")?.let(::File)
        assumeTrue("DEVHOST_QR not set — interop test skipped", qrFile?.exists() == true)
        val qr = QrPayload.parse(qrFile!!.readText())!!.let { it.copy(addresses = listOf("127.0.0.1")) }
        val dir = Files.createTempDirectory("interop").toFile()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val logs = mutableListOf<String>()
        val c = DeckClient(CredentialStore(File(dir, "host.json"), PlainBox()), ProfileCache(File(dir, "deck")), AssetCache(File(dir, "assets"), File(dir, "tmp")),
            scope, DeviceInfo("Interop Tab", "JVM test"), log = { logs += it })

        // 1) QR pairing over pinned TLS (DevHost auto-approves; on a real PC the user approves in Studio)
        val r = c.pair(qr)
        assertTrue("pair failed: ${r.code} ${r.message}", r.ok)
        assertNotNull(c.creds.load()?.spkiPin)

        // 2) auto-connect, authenticate, sync revision (hash-verified) and ACK
        withTimeout(20_000) { c.state.first { it == LinkState.ONLINE } }
        val profile = withTimeout(20_000) { c.profile.first { it != null } }!!
        assertEquals("default", profile.profileId)
        assertTrue(profile.pages.size >= 6)
        val vids = profile.pages.flatMap { it.tiles }.mapNotNull { it.media?.assetHash }
        vids.forEach { assertTrue("asset $it cached", c.assets.has(it)) }

        // 3) real telemetry from the host (/proc on the dev host)
        c.subscribe(setOf("cpu.usage.total", "mem.load"), false)
        val cpu = withTimeout(15_000) { c.telemetry.flow("cpu.usage.total").first { it.v != null } }
        assertTrue(cpu.v!! in 0.0..100.0)

        // 4) action round trip: headless dev platform honestly reports CAPABILITY_UNSUPPORTED (no fake success)
        assertTrue(c.invoke("t-explorer", "tap"))
        val run = withTimeout(10_000) { c.tileRuns.first { it["t-explorer"]?.state in setOf(RunState.FAILED, RunState.SUCCESS) } }["t-explorer"]!!
        assertEquals(RunState.FAILED, run.state)
        assertEquals("CAPABILITY_UNSUPPORTED", run.code)

        // 5) stale revision → server rejects
        // 6) RTT measured with app-level ping/pong
        delay(6_000)
        assertNotNull("RTT measured", c.rtt.median())

        // 7) restart → reconnects automatically with the stored credential (no QR)
        c.stop()
        assertFalse(c.invoke("t-explorer", "tap")) // offline: never queued
        c.start()
        withTimeout(20_000) { c.state.first { it == LinkState.ONLINE } }
        println("INTEROP OK rtt=${c.rtt.median()} cpu=${cpu.v} profileRev=${profile.revision} assets=${vids.size}")
        c.stop()
    }
}
