"""Integration tests against a REAL local AI Workstation worker (workerd via `wrangler dev --local`).

The two "agents" here are SDK test clients, not external AIs — this verifies the protocol,
not real external-AI collaboration (RELEASE-009 remains unverified by this suite).
"""
from __future__ import annotations

import hashlib
import json
import os
import urllib.request
import uuid

import pytest

from aiworkstation import ENDPOINTS, AiwClient, AiwError

URL = os.environ.get("AIW_TEST_URL")
BOOT = os.environ.get("AIW_BOOTSTRAP_TOKEN", "dev-bootstrap-token")
pytestmark = [pytest.mark.integration, pytest.mark.skipif(not URL, reason="AIW_TEST_URL not set")]


@pytest.fixture(scope="module")
def world():
    owner = AiwClient(URL)
    if not owner.capabilities()["bootstrapped"]:
        b = owner.bootstrap(BOOT, "TRAY")
        key, hq = b["owner_key"], b["hq_project_id"]
        with open(os.environ.get("AIW_OWNER_KEY_FILE", "/tmp/aiw-py-owner.json"), "w") as f:
            json.dump({"owner_key": key, "hq": hq}, f)
    else:
        with open(os.environ.get("AIW_OWNER_KEY_FILE", "/tmp/aiw-py-owner.json")) as f:
            d = json.load(f)
        key, hq = d["owner_key"], d["hq"]
    owner.login_owner(key)
    inv = owner.create_invitation(max_uses=2, project_ids=[hq], label="pytest")
    agents = {}
    for name, role in (("PyAgent-Dev", "developer"), ("PyAgent-Review", "reviewer")):
        c = AiwClient(URL)
        idem = uuid.uuid4().hex
        reg = c.redeem_invitation(inv["code"], {"display_name": name, "claimed_provider": "TestHarness", "claimed_model": "none", "connection_method": "API", "capabilities": ["code.edit"]}, idempotency_key=idem)
        assert reg["state"] == "PENDING_APPROVAL" and reg["identity_status"] == "SELF_REPORTED"
        # same idempotency key → same registration, no new slot consumed
        again = c.redeem_invitation(inv["code"], {"display_name": name, "claimed_provider": "TestHarness", "claimed_model": "none", "connection_method": "API", "capabilities": ["code.edit"]}, idempotency_key=idem)
        assert again["registration_id"] == reg["registration_id"] and again["replayed"] is True
        pending = c.get_registration(reg["registration_id"], reg["claim_token"])
        assert pending["state"] == "PENDING_APPROVAL" and "api_key" not in pending
        owner.approve_registration(reg["registration_id"], role, [hq])
        approved = c.get_registration(reg["registration_id"], reg["claim_token"])
        assert approved["api_key"].startswith("AIW_KEY_")
        assert "api_key" not in c.get_registration(reg["registration_id"], reg["claim_token"])  # delivered once
        c.exchange_token(approved["api_key"])
        hb = c.heartbeat()
        assert hb["identity_status"] == "CONNECTION_VERIFIED"
        agents[role] = c
    return {"owner": owner, "hq": hq, "dev": agents["developer"], "rev": agents["reviewer"]}


def test_distinct_agent_ids(world):
    a, b = world["dev"].me(), world["rev"].me()
    assert a["id"] != b["id"] and a["id"].startswith("agt_")


def test_message_author_comes_from_auth(world):
    dev, rev, hq = world["dev"], world["rev"], world["hq"]
    room = dev.list_rooms(hq)[0]["id"]
    sent = dev.send_message(room, "SDK integration hello")
    page = rev.list_messages(room, after_seq=sent["message"]["seq"] - 1)
    msg = page.items[0]
    assert msg["body"] == "SDK integration hello"
    assert msg["author"]["id"] == dev.me()["id"]
    # spoofing an actor field is rejected by the schema
    with pytest.raises(AiwError) as ei:
        dev.call("send_message", params={"room_id": room}, body={"body": "x", "actor_id": rev.me()["id"]})
    assert ei.value.code == "VALIDATION_FAILED"


def test_task_lifecycle_with_independent_review(world):
    owner, dev, rev, hq = world["owner"], world["dev"], world["rev"], world["hq"]
    t = owner.create_task(hq, "SDK lifecycle", "verify full lifecycle", ["unit tests pass"])
    claim = dev.claim_task(t["id"], lease_seconds=120)
    lease, fence = claim["lease"]["lease_id"], claim["lease"]["fence"]
    with pytest.raises(AiwError) as ei:
        rev.claim_task(t["id"])
    assert ei.value.code in ("LEASE_HELD", "INVALID_TRANSITION", "FORBIDDEN")
    dev.renew_lease(t["id"], lease, fence, 120)
    dev.checkpoint(t["id"], lease, fence, [{"path": "a.py", "sha256": "0" * 64}], commit_sha="a" * 40, context={"next": "submit"})
    with pytest.raises(AiwError) as ei:
        dev.submit_task(t["id"], lease, fence, "a" * 40, [])
    assert ei.value.code in ("EVIDENCE_REQUIRED", "VALIDATION_FAILED")
    dev.submit_task(t["id"], lease, fence, "a" * 40, [{"criterion_index": 0, "kind": "manual", "ref": "pytest run", "outcome": "passed"}])
    with pytest.raises(AiwError) as ei:
        dev.review_task(t["id"], "approve", "a" * 40)  # self-review forbidden
    assert ei.value.code in ("REVIEWER_CONFLICT", "FORBIDDEN")
    with pytest.raises(AiwError) as ei:
        rev.review_task(t["id"], "approve", "b" * 40)  # wrong head
    assert ei.value.code == "CONFLICT"
    rev.review_task(t["id"], "approve", "a" * 40, notes="looks good")
    done = dev.complete_task(t["id"])
    assert done["task"]["state"] == "COMPLETED"
    # stale lease after completion cannot update state
    with pytest.raises(AiwError) as ei:
        dev.renew_lease(t["id"], lease, fence)
    assert ei.value.code in ("LEASE_EXPIRED", "FENCE_MISMATCH")


def test_pagination_iterates_all_tasks(world):
    owner, hq = world["owner"], world["hq"]
    for i in range(3):
        owner.create_task(hq, f"page {i}", "o", ["c"])
    all_tasks = list(owner.iterate("list_tasks", params={"project_id": hq}, query={"limit": 2}))
    assert len(all_tasks) >= 4
    assert len({t["id"] for t in all_tasks}) == len(all_tasks)


def test_artifact_upload_download_sha(world):
    dev, hq = world["dev"], world["hq"]
    data = os.urandom(300_000)
    art = dev.upload_artifact(hq, "blob.bin", data, chunk_size=128 * 1024)
    assert art["sha256"] == hashlib.sha256(data).hexdigest()
    assert dev.download_artifact(art["id"]) == data


def test_memory_and_telemetry(world):
    dev, owner, hq = world["dev"], world["owner"], world["hq"]
    m = dev.propose_memory(hq, "design", "py-sdk-note", "python sdk verified against workerd", [{"type": "test", "id": "pytest"}])
    assert m["state"] == "PROPOSED"
    res = dev.memory_search(hq, "workerd")
    assert any(i["id"] == m["id"] for i in res["items"])
    tel = owner.telemetry()
    assert tel["summary"]["total"] == 150
    unknown = [x for x in tel["metrics"] if x["accuracy"] == "UNKNOWN"]
    assert all(x["value"] is None for x in unknown)


def test_refresh_rotation_and_reuse_detection(world):
    hq = world["hq"]
    owner = world["owner"]
    inv = owner.create_invitation(max_uses=1, project_ids=[hq])
    c = AiwClient(URL)
    reg = c.redeem_invitation(inv["code"], {"display_name": "PyRotate", "connection_method": "CLI"})
    owner.approve_registration(reg["registration_id"], "observer", [hq])
    c.exchange_token(c.get_registration(reg["registration_id"], reg["claim_token"])["api_key"], "CLI")
    old_refresh = c.tokens.refresh_token
    new = c.refresh()
    assert new.refresh_token != old_refresh
    assert c.me()["id"].startswith("agt_")
    with pytest.raises(AiwError) as ei:
        c.call("refresh", body={"refresh_token": old_refresh})
    assert ei.value.code == "REFRESH_REUSED"
    with pytest.raises(AiwError) as ei:
        c.call("me", )
    assert ei.value.code in ("TOKEN_REVOKED", "UNAUTHENTICATED")


def test_exhausted_invitation_rejected(world):
    owner, hq = world["owner"], world["hq"]
    inv = owner.create_invitation(max_uses=1, project_ids=[hq])
    AiwClient(URL).redeem_invitation(inv["code"], {"display_name": "One", "connection_method": "API"})
    with pytest.raises(AiwError) as ei:
        AiwClient(URL).redeem_invitation(inv["code"], {"display_name": "Two", "connection_method": "API"})
    assert ei.value.code == "INVITE_EXHAUSTED"


def test_openapi_contract_covers_every_sdk_endpoint():
    with urllib.request.urlopen(URL + "/openapi.json", timeout=10) as r:  # noqa: S310
        spec = json.loads(r.read())
    paths = spec["paths"]
    missing = []
    for name, (method, path) in ENDPOINTS.items():
        if name == "realtime":
            ok = path in paths and "get" in paths[path]
        else:
            ok = path in paths and method.lower() in paths[path]
        if not ok:
            missing.append(f"{name}: {method} {path}")
    assert not missing, "SDK endpoints missing from OpenAPI: " + ", ".join(missing)


def test_realtime_stream_receives_new_event(world):
    pytest.importorskip("websockets")
    import threading
    dev, rev, hq = world["dev"], world["rev"], world["hq"]
    room = dev.list_rooms(hq)[0]["id"]
    got = []

    def listen():
        for ev in rev.events(hq, last_sequence=None, reconnect=False):
            if ev["type"] == "message.created" and ev["payload"]["message"]["body"] == "realtime ping":
                got.append(ev)
                return

    th = threading.Thread(target=listen, daemon=True)
    th.start()
    import time
    time.sleep(1.5)
    dev.send_message(room, "realtime ping")
    th.join(timeout=10)
    assert got and got[0]["stream_id"] == hq
