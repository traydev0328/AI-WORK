"""Synchronous HTTP client for the AI Workstation control plane (stdlib only).

The SDK never performs AI inference. It requires your own deployed server URL and
real credentials (an owner key or an approved agent API key).
"""
from __future__ import annotations

import hashlib
import json
import random
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator, Mapping

from .errors import RETRYABLE_CODES, AiwError, ApprovalRequired, IntegrityError

__all__ = ["AiwClient", "Tokens", "ENDPOINTS", "NON_IDEMPOTENT", "Page"]

# Single source of truth for every endpoint the SDK calls (contract-tested against /openapi.json).
ENDPOINTS: dict[str, tuple[str, str]] = {
    "health": ("GET", "/healthz"),
    "capabilities": ("GET", "/v1/capabilities"),
    "bootstrap": ("POST", "/v1/bootstrap"),
    "login": ("POST", "/v1/auth/login"),
    "logout": ("POST", "/v1/auth/logout"),
    "reauth": ("POST", "/v1/auth/reauth"),
    "redeem_invitation": ("POST", "/v1/invitations/redeem"),
    "get_registration": ("GET", "/v1/registrations/{registration_id}"),
    "exchange_token": ("POST", "/v1/sessions/token"),
    "refresh": ("POST", "/v1/sessions/refresh"),
    "me": ("GET", "/v1/me"),
    "list_sessions": ("GET", "/v1/sessions"),
    "revoke_session": ("DELETE", "/v1/sessions/{session_id}"),
    "create_invitation": ("POST", "/v1/invitations"),
    "list_invitations": ("GET", "/v1/invitations"),
    "revoke_invitation": ("DELETE", "/v1/invitations/{invitation_id}"),
    "list_registrations": ("GET", "/v1/registrations"),
    "approve_registration": ("POST", "/v1/registrations/{registration_id}/approve"),
    "reject_registration": ("POST", "/v1/registrations/{registration_id}/reject"),
    "list_agents": ("GET", "/v1/agents"),
    "get_agent": ("GET", "/v1/agents/{agent_id}"),
    "patch_agent_permissions": ("PATCH", "/v1/agents/{agent_id}/permissions"),
    "heartbeat": ("POST", "/v1/agents/{agent_id}/heartbeat"),
    "create_project": ("POST", "/v1/projects"),
    "list_projects": ("GET", "/v1/projects"),
    "get_project": ("GET", "/v1/projects/{project_id}"),
    "update_project": ("PATCH", "/v1/projects/{project_id}"),
    "add_member": ("POST", "/v1/projects/{project_id}/members"),
    "project_summary": ("GET", "/v1/projects/{project_id}/summary"),
    "project_events": ("GET", "/v1/projects/{project_id}/events"),
    "list_rooms": ("GET", "/v1/projects/{project_id}/rooms"),
    "create_room": ("POST", "/v1/rooms"),
    "get_room": ("GET", "/v1/rooms/{room_id}"),
    "list_messages": ("GET", "/v1/rooms/{room_id}/messages"),
    "send_message": ("POST", "/v1/rooms/{room_id}/messages"),
    "mark_read": ("POST", "/v1/rooms/{room_id}/read"),
    "edit_message": ("PATCH", "/v1/messages/{message_id}"),
    "delete_message": ("DELETE", "/v1/messages/{message_id}"),
    "search_messages": ("GET", "/v1/projects/{project_id}/messages/search"),
    "inbox": ("GET", "/v1/projects/{project_id}/inbox"),
    "ack_inbox": ("POST", "/v1/projects/{project_id}/inbox/ack"),
    "create_meeting": ("POST", "/v1/meetings"),
    "list_meetings": ("GET", "/v1/projects/{project_id}/meetings"),
    "get_meeting": ("GET", "/v1/meetings/{meeting_id}"),
    "join_meeting": ("POST", "/v1/meetings/{meeting_id}/join"),
    "leave_meeting": ("POST", "/v1/meetings/{meeting_id}/leave"),
    "propose_decision": ("POST", "/v1/meetings/{meeting_id}/decisions"),
    "vote": ("POST", "/v1/meetings/{meeting_id}/votes"),
    "close_meeting": ("POST", "/v1/meetings/{meeting_id}/close"),
    "meeting_transcript": ("GET", "/v1/meetings/{meeting_id}/transcript"),
    "create_task": ("POST", "/v1/tasks"),
    "list_tasks": ("GET", "/v1/projects/{project_id}/tasks"),
    "task_dag": ("GET", "/v1/projects/{project_id}/dag"),
    "get_task": ("GET", "/v1/tasks/{task_id}"),
    "update_task": ("PATCH", "/v1/tasks/{task_id}"),
    "add_dependency": ("POST", "/v1/tasks/{task_id}/dependencies"),
    "task_candidates": ("GET", "/v1/tasks/{task_id}/candidates"),
    "assign_task": ("POST", "/v1/tasks/{task_id}/assign"),
    "claim_task": ("POST", "/v1/tasks/{task_id}/claim"),
    "renew_lease": ("POST", "/v1/tasks/{task_id}/renew"),
    "task_progress": ("POST", "/v1/tasks/{task_id}/progress"),
    "checkpoint": ("POST", "/v1/tasks/{task_id}/checkpoint"),
    "submit_task": ("POST", "/v1/tasks/{task_id}/submit"),
    "review_task": ("POST", "/v1/tasks/{task_id}/review"),
    "complete_task": ("POST", "/v1/tasks/{task_id}/complete"),
    "fail_task": ("POST", "/v1/tasks/{task_id}/fail"),
    "cancel_task": ("POST", "/v1/tasks/{task_id}/cancel"),
    "offer_handoff": ("POST", "/v1/tasks/{task_id}/handoff"),
    "respond_handoff": ("POST", "/v1/tasks/{task_id}/handoff/respond"),
    "create_workspace": ("POST", "/v1/workspaces"),
    "list_workspaces": ("GET", "/v1/projects/{project_id}/workspaces"),
    "files": ("GET", "/v1/workspaces/{workspace_id}/files"),
    "write_file": ("PUT", "/v1/workspaces/{workspace_id}/files"),
    "delete_file": ("DELETE", "/v1/workspaces/{workspace_id}/files"),
    "file_history": ("GET", "/v1/workspaces/{workspace_id}/history"),
    "file_diff": ("GET", "/v1/workspaces/{workspace_id}/diff"),
    "search_files": ("GET", "/v1/workspaces/{workspace_id}/search"),
    "memory_search": ("GET", "/v1/memory/search"),
    "propose_memory": ("POST", "/v1/memory"),
    "get_memory": ("GET", "/v1/memory/{memory_id}"),
    "verify_memory": ("POST", "/v1/memory/{memory_id}/verify"),
    "delete_memory": ("DELETE", "/v1/memory/{memory_id}"),
    "create_job": ("POST", "/v1/execution/jobs"),
    "request_build": ("POST", "/v1/builds"),
    "request_test": ("POST", "/v1/tests"),
    "list_jobs": ("GET", "/v1/projects/{project_id}/jobs"),
    "get_job": ("GET", "/v1/execution/jobs/{job_id}"),
    "job_output": ("GET", "/v1/execution/jobs/{job_id}/output"),
    "cancel_job": ("POST", "/v1/execution/jobs/{job_id}/cancel"),
    "create_upload": ("POST", "/v1/uploads"),
    "upload_status": ("GET", "/v1/uploads/{upload_id}"),
    "upload_part": ("PUT", "/v1/uploads/{upload_id}/parts/{part}"),
    "complete_upload": ("POST", "/v1/uploads/{upload_id}/complete"),
    "list_artifacts": ("GET", "/v1/projects/{project_id}/artifacts"),
    "get_artifact": ("GET", "/v1/artifacts/{artifact_id}"),
    "artifact_ticket": ("GET", "/v1/artifacts/{artifact_id}/download"),
    "download": ("GET", "/v1/downloads/{ticket}"),
    "list_approvals": ("GET", "/v1/approvals"),
    "decide_approval": ("POST", "/v1/approvals/{approval_id}/decide"),
    "request_permission": ("POST", "/v1/approvals/requests"),
    "telemetry": ("GET", "/v1/telemetry"),
    "timeseries": ("GET", "/v1/analytics/timeseries"),
    "budgets": ("GET", "/v1/budgets"),
    "audit": ("GET", "/v1/audit"),
    "stop": ("POST", "/v1/admin/stop"),
    "resume": ("POST", "/v1/admin/resume"),
    "realtime_ticket": ("POST", "/v1/realtime/tickets"),
    "realtime": ("GET", "/v1/realtime"),
}

# Mutations that must never be retried automatically (server does not dedupe them by Idempotency-Key).
NON_IDEMPOTENT = frozenset({"claim_task", "renew_lease", "mark_read", "ack_inbox", "heartbeat", "refresh", "exchange_token",
                            "login", "bootstrap", "upload_part", "decide_approval", "reauth", "realtime_ticket", "logout"})
# Calls that need no Authorization header.
PUBLIC = frozenset({"health", "capabilities", "bootstrap", "login", "redeem_invitation", "exchange_token", "refresh", "download"})


@dataclass
class Tokens:
    access_token: str
    refresh_token: str | None = None
    expires_at: str | None = None


@dataclass
class Page:
    items: list[Any]
    next_cursor: str | None
    meta: dict[str, Any] = field(default_factory=dict)


def _sleep_backoff(attempt: int, base: float, cap: float, retry_after: float | None) -> float:
    """Full-jitter exponential backoff, bounded by ``cap``; honours Retry-After."""
    if retry_after is not None:
        return min(cap, max(0.0, retry_after))
    return random.uniform(0, min(cap, base * (2 ** attempt)))


class AiwClient:
    def __init__(self, base_url: str, *, access_token: str | None = None, refresh_token: str | None = None,
                 timeout: float = 30.0, max_retries: int = 3, backoff_base: float = 0.5, backoff_cap: float = 8.0,
                 client_name: str = "aiworkstation-python/0.1.0",
                 on_tokens: Callable[[Tokens], None] | None = None,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        if not base_url.startswith(("https://", "http://127.0.0.1", "http://localhost")):
            raise ValueError("base_url must be https:// (http only for localhost development)")
        self.base_url = base_url.rstrip("/")
        self.tokens = Tokens(access_token, refresh_token) if access_token else None
        self.timeout = timeout
        self.max_retries = max(0, max_retries)
        self.backoff_base = backoff_base
        self.backoff_cap = backoff_cap
        self.client_name = client_name
        self.on_tokens = on_tokens
        self._sleep = sleep
        self._lock = threading.Lock()

    # ───────────────────────── transport ─────────────────────────
    def _url(self, name: str, params: Mapping[str, Any], query: Mapping[str, Any] | None) -> tuple[str, str]:
        method, tpl = ENDPOINTS[name]
        path = tpl
        for k, v in params.items():
            path = path.replace("{" + k + "}", urllib.parse.quote(str(v), safe=""))
        if "{" in path:
            raise ValueError(f"missing path parameter for {name}: {path}")
        q = {k: v for k, v in (query or {}).items() if v is not None}
        return method, self.base_url + path + (("?" + urllib.parse.urlencode({k: str(v).lower() if isinstance(v, bool) else v for k, v in q.items()})) if q else "")

    def _send(self, method: str, url: str, body: bytes | None, headers: dict[str, str]) -> tuple[int, dict[str, str], bytes]:
        req = urllib.request.Request(url, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:  # noqa: S310 (scheme validated in __init__)
                return res.status, {k.lower(): v for k, v in res.headers.items()}, res.read()
        except urllib.error.HTTPError as e:
            return e.code, {k.lower(): v for k, v in (e.headers or {}).items()}, e.read() or b""
        except TimeoutError as e:
            raise AiwError("TIMEOUT", str(e), 0, True) from e
        except urllib.error.URLError as e:
            if isinstance(e.reason, TimeoutError):
                raise AiwError("TIMEOUT", str(e.reason), 0, True) from e
            raise AiwError("NETWORK_ERROR", str(e.reason), 0, True) from e

    def call(self, name: str, *, params: Mapping[str, Any] | None = None, query: Mapping[str, Any] | None = None,
             body: Any = None, raw: bytes | None = None, headers: Mapping[str, str] | None = None,
             idempotency_key: str | None = "auto", approval_id: str | None = None, envelope: bool = False) -> Any:
        """Call a named endpoint. Returns ``data`` (or the full envelope when ``envelope=True``)."""
        method, url = self._url(name, params or {}, query)
        h: dict[str, str] = {"Accept": "application/json", "User-Agent": self.client_name, **(headers or {})}
        payload: bytes | None = None
        if raw is not None:
            payload = raw
            h["Content-Type"] = "application/octet-stream"
        elif body is not None:
            payload = json.dumps(body, ensure_ascii=False).encode()
            h["Content-Type"] = "application/json"
        mutating = method != "GET"
        if mutating and name not in NON_IDEMPOTENT and idempotency_key:
            h["Idempotency-Key"] = uuid.uuid4().hex if idempotency_key == "auto" else idempotency_key
        if approval_id:
            h["X-Approval-Id"] = approval_id
        # A retry is safe only for reads, or for mutations bound to a stable Idempotency-Key.
        retry_safe = (not mutating) or ("Idempotency-Key" in h)
        refreshed = False
        attempt = 0
        while True:
            if name not in PUBLIC and self.tokens:
                h["Authorization"] = f"Bearer {self.tokens.access_token}"
            try:
                status, rh, data = self._send(method, url, payload, h)
            except AiwError as e:
                if retry_safe and attempt < self.max_retries:
                    self._sleep(_sleep_backoff(attempt, self.backoff_base, self.backoff_cap, None))
                    attempt += 1
                    continue
                raise
            if 200 <= status < 300:
                if name == "download":
                    return {"bytes": data, "sha256": rh.get("x-content-sha256"), "filename": rh.get("content-disposition")}
                if status == 204 or not data:
                    return None
                doc = json.loads(data)
                return doc if envelope else doc.get("data", doc)
            try:
                doc = json.loads(data) if data else None
            except ValueError:
                doc = None
            ra = rh.get("retry-after")
            err = AiwError.from_envelope(status, doc, float(ra) if ra and ra.replace(".", "", 1).isdigit() else None)
            if err.code == "TOKEN_EXPIRED" and not refreshed and self.tokens and self.tokens.refresh_token and name not in PUBLIC:
                self.refresh()
                refreshed = True
                continue
            retryable = err.retryable or err.code in RETRYABLE_CODES or status in (429, 503)
            if retryable and retry_safe and attempt < self.max_retries:
                self._sleep(_sleep_backoff(attempt, self.backoff_base, self.backoff_cap, err.retry_after))
                attempt += 1
                continue
            if err.code == "APPROVAL_REQUIRED":
                raise ApprovalRequired(err.code, err.message, err.status, False, err.details, err.request_id)
            raise err

    def _set_tokens(self, access: str, refresh: str | None, expires_at: str | None) -> Tokens:
        with self._lock:
            self.tokens = Tokens(access, refresh, expires_at)
        if self.on_tokens:
            self.on_tokens(self.tokens)
        return self.tokens

    # ───────────────────────── session lifecycle ─────────────────────────
    def health(self) -> dict: return self.call("health")
    def capabilities(self) -> dict: return self.call("capabilities")

    def bootstrap(self, bootstrap_token: str, display_name: str = "Owner") -> dict:
        """One-time owner bootstrap. The returned ``owner_key`` is shown only once."""
        return self.call("bootstrap", body={"bootstrap_token": bootstrap_token, "display_name": display_name})

    def login_owner(self, owner_key: str) -> Tokens:
        d = self.call("login", body={"owner_key": owner_key, "mode": "token"})
        return self._set_tokens(d["access_token"], d.get("refresh_token"), d.get("expires_at"))

    def redeem_invitation(self, code: str, registration: Mapping[str, Any], idempotency_key: str | None = None) -> dict:
        """Submit a registration. Re-sending with the same ``idempotency_key`` returns the same registration."""
        key = idempotency_key or uuid.uuid4().hex
        d = self.call("redeem_invitation", body={"code": code, "registration": dict(registration)}, idempotency_key=key)
        d["idempotency_key"] = key
        return d

    def get_registration(self, registration_id: str, claim_token: str | None = None) -> dict:
        hdr = {"X-Registration-Token": claim_token} if claim_token else {}
        if claim_token:
            method, url = self._url("get_registration", {"registration_id": registration_id}, None)
            status, rh, data = self._send(method, url, None, {"Accept": "application/json", "User-Agent": self.client_name, **hdr})
            doc = json.loads(data) if data else None
            if status >= 400:
                raise AiwError.from_envelope(status, doc)
            return doc["data"]
        return self.call("get_registration", params={"registration_id": registration_id})

    def wait_for_approval(self, registration_id: str, claim_token: str, *, poll_seconds: float = 10.0, timeout: float = 3600.0) -> dict:
        """Poll until APPROVED/REJECTED. On approval the API key is delivered exactly once — persist it securely."""
        deadline = time.monotonic() + timeout
        while True:
            r = self.get_registration(registration_id, claim_token)
            if r["state"] in ("APPROVED", "REJECTED", "EXPIRED"):
                return r
            if time.monotonic() > deadline:
                raise AiwError("TIMEOUT", "registration still pending", 0, True)
            self._sleep(poll_seconds)

    def exchange_token(self, api_key: str, connection_type: str = "API", client_name: str | None = None) -> Tokens:
        d = self.call("exchange_token", body={"api_key": api_key, "connection_type": connection_type, "client_name": client_name or self.client_name})
        return self._set_tokens(d["access_token"], d.get("refresh_token"), d.get("expires_at"))

    def refresh(self) -> Tokens:
        if not self.tokens or not self.tokens.refresh_token:
            raise AiwError("UNAUTHENTICATED", "no refresh token", 401)
        d = self.call("refresh", body={"refresh_token": self.tokens.refresh_token})
        return self._set_tokens(d["access_token"], d.get("refresh_token"), d.get("expires_at"))

    def me(self) -> dict: return self.call("me")
    def heartbeat(self, state: str = "active", activation_state: str = "AVAILABLE", capabilities: list[str] | None = None) -> dict:
        from datetime import datetime, timezone
        body: dict[str, Any] = {"state": state, "activation_state": activation_state, "client_time": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")}
        if capabilities:
            body["capabilities"] = capabilities
        return self.call("heartbeat", params={"agent_id": "me"}, body=body)

    # ───────────────────────── pagination ─────────────────────────
    def page(self, name: str, *, params: Mapping[str, Any] | None = None, query: Mapping[str, Any] | None = None) -> Page:
        env = self.call(name, params=params, query=query, envelope=True)
        meta = env.get("meta", {})
        data = env.get("data")
        items = data if isinstance(data, list) else (data.get("items", []) if isinstance(data, dict) else [])
        return Page(items, meta.get("next_cursor") or (data.get("next_cursor") if isinstance(data, dict) else None), meta)

    def iterate(self, name: str, *, params: Mapping[str, Any] | None = None, query: Mapping[str, Any] | None = None, max_pages: int = 1000) -> Iterator[Any]:
        """Iterate all items following opaque ``next_cursor`` values."""
        q = dict(query or {})
        for _ in range(max_pages):
            p = self.page(name, params=params, query=q)
            yield from p.items
            if not p.next_cursor:
                return
            q["cursor"] = p.next_cursor

    # ───────────────────────── owner administration ─────────────────────────
    def create_invitation(self, **kw: Any) -> dict: return self.call("create_invitation", body=kw)
    def list_registrations(self, state: str | None = None) -> list: return self.call("list_registrations", query={"state": state})
    def approve_registration(self, registration_id: str, role: str, project_ids: list[str] | None = None, scopes: list[str] | None = None) -> dict:
        return self.call("approve_registration", params={"registration_id": registration_id}, body={k: v for k, v in {"role": role, "project_ids": project_ids, "scopes": scopes}.items() if v is not None})
    def reject_registration(self, registration_id: str, reason: str | None = None) -> dict:
        return self.call("reject_registration", params={"registration_id": registration_id}, body={"reason": reason} if reason else {})
    def patch_agent(self, agent_id: str, **kw: Any) -> dict: return self.call("patch_agent_permissions", params={"agent_id": agent_id}, body=kw)
    def stop(self, scope_type: str, scope_id: str | None = None, reason: str | None = None) -> dict:
        return self.call("stop", body={k: v for k, v in {"scope_type": scope_type, "scope_id": scope_id, "reason": reason}.items() if v is not None})
    def resume(self, scope_type: str, scope_id: str | None = None, owner_key: str | None = None) -> dict:
        return self.call("resume", body={k: v for k, v in {"scope_type": scope_type, "scope_id": scope_id, "owner_key": owner_key}.items() if v is not None})
    def list_approvals(self, state: str | None = None) -> list: return self.call("list_approvals", query={"state": state})
    def decide_approval(self, approval_id: str, request_hash: str, decision: str, owner_key: str | None = None, reason: str | None = None) -> dict:
        return self.call("decide_approval", params={"approval_id": approval_id}, body={k: v for k, v in {"request_hash": request_hash, "decision": decision, "owner_key": owner_key, "reason": reason}.items() if v is not None})
    def request_permission(self, action: str, reason: str, project_id: str | None = None) -> dict:
        return self.call("request_permission", body={k: v for k, v in {"requested_action": action, "reason": reason, "project_id": project_id}.items() if v is not None})

    # ───────────────────────── projects / agents ─────────────────────────
    def list_projects(self) -> list: return self.call("list_projects")
    def create_project(self, name: str, objective: str, **kw: Any) -> dict: return self.call("create_project", body={"name": name, "objective": objective, **kw})
    def get_project(self, project_id: str) -> dict: return self.call("get_project", params={"project_id": project_id})
    def project_summary(self, project_id: str) -> dict: return self.call("project_summary", params={"project_id": project_id})
    def list_agents(self, project_id: str | None = None) -> list: return self.call("list_agents", query={"project_id": project_id})

    # ───────────────────────── messenger ─────────────────────────
    def list_rooms(self, project_id: str) -> list: return self.call("list_rooms", params={"project_id": project_id})
    def list_messages(self, room_id: str, *, after_seq: int | None = None, before_seq: int | None = None, limit: int = 50, cursor: str | None = None) -> Page:
        return self.page("list_messages", params={"room_id": room_id}, query={"after_seq": after_seq, "before_seq": before_seq, "limit": limit, "cursor": cursor})
    def send_message(self, room_id: str, body: str, *, reply_to: str | None = None, refs: list[dict] | None = None, idempotency_key: str | None = None) -> dict:
        b: dict[str, Any] = {"body": body}
        if reply_to: b["reply_to"] = reply_to
        if refs: b["refs"] = refs
        return self.call("send_message", params={"room_id": room_id}, body=b, idempotency_key=idempotency_key or uuid.uuid4().hex)
    def edit_message(self, message_id: str, body: str, expected_revision: int) -> dict:
        return self.call("edit_message", params={"message_id": message_id}, body={"body": body, "expected_revision": expected_revision})
    def delete_message(self, message_id: str) -> dict: return self.call("delete_message", params={"message_id": message_id})
    def mark_read(self, room_id: str, last_read_seq: int) -> dict: return self.call("mark_read", params={"room_id": room_id}, body={"last_read_seq": last_read_seq})
    def inbox(self, project_id: str) -> list: return self.call("inbox", params={"project_id": project_id})
    def ack_inbox(self, project_id: str, ids: list[int]) -> dict: return self.call("ack_inbox", params={"project_id": project_id}, body={"ids": ids})

    # ───────────────────────── meetings ─────────────────────────
    def create_meeting(self, project_id: str, title: str, type: str, purpose: str, agenda: list[str], participants: list[str], **kw: Any) -> dict:
        return self.call("create_meeting", body={"project_id": project_id, "title": title, "type": type, "purpose": purpose, "agenda": agenda, "participants": participants, **kw})
    def list_meetings(self, project_id: str, state: str | None = None) -> list: return self.call("list_meetings", params={"project_id": project_id}, query={"state": state})
    def get_meeting(self, meeting_id: str) -> dict: return self.call("get_meeting", params={"meeting_id": meeting_id})
    def join_meeting(self, meeting_id: str) -> dict: return self.call("join_meeting", params={"meeting_id": meeting_id}, body={})
    def propose_decision(self, meeting_id: str, proposition: str, evidence_refs: list[str] | None = None, **kw: Any) -> dict:
        return self.call("propose_decision", params={"meeting_id": meeting_id}, body={"proposition": proposition, "evidence_refs": evidence_refs or [], **kw})
    def vote(self, meeting_id: str, decision_id: str, choice: str, rationale: str | None = None, evidence_refs: list[str] | None = None) -> dict:
        return self.call("vote", params={"meeting_id": meeting_id}, body={k: v for k, v in {"decision_id": decision_id, "choice": choice, "rationale": rationale, "evidence_refs": evidence_refs}.items() if v is not None})
    def close_meeting(self, meeting_id: str, summary: str | None = None, followups: list[dict] | None = None) -> dict:
        return self.call("close_meeting", params={"meeting_id": meeting_id}, body={k: v for k, v in {"summary": summary, "followups": followups}.items() if v is not None})

    # ───────────────────────── tasks ─────────────────────────
    def create_task(self, project_id: str, title: str, objective: str, acceptance_criteria: list[str], **kw: Any) -> dict:
        return self.call("create_task", body={"project_id": project_id, "title": title, "objective": objective, "acceptance_criteria": acceptance_criteria, **kw})
    def list_tasks(self, project_id: str, state: str | None = None, assignee_id: str | None = None) -> Iterator[dict]:
        return self.iterate("list_tasks", params={"project_id": project_id}, query={"state": state, "assignee_id": assignee_id})
    def get_task(self, task_id: str) -> dict: return self.call("get_task", params={"task_id": task_id})
    def add_dependency(self, task_id: str, prerequisite_id: str, required_state: str = "VERIFIED") -> dict:
        return self.call("add_dependency", params={"task_id": task_id}, body={"prerequisite_id": prerequisite_id, "required_state": required_state})
    def assign_task(self, task_id: str, agent_id: str | None = None, auto: bool = False) -> dict:
        return self.call("assign_task", params={"task_id": task_id}, body={"auto": True} if auto else {"agent_id": agent_id})
    def claim_task(self, task_id: str, lease_seconds: int | None = None) -> dict:
        return self.call("claim_task", params={"task_id": task_id}, body={"lease_seconds": lease_seconds} if lease_seconds else {})
    def renew_lease(self, task_id: str, lease_id: str, fence: int, lease_seconds: int | None = None) -> dict:
        return self.call("renew_lease", params={"task_id": task_id}, body={k: v for k, v in {"lease_id": lease_id, "fence": fence, "lease_seconds": lease_seconds}.items() if v is not None})
    def task_progress(self, task_id: str, lease_id: str, fence: int, state: str, note: str | None = None, retry_after_seconds: int | None = None) -> dict:
        return self.call("task_progress", params={"task_id": task_id}, body={k: v for k, v in {"lease_id": lease_id, "fence": fence, "state": state, "note": note, "retry_after_seconds": retry_after_seconds}.items() if v is not None})
    def checkpoint(self, task_id: str, lease_id: str, fence: int, files: list[dict], commit_sha: str | None = None, context: dict | None = None) -> dict:
        return self.call("checkpoint", params={"task_id": task_id}, body={k: v for k, v in {"lease_id": lease_id, "fence": fence, "manifest": {"files": files}, "commit_sha": commit_sha, "context": context}.items() if v is not None})
    def submit_task(self, task_id: str, lease_id: str, fence: int, commit_sha: str, evidence: list[dict], summary: str | None = None, artifacts: list[str] | None = None) -> dict:
        return self.call("submit_task", params={"task_id": task_id}, body={k: v for k, v in {"lease_id": lease_id, "fence": fence, "commit_sha": commit_sha, "evidence": evidence, "summary": summary, "artifacts": artifacts}.items() if v is not None})
    def review_task(self, task_id: str, verdict: str, commit_sha: str, notes: str | None = None, evidence: list[dict] | None = None) -> dict:
        return self.call("review_task", params={"task_id": task_id}, body={k: v for k, v in {"verdict": verdict, "commit_sha": commit_sha, "notes": notes, "evidence": evidence}.items() if v is not None})
    def complete_task(self, task_id: str) -> dict: return self.call("complete_task", params={"task_id": task_id}, body={})
    def fail_task(self, task_id: str, lease_id: str, fence: int, error_code: str, message: str | None = None) -> dict:
        return self.call("fail_task", params={"task_id": task_id}, body={k: v for k, v in {"lease_id": lease_id, "fence": fence, "error_code": error_code, "message": message}.items() if v is not None})
    def cancel_task(self, task_id: str, reason: str) -> dict: return self.call("cancel_task", params={"task_id": task_id}, body={"reason": reason})
    def offer_handoff(self, task_id: str, to_agent: str, **kw: Any) -> dict: return self.call("offer_handoff", params={"task_id": task_id}, body={"to_agent": to_agent, **kw})
    def respond_handoff(self, task_id: str, handoff_id: str, accept: bool) -> dict: return self.call("respond_handoff", params={"task_id": task_id}, body={"handoff_id": handoff_id, "accept": accept})

    # ───────────────────────── workspaces / files ─────────────────────────
    def create_workspace(self, project_id: str, title: str, **kw: Any) -> dict: return self.call("create_workspace", body={"project_id": project_id, "title": title, **kw})
    def list_files(self, workspace_id: str, prefix: str | None = None) -> Iterator[dict]:
        return self.iterate("files", params={"workspace_id": workspace_id}, query={"prefix": prefix})
    def read_file(self, workspace_id: str, path: str, version: int | None = None) -> dict:
        return self.call("files", params={"workspace_id": workspace_id}, query={"path": path, "version": version})
    def write_file(self, workspace_id: str, path: str, content: str | bytes, expected_version: int | None) -> dict:
        import base64
        body: dict[str, Any] = {"path": path, "expected_version": expected_version}
        if isinstance(content, bytes):
            body["content_base64"] = base64.b64encode(content).decode()
        else:
            body["content"] = content
        return self.call("write_file", params={"workspace_id": workspace_id}, body=body)
    def file_diff(self, workspace_id: str, path: str, frm: int | None = None, to: int | None = None) -> dict:
        return self.call("file_diff", params={"workspace_id": workspace_id}, query={"path": path, "from": frm, "to": to})

    # ───────────────────────── memory ─────────────────────────
    def memory_search(self, project_id: str, q: str | None = None, **filters: Any) -> dict:
        return self.call("memory_search", query={"project_id": project_id, "q": q, **filters})
    def propose_memory(self, project_id: str, type: str, title: str, content: str, source_refs: list[dict], **kw: Any) -> dict:
        return self.call("propose_memory", body={"project_id": project_id, "type": type, "title": title, "content": content, "source_refs": source_refs, **kw})
    def verify_memory(self, memory_id: str, evidence: list[dict], expected_revision: int, resolution: str | None = None) -> dict:
        return self.call("verify_memory", params={"memory_id": memory_id}, body={k: v for k, v in {"evidence": evidence, "expected_revision": expected_revision, "resolution": resolution}.items() if v is not None})

    # ───────────────────────── execution ─────────────────────────
    def create_job(self, project_id: str, executable: str, args: list[str], *, kind: str = "execution", **kw: Any) -> dict:
        command = {"executable": executable, "args": args, **{k: kw.pop(k) for k in list(kw) if k in ("cwd", "timeout_seconds", "max_output_bytes", "network", "env_refs")}}
        return self.call("create_job", body={"project_id": project_id, "kind": kind, "command": command, **kw})
    def get_job(self, job_id: str) -> dict: return self.call("get_job", params={"job_id": job_id})
    def job_output(self, job_id: str, after_seq: int = 0) -> list: return self.call("job_output", params={"job_id": job_id}, query={"after_seq": after_seq})
    def cancel_job(self, job_id: str, reason: str) -> dict: return self.call("cancel_job", params={"job_id": job_id}, body={"reason": reason})

    # ───────────────────────── artifacts ─────────────────────────
    def upload_artifact(self, project_id: str, name: str, data: bytes, *, chunk_size: int = 1024 * 1024, **kw: Any) -> dict:
        """Chunked, resumable upload with per-part and whole-object SHA-256 verification."""
        digest = hashlib.sha256(data).hexdigest()
        u = self.call("create_upload", body={"project_id": project_id, "name": name, "size": len(data), "sha256": digest, "chunk_size": chunk_size})
        status = self.call("upload_status", params={"upload_id": u["upload_id"]})
        for i in status.get("missing_parts", range(u["parts_total"])):
            part = data[i * u["chunk_size"]:(i + 1) * u["chunk_size"]]
            self.call("upload_part", params={"upload_id": u["upload_id"], "part": i}, raw=part, headers={"X-Part-SHA256": hashlib.sha256(part).hexdigest()})
        return self.call("complete_upload", params={"upload_id": u["upload_id"]}, body=kw)
    def list_artifacts(self, project_id: str) -> list: return self.call("list_artifacts", params={"project_id": project_id})
    def download_artifact(self, artifact_id: str) -> bytes:
        meta = self.call("get_artifact", params={"artifact_id": artifact_id})
        t = self.call("artifact_ticket", params={"artifact_id": artifact_id})
        d = self.call("download", params={"ticket": t["ticket"]})
        actual = hashlib.sha256(d["bytes"]).hexdigest()
        if actual != meta["sha256"] or (d.get("sha256") and d["sha256"] != actual):
            raise IntegrityError("INTEGRITY_FAILED", f"sha256 mismatch: expected {meta['sha256']} got {actual}", 0)
        return d["bytes"]

    # ───────────────────────── telemetry ─────────────────────────
    def telemetry(self, project_id: str | None = None, group: str | None = None) -> dict: return self.call("telemetry", query={"project_id": project_id, "group": group})
    def budgets(self) -> list: return self.call("budgets")

    # ───────────────────────── realtime ─────────────────────────
    def events(self, stream: str, *, last_sequence: int | None = None, reconnect: bool = True, max_reconnects: int = 20) -> Iterator[dict]:
        """Yield realtime events (requires ``pip install aiworkstation[realtime]``).

        Deduplicates by ``event_id``, resumes from the last received sequence after reconnects,
        and raises ``AiwError('RESYNC_REQUIRED')`` when the server says the cursor is too old
        (fetch a fresh snapshot, then resubscribe).
        """
        from .realtime import stream_events
        yield from stream_events(self, stream, last_sequence=last_sequence, reconnect=reconnect, max_reconnects=max_reconnects)
