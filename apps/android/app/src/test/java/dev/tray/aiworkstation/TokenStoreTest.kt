package dev.tray.aiworkstation

import dev.tray.aiworkstation.data.auth.SessionManager
import dev.tray.aiworkstation.data.auth.TokenStore
import dev.tray.aiworkstation.data.auth.Tokens
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TokenStoreTest {
    private val access = "AIW_AT_" + "a".repeat(43)
    private val refresh = "AIW_RT_" + "b".repeat(43)

    @Test fun roundTripStoresOnlyCiphertext() {
        val kv = MemoryKv()
        val store = TokenStore(kv, SoftwareGcmCipher(), JvmBase64)
        store.save(Tokens(access, refresh, "2026-11-27T00:15:00Z", "TRAY"))
        val raw = kv.map.values.joinToString()
        assertFalse(raw.contains("AIW_AT_")); assertFalse(raw.contains("AIW_RT_")); assertFalse(raw.contains("TRAY"))
        assertEquals(access, store.load()?.access)
        assertEquals(refresh, store.load()?.refresh)
    }

    @Test fun tamperedCiphertextIsRejectedAndCleared() {
        val kv = MemoryKv()
        val store = TokenStore(kv, SoftwareGcmCipher(), JvmBase64)
        store.save(Tokens(access, refresh))
        val b = JvmBase64.decode(kv.map[TokenStore.KEY]!!)
        b[b.size - 1] = (b[b.size - 1].toInt() xor 1).toByte()
        kv.map[TokenStore.KEY] = JvmBase64.encode(b)
        assertNull(store.load())
        assertNull(kv.map[TokenStore.KEY])
    }

    @Test fun differentKeyCannotDecrypt() {
        val kv = MemoryKv()
        TokenStore(kv, SoftwareGcmCipher(), JvmBase64).save(Tokens(access))
        assertNull(TokenStore(kv, SoftwareGcmCipher(), JvmBase64).load())
    }

    @Test fun sessionLogoutClearsStorage() {
        val kv = MemoryKv()
        val store = TokenStore(kv, SoftwareGcmCipher(), JvmBase64)
        val s = SessionManager(store)
        assertFalse(s.isLoggedIn())
        s.setTokens(Tokens(access, refresh))
        assertTrue(s.isLoggedIn())
        assertTrue(SessionManager(store).isLoggedIn()) // survives restart
        s.logout()
        assertFalse(SessionManager(store).isLoggedIn())
        assertTrue(kv.map.keys.none { it == TokenStore.KEY })
    }
}
