package dev.tray.aiworkstation

import dev.tray.aiworkstation.data.auth.Base64Codec
import dev.tray.aiworkstation.data.auth.KeyValueStore
import dev.tray.aiworkstation.data.auth.SecretCipher
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class MemoryKv : KeyValueStore {
    val map = mutableMapOf<String, String>()
    override fun get(key: String): String? = map[key]
    override fun put(key: String, value: String?) { if (value == null) map.remove(key) else map[key] = value }
}

/** Same AES-256-GCM construction as KeystoreCipher, with a software key (JVM has no AndroidKeyStore). */
class SoftwareGcmCipher(private val key: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()) : SecretCipher {
    override fun encrypt(plain: ByteArray): ByteArray {
        val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
        return iv + c.doFinal(plain)
    }
    override fun decrypt(blob: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding"); c.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, blob, 0, 12))
        return c.doFinal(blob, 12, blob.size - 12)
    }
}

object JvmBase64 : Base64Codec {
    override fun encode(b: ByteArray): String = java.util.Base64.getEncoder().encodeToString(b)
    override fun decode(s: String): ByteArray = java.util.Base64.getDecoder().decode(s)
}
