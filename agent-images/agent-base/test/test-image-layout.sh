#!/usr/bin/env bash
# Pins which image ships which file. The pod contract needs every neutral tool on PATH, shipped by
# agent-base-files and re-copied by nothing in claude-code; a misplaced COPY breaks only at runtime.
# Each agent image copies its files image in last, so a script change rebuilds only that layer.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="$(cd "$HERE/.." && pwd)"
CC="$(cd "$BASE/../claude-code" && pwd)"
DEV="$(cd "$BASE/../choruskube-dev" && pwd)"
BASE_DF="$BASE/Dockerfile"
CC_DF="$CC/Dockerfile"
DEV_DF="$DEV/Dockerfile"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }
# has <file> <fixed-line>: whole-line fixed match, no pipe into grep -q.
has() { grep -x -F -e "$2" "$1" >/dev/null 2>&1; }
hasre() { grep -E -e "$2" "$1" >/dev/null 2>&1; }
# stage <file> <name>: the instructions of one build stage, comments and blank lines dropped.
stage() {
  awk -v s="$2" '
    /^FROM / { on = ($NF == s) }
    on && $0 !~ /^[[:space:]]*(#|$)/ { print }' "$1"
}
# in_stage <file> <name> <fixed-line>: whole-line fixed match inside one stage.
in_stage() { stage "$1" "$2" | grep -x -F -e "$3" >/dev/null 2>&1; }
froms() { grep '^FROM ' "$1" || true; }

TOOLS="report-result fetch-github-token check-decision list-decisions send-heartbeat send-callback record-base artifact create-proposal list-proposals register-pr check-prs update-proposal create-story create-task create-dependency create-milestone get-roadmap-graph propose-roadmap update-task-status list-story-tasks story-commit-check run-all-tests harvest-junit.js heavy-job-shim system_prompt.md session-loop sanitize-clone plan-maps"

if [ ! -f "$BASE_DF" ]; then
  fail "agent-base/Dockerfile exists ($BASE_DF)"
  echo "Results: $PASS passed, $FAIL failed"
  exit 1
fi

echo "== agent-base/Dockerfile"
# A plain `docker build` builds the last stage, which callers outside the bake file take as agent-base.
[ "$(froms "$BASE_DF")" = "$(printf 'FROM scratch AS agent-base-files\nFROM debian:bookworm-slim AS agent-base')" ] \
  && ok "stages: agent-base-files from scratch, then agent-base from debian:bookworm-slim, last" || fail "agent-base stages ($(froms "$BASE_DF" | tr '\n' ';'))"
hasre "$BASE_DF" 'useradd -u 1000 -g agent' && ok "creates agent with -u 1000 -g agent" || fail "agent user"
# Docker uses the last USER and WORKDIR whatever their position, and that last one is what the driver
# runs as; both must also precede the ENTRYPOINT.
df_lines="$(stage "$BASE_DF" agent-base)"
last_line() { printf '%s\n' "$df_lines" | grep -n -x -F -e "$1" | tail -1 | cut -d: -f1; }
user_n="$(last_line 'USER 1000')"
wd_n="$(last_line 'WORKDIR /workspace')"
ep_n="$(last_line 'ENTRYPOINT ["/usr/local/bin/session-loop"]')"
[ -n "$user_n" ] && [ -n "$wd_n" ] && [ -n "$ep_n" ] && [ "$user_n" -lt "$ep_n" ] && [ "$wd_n" -lt "$ep_n" ] \
  && ok "USER 1000 and WORKDIR /workspace precede the ENTRYPOINT" || fail "USER/WORKDIR/ENTRYPOINT order ($user_n $wd_n $ep_n)"
[ "$(printf '%s\n' "$df_lines" | grep '^USER ' | tail -1)" = 'USER 1000' ] \
  && [ "$(printf '%s\n' "$df_lines" | grep '^WORKDIR ' | tail -1)" = 'WORKDIR /workspace' ] \
  && ok "agent-base's last USER is 1000 and last WORKDIR is /workspace" || fail "agent-base last USER/WORKDIR"
[ "$(stage "$CC_DF" claude-code-base | grep '^USER ' | tail -1)" = 'USER 1000' ] \
  && ok "claude-code-base's last USER is 1000" || fail "claude-code-base last USER"
cc_wd="$(stage "$CC_DF" claude-code-base | grep '^WORKDIR ' | tail -1 || true)"
[ -z "$cc_wd" ] || [ "$cc_wd" = 'WORKDIR /workspace' ] && ok "claude-code-base's last WORKDIR, if any, is /workspace" || fail "claude-code-base last WORKDIR"
[ "$(printf '%s\n' "$df_lines" | tail -1)" = 'ENTRYPOINT ["/usr/local/bin/session-loop"]' ] \
  && ok "the session loop is the ENTRYPOINT, agent-base's last instruction" || fail "session-loop ENTRYPOINT is last"
[ "$(grep -c -E '^(ENTRYPOINT|CMD) ' "$BASE_DF")" = 1 ] && ok "agent-base declares one ENTRYPOINT and no CMD" || fail "agent-base ENTRYPOINT/CMD count"
in_stage "$BASE_DF" agent-base-files 'COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh' \
  && ok "agent-base-files ships the driver, executable" || fail "driver copy"
[ ! -e "$CC/entrypoint.sh" ] && ok "claude-code has no entrypoint.sh of its own" || fail "claude-code/entrypoint.sh exists"

echo "== neutral tools"
n=0
for t in $TOOLS; do
  n=$((n + 1))
  [ -f "$BASE/$t" ] && ok "$t lives in agent-base/" || fail "$t lives in agent-base/"
  [ "$t" = system_prompt.md ] && dest=/usr/local/share/choruskube/system_prompt.md \
    || { [ "$t" = heavy-job-shim ] && dest=/usr/local/lib/choruskube/heavy-shims/heavy-job-shim || dest=/usr/local/bin/$t; }
  case "$t" in
    harvest-junit.js | system_prompt.md) line="COPY $t $dest" ;;
    *) line="COPY --chmod=0755 $t $dest" ;;
  esac
  in_stage "$BASE_DF" agent-base-files "$line" && ok "$t shipped by agent-base-files: $line" || fail "$t shipped by agent-base-files: $line"
  if stage "$BASE_DF" agent-base | grep -E "^COPY( --[a-z]+=[^ ]+)* $t( |$)" >/dev/null 2>&1; then fail "$t not copied by agent-base"; else ok "$t not copied by agent-base"; fi
  if grep -E "^COPY( --[a-z]+=[^ ]+)* $t( |$)" "$CC_DF" >/dev/null 2>&1; then fail "$t not copied by claude-code"; else ok "$t not copied by claude-code"; fi
done
[ "$n" = 29 ] && ok "29 tool files checked" || fail "tool count $n"
# A binary download, not a script: it rebuilds the base, so it must never sit in a files stage.
# The download is of the pinned version, and a checksum mismatch fails the build.
stage "$BASE_DF" agent-base | grep -E '^ARG ARCHCANVAS_VERSION=[0-9]+\.[0-9]+\.[0-9]+$' >/dev/null \
  && in_stage "$BASE_DF" agent-base '        "https://github.com/dangtrivan15/archcanvas/releases/download/v${ARCHCANVAS_VERSION}/${asset}" \' \
  && in_stage "$BASE_DF" agent-base '    && echo "${sum}  /usr/local/bin/archcanvas" | sha256sum -c - \' \
  && [ "$(stage "$BASE_DF" agent-base | grep -c -E '^ +(amd64|arm64)\) asset=archcanvas-linux-(x64|arm64) sum=[0-9a-f]{64} ;; \\$')" = 2 ] \
  && ok "agent-base installs the pinned archcanvas CLI and checks its checksum" || fail "archcanvas CLI install in agent-base"
if stage "$BASE_DF" agent-base-files | grep -F archcanvas >/dev/null; then fail "archcanvas not in agent-base-files"; else ok "archcanvas not in agent-base-files"; fi

in_stage "$BASE_DF" agent-base-files 'COPY session-tree-lib.sh /usr/local/lib/choruskube/session-tree-lib.sh' \
  && ok "agent-base-files ships the session loop's tree helpers off PATH" || fail "session-tree-lib.sh copy"
has "$BASE/session-loop" '. /usr/local/lib/choruskube/session-tree-lib.sh' \
  && ok "the session loop sources its tree helpers from where the image puts them" || fail "session-loop sources session-tree-lib.sh"

[ -f "$BASE/.dockerignore" ] && has "$BASE/.dockerignore" Dockerfile && has "$BASE/.dockerignore" .dockerignore \
  && ok "agent-base/.dockerignore lists Dockerfile and .dockerignore" || fail "agent-base/.dockerignore"
stage "$BASE_DF" agent-base | grep -E 'for t in go npm yarn pnpm npx pytest mvn tsc vitest jest cargo; do ln -s heavy-job-shim' >/dev/null \
  && ok "agent-base links the heavy-tool shims" || fail "shim links in agent-base"
in_stage "$BASE_DF" agent-base 'ENV MALLOC_ARENA_MAX=2' \
  && ok "agent-base caps glibc malloc arenas for every agent process" || fail "ENV MALLOC_ARENA_MAX=2 in agent-base"
if grep -E 'heavy-job-shim|system_prompt' "$CC_DF" >/dev/null 2>&1; then fail "claude-code has no shim or system prompt"; else ok "claude-code has no shim or system prompt"; fi

echo "== files images write only root-owned paths under /usr/local"
# Copying a files image onto a base gives each directory in it the files image's owner and mode, so a
# path outside /usr/local, or a --chown, would change a base directory such as $HOME in every image.
for spec in "$BASE_DF agent-base-files" "$CC_DF claude-code-files"; do
  set -- $spec
  copies="$(stage "$1" "$2" | grep '^COPY ' || true)"
  [ -n "$copies" ] && ok "$2 copies files" || fail "$2 copies nothing"
  bad="$(printf '%s\n' "$copies" | grep -v -E ' /usr/local/[^ ]+$' || true)"
  [ -z "$bad" ] && ok "$2 copies only to /usr/local/" || fail "$2 copies outside /usr/local/: $bad"
  if printf '%s\n' "$copies" | grep -e '--chown' >/dev/null; then fail "$2 uses no --chown"; else ok "$2 uses no --chown"; fi
  if stage "$1" "$2" | grep -E '^(RUN|ADD|USER|ENV|WORKDIR) ' >/dev/null; then fail "$2 holds only COPY"; else ok "$2 holds only COPY"; fi
done

echo "== claude-code/Dockerfile"
[ "$(froms "$CC_DF")" = "$(printf 'FROM ${AGENT_BASE_FILES_IMAGE} AS claude-code-files\nFROM ${AGENT_BASE_IMAGE} AS claude-code-base\nFROM claude-code-base AS claude-code')" ] \
  && ok "stages: claude-code-files, claude-code-base, then claude-code last" || fail "claude-code stages ($(froms "$CC_DF" | tr '\n' ';'))"
first_from="$(grep -n -m1 '^FROM ' "$CC_DF" | cut -d: -f1 || true)"
for a in 'ARG AGENT_BASE_IMAGE=registry.choruskube.com/agent-base:latest' 'ARG AGENT_BASE_FILES_IMAGE=registry.choruskube.com/agent-base-files:latest'; do
  n_arg="$(grep -n -x -F "$a" "$CC_DF" | head -1 | cut -d: -f1 || true)"
  [ -n "$n_arg" ] && [ -n "$first_from" ] && [ "$n_arg" -lt "$first_from" ] && ok "$a precedes the first FROM" || fail "$a before FROM"
done
in_stage "$CC_DF" claude-code-base 'ARG CLAUDE_CODE_VERSION=2.1.281' && ok "CLAUDE_CODE_VERSION pinned in claude-code-base" || fail "CLAUDE_CODE_VERSION pin"
n_env="$(stage "$CC_DF" claude-code-base | grep -c '^ENV CLAUDE_CODE_' || true)"
[ "$n_env" = 4 ] && ok "4 ENV CLAUDE_CODE_* lines in claude-code-base" || fail "ENV CLAUDE_CODE_* count $n_env"
in_stage "$CC_DF" claude-code-base 'COPY --chown=agent:agent skills/ /home/agent/.claude/skills/' && ok "skills copied by claude-code-base" || fail "skills copy"
for f in quota-lib.sh repo-session-lib.sh agent-runtime-claude-code; do
  in_stage "$CC_DF" claude-code-files "COPY --chmod=0755 $f /usr/local/bin/$f" && ok "$f shipped by claude-code-files, executable" || fail "$f shipped by claude-code-files"
done
[ -x "$CC/agent-runtime-claude-code" ] && ok "adapter is executable in the tree" || fail "adapter mode"
if grep -E '^(ENTRYPOINT|CMD) |entrypoint\.sh' "$CC_DF" >/dev/null 2>&1; then fail "claude-code neither copies the driver nor declares an ENTRYPOINT"; else ok "claude-code neither copies the driver nor declares an ENTRYPOINT"; fi
in_stage "$CC_DF" claude-code-files 'COPY repo-session/ /usr/local/lib/choruskube/repo-session/' && ok "repo-session/ shipped by claude-code-files" || fail "repo-session/ copy"
in_stage "$CC_DF" claude-code-base 'USER root' && ok "claude-code-base switches to USER root for its layers" || fail "USER root"
# Between nodes the session loop restores $HOME to the image's, so the agent's hooksPath must be the image's own.
in_stage "$CC_DF" claude-code-files 'COPY --chmod=0755 git-hooks/pre-commit /usr/local/lib/choruskube/git-hooks/pre-commit' \
  && ok "claude-code-files ships the commit hook, executable" || fail "git-hooks/pre-commit copy"
in_stage "$CC_DF" claude-code-base 'RUN git config --file /home/agent/.gitconfig core.hooksPath /usr/local/lib/choruskube/git-hooks \' \
  && in_stage "$CC_DF" claude-code-base '    && chown agent:agent /home/agent/.gitconfig' \
  && ok "claude-code-base names that hook's directory as core.hooksPath in the agent's own ~/.gitconfig" || fail "core.hooksPath in ~/.gitconfig"
if grep -v '^[[:space:]]*#' "$CC_DF" | grep -E 'git config (--system|--global)|/etc/gitconfig' >/dev/null 2>&1; then fail "claude-code sets no system or root git config"; else ok "claude-code sets no system or root git config"; fi
[ -x "$CC/git-hooks/pre-commit" ] && [ "$(ls -A "$CC/git-hooks")" = pre-commit ] \
  && ok "git-hooks/ holds only pre-commit, executable in the tree" || fail "git-hooks/ contents: $(ls -A "$CC/git-hooks" 2>/dev/null | tr '\n' ' ')"

echo "== files are the last layer of every image that copies them"
# A changed layer rebuilds every layer after it; the files change several times a day.
[ "$(stage "$CC_DF" claude-code | tail -n +2)" = 'COPY --from=claude-code-files / /' ] \
  && ok "claude-code is claude-code-base plus claude-code-files and nothing else" || fail "claude-code final stage: $(stage "$CC_DF" claude-code | tr '\n' ';')"
[ "$(froms "$DEV_DF")" = "$(printf 'FROM ${AGENT_FILES_IMAGE} AS agent-files\nFROM ${BASE_AGENT_IMAGE}')" ] \
  && ok "choruskube-dev: agent-files stage, then FROM \${BASE_AGENT_IMAGE}" || fail "choruskube-dev stages ($(froms "$DEV_DF" | tr '\n' ';'))"
has "$DEV_DF" 'ARG BASE_AGENT_IMAGE=registry.choruskube.com/claude-code-base:latest' \
  && has "$DEV_DF" 'ARG AGENT_FILES_IMAGE=registry.choruskube.com/claude-code-files:latest' \
  && ok "choruskube-dev defaults to claude-code-base and claude-code-files" || fail "choruskube-dev ARG defaults"
dev_after="$(grep -v '^[[:space:]]*\(#\|$\)' "$DEV_DF" | awk 'f { print } $0 == "COPY --from=agent-files / /" { f = 1 }')"
grep -x -F 'COPY --from=agent-files / /' "$DEV_DF" >/dev/null && [ "$dev_after" = 'USER 1000' ] \
  && ok "choruskube-dev copies the files last, then only sets USER 1000" || fail "choruskube-dev after the files copy: $(printf '%s' "$dev_after" | tr '\n' ';')"

echo "== no file in both directories"
dups=""
for f in $(ls -A "$BASE"); do
  case "$f" in Dockerfile | .dockerignore | test) continue ;; esac
  [ -e "$CC/$f" ] && dups="$dups $f"
done
[ -z "$dups" ] && ok "no shared file names" || fail "in both:$dups"

echo "== build order: each parent before its children"
ROOT="$(cd "$BASE/../.." && pwd)"
BAKE="$ROOT/docker-bake.hcl"
# block <file> <target>: the body of one bake target.
block() { awk -v t="target \"$2\"" 'index($0, t) == 1 { on = 1 } on { print } on && /^}/ { exit }' "$1"; }
for t in agent-base agent-base-files; do
  b="$(block "$BAKE" "$t")"
  case "$b" in *'context   = "${CORE_ROOT}/agent-images/agent-base"'*) ok "bake: $t has agent-base's context" ;; *) fail "bake: $t context" ;; esac
  case "$b" in *"target    = \"$t\""*) ok "bake: $t builds stage $t" ;; *) fail "bake: $t stage" ;; esac
done
# binds <target> <arg> <bound-target>: the arg's value is a context key, and that key maps to
# target:<bound-target> in the same block, so two args cannot swap their contexts unnoticed.
binds() {
  local b val
  b="$(block "$BAKE" "$1")"
  val="$(printf '%s\n' "$b" | sed -n -E "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*\"([^\"]+)\".*/\1/p" | head -1)"
  [ -n "$val" ] && printf '%s\n' "$b" | grep -E "^[[:space:]]*\"$val\"[[:space:]]*=[[:space:]]*\"target:$3\"" >/dev/null
}
binds claude-code-files AGENT_BASE_FILES_IMAGE agent-base-files && ok "bake: claude-code-files on target:agent-base-files" || fail "bake: claude-code-files binding"
binds claude-code-base AGENT_BASE_IMAGE agent-base && ok "bake: claude-code-base on target:agent-base" || fail "bake: claude-code-base binding"
binds claude-code AGENT_BASE_IMAGE agent-base && binds claude-code AGENT_BASE_FILES_IMAGE agent-base-files \
  && ok "bake: claude-code on target:agent-base and target:agent-base-files" || fail "bake: claude-code bindings"
binds choruskube-dev BASE_AGENT_IMAGE claude-code-base && binds choruskube-dev AGENT_FILES_IMAGE claude-code-files \
  && ok "bake: choruskube-dev on target:claude-code-base and target:claude-code-files" || fail "bake: choruskube-dev bindings"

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
  files_n="$(grep -n -e '--target agent-base-files' "$ROOT/$sc" | head -1 | cut -d: -f1 || true)"
  base_n="$(grep -n '/agent-base"' "$ROOT/$sc" | grep -v -e '--target' | head -1 | cut -d: -f1 || true)"
  cc_n="$(grep -n '/claude-code"' "$ROOT/$sc" | grep -v -e '--target' | head -1 | cut -d: -f1 || true)"
  [ -n "$files_n" ] && [ -n "$base_n" ] && [ -n "$cc_n" ] && [ "$files_n" -lt "$cc_n" ] && [ "$base_n" -lt "$cc_n" ] \
    && ok "$sc builds agent-base-files and agent-base before claude-code" || fail "$sc order (files=$files_n base=$base_n cc=$cc_n)"
  cmd="$(cmd_of "$ROOT/$sc" '/claude-code"' | grep -v -e 'claude-code-e2e' -e '--target' | head -1 || true)"
  case "$cmd" in *AGENT_BASE_IMAGE=*AGENT_BASE_FILES_IMAGE=*) ok "$sc passes both base args to the claude-code build" ;; *) fail "$sc claude-code build lacks AGENT_BASE_IMAGE/AGENT_BASE_FILES_IMAGE" ;; esac
done
dev_cmd="$(cmd_of "$ROOT/scripts/build-agent-images.sh" '/choruskube-dev"' | head -1 || true)"
case "$dev_cmd" in *'BASE_AGENT_IMAGE=$AGENT_BASE_IMAGE'*'AGENT_FILES_IMAGE=$AGENT_FILES_IMAGE'*) ok "build-agent-images.sh builds choruskube-dev on claude-code-base and claude-code-files" ;; *) fail "build-agent-images.sh choruskube-dev args" ;; esac
WF="$ROOT/.github/workflows/build-images.yml"
filter="$(awk '/^            claude-code:$/ { on = 1; next } on && /^            [a-z-]+:$/ { exit } on { print }' "$WF")"
case "$filter" in *"'agent-images/agent-base/**'"*) ok "workflow: claude-code filter lists agent-base" ;; *) fail "workflow: claude-code filter lacks agent-base" ;; esac
has "$WF" '          targets: agent-base,agent-base-files,claude-code-base,claude-code-files,claude-code' && ok "workflow: bakes the agent images and their halves" || fail "workflow bake targets"
for img in agent-base agent-base-files claude-code-base claude-code-files claude-code; do
  has "$WF" "            $img.tags=\${{ env.PUBLIC_REGISTRY }}/$img:latest" && has "$WF" "            $img.tags=\${{ env.PUBLIC_REGISTRY }}/$img:\${{ github.sha }}" \
    && ok "workflow: publishes $img latest and sha tags" || fail "workflow $img tags"
done

has "$WF" '          targets: choruskube-dev' && has "$WF" '            choruskube-dev.tags=${{ env.PUBLIC_REGISTRY }}/choruskube-dev:latest' \
  && ok "workflow: bakes and publishes choruskube-dev" || fail "workflow choruskube-dev target/tags"

# The mock runtime is a test addition: only the e2e image may carry it.
if ! grep -q 'agent-runtime-mock' "$ROOT/agent-images/claude-code/Dockerfile"; then ok "production claude-code Dockerfile does not install agent-runtime-mock"; else fail "production Dockerfile installs agent-runtime-mock"; fi
if grep -q 'agent-runtime-mock' "$ROOT/agent-images/claude-code-e2e/Dockerfile"; then ok "e2e Dockerfile installs agent-runtime-mock"; else fail "e2e Dockerfile lacks agent-runtime-mock"; fi

# Story-run prompts name a Task branch choruskube-run-<run id>-task-<task id>; the Worker's branch clean-up lists by that prefix.
SP="$ROOT/agent-images/agent-base/system_prompt.md"
if grep -q -F 'Story runs: Task worktrees and branches' "$SP" && grep -q -F -e '-b choruskube-run-<run id>-task-<task id> HEAD' "$SP" \
  && grep -q -F '/workspace/worktrees/<clone dir>/<task id>' "$SP" \
  && grep -q -F 'git -C <clone> fetch origin <task branch>:<task branch>' "$SP"; then
  ok "system prompt fixes the Task branch and worktree names, and how a later node re-creates a worktree"
else
  fail "system prompt Task branch/worktree names"
fi

if ! grep -q -F 'update-task-status --status' "$SP"; then ok "system prompt names no retired update-task-status --status form"; else fail "system prompt still names update-task-status --status"; fi

echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
