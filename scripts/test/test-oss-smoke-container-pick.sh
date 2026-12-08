#!/bin/bash
# scripts/test/test-oss-smoke-container-pick.sh — agent_container_id (scripts/lib/common.sh)
# must skip the Worker's DinD sidecar, which shares the run-id label and starts first.
# A PATH-stubbed `docker` replays `docker ps -a --format '{{.ID}} {{.Label ...}}'` rows
# from $DOCKER_PS_ROWS; no real daemon is involved.
set -euo pipefail

PASS=0
FAIL=0
ok()   { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<'STUB'
#!/bin/bash
# Fail unless the exact filter and format arrive, so a typo in either is caught.
args=" $* "
case "$args" in *" --filter label=choruskube/run-id=run-1 "*) : ;; *) echo "bad filter: $*" >&2; exit 2 ;; esac
case "$args" in *' --format {{.ID}} {{.Label "choruskube/dind"}} '*) : ;; *) echo "bad format: $*" >&2; exit 2 ;; esac
[ -n "${DOCKER_PS_ROWS:-}" ] && printf '%b\n' "$DOCKER_PS_ROWS"
exit 0
STUB
chmod +x "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH"

source "$HERE/../lib/common.sh"

pick() { DOCKER_PS_ROWS="$1" agent_container_id run-1; }

got=$(pick 'dind111 true')
[ -z "$got" ] && ok "only the sidecar exists: nothing is picked, so polling continues" \
  || fail "only the sidecar exists: nothing is picked (got '$got')"

got=$(pick 'dind111 true\nagent222 ')
[ "$got" = "agent222" ] && ok "sidecar listed first: the agent container is picked" \
  || fail "sidecar listed first: the agent container is picked (got '$got')"

got=$(pick 'agent222 \ndind111 true')
[ "$got" = "agent222" ] && ok "agent listed first: the agent container is picked" \
  || fail "agent listed first: the agent container is picked (got '$got')"

got=$(pick '')
[ -z "$got" ] && ok "no containers: nothing is picked" || fail "no containers: nothing is picked (got '$got')"

echo "passed=$PASS failed=$FAIL"
[ "$FAIL" -eq 0 ]
