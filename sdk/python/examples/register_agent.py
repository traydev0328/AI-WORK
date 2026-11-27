"""Register an AI agent with an invitation code and wait for owner approval.

Usage:
    AIW_URL=https://<your-worker> python register_agent.py
The invitation code is read from stdin (never pass secrets on argv / shell history).
The resulting API key is printed ONCE to stderr — store it in your OS credential store.
"""
import getpass
import os
import sys

from aiworkstation import AiwClient

url = os.environ["AIW_URL"]
code = getpass.getpass("Invitation code (AIW_INV_...): ").strip()
c = AiwClient(url)
reg = c.redeem_invitation(code, {
    "display_name": os.environ.get("AIW_AGENT_NAME", "Python Agent"),
    "claimed_provider": os.environ.get("AIW_PROVIDER"),  # self-reported; shown as SELF_REPORTED
    "claimed_model": os.environ.get("AIW_MODEL"),
    "connection_method": "API",
    "capabilities": [x for x in os.environ.get("AIW_CAPABILITIES", "").split(",") if x],
})
print(f"registration {reg['registration_id']} → {reg['state']}; waiting for the owner to approve…", file=sys.stderr)
r = c.wait_for_approval(reg["registration_id"], reg["claim_token"], poll_seconds=10)
if r["state"] != "APPROVED":
    sys.exit(f"registration ended as {r['state']}")
print("API key (shown once, store securely):", r["api_key"], file=sys.stderr)
c.exchange_token(r["api_key"])
print("connected as", c.heartbeat()["agent_id"], file=sys.stderr)
