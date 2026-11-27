package dev.tray.aiworkstation.data

import dev.tray.aiworkstation.data.api.Agent
import dev.tray.aiworkstation.data.api.ApiClient
import dev.tray.aiworkstation.data.api.ApiException
import dev.tray.aiworkstation.data.api.Approval
import dev.tray.aiworkstation.data.api.Artifact
import dev.tray.aiworkstation.data.api.Diff
import dev.tray.aiworkstation.data.api.DownloadTicket
import dev.tray.aiworkstation.data.api.EnvelopeParser
import dev.tray.aiworkstation.data.api.FileEntry
import dev.tray.aiworkstation.data.api.FileVersion
import dev.tray.aiworkstation.data.api.Invitation
import dev.tray.aiworkstation.data.api.InvitationCreated
import dev.tray.aiworkstation.data.api.Job
import dev.tray.aiworkstation.data.api.JobOutput
import dev.tray.aiworkstation.data.api.LoginData
import dev.tray.aiworkstation.data.api.Meeting
import dev.tray.aiworkstation.data.api.Message
import dev.tray.aiworkstation.data.api.Project
import dev.tray.aiworkstation.data.api.ProjectSummary
import dev.tray.aiworkstation.data.api.Registration
import dev.tray.aiworkstation.data.api.Room
import dev.tray.aiworkstation.data.api.SendResult
import dev.tray.aiworkstation.data.api.StopResult
import dev.tray.aiworkstation.data.api.Task
import dev.tray.aiworkstation.data.api.Worker
import dev.tray.aiworkstation.data.api.Workspace
import dev.tray.aiworkstation.data.api.AiwJson
import dev.tray.aiworkstation.data.auth.SessionManager
import dev.tray.aiworkstation.data.auth.TokenStore
import dev.tray.aiworkstation.data.auth.Tokens
import dev.tray.aiworkstation.data.db.AppDatabase
import dev.tray.aiworkstation.data.db.CachedMessage
import dev.tray.aiworkstation.data.db.CachedRoom
import dev.tray.aiworkstation.data.db.CachedTask
import dev.tray.aiworkstation.data.db.Draft
import dev.tray.aiworkstation.data.realtime.RtEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.security.MessageDigest
import java.util.UUID

const val STALE_AFTER_MS = 120_000L

data class DownloadResult(val file: File, val sha256: String, val expected: String, val serverHeader: String?, val verified: Boolean)

/** Single source for UI data. Network is authoritative; Room is a labelled cache. */
class Repository(private val api: ApiClient, private val session: SessionManager, private val store: TokenStore, private val db: AppDatabase, private val downloadsDir: File) {
    private val dao = db.cache()

    val serverUrl: String? get() = store.serverUrl
    fun isLoggedIn() = session.isLoggedIn()
    fun ownerName(): String? = session.current()?.ownerName

    suspend fun login(server: String, ownerKey: String) {
        val url = server.trim().trimEnd('/')
        require(url.startsWith("https://") || url.startsWith("http://")) { "http(s):// 로 시작하는 주소를 입력하세요" }
        store.serverUrl = url
        val env = api.call("POST", "/v1/auth/login", buildJsonObject { put("owner_key", ownerKey); put("mode", "token") }, auth = false, idempotent = false)
        val d = EnvelopeParser.decode(env, LoginData.serializer())
        session.setTokens(Tokens(d.access_token, d.refresh_token, d.expires_at, d.owner?.display_name))
    }

    /** Server-side revoke + local wipe (tokens and cached project data). */
    suspend fun logout() {
        try { api.call("POST", "/v1/auth/logout", null, idempotent = false) } catch (_: Exception) { }
        session.logout()
        withContext(Dispatchers.IO) { dao.wipeRooms(); dao.wipeMessages(); dao.wipeTasks(); dao.wipeDrafts(); downloadsDir.deleteRecursively() }
    }

    suspend fun projects(): List<Project> = api.list("/v1/projects", Project.serializer())
    suspend fun summary(pid: String): ProjectSummary = api.get("/v1/projects/$pid/summary", ProjectSummary.serializer())
    suspend fun agents(pid: String? = null): List<Agent> = api.list("/v1/agents", Agent.serializer(), mapOf("project_id" to pid))
    suspend fun approvals(state: String? = null): List<Approval> = api.list("/v1/approvals", Approval.serializer(), mapOf("state" to state))
    suspend fun decideApproval(a: Approval, decision: String, ownerKey: String, reason: String?) {
        api.post("/v1/approvals/${a.id}/decide", buildJsonObject {
            put("request_hash", a.request_hash); put("decision", decision); put("owner_key", ownerKey); if (!reason.isNullOrBlank()) put("reason", reason)
        }, JsonObject.serializer(), idempotent = false)
    }

    // ── messenger
    fun roomsFlow(pid: String): Flow<List<CachedRoom>> = dao.rooms(pid)
    suspend fun refreshRooms(pid: String) {
        val rooms = api.list("/v1/projects/$pid/rooms", Room.serializer())
        val now = System.currentTimeMillis()
        dao.upsertRooms(rooms.map { CachedRoom(it.id, pid, it.title, it.kind, it.last_seq, it.unread, it.last_message?.body, now) })
    }
    fun messagesFlow(roomId: String): Flow<List<CachedMessage>> = dao.messages(roomId)
    fun draftsFlow(roomId: String): Flow<List<Draft>> = dao.drafts(roomId)
    private fun Message.cached(now: Long) = CachedMessage(id, room_id, seq, author.kind, author.id, author.display_name ?: author.id, body, state, created_at, connection, now)

    /** Latest page (or everything after the highest cached seq). Returns false when the server has more older messages. */
    suspend fun refreshMessages(roomId: String): Boolean {
        val after = dao.maxSeq(roomId)
        val page = if (after != null) api.page("/v1/rooms/$roomId/messages", Message.serializer(), mapOf("after_seq" to after.toString(), "limit" to "200"))
        else api.page("/v1/rooms/$roomId/messages", Message.serializer(), mapOf("limit" to "50"))
        val now = System.currentTimeMillis()
        dao.upsertMessages(page.items.map { it.cached(now) })
        return page.nextCursor == null
    }
    suspend fun loadOlder(roomId: String): Int {
        val min = dao.minSeq(roomId) ?: return 0
        if (min <= 1) return 0
        // cursor format is opaque; use before-cursor emulation by asking the server for the page ending before `min`
        val cursor = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("""{"before":$min}""".toByteArray())
        val page = api.page("/v1/rooms/$roomId/messages", Message.serializer(), mapOf("cursor" to cursor, "limit" to "50"))
        dao.upsertMessages(page.items.map { it.cached(System.currentTimeMillis()) })
        return page.items.size
    }
    suspend fun markRead(roomId: String, seq: Long) {
        try { api.post("/v1/rooms/$roomId/read", buildJsonObject { put("last_read_seq", seq) }, JsonObject.serializer(), idempotent = false) } catch (_: Exception) { }
    }

    /** Offline-first send: the draft is persisted as LOCAL_DRAFT and the same Idempotency-Key is reused on retry. */
    suspend fun sendMessage(roomId: String, body: String) {
        val d = Draft(roomId = roomId, body = body, idempotencyKey = "and-" + UUID.randomUUID(), state = "LOCAL_DRAFT", createdAt = System.currentTimeMillis())
        val id = dao.putDraft(d)
        trySend(d.copy(localId = id))
    }
    suspend fun flushDrafts() { dao.pendingDrafts().forEach { trySend(it) } }
    suspend fun discardDraft(d: Draft) = dao.deleteDraft(d.localId)
    private suspend fun trySend(d: Draft) {
        dao.setDraftState(d.localId, "SENDING", null)
        try {
            val env = api.call("POST", "/v1/rooms/${d.roomId}/messages", buildJsonObject { put("body", d.body) }, idempotent = false, headers = mapOf("Idempotency-Key" to d.idempotencyKey))
            val r = EnvelopeParser.decode(env, SendResult.serializer())
            dao.upsertMessages(listOf(r.message.cached(System.currentTimeMillis())))
            dao.deleteDraft(d.localId)
        } catch (e: ApiException) {
            if (e.code == "NETWORK") dao.setDraftState(d.localId, "LOCAL_DRAFT", e.message) else dao.setDraftState(d.localId, "FAILED", "${e.code}: ${e.message}")
        }
    }

    /** Applies a realtime event to caches. Returns true when the UI should refresh non-cached views. */
    suspend fun applyEvent(pid: String, ev: RtEvent): Boolean {
        when (ev.type) {
            "message.created", "message.edited" -> {
                val m = ev.payload["message"] as? JsonObject ?: return true
                val msg = AiwJson.decodeFromJsonElement(Message.serializer(), m)
                dao.upsertMessages(listOf(msg.cached(System.currentTimeMillis())))
                runCatching { refreshRooms(pid) }
            }
            "message.deleted" -> {
                val roomId = (ev.payload["room_id"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: return true
                runCatching { dao.clearMessages(roomId); refreshMessages(roomId) }
            }
            else -> if (ev.type.startsWith("task.")) runCatching { refreshTasks(pid) }
        }
        return true
    }
    suspend fun resync(pid: String) { runCatching { refreshRooms(pid) }; runCatching { refreshTasks(pid) } }

    // ── meetings
    suspend fun meetings(pid: String): List<Meeting> = api.list("/v1/projects/$pid/meetings", Meeting.serializer())
    suspend fun meeting(id: String): Meeting = api.get("/v1/meetings/$id", Meeting.serializer())

    // ── tasks
    fun tasksFlow(pid: String): Flow<List<CachedTask>> = dao.tasks(pid)
    suspend fun refreshTasks(pid: String) {
        val all = mutableListOf<Task>()
        var cursor: String? = null
        do {
            val p = api.page("/v1/projects/$pid/tasks", Task.serializer(), mapOf("cursor" to cursor, "limit" to "200"))
            all += p.items; cursor = p.nextCursor
        } while (cursor != null && all.size < 2000)
        val now = System.currentTimeMillis()
        dao.clearTasks(pid)
        dao.upsertTasks(all.map { CachedTask(it.id, pid, it.title, it.state, it.priority, it.assignee_name, it.progress.verified_criteria, it.progress.total_criteria, it.updated_at, now) })
    }
    suspend fun task(id: String): Task = api.get("/v1/tasks/$id", Task.serializer())

    // ── dev
    suspend fun workspaces(pid: String): List<Workspace> = api.list("/v1/projects/$pid/workspaces", Workspace.serializer())
    suspend fun files(wid: String): List<FileEntry> = api.page("/v1/workspaces/$wid/files", FileEntry.serializer(), mapOf("limit" to "1000")).items
    suspend fun history(wid: String, path: String): List<FileVersion> = api.list("/v1/workspaces/$wid/history", FileVersion.serializer(), mapOf("path" to path))
    suspend fun diff(wid: String, path: String, from: Int, to: Int): Diff = api.get("/v1/workspaces/$wid/diff", Diff.serializer(), mapOf("path" to path, "from" to from.toString(), "to" to to.toString()))
    suspend fun jobs(pid: String): List<Job> = api.list("/v1/projects/$pid/jobs", Job.serializer())
    suspend fun jobOutput(jid: String, after: Long): List<JobOutput> = api.list("/v1/execution/jobs/$jid/output", JobOutput.serializer(), mapOf("after_seq" to after.toString(), "limit" to "2000"))
    suspend fun artifacts(pid: String): List<Artifact> = api.list("/v1/projects/$pid/artifacts", Artifact.serializer())

    /** Downloads via single-use ticket, then verifies SHA-256 locally against the artifact record. */
    suspend fun download(a: Artifact): DownloadResult {
        val t = api.get("/v1/artifacts/${a.id}/download", DownloadTicket.serializer())
        val (bytes, header) = api.download(t.url)
        val hash = withContext(Dispatchers.Default) { sha256Hex(bytes) }
        val safe = a.name.replace(Regex("[^A-Za-z0-9._-]"), "_")
        val f = withContext(Dispatchers.IO) { downloadsDir.mkdirs(); File(downloadsDir, safe).apply { writeBytes(bytes) } }
        val ok = hash == a.sha256.lowercase() && (header == null || header.lowercase() == hash)
        if (!ok) withContext(Dispatchers.IO) { f.delete() }
        return DownloadResult(f, hash, a.sha256, header, ok)
    }

    // ── AI management
    suspend fun invitations(): List<Invitation> = api.list("/v1/invitations", Invitation.serializer())
    suspend fun createInvitation(label: String?, hours: Int, maxUses: Int, projectIds: List<String>): InvitationCreated =
        api.post("/v1/invitations", buildJsonObject {
            if (!label.isNullOrBlank()) put("label", label); put("expires_in_hours", hours); put("max_uses", maxUses)
            put("project_ids", buildJsonArray { projectIds.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } })
        }, InvitationCreated.serializer())
    suspend fun revokeInvitation(id: String) { api.call("DELETE", "/v1/invitations/$id") }
    suspend fun registrations(): List<Registration> = api.list("/v1/registrations", Registration.serializer(), mapOf("state" to "PENDING_APPROVAL"))
    suspend fun decideRegistration(id: String, approve: Boolean, role: String, projectIds: List<String>) {
        val body = if (approve) buildJsonObject { put("role", role); put("project_ids", buildJsonArray { projectIds.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } }) } else buildJsonObject { put("reason", "rejected from mobile") }
        api.post("/v1/registrations/$id/${if (approve) "approve" else "reject"}", body, JsonObject.serializer())
    }
    suspend fun workers(): List<Worker> = api.list("/v1/workers", Worker.serializer())

    suspend fun stop(scopeType: String, scopeId: String?, reason: String): StopResult =
        api.post("/v1/admin/stop", buildJsonObject { put("scope_type", scopeType); if (scopeId != null) put("scope_id", scopeId); put("reason", reason) }, StopResult.serializer(), idempotent = false)

    companion object {
        fun sha256Hex(b: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(b).joinToString("") { "%02x".format(it) }
    }
}
