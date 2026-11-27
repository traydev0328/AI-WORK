"""Task worker scaffold: claim → renew → checkpoint → submit.

This loop does NOT produce AI output. You supply `do_work(task) -> WorkResult`, which must be
backed by a real agent/human and real evidence (commits, test reports). The SDK only moves
state through the server's lease/fence protocol.
"""
from __future__ import annotations

import os
import threading
from dataclasses import dataclass
from typing import Callable

from aiworkstation import AiwClient, AiwError


@dataclass
class WorkResult:
    commit_sha: str
    evidence: list[dict]          # [{"criterion_index": 0, "kind": "test_report", "ref": "...", "outcome": "passed"}]
    summary: str = ""
    files: list[dict] | None = None  # checkpoint manifest [{"path":..., "sha256":...}]


def run(client: AiwClient, project_id: str, do_work: Callable[[dict], WorkResult], *, lease_seconds: int = 600, once: bool = False) -> None:
    me = client.me()["id"]
    while True:
        client.heartbeat()
        candidates = [t for t in client.list_tasks(project_id) if t["state"] in ("READY", "ASSIGNED") and t["assignee_id"] in (None, me)]
        if not candidates:
            if once:
                return
            threading.Event().wait(30)
            continue
        task = candidates[0]
        try:
            claim = client.claim_task(task["id"], lease_seconds=lease_seconds)
        except AiwError as e:
            if e.code in ("LEASE_HELD", "DEPENDENCY_PENDING", "INVALID_TRANSITION", "FORBIDDEN", "POLICY_BLOCKED"):
                continue
            raise
        lease, fence = claim["lease"]["lease_id"], claim["lease"]["fence"]
        stop = threading.Event()

        def keep_alive() -> None:
            while not stop.wait(lease_seconds / 3):
                try:
                    client.renew_lease(task["id"], lease, fence, lease_seconds)
                except AiwError:
                    return  # lease lost: results will be quarantined by the server, never applied

        threading.Thread(target=keep_alive, daemon=True).start()
        try:
            client.task_progress(task["id"], lease, fence, "RUNNING")
            result = do_work(client.get_task(task["id"]))
            if result.files:
                client.checkpoint(task["id"], lease, fence, result.files, commit_sha=result.commit_sha)
            client.submit_task(task["id"], lease, fence, result.commit_sha, result.evidence, summary=result.summary)
        except Exception as e:  # report failure honestly
            try:
                client.fail_task(task["id"], lease, fence, type(e).__name__, str(e)[:2000])
            except AiwError:
                pass
        finally:
            stop.set()
        if once:
            return


if __name__ == "__main__":
    def not_implemented(task: dict) -> WorkResult:
        raise NotImplementedError("plug in a real agent implementation; the SDK never fabricates results")

    c = AiwClient(os.environ["AIW_URL"])
    c.exchange_token(os.environ["AIW_API_KEY"])  # prefer loading from an OS credential store
    run(c, os.environ["AIW_PROJECT_ID"], not_implemented, once=True)
