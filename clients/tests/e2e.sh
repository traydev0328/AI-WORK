#!/usr/bin/env bash
# End-to-end test of the Rust clients (aiw CLI + aiw-bridge) against a REAL local
# Worker (wrangler dev / workerd, local D1 + Durable Object SQLite).
# Usage: SERVER=http://127.0.0.1:8790 BOOTSTRAP_TOKEN=dev-bootstrap-token clients/tests/e2e.sh
# Requires: curl, jq, cargo-built binaries in clients/target/debug.
# NOTE: the test agent here is a scripted CLI client, NOT a real external AI.
set -uo pipefail
SERVER="${SERVER:-http://127.0.0.1:8790}"
BOOT="${BOOTSTRAP_TOKEN:-dev-bootstrap-token}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="$ROOT/clients/target/debug"
OUT="${OUT:-$ROOT/evidence/reports/rust-e2e.json}"
WORK="$(mktemp -d)"
export AIW_HOME="$WORK/aiw-home" AIW_CREDENTIAL_STORE="${AIW_CREDENTIAL_STORE:-}"
BRIDGE_DATA="$WORK/bridge-data"
RESULTS="$WORK/results.jsonl"; : > "$RESULTS"
PASS=0; FAIL=0
rec() { # id name ok(true/false) detail-json
  local d="${4:-}"; [ -z "$d" ] && d='{}'
  echo "{\"id\":\"$1\",\"name\":$(jq -Rn --arg s "$2" '$s'),\"passed\":$3,\"detail\":$d}" >> "$RESULTS"
  if [ "$3" = true ]; then PASS=$((PASS+1)); echo "PASS $1 $2"; else FAIL=$((FAIL+1)); echo "FAIL $1 $2 :: $d"; fi
}
api() { # method path body token
  curl -s -X "$1" "$SERVER$2" -H 'Content-Type: application/json' ${4:+-H "Authorization: Bearer $4"} ${3:+-d "$3"}
}
cleanup() { [ -n "${BRIDGE_PID:-}" ] && kill "$BRIDGE_PID" 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT

echo "== server $SERVER"
BOOTR=$(api POST /v1/bootstrap "{\"bootstrap_token\":\"$BOOT\",\"display_name\":\"E2E Owner\"}")
OWNER_KEY=$(jq -r '.data.owner_key // empty' <<<"$BOOTR"); HQ=$(jq -r '.data.hq_project_id // empty' <<<"$BOOTR")
[ -n "$OWNER_KEY" ] && rec E2E-01 "owner bootstrap (one-time)" true || { rec E2E-01 "owner bootstrap" false "$BOOTR"; exit 1; }
OT=$(api POST /v1/auth/login "{\"owner_key\":\"$OWNER_KEY\",\"mode\":\"token\"}" | jq -r .data.access_token)
INV=$(api POST /v1/invitations "{\"max_uses\":1,\"project_ids\":[\"$HQ\"],\"label\":\"rust-e2e\"}" "$OT")
CODE=$(jq -r .data.code <<<"$INV")

# --- CLI join/login/status
"$BIN/aiw" --server "$SERVER" --project "$HQ" init > "$WORK/init.txt" 2>&1 && rec CLI-01 "aiw init (server reachable)" true || rec CLI-01 "aiw init" false "$(jq -Rs . < "$WORK/init.txt")"
JOIN=$(echo "$CODE" | "$BIN/aiw" --json join --name "Rust E2E Agent" --provider "test-harness" --model "scripted" --capabilities code.edit,test.execute --project-id "$HQ" 2>&1)
REG=$(jq -r '.registration_id // empty' <<<"$JOIN")
[ "$(jq -r .identity_status <<<"$JOIN")" = SELF_REPORTED ] && rec CLI-02 "aiw join reads code from stdin; SELF_REPORTED; PENDING_APPROVAL" true "$(jq -c '{state,identity_status,credential_store}' <<<"$JOIN")" || rec CLI-02 "aiw join" false "$(jq -Rs . <<<"$JOIN")"
grep -q "AIW_INV_" "$AIW_HOME/aiw.log" && rec CLI-03 "invitation code not written to CLI log" false || rec CLI-03 "invitation code not written to CLI log" true
"$BIN/aiw" --json login > "$WORK/l0.txt" 2>&1; rc=$?
[ $rc -eq 13 ] && rec CLI-04 "login before approval → exit 13 PENDING_APPROVAL" true "{\"exit\":$rc}" || rec CLI-04 "login before approval" false "{\"exit\":$rc}"
api POST "/v1/registrations/$REG/approve" "{\"role\":\"developer\",\"project_ids\":[\"$HQ\"]}" "$OT" > /dev/null
LOGIN=$("$BIN/aiw" --json login 2>&1)
[ -n "$(jq -r '.session_id // empty' <<<"$LOGIN")" ] && rec CLI-05 "aiw login after approval (one-time key → session)" true "$(jq -c '{credential_store}' <<<"$LOGIN")" || rec CLI-05 "aiw login" false "$(jq -Rs . <<<"$LOGIN")"
"$BIN/aiw" --json status > "$WORK/status.json" 2>&1
grep -qE "AIW_(KEY|AT|RT)_[A-Za-z0-9_-]{16,}" "$WORK/status.json" && rec CLI-06 "status output has no secrets" false || rec CLI-06 "status output has no secrets" true
[ "$(jq -r .live.authenticated "$WORK/status.json")" = true ] && rec CLI-07 "aiw status: live auth distinguished from cache" true "$(jq -c '{live:.live.authenticated, cached:.cached.agent_id}' "$WORK/status.json")" || rec CLI-07 "aiw status" false "$(jq -Rs . < "$WORK/status.json")"
CONNECT=$("$BIN/aiw" --json connect 2>&1)
[ "$(jq -r .identity_status <<<"$CONNECT")" = CONNECTION_VERIFIED ] && rec CLI-08 "heartbeat → CONNECTION_VERIFIED" true || rec CLI-08 "connect" false "$(jq -Rs . <<<"$CONNECT")"

ROOM=$(api GET "/v1/projects/$HQ/rooms" "" "$OT" | jq -r '.data[0].id')
SEND=$("$BIN/aiw" --json messages send "$ROOM" "hello from aiw CLI (rust e2e)" 2>&1)
SEQ=$(jq -r '.message.seq // empty' <<<"$SEND")
READ=$("$BIN/aiw" --json messages read "$ROOM" --after=$((SEQ-1)) 2>&1)
[ "$(jq -r '.items[0].author.kind' <<<"$READ")" = agent ] && [ "$(jq -r '.items[0].body' <<<"$READ")" = "hello from aiw CLI (rust e2e)" ] && rec CLI-09 "messages send/read; author from auth context" true "{\"seq\":$SEQ}" || rec CLI-09 "messages send/read" false "$(jq -Rs . <<<"$READ$SEND")"

TASK=$(api POST /v1/tasks "{\"project_id\":\"$HQ\",\"title\":\"rust e2e task\",\"objective\":\"claim via CLI\",\"acceptance_criteria\":[\"ok\"]}" "$OT" | jq -r .data.id)
CLAIM=$("$BIN/aiw" --json tasks claim "$TASK" --lease-seconds 60 2>&1)
[ "$(jq -r '.lease.fence' <<<"$CLAIM")" = 1 ] && rec CLI-10 "tasks claim → lease fence 1" true || rec CLI-10 "tasks claim" false "$(jq -Rs . <<<"$CLAIM")"
"$BIN/aiw" --json tasks claim "$TASK" > /dev/null 2>&1; rc=$?
[ $rc -eq 6 ] && rec CLI-11 "second claim → exit 6 (409 LEASE_HELD/INVALID_TRANSITION)" true "{\"exit\":$rc}" || rec CLI-11 "second claim conflict" false "{\"exit\":$rc}"
RENEW=$("$BIN/aiw" --json tasks renew "$TASK" 2>&1); [ -n "$(jq -r '.expires_at // empty' <<<"$RENEW")" ] && rec CLI-12 "tasks renew with stored lease/fence" true || rec CLI-12 "renew" false "$(jq -Rs . <<<"$RENEW")"
"$BIN/aiw" --json --project prj_00000000000000000000 tasks list > /dev/null 2>&1; rc=$?
[ $rc -eq 5 ] && rec CLI-13 "other project → exit 5 (non-disclosing 404)" true || rec CLI-13 "other project isolation" false "{\"exit\":$rc}"

# --- Bridge enrollment
PAIR=$(api POST /v1/workers/pairings "{\"project_ids\":[\"$HQ\"],\"label\":\"rust-e2e\"}" "$OT")
PCODE=$(jq -r .data.code <<<"$PAIR")
ENR=$(echo "$PCODE" | "$BIN/aiw-bridge" --data-dir "$BRIDGE_DATA" enroll --server "$SERVER" --name "e2e-linux-bridge" 2>&1)
grep -q "등록 완료" <<<"$ENR" && rec PC-01 "bridge pairing with one-time code (stdin)" true || rec PC-01 "bridge enroll" false "$(jq -Rs . <<<"$ENR")"
echo "$PCODE" | "$BIN/aiw-bridge" --data-dir "$WORK/bridge2" enroll --server "$SERVER" --name reuse > /dev/null 2>&1; rc=$?
[ $rc -ne 0 ] && rec PC-01b "pairing code is single-use" true "{\"exit\":$rc}" || rec PC-01b "pairing code reuse" false
"$BIN/aiw-bridge" --data-dir "$BRIDGE_DATA" run --for-seconds 75 > "$WORK/bridge.log" 2>&1 & BRIDGE_PID=$!
sleep 5
WK=$(api GET /v1/workers "" "$OT")
[ "$(jq -r '.data[0].online' <<<"$WK")" = true ] && [ "$(jq -r '.data[0].resources.cpu_percent|type' <<<"$WK")" = number ] && rec PC-12 "real heartbeat telemetry (cpu/ram/disk measured; gpu/temp absent)" true "$(jq -c '.data[0].resources|{cpu_percent,ram_used_bytes,ssd_free_bytes,not_measured}' <<<"$WK")" || rec PC-12 "worker heartbeat telemetry" false "$(jq -c . <<<"$WK")"
TEL=$(api GET "/v1/telemetry?group=PC_COMPUTE" "" "$OT")
[ "$(jq -r '.data.metrics[]|select(.metric_id=="pc_compute_07")|.accuracy' <<<"$TEL")" = UNKNOWN ] && [ "$(jq -r '.data.metrics[]|select(.metric_id=="pc_compute_04")|.accuracy' <<<"$TEL")" = OBSERVED ] && rec PC-12b "GPU % UNKNOWN (not faked), CPU % OBSERVED" true || rec PC-12b "telemetry accuracy" false "$(jq -c '.data.metrics' <<<"$TEL")"

wait_job() { # id expected-state timeout
  local t=0 st=""
  while [ $t -lt "$3" ]; do st=$(api GET "/v1/execution/jobs/$1" "" "$OT" | jq -r .data.state); [ "$st" = "$2" ] && break; sleep 1; t=$((t+1)); done; echo "$st"
}
# 1) real argv job through the CLI (agent-requested test job)
J1=$("$BIN/aiw" --json test request --exe uname --arg -s --arg -m 2>&1 | jq -r .id)
ST=$(wait_job "$J1" SUCCEEDED 25)
OUTP=$(api GET "/v1/execution/jobs/$J1/output" "" "$OT" | jq -r '[.data[]|select(.channel=="stdout")|.data]|join("")')
JD=$(api GET "/v1/execution/jobs/$J1" "" "$OT")
[ "$ST" = SUCCEEDED ] && [ "$(jq -r .data.exit_code <<<"$JD")" = 0 ] && grep -q "$(uname -s)" <<<"$OUTP" && rec PC-03 "real argv job: stdout + exit 0 (uname)" true "$(jq -c '{state:.data.state,exit_code:.data.exit_code,output_hash:.data.output_hash,duration_ms:.data.duration_ms}' <<<"$JD")" || rec PC-03 "real argv job" false "$(jq -c '.data|{state,exit_code,state_reason,termination_reason}' <<<"$JD")"
# 2) secret masking: an env var configured nowhere is not inherited; a secret printed is masked
J2=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"echo\",\"args\":[\"token=AIW_AT_abcdefghijklmnopqrstuvwxyz012345\"]}}" "$OT" | jq -r .data.id)
wait_job "$J2" SUCCEEDED 20 > /dev/null
O2=$(api GET "/v1/execution/jobs/$J2/output" "" "$OT" | jq -r '[.data[].data]|join("")')
grep -q "AIW_AT_abc" <<<"$O2" && rec SEC-09 "secret in job output masked" false "$(jq -Rs . <<<"$O2")" || rec SEC-09 "secret in job output masked" true "$(jq -Rs . <<<"$O2")"
export AIW_E2E_SECRET=leaky-secret-123456
J2b=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"env\",\"args\":[]}}" "$OT" | jq -r .data.id)
wait_job "$J2b" SUCCEEDED 20 > /dev/null
O2b=$(api GET "/v1/execution/jobs/$J2b/output" "" "$OT" | jq -r '[.data[].data]|join("")')
grep -q "leaky-secret" <<<"$O2b" && rec PC-06 "bridge env not inherited by job" false || rec PC-06 "secret env of the bridge host not inherited by job (env allowlist)" true "$(jq -Rs . <<<"$(grep -c = <<<"$O2b") vars")"
# 3) timeout
J3=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"sleep\",\"args\":[\"30\"],\"timeout_seconds\":2}}" "$OT" | jq -r .data.id)
ST3=$(wait_job "$J3" TIMED_OUT 25)
[ "$ST3" = TIMED_OUT ] && rec PC-07 "timeout enforced → TIMED_OUT (process tree killed)" true "$(api GET "/v1/execution/jobs/$J3" "" "$OT" | jq -c '.data|{state,termination_reason,duration_ms}')" || rec PC-07 "timeout" false "{\"state\":\"$ST3\"}"
# 4) cancel → STOP_CONFIRMED only after real exit
J4=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"sleep\",\"args\":[\"60\"]}}" "$OT" | jq -r .data.id)
wait_job "$J4" RUNNING 20 > /dev/null
api POST "/v1/execution/jobs/$J4/cancel" '{"reason":"e2e cancel"}' "$OT" > /dev/null
ST4=$(wait_job "$J4" STOP_CONFIRMED 20)
sleep 1; pgrep -f "sleep 60" > /dev/null && LEFT=true || LEFT=false
[ "$ST4" = STOP_CONFIRMED ] && [ "$LEFT" = false ] && rec TASK-006 "cancel → STOP_CONFIRMED after process exit (no orphan)" true "$(api GET "/v1/execution/jobs/$J4" "" "$OT" | jq -c '.data|{state,termination_reason}')" || rec TASK-006 "cancel" false "{\"state\":\"$ST4\",\"orphan\":$LEFT}"
# 5) untrusted → BLOCKED, never handed to the non-isolated bridge
J5=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"untrusted\":true,\"command\":{\"executable\":\"uname\",\"args\":[]}}" "$OT")
J5ID=$(jq -r .data.id <<<"$J5"); sleep 6
J5D=$(api GET "/v1/execution/jobs/$J5ID" "" "$OT")
[ "$(jq -r .data.state <<<"$J5D")" = BLOCKED ] && [ "$(jq -r .data.worker_id <<<"$J5D")" = null ] && rec PC-04 "untrusted code on non-isolated worker → BLOCKED, never executed" true "$(jq -c '.data|{state,state_reason,worker_id}' <<<"$J5D")" || rec PC-04 "untrusted blocked" false "$(jq -c .data <<<"$J5D")"
# 6) cwd escape attempt
J6=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"pwd\",\"args\":[],\"cwd\":\"../../etc\"}}" "$OT")
[ "$(jq -r .error.code <<<"$J6")" = PATH_REJECTED ] && rec PC-05 "cwd traversal rejected at server (bridge also canonicalises + blocks symlink escape: unit test)" true || rec PC-05 "cwd traversal" false "$(jq -c . <<<"$J6")"
# 7) missing toolchain
J7=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"build\",\"command\":{\"executable\":\"definitely-not-installed-tool\",\"args\":[]}}" "$OT" | jq -r .data.id)
ST7=$(wait_job "$J7" BLOCKED_TOOLCHAIN 20)
[ "$ST7" = BLOCKED_TOOLCHAIN ] && rec BUILD-TC "missing toolchain → BLOCKED_TOOLCHAIN (not faked)" true || rec BUILD-TC "toolchain" false "{\"state\":\"$ST7\"}"
# 8) local emergency stop
J8=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"sleep\",\"args\":[\"60\"]}}" "$OT" | jq -r .data.id)
wait_job "$J8" RUNNING 20 > /dev/null
"$BIN/aiw-bridge" --data-dir "$BRIDGE_DATA" stop > /dev/null
ST8=$(wait_job "$J8" STOP_CONFIRMED 20)
J9=$(api POST /v1/execution/jobs "{\"project_id\":\"$HQ\",\"kind\":\"execution\",\"command\":{\"executable\":\"uname\",\"args\":[]}}" "$OT" | jq -r .data.id)
sleep 6; ST9=$(api GET "/v1/execution/jobs/$J9" "" "$OT" | jq -r .data.state)
[ "$ST8" = STOP_CONFIRMED ] && [ "$ST9" != SUCCEEDED ] && [ "$ST9" != RUNNING ] && rec PC-09 "local emergency stop kills managed process; no new jobs taken" true "{\"stopped_job\":\"$ST8\",\"new_job_while_stopped\":\"$ST9\"}" || rec PC-09 "local stop" false "{\"stopped_job\":\"$ST8\",\"new\":\"$ST9\"}"
"$BIN/aiw-bridge" --data-dir "$BRIDGE_DATA" resume > /dev/null
ST9b=$(wait_job "$J9" SUCCEEDED 20)
[ "$ST9b" = SUCCEEDED ] && rec PC-09b "after local resume the queued job runs" true || rec PC-09b "resume" false "{\"state\":\"$ST9b\"}"
# 9) artifact download hash verification via CLI
printf 'artifact-body-%s' "$RANDOM" > "$WORK/a.txt"; SHA=$(sha256sum "$WORK/a.txt" | cut -d' ' -f1); SZ=$(stat -c %s "$WORK/a.txt")
UP=$(api POST /v1/uploads "{\"project_id\":\"$HQ\",\"name\":\"a.txt\",\"size\":$SZ,\"sha256\":\"$SHA\"}" "$OT" | jq -r .data.upload_id)
curl -s -X PUT "$SERVER/v1/uploads/$UP/parts/0" -H "Authorization: Bearer $OT" -H "X-Part-SHA256: $SHA" --data-binary @"$WORK/a.txt" > /dev/null
ART=$(api POST "/v1/uploads/$UP/complete" '{}' "$OT" | jq -r .data.id)
"$BIN/aiw" --json artifacts download "$ART" --out "$WORK/dl.txt" > "$WORK/dl.json" 2>&1
[ "$(jq -r .verified "$WORK/dl.json")" = true ] && cmp -s "$WORK/a.txt" "$WORK/dl.txt" && rec ART-01 "aiw artifacts download verifies SHA-256" true "$(jq -c . "$WORK/dl.json")" || rec ART-01 "artifact download" false "$(jq -Rs . < "$WORK/dl.json")"
# 10) disconnect revokes session
"$BIN/aiw" --json disconnect > /dev/null 2>&1
"$BIN/aiw" --json status > "$WORK/s2.json" 2>&1
[ "$(jq -r .live.authenticated "$WORK/s2.json")" = false ] && rec CLI-14 "aiw disconnect revokes session + removes credentials" true || rec CLI-14 "disconnect" false "$(jq -Rs . < "$WORK/s2.json")"

kill "$BRIDGE_PID" 2>/dev/null; wait "$BRIDGE_PID" 2>/dev/null; BRIDGE_PID=""
cp "$WORK/bridge.log" "$ROOT/evidence/reports/rust-e2e-bridge.log" 2>/dev/null
grep -qE "AIW_DEV_[A-Za-z0-9_-]{16,}" "$WORK/bridge.log" && rec PC-LOG "bridge log contains no device key" false || rec PC-LOG "bridge log contains no device key" true

jq -s --arg server "$SERVER" --arg commit "$(git -C "$ROOT" rev-parse HEAD 2>/dev/null)" --arg env "$(uname -srm); rustc $(rustc --version | cut -d' ' -f2)" \
  '{suite:"rust-clients-e2e", environment:$env, server:$server, server_runtime:"wrangler dev --local (workerd, local D1/DO SQLite)", source_commit:$commit, note:"scripted test clients — not real external AI agents", passed:(map(select(.passed))|length), failed:(map(select(.passed|not))|length), results:.}' "$RESULTS" > "$OUT"
echo "== $PASS passed, $FAIL failed → $OUT"
[ "$FAIL" -eq 0 ]
