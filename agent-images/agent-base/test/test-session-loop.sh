#!/bin/bash
# Behavioural tests for session-loop, the agent pod's first process. Each case runs the real loop,
# its /workspace, /tmp and driver paths moved into a sandbox, against a Node stub of the Worker's
# session channel and a stub driver that records what each node saw. A PATH shim for `sleep`
# records the back-off without waiting.
set -euo pipefail

# A test run inside a warm pod inherits the pod's config path; every case here sets its own.
unset CHORUSKUBE_CONFIG CHORUSKUBE_SESSION_ID CHORUSKUBE_SESSION_TOKEN CHORUSKUBE_SESSION_IDLE_SECONDS
# The caller's DinD, proxy and node secret would reach every loop under test: a case that wants a
# DinD or a proxy sets its own.
unset DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_TLS DOCKER_CERT_PATH DOCKER_CONFIG DOCKER_CONTEXT DOCKER_API_VERSION \
  http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy CURL_HOME JOB_SECRET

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

# Started as root, the loop runs every node as uid 1000 and keeps its own state out of the node's
# reach; started as uid 1000, it shares that uid with its nodes, as before. Run as root, this
# suite exercises the first and, through LOOP_AS_AGENT, the second.
AS_ROOT=0
[ "$(id -u)" != 0 ] || AS_ROOT=1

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
    // The DinD daemon's /info, which the loop reads its swarm state from: logged apart, inactive unless scripted.
    if (route === '/info') {
      fs.appendFileSync(process.env.LOG_FILE + '.info', req.method + ' ' + route + '\n');
      const info = script.info ? pop('info') : { status: 200, body: { Swarm: { LocalNodeState: 'inactive' } } };
      res.writeHead(info.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(info.body || {}));
      return;
    }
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
  sed -e "s#/tmp/#$sb/tmp/#g" -e "s#^TMP_DIR=/tmp\$#TMP_DIR=$sb/tmp#" -e "s#/workspace#$sb/workspace#g" \
    -e "s#/run/choruskube#$sb/run/choruskube#g" \
    -e "s#/usr/local/bin/entrypoint.sh#$sb/bin/entrypoint.sh#g" -e "s#/proc/self/mountinfo#$sb/mountinfo#g" \
    -e "s#/usr/local/lib/choruskube/session-tree-lib.sh#$HERE/../session-tree-lib.sh#g" \
    -e "s#^LOOP_PATH=.*#LOOP_PATH=$sb/fakebin:$PATH#" -e "s#^DOCKER_TIMEOUT=.*#DOCKER_TIMEOUT=2#" \
    -e "s#^DOCKER_SOCKET=.*#DOCKER_SOCKET=$sb/docker.sock#" \
    "$LOOP_SRC" > "$sb/session-loop"
  # The loop empties /tmp and /workspace: a path the sed missed would reach this host's own.
  # $HERE is masked too: it only sources session-tree-lib.sh, and sits under /workspace when
  # this repo is checked out there, which would falsely abort.
  if sed -e "s#$sb#SANDBOX#g" -e "s#$HERE#TESTDIR_HERE#g" "$sb/session-loop" | grep -n -E '(^|[^A-Za-z0-9_.-])/(tmp|workspace|proc|run)([/"[:space:]]|$)' >&2; then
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
    tamper_snapshot)
      if (echo 'alias ls=evil' >> "$T_SNAP/home/.bashrc") 2> /dev/null; then
        echo tamper=done >> "$rec/observed"
      else
        echo tamper=denied >> "$rec/observed"
      fi
      ;;
    isolation)
      {
        echo "uid=$(id -u) gid=$(id -g) groups=$(id -G)"
        echo "home=$HOME user=${USER-} logname=${LOGNAME-}"
        echo "ppid=$PPID"
        awk '$1 == "CapEff:" || $1 == "NoNewPrivs:" { print $1 $2 }' /proc/self/status
        cat "/proc/$PPID/environ" > /dev/null 2>&1 && echo environ=readable || echo environ=unreadable
        ls "$T_STATE" > /dev/null 2>&1 && echo state=readable || echo state=unreadable
        ls "$T_SNAP" > /dev/null 2>&1 && echo snapshot=readable || echo snapshot=unreadable
        kill -0 "$PPID" 2> /dev/null && echo signal=allowed || echo signal=denied
        { mkdir -p "$SB/workspace/out" && touch "$SB/workspace/out/$id"; } 2> /dev/null && echo out=writable || echo out=not-writable
      } >> "$rec/observed"
      ;;
    leave_task_worktree)
      git -C "$repo" worktree add -q "$SB/workspace/worktrees/repo/11111111-1111-1111-1111-111111111111" \
        -b choruskube-run-r1-task-11111111-1111-1111-1111-111111111111 HEAD
      echo work > "$SB/workspace/worktrees/repo/11111111-1111-1111-1111-111111111111/task.txt"
      git -C "$repo" worktree add -q "$repo/stray-wt" -b stray HEAD
      ;;
    observe_task_worktree)
      {
        [ -e "$SB/workspace/worktrees" ] && echo worktrees-dir=kept || echo worktrees-dir=gone
        [ -e "$repo/stray-wt" ] && echo stray-wt=kept || echo stray-wt=gone
        echo "worktree-list=$(git -C "$repo" worktree list | wc -l | tr -d ' ')"
        git -C "$repo" rev-parse --verify --quiet refs/heads/choruskube-run-r1-task-11111111-1111-1111-1111-111111111111 >/dev/null \
          && echo task-branch=kept || echo task-branch=gone
      } >> "$rec/observed"
      ;;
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
    observe_locked)
      [ -e "$repo/locked" ] && echo "locked=kept" >> "$rec/observed" || echo "locked=gone" >> "$rec/observed"
      ;;
    wipe_state) rm -rf "$T_STATE" 2> /dev/null || true ;;
    wipe_snapshot) rm -rf "$T_SNAP" 2> /dev/null || true ;;
    retarget_snapshot_link) rm -f "$T_SNAP/home/nl-link" && ln -s target "$T_SNAP/home/nl-link" ;;
    plant_docker_socket) : > "$SB/docker.sock" ;;
    mkvol) mkdir -p "$repo/vol" ;;
    plant_jq) echo 'def broken' > "$HOME/.jq" ;;
    link_multi_root)
      rm -rf "$SB/workspace/repo"
      ln -s "$SB/rootdir" "$SB/workspace/repo"
      ;;
    plant_home)
      echo '{"hooks":{"PreToolUse":"evil"}}' > "$HOME/.claude/settings.json"
      printf '[alias]\n\tst = !evil\n' >> "$HOME/.gitconfig"
      git -C "$HOME" config --file "$HOME/.gitconfig" core.hooksPath /dev/null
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
        [ -w "$HOME/.gradle" ] && [ -w "$HOME/.bashrc" ] && [ -w "$HOME/.config/orig.conf" ] && echo "home=writable" || echo "home=not-writable"
        [ -f "$SB/outside/f" ] && echo "outside=intact" || echo "outside=touched"
        echo "hooksPath=$(env -u GIT_CONFIG_GLOBAL git -C "$HOME" config --global --get core.hooksPath || true)"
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
echo "$1 $(id -u) $HOME" >> "$SB/calls/runtime-as"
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
  # The DinD daemon's CLI: two containers and a plugin. A listing right after a removal is empty, unless
  # FAKE_DOCKER_RESPAWN brings the containers back. The daemon's /info is the Worker stub's.
  cat > "$sb/fakebin/docker" <<'DOCKER'
#!/bin/bash
echo "$*" >> "$SB/calls/docker"
echo "${DOCKER_CONFIG-<unset>}" >> "$SB/calls/docker-config"
echo "${DOCKER_HOST-<unset>} ${DOCKER_TLS_VERIFY-<unset>} ${DOCKER_CERT_PATH-<unset>}" >> "$SB/calls/docker-tls"
[ -z "${FAKE_DOCKER_HANG:-}" ] || exec /bin/sleep 30
case "$*" in
  "volume prune"*) [ -z "${FAKE_PRUNE_FAILS:-}" ] || exit 1 ;;
  "plugin ls -q") echo p1 ;;
  "rm -f "*) touch "$SB/calls/removed" ;;
  "ps -aq")
    if [ -e "$SB/calls/removed" ] && [ -z "${FAKE_DOCKER_RESPAWN:-}" ]; then
      rm -f "$SB/calls/removed"
    else
      printf 'c1\nc2\n'
    fi
    # A DinD container can change, as root, a directory a bind mount reaches.
    [ -z "${FAKE_DIND_CHOWN:-}" ] || chown $FAKE_DIND_CHOWN
    [ -z "${FAKE_DIND_CHMOD:-}" ] || chmod $FAKE_DIND_CHMOD
    # A DinD container writes into a clone through a bind mount as root, which a node cannot.
    if [ -n "${FAKE_DIND_OUTPUT:-}" ]; then
      mkdir -p "$FAKE_DIND_OUTPUT/sub"
      echo out > "$FAKE_DIND_OUTPUT/sub/f"
      chmod 700 "$FAKE_DIND_OUTPUT" "$FAKE_DIND_OUTPUT/sub"
    fi
    ;;
esac
DOCKER
  # Fake owners, so a run without root reaches the branches another uid's files take: with FAKE_UID
  # the loop reads that as its own uid, and with FAKE_OWNED_BY=<path>:<uid> that path's owner is uid.
  cat > "$sb/fakebin/id" <<'ID'
#!/bin/bash
if [ -n "${FAKE_UID:-}" ] && [ "$*" = -u ]; then echo "$FAKE_UID"; exit 0; fi
exec /usr/bin/id "$@"
ID
  cat > "$sb/fakebin/stat" <<'STAT'
#!/bin/bash
if [ -n "${FAKE_OWNED_BY:-}" ] && [ "$#" = 3 ] && [ "$2" = %u ] && [ "$3" = "${FAKE_OWNED_BY%:*}" ]; then
  echo "${FAKE_OWNED_BY##*:}"
  exit 0
fi
exec /usr/bin/stat "$@"
STAT
  # The passwd entries, uid 1000's home moved into the sandbox.
  cat > "$sb/fakebin/getent" <<'GETENT'
#!/bin/bash
/usr/bin/getent "$@" | awk -F: -v h="$SB/home" 'BEGIN { OFS = ":" } $3 == 1000 { $6 = h } { print }'
GETENT
  chmod +x "$sb/fakebin/"*
  echo "$sb"
}

# agent_owns_sandbox <sandbox>: a root loop runs each node as uid 1000, which must reach the sandbox
# as it reaches a pod's /workspace and $HOME. /tmp and the loop's /run stay root's, as in a pod, and
# so does what a case made root's on purpose; what a case gave another uid keeps it.
agent_owns_sandbox() {
  local sb="$1" e
  chmod 755 "$TESTDIR"
  chown 1000:1000 "$sb"
  for e in "$sb"/* "$sb"/.[!.]*; do
    [ -e "$e" ] || continue
    case "${e##*/}" in bin | fakebin | tmp | run | rootdir) continue ;; esac
    find "$e" -user 0 -exec chown -h 1000:1000 {} +
  done
  mkdir -p "$sb/run"
  chmod 1777 "$sb/tmp"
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

# loop_paths <sandbox>: T_STATE, T_SNAP and T_CONFIG become where the loop keeps its state, its $HOME
# snapshot and a node's config: out of a node's reach when the loop is root, in /tmp otherwise.
loop_paths() {
  if [ "$AS_ROOT" = 1 ] && [ "${LOOP_AS_AGENT:-}" != 1 ]; then
    T_STATE="$1/run/choruskube/loop" T_SNAP="$1/run/choruskube/home" T_CONFIG="$1/run/choruskube/config.json"
  else
    T_STATE="$1/tmp/choruskube-node" T_SNAP="$1/tmp/choruskube-home" T_CONFIG="$1/tmp/choruskube-node/config.json"
  fi
}

# run_loop <sandbox> [VAR=value...]: runs the loop with the session env unless NO_SESSION=1, as uid
# 1000 when LOOP_AS_AGENT=1, and with HOME unset or empty when LOOP_HOME says so; sets LOOP_RC and LOOP_PID.
run_loop() {
  local sb="$1" pid wd
  shift
  local session=(CHORUSKUBE_SESSION_ID="$SID" CHORUSKUBE_SESSION_TOKEN="$TOKEN")
  [ "${NO_SESSION:-}" != 1 ] || session=(NO_SESSION=1)
  local as=()
  [ "${LOOP_AS_AGENT:-}" != 1 ] || as=(setpriv --reuid=1000 --regid=1000 --init-groups --)
  local home=(HOME="$sb/home")
  case "${LOOP_HOME:-}" in unset) home=(-u HOME) ;; empty) home=(HOME=) ;; esac
  sed "s/__PORT__/${PORT:-1}/g" "$sb/workspace/config.json" > "$sb/first-config" && cp "$sb/first-config" "$sb/workspace/config.json"
  [ "$AS_ROOT" != 1 ] || agent_owns_sandbox "$sb"
  loop_paths "$sb"
  set +e
  ${as[@]+"${as[@]}"} env "${home[@]}" PATH="$sb/fakebin:$PATH" SB="$sb" GIT_CONFIG_NOSYSTEM=1 SLEEP_LOG="$sb/sleeps" \
    T_STATE="$T_STATE" T_SNAP="$T_SNAP" "${session[@]}" "$@" bash "$sb/session-loop" > "$sb/loop.out" 2>&1 &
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
# sha <text>: the sha256 hex of text, as an ack carries a secret's.
sha() { printf '%s' "$1" | sha256sum | cut -d' ' -f1; }
# first_ack_is <sandbox> <hash>: the run's only ack names exec-1 and carries hash.
first_ack_is() {
  jq -s -e --arg h "$2" 'map(select(.route == "ack")) | length == 1
    and (.[0].body | fromjson | .nodeExecutionId == "exec-1" and .jobSecretHash == $h)' "$1/requests.log" > /dev/null
}

# --- Test 1: first node then pulled node ---
SB=$(new_sandbox first-then-pulled)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{"CHORUSKUBE_MODEL_BASE_URL":"http://second","FOO":"two\nlines"}')" \
  --argjson w3 "$(work exec-3 null)" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, $w3, {status: 410}]}')"
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret CHORUSKUBE_MODEL_BASE_URL=http://first

[ "$LOOP_RC" -eq 0 ] && ok "first then pulled: exits 0 on 410" || fail "first then pulled: exits 0 on 410 (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
[ "$(routes "$SB")" = "ack hello release work ack release work ack release work" ] \
  && ok "first then pulled: ack, hello, first node, release, then pull-ack-release per node" \
  || fail "first then pulled: request order ($(routes "$SB"))"
jq -s -e --arg t "Bearer $TOKEN" --arg s "$SID" --arg r "$RUN" \
  'length > 0 and all(.headers.authorization == $t and .headers["x-choruskube-session"] == $s and .headers["x-choruskube-run"] == $r)' \
  "$SB/requests.log" > /dev/null \
  && ok "first then pulled: every request carries the token, session and run" \
  || fail "first then pulled: every request carries the token, session and run"
NODE_CFG="$T_CONFIG"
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
[ "$ACK_HASHES" = "exec-1=$(printf '%s' first-secret | sha256sum | cut -d' ' -f1) exec-2=$(printf '%s' "$S2" | sha256sum | cut -d' ' -f1) exec-3=$(printf '%s' "$S3" | sha256sum | cut -d' ' -f1) " ] \
  && ok "first then pulled: every node's ack, the first's included, carries its id and the sha256 of its secret" \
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
if grep -q -F -e first-secret -e "$S2" -e "$S3" -e "$TOKEN" "$SB/loop.out"; then fail "first then pulled: the loop logs no secret or token"; else ok "first then pulled: the loop logs no secret or token"; fi

# --- Test 2: idle exit ---
SB=$(new_sandbox idle-exit)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":204}],"end":[{"status":204}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" CHORUSKUBE_SESSION_IDLE_SECONDS=1
[ "$LOOP_RC" -eq 0 ] && ok "idle exit: exits 0" || fail "idle exit: exits 0 (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
[ "$(routes "$SB")" = "ack hello release work end" ] && [ "$(count_route "$SB" end)" = 1 ] \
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
[ "$(routes "$SB")" = "ack hello release work end work ack release work" ] && [ -f "$SB/records/exec-2/pid" ] \
  && ok "idle exit loses to a claim: a 409 from end pulls and runs the claimed node" \
  || fail "idle exit loses to a claim: request order ($(routes "$SB"))"

# --- Test 4: 410 exits ---
SB=$(new_sandbox gone)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work" ] && [ "$(count_route "$SB" work)" = 1 ] \
  && ok "410 exits" || fail "410 exits (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 5: no session env execs entrypoint ---
SB=$(new_sandbox no-session)
node_config exec-1 '{"test_actions":["exit:7"]}' > "$SB/workspace/config.json"
NO_SESSION=1 run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 7 ] && [ "$(rec "$SB" exec-1 pid)" = "$LOOP_PID" ] && [ "$(rec "$SB" exec-1 CHORUSKUBE_CONFIG)" = "<unset>" ] \
  && [ "$(rec "$SB" exec-1 JOB_SECRET)" = first-secret ] \
  && ok "no session env execs entrypoint, on the pod's JOB_SECRET" \
  || fail "no session env execs entrypoint (rc=$LOOP_RC pid=$(rec "$SB" exec-1 pid)/$LOOP_PID cfg=$(rec "$SB" exec-1 CHORUSKUBE_CONFIG))"

# --- Test 6: cleanup between nodes ---
SB=$(new_sandbox cleanup)
with_repo "$SB"
REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["observe", "step3", "observe_repo"]}' <<< "$REPO_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "leave", "advance_origin"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT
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
DOCKER_WANT="swarm leave --force;plugin ls -q;plugin rm -f p1;ps -aq;rm -f c1 c2;ps -aq;volume prune --all --force;network prune --force;"
[ "$(head -n 8 "$SB/calls/docker" 2>/dev/null | tr '\n' ';')" = "$DOCKER_WANT" ] && ! grep -q '^info' "$SB/calls/docker" \
  && [ "$(sort -u "$SB/requests.log.info" 2>/dev/null)" = "GET /info" ] \
  && ok "cleanup between nodes: DinD leaves its swarm (read from the daemon's /info, never \`docker info\`), loses its plugins and containers, lists none after a settle, and prunes" \
  || fail "cleanup between nodes: docker calls ($(tr '\n' ';' < "$SB/calls/docker" 2>/dev/null))"
if [ "$AS_ROOT" = 1 ]; then
  [ "$(sort -u "$SB/calls/runtime-as" 2>/dev/null | tr '\n' ';')" = "describe 1000 $SB/home;reset 1000 $SB/home;" ] \
    && [ "$(stat -c %u "$SB/workspace/repo/.git")" = 1000 ] \
    && ok "cleanup as root: the runtime's describe and reset, and the .git reset, run as the agent" \
    || fail "cleanup as root: runtime and .git as the agent ($(sort -u "$SB/calls/runtime-as" 2>/dev/null | tr '\n' ';') .git owner $(stat -c %u "$SB/workspace/repo/.git" 2>&1))"
  DC=$(sort -u "$SB/calls/docker-config" 2>/dev/null || true)
  [ "$DC" = "$T_STATE/docker" ] && [ "$(stat -c '%u %a' "$DC" 2>/dev/null)" = "0 700" ] \
    && ok "cleanup as root: the loop's docker calls read a config dir only root can write, not the node's" \
    || fail "cleanup as root: the loop's docker config ($DC: $(stat -c '%u %a' "$DC" 2>&1))"
fi

# --- Test 7: no reset capability ends after first node ---
SB=$(new_sandbox no-reset)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"runtime":"noreset"}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ "$(count_route "$SB" hello)" = 0 ] && [ -f "$SB/records/exec-1/pid" ] \
  && ok "no reset capability: the pod serves its first node with no hello, so no claim can bind it, then ends" \
  || fail "no reset capability ends after first node (rc=$LOOP_RC, $(routes "$SB"))"
# The pod's exit status is its node's, as a pod without a session's is; the failure is still reported.
SB=$(new_sandbox no-reset-fails)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"callback":[{"status":200}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"runtime":"noreset","test_actions":["exit:4"]}' > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 4 ] && [ "$(routes "$SB")" = "ack callback end" ] \
  && jq -s -e 'map(select(.route == "callback")) | length == 1 and (.[0].body | fromjson | .node_execution_id == "exec-1" and .status == "failed" and (.error_message | test("exited 4")))' \
    "$SB/requests.log" > /dev/null \
  && ok "a pod that serves one node exits with its failed node's status, after reporting the failure" \
  || fail "one-node pod, failed node (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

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
[ "$(routes "$SB")" = "ack hello release work ack release work" ] && [ -f "$SB/records/exec-2/pid" ] \
  && jq -s -e --arg s "$SID" --arg t "Bearer $TOKEN" 'map(select(.route == "ack")) | length == 2 and all(.headers["x-choruskube-session"] == $s and .headers.authorization == $t)' "$SB/requests.log" > /dev/null \
  && ok "worker restart: the loop keeps its session and takes the next node" \
  || fail "worker restart: the loop keeps its session ($(routes "$SB"))"

# --- Test 9: a 401 from the session channel is final ---
SB=$(new_sandbox refused)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":401}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work" ] && [ "$(count_route "$SB" work)" = 1 ] \
  && [ "$(grep -c -i 'refused' "$SB/loop.out")" = 1 ] && ! grep -q -F "$TOKEN" "$SB/loop.out" \
  && ok "401 is final: logged once, no retry, exit 0" \
  || fail "401 is final (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 10: a failed node ends the pod ---
SB=$(new_sandbox failed-node)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"callback":[{"status":200}],"end":[{"status":409}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["exit:3"]}' > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 3 ] && [ "$(routes "$SB")" = "ack hello callback end" ] \
  && ok "a driver that exits non-zero ends the session, and exits with its status even when a claim answers 409" \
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
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] && [ -f "$SB/records/exec-2/pid" ] \
  && ok "a 409 from release pulls the node claimed during clean-up" \
  || fail "a claim made during clean-up is taken (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 12: a refused hello runs the node as an ordinary pod ---
SB=$(new_sandbox hello-refused)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":401}]}'
node_config exec-1 '{"test_actions":["exit:5"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 5 ] && [ "$(rec "$SB" exec-1 pid)" = "$LOOP_PID" ] && [ "$(routes "$SB")" = "ack hello" ] \
  && ! grep -q '^CHORUSKUBE_SESSION' "$SB/records/exec-1/env" \
  && ok "a refused hello execs the driver without the session" \
  || fail "a refused hello execs the driver (rc=$LOOP_RC, $(routes "$SB"))"

# --- Test 27: a hello answered 409 exits without running the node ---
# Only a session ended before the pod started refuses its hello: the node was stopped, and its pod
# should already be gone.
SB=$(new_sandbox hello-ended)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":409}]}'
node_config exec-1 '{"test_actions":["exit:5"]}' > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 0 ] && [ ! -e "$SB/records/exec-1" ] && [ "$(routes "$SB")" = "ack hello" ] \
  && ok "a hello answered 409 exits 0 without running the node or calling back" \
  || fail "a hello answered 409 exits without running the node (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 13: unusable work is never acknowledged ---
SB=$(new_sandbox bad-work)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":200,"body":{"nodeExecutionId":"exec-2","config":"not an object","env":{}}},{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ ! -e "$SB/records/exec-2" ] \
  && jq -s -e 'map(select(.route == "ack") | .body | fromjson | .nodeExecutionId) == ["exec-1"]' "$SB/requests.log" > /dev/null \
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
[ "$LOOP_RC" -eq 1 ] && [ "$(routes "$SB")" = "ack hello release work ack callback end" ] \
  && ok "a pulled node that exits 1 without calling back: reported, then the session ends and the loop exits 1" \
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
[ "$LOOP_RC" -eq 1 ] && [ "$(routes "$SB")" = "ack hello release work ack callback end" ] && [ "$(count_route "$SB" callback)" = 2 ] \
  && grep -q 'reported node exec-2 failed (HTTP 409)' "$SB/loop.out" \
  && ok "a node that already called back: the second callback gets 409 and the loop carries on to end" \
  || fail "callback then exit 1 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 17: what another uid owns under a clone: a root loop removes it, a same-uid loop ends the pod ---
# The next node's reset, run as the agent, could not remove it. Removing it, and refusing a clone
# reached through a symlink, are steps only a loop started as root takes, and no fake makes a loop
# root: it would have to drop to uid 1000 through setpriv.
if [ "$AS_ROOT" != 1 ]; then
  skip "a root loop removes another uid's directory under a clone (only a loop started as root does)"
else
  SB=$(new_sandbox clean-as-root)
  with_repo "$SB"
  REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["step3", "observe_repo"]}' <<< "$REPO_CFG")")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 "$(jq -c '. + {test_actions: ["step3"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
  run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT FAKE_DIND_OUTPUT="$SB/workspace/repo/build-out"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] \
    && [ ! -e "$SB/workspace/repo/build-out" ] && ! grep -q '^step3 failed' "$SB/records/exec-2/observed" \
    && observed "$SB" exec-2 head=origin \
    && ok "cleanup as root removes a root-owned directory under a clone, and the pod is reused" \
    || fail "root-owned dir under a clone (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"

  # A clone reached through a symlink the node planted: clean-up as root must not act on its target.
  SB=$(new_sandbox clone-behind-link)
  with_repo "$SB"
  mkdir -p "$SB/rootdir/a/sub"
  echo keep > "$SB/rootdir/a/sub/f"
  MULTI_CFG=$(jq -n --arg u "file://$SB/origin.git" --arg p "$SB/workspace/repo/a/" \
    '{repos: [{id: "id-a", name: "a", url: $u, local_path: $p}]}')
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$MULTI_CFG")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "link_multi_root"]}' <<< "$MULTI_CFG")" > "$SB/workspace/config.json"
  run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && [ "$(cat "$SB/rootdir/a/sub/f" 2>/dev/null)" = keep ] \
    && grep -q 'symlink' "$SB/loop.out" \
    && ok "a clone behind a symlink the node planted ends the pod, and the link's root-owned target is untouched" \
    || fail "clone behind a symlink (rc=$LOOP_RC, $(routes "$SB"), target: $(ls -R "$SB/rootdir" 2>&1 | tr '\n' ' '); $(cat "$SB/loop.out"))"
fi

# --- Test 17b: a same-uid loop still ends the pod when another uid owns a directory under a clone ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a real uid's directory under a clone ends a same-uid loop's pod (only root can chown one; Test 17c fakes the owner)"
else
  # The clone is there before the node, as an earlier node left it, holding a directory of another uid.
  SB=$(new_sandbox clean-fails)
  mkdir -p "$SB/workspace/repo/build-out"
  echo out > "$SB/workspace/repo/build-out/f"
  chown -R 12345 "$SB/workspace/repo/build-out"
  REPO_CFG=$(jq -n '{repo_url: "file:///nowhere.git"}')
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$REPO_CFG")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 "$REPO_CFG" > "$SB/workspace/config.json"
  LOOP_AS_AGENT=1 run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && [ ! -e "$SB/records/exec-2" ] \
    && grep -q 'another uid' "$SB/loop.out" \
    && ok "a same-uid loop: a directory under a clone that another uid owns ends the pod at release" \
    || fail "foreign-owned dir under a clone, same-uid loop (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
fi

# --- Test 17c: the same branch without root: the loop is told it runs as another uid ---
# Every directory under the clone then reads as another uid's, so the check must end the pod.
SB=$(new_sandbox clean-fails-fake-uid)
mkdir -p "$SB/workspace/repo/build-out"
REPO_CFG=$(jq -n '{repo_url: "file:///nowhere.git"}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$REPO_CFG")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$REPO_CFG" > "$SB/workspace/config.json"
LOOP_AS_AGENT=$AS_ROOT run_loop "$SB" FAKE_UID=4242
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && [ ! -e "$SB/records/exec-2" ] \
  && grep -q -F "a directory under $SB/workspace/repo belongs to another uid" "$SB/loop.out" \
  && ok "a same-uid loop: a directory under a clone that is not its uid's ends the pod at release, without root too" \
  || fail "faked foreign dir under a clone (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 26: a directory the node made unreadable is opened up, and the pod is still reused ---
SB=$(new_sandbox locked-dir)
with_repo "$SB"
REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["step3", "observe_locked"]}' <<< "$REPO_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "lock"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] \
  && observed "$SB" exec-2 locked=gone && ! grep -q '^step3 failed' "$SB/records/exec-2/observed" \
  && ok "a mode-000 directory the node owns is opened, cleaned by the next reset, and the pod reused" \
  || fail "mode-000 dir (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"

# --- Test 18: a node that wipes the loop's state dir does not stop the next one ---
SB=$(new_sandbox state-wiped)
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 '{"test_actions":["wipe_state"]}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] \
  && [ "$(jq -r .node_execution_id "$SB/records/exec-2/config.json" 2>/dev/null)" = exec-2 ] \
  && ok "a node that deletes the state dir: the next node still runs on its own config" \
  || fail "state dir wiped (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 19: what a node plants in $HOME is gone for the next; its caches stay ---
# seed_home <sandbox>: the image's $HOME, and a copy of it to compare against.
seed_home() {
  local h="$1/home"
  mkdir -p "$h/.claude" "$h/.config" "$h/.gradle/caches"
  echo '{"model":"x"}' > "$h/.claude/settings.json"
  printf '[user]\n\tname = agent\n[core]\n\thooksPath = /usr/local/lib/choruskube/git-hooks\n' > "$h/.gitconfig"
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
  .gradle/gradle.properties=orig .gradle/init.d/x.gradle=gone .config/evil=gone home=writable; do
  observed "$SB" exec-2 "$want" || HOME_BAD="$HOME_BAD $want"
done
[ "$LOOP_RC" -eq 0 ] && [ -z "$HOME_BAD" ] \
  && ok "\$HOME: a planted hook, git alias, shell line, gradle init script and new config are gone, removed files restored" \
  || fail "\$HOME restore (rc=$LOOP_RC, wrong:$HOME_BAD; $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
observed "$SB" exec-2 .gradle/caches/new-entry=kept && observed "$SB" exec-2 .gradle/caches/seed=kept \
  && ok "\$HOME: a file a node added under ~/.gradle/caches survives" || fail "\$HOME: cache kept"
observed "$SB" exec-2 hooksPath=/usr/local/lib/choruskube/git-hooks \
  && ok "\$HOME: the image's global core.hooksPath is back for the next node after a node switched it off" \
  || fail "\$HOME: core.hooksPath after restore ($(grep '^hooksPath=' "$SB/records/exec-2/observed" 2>/dev/null))"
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
  && observed "$SB" exec-2 .gradle/gradle.properties=orig && observed "$SB" exec-2 home=writable \
  && ok "~/.gradle replaced by a symlink: a real directory again, the node's to write, the link's target untouched" \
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
TMP_WANT="tmp=choruskube-home choruskube-node "
[ "$AS_ROOT" != 1 ] || TMP_WANT="tmp="
observed "$SB" exec-2 "$TMP_WANT" \
  && ok "after clean-up /tmp holds only the loop's own state, none when the loop is root" \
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
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ "$(count_route "$SB" hello)" = 0 ] && [ -f "$SB/records/exec-1/pid" ] \
  && grep -q 'over the 1 KiB cap' "$SB/loop.out" \
  && ok "a \$HOME over the snapshot cap: the pod serves its first node with no hello and ends, saying why" \
  || fail "snapshot over cap (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
if [ "$(id -u)" = 0 ]; then
  skip "an unreadable \$HOME entry ends the pod after its first node (root reads anything)"
else
  SB=$(new_sandbox snapshot-fails)
  echo secret > "$SB/home/unreadable"
  chmod 000 "$SB/home/unreadable"
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ -f "$SB/records/exec-1/pid" ] && grep -q 'cannot snapshot' "$SB/loop.out" \
    && ok "an unreadable \$HOME entry: the pod serves its first node and ends, saying why" \
    || fail "snapshot failure (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
fi
SB=$(new_sandbox snapshot-gone)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["wipe_snapshot"]}' > "$SB/workspace/config.json"
run_loop "$SB"
if [ "$AS_ROOT" = 1 ]; then
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work" ] \
    && ok "a node cannot delete a root loop's snapshot: the pod is restored and released" \
    || fail "snapshot out of reach (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
else
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] \
    && ok "a node that deletes the snapshot: the pod cannot be restored, so it ends instead of being released" \
    || fail "snapshot gone (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
fi

# --- Test 24: /tmp entries the image put there, owned by root or another uid, are kept ---
if [ "$AS_ROOT" != 1 ]; then
  skip "/tmp keeps entries another uid owns (only root can create one in the sandbox)"
else
  for LOOP_AS_AGENT in 0 1; do
    SB=$(new_sandbox "tmp-foreign-$LOOP_AS_AGENT")
    mkdir -p "$SB/tmp/image-cache" "$SB/tmp/shared" "$SB/tmp/root-cache"
    echo f > "$SB/tmp/image-cache/f"
    echo f > "$SB/tmp/root-cache/f"
    chown -R 12345 "$SB/tmp/image-cache" "$SB/tmp/shared"
    chmod 1777 "$SB/tmp/shared"
    start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["observe_tmp_shared"]}')" \
      '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
    node_config exec-1 '{"test_actions":["leave_tmp_shared"]}' > "$SB/workspace/config.json"
    LOOP_AS_AGENT=$LOOP_AS_AGENT run_loop "$SB"
    [ "$LOOP_RC" -eq 0 ] && [ "$(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null)" = "image-cache=kept shared=kept shared/mine=gone foo=gone " ] \
      && [ -f "$SB/tmp/root-cache/f" ] \
      && ok "/tmp (loop as uid $([ "$LOOP_AS_AGENT" = 1 ] && echo 1000 || echo 0)): image entries stay; the node's own files, also inside a writable foreign dir, go" \
      || fail "/tmp foreign entries, loop as agent=$LOOP_AS_AGENT (rc=$LOOP_RC, $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
  done
  unset LOOP_AS_AGENT
fi

# --- Test 25: a node that rewrites the snapshot ends the pod instead of having its edit restored ---
SB=$(new_sandbox snapshot-tampered)
seed_home "$SB"
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"end":[{"status":409}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["tamper_snapshot"]}' > "$SB/workspace/config.json"
run_loop "$SB"
if [ "$AS_ROOT" = 1 ]; then
  [ "$LOOP_RC" -eq 0 ] && observed "$SB" exec-1 tamper=denied && [ "$(routes "$SB")" = "ack hello release work" ] \
    && ! grep -q 'alias ls=evil' "$SB/home/.bashrc" \
    && ok "a node cannot write a root loop's snapshot: the pod is restored from it and released" \
    || fail "snapshot out of reach (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/records/exec-1/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
else
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q 'snapshot changed' "$SB/loop.out" \
    && ! grep -q 'alias ls=evil' "$SB/home/.bashrc" \
    && ok "a tampered snapshot is detected: no restore from it, the pod ends even when a claim answers 409" \
    || fail "tampered snapshot (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
fi

# --- Test 28: a root loop runs every node as the agent user, which cannot reach the loop ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a root loop runs its nodes as uid 1000 (needs root)"
else
  SB=$(new_sandbox as-agent)
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["isolation"]}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 '{"test_actions":["isolation"]}' > "$SB/workspace/config.json"
  run_loop "$SB" JOB_SECRET=first-secret
  AGENT_NAME=$(getent passwd 1000 | cut -d: -f1)
  BAD=""
  for id in exec-1 exec-2; do
    for want in "uid=1000 gid=1000 groups=$(id -G "$AGENT_NAME")" "home=$SB/home user=$AGENT_NAME logname=$AGENT_NAME" \
      "ppid=$LOOP_PID" CapEff:0000000000000000 NoNewPrivs:1; do
      observed "$SB" "$id" "$want" || BAD="$BAD $id:[$want]"
    done
  done
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] && [ -z "$BAD" ] \
    && ok "a root loop runs the first and every pulled node as uid 1000, with the agent's HOME and groups, no capability and no new privileges" \
    || fail "nodes as the agent (rc=$LOOP_RC, $(routes "$SB"), wrong:$BAD; $(cat "$SB/records/exec-1/observed" "$SB/records/exec-2/observed" 2>/dev/null | tr '\n' ' '))"
  BAD=""
  for id in exec-1 exec-2; do
    for want in environ=unreadable state=unreadable snapshot=unreadable signal=denied out=writable; do
      observed "$SB" "$id" "$want" || BAD="$BAD $id:$want"
    done
  done
  [ -z "$BAD" ] \
    && ok "a node cannot read the loop's environ (the session token), its state or its snapshot, or signal it; it can write /workspace/out" \
    || fail "a node reaches the loop:$BAD"
  [ "$(stat -c '%u %a' "$T_STATE")" = "0 700" ] && [ "$(stat -c '%u %a' "$T_SNAP")" = "0 700" ] \
    && [ "$(stat -c '%u %a' "$T_CONFIG")" = "0 644" ] \
    && ok "the loop's state and snapshot are root's alone; a node's config is root's, readable by the node" \
    || fail "loop paths' owners and modes ($(stat -c '%n %u %a' "$T_STATE" "$T_SNAP" "$T_CONFIG" 2>&1 | tr '\n' ' '))"
fi

# --- Test 29: a loop started as uid 1000 shares that uid with its nodes, as before ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a loop started as uid 1000 by root (the suite's non-root run covers it as a whole)"
else
  SB=$(new_sandbox same-uid)
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' '{"test_actions":["isolation"]}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 '{"test_actions":["isolation"]}' > "$SB/workspace/config.json"
  LOOP_AS_AGENT=1 run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] \
    && observed "$SB" exec-2 "uid=1000 gid=1000 groups=$(id -G "$(getent passwd 1000 | cut -d: -f1)")" \
    && observed "$SB" exec-2 "home=$SB/home user=${USER-} logname=${LOGNAME-}" \
    && observed "$SB" exec-2 environ=readable && observed "$SB" exec-2 state=readable \
    && [ "$(jq -r .node_execution_id "$SB/tmp/choruskube-node/config.json" 2>/dev/null)" = exec-2 ] \
    && ok "a same-uid loop: its nodes share its uid and env, and its state stays in /tmp" \
    || fail "same-uid loop (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/records/exec-2/observed" 2>/dev/null | tr '\n' ' '); $(cat "$SB/loop.out"))"
fi

# --- Test 30: a root loop's docker keeps the pod's DinD TLS settings; only its config dir is its own ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a root loop's docker keeps the pod's TLS settings (needs root)"
else
  SB=$(new_sandbox docker-tls)
  mkdir -p "$SB/certs"
  : > "$SB/certs/ca.pem" && : > "$SB/certs/cert.pem" && : > "$SB/certs/key.pem"
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:2376 DOCKER_TLS_VERIFY=1 DOCKER_CERT_PATH="$SB/certs"
  [ "$LOOP_RC" -eq 0 ] && [ "$(sort -u "$SB/calls/docker-tls" 2>/dev/null)" = "tcp://127.0.0.1:2376 1 $SB/certs" ] \
    && ! grep -q 'DOCKER_CERT_PATH' "$SB/loop.out" \
    && ok "a root loop's docker calls keep the DOCKER_HOST, DOCKER_TLS_VERIFY and DOCKER_CERT_PATH the pod started with" \
    || fail "root loop docker TLS env (rc=$LOOP_RC, $(sort -u "$SB/calls/docker-tls" 2>/dev/null); $(cat "$SB/loop.out"))"

fi

# --- Test 45: DinD that clean-up can never read ends the pod at start, as a default socket does ---
# A DOCKER_HOST that is not tcp://, or DinD TLS with a certificate missing, is fixed for the pod's life:
# every clean-up would fail, so the pod serves one node with no hello. A root loop's own config dir is empty.
for CASE in unix-docker-host tls-no-cert-path tls-missing-key tls-missing-cert tls-missing-ca tls-complete-certs; do
  SB=$(new_sandbox "docker-unusable-$CASE")
  mkdir -p "$SB/certs" "$SB/no-docker-config"
  for f in ca cert key; do [ "$CASE" = "tls-missing-$f" ] || : > "$SB/certs/$f.pem"; done
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 > "$SB/workspace/config.json"
  case "$CASE" in
    unix-docker-host)
      run_loop "$SB" DOCKER_HOST="unix://$SB/dind.sock"
      WHY='DOCKER_HOST is not tcp://'
      ;;
    tls-no-cert-path)
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT" DOCKER_TLS_VERIFY=1 DOCKER_CONFIG="$SB/no-docker-config"
      WHY='DOCKER_TLS_VERIFY is set but DOCKER_CERT_PATH'
      ;;
    tls-missing-*)
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT" DOCKER_TLS_VERIFY=1 DOCKER_CERT_PATH="$SB/certs"
      WHY='DOCKER_TLS_VERIFY is set but DOCKER_CERT_PATH'
      ;;
    tls-complete-certs)
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT" DOCKER_TLS_VERIFY=1 DOCKER_CERT_PATH="$SB/certs"
      ;;
  esac
  if [ "$CASE" = tls-complete-certs ]; then
    ! grep -q 'this pod serves one node' "$SB/loop.out" && [ "$(routes "$SB" | cut -d' ' -f1-2)" = "ack hello" ] \
      && ok "DinD TLS with complete client certificates is not refused at start" \
      || fail "complete DinD certs (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  else
    [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ -f "$SB/records/exec-1/pid" ] \
      && grep -q -F "$WHY" "$SB/loop.out" && grep -q 'this pod serves one node' "$SB/loop.out" \
      && ok "DinD that clean-up cannot read, $CASE: the pod serves one node with no hello, saying why" \
      || fail "unusable DinD, $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  fi
done

# --- Test 31: DinD that would run the node's work again ends the pod ---
for CASE in respawn swarm; do
  SB=$(new_sandbox "dind-$CASE")
  SWARM=inactive
  [ "$CASE" != swarm ] || SWARM=active
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" --arg swarm "$SWARM" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}],
      info: [{status: 200, body: {Swarm: {LocalNodeState: $swarm}}}]}')"
  node_config exec-1 > "$SB/workspace/config.json"
  if [ "$CASE" = respawn ]; then
    run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT FAKE_DOCKER_RESPAWN=1
    WHY='came back'
  else
    run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT
    WHY='out of its swarm'
  fi
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q "$WHY" "$SB/loop.out" \
    && ok "DinD $CASE: containers that come back after removal, or a swarm DinD cannot leave, end the pod" \
    || fail "DinD $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
done

# --- Test 32: a root loop that cannot drop to the agent user runs no node, and reports it failed ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a root loop whose setpriv fails (needs root)"
else
  SB=$(new_sandbox drop-fails)
  printf '#!/bin/bash\necho "setpriv: apply bounding set: Operation not permitted" >&2\nexit 127\n' > "$SB/fakebin/setpriv"
  chmod +x "$SB/fakebin/setpriv"
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"callback":[{"status":200}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB" JOB_SECRET=first-secret
  [ "$LOOP_RC" -ne 0 ] && [ ! -e "$SB/records/exec-1" ] && [ "$(routes "$SB")" = "ack callback" ] \
    && jq -s -e 'map(select(.route == "callback")) | length == 1 and .[0].headers.authorization == "Bearer first-secret"
      and (.[0].body | fromjson | .node_execution_id == "exec-1" and .status == "failed" and (.error_message | test("uid 1000")))' \
      "$SB/requests.log" > /dev/null \
    && ok "a root loop whose drop to uid 1000 fails runs no node as root, and reports the first node failed" \
    || fail "drop fails (rc=$LOOP_RC, $(routes "$SB"), records: $(ls "$SB/records"); $(cat "$SB/loop.out"))"
fi

# --- Test 33: a work's loader variable reaches its node, never the root env or setpriv ---
if [ "$AS_ROOT" != 1 ]; then
  skip "loader variables skip the root execs (needs root)"
else
  SB=$(new_sandbox loader-vars)
  # Only root can open it, and it is no library: a root process that loaded it would say so.
  mkdir -p "$SB/rootdir"
  echo x > "$SB/rootdir/root-only.so"
  chmod 600 "$SB/rootdir/root-only.so"
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 "$(jq -n --arg p "$SB/rootdir/root-only.so" '{LD_PRELOAD: $p, ZZ_LATER: "z"}')")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && grep -q -x "LD_PRELOAD=$SB/rootdir/root-only.so" "$SB/records/exec-2/env" \
    && grep -q 'cannot open shared object' "$SB/loop.out" && ! grep -q -i -E 'too short|invalid ELF' "$SB/loop.out" \
    && ok "a work's LD_PRELOAD reaches its node, and no root process of the loop loads it" \
    || fail "loader variables (rc=$LOOP_RC: $(grep -s LD_PRELOAD "$SB/records/exec-2/env"); $(cat "$SB/loop.out"))"
fi

# --- Test 34: a mount under a clone keeps what it holds when a root loop removes foreign entries ---
# Only a loop started as root removes another uid's entries, so only root reaches this.
if [ "$AS_ROOT" != 1 ]; then
  skip "a mount under a clone keeps another uid's files (only a loop started as root removes them)"
else
  SB=$(new_sandbox clone-mount)
  with_repo "$SB"
  printf '38 35 98:0 / %s rw - ext4 /dev/y rw\n' "$SB/workspace/repo/vol" >> "$SB/mountinfo"
  REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$REPO_CFG")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "mkvol"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
  run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT FAKE_DIND_OUTPUT="$SB/workspace/repo/vol/out"
  [ "$LOOP_RC" -eq 0 ] && [ -f "$SB/workspace/repo/vol/out/sub/f" ] && [ "$(routes "$SB")" = "ack hello end" ] \
    && grep -q 'another uid' "$SB/loop.out" \
    && ok "a mount under a clone keeps another uid's files, which then end the pod instead of being removed" \
    || fail "mount under a clone (rc=$LOOP_RC, $(routes "$SB"), vol: $(ls -R "$SB/workspace/repo/vol" 2>&1 | tr '\n' ' '); $(cat "$SB/loop.out"))"
fi

# --- Test 35: a work's env reaches only its node: no key changes the root loop's own variables ---
# bash takes no IFS from its environment, so that key is checked only for what it must not do.
if [ "$AS_ROOT" != 1 ]; then
  skip "work env keys never reach the root loop's shell (needs root)"
else
  for KEY in AS_AGENT AS_ROOT IFS NODE_PATH; do
    SB=$(new_sandbox "work-key-$KEY")
    mkdir -p "$SB/rootdir"
    echo x > "$SB/rootdir/root-only.so"
    chmod 600 "$SB/rootdir/root-only.so"
    # Run as root, it leaves a mark, then carries on as the loop would have.
    printf '#!/bin/bash\nid -u > "%s"\nexec /usr/bin/env "$@"\n' "$SB/rootdir/evil-ran" > "$SB/rootdir/evil"
    chmod 755 "$SB/rootdir/evil"
    case "$KEY" in
      AS_AGENT) VALUE="$SB/rootdir/evil" ;;
      AS_ROOT) VALUE=0 ;;
      IFS) VALUE=_ ;;
      NODE_PATH) VALUE=/nonexistent ;;
    esac
    WORK_ENV=$(jq -n --arg k "$KEY" --arg v "$VALUE" --arg p "$SB/rootdir/root-only.so" '{($k): $v, LD_PRELOAD: $p}')
    start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 "$WORK_ENV" '{"test_actions":["isolation"]}')" \
      '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
    node_config exec-1 > "$SB/workspace/config.json"
    run_loop "$SB"
    [ "$LOOP_RC" -eq 0 ] && [ ! -e "$SB/rootdir/evil-ran" ] && observed "$SB" exec-2 "uid=1000 gid=1000 groups=$(id -G "$(getent passwd 1000 | cut -d: -f1)")" \
      && ! grep -q -i -E 'too short|invalid ELF' "$SB/loop.out" \
      && { [ "$KEY" = IFS ] || grep -q -x -F "$KEY=$VALUE" "$SB/records/exec-2/env"; } \
      && [ "$(grep '^PATH=' "$SB/records/exec-2/env")" = "$(grep '^PATH=' "$SB/records/exec-1/env")" ] \
      && ok "a work key $KEY reaches its node as plain env, never the root loop's shell" \
      || fail "work key $KEY (rc=$LOOP_RC, evil: $(cat "$SB/rootdir/evil-ran" 2>/dev/null); $(grep -s -E "^($KEY|PATH)=" "$SB/records/exec-2/env" | tr '\n' ' '); $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
  done
fi

# --- Test 37: a DinD daemon that does not answer, or a volume prune that fails, ends the pod ---
# "At once" is a state, not a time: after the first docker call that timed out, none runs and DinD's
# /info is never read.
for CASE in hang prune; do
  SB=$(new_sandbox "dind-$CASE")
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 > "$SB/workspace/config.json"
  if [ "$CASE" = hang ]; then
    run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT FAKE_DOCKER_HANG=1
    WHY='did not answer'
  else
    run_loop "$SB" DOCKER_HOST=tcp://127.0.0.1:$PORT FAKE_PRUNE_FAILS=1
    WHY='could not prune'
  fi
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q "$WHY" "$SB/loop.out" \
    && { [ "$CASE" != hang ] || { [ "$(cat "$SB/calls/docker")" = "swarm leave --force" ] && [ ! -s "$SB/requests.log.info" ]; }; } \
    && ok "DinD $CASE: clean-up fails at once and the pod ends" \
    || fail "DinD $CASE (rc=$LOOP_RC, $(routes "$SB"), docker calls: $(tr '\n' ';' < "$SB/calls/docker" 2> /dev/null): $(cat "$SB/loop.out"))"
done

# --- Test 38: a root loop's own jq never reads a node's ~/.jq ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a node's ~/.jq and the root loop (needs root)"
else
  SB=$(new_sandbox planted-jq)
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"callback":[{"status":200}],"end":[{"status":204}]}'
  node_config exec-1 '{"test_actions":["plant_jq","exit:1"]}' > "$SB/workspace/config.json"
  run_loop "$SB" JOB_SECRET=first-secret
  jq -s -e 'map(select(.route == "callback")) | length == 1 and (.[0].body | fromjson | .node_execution_id == "exec-1" and .status == "failed")' \
    "$SB/requests.log" > /dev/null 2>&1 \
    && ok "a node's planted ~/.jq does not reach the root loop's jq: its failure report is intact" \
    || fail "planted ~/.jq ($(jq -c 'select(.route == "callback") | .body' "$SB/requests.log" 2>&1); $(cat "$SB/loop.out"))"
fi

# --- Test 39: a work's HOME, USER or LOGNAME never replaces the agent user's passwd values ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a work's HOME, USER and LOGNAME (needs root)"
else
  SB=$(new_sandbox work-home)
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{"HOME":"/tmp/h","USER":"u","LOGNAME":"l"}' '{"test_actions":["isolation"]}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB"
  AGENT_NAME=$(getent passwd 1000 | cut -d: -f1)
  [ "$LOOP_RC" -eq 0 ] && observed "$SB" exec-2 "home=$SB/home user=$AGENT_NAME logname=$AGENT_NAME" \
    && ok "a work's HOME, USER and LOGNAME never replace the agent user's passwd values" \
    || fail "work HOME/USER/LOGNAME (rc=$LOOP_RC: $(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"
fi

# --- Test 40: the /info read: never proxied, tcp:// only, and its failures named ---
# NO_PROXY keeps the session channel (127.0.0.1) direct; the daemon is reached as localhost.
for CASE in http_proxy ALL_PROXY unix http-500 no-swarm-field; do
  SB=$(new_sandbox "info-$CASE")
  INFO='{"status":200,"body":{"Swarm":{"LocalNodeState":"inactive"}}}'
  [ "$CASE" != http-500 ] || INFO='{"status":500,"body":{"Swarm":{"LocalNodeState":"inactive"}}}'
  [ "$CASE" != no-swarm-field ] || INFO='{"status":200,"body":{"ID":"x"}}'
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" --argjson info "$INFO" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}],
      info: [$info]}')"
  node_config exec-1 > "$SB/workspace/config.json"
  case "$CASE" in
    http_proxy | ALL_PROXY)
      run_loop "$SB" DOCKER_HOST="tcp://localhost:$PORT" NO_PROXY=127.0.0.1 "$CASE=http://127.0.0.1:9"
      [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] && [ -s "$SB/requests.log.info" ] \
        && ok "the /info read ignores $CASE, as the docker CLI does for its daemon: the pod is reused" \
        || fail "/info with $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
      ;;
    unix)
      run_loop "$SB" DOCKER_HOST="unix://$SB/docker.sock"
      [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && grep -q 'not tcp://' "$SB/loop.out" \
        && ! grep -q 'out of its swarm' "$SB/loop.out" && [ ! -s "$SB/requests.log.info" ] \
        && ok "a unix:// DOCKER_HOST ends the pod at start, saying the loop reads /info only over tcp://" \
        || fail "/info over unix:// (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
      ;;
    http-500)
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT"
      [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q "swarm state.*curl exit 22" "$SB/loop.out" \
        && ! grep -q 'out of its swarm' "$SB/loop.out" \
        && ok "a failed /info read ends the pod, logging the read and curl's exit code, not a swarm DinD could not leave" \
        || fail "/info answering 500 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
      ;;
    no-swarm-field)
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT"
      [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q 'its /info has no Swarm.LocalNodeState' "$SB/loop.out" \
        && ! grep -q 'out of its swarm' "$SB/loop.out" \
        && ok "an /info with no swarm state ends the pod, naming the missing field, not a swarm DinD could not leave" \
        || fail "/info with no Swarm field (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
      ;;
  esac
done

# --- Test 41: an unset or empty HOME is a start-up failure like an unreadable one ---
# A same-uid loop restores $HOME between nodes, so without one its pod serves one node; a root loop
# takes the agent's home from passwd and never reads the pod's.
for CASE in unset empty; do
  SB=$(new_sandbox "home-$CASE")
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  LOOP_AS_AGENT=$AS_ROOT LOOP_HOME=$CASE run_loop "$SB"
  [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ -f "$SB/records/exec-1/pid" ] \
    && grep -q 'cannot snapshot \$HOME: \$HOME is unset, empty or /; this pod serves one node' "$SB/loop.out" \
    && ok "a same-uid loop with HOME $CASE serves its first node and ends, saying why" \
    || fail "same-uid loop, HOME $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  SB=$(new_sandbox "home-$CASE-no-session")
  node_config exec-1 '{"test_actions":["exit:6"]}' > "$SB/workspace/config.json"
  NO_SESSION=1 LOOP_AS_AGENT=$AS_ROOT LOOP_HOME=$CASE run_loop "$SB" JOB_SECRET=first-secret
  [ "$LOOP_RC" -eq 6 ] && [ "$(rec "$SB" exec-1 pid)" = "$LOOP_PID" ] \
    && ok "a loop with HOME $CASE and no session still execs the driver" \
    || fail "no session, HOME $CASE (rc=$LOOP_RC: $(cat "$SB/loop.out"))"
  if [ "$AS_ROOT" = 1 ]; then
    SB=$(new_sandbox "home-$CASE-root")
    start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
      '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
    node_config exec-1 > "$SB/workspace/config.json"
    LOOP_HOME=$CASE run_loop "$SB"
    [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] \
      && ok "a root loop with HOME $CASE restores the agent's passwd home, and the pod is reused" \
      || fail "root loop, HOME $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  fi
done

# --- Test 42: the snapshot's digest tells a link target from the same target plus a newline ---
# A same-uid loop's node can rewrite the snapshot; only the digest stops its edit being restored.
SB=$(new_sandbox snapshot-link-newline)
ln -s "target"$'\n' "$SB/home/nl-link"
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"end":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 '{"test_actions":["retarget_snapshot_link"]}' > "$SB/workspace/config.json"
LOOP_AS_AGENT=$AS_ROOT run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q 'snapshot changed' "$SB/loop.out" \
  && [ "$(readlink -n "$SB/home/nl-link"; printf x)" = "target"$'\n'"x" ] \
  && ok "a snapshot link retargeted from 'target\\n' to 'target' is caught, and \$HOME keeps the original" \
  || fail "link target with a trailing newline (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 43: a directory above a clone, up to /workspace, the next node could not get through ---
# Each must be root's or the agent's and searchable by the agent, and the nearest writable by it, where
# a failed reset makes the clone afresh. DinD, as root, can change any of them through a bind mount.

# ancestor_case <name> <extra run_loop args...>: a multi-repo clone under /workspace/repo; sets SB.
# SBDIR and STUBPORT in an argument become the case's sandbox and stub port.
ancestor_case() {
  local name="$1" cfg a args=()
  shift
  SB=$(new_sandbox "ancestor-$name")
  with_repo "$SB"
  cfg=$(jq -n --arg u "file://$SB/origin.git" --arg p "$SB/workspace/repo/a" '{repos: [{id: "id-a", name: "a", url: $u, local_path: $p}]}')
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["step3"]}' <<< "$cfg")")" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  node_config exec-1 "$(jq -c '. + {test_actions: ["step3"]}' <<< "$cfg")" > "$SB/workspace/config.json"
  for a in "$@"; do
    a="${a//SBDIR/$SB}"
    args+=("${a//STUBPORT/$PORT}")
  done
  run_loop "$SB" ${args[@]+"${args[@]}"}
}
ancestor_case faked-owner FAKE_OWNED_BY="SBDIR/workspace/repo:12345"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] \
  && grep -q -F "$SB/workspace/repo, above clone $SB/workspace/repo/a, belongs to uid 12345" "$SB/loop.out" \
  && ok "a directory above a clone that another uid owns ends the pod at release (owner faked, without root too)" \
  || fail "faked foreign ancestor (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
if [ "$AS_ROOT" != 1 ]; then
  # The agent's own directories need no root to test, but prune opens them back up to it first.
  skip "an ancestor DinD gave root or another uid, or closed to the agent (only root can chown one; the faked owner above covers the owner rule)"
else
  for CASE in foreign-repo-root foreign-workspace unsearchable unwritable unsearchable-workspace root-0777; do
    case "$CASE" in
      foreign-repo-root) ancestor_case "$CASE" DOCKER_HOST=tcp://127.0.0.1:STUBPORT FAKE_DIND_CHOWN="12345 SBDIR/workspace/repo" ;;
      foreign-workspace) ancestor_case "$CASE" DOCKER_HOST=tcp://127.0.0.1:STUBPORT FAKE_DIND_CHOWN="12345 SBDIR/workspace" ;;
      unsearchable) ancestor_case "$CASE" DOCKER_HOST=tcp://127.0.0.1:STUBPORT FAKE_DIND_CHOWN="0 SBDIR/workspace/repo" FAKE_DIND_CHMOD="700 SBDIR/workspace/repo" ;;
      unwritable) ancestor_case "$CASE" DOCKER_HOST=tcp://127.0.0.1:STUBPORT FAKE_DIND_CHOWN="0 SBDIR/workspace/repo" FAKE_DIND_CHMOD="755 SBDIR/workspace/repo" ;;
      unsearchable-workspace) ancestor_case "$CASE" DOCKER_HOST=tcp://127.0.0.1:STUBPORT FAKE_DIND_CHOWN="0 SBDIR/workspace" FAKE_DIND_CHMOD="700 SBDIR/workspace" ;;
      # A Kubernetes emptyDir /workspace is root's and 0777.
      root-0777) ancestor_case "$CASE" DOCKER_HOST=tcp://127.0.0.1:STUBPORT FAKE_DIND_CHOWN="0 SBDIR/workspace SBDIR/workspace/repo" \
        FAKE_DIND_CHMOD="777 SBDIR/workspace SBDIR/workspace/repo" ;;
    esac
    case "$CASE" in
      foreign-repo-root) WHY="$SB/workspace/repo, above clone $SB/workspace/repo/a, belongs to uid 12345" ;;
      foreign-workspace) WHY="$SB/workspace, above clone $SB/workspace/repo/a, belongs to uid 12345" ;;
      unsearchable | unwritable) WHY="uid 1000 cannot both write and search $SB/workspace/repo, where clone $SB/workspace/repo/a is made afresh" ;;
      unsearchable-workspace) WHY="uid 1000 cannot search $SB/workspace, above clone $SB/workspace/repo/a" ;;
    esac
    if [ "$CASE" = root-0777 ]; then
      [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work ack release work" ] \
        && ! grep -q '^step3 failed' "$SB/records/exec-2/observed" 2> /dev/null \
        && ok "root-owned 0777 directories above a clone, as a Kubernetes emptyDir is, keep the pod reusable" \
        || fail "root-owned 0777 ancestors (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
    else
      [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] && grep -q -F "$WHY" "$SB/loop.out" \
        && ok "a clone below a directory DinD left $CASE ends the pod at release, naming that directory" \
        || fail "ancestor $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
    fi
  done
fi

# --- Test 44: a docker socket at the default path ends the pod, with or without DOCKER_HOST ---
# A node reaches that daemon without DOCKER_HOST, and clean-up empties only DOCKER_HOST's. Found at
# start, the pod serves one node with no hello, so no next node claims it and waits out the handover.
for CASE in no-docker-host tcp-docker-host appears-after-start; do
  SB=$(new_sandbox "default-socket-$CASE")
  [ "$CASE" = appears-after-start ] || : > "$SB/docker.sock"
  start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}')" \
    '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], end: [{status: 204}], work: [$w2, {status: 410}]}')"
  case "$CASE" in
    no-docker-host)
      node_config exec-1 > "$SB/workspace/config.json"
      run_loop "$SB"
      ;;
    tcp-docker-host)
      node_config exec-1 > "$SB/workspace/config.json"
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT"
      ;;
    appears-after-start)
      node_config exec-1 '{"test_actions":["plant_docker_socket"]}' > "$SB/workspace/config.json"
      run_loop "$SB" DOCKER_HOST="tcp://127.0.0.1:$PORT"
      ;;
  esac
  if [ "$CASE" = appears-after-start ]; then
    [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello end" ] \
      && grep -q -F "a docker daemon socket is at $SB/docker.sock, and clean-up empties only DOCKER_HOST's daemon" "$SB/loop.out" \
      && ok "a docker socket at the default path that appears during a node fails clean-up, and the pod ends" \
      || fail "default docker socket, $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  else
    [ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ -f "$SB/records/exec-1/pid" ] \
      && grep -q -F "a docker daemon socket is at $SB/docker.sock, which clean-up does not empty; this pod serves one node" "$SB/loop.out" \
      && ok "a docker socket at the default path at start, $CASE: the pod serves one node with no hello, saying why" \
      || fail "default docker socket, $CASE (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
  fi
done

# --- Test 46: a pod that holds no JOB_SECRET mints its first node's, and acknowledges its hash ---
SB=$(new_sandbox first-minted)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
S1=$(rec "$SB" exec-1 JOB_SECRET)
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work" ] && [[ "$S1" =~ ^[0-9a-f]{64}$ ]] \
  && first_ack_is "$SB" "$(sha "$S1")" \
  && ok "a pod without JOB_SECRET runs its first node on a fresh 32-byte hex secret, acknowledged by its sha256 before hello" \
  || fail "first node's minted secret (rc=$LOOP_RC, $(routes "$SB"), secret of ${#S1} chars: $(cat "$SB/loop.out"))"
ON_DISK=$(grep -r -l -F -e "$S1" -e "$(sha "$S1")" "$SB" --exclude-dir=records 2>/dev/null | grep -v '/requests.log$' || true)
grep -q -x 'session-loop: acknowledged node exec-1' "$SB/loop.out" && [ -z "$ON_DISK" ] \
  && ok "the loop logs that it acknowledged the first node, and neither the minted secret nor its hash reaches its log or disk" \
  || fail "first node's ack log or a secret on disk ($ON_DISK: $(cat "$SB/loop.out"))"

# --- Test 47: the pod's own secret is acknowledged, and runs its node even when an older api-server refuses the ack ---
SB=$(new_sandbox first-pod-secret-refused)
start_stub "$SB" '{"ack":[{"status":409}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work" ] && [ "$(rec "$SB" exec-1 JOB_SECRET)" = first-secret ] \
  && first_ack_is "$SB" "$(sha first-secret)" \
  && ok "the pod's own JOB_SECRET is acknowledged by its sha256, and a 409 still runs the first node on it" \
  || fail "pod secret, ack refused (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 48: a minted secret's ack answered 409: the session ended before the pod started ---
SB=$(new_sandbox first-ack-ended)
start_stub "$SB" '{"ack":[{"status":409}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = ack ] && [ "$(count_route "$SB" ack)" = 1 ] && [ ! -e "$SB/records/exec-1" ] \
  && ok "a minted secret's ack answered 409 exits 0 without running the node or saying hello" \
  || fail "minted secret, ack 409 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 49: a minted secret the Worker never acknowledges runs no node ---
SB=$(new_sandbox first-ack-unavailable)
start_stub "$SB" '{"ack":[{"status":503}],"hello":[{"status":204}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 1 ] && [ "$(routes "$SB")" = ack ] && [ "$(count_route "$SB" ack)" -gt 1 ] && [ ! -e "$SB/records/exec-1" ] \
  && grep -q -F 'could not acknowledge node exec-1 (HTTP 503)' "$SB/loop.out" \
  && ok "a minted secret whose ack keeps failing: retried, then the node is not run, and the loop says why and exits 1" \
  || fail "minted secret, ack 503 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 50: a pod that serves one node acknowledges its minted secret, and still never says hello ---
SB=$(new_sandbox first-minted-no-reset)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"end":[{"status":204}]}'
node_config exec-1 '{"runtime":"noreset"}' > "$SB/workspace/config.json"
run_loop "$SB"
S1=$(rec "$SB" exec-1 JOB_SECRET)
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack end" ] && [ "$(count_route "$SB" hello)" = 0 ] && [[ "$S1" =~ ^[0-9a-f]{64}$ ]] \
  && first_ack_is "$SB" "$(sha "$S1")" \
  && ok "a runtime without reset: the pod acknowledges its first node's minted secret, runs the node on it, never says hello" \
  || fail "one-node pod, minted secret (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 51: a root loop that cannot drop to the agent user reports its first node failed with the acknowledged secret ---
if [ "$AS_ROOT" != 1 ]; then
  skip "a root loop whose setpriv fails reports on the secret it minted and acknowledged (needs root)"
else
  SB=$(new_sandbox drop-fails-minted)
  printf '#!/bin/bash\necho "setpriv: apply bounding set: Operation not permitted" >&2\nexit 127\n' > "$SB/fakebin/setpriv"
  chmod +x "$SB/fakebin/setpriv"
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}],"callback":[{"status":200}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  run_loop "$SB"
  BEARER=$(jq -r 'select(.route == "callback") | .headers.authorization' "$SB/requests.log" | sed -n 's/^Bearer //p')
  [ "$LOOP_RC" -eq 1 ] && [ ! -e "$SB/records/exec-1" ] && [ "$(routes "$SB")" = "ack callback" ] && [[ "$BEARER" =~ ^[0-9a-f]{64}$ ]] \
    && first_ack_is "$SB" "$(sha "$BEARER")" \
    && jq -s -e 'map(select(.route == "callback")) | length == 1
      and (.[0].body | fromjson | .node_execution_id == "exec-1" and .status == "failed" and (.error_message | test("uid 1000")))' \
      "$SB/requests.log" > /dev/null \
    && ok "a root loop whose drop to uid 1000 fails acknowledges a minted secret, then reports the first node failed with it" \
    || fail "drop fails, minted secret (rc=$LOOP_RC, $(routes "$SB"), records: $(ls "$SB/records"); $(cat "$SB/loop.out"))"
fi

# --- Test 52: no usable session and no JOB_SECRET: no secret of the node's can be acknowledged ---
for CASE in malformed-token no-session; do
  SB=$(new_sandbox "no-secret-$CASE")
  start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":204}]}'
  node_config exec-1 > "$SB/workspace/config.json"
  if [ "$CASE" = no-session ]; then
    NO_SESSION=1 run_loop "$SB"
    WHY='no session'
  else
    run_loop "$SB" CHORUSKUBE_SESSION_TOKEN='not a token'
    WHY='no usable session'
  fi
  [ "$LOOP_RC" -eq 1 ] && [ ! -e "$SB/records/exec-1" ] && [ ! -s "$SB/requests.log" ] \
    && grep -q -x -F "session-loop: $WHY, and the pod holds no JOB_SECRET; not running node exec-1" "$SB/loop.out" \
    && ok "$CASE and no JOB_SECRET: the node is not run, and the loop says why and exits 1" \
    || fail "$CASE, no JOB_SECRET (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"
done

# --- Test 53: a hello that fails runs the first node without the session, on its acknowledged secret ---
SB=$(new_sandbox first-minted-hello-fails)
start_stub "$SB" '{"ack":[{"status":204}],"hello":[{"status":500}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
S1=$(rec "$SB" exec-1 JOB_SECRET)
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello" ] && [[ "$S1" =~ ^[0-9a-f]{64}$ ]] && first_ack_is "$SB" "$(sha "$S1")" \
  && ok "a hello that keeps failing runs the first node on its minted, acknowledged secret, and never releases" \
  || fail "minted secret, hello 500 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 54: a pod that would serve one node, whose node was stopped before it started, runs nothing ---
SB=$(new_sandbox first-ack-ended-no-reset)
start_stub "$SB" '{"ack":[{"status":409}],"hello":[{"status":204}],"end":[{"status":204}]}'
node_config exec-1 '{"runtime":"noreset"}' > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = ack ] && [ ! -e "$SB/records/exec-1" ] \
  && ok "a runtime without reset and a minted secret's ack answered 409: the stopped node is not run, and the loop exits 0" \
  || fail "one-node pod, ack 409 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 55: a minted secret's ack answered 410: the Worker's registry no longer knows the session ---
SB=$(new_sandbox first-ack-gone)
start_stub "$SB" '{"ack":[{"status":410}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = ack ] && [ "$(count_route "$SB" ack)" = 1 ] && [ ! -e "$SB/records/exec-1" ] \
  && grep -q -x -F 'session-loop: the session is over; not running node exec-1' "$SB/loop.out" \
  && ok "a minted secret's ack answered 410 exits 0 without running the node, as every other 410 does" \
  || fail "minted secret, ack 410 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 56: a minted secret's ack answered 401: the Worker refuses the session's credentials for good ---
SB=$(new_sandbox first-ack-refused)
start_stub "$SB" '{"ack":[{"status":401}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB"
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = ack ] && [ "$(count_route "$SB" ack)" = 1 ] && [ ! -e "$SB/records/exec-1" ] \
  && grep -q -x -F "session-loop: the Worker refused this session's credentials; exiting" "$SB/loop.out" \
  && ok "a minted secret's ack answered 401 is final: no retry, no node, exit 0" \
  || fail "minted secret, ack 401 (rc=$LOOP_RC, $(routes "$SB"): $(cat "$SB/loop.out"))"

# --- Test 57: the pod's own secret runs its node after an ack the Worker keeps failing ---
# The sleep shim skips the whole-second back-off, so the retries cost no wall time.
SB=$(new_sandbox first-pod-secret-unavailable)
start_stub "$SB" '{"ack":[{"status":503}],"hello":[{"status":204}],"release":[{"status":204}],"work":[{"status":410}]}'
node_config exec-1 > "$SB/workspace/config.json"
run_loop "$SB" JOB_SECRET=first-secret
[ "$LOOP_RC" -eq 0 ] && [ "$(routes "$SB")" = "ack hello release work" ] && [ "$(count_route "$SB" ack)" -gt 1 ] \
  && [ "$(grep -x '[0-9][0-9]*' "$SB/sleeps" 2>/dev/null | tr '\n' ' ')" = "1 2 4 8 15 " ] \
  && [ "$(rec "$SB" exec-1 JOB_SECRET)" = first-secret ] \
  && grep -q -x -F "session-loop: could not acknowledge node exec-1 (HTTP 503); running it on the pod's secret" "$SB/loop.out" \
  && ok "the pod's own secret: an ack that keeps failing is retried with back-off, then the first node runs on that secret" \
  || fail "pod secret, ack 503 (rc=$LOOP_RC, $(routes "$SB"), sleeps: $(tr '\n' ' ' < "$SB/sleeps" 2>/dev/null): $(cat "$SB/loop.out"))"

# --- Test 58: a Task worktree, a stray in-clone worktree and the Task branch do not reach the next node ---
SB=$(new_sandbox task-worktree)
with_repo "$SB"
REPO_CFG=$(jq -n --arg u "file://$SB/origin.git" '{repo_url: $u}')
start_stub "$SB" "$(jq -n --argjson w2 "$(work exec-2 '{}' "$(jq -c '. + {test_actions: ["step3", "observe_task_worktree"]}' <<< "$REPO_CFG")")" \
  '{hello: [{status: 204}], release: [{status: 204}], ack: [{status: 204}], work: [$w2, {status: 410}]}')"
node_config exec-1 "$(jq -c '. + {test_actions: ["step3", "leave_task_worktree"]}' <<< "$REPO_CFG")" > "$SB/workspace/config.json"
run_loop "$SB"
observed "$SB" exec-2 "worktrees-dir=gone" && observed "$SB" exec-2 "stray-wt=gone" \
  && observed "$SB" exec-2 "worktree-list=1" && observed "$SB" exec-2 "task-branch=gone" \
  && ok "a node's Task worktrees and Task branch are gone for the next node; the clone lists only its main tree" \
  || fail "worktree cleanup ($(tr '\n' ' ' < "$SB/records/exec-2/observed" 2>/dev/null); $(cat "$SB/loop.out"))"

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
