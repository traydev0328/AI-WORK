"""Unit tests against a local stub HTTP server (no real AI, no network)."""
from __future__ import annotations

import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from aiworkstation import AiwClient, AiwError, ApprovalRequired, IntegrityError
from aiworkstation.client import _sleep_backoff


class Stub:
    def __init__(self) -> None:
        self.script: list[tuple[int, dict, dict]] = []  # (status, body, headers)
        self.requests: list[dict] = []
        stub = self

        class H(BaseHTTPRequestHandler):
            def _handle(self) -> None:
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else b""
                stub.requests.append({"method": self.command, "path": self.path, "headers": dict(self.headers), "body": body})
                status, payload, hdrs = stub.script.pop(0) if stub.script else (200, {"data": {}}, {})
                raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                self.send_response(status)
                for k, v in hdrs.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = _handle

            def log_message(self, *a: object) -> None:  # silence
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"


def err(code: str, status: int, retryable: bool = False, details: dict | None = None):
    return (status, {"request_id": "req_x", "error": {"code": code, "message": code.lower(), "retryable": retryable, "details": details or {}}}, {})


@pytest.fixture()
def stub():
    s = Stub()
    yield s
    s.server.shutdown()


def client(stub: Stub, **kw) -> AiwClient:
    sleeps: list[float] = []
    c = AiwClient(stub.url, access_token="AIW_AT_test", refresh_token="AIW_RT_test", sleep=sleeps.append, **kw)
    c._sleeps = sleeps  # type: ignore[attr-defined]
    return c


def test_error_mapping(stub):
    stub.script = [err("LEASE_EXPIRED", 409, details={"current_fence": 3})]
    c = client(stub)
    with pytest.raises(AiwError) as ei:
        c.get_task("tsk_x")
    e = ei.value
    assert (e.code, e.status, e.retryable, e.details, e.request_id) == ("LEASE_EXPIRED", 409, False, {"current_fence": 3}, "req_x")
    assert len(stub.requests) == 1  # 409 is not retried


def test_get_retried_on_503_and_honours_retry_after(stub):
    stub.script = [(503, {"request_id": "r", "error": {"code": "WORKER_UNAVAILABLE", "message": "x", "retryable": True, "details": {}}}, {"Retry-After": "2"}), (200, {"data": {"ok": True}}, {})]
    c = client(stub)
    assert c.me() == {"ok": True}
    assert len(stub.requests) == 2
    assert c._sleeps == [2.0]  # type: ignore[attr-defined]


def test_mutation_with_idempotency_key_reuses_same_key_on_retry(stub):
    stub.script = [err("RATE_LIMITED", 429, True), (201, {"data": {"id": "tsk_1"}}, {})]
    c = client(stub)
    c.create_task("prj_x", "t", "o", ["c"])
    k1 = stub.requests[0]["headers"].get("Idempotency-Key")
    k2 = stub.requests[1]["headers"].get("Idempotency-Key")
    assert k1 and k1 == k2


def test_non_idempotent_mutation_is_never_retried(stub):
    stub.script = [err("WORKER_UNAVAILABLE", 503, True), (200, {"data": {}}, {})]
    c = client(stub)
    with pytest.raises(AiwError) as ei:
        c.claim_task("tsk_x")
    assert ei.value.code == "WORKER_UNAVAILABLE"
    assert len(stub.requests) == 1
    assert "Idempotency-Key" not in stub.requests[0]["headers"]


def test_mutation_without_key_not_retried(stub):
    stub.script = [err("INTERNAL", 500, True)]
    c = client(stub)
    with pytest.raises(AiwError):
        c.call("create_task", body={}, idempotency_key=None)
    assert len(stub.requests) == 1


def test_retries_are_bounded(stub):
    stub.script = [err("RATE_LIMITED", 429, True)] * 10
    c = client(stub, max_retries=3)
    with pytest.raises(AiwError):
        c.me()
    assert len(stub.requests) == 4


def test_backoff_is_bounded_with_jitter():
    vals = [_sleep_backoff(10, 0.5, 8.0, None) for _ in range(200)]
    assert all(0 <= v <= 8.0 for v in vals)
    assert len(set(round(v, 4) for v in vals)) > 50  # jittered
    assert _sleep_backoff(0, 0.5, 8.0, 100) == 8.0  # Retry-After capped


def test_expired_token_triggers_single_refresh(stub):
    stub.script = [err("TOKEN_EXPIRED", 401), (200, {"data": {"access_token": "AIW_AT_new", "refresh_token": "AIW_RT_new"}}, {}), (200, {"data": {"principal": {"id": "agt_1"}}}, {})]
    seen = []
    c = client(stub, on_tokens=seen.append)
    assert c.me()["principal"]["id"] == "agt_1"
    assert stub.requests[1]["path"] == "/v1/sessions/refresh"
    assert json.loads(stub.requests[1]["body"])["refresh_token"] == "AIW_RT_test"
    assert stub.requests[2]["headers"]["Authorization"] == "Bearer AIW_AT_new"
    assert seen[0].refresh_token == "AIW_RT_new"


def test_approval_required_exposes_approval_id(stub):
    stub.script = [err("APPROVAL_REQUIRED", 422, details={"approval_id": "apr_1", "request_hash": "h"})]
    c = client(stub)
    with pytest.raises(ApprovalRequired) as ei:
        c.call("create_job", body={"project_id": "prj_x"})
    assert ei.value.approval_id == "apr_1"


def test_pagination_follows_cursor(stub):
    stub.script = [(200, {"data": [{"id": 1}, {"id": 2}], "meta": {"next_cursor": "c2"}}, {}), (200, {"data": [{"id": 3}], "meta": {"next_cursor": None}}, {})]
    c = client(stub)
    assert [t["id"] for t in c.list_tasks("prj_x")] == [1, 2, 3]
    assert "cursor=c2" in stub.requests[1]["path"]


def test_download_integrity_mismatch(stub):
    good = hashlib.sha256(b"hello").hexdigest()
    stub.script = [(200, {"data": {"sha256": good}}, {}), (200, {"data": {"ticket": "AIW_DL_x"}}, {}), (200, b"tampered", {"X-Content-SHA256": good})]
    c = client(stub)
    with pytest.raises(IntegrityError):
        c.download_artifact("art_x")


def test_public_calls_do_not_send_bearer(stub):
    stub.script = [(200, {"data": {"status": "ok"}}, {})]
    c = client(stub)
    c.health()
    assert "Authorization" not in stub.requests[0]["headers"]


def test_rejects_plain_http_remote():
    with pytest.raises(ValueError):
        AiwClient("http://example.com")


def test_network_error_is_typed():
    c = AiwClient("http://127.0.0.1:9", max_retries=0, timeout=2)
    with pytest.raises(AiwError) as ei:
        c.health()
    assert ei.value.code in ("NETWORK_ERROR", "TIMEOUT")
