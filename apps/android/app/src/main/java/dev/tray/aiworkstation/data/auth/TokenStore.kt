package dev.tray.aiworkstation.data.auth

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import dev.tray.aiworkstation.data.api.AiwJson
import dev.tray.aiworkstation.data.api.ApiClient
import dev.tray.aiworkstation.data.api.EnvelopeParser
import dev.tray.aiworkstation.data.api.SessionData
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Authenticated encryption for secrets at rest. */
interface SecretCipher {
    fun encrypt(plain: ByteArray): ByteArray
    fun decrypt(blob: ByteArray): ByteArray
}

/** AES-256-GCM key that never leaves the Android Keystore (hardware-backed where available). Blob = 12-byte IV || ciphertext+tag. */
class KeystoreCipher(private val alias: String = "aiw_token_key") : SecretCipher {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(alias, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }
    override fun encrypt(plain: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        return c.iv + c.doFinal(plain)
    }
    override fun decrypt(blob: ByteArray): ByteArray {
        require(blob.size > 12 + 16) { "blob too short" }
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, blob, 0, 12))
        return c.doFinal(blob, 12, blob.size - 12)
    }
}

/** Minimal key-value abstraction so the token store is testable on the JVM. */
interface KeyValueStore {
    fun get(key: String): String?
    fun put(key: String, value: String?)
}
class PrefsStore(context: Context) : KeyValueStore {
    private val prefs = context.getSharedPreferences("aiw_secure", Context.MODE_PRIVATE)
    override fun get(key: String): String? = prefs.getString(key, null)
    override fun put(key: String, value: String?) { prefs.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply() }
}

@Serializable data class Tokens(val access: String, val refresh: String? = null, val accessExpiresAt: String? = null, val ownerName: String? = null)

/** Tokens are stored only as ciphertext; plaintext never touches disk or logs. */
class TokenStore(private val kv: KeyValueStore, private val cipher: SecretCipher, private val b64: Base64Codec = AndroidBase64) {
    fun save(t: Tokens) {
        val blob = cipher.encrypt(AiwJson.encodeToString(Tokens.serializer(), t).toByteArray(Charsets.UTF_8))
        kv.put(KEY, b64.encode(blob))
    }
    fun load(): Tokens? = try {
        kv.get(KEY)?.let { AiwJson.decodeFromString(Tokens.serializer(), String(cipher.decrypt(b64.decode(it)), Charsets.UTF_8)) }
    } catch (e: Exception) {
        kv.put(KEY, null) // tampered / key invalidated → force re-login
        null
    }
    fun clear() = kv.put(KEY, null)
    var serverUrl: String?
        get() = kv.get(URL_KEY)
        set(v) = kv.put(URL_KEY, v)

    companion object {
        const val KEY = "tokens.v1"
        const val URL_KEY = "server_url"
    }
}

interface Base64Codec { fun encode(b: ByteArray): String; fun decode(s: String): ByteArray }
object AndroidBase64 : Base64Codec {
    override fun encode(b: ByteArray): String = Base64.encodeToString(b, Base64.NO_WRAP)
    override fun decode(s: String): ByteArray = Base64.decode(s, Base64.NO_WRAP)
}

/** Holds the current session; refreshes with rotation under a mutex (one refresh at a time). */
class SessionManager(private val store: TokenStore) {
    private val mutex = Mutex()
    @Volatile private var cached: Tokens? = store.load()

    fun current(): Tokens? = cached
    fun accessToken(): String? = cached?.access
    fun isLoggedIn(): Boolean = cached != null

    fun setTokens(t: Tokens) { cached = t; store.save(t) }
    fun logout() { cached = null; store.clear() }

    /** Returns true when a fresh access token is available. A reused refresh token is rejected by the server and logs out. */
    suspend fun refresh(api: ApiClient): Boolean = mutex.withLock {
        val before = cached ?: return false
        val rt = before.refresh ?: run { logout(); return false }
        try {
            val env = api.call("POST", "/v1/sessions/refresh", buildJsonObject { put("refresh_token", rt) }, auth = false, idempotent = false)
            val s = EnvelopeParser.decode(env, SessionData.serializer())
            setTokens(Tokens(s.access_token, s.refresh_token ?: rt, s.expires_at, before.ownerName))
            true
        } catch (e: dev.tray.aiworkstation.data.api.ApiException) {
            // 401 (expired / revoked / REFRESH_REUSED) → session family is gone; network errors keep the session.
            if (e.status == 401 || e.status == 403) logout()
            false
        }
    }
}
