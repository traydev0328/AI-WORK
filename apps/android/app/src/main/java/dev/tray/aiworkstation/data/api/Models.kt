package dev.tray.aiworkstation.data.api

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

/** Shared JSON configuration: tolerant to new server fields, strict about types. */
val AiwJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = false
}

@Serializable data class OwnerInfo(val id: String, val display_name: String)
@Serializable data class LoginData(val access_token: String, val refresh_token: String? = null, val expires_at: String? = null, val owner: OwnerInfo? = null)
@Serializable data class SessionData(val access_token: String, val refresh_token: String? = null, val expires_at: String? = null)

@Serializable data class Actor(val kind: String = "system", val id: String = "system", val display_name: String? = null)
@Serializable data class Member(val principal_id: String, val role: String, val display_name: String? = null, val accent: String? = null, val online: Boolean = false, val agent_status: String? = null)
@Serializable data class Project(
    val id: String, val name: String, val objective: String = "", val status: String = "ACTIVE", val stopped: Boolean = false,
    val my_role: String? = null, val members: List<Member> = emptyList(), val version: Int = 1, val created_at: String? = null,
)
@Serializable data class Capability(val capability: String, val state: String = "DECLARED", val verified_at: String? = null)
@Serializable data class Agent(
    val id: String, val display_name: String, val claimed_provider: String? = null, val claimed_model: String? = null,
    val identity_status: String = "SELF_REPORTED", val status: String = "PENDING_APPROVAL", val presence: String = "NEVER_CONNECTED",
    val activation_state: String? = null, val last_seen_at: String? = null, val accent: String? = null, val connection_method: String = "API",
    val capabilities: List<Capability> = emptyList(), val client_name: String? = null,
)
@Serializable data class Registration(
    val id: String, val agent_id: String, val display_name: String? = null, val claimed_provider: String? = null, val claimed_model: String? = null,
    val identity_status: String? = null, val state: String, val created_at: String, val version: Int = 1,
)
@Serializable data class Approval(
    val id: String, val actor_id: String, val actor_name: String? = null, val action: String, val risk: String, val request_hash: String,
    val state: String, val expires_at: String? = null, val created_at: String, val project_id: String? = null, val summary: JsonObject? = null,
    val decision_reason: String? = null,
)
@Serializable data class EventLite(val seq: Long = 0, val type: String, val occurred_at: String, val actor: Actor? = null, val payload: JsonObject? = null)
@Serializable data class Connection(val principal_id: String, val principal_kind: String, val display_name: String, val subscribed: Boolean = false)
@Serializable data class SummaryMember(val principal_id: String, val kind: String, val display_name: String, val role: String, val status: String, val accent: String? = null)
@Serializable data class ProjectSummary(
    val project_id: String, val stopped: Boolean = false, val members: List<SummaryMember> = emptyList(), val connections: List<Connection> = emptyList(),
    val tasks_by_state: Map<String, Int> = emptyMap(), val recent_events: List<EventLite> = emptyList(), val head_sequence: Long = 0,
    val storage_used_bytes: Long = 0, val my_inbox: Int = 0, val meetings_open: Int = 0,
)
@Serializable data class Message(
    val id: String, val room_id: String, val seq: Long, val author: Actor = Actor(), val body: String? = null, val state: String = "SENT",
    val revision: Int = 1, val created_at: String, val edited_at: String? = null, val connection: String? = null, val reply_to: String? = null,
)
@Serializable data class Room(val id: String, val title: String, val kind: String, val last_seq: Long = 0, val unread: Long = 0, val last_message: Message? = null, val topic: String? = null)
@Serializable data class SendResult(val message: Message, val replayed: Boolean = false)
@Serializable data class MeetingMember(val agent_id: String, val display_name: String? = null, val attendance: String = "ABSENT", val connected: Boolean = false, val spoke_count: Int = 0, val participation_state: String = "INVITED")
@Serializable data class Agenda(val ordinal: Int, val topic: String, val state: String = "OPEN")
@Serializable data class Vote(val voter_id: String, val choice: String, val rationale: String? = null)
@Serializable data class Decision(val id: String, val proposition: String, val state: String, val votes: List<Vote> = emptyList(), val high_risk: Boolean = false)
@Serializable data class MeetingBudget(val messages: Int = 0, val messages_used: Int = 0, val time_s: Int = 0, val deadline: String? = null)
@Serializable data class Meeting(
    val id: String, val room_id: String, val title: String, val type: String, val purpose: String = "", val state: String,
    val members: List<MeetingMember> = emptyList(), val agenda: List<Agenda> = emptyList(), val decisions: List<Decision> = emptyList(),
    val budget: MeetingBudget = MeetingBudget(), val created_at: String, val halt_reason: String? = null,
)
@Serializable data class Progress(val verified_criteria: Int = 0, val total_criteria: Int = 0, val ratio: Double? = null)
@Serializable data class Lease(val holder_id: String? = null, val holder_name: String? = null, val fence: Long = 0, val expires_at: String)
@Serializable data class TaskEvent(val seq: Long, val type: String, val occurred_at: String, val actor: Actor? = null)
@Serializable data class Task(
    val id: String, val title: String, val objective: String = "", val state: String, val priority: String = "P2",
    val acceptance_criteria: List<String> = emptyList(), val assignee_id: String? = null, val assignee_name: String? = null, val progress: Progress = Progress(),
    val lease: Lease? = null, val attempts: Int = 0, val max_attempts: Int = 3, val updated_at: String, val submitted_commit: String? = null,
    val last_error: String? = null, val branch: String? = null, val timeline: List<TaskEvent> = emptyList(),
)
@Serializable data class Workspace(val id: String, val title: String, val file_count: Int = 0, val bytes: Long = 0, val task_id: String? = null)
@Serializable data class FileEntry(val path: String, val version: Int, val size: Long = 0, val is_text: Boolean = true, val sha256: String? = null, val updated_at: String = "")
@Serializable data class FileVersion(val version: Int, val sha256: String? = null, val size: Long = 0, val actor_id: String = "", val op: String = "write", val created_at: String = "")
@Serializable data class DiffLine(val op: String, val line: String, val a: Int? = null, val b: Int? = null)
@Serializable data class Diff(val path: String, val from: Int, val to: Int, val hunks: List<DiffLine> = emptyList(), val added: Int = 0, val removed: Int = 0, val truncated: Boolean = false, val binary: Boolean = false)
@Serializable data class Job(
    val id: String, val kind: String, val state: String, val state_reason: String? = null, val exit_code: Long? = null, val worker_id: String? = null,
    val created_at: String, val finished_at: String? = null, val duration_ms: Long? = null, val output_truncated: Boolean = false, val masked_secrets: Int = 0,
    val command: JsonObject? = null, val commit_sha: String? = null,
)
@Serializable data class JobOutput(val seq: Long, val channel: String, val data: String, val at: String)
@Serializable data class Artifact(val id: String, val name: String, val format: String = "bin", val size: Long, val sha256: String, val signing_state: String = "UNSIGNED", val validation_state: String = "HASH_VERIFIED", val created_at: String = "")
@Serializable data class DownloadTicket(val ticket: String, val url: String, val expires_at: String)
@Serializable data class Invitation(val id: String, val label: String? = null, val expires_at: String, val max_uses: Int = 1, val consumed: Int = 0, val remaining: Int = 0, val state: String, val scope_ceiling: List<String> = emptyList(), val project_ids: List<String> = emptyList())
@Serializable data class InvitationCreated(val invitation: Invitation, val code: String)
@Serializable data class Worker(val id: String, val display_name: String, val platform: String, val arch: String = "", val trust_state: String, val online: Boolean = false, val last_heartbeat: String? = null, val resources_stale: Boolean = true, val capabilities: List<String> = emptyList())
@Serializable data class Ticket(val ticket: String, val expires_at: String, val stream: String)
@Serializable data class StopResult(val scope_type: String, val scope_id: String? = null, val stopped: Boolean, val policy_version: Int = 0)
