#!/usr/bin/env bash
# Pins which image ships which file. The pod contract needs every neutral tool on PATH in
# agent-base and nothing of them re-copied by claude-code; a misplaced COPY breaks only at runtime.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="$(cd "$HERE/.." && pwd)"
CC="$(cd "$BASE/../claude-code" && pwd)"
BASE_DF="$BASE/Dockerfile"
CC_DF="$CC/Dockerfile"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }
# has <file> <fixed-line>: whole-line fixed match, no pipe into grep -q.
has() { grep -x -F -e "$2" "$1" >/dev/null 2>&1; }
hasre() { grep -E -e "$2" "$1" >/dev/null 2>&1; }

TOOLS="report-result fetch-github-token check-decision list-decisions send-heartbeat send-callback record-base artifact create-proposal list-proposals register-pr check-prs update-proposal create-story create-task create-dependency create-milestone get-roadmap-graph propose-roadmap update-task-status run-all-tests harvest-junit.js heavy-job-shim system_prompt.md"

if [ ! -f "$BASE_DF" ]; then
  fail "agent-base/Dockerfile exists ($BASE_DF)"
  echo "Results: $PASS passed, $FAIL failed"
  exit 1
fi

echo "== agent-base/Dockerfile"
first_from="$(grep -m1 '^FROM ' "$BASE_DF" || true)"
[ "$first_from" = "FROM debian:bookworm-slim" ] && ok "first FROM is debian:bookworm-slim" || fail "first FROM ($first_from)"
hasre "$BASE_DF" 'useradd -u 1000 -g agent' && ok "creates agent with -u 1000 -g agent" || fail "agent user"
last_two="$(grep -v '^[[:space:]]*#' "$BASE_DF" | grep -v '^[[:space:]]*$' | tail -2 | tr '\n' '|')"
[ "$last_two" = "USER 1000|WORKDIR /workspace|" ] && ok "ends with USER 1000 and WORKDIR /workspace" || fail "tail is ($last_two)"
if grep -E '^(ENTRYPOINT|CMD) ' "$BASE_DF" >/dev/null 2>&1; then fail "agent-base sets no ENTRYPOINT/CMD"; else ok "agent-base sets no ENTRYPOINT/CMD"; fi

echo "== neutral tools"
n=0
for t in $TOOLS; do
  n=$((n + 1))
  [ -f "$BASE/$t" ] && ok "$t lives in agent-base/" || fail "$t lives in agent-base/"
  [ "$t" = system_prompt.md ] && dest=/usr/local/share/choruskube/system_prompt.md \
    || { [ "$t" = heavy-job-shim ] && dest=/usr/local/lib/choruskube/heavy-shims/heavy-job-shim || dest=/usr/local/bin/$t; }
  has "$BASE_DF" "COPY $t $dest" && ok "$t copied to $dest by agent-base" || fail "$t copied to $dest by agent-base"
  if grep -E "^COPY $t( |$)" "$CC_DF" >/dev/null 2>&1; then fail "$t not copied by claude-code"; else ok "$t not copied by claude-code"; fi
  case "$t" in
    harvest-junit.js | system_prompt.md | heavy-job-shim) ;;
    *) hasre "$BASE_DF" "^[[:space:]]+/usr/local/bin/$t( \\\\)?$|chmod \\+x /usr/local/bin/$t( \\\\)?$" \
        && ok "$t is in the chmod +x list" || fail "$t is in the chmod +x list" ;;
  esac
done
[ "$n" = 24 ] && ok "24 tool files checked" || fail "tool count $n"

[ -f "$BASE/.dockerignore" ] && has "$BASE/.dockerignore" Dockerfile && has "$BASE/.dockerignore" .dockerignore \
  && ok "agent-base/.dockerignore lists Dockerfile and .dockerignore" || fail "agent-base/.dockerignore"
hasre "$BASE_DF" 'for t in go npm yarn pnpm npx pytest mvn tsc vitest jest cargo; do ln -s heavy-job-shim' \
  && ok "agent-base links the heavy-tool shims" || fail "shim links in agent-base"
if grep -E 'heavy-job-shim|system_prompt' "$CC_DF" >/dev/null 2>&1; then fail "claude-code has no shim or system prompt"; else ok "claude-code has no shim or system prompt"; fi

echo "== claude-code/Dockerfile"
from_line="$(grep -n -m1 '^FROM ' "$CC_DF" | cut -d: -f1 || true)"
arg_line="$(grep -n -x -F 'ARG AGENT_BASE_IMAGE=registry.choruskube.com/agent-base:latest' "$CC_DF" | head -1 | cut -d: -f1 || true)"
[ -n "$arg_line" ] && [ -n "$from_line" ] && [ "$arg_line" -lt "$from_line" ] \
  && has "$CC_DF" 'FROM ${AGENT_BASE_IMAGE}' && ok "ARG AGENT_BASE_IMAGE precedes FROM \${AGENT_BASE_IMAGE}" || fail "ARG/FROM order"
has "$CC_DF" 'ARG CLAUDE_CODE_VERSION=2.1.280' && ok "CLAUDE_CODE_VERSION pinned" || fail "CLAUDE_CODE_VERSION pin"
n_env="$(grep -c '^ENV CLAUDE_CODE_' "$CC_DF" || true)"
[ "$n_env" = 4 ] && ok "4 ENV CLAUDE_CODE_* lines" || fail "ENV CLAUDE_CODE_* count $n_env"
has "$CC_DF" 'COPY --chown=agent:agent skills/ /home/agent/.claude/skills/' && ok "skills copied" || fail "skills copy"
for f in quota-lib.sh repo-session-lib.sh; do
  has "$CC_DF" "COPY $f /usr/local/bin/$f" && ok "$f copied by claude-code" || fail "$f copied by claude-code"
done
has "$CC_DF" 'COPY agent-runtime-claude-code /usr/local/bin/agent-runtime-claude-code' && ok "agent-runtime-claude-code copied by claude-code" || fail "adapter copy"
has "$CC_DF" '    /usr/local/bin/agent-runtime-claude-code \' && ok "adapter made executable" || fail "adapter chmod"
[ -x "$CC/agent-runtime-claude-code" ] && ok "adapter is executable in the tree" || fail "adapter mode"
has "$CC_DF" 'COPY repo-session/ /usr/local/lib/choruskube/repo-session/' && ok "repo-session/ copied by claude-code" || fail "repo-session/ copy"
hasre "$CC_DF" '^USER root$' && ok "claude-code switches to USER root for its layers" || fail "USER root"

echo "== no file in both directories"
dups=""
for f in $(ls -A "$BASE"); do
  case "$f" in Dockerfile | .dockerignore | test) continue ;; esac
  [ -e "$CC/$f" ] && dups="$dups $f"
done
[ -z "$dups" ] && ok "no shared file names" || fail "in both:$dups"

echo "== build order: agent-base before claude-code"
ROOT="$(cd "$BASE/../.." && pwd)"
BAKE="$ROOT/docker-bake.hcl"
# block <file> <target>: the body of one bake target.
block() { awk -v t="target \"$2\"" 'index($0, t) == 1 { on = 1 } on { print } on && /^}/ { exit }' "$1"; }
ab_block="$(block "$BAKE" agent-base)"
case "$ab_block" in *'context   = "${CORE_ROOT}/agent-images/agent-base"'*) ok "bake: agent-base target has its context" ;; *) fail "bake: agent-base target context" ;; esac
cc_block="$(block "$BAKE" claude-code)"
case "$cc_block" in *'AGENT_BASE_IMAGE = "agent-base-target"'*) ok "bake: claude-code binds AGENT_BASE_IMAGE" ;; *) fail "bake: claude-code AGENT_BASE_IMAGE arg" ;; esac
case "$cc_block" in *'"agent-base-target" = "target:agent-base"'*) ok "bake: claude-code context is target:agent-base" ;; *) fail "bake: claude-code agent-base context" ;; esac

# cmd_of <file> <needle>: each whole shell command (backslash continuations joined) naming the
# needle, so a build split over lines is judged as one command.
cmd_of() {
  awk -v c="$2" '
    { cur = (cur == "") ? $0 : cur " " $0
      if ($0 ~ /\\[[:space:]]*$/) next
      if (index(cur, c) > 0 && cur !~ /^[[:space:]]*#/) print cur
      cur = "" }' "$1"
}
for sc in scripts/build-agent-images.sh scripts/e2e-up.sh; do
  base_n="$(grep -n '/agent-base"' "$ROOT/$sc" | head -1 | cut -d: -f1 || true)"
  cc_n="$(grep -n '/claude-code"' "$ROOT/$sc" | head -1 | cut -d: -f1 || true)"
  [ -n "$base_n" ] && [ -n "$cc_n" ] && [ "$base_n" -lt "$cc_n" ] \
    && ok "$sc builds agent-base before claude-code" || fail "$sc order (base=$base_n cc=$cc_n)"
  cmd="$(cmd_of "$ROOT/$sc" '/claude-code"' | grep -v 'claude-code-e2e' | head -1 || true)"
  case "$cmd" in *AGENT_BASE_IMAGE=*) ok "$sc passes AGENT_BASE_IMAGE to the claude-code build" ;; *) fail "$sc claude-code build lacks AGENT_BASE_IMAGE" ;; esac
done
WF="$ROOT/.github/workflows/build-images.yml"
filter="$(awk '/^            claude-code:$/ { on = 1; next } on && /^            [a-z-]+:$/ { exit } on { print }' "$WF")"
case "$filter" in *"'agent-images/agent-base/**'"*) ok "workflow: claude-code filter lists agent-base" ;; *) fail "workflow: claude-code filter lacks agent-base" ;; esac
has "$WF" '          targets: agent-base,claude-code' && ok "workflow: bakes agent-base,claude-code" || fail "workflow bake targets"
has "$WF" '            agent-base.tags=${{ env.PUBLIC_REGISTRY }}/agent-base:latest' && has "$WF" '            agent-base.tags=${{ env.PUBLIC_REGISTRY }}/agent-base:${{ github.sha }}' \
  && ok "workflow: publishes agent-base latest and sha tags" || fail "workflow agent-base tags"

echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
