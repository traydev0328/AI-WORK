package com.tray.controldeck.net

import com.tray.controldeck.protocol.Crockford
import okhttp3.OkHttpClient
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

class HostKeyMismatchException(val expected: String, val actual: String) : CertificateException("HOST_KEY_CHANGED")

/**
 * Trusts exactly one public key: SHA-256(SubjectPublicKeyInfo) must equal the pin received in the QR code.
 * Scoped to the OkHttpClient built for the paired PC only — no global TrustAll, system trust untouched.
 */
class PinnedTrustManager(private val expectedPinB64: String?, private val fingerprintPrefix: String? = null) : X509TrustManager {
    @Volatile var observedPin: String? = null; private set

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("no certificate")
        val pin = spkiPin(leaf)
        observedPin = pin
        if (expectedPinB64 != null) {
            if (!MessageDigest.isEqual(pin.toByteArray(), expectedPinB64.toByteArray())) throw HostKeyMismatchException(expectedPinB64, pin)
        } else if (fingerprintPrefix != null) {
            val fp = Crockford.fingerprintFromPin(pin)
            if (fingerprintPrefix.length < 20 || fp != Crockford.normalize(fingerprintPrefix)) throw HostKeyMismatchException(fingerprintPrefix, fp)
        } else throw CertificateException("no pin configured")
        // Validity window is not used for trust (self-signed, pinned) but an expired key is reported
        try { leaf.checkValidity() } catch (e: Exception) { throw CertificateException("host certificate expired — 재페어링 필요") }
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = throw CertificateException("client auth not supported")
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

    companion object {
        fun spkiPin(cert: X509Certificate): String =
            Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded))

        fun client(tm: PinnedTrustManager, base: OkHttpClient? = null): OkHttpClient {
            val ctx = SSLContext.getInstance("TLS")
            ctx.init(null, arrayOf(tm), SecureRandom())
            return (base?.newBuilder() ?: OkHttpClient.Builder())
                .sslSocketFactory(ctx.socketFactory, tm)
                // Hostname is not meaningful for a LAN IP + self-signed key; identity is the pinned key checked above.
                // This verifier is only installed on this pinned client.
                .hostnameVerifier { _, session -> (session.peerCertificates.firstOrNull() as? X509Certificate)?.let { tm.observedPin == spkiPin(it) } ?: false }
                .connectTimeout(4, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .writeTimeout(10, TimeUnit.SECONDS)
                .pingInterval(0, TimeUnit.SECONDS)
                .retryOnConnectionFailure(false)
                .build()
        }
    }
}
