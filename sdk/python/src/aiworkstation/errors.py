"""Error types mapped 1:1 from the server error envelope."""
from __future__ import annotations

from typing import Any, Mapping

RETRYABLE_CODES = frozenset({"RATE_LIMITED", "WORKER_UNAVAILABLE", "STORAGE_UNAVAILABLE", "INTERNAL"})


class AiwError(Exception):
    """Raised for any non-2xx response or transport failure.

    Attributes:
        code: stable server error code (e.g. ``LEASE_EXPIRED``) or ``NETWORK_ERROR`` / ``TIMEOUT``.
        status: HTTP status (0 for transport errors).
        retryable: whether the server marked the error as retryable.
        details: safe structured details from the server.
        request_id: server request id for support/audit correlation.
        retry_after: seconds from the ``Retry-After`` header if present.
    """

    def __init__(self, code: str, message: str, status: int = 0, retryable: bool = False,
                 details: Mapping[str, Any] | None = None, request_id: str | None = None,
                 retry_after: float | None = None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status
        self.retryable = retryable
        self.details = dict(details or {})
        self.request_id = request_id
        self.retry_after = retry_after

    @classmethod
    def from_envelope(cls, status: int, body: Any, retry_after: float | None = None) -> "AiwError":
        if isinstance(body, dict) and isinstance(body.get("error"), dict):
            e = body["error"]
            return cls(str(e.get("code", "UNKNOWN")), str(e.get("message", "")), status,
                       bool(e.get("retryable", False)), e.get("details") or {}, body.get("request_id"), retry_after)
        if isinstance(body, dict) and "error" in body:  # OAuth style
            return cls(str(body.get("error")), str(body.get("error_description", "")), status)
        return cls("HTTP_ERROR", f"unexpected HTTP {status}", status, status in (429, 502, 503, 504), retry_after=retry_after)


class ApprovalRequired(AiwError):
    """R3/R4 action: the owner must approve. Retry the *identical* call with ``approval_id``."""

    @property
    def approval_id(self) -> str | None:
        return self.details.get("approval_id")


class IntegrityError(AiwError):
    """Downloaded bytes did not match the published SHA-256."""
