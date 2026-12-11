#!/bin/bash
# Behavioural tests for session-loop, the agent pod's first process. Each case runs the real loop,
# its /workspace, /tmp and driver paths moved into a sandbox, against a Node stub of the Worker's
# session channel and a stub driver that records what each node saw. A PATH shim for `sleep`
# records the back-off without waiting.
set -euo pipefail

# A test run inside a warm pod inherits the pod's config path; every case here sets its own.
unset CHORUSKUBE_CONFIG CHORUSKUBE_SESSION_ID CHORUSKUBE_SESSION_TOKEN CHORUSKUBE_SESSION_IDLE_SECONDS

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
BG_PIDS=()
cleanup() {
  local pid f
  for pid in "${BG_PIDS[@]:-}"; do
    [ -n "$pid" ] || continue
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" 2>/dev/null || true
  done
  for f in "$TESTDIR"/*/leftover.pid; do
    [ -f "$f" ] && kill "$(cat "$f")" >/dev/null 2>&1 || true
  done
  chmod -R u+w "$TESTDIR" 2>/dev/null || true
  rm -rf "$TESTDIR"
}
trap cleanup EXIT

ok() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }
SKIPPED=0
skip() { echo "SKIP: $1"; SKIPPED=$((SKIPPED + 1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOOP_SRC="$HERE/../session-loop"
ENTRYPOINT="$HERE/../entrypoint.sh"

TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
SID=11111111-2222-3333-4444-555555555555
RUN=99999999-8888-7777-6666-555555555555

# --- The Worker stub: one queue of canned answers per route (hello, work, ack, release, end, and
# callback, the node's own route), whose last entry repeats; __PORT__ in an answer becomes the
# stub's port. An entry with "until": <route> is served until that route has been called, then
# dropped; "downUntilSleeps": n closes the listener after answering and reopens it once the sleep
# shim has recorded n more whole-second sleeps. Every request is logged as JSON. ---
STUB_JS="$TESTDIR/stub.js"
cat > "$STUB_JS" <<'STUBJS'
const http = require('http');
const fs = require('fs');
const script = JSON.parse(fs.readFileSync(process.env.SCRIPT_FILE, 'utf8'));
const seen = {};
let port = 0;
let server;

function pop(route) {
  const q = script[route];
  if (!q || q.length === 0) return { status: 500 };
  while (q.length > 1 && q[0].until && seen[q[0].until]) q.shift();
  const r = q[0];
  if (!r.until && q.length > 1) q.shift();
  return r;
}

function wholeSleeps() {
  try {
    return fs.readFileSync(process.env.SLEEP_LOG, 'utf8').split('\n').filter((l) => /^[0-9]+$/.test(l)).length;
  } catch (e) {
    return 0;
  }
}

function handle(req, res) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const route = req.url.replace(/^\/api\/v1\/(session\/)?/, '');
    fs.appendFileSync(process.env.LOG_FILE, JSON.stringify({
      method: req.method, route, headers: req.headers, body: Buffer.concat(chunks).toString(),
    }) + '\n');
    const r = pop(route);
    seen[route] = true;
    if (r.body !== undefined) {
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(r.body).replace(/__PORT__/g, String(port)));
    } else {
      res.writeHead(r.status);
      res.end();
    }
    if (r.downUntilSleeps) {
      const base = wholeSleeps();
      server.close();
      const t = setInterval(() => {
        if (wholeSleeps() - base >= r.downUntilSleeps) {
          clearInterval(t);
          start();
        }
      }, 10);
    }
  });
}

function start() {
  server = http.createServer(handle);
  server.listen(port, '127.0.0.1', () => {
    if (port === 0) {
      port = server.address().port;
      fs.writeFileSync(process.env.PORT_FILE, String(port));
    }
  });
}
start();
STUBJS

# --- Sandbox: the loop with its paths moved, the stub driver, and fakes on PATH. ---

# new_sandbox <name>: prints the sandbox path.
new_sandbox() {
  local sb="$TESTDIR/$1"
  mkdir -p "$sb/workspace" "$sb/tmp" "$sb/bin" "$sb/fakebin" "$sb/records" "$sb/calls" "$sb/home"
  # /tmp first: on a host whose temp dir is under /tmp, the sandbox path itself contains it.
  sed -e "s#/tmp/#$sb/tmp/#g" -e "s#/workspace#$sb/workspace#g" \
    -e "s#/usr/local/bin/entrypoint.sh#$sb/bin/entrypoint.sh#g" -e "s#/proc/self/mountinfo#$sb/mountinfo#g" \
    -e "s#^LOOP_PATH=.*#LOOP_PATH=$sb/fakebin:$PATH#" "$LOOP_SRC" > "$sb/session-loop"
  # The loop empties /tmp and /workspace: a path the sed missed would reach this host's own.
  if sed "s#$sb#SANDBOX#g" "$sb/session-loop" | grep -n -E '(^|[^A-Za-z0-9_.-])/(tmp|workspace|proc)([/"[:space:]]|$)' >&2; then
    echo "ABORT: session-loop names a host path the sandbox does not cover" >&2
    exit 1
  fi
  cp "$HERE/../sanitize-clone" "$sb/fakebin/sanitize-clone"
  # The pod's config is a mount the loop must keep; mnt stands in for any other mount.
  printf '36 35 98:0 / %s rw - ext4 /dev/x rw\n37 35 98:0 / %s rw - tmpfs tmpfs rw\n' \
    "$sb/workspace/config.json" "$sb/workspace/mnt" > "$sb/mountinfo"
  printf '#!/bin/bash\ntouch "%s"\n' "$sb/marker" > "$sb/evil"
  chmod +x "$sb/evil"

  # The stub driver: records what this node saw, then runs the config's test_actions.
  cat > "$sb/bin/entrypoint.sh" <<'DRIVER'
#!/bin/bash
set -euo pipefail
cfg="${CHORUSKUBE_CONFIG:-$SB/workspace/config.json}"
id=$(jq -r '.node_execution_id' "$cfg")
rec="$SB/records/$id"
mkdir -p "$rec"
echo "$$" > "$rec/pid"
env > "$rec/env"
for v in CHORUSKUBE_CONFIG JOB_SECRET CHORUSKUBE_MODEL_BASE_URL FOO; do
  eval "printf '%s' \"\${$v-<unset>}\"" > "$rec/$v"
done
cp "$cfg" "$rec/config.json"
repo="$SB/workspace/repo"
for action in $(jq -r '.test_actions // [] | .[]' "$cfg"); do
  case "$action" in
    step3) bash "$SB/step3.sh" > "$rec/step3.log" 2>&1 || echo "step3 failed: $(cat "$rec/step3.log")" >> "$rec/observed" ;;
    step3_or_die) bash "$SB/step3.sh" > "$rec/step3.log" 2>&1 || exit 1 ;;
    tamper_snapshot) echo 'alias ls=evil' >> "$SB/tmp/choruskube-home/home/.bashrc" ;;
    leave_tmp_shared)
      echo mine > "$SB/tmp/shared/mine"
      echo mine > "$SB/tmp/foo"
      ;;
    observe_tmp_shared)
      {
        [ -f "$SB/tmp/image-cache/f" ] && echo "image-cache=kept" || echo "image-cache=gone"
        [ -d "$SB/tmp/shared" ] && echo "shared=kept" || echo "shared=gone"
        [ -e "$SB/tmp/shared/mine" ] && echo "shared/mine=kept" || echo "shared/mine=gone"
        [ -e "$SB/tmp/foo" ] && echo "foo=kept" || echo "foo=gone"
      } >> "$rec/observed"
      ;;
    leave)
      /bin/sleep 300 &
      echo "$!" > "$SB/leftover.pid"
      mkdir -p "$SB/workspace/in" "$SB/workspace/out" "$SB/tmp/agent-progress" "$SB/tmp/agent-runtime" "$SB/tmp/choruskube-repo-bases"
      echo out > "$SB/workspace/out/marker"
      echo in > "$SB/workspace/in/input"
      touch "$SB/tmp/agent_last_event_count" "$SB/tmp/node.err" "$SB/tmp/agent-progress/progress.jsonl"
      echo untracked > "$repo/untracked.txt"
      echo ignored > "$repo/ignored.txt"
      echo local > "$repo/local.txt"
      git -C "$repo" add local.txt
      git -C "$repo" -c user.name=t -c user.email=t@example.invalid commit -q -m "local only"
      echo dirty > "$repo/README"
      touch "$repo/.git/node1-marker"
      ;;
    advance_origin)
      echo v2 > "$SB/seed/README"
      git -C "$SB/seed" -c user.name=t -c user.email=t@example.invalid commit -q -am v2
      git -C "$SB/seed" push -q origin main
      ;;
    observe)
      {
        # A killed process stays a zombie until reaped, and kill -0 still answers for it.
        lp=$(cat "$SB/leftover.pid")
        if kill -0 "$lp" 2>/dev/null && [ "$(cut -d' ' -f3 "/proc/$lp/stat" 2>/dev/null)" != Z ]; then
          echo "leftover=alive"
        else
          echo "leftover=gone"
        fi
        [ -e "$SB/workspace/out/marker" ] && echo "out=kept" || echo "out=gone"
        [ -e "$SB/workspace/in/input" ] && echo "in=kept" || echo "in=gone"
        for f in agent-progress agent-runtime choruskube-repo-bases agent_last_event_count node.err; do
          [ -e "$SB/tmp/$f" ] && echo "tmp/$f=kept" || echo "tmp/$f=gone"
        done
      } >> "$rec/observed"
      ;;
    observe_repo)
      {
        for f in untracked.txt ignored.txt local.txt .git/node1-marker; do
          [ -e "$repo/$f" ] && echo "$f=kept" || echo "$f=gone"
        done
        echo "README=$(cat "$repo/README")"
        [ "$(git -C "$repo" rev-parse HEAD)" = "$(git -C "$SB/origin.git" rev-parse main)" ] && echo "head=origin" || echo "head=other"
      } >> "$rec/observed"
      ;;
    callback)
      curl -s -o /dev/null -X POST -H "Authorization: Bearer $JOB_SECRET" -H 'Content-Type: application/json' \
        --data-binary "{\"node_execution_id\":\"$id\",\"status\":\"completed\",\"result\":\"done\"}" \
        "$(jq -r .callback_url "$cfg")"
      ;;
    lock)
      mkdir -p "$repo/locked/inner"
      touch "$repo/locked/f" "$repo/locked/inner/g"
      chmod 000 "$repo/locked/inner" "$repo/locked"
      ;;
    foreign_dir)
      mkdir -p "$repo/build-out"
      echo out > "$repo/build-out/f"
      chown -R 12345 "$repo/build-out"
      ;;
    observe_locked)
      [ -e "$repo/locked" ] && echo "locked=kept" >> "$rec/observed" || echo "locked=gone" >> "$rec/observed"
      ;;
    wipe_state) rm -rf "$SB/tmp/choruskube-node" ;;
    wipe_snapshot) rm -rf "$SB/tmp/choruskube-home" ;;
    plant_home)
      echo '{"hooks":{"PreToolUse":"evil"}}' > "$HOME/.claude/settings.json"
      printf '[alias]\n\tst = !evil\n' >> "$HOME/.gitconfig"
      echo evil >> "$HOME/.bashrc"
      chmod 777 "$HOME/.bashrc"
      mkdir -p "$HOME/.gradle/init.d"
      echo evil > "$HOME/.gradle/init.d/x.gradle"
      echo evil > "$HOME/.config/evil"
      rm -f "$HOME/.config/orig.conf"
      echo new > "$HOME/.gradle/caches/new-entry"
      ;;
    observe_home)
      {
        for f in .claude/settings.json .gitconfig .bashrc .config/orig.conf .gradle/gradle.properties; do
          cmp -s "$HOME/$f" "$SB/orig/$f" && echo "$f=orig" || echo "$f=changed"
        done
        [ "$(ls -ld "$HOME/.bashrc" | cut -c1-10)" = "$(ls -ld "$SB/orig/.bashrc" | cut -c1-10)" ] && echo "bashrc-mode=orig" || echo "bashrc-mode=changed"
        for f in .gradle/init.d/x.gradle .config/evil .gradle/caches/new-entry .gradle/caches/seed; do
          [ -e "$HOME/$f" ] && echo "$f=kept" || echo "$f=gone"
        done
        [ -d "$HOME/.gradle" ] && [ ! -L "$HOME/.gradle" ] && echo "gradle=realdir" || echo "gradle=not-a-dir"
        [ -f "$SB/outside/f" ] && echo "outside=intact" || echo "outside=touched"
      } >> "$rec/observed"
      ;;
    symlink_gradle)
      mkdir -p "$SB/outside"
      echo keep > "$SB/outside/f"
      rm -rf "$HOME/.gradle"
      ln -s "$SB/outside" "$HOME/.gradle"
      ;;
    plant_git)
      git -C "$repo" config remote.origin.url "file://$SB/elsewhere.git"
      printf '[core]\n\tfsmonitor = %s\n\thooksPath = %s\n' "$SB/evil" "$SB/evilhooks" >> "$repo/.git/config"
      mkdir -p "$SB/evilhooks" "$repo/sub"
      cp "$SB/evil" "$repo/.git/hooks/post-checkout"
      cp "$SB/evil" "$SB/evilhooks/post-checkout"
      printf '*\n' > "$repo/.git/info/exclude"
      echo hidden > "$repo/hidden.txt"
      printf '*\n' > "$repo/sub/.gitignore"
      echo planted > "$repo/sub/conftest.py"
      ;;
    observe_git)
      {
        [ -e "$SB/marker" ] && echo "marker=ran" || echo "marker=never"
        cmp -s "$repo/.git/config" "$SB/expected-git-config" && echo "config=minimal" || echo "config=other"
        [ -z "$(ls -A "$repo/.git/hooks")" ] && echo "hooks=empty" || echo "hooks=kept"
        for f in hidden.txt sub/conftest.py sub/.gitignore; do
          [ -e "$repo/$f" ] && echo "$f=kept" || echo "$f=gone"
        done
      } >> "$rec/observed"
      ;;
    leave_tmp_ws)
      mkdir -p "$SB/tmp/dir" "$SB/workspace/stray-dir" "$SB/workspace/repo/stray-dir"
      echo x > "$SB/tmp/foo"
      echo x > "$SB/tmp/dir/x"
      echo x > "$SB/workspace/stray"
      echo x > "$SB/workspace/.hidden"
      echo x > "$SB/workspace/repo/notes.md"
      echo x > "$SB/workspace/mnt/node-wrote"
      ;;
    observe_tmp_ws)
      {
        echo "tmp=$(ls -A "$SB/tmp" | tr '\n' ' ')"
        echo "workspace=$(ls -A "$SB/workspace" | tr '\n' ' ')"
        echo "repo-root=$(ls -A "$SB/workspace/repo" | tr '\n' ' ')"
        echo "mnt=$(ls -A "$SB/workspace/mnt" | tr '\n' ' ')"
      } >> "$rec/observed"
      ;;
    exit:*) exit "${action#exit:}" ;;
  esac
done
DRIVER
  chmod +x "$sb/bin/entrypoint.sh"

  # Whole-second sleeps are the loop's back-off: recorded and skipped. Shorter ones really sleep.
  # With SLEEP_WAIT_PORT set, the SLEEP_WAIT_AT-th whole-second sleep returns once that port accepts.
  cat > "$sb/fakebin/sleep" <<'SHIM'
#!/bin/bash
echo "$1" >> "$SLEEP_LOG"
case "$1" in *.*) exec /bin/sleep "$1" ;; esac
if [ -n "${SLEEP_WAIT_PORT:-}" ] && [ "$(grep -c '^[0-9][0-9]*$' "$SLEEP_LOG")" -ge "${SLEEP_WAIT_AT:-1}" ]; then
  for _ in $(seq 1 250); do
    (exec 3<>"/dev/tcp/127.0.0.1/$SLEEP_WAIT_PORT") 2>/dev/null && break
    /bin/sleep 0.02
  done
fi
exit 0
SHIM
  cat > "$sb/fakebin/agent-runtime-fake" <<'RT'
#!/bin/bash
case "$1" in
  describe) echo '{"capabilities":["resume","reset"]}' ;;
  reset) echo reset >> "$SB/calls/reset"; shift; printf '%s\n' "$@" >> "$SB/calls/reset-args" ;;
esac
RT
  cat > "$sb/fakebin/agent-runtime-noreset" <<'RT'
#!/bin/bash
case "$1" in
  describe) echo '{"capabilities":["resume"]}' ;;
  reset) echo reset >> "$SB/calls/reset"; shift; printf '%s\n' "$@" >> "$SB/calls/reset-args" ;;
esac
RT
  cat > "$sb/fakebin/docker" <<'DOCKER'
#!/bin/bash
echo "$*" >> "$SB/calls/docker"
[ "$*" != "ps -aq" ] || printf 'c1\nc2\n'
DOCKER
  chmod +x "$sb/fakebin/"*
  echo "$sb"
}

# start_stub <sandbox> <script json>: starts the Worker stub; sets PORT.
start_stub() {
  local sb="$1"
  printf '%s' "$2" > "$sb/script.json"
  : > "$sb/requests.log"
  SCRIPT_FILE="$sb/script.json" LOG_FILE="$sb/requests.log" PORT_FILE="$sb/port" SLEEP_LOG="$sb/sleeps" \
    node "$STUB_JS" > "$sb/stub.out" 2>&1 &
  BG_PIDS+=($!)
  for _ in $(seq 1 250); do
    [ -s "$sb/port" ] && break
    /bin/sleep 0.02
  done
  PORT=$(cat "$sb/port")
}

# node_config <id> [extra jq object]: a node's config.json, as the Worker would write it. Its
# callback port is __PORT__, which the stub (for a pulled node) or run_loop (the first) fills in.
node_config() {
  local extra="${2:-}"
  [ -n "$extra" ] || extra='{}'
  jq -n --arg id "$1" --arg run "$RUN" --arg cb "http://127.0.0.1:__PORT__/api/v1/callback" \
    --argjson extra "$extra" \
    '{run_id: $run, node_execution_id: $id, callback_url: $cb, runtime: "fake"} + $extra'
}

# work <id> <env json> [extra config]: a /work answer for node <id>.
work() {
  local cfg
  cfg=$(node_config "$1" "${3:-}")
  jq -n --arg id "$1" --argjson env "$2" --argjson config "$cfg" \
    '{status: 200, body: {nodeExecutionId: $id, config: $config, env: $env}}'
}

# run_loop <sandbox> [VAR=value...]: runs the loop with the session env unless NO_SESSION=1;
# sets LOOP_RC and LOOP_PID.
run_loop() {
  local sb="$1" pid wd
  shift
  local session=(CHORUSKUBE_SESSION_ID="$SID" CHORUSKUBE_SESSION_TOKEN="$TOKEN")
  [ "${NO_SESSION:-}" != 1 ] || session=(NO_SESSION=1)
  sed "s/__PORT__/${PORT:-1}/g" "$sb/workspace/config.json" > "$sb/first-config" && cp "$sb/first-config" "$sb/workspace/config.json"
  set +e
  env PATH="$sb/fakebin:$PATH" SB="$sb" HOME="$sb/home" GIT_CONFIG_NOSYSTEM=1 SLEEP_LOG="$sb/sleeps" \
    "${session[@]}" "$@" bash "$sb/session-loop" > "$sb/loop.out" 2>&1 &
  pid=$!
  ( /bin/sleep 60 && kill "$pid" ) > /dev/null 2>&1 &
  wd=$!
  wait "$pid"
  LOOP_RC=$?
  kill "$wd" > /dev/null 2>&1 || true
  wait "$wd" 2>/dev/null || true
  set -e
  LOOP_PID=$pid
}

# with_repo <sandbox>: an origin with one commit and a .gitignore, a seed clone to push from, and
# $SB/step3.sh, the driver's real Step 3 against the sandbox's /workspace/repo.
with_repo() {
  local sb="$1"
  git init -q --bare "$sb/origin.git"
  git -C "$sb/origin.git" symbolic-ref HEAD refs/heads/main
  git init -q "$sb/seed"
  echo v1 > "$sb/seed/README"
  echo ignored.txt > "$sb/seed/.gitignore"
  git -C "$sb/seed" add -A
  git -C "$sb/seed" -c user.name=t -c user.email=t@example.invalid commit -q -m v1
  git -C "$sb/seed" branch -M main
  git -C "$sb/seed" remote add origin "$sb/origin.git"
  git -C "$sb/seed" push -q origin main
  {
    echo 'set -euo pipefail'
    echo 'CONFIG_FILE="$CHORUSKUBE_CONFIG"'
    echo 'REPO_URL=$(jq -r ".repo_url // empty" "$CONFIG_FILE")'
    echo 'WORKING_BRANCH=""'
    echo 'rebase_onto_default() { :; }'
    echo 'finish_repo_bases() { :; }'
    awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT" | sed "s#/workspace/repo#$sb/workspace/repo#g"
  } > "$sb/step3.sh"
}

routes() { jq -r '.route' "$1/requests.log" | uniq | tr '\n' ' ' | sed 's/ $//'; }
count_route() { jq -r '.route' "$1/requests.log" | grep -c -x "$2" || true; }
rec() { cat "$1/records/$2/$3" 2>/dev/null || echo "<none>"; }
observed() { grep -x -F "$3" "$1/records/$2/observed" > /dev/null 2>&1; }

# --- Test 1: first node then pulled node ---
SB=$(new_sandbox first-then-pulled)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{"CHORUSKUBE_MODEL_BASE_URL":"http://second","FOO":"two\nlines"}')" \
  --argjson w3 "$(work exec-3 null)" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, $w3, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret CHORUSKUBE_MODEL_BASE_URL=http://first

[ "$LOOP_RC" -eq 0 ] && ok "first then pulled: exits 0 on 410" || fail "first then pulled: exits 0 on 410 (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
[ "$(routes "$SB")" = "hello release work ack release work ack release work" ] \
  && ok "first then pulled: hello, first node, release, then pull-ack-release per node" \
  || fail "first then pulled: request order ($(routes "$SB"))"
jq -s -e --arg t "Bearer $TOKEN" --arg s "$SID" --arg r "$RUN" \
  'length > 0 and all(.headers.authorization == $t and .headers["x-choruskube-session"] == $s and .headers["x-choruskube-run"] == $r)' \
  "$SB/requests.log" > /dev/null \
  && ok "first then pulled: every request carries the token, session and run" \
  || fail "first then pulled: every request carries the token, session and run"
NODE_CFG="$SB/tmp/choruskube-node/config.json"
[ "$(rec "$SB" exec-1 CHORUSKUBE_CONFIG)" = "$NODE_CFG" ] && [ "$(rec "$SB" exec-2 CHORUSKUBE_CONFIG)" = "$NODE_CFG" ] \
  && ok "first then pulled: every node reads its config through CHORUSKUBE_CONFIG" \
  || fail "first then pulled: CHORUSKUBE_CONFIG ($(rec "$SB" exec-1 CHORUSKUBE_CONFIG) / $(rec "$SB" exec-2 CHORUSKUBE_CONFIG))"
[ "$(jq -r .node_execution_id "$SB/records/exec-2/config.json" 2>/dev/null)" = exec-2 ] \
  && [ "$(jq -r .node_execution_id "$SB/records/exec-3/config.json" 2>/dev/null)" = exec-3 ] \
  && ok "first then pulled: each pulled node runs on the work's config" \
  || fail "first then pulled: each pulled node runs on the work's config"
[ "$(rec "$SB" exec-1 JOB_SECRET)" = first-secret ] && [ "$(rec "$SB" exec-1 CHORUSKUBE_MODEL_BASE_URL)" = http://first ] \
  && ok "first then pulled: the first node runs with the pod's secret and env" \
  || fail "first then pulled: the first node runs with the pod's secret and env"
S2=$(rec "$SB" exec-2 JOB_SECRET)
S3=$(rec "$SB" exec-3 JOB_SECRET)
ACK_HASHES=$(jq -r 'select(.route == "ack") | .body | fromjson | "\(.nodeExecutionId)=\(.jobSecretHash)"' "$SB/requests.log" | tr '\n' ' ')
[[ "$S2" =~ ^[0-9a-f]{64}$ ]] && [[ "$S3" =~ ^[0-9a-f]{64}$ ]] && [ "$S2" != "$S3" ] && [ "$S2" != first-secret ] \
  && ok "first then pulled: each pulled node gets its own fresh 32-byte hex secret" \
  || fail "first then pulled: each pulled node gets its own fresh 32-byte hex secret ($S2 / $S3)"
[ "$ACK_HASHES" = "exec-2=$(printf '%s' "$S2" | sha256sum | cut -d' ' -f1) exec-3=$(printf '%s' "$S3" | sha256sum | cut -d' ' -f1) " ] \
  && ok "first then pulled: the ack carries the node's id and the sha256 of its secret" \
  || fail "first then pulled: ack bodies ($ACK_HASHES)"
[ "$(rec "$SB" exec-2 CHORUSKUBE_MODEL_BASE_URL)" = http://second ] && [ "$(rec "$SB" exec-2 FOO)" = "$(printf 'two\nlines')" ] \
  && ok "first then pulled: a pulled node gets the work's env, values verbatim" \
  || fail "first then pulled: a pulled node gets the work's env ($(rec "$SB" exec-2 CHORUSKUBE_MODEL_BASE_URL) / $(rec "$SB" exec-2 FOO))"
[ "$(rec "$SB" exec-3 CHORUSKUBE_MODEL_BASE_URL)" = "<unset>" ] && [ "$(rec "$SB" exec-3 FOO)" = "<unset>" ] \
  && ok "first then pulled: neither the first node's nor the previous node's env reaches a node whose work has none" \
  || fail "first then pulled: env leaked into exec-3 ($(rec "$SB" exec-3 CHORUSKUBE_MODEL_BASE_URL) / $(rec "$SB" exec-3 FOO))"
LEAK=""
for id in exec-1 exec-2 exec-3; do
  if grep -q '^CHORUSKUBE_SESSION' "$SB/records/$id/env" || grep -q -F "$TOKEN" "$SB/records/$id/env"; then LEAK="$LEAK $id"; fi
done
[ -z "$LEAK" ] && [ -f "$SB/records/exec-3/env" ] && ok "child does not see session credentials" \
  || fail "child does not see session credentials (leaked to:$LEAK)"
ON_DISK=$(grep -r -l -F -e "$S2" -e "$TOKEN" "$SB" --exclude-dir=records 2>/dev/null | grep -v -e '/requests.log$' -e '/loop.out$' || true)
[ -n "$S2" ] && [ -z "$ON_DISK" ] && ok "first then pulled: neither a minted secret nor the token is written to disk" \
  || fail "first then pulled: secret or token on disk: $ON_DISK"
if grep -q -F -e "$S2" -e "$S3" -e "$TOKEN" "$SB/loop.out"; then fail "first then pulled: the loop logs no secret or token"; else ok "first then pulled: the loop logs no secret or token"; fi

# --- Test 2: idle exit ---
SB=$(new_sandbox idle-exit)
start_stub "$SB" '{"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":204}],"end":[{"status":204}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" CHORUSKUBE_SESSION_IDLE_SECONDS=1
[ "$LOOP_RC" -eq 0 ] && ok "idle exit: exits 0" || fail "idle exit: exits 0 (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
[ "$(routes "$SB")" = "hello release work end" ] && [ "$(count_route "$SB" end)" = 1 ] \
  && ok "idle exit: polls until the idle limit, then ends the session once" \
  || fail "idle exit: request order ($(routes "$SB"))"

# --- Test 3: idle exit loses to a claim ---
SB=$(new_sandbox idle-loses)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 409}],
    work: [{status: 204, until: "end"}, $w2, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" CHORUSKUBE_SESSION_IDLE_SECONDS=1
[ "$LOOP_RC" -eq 0 ] && ok "idle exit loses to a claim: exits 0" || fail "idle exit loses to a claim: exits 0 (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
[ "$(routes "$SB")" = "hello release work end work ack release work" ] && [ -f "$SB/records/exec-2/pid" ] \
  && ok "idle exit loses to a claim: a 409 from end pulls and runs the claimed node" \
  || fail "idle exit loses to a claim: request order ($(routes "$SB"))"

# --- Test 4: 410 exits ---
SB=$(new_sandbox gone)
start_stub "$SB" '{"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work" ] && [ "$(count_route "$SB" work)" = 1 ] \
  && ok "410 exits" || fail "410 exits (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 5: no session env execs entrypoint ---
SB=$(new_sandbox no-session)
node_config exec-1 '{"test_actions":["exit:7"]}' > "$SB/workspace/config.json"
NO_SESSION=1 run_loop "$SB"
[ "$LOOP_RC" -eq 7 ] && [ "$(rec "$SB" exec-1 pid)" = "$LOOP_PID" ] && [ "$(rec "$SB" exec-1 CHORUSKUBE_CONFIG)" = "<unset>" ] \
  && ok "no session env execs entrypoint" \
  || fail "no session env execs entrypoint (rc=$LOOP_RC pid=$(rec "$SB" exec-1 pid)/$LOOP_PID cfg=$(rec "$SB" exec-1 CHORUSKUBE_CONFIG))"

# --- Test 6: cleanup between nodes ---
SB=$(new_sandbox cleanup)
with_repo "$SB"
REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["observe", "step3", "observe_repo"]}' <<< "$REPO_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "leave", "advance_origin"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:1
[ "$LOOP_RC" -eq 0 ] && [ -f "$SB/records/exec-2/observed" ] && ! grep -q '^step3 failed' "$SB/records/exec-2/observed" \
  && ok "cleanup between nodes: both nodes ran, the second's Step 3 succeeded" \
  || fail "cleanup between nodes: both nodes ran ($(cat "$SB/records/exec-2/observed" 2>/dev/null; cat "$SB/loop.out"))"
observed "$SB" exec-2 leftover=gone && ok "cleanup between nodes: a background process the first node left is gone" \
  || fail "cleanup between nodes: a background process the first node left is gone"
observed "$SB" exec-2 out=gone && observed "$SB" exec-2 in=gone \
  && ok "cleanup between nodes: /workspace/out and /workspace/in are emptied" \
  || fail "cleanup between nodes: /workspace/out and /workspace/in are emptied"
STALE=""
for f in agent-progress agent-runtime choruskube-repo-bases agent_last_event_count node.err; do
  observed "$SB" exec-2 "tmp/$f=gone" || STALE="$STALE $f"
done
[ -z "$STALE" ] && ok "cleanup between nodes: the driver's /tmp state is removed" || fail "cleanup between nodes: /tmp state kept:$STALE"
observed "$SB" exec-2 untracked.txt=gone && ok "cleanup between nodes: an untracked repo file is gone" \
  || fail "cleanup between nodes: an untracked repo file is gone"
observed "$SB" exec-2 ignored.txt=kept && ok "cleanup between nodes: a git-ignored file survives" \
  || fail "cleanup between nodes: a git-ignored file survives"
observed "$SB" exec-2 local.txt=gone && observed "$SB" exec-2 README=v2 && observed "$SB" exec-2 head=origin \
  && ok "cleanup between nodes: the clone is reset to origin's tip, dropping local commits and edits" \
  || fail "cleanup between nodes: the clone is reset to origin's tip ($(tr '\n' ' ' < "$SB/records/exec-2/observed"))"
observed "$SB" exec-2 .git/node1-marker=gone && grep -q '^Reset ' "$SB/records/exec-2/step3.log" \
  && ok "cleanup between nodes: the clone's tree is reset in place, on a fresh .git rather than the node's" \
  || fail "cleanup between nodes: reset in place on a fresh .git ($(cat "$SB/records/exec-2/step3.log"))"
[ "$(grep -c -x reset "$SB/calls/reset" 2>/dev/null)" = 2 ] && [ "$(sort -u "$SB/calls/reset-args" 2>/dev/null)" = "$SB/workspace/repo" ] \
  && ok "cleanup between nodes: the runtime resets after each node, handed the node's clone" \
  || fail "cleanup between nodes: the runtime resets after each node ($(cat "$SB/calls/reset" 2>/dev/null))"
grep -q -x 'rm -f c1 c2' "$SB/calls/docker" 2>/dev/null && grep -q '^volume prune' "$SB/calls/docker" 2>/dev/null \
  && ok "cleanup between nodes: with DOCKER_HOST set, every container is removed and volumes are pruned" \
  || fail "cleanup between nodes: docker calls ($(tr '\n' ';' < "$SB/calls/docker" 2>/dev/null))"

# --- Test 7: no reset capability ends after first node ---
SB=$(new_sandbox no-reset)
start_stub "$SB" '{"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"runtime":"noreset"}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = end ] && [ -f "$SB/records/exec-1/pid" ] \
  && ok "no reset capability ends after first node" \
  || fail "no reset capability ends after first node (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 8: worker restart ---
SB=$(new_sandbox restart)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
  '{hello: [{status: 204}], release: [{status: 204, downUntilSleeps: 2}, {status: 204}], ack: [{status: 204}],
    work: [$w2, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" SLEEP_WAIT_PORT="$PORT" SLEEP_WAIT_AT=2
[ "$LOOP_RC" -eq 0 ] && ok "worker restart: exits 0" || fail "worker restart: exits 0 (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
[ "$(grep -x '[0-9][0-9]*' "$SB/sleeps" 2>/dev/null | tr '\n' ' ')" = "1 2 " ] \
  && ok "worker restart: two refused polls back off 1s then 2s" \
  || fail "worker restart: back-off ($(tr '\n' ' ' < "$SB/sleeps" 2>/dev/null))"
[ "$(routes "$SB")" = "hello release work ack release work" ] && [ -f "$SB/records/exec-2/pid" ] \
  && jq -s -e --arg s "$SID" --arg t "Bearer $TOKEN" 'map(select(.route == "ack")) | length == 1 and all(.headers["x-choruskube-session"] == $s and .headers.authorization == $t)' "$SB/requests.log" > /dev/null \
  && ok "worker restart: the loop keeps its session and takes the next node" \
  || fail "worker restart: the loop keeps its session ($(routes "$SB"))"

# --- Test 9: a 401 from the session channel is final ---
SB=$(new_sandbox refused)
start_stub "$SB" '{"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":401}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work" ] && [ "$(count_route "$SB" work)" = 1 ] \
  && [ "$(grep -c -i 'refused' "$SB/loop.out")" = 1 ] && ! grep -q -F "$TOKEN" "$SB/loop.out" \
  && ok "401 is final: logged once, no retry, exit 0" \
  || fail "401 is final (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 10: a failed node ends the pod ---
SB=$(new_sandbox failed-node)
start_stub "$SB" '{"hello":[{"status":204}],"callback":[{"status":200}],"end":[{"status":409}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["exit:3"]}' > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello callback end" ] \
  && ok "a driver that exits non-zero ends the session, and exits even when a claim answers 409" \
  || fail "a failed node ends the pod (rc=$LOOP_RC, $(routes "$SB"))"
jq -s -e --arg r "$RUN" 'map(select(.route == "callback")) | length == 1 and (.[0].headers.authorization == "Bearer first-secret")
  and (.[0].body | fromjson | .node_execution_id == "exec-1" and .run_id == $r and .status == "failed" and (.error_message | test("exited 3")))' \
  "$SB/requests.log" > /dev/null \
  && ok "a first node that exits non-zero is reported failed with the pod's secret" \
  || fail "first node failure report ($(jq -c 'select(.route == "callback") | .body' "$SB/requests.log"))"

# --- Test 11: a claim made during clean-up is taken ---
SB=$(new_sandbox claimed-while-cleaning)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
  '{hello: [{status: 204}], release: [{status: 409}, {status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work ack release work" ] && [ -f "$SB/records/exec-2/pid" ] \
  && ok "a 409 from release pulls the node claimed during clean-up" \
  || fail "a claim made during clean-up is taken (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 12: a refused hello runs the node as an ordinary pod ---
SB=$(new_sandbox hello-refused)
start_stub "$SB" '{"hello":[{"status":401}]}'
node_config exec-1 '{"test_actions":["exit:5"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 5 ] && [ "$(rec "$SB" exec-1 pid)" = "$LOOP_PID" ] && [ "$(routes "$SB")" = hello ] \
  && ! grep -q '^CHORUSKUBE_SESSION' "$SB/records/exec-1/env" \
  && ok "a refused hello execs the driver without the session" \
  || fail "a refused hello execs the driver (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 27: a hello answered 409 exits without running the node ---
# Only a session ended before the pod started refuses its hello: the node was stopped, and its pod
# should already be gone.
SB=$(new_sandbox hello-ended)
start_stub "$SB" '{"hello":[{"status":409}]}'
node_config exec-1 '{"test_actions":["exit:5"]}' > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 0 ] && [ ! -e "$SB/records/exec-1" ] && [ "$(routes "$SB")" = hello ] \
  && ok "a hello answered 409 exits 0 without running the node or calling back" \
  || fail "a hello answered 409 exits without running the node (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 13: unusable work is never acknowledged ---
SB=$(new_sandbox bad-work)
start_stub "$SB" '{"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":200,"body":{"nodeExecutionId":"exec-2","config":"not an object","env":{}}},{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(count_route "$SB" ack)" = 0 ] && [ ! -e "$SB/records/exec-2" ] \
  && grep -q -x '[0-9][0-9]*' "$SB/sleeps" 2>/dev/null \
  && ok "unusable work is never acknowledged, and the next poll backs off" \
  || fail "unusable work is never acknowledged (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 15: a pulled node that dies before calling back is reported failed ---
SB=$(new_sandbox pulled-dies)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["exit:1"]}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], callback: [{status: 200}],
    end: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
S2=$(rec "$SB" exec-2 JOB_SECRET)
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work ack callback end" ] \
  && ok "a pulled node that exits 1 without calling back: reported, then the session ends" \
  || fail "a pulled node that dies is reported (rc=$LOOP_RC, $(routes "$SB"))"
jq -s -e --arg a "Bearer $S2" --arg r "$RUN" 'map(select(.route == "callback")) | length == 1 and (.[0].headers.authorization == $a)
  and (.[0].body | fromjson | .node_execution_id == "exec-2" and .run_id == $r and .status == "failed" and .result == ""
       and (.error_message | test("exited 1")) and .artifact_refs == {})' "$SB/requests.log" > /dev/null \
  && ok "the failed callback names the pulled node, is signed with its secret, and has the driver's shape" \
  || fail "failed callback body ($(jq -c 'select(.route == "callback") | .body' "$SB/requests.log"))"
grep -q -F "$S2" "$SB/loop.out" && fail "the failed callback does not log the node's secret" \
  || ok "the failed callback does not log the node's secret"

# --- Test 16: a node that called back and then exits non-zero gets a 409 the loop ignores ---
SB=$(new_sandbox called-back-then-dies)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["callback","exit:1"]}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], callback: [{status: 200}, {status: 409}],
    end: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work ack callback end" ] && [ "$(count_route "$SB" callback)" = 2 ] \
  && grep -q 'reported node exec-2 failed (HTTP 409)' "$SB/loop.out" \
  && ok "a node that already called back: the second callback gets 409 and the loop carries on to end" \
  || fail "callback then exit 1 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 17: a directory under a clone that another uid owns ends the pod at release ---
# The next node's reset could not remove it, so no next node may get the pod.
if [ "$(id -u)" != 0 ]; then
  skip "another uid's directory under a clone ends the pod (only root can create one in the sandbox)"
else
  SB=$(new_sandbox clean-fails)
  with_repo "$SB"
  REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$REPO_CFG")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "foreign_dir"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
  run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello end" ] && [ ! -e "$SB/records/exec-2" ] \
    && grep -q 'another uid' "$SB/loop.out" \
    && ok "a directory under a clone that another uid owns ends the pod at release" \
    || fail "foreign-owned dir under a clone (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  chmod -R u+w "$SB" 2> /dev/null || true
fi

# --- Test 26: a directory the node made unreadable is opened up, and the pod is still reused ---
SB=$(new_sandbox locked-dir)
with_repo "$SB"
REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["step3", "observe_locked"]}' <<< "$REPO_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "lock"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work ack release work" ] \
  && observed "$SB" exec-2 locked=gone && ! grep -q '^step3 failed' "$SB/records/exec-2/observed" \
  && ok "a mode-000 directory the node owns is opened, cleaned by the next reset, and the pod reused" \
  || fail "mode-000 dir (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"

# --- Test 18: a node that wipes the loop's state dir does not stop the next one ---
SB=$(new_sandbox state-wiped)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 '{"test_actions":["wipe_state"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello release work ack release work" ] \
  && [ "$(jq -r .node_execution_id "$SB/records/exec-2/config.json" 2>/dev/null)" = exec-2 ] \
  && ok "a node that deletes the state dir: the next node still runs on its own config" \
  || fail "state dir wiped (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 19: what a node plants in $HOME is gone for the next; its caches stay ---
# seed_home <sandbox>: the image's $HOME, and a copy of it to compare against.
seed_home() {
  local h="$1/home"
  mkdir -p "$h/.claude" "$h/.config" "$h/.gradle/caches"
  echo '{"model":"x"}' > "$h/.claude/settings.json"
  printf '[user]\n\tname = agent\n' > "$h/.gitconfig"
  echo 'export A=1' > "$h/.bashrc"
  chmod 644 "$h/.bashrc"
  echo orig > "$h/.config/orig.conf"
  echo 'org.gradle.daemon=false' > "$h/.gradle/gradle.properties"
  echo seed > "$h/.gradle/caches/seed"
  mkdir -p "$1/orig"
  cp -a "$h/." "$1/orig/"
}
SB=$(new_sandbox home-restore)
seed_home "$SB"
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["observe_home"]}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 '{"test_actions":["plant_home"]}' > "$SB/workspace/config.json"
run_loop "$SB"
HOME_BAD=""
for want in .claude/settings.json=orig .gitconfig=orig .bashrc=orig bashrc-mode=orig .config/orig.conf=orig \
  .gradle/gradle.properties=orig .gradle/init.d/x.gradle=gone .config/evil=gone; do
  observed "$SB" exec-2 "$want" || HOME_BAD="$HOME_BAD $want"
done
[ "$LOOP_RC" -eq 0 ] && [ -z "$HOME_BAD" ] \
  && ok "\$HOME: a planted hook, git alias, shell line, gradle init script and new config are gone, removed files restored" \
  || fail "\$HOME restore (rc=$LOOP_RC, wrong:$HOME_BAD; $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
observed "$SB" exec-2 .gradle/caches/new-entry=kept && observed "$SB" exec-2 .gradle/caches/seed=kept \
  && ok "\$HOME: a file a node added under ~/.gradle/caches survives" || fail "\$HOME: cache kept"
[ "$(grep -c 'home snapshot' "$SB/loop.out")" = 1 ] && ok "the snapshot size is logged once" \
  || fail "the snapshot size is logged once ($(grep 'home snapshot' "$SB/loop.out"))"

# --- Test 20: a kept cache's ancestor replaced by a symlink is removed, its target untouched ---
SB=$(new_sandbox home-symlink)
seed_home "$SB"
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["observe_home"]}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 '{"test_actions":["symlink_gradle"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && observed "$SB" exec-2 gradle=realdir && observed "$SB" exec-2 outside=intact \
  && observed "$SB" exec-2 .gradle/gradle.properties=orig \
  && ok "~/.gradle replaced by a symlink: a real directory again, the link's target untouched" \
  || fail "symlinked ~/.gradle (rc=$LOOP_RC, $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null))"

# --- Test 21: a planted .git never runs, in clean-up or in the next node's reset ---
SB=$(new_sandbox git-plants)
with_repo "$SB"
printf '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n[remote "origin"]\n\turl = %s\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n' \
  "file://$SB/origin.git" > "$SB/expected-git-config"
REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["observe_git", "step3", "observe_git"]}' <<< "$REPO_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "plant_git"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(grep -c '^marker=never$' "$SB/records/exec-2/observed" 2>/dev/null)" = 2 ] && [ ! -e "$SB/marker" ] \
  && ok "a planted fsmonitor, hooksPath and post-checkout hook never run, in clean-up or in reset_clone" \
  || fail "planted .git ran (rc=$LOOP_RC, $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
[ "$(sed -n 2p "$SB/records/exec-2/observed")" = config=minimal ] && [ "$(sed -n 3p "$SB/records/exec-2/observed")" = hooks=empty ] \
  && ok "after clean-up the clone's .git is a fresh one: exactly the minimal config with the trusted URL, no hooks" \
  || fail "sanitised .git ($(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null))"
[ "$(sed -n 10,12p "$SB/records/exec-2/observed" | tr '\n' ' ')" = "hidden.txt=gone sub/conftest.py=gone sub/.gitignore=gone " ] \
  && ok "info/exclude '*' and a self-ignoring .gitignore no longer hide untracked files from the next node's reset" \
  || fail "hidden untracked files ($(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null))"

# --- Test 22: /tmp keeps only the loop's state; /workspace only in, out, clones and mounts ---
SB=$(new_sandbox tmp-workspace)
with_repo "$SB"
mkdir -p "$SB/workspace/mnt"
echo before > "$SB/workspace/mnt/inner"
MULTI_CFG=$(jq -n --arg u "file://$SB/origin.git" --arg p "$SB/workspace/repo/a/" \
  '{repos: [{id: "id-a", name: "a", url: $u, local_path: $p}]}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["observe_tmp_ws"]}' <<< "$MULTI_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "leave_tmp_ws"]}' <<< "$MULTI_CFG")" > "$SB/workspace/config.json"
run_loop "$SB"
observed "$SB" exec-2 "tmp=choruskube-home choruskube-node " \
  && ok "after clean-up /tmp holds only the loop's own state" \
  || fail "/tmp after clean-up ($(grep '^tmp=' "$SB/records/exec-2/observed" 2>/dev/null))"
observed "$SB" exec-2 "workspace=config.json in mnt out repo " && observed "$SB" exec-2 "repo-root=a " \
  && ok "after clean-up /workspace holds only in, out, the clone and the mounts; the multi-repo root only the clone" \
  || fail "/workspace after clean-up ($(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
observed "$SB" exec-2 "mnt=inner node-wrote " && ok "a mount under /workspace is left as it is" \
  || fail "mount content ($(grep '^mnt=' "$SB/records/exec-2/observed" 2>/dev/null))"

# --- Test 23: no reuse when $HOME cannot be snapshotted, or the snapshot would be over its cap ---
SB=$(new_sandbox snapshot-over-cap)
sed -i.bak 's#^SNAPSHOT_CAP_KIB=.*#SNAPSHOT_CAP_KIB=1#' "$SB/session-loop"
head -c 16384 /dev/zero > "$SB/home/big"
start_stub "$SB" '{"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = end ] && [ -f "$SB/records/exec-1/pid" ] && grep -q 'over the 1 KiB cap' "$SB/loop.out" \
  && ok "a \$HOME over the snapshot cap: the pod serves its first node and ends, saying why" \
  || fail "snapshot over cap (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
if [ "$(id -u)" = 0 ]; then
  ok "an unreadable \$HOME entry ends the pod after its first node (skipped: root reads anything)"
else
  SB=$(new_sandbox snapshot-fails)
  echo secret > "$SB/home/unreadable"
  chmod 000 "$SB/home/unreadable"
  start_stub "$SB" '{"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = end ] && [ -f "$SB/records/exec-1/pid" ] && grep -q 'cannot snapshot' "$SB/loop.out" \
    && ok "an unreadable \$HOME entry: the pod serves its first node and ends, saying why" \
    || fail "snapshot failure (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
fi
SB=$(new_sandbox snapshot-gone)
start_stub "$SB" '{"hello":[{"status":204}],"release":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["wipe_snapshot"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello end" ] \
  && ok "a node that deletes the snapshot: the pod cannot be restored, so it ends instead of being released" \
  || fail "snapshot gone (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 24: /tmp entries the image put there, owned by another uid, are kept ---
if [ "$(id -u)" != 0 ]; then
  skip "/tmp keeps entries another uid owns (only root can create one in the sandbox)"
else
  SB=$(new_sandbox tmp-foreign)
  mkdir -p "$SB/tmp/image-cache" "$SB/tmp/shared"
  echo f > "$SB/tmp/image-cache/f"
  chown -R 12345 "$SB/tmp/image-cache" "$SB/tmp/shared"
  chmod 1777 "$SB/tmp/shared"
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["observe_tmp_shared"]}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 '{"test_actions":["leave_tmp_shared"]}' > "$SB/workspace/config.json"
  run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null)" = "image-cache=kept shared=kept shared/mine=gone foo=gone " ] \
    && ok "/tmp: entries another uid owns stay; the node's own files, also inside a writable foreign dir, go" \
    || fail "/tmp foreign entries (rc=$LOOP_RC, $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
fi

# --- Test 25: a node that rewrites the snapshot ends the pod instead of having its edit restored ---
SB=$(new_sandbox snapshot-tampered)
seed_home "$SB"
start_stub "$SB" '{"hello":[{"status":204}],"release":[{"status":204}],"end":[{"status":409}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["tamper_snapshot"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "hello end" ] && grep -q 'snapshot changed' "$SB/loop.out" \
  && ! grep -q 'alias ls=evil' "$SB/home/.bashrc" \
  && ok "a tampered snapshot is detected: no restore from it, the pod ends even when a claim answers 409" \
  || fail "tampered snapshot (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 14: the tools a node runs read the config the loop wrote ---
# Each names the mounted config only as CHORUSKUBE_CONFIG's fallback; a bare read would hand a
# warm pod's later node the first node's config.
BARE=""
for f in "$HERE/../check-prs" "$HERE/../register-pr" "$HERE/../run-all-tests" "$HERE/../../claude-code/mock-agent.sh"; do
  grep -q -F '${CHORUSKUBE_CONFIG:-/workspace/config.json}' "$f" || BARE="$BARE ${f##*/}(no fallback form)"
  if grep -v '^[[:space:]]*#' "$f" | grep -F '/workspace/config.json' | grep -q -v -F '${CHORUSKUBE_CONFIG:-/workspace/config.json}'; then
    BARE="$BARE ${f##*/}"
  fi
done
[ -z "$BARE" ] && ok "every tool a node runs reads its config through CHORUSKUBE_CONFIG" \
  || fail "tools reading the mounted config directly:$BARE"

echo ""
echo "Results: $PASS passed, $FAIL failed, $SKIPPED skipped"
[ "$FAIL" -eq 0 ]
