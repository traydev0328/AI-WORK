package com.tray.controldeck.data

import com.tray.controldeck.protocol.DeckJson
import com.tray.controldeck.protocol.Profile
import kotlinx.serialization.Serializable
import java.io.File
import java.security.MessageDigest

/** Encrypt/decrypt small secrets. Android: Keystore AES-GCM (KeystoreSecretBox). JVM tests: in-memory. */
interface SecretBox {
    fun seal(plain: ByteArray): ByteArray
    fun open(sealed: ByteArray): ByteArray
}

@Serializable
data class WolInfo(val mac: String, val broadcast: String? = null, val ip: String? = null, val adapter: String? = null, val port: Int = 9)

@Serializable
data class HostRecord(
    val hostId: String,
    val hostName: String,
    val addresses: List<String>,
    val port: Int,
    val spkiPin: String,
    val deviceId: String,
    val sealedToken: String, // base64 of SecretBox.seal(token)
    val wol: WolInfo? = null,
    val pairedAt: Long = System.currentTimeMillis(),
    val lastAddress: String? = null,
)

/** Single paired PC (spec §18.1: one PC + one tablet by default). Token stored only sealed by the Keystore. */
class CredentialStore(private val file: File, private val box: SecretBox) {
    @Volatile private var cached: HostRecord? = null

    fun load(): HostRecord? = cached ?: try {
        if (!file.exists()) null else DeckJson.decodeFromString(HostRecord.serializer(), file.readText()).also { cached = it }
    } catch (_: Exception) { null }

    fun save(r: HostRecord) {
        atomicWrite(file, DeckJson.encodeToString(HostRecord.serializer(), r).toByteArray())
        cached = r
    }

    fun token(r: HostRecord): String? = try { String(box.open(java.util.Base64.getDecoder().decode(r.sealedToken))) } catch (_: Exception) { null }
    fun seal(token: String): String = java.util.Base64.getEncoder().encodeToString(box.seal(token.toByteArray()))

    fun updateAddresses(addr: String) {
        val r = load() ?: return
        save(r.copy(lastAddress = addr, addresses = (listOf(addr) + r.addresses).distinct().take(8)))
    }

    fun updateWol(w: WolInfo?) { val r = load() ?: return; if (w != null && w != r.wol) save(r.copy(wol = w)) }

    fun clear() { cached = null; file.delete() }
}

fun atomicWrite(target: File, data: ByteArray) {
    target.parentFile?.mkdirs()
    val tmp = File(target.parentFile, target.name + ".tmp")
    tmp.outputStream().use { it.write(data); it.fd.sync() }
    if (!tmp.renameTo(target)) { target.delete(); check(tmp.renameTo(target)) { "rename failed" } }
}

@Serializable data class CacheMeta(val profileId: String, val revision: Long, val snapshotHash: String, val appliedAt: Long)

/** Read-only cache of the PC-authored profile. New revisions are staged and switched atomically; previous kept. */
class ProfileCache(private val dir: File) {
    private val active = File(dir, "active.json")
    private val meta = File(dir, "active.meta.json")
    private val previous = File(dir, "previous.json")

    fun loadMeta(): CacheMeta? = try { DeckJson.decodeFromString(CacheMeta.serializer(), meta.readText()) } catch (_: Exception) { null }
    fun load(): Profile? = try {
        val m = loadMeta() ?: return null
        val bytes = active.readBytes()
        if (sha256(bytes) != m.snapshotHash) null else DeckJson.decodeFromString(Profile.serializer(), String(bytes))
    } catch (_: Exception) { null }

    /** Verifies the snapshot hash before anything is written; on any failure the active revision is untouched. */
    fun commit(json: ByteArray, expectedHash: String): Profile {
        val actual = sha256(json)
        require(actual == expectedHash) { "ASSET_HASH_MISMATCH" }
        val p = DeckJson.decodeFromString(Profile.serializer(), String(json))
        dir.mkdirs()
        if (active.exists()) active.copyTo(previous, overwrite = true)
        atomicWrite(active, json)
        atomicWrite(meta, DeckJson.encodeToString(CacheMeta.serializer(), CacheMeta(p.profileId, p.revision, expectedHash, System.currentTimeMillis())).toByteArray())
        return p
    }

    fun clear() { dir.listFiles()?.forEach { it.delete() } }

    companion object { fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) } }
}

/** Content-addressed asset cache (sha256). Files become visible only after the final hash check. */
class AssetCache(val dir: File, private val tmpDir: File) {
    init { dir.mkdirs(); tmpDir.mkdirs() }
    fun file(hash: String) = File(dir, hash)
    fun has(hash: String) = HASH.matches(hash) && file(hash).let { it.exists() && it.length() > 0 }
    fun freeBytes(): Long = dir.usableSpace
    fun usedBytes(): Long = dir.listFiles()?.sumOf { it.length() } ?: 0

    /** Streams to a temp file, verifies SHA-256 and size, then atomically moves into place. */
    fun store(hash: String, expectedBytes: Long?, input: java.io.InputStream, onProgress: (Long) -> Unit): File {
        require(HASH.matches(hash))
        val tmp = File(tmpDir, "$hash.part")
        val md = MessageDigest.getInstance("SHA-256")
        var total = 0L
        tmp.outputStream().use { out ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf); if (n < 0) break
                total += n
                if (expectedBytes != null && total > expectedBytes) throw IllegalStateException("ASSET_HASH_MISMATCH")
                md.update(buf, 0, n); out.write(buf, 0, n); onProgress(total)
            }
            out.fd.sync()
        }
        val actual = md.digest().joinToString("") { "%02x".format(it) }
        if (actual != hash) { tmp.delete(); throw IllegalStateException("ASSET_HASH_MISMATCH") }
        val dst = file(hash)
        if (!tmp.renameTo(dst)) { tmp.copyTo(dst, true); tmp.delete() }
        return dst
    }

    /** Removes cached assets not referenced by the given profiles (never touches referenced ones). */
    fun prune(keep: Set<String>) { dir.listFiles()?.filter { it.name !in keep }?.forEach { it.delete() } }

    companion object { val HASH = Regex("^[0-9a-f]{64}$") }
}

/** Collect all asset hashes a profile needs (mirrors ProfileValidator.CollectAssetHashes). */
fun Profile.assetHashes(): Set<String> {
    val s = mutableSetOf<String>()
    fun add(h: String?) { if (h != null && AssetCache.HASH.matches(h)) s += h }
    for (pg in pages) {
        add(pg.background?.assetHash)
        for (t in pg.tiles) {
            add(t.media?.assetHash); add(t.media?.posterHash); add(t.style.imageHash)
            if (t.iconRef?.startsWith("asset:") == true) add(t.iconRef.substring(6))
            t.style.states?.values?.forEach { if (it.iconRef?.startsWith("asset:") == true) add(it.iconRef.substring(6)) }
            // slideshow widget photos (must match the engine's ProfileValidator.CollectAssetHashes, or prune would delete them)
            (t.widget?.get("assetHashes") as? kotlinx.serialization.json.JsonArray)?.forEach { add((it as? kotlinx.serialization.json.JsonPrimitive)?.content) }
        }
    }
    ambient.photoHashes.forEach { add(it) }
    add(ambient.videoHash)
    // theme background images/videos (themes are passed through as JSON)
    for (th in themes) ((th["fx"] as? kotlinx.serialization.json.JsonObject)?.get("assetHash") as? kotlinx.serialization.json.JsonPrimitive)?.let { if (it.isString) add(it.content) }
    return s
}
