"""Realtime event stream over WebSocket (optional ``websockets`` dependency)."""
from __future__ import annotations

import json
import random
import time
from collections import OrderedDict
from typing import TYPE_CHECKING, Iterator

from .errors import AiwError

if TYPE_CHECKING:
    from .client import AiwClient


class _Seen:
    def __init__(self, size: int = 5000) -> None:
        self._d: OrderedDict[str, None] = OrderedDict()
        self._size = size

    def add(self, k: str) -> bool:
        if k in self._d:
            return False
        self._d[k] = None
        if len(self._d) > self._size:
            self._d.popitem(last=False)
        return True


def stream_events(client: "AiwClient", stream: str, *, last_sequence: int | None, reconnect: bool, max_reconnects: int) -> Iterator[dict]:
    try:
        from websockets.sync.client import connect
    except ImportError as e:  # pragma: no cover
        raise AiwError("UNSUPPORTED", "install aiworkstation[realtime] for WebSocket support") from e
    seen = _Seen()
    last = last_sequence
    reconnects = 0
    while True:
        t = client.call("realtime_ticket", body={"stream": stream})
        ws_url = client.base_url.replace("https://", "wss://").replace("http://", "ws://") + "/v1/realtime?ticket=" + t["ticket"]
        try:
            with connect(ws_url, open_timeout=client.timeout, user_agent_header=client.client_name) as ws:
                ws.send(json.dumps({"type": "subscribe", "stream": stream, **({"last_sequence": last} if last is not None else {})}))
                while True:
                    raw = ws.recv(timeout=60)
                    msg = json.loads(raw)
                    typ = msg.get("type")
                    if typ == "event":
                        ev = msg["event"]
                        if seen.add(ev["event_id"]):
                            last = max(last or 0, int(ev["sequence"]))
                            yield ev
                            ws.send(json.dumps({"type": "ack", "stream": stream, "sequence": last}))
                    elif typ == "resync_required":
                        raise AiwError("RESYNC_REQUIRED", msg.get("reason", "resync required"), 0, False, {"head_sequence": msg.get("head_sequence")})
                    elif typ == "permission_revoked":
                        raise AiwError("PERMISSION_REVOKED", msg.get("reason", "revoked"), 403)
                    elif typ == "error":
                        raise AiwError(str(msg.get("code", "ERROR")), str(msg.get("message", "")), 0)
                    reconnects = 0
        except AiwError:
            raise
        except Exception as e:  # network drop → resume from `last`
            if not reconnect or reconnects >= max_reconnects:
                raise AiwError("NETWORK_ERROR", f"realtime connection lost: {e}", 0, True) from e
            time.sleep(random.uniform(0, min(15.0, 0.5 * (2 ** reconnects))))
            reconnects += 1
