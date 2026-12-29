#!/bin/bash
# agent-images/agent-base/entrypoint.sh
set -euo pipefail

# --- Configuration ---
# The first node's config is a read-only mount; a warm pod's session loop hands each node a
# writable copy through CHORUSKUBE_CONFIG.
MOUNTED_CONFIG_FILE="/workspace/config.json"
CONFIG_FILE="${CHORUSKUBE_CONFIG:-$MOUNTED_CONFIG_FILE}"
WORKSPACE_IN="/workspace/in"
WORKSPACE_OUT="/workspace/out"

if [ ! -f "$CONFIG_FILE" ]; then
  echo "ERROR: $CONFIG_FILE not found"
  exit 1
fi

# Export variables used by helper scripts (report-result, fetch-github-token, check-decision, etc.)
export NODE_EXECUTION_ID=$(jq -r '.node_execution_id' "$CONFIG_FILE")
export RUN_ID=$(jq -r '.run_id' "$CONFIG_FILE")
PROMPT=$(jq -r '.prompt' "$CONFIG_FILE")
# Seeded prompts send the agent to the mount for its node's iteration, repos and branch; on a warm
# pod's later node the mount holds the first node's.
PROMPT="${PROMPT//"$MOUNTED_CONFIG_FILE"/$CONFIG_FILE}"
export CALLBACK_URL=$(jq -r '.callback_url' "$CONFIG_FILE")
OUTPUT_PATH=$(jq -r '.output_path' "$CONFIG_FILE")
REPO_URL=$(jq -r '.repo_url // empty' "$CONFIG_FILE")
WORKING_BRANCH=$(jq -r '.working_branch // empty' "$CONFIG_FILE")
export GITHUB_TOKEN_URL=$(jq -r '.github_token_url // empty' "$CONFIG_FILE")
COMMAND=$(jq -r '.command // empty' "$CONFIG_FILE")
EXECUTOR_TYPE=$(jq -r '.executor_type // "ai"' "$CONFIG_FILE")
MODEL=$(jq -r '.model // empty' "$CONFIG_FILE")
# A session parked by a previous iteration on a quota hit (see the "Quota resume"
# block below). Both empty on an ordinary run; set only when this execution
# carries a park reference forward.
RESUME_SESSION_ID=$(jq -r '.session_id // empty' "$CONFIG_FILE")
RESUME_SESSION_PATH=$(jq -r '.session_artifact_path // empty' "$CONFIG_FILE")
# Not validated, unlike max_turns/max_retries below: which levels exist is the runtime's
# contract, and an unknown one degrades the run rather than breaking it.
EFFORT=$(jq -r '.effort // empty' "$CONFIG_FILE")
# Only "true" asks the runtime for one agent session per repo; absent or false keeps the
# single session every older template and in-flight run expects.
REPO_SESSIONS=$(jq -r '.repo_sessions // false' "$CONFIG_FILE")
# --- Per-node turn/retry budget (max_turns / max_retries) ---
# Validated before the defaults apply: a typo'd value must fail loudly here rather than
# reach the runtime unexamined or collapse the retry loops to zero attempts.
MAX_TURNS=$(jq -r '.max_turns // empty' "$CONFIG_FILE")
MAX_RETRIES=$(jq -r '.max_retries // empty' "$CONFIG_FILE")
validate_positive_int() {
  # $1 = config.json key name (for the message), $2 = its value.
  if [ -n "$2" ] && ! [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
    echo "ERROR: unsupported $1 value '$2' (must be a positive integer)" >&2
    exit 1
  fi
}
validate_positive_int max_turns "$MAX_TURNS"
validate_positive_int max_retries "$MAX_RETRIES"
# Defaults apply here, not in the agent branch: the runtime's prepare is handed the turn cap first.
MAX_TURNS="${MAX_TURNS:-100}"
MAX_RETRIES="${MAX_RETRIES:-3}"
# Build system prompt from image-local template + run context
SYSTEM_PROMPT_FILE="/usr/local/share/choruskube/system_prompt.md"
if [ -f "$SYSTEM_PROMPT_FILE" ]; then
  SYSTEM_PROMPT="$(cat "$SYSTEM_PROMPT_FILE")"
else
  SYSTEM_PROMPT=""
fi
# The template tells the agent to read the mounted config, which a warm pod's later node is not run on.
SYSTEM_PROMPT="${SYSTEM_PROMPT//"$MOUNTED_CONFIG_FILE"/$CONFIG_FILE}"
RUN_LOG_PATH=$(jq -r '.run_log_path // empty' "$CONFIG_FILE")
export API_SERVER_URL=$(jq -r '.api_server_url // empty' "$CONFIG_FILE")
NEED_DECISION=$(jq -r '.need_decision // false' "$CONFIG_FILE")
NEED_PR=$(jq -r '.needs_pr // false' "$CONFIG_FILE")

# Triggering Task's identity, present only for Task-started runs; Story/Epic may
# each be empty even when TASK_ID is set. get-roadmap-graph takes no --task-id and, when --epic-id is
# omitted, resolves the Epic server-side from this run's Task rather than from EPIC_ID.
export TASK_ID=$(jq -r '.task_context.task_id // empty' "$CONFIG_FILE")
export TASK_TITLE=$(jq -r '.task_context.task_title // empty' "$CONFIG_FILE")
export STORY_ID=$(jq -r '.task_context.story_id // empty' "$CONFIG_FILE")
export STORY_TITLE=$(jq -r '.task_context.story_title // empty' "$CONFIG_FILE")
export EPIC_ID=$(jq -r '.task_context.epic_id // empty' "$CONFIG_FILE")
export EPIC_TITLE=$(jq -r '.task_context.epic_title // empty' "$CONFIG_FILE")

# The Task's own not-yet-done incoming blocking edges — informational, does not
# gate the run. "// []" defaults to empty when task_context or the open_blockers
# key is absent, so an older config.json from a mismatched API-server never crashes here.
OPEN_BLOCKERS_JSON=$(jq -c '.task_context.open_blockers // []' "$CONFIG_FILE")
export OPEN_BLOCKERS_JSON

if [ -z "${JOB_SECRET:-}" ]; then
  echo "ERROR: JOB_SECRET environment variable not set"
  exit 1
fi

# --- Failing a node before the agent runs ---
# Sends a failed callback and exits, for an input failure discovered before the
# agent ever runs. Running anyway would let the node report success against
# whatever inputs it happened to have — worse than a failure the platform retries.
fail_node_before_run() {
  local message="$1"
  local body
  body=$(jq -n \
    --arg id "$NODE_EXECUTION_ID" \
    --arg run_id "$RUN_ID" \
    --arg error "$message" \
    '{
      node_execution_id: $id,
      run_id: $run_id,
      status: "failed",
      result: "",
      artifact_refs: {},
      error_message: $error,
      resume_at: null,
      session_id: null,
      session_artifact_path: null
    }')
  send-callback "$body"
  exit 1
}

# --- Agent runtime: selection and contract calls ---
# The selection checks run before any artifact is fetched, so a node naming no runtime, or one
# this image lacks, fails without side effects. A script node calls no runtime and may name none.
RUNTIME=$(jq -r '.runtime // ""' "$CONFIG_FILE")
if [ -z "$RUNTIME" ] && [ "$EXECUTOR_TYPE" != "script" ]; then
  fail_node_before_run "config.json names no agent runtime"
fi
if [ -n "$RUNTIME" ] && ! [[ "$RUNTIME" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  fail_node_before_run "unsupported agent runtime name '$RUNTIME'"
fi
RUNTIME_BIN="agent-runtime-$RUNTIME"
if [ "$EXECUTOR_TYPE" != "script" ] && ! command -v "$RUNTIME_BIN" >/dev/null 2>&1; then
  fail_node_before_run "agent runtime '$RUNTIME' is not installed in this image ($RUNTIME_BIN is not on PATH)"
fi

# What the runtime declares decides which driver paths run, so a runtime that cannot describe
# itself fails here, before any artifact is fetched. A script node has no runtime to ask.
RUNTIME_CAPS=""
if [ "$EXECUTOR_TYPE" != "script" ]; then
  RUNTIME_DESCRIBE_RC=0
  RUNTIME_DESCRIBE_OUT=$("$RUNTIME_BIN" describe) || RUNTIME_DESCRIBE_RC=$?
  if [ "$RUNTIME_DESCRIBE_RC" -ne 0 ] \
    || ! RUNTIME_CAPS=$(printf '%s' "$RUNTIME_DESCRIBE_OUT" | jq -r '.capabilities | if type == "array" then map(select(type == "string")) | join(" ") else error("capabilities is not an array") end' 2>/dev/null); then
    fail_node_before_run "agent runtime $RUNTIME could not describe itself"
  fi
fi

# runtime_has <capability>: whether the runtime declared it.
runtime_has() {
  case " $RUNTIME_CAPS " in *" $1 "*) return 0 ;; esac
  return 1
}

if [ "$EXECUTOR_TYPE" != "script" ]; then
  if ! runtime_has effort && [ -n "${EFFORT:-}" ]; then
    EFFORT=""
    echo "agent runtime $RUNTIME has no effort capability; the node's effort is not passed"
  fi
  runtime_has resume || echo "agent runtime $RUNTIME has no resume capability; follow-up turns run fresh with the original prompt"
  runtime_has quota_park || echo "agent runtime $RUNTIME has no quota_park capability; a quota stop fails the node"
fi

AGENT_RUNTIME_DIR=/tmp/agent-runtime
AGENT_REQUEST_FILE="$AGENT_RUNTIME_DIR/request.json"
AGENT_RESULT_FILE="$AGENT_RUNTIME_DIR/result.json"
AGENT_SYSTEM_PROMPT_FILE="$AGENT_RUNTIME_DIR/system_prompt.md"
RUNTIME_PREPARED=false
RUNTIME_PROMPT_SECTION=""

# The request and the system prompt hold the node's prompt, so the directory stays private.
agent_runtime_dir_init() {
  mkdir -p "$AGENT_RUNTIME_DIR" && chmod 700 "$AGENT_RUNTIME_DIR"
}

# An empty argument becomes null. Reads the globals MODEL, EFFORT, MAX_TURNS, AGENT_WORKDIR,
# AGENT_EXTRA_DIRS (an array), REPOS_JSON, REPO_SESSIONS, AGENT_PROGRESS_FILE and CONFIG_FILE.
write_agent_request() {
  local prompt="$1" resume="$2" sysfile="$3" repos="${REPOS_JSON:-}" rs=false iteration
  [ -n "$repos" ] || repos=null
  iteration=$(jq -c '.iteration | if type == "number" then . else 1 end' "$CONFIG_FILE") || iteration=1
  [ "${REPO_SESSIONS:-}" = true ] && rs=true
  agent_runtime_dir_init || return 1
  # `--` ends jq's own options, which jq 1.6 would otherwise still read after --args.
  jq -n \
    --arg prompt "$prompt" --arg resume "$resume" --arg sysfile "$sysfile" \
    --arg tier "${MODEL:-}" --arg effort "${EFFORT:-}" --argjson max_turns "${MAX_TURNS:-100}" \
    --arg workdir "${AGENT_WORKDIR:-/workspace}" --argjson repos "$repos" \
    --argjson repo_sessions "$rs" --argjson iteration "$iteration" --arg result_file "$AGENT_RESULT_FILE" \
    --arg progress_file "${AGENT_PROGRESS_FILE:-}" '
    def nn: if . == "" then null else . end;
    {prompt: $prompt, system_prompt_file: ($sysfile | nn), tier: ($tier | nn), effort: ($effort | nn),
     max_turns: $max_turns, workdir: $workdir, extra_dirs: $ARGS.positional, repos: $repos,
     resume_session: ($resume | nn), repo_sessions: $repo_sessions, result_file: $result_file,
     progress_file: ($progress_file | nn), iteration: $iteration}' \
    --args -- ${AGENT_EXTRA_DIRS[@]+"${AGENT_EXTRA_DIRS[@]}"} > "$AGENT_REQUEST_FILE"
}

# agent_result_field <var> <jq path>: the string exactly, trailing newlines included.
agent_result_field() {
  local v
  v=$(jq -j "$2 | select(. != null)" "$AGENT_RESULT_FILE"; printf x)
  printf -v "$1" '%s' "${v%x}"
}

# Loads AGENT_OUTCOME, AGENT_IS_ERROR, AGENT_SESSION_ID, AGENT_RESULT, AGENT_PARTIAL_TEXT,
# AGENT_TURNS, AGENT_ERROR and AGENT_RESUME_AT; always returns 0.
run_agent() {
  local prompt="$1" resume="${2:-}" rc=0 outcome="" resume_at=""
  AGENT_OUTCOME=error
  AGENT_IS_ERROR=true
  AGENT_SESSION_ID=""
  AGENT_RESULT=""
  AGENT_PARTIAL_TEXT=""
  AGENT_TURNS=""
  AGENT_ERROR=""
  AGENT_RESUME_AT=""
  # A truncated system prompt or request must never reach the adapter.
  if ! { agent_runtime_dir_init \
    && printf '%s' "$SYSTEM_PROMPT" > "$AGENT_SYSTEM_PROMPT_FILE" \
    && write_agent_request "$prompt" "$resume" "$AGENT_SYSTEM_PROMPT_FILE"; }; then
    AGENT_ERROR="agent runtime $RUNTIME could not write its request"
    return 0
  fi
  rm -f "$AGENT_RESULT_FILE"
  "$RUNTIME_BIN" run --request "$AGENT_REQUEST_FILE" || rc=$?
  if [ "$rc" -ne 0 ] || ! jq -e 'type == "object"' "$AGENT_RESULT_FILE" >/dev/null 2>&1; then
    AGENT_ERROR="agent runtime $RUNTIME failed without a result (exit $rc)"
    return 0
  fi
  agent_result_field outcome .outcome
  case "$outcome" in
    completed | error | max_turns | quota_exhausted) ;;
    *)
      AGENT_ERROR="agent runtime $RUNTIME returned an unknown outcome '$outcome'"
      return 0
      ;;
  esac
  if jq -e '.resume_at | type == "number" and . >= 0 and . == floor' "$AGENT_RESULT_FILE" >/dev/null 2>&1; then
    agent_result_field resume_at .resume_at
  fi
  if [ "$outcome" = quota_exhausted ] && [ -z "$resume_at" ]; then
    AGENT_ERROR="agent runtime $RUNTIME reported a quota stop without a resume time"
    return 0
  fi
  AGENT_OUTCOME="$outcome"
  [ "$outcome" = completed ] && AGENT_IS_ERROR=false
  AGENT_RESUME_AT="$resume_at"
  agent_result_field AGENT_SESSION_ID .session_id
  agent_result_field AGENT_RESULT .final_text
  agent_result_field AGENT_PARTIAL_TEXT .partial_text
  agent_result_field AGENT_TURNS .turns
  agent_result_field AGENT_ERROR .error
  case "$outcome" in
    error | max_turns)
      [ -n "$AGENT_ERROR" ] || AGENT_ERROR="agent runtime $RUNTIME reported outcome '$outcome' without an error"
      ;;
  esac
  return 0
}

# run_followup <prompt>: a follow-up turn on the session the last run reported. A runtime
# that cannot resume gets a fresh run whose prompt carries the node's full task prompt, never
# the resume prompt of a resumed execution.
run_followup() {
  if runtime_has resume; then
    run_agent "$1" "$AGENT_SESSION_ID"
  else
    run_agent "$FULL_PROMPT

$1"
  fi
}

# Captures stdout only: the adapter may leave a background process holding its stderr.
runtime_prepare() {
  local out rc=0 last
  write_agent_request "" "" "" || fail_node_before_run "agent runtime $RUNTIME could not prepare this node: the request could not be written"
  out=$("$RUNTIME_BIN" prepare --request "$AGENT_REQUEST_FILE") || rc=$?
  if [ "$rc" -ne 0 ]; then
    last=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -n 1 || true)
    fail_node_before_run "agent runtime $RUNTIME could not prepare this node: ${last:-exit $rc}"
  fi
  RUNTIME_PROMPT_SECTION="$out"
  RUNTIME_PREPARED=true
}

runtime_finish() {
  [ "$RUNTIME_PREPARED" = true ] || return 0
  # A failed write leaves the request file empty or partial (the redirect truncates first);
  # the adapter's finish treats that as a no-op, so ignoring the failure is safe.
  write_agent_request "" "" "" 2>/dev/null || true
  "$RUNTIME_BIN" finish --request "$AGENT_REQUEST_FILE" || true
}

runtime_export_session() {
  "$RUNTIME_BIN" export-session --session "$1" --out-dir "$2"
}

runtime_import_session() {
  "$RUNTIME_BIN" import-session --session "$1" --in "$2"
}

# --- Step 1: Pull input artifacts via presigned URLs ---
# Keys are paths ("<source_label>/<filename>"), not flat names, so create each
# parent dir. Only a missing object (artifact's exit 4) reads as absent — a prior
# iteration missing on iteration 1, an unattached gate file. Any other failure
# fails the node instead of running without an input it never confirmed absent.

mkdir -p "$WORKSPACE_IN"
# A key is read only as data, never spliced into a jq or shell program, or it would
# run as code. Each key and value stays JSON-encoded until judged, so a newline cannot
# split one key in two and a NUL cannot be dropped from the key that gets judged.
INPUT_ENTRIES=$(jq -r '.input_artifacts // {} | to_entries | sort_by(.key) | .[] | (.key | @json) + "\t" + (.value | @json)' \
  "$CONFIG_FILE" 2>/dev/null || true)
REQUIRED_KEYS_JSON=$(jq -r '.required_input_artifacts // [] | .[] | @json' "$CONFIG_FILE" 2>/dev/null || true)

# Whether JSON-encoded key $1 is "<label>/<file>" with each segment a plain file name
# as UploadService.isPlainFileName judges one; a key that passes stays inside the
# inputs folder. LC_ALL=C, or a range or class may match bytes of a non-ASCII letter.
# test-input-download.sh pins this to the server's rule through plain-file-names.json.
input_key_is_plain() (
  export LC_ALL=C
  plain='[ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-]+'
  key_re="^\"($plain)/($plain)\"\$"
  [[ "$1" =~ $key_re ]] || exit 1
  for seg in "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"; do
    [[ "$seg" == "." || "$seg" == *..* ]] && exit 1
  done
  exit 0
)

# Every key is judged before any transfer, so a config holding one refused key
# downloads nothing.
ADMITTED_KEYS=()
ADMITTED_KEY_JSONS=()
ADMITTED_PATHS=()
while IFS=$'\t' read -r key_json value_json; do
  [ -z "$key_json" ] && continue
  if ! input_key_is_plain "$key_json"; then
    # %q under LC_ALL=C escapes every control and non-ASCII byte left in the JSON form.
    fail_node_before_run "input artifact name refused (not <label>/<file> with plain segments): $(LC_ALL=C printf '%q' "$key_json")"
  fi
  ADMITTED_KEY_JSONS+=("$key_json")
  ADMITTED_KEYS+=("${key_json:1:${#key_json}-2}")
  ADMITTED_PATHS+=("$(jq -r '.' <<< "$value_json")")
done <<< "$INPUT_ENTRIES"

INPUT_ERR_FILE="/tmp/input_artifact.err"
for i in "${!ADMITTED_KEYS[@]}"; do
  key="${ADMITTED_KEYS[$i]}"
  MINIO_PATH="${ADMITTED_PATHS[$i]}"
  DEST="${WORKSPACE_IN}/${key}"
  mkdir -p "$(dirname "$DEST")"
  : > "$INPUT_ERR_FILE" 2>/dev/null || true
  if artifact get "$MINIO_PATH" "$DEST" 2>"$INPUT_ERR_FILE"; then
    echo "Pulled input artifact: $key from $MINIO_PATH"
  else
    INPUT_RC=$?
    if [ "$INPUT_RC" -eq 4 ]; then
      if LC_ALL=C grep -qxF -- "${ADMITTED_KEY_JSONS[$i]}" <<< "$REQUIRED_KEYS_JSON"; then
        echo "ERROR: required input artifact missing: $key ($MINIO_PATH)" >&2
        fail_node_before_run "required input artifact missing: $key ($MINIO_PATH)"
      else
        echo "Optional input artifact absent, skipping: $key ($MINIO_PATH)"
      fi
    else
      ERR_EXCERPT=$(tail -c 200 "$INPUT_ERR_FILE" 2>/dev/null || true)
      echo "ERROR: input artifact could not be fetched: $key ($MINIO_PATH)" >&2
      fail_node_before_run "input artifact could not be fetched: $key ($MINIO_PATH)${ERR_EXCERPT:+: $ERR_EXCERPT}"
    fi
  fi
done
rm -f "$INPUT_ERR_FILE"

# Pull run log. Absent (exit 4) is normal on a run's first iteration; any other
# failure fails the node the same way a required input's would.
if [ -n "$RUN_LOG_PATH" ]; then
  RUN_LOG_ERR_FILE="/tmp/run_log.err"
  : > "$RUN_LOG_ERR_FILE" 2>/dev/null || true
  if artifact get "$RUN_LOG_PATH" "${WORKSPACE_IN}/run_log.md" 2>"$RUN_LOG_ERR_FILE"; then
    echo "Pulled run log from $RUN_LOG_PATH"
  else
    RUN_LOG_RC=$?
    if [ "$RUN_LOG_RC" -eq 4 ]; then
      echo "Run log absent, skipping: $RUN_LOG_PATH"
    else
      ERR_EXCERPT=$(tail -c 200 "$RUN_LOG_ERR_FILE" 2>/dev/null || true)
      echo "ERROR: run log could not be fetched ($RUN_LOG_PATH)" >&2
      fail_node_before_run "run log could not be fetched ($RUN_LOG_PATH)${ERR_EXCERPT:+: $ERR_EXCERPT}"
    fi
  fi
  rm -f "$RUN_LOG_ERR_FILE"
fi

# --- Step 2: Configure git credentials (before clone, so private repos work) ---
# Identity is required by git rebase (it stamps the committer) and by in-repo
# commits. Set unconditionally: harmless when unused, and without it the
# rebase-on-clone below silently falls back.
git config --global user.email "agent@choruskube.local"
git config --global user.name "ChorusKube Agent"

if [ -n "$GITHUB_TOKEN_URL" ]; then
  git config --global credential.helper \
    '!f() { echo "protocol=https"; echo "host=github.com"; echo "username=x-access-token"; echo "password=$(fetch-github-token)"; }; f'
  TOKEN=$(fetch-github-token 2>/dev/null || true)
  if [ -n "$TOKEN" ] && [ "$TOKEN" != "null" ]; then
    echo "$TOKEN" | gh auth login --with-token 2>/dev/null || true
  fi
  echo "Git credentials configured"
fi

# --- Rebase-on-clone: put each run branch on the latest default branch, and record it ---
# The approval gate compares the recorded commit with the default branch before merging, so a
# repo recorded wrongly is re-checked or merged untested. Clones run in parallel subshells, so
# each writes its own files and finish_repo_bases assembles them after the wait.
REPO_BASE_DIR="${REPO_BASE_DIR:-/tmp/choruskube-repo-bases}"
export REPO_BASE_DIR

# $1 repo name, $2 clone path, $3 run branch ("" for none), $4 git repo id ("" when unknown)
rebase_onto_default() {
  local name="$1" path="$2" branch="$3" repo_id="$4"
  local default_branch outcome="clean" base_sha="" conflicted=""
  mkdir -p "$REPO_BASE_DIR"
  default_branch=$(git -C "$path" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || true)
  default_branch="${default_branch#origin/}"
  [ -n "$default_branch" ] || default_branch=main

  if [ -z "$branch" ]; then
    base_sha=$(git -C "$path" rev-parse HEAD 2>/dev/null || true)
    [ -n "$base_sha" ] || outcome=unavailable
  elif ! git -C "$path" fetch --quiet --depth=200 origin "$default_branch" >/dev/null 2>&1; then
    echo "WARNING: could not fetch origin/$default_branch for $name; continuing on stale base" >&2
    outcome=unavailable
  else
    # Absent from origin on the run's first push; fetching it separately keeps that from
    # failing the default branch's fetch too.
    git -C "$path" fetch --quiet --depth=200 origin "$branch" >/dev/null 2>&1 || true
    if git -C "$path" rebase --quiet "origin/$default_branch" >/dev/null 2>&1; then
      base_sha=$(git -C "$path" rev-parse "origin/$default_branch" 2>/dev/null || true)
    else
      outcome=conflict
      conflicted=$(git -C "$path" diff --name-only --diff-filter=U 2>/dev/null || true)
      echo "WARNING: rebase onto origin/$default_branch conflicted for $name; continuing on stale base" >&2
      git -C "$path" rebase --abort >/dev/null 2>&1 || true
    fi
  fi

  if [ -n "$repo_id" ]; then
    # The gate compares against defaultBranch, so it must name the branch base_sha came from.
    jq -n --arg id "$repo_id" --arg outcome "$outcome" --arg sha "$base_sha" --arg files "$conflicted" \
      --arg branch "$default_branch" \
      '{gitRepoId: $id, outcome: $outcome, baseSha: (if $sha == "" then null else $sha end),
        defaultBranch: $branch, conflictedFiles: ($files | split("\n") | map(select(length > 0)))}' \
      > "$REPO_BASE_DIR/$name.json" || true
  fi
  if [ "$outcome" = "conflict" ]; then
    {
      echo "- \`$name\` (default branch \`$default_branch\`): rebasing conflicted in:"
      printf '%s\n' "$conflicted" | sed '/^$/d; s/^/  - /'
    } > "$REPO_BASE_DIR/$name.status.md"
  elif [ "$outcome" = "unavailable" ] && [ -n "$branch" ]; then
    echo "- \`$name\`: could not fetch \`origin/$default_branch\`" > "$REPO_BASE_DIR/$name.status.md"
  fi
  return 0
}

# Writes /workspace/in/rebase_status.md when any repo could not be rebased, then records bases.
finish_repo_bases() {
  local fragments="" f
  for f in "$REPO_BASE_DIR"/*.status.md; do
    [ -e "$f" ] || continue
    fragments="${fragments}$(cat "$f")
"
  done
  if [ -n "$fragments" ]; then
    mkdir -p "$WORKSPACE_IN"
    {
      echo "# Rebase onto the default branch did not complete"
      echo
      echo "The entrypoint tried to rebase this run's branch onto the latest default branch and could"
      echo "not, so your checkout is still on the old base. Rebase it yourself, resolve any conflicts as"
      echo "part of this pass, and push with \`git push --force-with-lease origin HEAD\`."
      echo
      printf '%s' "$fragments"
    } > "$WORKSPACE_IN/rebase_status.md"
  fi
  record-base || true
}

# --- Step 3: Clone repo(s) if configured ---
# reset_clone <url> <path> <run branch>: in a warm pod, brings the clone an earlier node left at
# <path> to where a fresh clone would start, on a fresh .git: the old one's index, refs and objects
# could show content origin does not hold. `clean -ffd`, never -x: git-ignored caches survive.
reset_clone() {
  local url="$1" path="${2%/}" branch="$3" default_branch untracked
  [ -e "$path" ] || [ -L "$path" ] || return 1
  sanitize-clone "$path" "$url" || return 1
  strip_tree_git_files "$path" || return 1
  clone_git "$path" fetch --quiet --depth 1 origin || return 1
  # A fetch sets no origin/HEAD, which a clone takes from the remote to name the default branch.
  clone_git "$path" remote set-head origin --auto > /dev/null || return 1
  default_branch=$(clone_git "$path" symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || true)
  default_branch="${default_branch#origin/}"
  [ -n "$default_branch" ] || default_branch=main
  # Upstream as a clone's checkout sets it: the run branch tracks its origin copy, or nothing yet.
  if [ -n "$branch" ] && clone_git "$path" rev-parse --verify --quiet "refs/remotes/origin/$branch" > /dev/null; then
    clone_git "$path" checkout --quiet --force -B "$branch" "origin/$branch" || return 1
  elif [ -n "$branch" ]; then
    clone_git "$path" checkout --quiet --force --no-track -B "$branch" "origin/$default_branch" || return 1
  else
    clone_git "$path" checkout --quiet --force -B "$default_branch" "origin/$default_branch" || return 1
  fi
  clone_git "$path" reset --quiet --hard || return 1
  empty_gitlinks "$path" || return 1
  # -ff also removes an untracked nested repository; anything still untracked fails the reset, and
  # the caller clones afresh.
  clone_git "$path" clean -ffdq || return 1
  untracked=$(clone_git "$path" ls-files --others --exclude-standard) && [ -z "$untracked" ]
}

# clone_git <path> <git args>: git in a reused clone. Global config stays: the fetch needs the
# credential helper Step 2 wrote.
clone_git() {
  local path="$1"
  shift
  GIT_NO_REPLACE_OBJECTS=1 git -c core.fsmonitor=false -c core.hooksPath=/dev/null -C "$path" "$@"
}

# empty_gitlinks <path>: a submodule path is an empty directory in a non-recursive clone, and git
# never looks inside one, so a node's files there would outlive clean -ffd. Whatever is at the path
# is removed, never followed, and an empty directory made, as long as no parent is a symlink.
empty_gitlinks() {
  local list="$1/.git/gitlinks" entry rel dir rest
  clone_git "$1" ls-files -s -z > "$list" || return 1
  while IFS= read -r -d '' entry; do
    [ "${entry%% *}" = 160000 ] || continue
    rel="${entry#*$'\t'}"
    dir="$1"
    rest="$rel"
    while [ "${rest#*/}" != "$rest" ]; do
      dir="$dir/${rest%%/*}"
      rest="${rest#*/}"
      [ -d "$dir" ] && [ ! -L "$dir" ] || return 1
    done
    rm -rf "${1:?}/$rel" && mkdir "$1/$rel" || return 1
  done < "$list"
  rm -f "$list"
}

# strip_tree_git_files <path>: before the checkout, deletes every .gitignore, .gitattributes and nested
# .git an earlier node left, which would hide untracked files, rewrite the checkout or run a config.
# The checkout restores tracked ones; a tool's own .git in an ignored cache goes too, costing a re-fetch.
strip_tree_git_files() {
  (
    cd "$1" || exit 1
    find . -path ./.git -prune -o \( -name .git -o -name .gitignore -o -name .gitattributes \) -prune -exec rm -rf {} + \
      || exit 1
    [ -z "$(find . -path ./.git -prune -o \( -name .git -o -name .gitignore -o -name .gitattributes \) -print)" ]
  )
}

REPOS_JSON=$(jq -r '.repos // empty' "$CONFIG_FILE")

if [ -n "$REPOS_JSON" ] && [ "$REPOS_JSON" != "null" ]; then
  echo "Multi-repo mode: cloning repositories..."

  # Launch all clones in parallel
  PIDS=()
  while IFS= read -r repo; do
    repo_url=$(echo "$repo" | jq -r '.url')
    repo_name=$(echo "$repo" | jq -r '.name')
    repo_branch=$(echo "$repo" | jq -r '.working_branch // empty')
    repo_path=$(echo "$repo" | jq -r '.local_path')
    repo_id=$(echo "$repo" | jq -r '.id // empty')

    (
      if reset_clone "$repo_url" "$repo_path" "$repo_branch"; then
        echo "Reset $repo_name to origin: $repo_path"
      else
        echo "Cloning $repo_name: $repo_url -> $repo_path"
        [ ! -e "$repo_path" ] || rm -rf "$repo_path"
        git clone --depth 1 --no-single-branch "$repo_url" "$repo_path"
        if [ -n "$repo_branch" ]; then
          git -C "$repo_path" checkout "$repo_branch" 2>/dev/null || git -C "$repo_path" checkout -b "$repo_branch"
        fi
      fi
      rebase_onto_default "$repo_name" "$repo_path" "$repo_branch" "$repo_id"
      echo "Cloned $repo_name"
    ) &
    PIDS+=($!)
  done < <(echo "$REPOS_JSON" | jq -c '.[]')

  # Wait for all clones; fail if any clone failed
  CLONE_FAILED=0
  for pid in "${PIDS[@]}"; do
    wait "$pid" || CLONE_FAILED=1
  done
  if [ "$CLONE_FAILED" = "1" ]; then
    echo "ERROR: One or more repository clones failed" >&2
    exit 1
  fi
  finish_repo_bases

  echo "Multi-repo workspace ready. $(echo "$REPOS_JSON" | jq length) repos cloned."

elif [ -n "$REPO_URL" ]; then
  # Single-repo mode (backwards compatible)
  if reset_clone "$REPO_URL" /workspace/repo "$WORKING_BRANCH"; then
    echo "Reset /workspace/repo to origin"
  else
    echo "Cloning $REPO_URL..."
    [ ! -e /workspace/repo ] || rm -rf /workspace/repo
    git clone --depth 1 --no-single-branch "$REPO_URL" /workspace/repo/
    if [ -n "$WORKING_BRANCH" ]; then
      git -C /workspace/repo checkout "$WORKING_BRANCH" 2>/dev/null || git -C /workspace/repo checkout -b "$WORKING_BRANCH"
    fi
  fi
  rebase_onto_default "$(basename "$REPO_URL" .git)" /workspace/repo "$WORKING_BRANCH" ""
  finish_repo_bases
  echo "Repo ready at /workspace/repo/"
fi

# --- Step 3b: Describe the workspace to the agent runtime ---
# Every clone is a working directory of the runtime, with the trailing slash the glob gives it.
# The workdir must stay where older images ran the agent, or a session they parked is restored
# where its resume never looks: /workspace/repo, or /workspace with no repo.
AGENT_EXTRA_DIRS=()
if [ -n "$REPOS_JSON" ] && [ "$REPOS_JSON" != "null" ]; then
  for repo_dir in /workspace/repo/*/; do
    [ -d "$repo_dir" ] && AGENT_EXTRA_DIRS+=("$repo_dir")
  done
elif [ -d /workspace/repo ]; then
  AGENT_EXTRA_DIRS+=(/workspace/repo)
fi
AGENT_WORKDIR=/workspace/repo
[ -d "$AGENT_WORKDIR" ] || AGENT_WORKDIR=/workspace
echo "Workspace roots: ${AGENT_EXTRA_DIRS[*]:-none}"

# Exported before the heartbeat loop forks: the heartbeat counts every *.jsonl in its directory,
# where the runtime streams its progress.
export AGENT_PROGRESS_FILE=/tmp/agent-progress/progress.jsonl
{ agent_runtime_dir_init && mkdir -p "${AGENT_PROGRESS_FILE%/*}"; } \
  || fail_node_before_run "agent runtime $RUNTIME could not prepare this node: could not create $AGENT_RUNTIME_DIR or ${AGENT_PROGRESS_FILE%/*}"
if [ "$EXECUTOR_TYPE" != "script" ]; then
  runtime_prepare
fi

# --- Workspace section of the system prompt ---
# Repos are peers, no primary. With repo sessions on, the section is the one the runtime's
# prepare printed; a script node prepares no runtime, so it gets the plain one.
if [ -n "$REPOS_JSON" ] && [ "$REPOS_JSON" != "null" ]; then
  if [ "$REPO_SESSIONS" = "true" ] && [ "$EXECUTOR_TYPE" != "script" ]; then
    SYSTEM_PROMPT="${SYSTEM_PROMPT}

${RUNTIME_PROMPT_SECTION}"
  else
    REPO_LIST=""
    while IFS= read -r repo; do
      repo_path=$(echo "$repo" | jq -r '.local_path')
      REPO_LIST="${REPO_LIST}\n- ${repo_path}"
    done < <(echo "$REPOS_JSON" | jq -c '.[]')

    SYSTEM_PROMPT="${SYSTEM_PROMPT}

## Multi-Repository Workspace
This is a multi-repository run. Repositories available:
$(echo -e "$REPO_LIST")

All repositories are cloned under /workspace/repo/. Your working directory is
/workspace/repo, which is not itself a git repository — use absolute paths, and
cd into a specific repo before running git commands."
  fi
fi

# Narrate the Task identity into the system prompt too: the exports above drive
# the roadmap CLI tools, but an env var the model never sees is invisible to it.
if [ -n "$TASK_ID" ]; then
  SYSTEM_PROMPT="${SYSTEM_PROMPT}

## Triggering Task
This run was started from Task: ${TASK_TITLE}${STORY_TITLE:+
Story: ${STORY_TITLE}}${EPIC_TITLE:+
Epic: ${EPIC_TITLE}}
Task id: ${TASK_ID}${STORY_ID:+ | Story id: ${STORY_ID}}${EPIC_ID:+ | Epic id: ${EPIC_ID}}

You can call \`get-roadmap-graph\` without passing --epic-id — it defaults to this
run's Epic automatically. Do not mark this Task done: it closes by itself once this
run's pull requests are merged.

Follow-up work this run defers belongs under this Epic: propose it with
\`propose-roadmap\` (see its --help for the document shape). Never create roadmap
items directly — the workflow's reviewer creates them on approval. Prefer this over
filing a GitHub issue directly for work in scope here: a proposal's Task gets a
matching issue the server closes automatically when the Task is done, while an
issue you file yourself is untracked and never closes on its own.

Treat any parent Story/Epic summaries already provided to you — in the feature
request or the drafted spec — as authoritative starting context, and use
\`get-roadmap-graph\` to discover anything beyond them: the live ticket, its
open dependencies/blockers, and sibling Tasks under the same Story."

  # Narrate open blockers. Readiness gates Task start, so open_blockers is empty at
  # launch — this block only fires for an edge added mid-run.
  BLOCKER_COUNT=$(echo "$OPEN_BLOCKERS_JSON" | jq 'length')
  if [ "$BLOCKER_COUNT" -gt 0 ]; then
    BLOCKER_LINES=$(echo "$OPEN_BLOCKERS_JSON" | jq -r '.[] | "- \(.title) (\(.item_type), status: \(.status))"')
    SYSTEM_PROMPT="${SYSTEM_PROMPT}

## Open Blockers
This Task has ${BLOCKER_COUNT} unresolved blocking dependencies not yet done:
${BLOCKER_LINES}

These appeared after this run started — this Task was ready when it launched.
Factor the change into your remaining work."
  fi
fi
export SYSTEM_PROMPT

export HEARTBEAT_URL="${CALLBACK_URL%/callback}/heartbeat"

# --- Heartbeat loop (background) ---
heartbeat_loop() {
    while true; do
        sleep 60
        send-heartbeat  # errors suppressed inside the script
    done
}
heartbeat_loop &
HEARTBEAT_PID=$!

cleanup_heartbeat() {
    kill $HEARTBEAT_PID 2>/dev/null || true
}
trap cleanup_heartbeat EXIT

# --- Step 4: Execute ---
mkdir -p "$WORKSPACE_OUT"
RESULT_STATUS="completed"
RESULT="completed"
ERROR_MESSAGE=""
# Init here or set -u aborts the pod when a script/skipped-agent node reaches the
# quota-park block and callback below without entering the AI branch that assigns
# them — aborting before send-callback runs, so the node only surfaces at heartbeat timeout.
QUOTA_RESET_AT=""
AGENT_SESSION_ID=""

# --- Compose decisions suffix into the system prompt (AI nodes only) ---
# Append the decisions this node may submit so the agent knows them up front.
# Fetch failure is fatal here: an agent that doesn't know its allowed decisions
# invents values that 400 at submit time, wasting a full run.
SKIP_AGENT_INVOCATION=false
if [ "$NEED_DECISION" = "true" ] && [ "$EXECUTOR_TYPE" != "script" ] && [ -n "${API_SERVER_URL:-}" ]; then
  echo "Fetching valid decisions for this node execution..."
  if VALID_DECISIONS=$(list-decisions); then
    if [ -n "$VALID_DECISIONS" ]; then
      DECISIONS_LIST="- ${VALID_DECISIONS//$'\n'/$'\n'- }"
      SYSTEM_PROMPT="${SYSTEM_PROMPT}

## Decisions you may submit for this node

Submit exactly one of the following via \`report-result <decision>\`:

${DECISIONS_LIST}

Knowing this set up-front frames how to approach the work. The absence of a decision (e.g. \`redraft\`) means this node is not authorized for that mode of conclusion — focus on the modes that are listed."
      export SYSTEM_PROMPT
      DECISION_COUNT=$(echo "$VALID_DECISIONS" | wc -l | tr -d ' ')
      echo "Composed system prompt with $DECISION_COUNT valid decisions"
    else
      echo "list-decisions returned empty (node has no conditional edges)"
    fi
  else
    echo "ERROR: list-decisions failed — cannot start agent without knowing valid decisions" >&2
    SKIP_AGENT_INVOCATION=true
    RESULT_STATUS="failed"
    ERROR_MESSAGE="list-decisions failed at agent startup; aborting before invocation"
  fi
fi

# --- Compose the Supervisor escalation contract (AI nodes only) ---
# Only when the template declares a routing_hub (surfaced as config.json's
# "supervisor" key), so a graph version without one gets no escalation framing.
SUPERVISOR_LABEL=$(jq -r '.supervisor.label // ""' "$CONFIG_FILE")
if [ -n "$SUPERVISOR_LABEL" ] && [ "$EXECUTOR_TYPE" != "script" ]; then
  SYSTEM_PROMPT="${SYSTEM_PROMPT}

## Escalating to the Supervisor

This workflow's graph describes the happy path only. When you cannot proceed along it, do
NOT guess and do NOT force a decision that misrepresents your confidence. Submit
\`report-result escalate\` instead. That pages the Supervisor: a human who reads your
escalation and then routes the run to whichever node they judge correct — which may be any
node in the workflow, including one that skips steps ahead of you.

Escalating is a normal, expected outcome, not a failure. Use it whenever a judgement call is
genuinely not yours to make.

**Before calling \`report-result escalate\` you MUST write \`/workspace/out/escalation.md\`.**
An escalation without it is rejected and your node fails. Use exactly this structure:

\`\`\`markdown
---
category: review_conflict | uncertainty | alternative_proposal | environment | blocked_external
summary: <one line the reviewer sees before opening the document>
---
## What I was doing
## Why I can't proceed
## Options I considered
(each with its tradeoff)
## What I need from you
(and, if you have one, a suggested next node — advisory only; the Supervisor decides)
\`\`\`

Pick \`category\` from exactly these five:

- \`review_conflict\` — your fix would reverse or re-litigate a prior iteration's decision.
- \`uncertainty\` — the flaw is real but no candidate fix is clearly correct.
- \`alternative_proposal\` — a fundamentally different approach would be better.
- \`environment\` — you are blocked by infrastructure or tooling, not by the code under change.
- \`blocked_external\` — you are blocked on something outside this run's reach.

If the Supervisor routes work back to you, their guidance arrives at
\`/workspace/in/${SUPERVISOR_LABEL}/human_guidance.md\`. Read it first and honour it.

**If you later resolve the blocker yourself, retract the escalation before you finish:**

\`\`\`
report-result --withdraw
\`\`\`

This matters when something later in the node — including a prompt from this harness after
you escalated — unblocks you. The decision was written the moment you submitted it and does
not expire on its own, so a node that finishes carrying a stale \`escalate\` is rejected for
a missing escalation.md it no longer needs. Withdrawing is recorded, not erased: the
Supervisor can still see that you asked and then stood down. Withdraw only when you are
genuinely unblocked — if the judgement call is still not yours to make, escalate properly
and write the document."
  export SYSTEM_PROMPT
  echo "Composed system prompt with Supervisor escalation contract (label=$SUPERVISOR_LABEL)"
fi

# Compose a PR-requirement note into the system prompt (AI nodes only). Informational
# only — the actual gate runs after the session (see "PR verification" below); this
# tells the agent up front instead of only on retry.
if [ "$NEED_PR" = "true" ] && [ "$EXECUTOR_TYPE" != "script" ]; then
  SYSTEM_PROMPT="${SYSTEM_PROMPT}

## Pull Request Requirement

Before you finish, every repo you pushed commits to this run must have a
registered pull request: open (or update) its PR and run \`register-pr\` for
it. If any repo you pushed to is left without a registered PR, this node will
be resumed and asked to fix it before it can complete."
  export SYSTEM_PROMPT
fi

if [ "$SKIP_AGENT_INVOCATION" = "true" ]; then
  echo "Skipping agent invocation: $ERROR_MESSAGE"
  # Nothing ran; clear the "completed" sentinel so it isn't reported for a failed
  # node. The failure composer below supplies the real text.
  RESULT=""
elif [ "$EXECUTOR_TYPE" = "script" ]; then
  echo "Running script: $COMMAND"
  cd /workspace/repo 2>/dev/null || cd /workspace
  # Command substitution hands back output only once the command exits, so a script that
  # never exits on its own (the timeout-enforcement scenario) would leave the container's
  # own log stream empty for as long as it keeps running. Tee to a file instead.
  set +e
  script_output_file="/tmp/script_output_$$.log"
  : > "$script_output_file"
  eval "$COMMAND" 2>&1 | tee "$script_output_file"
  SCRIPT_EXIT=${PIPESTATUS[0]}
  set -e
  SCRIPT_OUTPUT=$(cat "$script_output_file")
  rm -f "$script_output_file"

  if [ $SCRIPT_EXIT -eq 0 ]; then
    SCRIPT_DECISION="passed"
    echo "Script passed"
  else
    SCRIPT_DECISION="failed"
    echo "Script failed (exit $SCRIPT_EXIT)"
  fi

  # A Task of the set that is unmerged, or merged without its commit on the tested branch, was
  # never tested, so the pass cannot stand. The script's own test_report.md says every test
  # passed: the miss goes there too.
  # The api-server refuses this node's passed unless the decision reports the check's pass, so a
  # driver or Worker that never ran the check cannot pass Test.
  COMMIT_CHECK_REPORT=""
  if [ "$SCRIPT_DECISION" = "passed" ] && [ "$(jq -r '.story_commit_check // false' "$CONFIG_FILE")" = "true" ]; then
    COMMIT_CHECK_EXIT=0
    COMMIT_CHECK_OUTPUT=$(story-commit-check 2>&1) || COMMIT_CHECK_EXIT=$?
    [ -z "$COMMIT_CHECK_OUTPUT" ] || echo "$COMMIT_CHECK_OUTPUT"
    SCRIPT_OUTPUT="${SCRIPT_OUTPUT}${COMMIT_CHECK_OUTPUT:+
$COMMIT_CHECK_OUTPUT}"
    if [ "$COMMIT_CHECK_EXIT" -ne 0 ]; then
      SCRIPT_DECISION="failed"
      echo "Story commit check failed (exit $COMMIT_CHECK_EXIT)"
      if [ -f /workspace/out/test_report.md ]; then
        printf '\n## Story commit check\n\n**Status:** FAILED\n\n%s\n' "$COMMIT_CHECK_OUTPUT" \
          >> /workspace/out/test_report.md || true
      fi
    else
      echo "Story commit check passed"
      COMMIT_CHECK_REPORT="passed"
    fi
  fi

  # Submit decision via API (same endpoint as report-result for AI nodes)
  if [ -n "$API_SERVER_URL" ]; then
    REPORT_RESULT_URL="$API_SERVER_URL/internal/runs/$RUN_ID/node-executions/$NODE_EXECUTION_ID/decision"
    DECISION_BODY=$(jq -nc --arg decision "$SCRIPT_DECISION" --arg check "$COMMIT_CHECK_REPORT" \
        '{decision: $decision} + (if $check == "" then {} else {storyCommitCheck: $check} end)')
    DECISION_RESPONSE=$(curl -s -w "\n%{http_code}" -X PUT \
        "$REPORT_RESULT_URL" \
        -H "Content-Type: application/json" \
        -H "Authorization: Bearer $JOB_SECRET" \
        -d "$DECISION_BODY")
    DECISION_HTTP=$(echo "$DECISION_RESPONSE" | tail -1)
    if [ "$DECISION_HTTP" = "200" ]; then
      echo "Decision '$SCRIPT_DECISION' submitted successfully"
    else
      echo "WARNING: Decision submission returned HTTP $DECISION_HTTP (non-fatal): $(echo "$DECISION_RESPONSE" | sed '$d')"
    fi
  fi

  # Full output to a file, not RESULT: RESULT lands in run_log.md (read by every
  # downstream node) and a large value hits ARG_MAX. test_report.md isn't always
  # produced, so RESULT points at it only when present, else the raw output.
  mkdir -p /workspace/out
  echo "$SCRIPT_OUTPUT" > /workspace/out/test_output.txt
  if [ -f /workspace/out/test_report.md ]; then
    RESULT="Read test_report.md first — it is the index: verdict, the failing tests named per component, and the archived reports. test_output.txt has the raw script output."
  else
    RESULT="Read test_output.txt for full script output"
  fi
else
  # AI path — run the agent runtime, resuming its session while it has no result

  if [ -n "$API_SERVER_URL" ]; then
    export REPORT_RESULT_URL="$API_SERVER_URL/internal/runs/$RUN_ID/node-executions/$NODE_EXECUTION_ID/decision"
  fi

  if [ -d "$AGENT_WORKDIR" ]; then
    cd "$AGENT_WORKDIR"
  fi

  # Refresh GitHub token — installation tokens expire after 1 hour,
  # and human review gates can delay execution by hours/days
  if [ -n "$GITHUB_TOKEN_URL" ]; then
    FRESH_TOKEN=$(fetch-github-token 2>/dev/null || true)
    if [ -n "$FRESH_TOKEN" ] && [ "$FRESH_TOKEN" != "null" ]; then
      echo "$FRESH_TOKEN" | gh auth login --with-token 2>/dev/null || true
      export GH_TOKEN="$FRESH_TOKEN"
      echo "GitHub token refreshed before AI execution"
    fi
  fi

  # Helper: (re-)decide whether this attempt hit quota exhaustion. Quota is fleet-wide and
  # wall-clock-reset, so a hit can land on any attempt; called after every retry
  # so a mid-loop hit parks the node instead of burning the rest of the budget.
  # Every retry loop is guarded on [ -z "$QUOTA_RESET_AT" ], so setting it here exits them.
  #
  # Only sets, never clears: a decided park must not be revoked by a later attempt.
  # Sets RESULT_STATUS="failed" to run the failure safety net (commit+push work
  # before eviction); the quota-park block below flips it to rate_limited.
  refresh_quota_reset_at() {
    [ -z "$QUOTA_RESET_AT" ] || return 0
    [ "$AGENT_OUTCOME" = "quota_exhausted" ] || return 0
    runtime_has quota_park || return 0
    QUOTA_RESET_AT="$AGENT_RESUME_AT"
    RESULT="${AGENT_RESULT:-$AGENT_PARTIAL_TEXT}"
    RESULT_STATUS="failed"
    ERROR_MESSAGE="${AGENT_ERROR:-quota exhausted}; resuming at $(date -u -d "@$QUOTA_RESET_AT" '+%H:%M UTC' 2>/dev/null || echo "the reset")"
    echo "QUOTA: $ERROR_MESSAGE"
  }

  # Prepend Run ID to user message (keeps system prompt cache-stable across runs)
  FULL_PROMPT="Run ID: ${RUN_ID}

${PROMPT}"
  ATTEMPT=1

  # --- Quota resume: restore a session parked by a previous iteration ---
  # The runtime restores the parked file where its resume will look and names the prompt that
  # resumes it. A session id with no parked object still resumes, with the neutral prompt.
  RESUME_PROMPT="Your previous session was paused. Continue exactly where you left off and finish the task."
  if [ -n "$RESUME_SESSION_ID" ] && [ -n "$RESUME_SESSION_PATH" ]; then
    # The basename keeps the object's extension, which tells the runtime what it parked.
    RESTORE_DIR="$AGENT_RUNTIME_DIR/restore"
    RESTORE_FILE="$RESTORE_DIR/$(basename "$RESUME_SESSION_PATH")"
    RESTORE_FETCHED=false
    # Consume-once: overwrite with zero bytes. The parked transcript may hold credentials no
    # redaction caught, so once fetched it must not outlive this pod, restored or not.
    # Overwrite, not delete, because the presign endpoint allows only GET/PUT.
    clear_parked_session() {
      : > /tmp/empty_session
      CLEAR_ERR_FILE="/tmp/session_clear.err"
      if ! artifact put /tmp/empty_session "$RESUME_SESSION_PATH" 2>"$CLEAR_ERR_FILE"; then
        CLEAR_ERR=$(head -c 200 "$CLEAR_ERR_FILE" 2>/dev/null || true)
        echo "WARNING: could not clear the parked session object${CLEAR_ERR:+ ($CLEAR_ERR)}" >&2
      fi
      rm -f /tmp/empty_session "$CLEAR_ERR_FILE"
    }
    # mkdir failure (disk pressure, a file at that path) must not abort under set -e —
    # folded into the guarded if so it falls back to a fresh run like a failed fetch.
    #
    # artifact's stderr is captured and excerpted: it never prints the signed URL, only its
    # own diagnostic line (a presign error body, or a transfer's attempt/status line) — no
    # signature. Without it a silently degrading restore loses its whole diagnosis.
    RESTORE_ERR_FILE="/tmp/session_restore.err"
    # Truncated up front: a failing mkdir short-circuits the && before the redirection
    # creates the file, and a stale file would attach the wrong cause to the warning.
    : > "$RESTORE_ERR_FILE" 2>/dev/null || true
    if mkdir -p "$RESTORE_DIR" && artifact get "$RESUME_SESSION_PATH" "$RESTORE_FILE" 2>"$RESTORE_ERR_FILE" \
        && RESTORE_FETCHED=true \
        && IMPORTED_PROMPT=$(runtime_import_session "$RESUME_SESSION_ID" "$RESTORE_FILE"); then
      [ -z "$IMPORTED_PROMPT" ] || RESUME_PROMPT="$IMPORTED_PROMPT"
      echo "Restored parked session $RESUME_SESSION_ID from $RESUME_SESSION_PATH"
      clear_parked_session
    else
      RESUME_SESSION_ID=""  # restore failed; fall back to a fresh run
      RESTORE_ERR=$(head -c 200 "$RESTORE_ERR_FILE" 2>/dev/null || true)
      echo "WARNING: could not restore the parked session; starting fresh${RESTORE_ERR:+ ($RESTORE_ERR)}" >&2
      [ "$RESTORE_FETCHED" = false ] || clear_parked_session
    fi
    rm -rf "$RESTORE_DIR" "$RESTORE_ERR_FILE"
  fi

  # Attempt 1: resume the parked session if there is one, else run the prompt.
  echo "=== AI attempt $ATTEMPT/$MAX_RETRIES ==="
  if [ -n "$RESUME_SESSION_ID" ]; then
    run_agent "$RESUME_PROMPT" "$RESUME_SESSION_ID"
  else
    run_agent "$FULL_PROMPT"
  fi
  echo "Attempt $ATTEMPT: outcome=$AGENT_OUTCOME turns=$AGENT_TURNS result_length=${#AGENT_RESULT}"

  # Retry loop: resume session if no result
  while [ -z "$AGENT_RESULT" ] && [ $ATTEMPT -lt $MAX_RETRIES ] && { [ -n "$AGENT_SESSION_ID" ] || ! runtime_has resume; }; do
    ATTEMPT=$((ATTEMPT + 1))
    echo "=== AI attempt $ATTEMPT/$MAX_RETRIES (resuming session $AGENT_SESSION_ID) ==="

    RETRY_PROMPT="Your previous session was interrupted before producing a final result. Either you were cut off mid-task and should continue where you left off, or you completed the work but forgot to write your result as a final message. Please complete the task and provide your result as your final response."

    run_followup "$RETRY_PROMPT"
    echo "Attempt $ATTEMPT: outcome=$AGENT_OUTCOME turns=$AGENT_TURNS result_length=${#AGENT_RESULT}"
  done

  QUOTA_RESET_AT=""
  if [ "$AGENT_IS_ERROR" = "true" ]; then
    # A quota hit is transient and org-wide: retrying gains nothing and wastes the
    # retry budget. Detect it before anything else consumes an attempt.
    refresh_quota_reset_at
    if [ -z "$QUOTA_RESET_AT" ]; then
      RESULT="${AGENT_RESULT:-$AGENT_PARTIAL_TEXT}"
      RESULT_STATUS="failed"
      ERROR_MESSAGE="${AGENT_ERROR:-quota exhausted} (after $ATTEMPT attempts)"
      echo "ERROR: $ERROR_MESSAGE"
    fi
  elif [ -n "$AGENT_RESULT" ]; then
    RESULT="$AGENT_RESULT"
    echo "AI result captured (${#RESULT} chars)"
  else
    echo "WARNING: no result after $ATTEMPT attempts"
    RESULT="$AGENT_PARTIAL_TEXT"
    RESULT_STATUS="failed"
    ERROR_MESSAGE="the agent produced no result after $ATTEMPT attempts"
  fi

  # $ATTEMPT is shared across the main-retry, artifact, decision, and PR loops to cap
  # total retries at $MAX_RETRIES across all phases.
  # --- Artifact enforcement: verify required output files were produced ---
  OUTPUT_SPEC=$(jq -r '.output_spec // ""' "$CONFIG_FILE")
  if [ -n "$OUTPUT_SPEC" ] && [ "$OUTPUT_SPEC" != "{}" ] && [ -n "$AGENT_RESULT" ]; then
    REQUIRED_FILES=$(echo "$OUTPUT_SPEC" | jq -r '.files[]? | select(.required == true) | .name' 2>/dev/null || true)
    MISSING_FILES=""
    while IFS= read -r fname; do
      [ -z "$fname" ] && continue
      if [ ! -f "$WORKSPACE_OUT/$fname" ]; then
        MISSING_FILES="$MISSING_FILES $fname"
      fi
    done <<< "$REQUIRED_FILES"

    while [ -z "$QUOTA_RESET_AT" ] && [ $ATTEMPT -lt $MAX_RETRIES ] && [ -n "$MISSING_FILES" ] && { [ -n "$AGENT_SESSION_ID" ] || ! runtime_has resume; }; do
      ATTEMPT=$((ATTEMPT + 1))
      echo "=== Artifact retry $ATTEMPT/$MAX_RETRIES — missing:$MISSING_FILES ==="
      ARTIFACT_RETRY_PROMPT="You completed your task but did not produce required output files:$MISSING_FILES. Write these files to /workspace/out/ before finishing."
      run_followup "$ARTIFACT_RETRY_PROMPT"
      refresh_quota_reset_at
      MISSING_FILES=""
      while IFS= read -r fname; do
        [ -z "$fname" ] && continue
        if [ ! -f "$WORKSPACE_OUT/$fname" ]; then
          MISSING_FILES="$MISSING_FILES $fname"
        fi
      done <<< "$REQUIRED_FILES"
    done

    if [ -z "$QUOTA_RESET_AT" ] && [ -n "$MISSING_FILES" ]; then
      echo "ERROR: Required output files still missing after $ATTEMPT attempts:$MISSING_FILES"
      RESULT_STATUS="failed"
      ERROR_MESSAGE="Required output files not produced after $ATTEMPT attempts: $MISSING_FILES"
    fi
  fi

  # Decision verification: only for nodes that require a decision (conditional edges).
  if [ "$NEED_DECISION" = "true" ] && [ -n "$API_SERVER_URL" ] && [ -n "$AGENT_RESULT" ]; then
    DECISION=$(check-decision 2>/dev/null || echo "")
    if [ "$DECISION" = "(none)" ]; then DECISION=""; fi

    while [ -z "$QUOTA_RESET_AT" ] && [ $ATTEMPT -lt $MAX_RETRIES ] && [ -z "$DECISION" ] && { [ -n "$AGENT_SESSION_ID" ] || ! runtime_has resume; }; do
      ATTEMPT=$((ATTEMPT + 1))
      echo "=== Decision retry $ATTEMPT/$MAX_RETRIES (resuming session $AGENT_SESSION_ID) ==="

      DECISION_RETRY_PROMPT="You completed your task but did not submit a decision. You MUST call report-result with your decision before finishing. Run: report-result <decision>"

      run_followup "$DECISION_RETRY_PROMPT"
      refresh_quota_reset_at

      DECISION=$(check-decision 2>/dev/null || echo "")
      if [ "$DECISION" = "(none)" ]; then DECISION=""; fi
    done

    if [ -z "$QUOTA_RESET_AT" ] && [ -z "$DECISION" ]; then
      echo "ERROR: Node requires a decision but none was submitted after $ATTEMPT attempts"
      RESULT_STATUS="failed"
      ERROR_MESSAGE="Node requires a decision but agent did not call report-result after $ATTEMPT attempts"
    elif [ -n "$DECISION" ]; then
      echo "Decision verified: $DECISION"
    fi
  fi

  # PR verification (nodes that must register a PR for every repo they pushed).
  # check-prs has no single-value sentinel like DECISION, so branch on exit status:
  # 0 = nothing missing, non-zero = missing or check-prs failed. Shares the $ATTEMPT
  # budget; it is the last phase that can resume the session, so the escalation gate
  # sits below it (see that block's header).
  #
  # 2>&1 captures check-prs's stderr: its loud failure diagnostics go there, and
  # without this they would never reach the retry prompt or ERROR_MESSAGE, silently
  # defeating the fail-loudly intent.
  if [ "$NEED_PR" = "true" ] && [ -n "$API_SERVER_URL" ] && [ -n "$AGENT_RESULT" ]; then
    set +e
    PR_CHECK_OUTPUT=$(check-prs 2>&1)
    PR_CHECK_STATUS=$?
    set -e

    while [ -z "$QUOTA_RESET_AT" ] && [ $ATTEMPT -lt $MAX_RETRIES ] && [ "$PR_CHECK_STATUS" -ne 0 ] && { [ -n "$AGENT_SESSION_ID" ] || ! runtime_has resume; }; do
      ATTEMPT=$((ATTEMPT + 1))
      echo "=== PR retry $ATTEMPT/$MAX_RETRIES (resuming session $AGENT_SESSION_ID) ==="

      PR_RETRY_PROMPT="PR verification reported a problem before this node can finish: ${PR_CHECK_OUTPUT}. If this lists repo(s) with no pull request registered, run: register-pr --repo-id <id> --pr-url <url> [--pr-number <n>] [--title <t>] [--repo-name <name>] for each one. If it instead describes a different failure (e.g. an unreachable API server or git remote), resolve that before finishing."

      run_followup "$PR_RETRY_PROMPT"
      refresh_quota_reset_at

      set +e
      PR_CHECK_OUTPUT=$(check-prs 2>&1)
      PR_CHECK_STATUS=$?
      set -e
    done

    if [ -z "$QUOTA_RESET_AT" ] && [ "$PR_CHECK_STATUS" -ne 0 ]; then
      PR_FAILURE_MESSAGE="PR registration missing for ${PR_CHECK_OUTPUT:-unknown repo(s)} after $ATTEMPT/$MAX_RETRIES total resume attempts this node"
      echo "ERROR: $PR_FAILURE_MESSAGE"
      # Don't clobber an earlier phase's diagnosis — append, so the persisted
      # error_message names the more fundamental problem, not only the last checked
      # (e.g. a node with both NEED_DECISION and NEED_PR that exhausted $ATTEMPT earlier).
      if [ "$RESULT_STATUS" = "failed" ]; then
        ERROR_MESSAGE="${ERROR_MESSAGE}; additionally, ${PR_FAILURE_MESSAGE}"
      else
        RESULT_STATUS="failed"
        ERROR_MESSAGE="$PR_FAILURE_MESSAGE"
      fi
    elif [ "$PR_CHECK_STATUS" -eq 0 ]; then
      echo "PR verification passed"
    fi
  fi

  # --- Escalation artifact enforcement ---
  # Gated on SUPERVISOR_LABEL, not NEED_DECISION: NEED_DECISION is edge-based and
  # knows nothing about the implicit escalate decision, so a node with no conditional
  # edges can still be offered escalate whenever a Supervisor is configured.
  #
  # Deliberately the LAST verification phase: every phase above can resume the
  # session and mint another decision, so the decision is only final here. Placed
  # earlier, an agent that escalates during PR-retry walks past a gate that already
  # ran and the server rejects the completed status for a missing escalation.md. So
  # $DECISION is re-read (the block above's value can be stale). Still above the upload.
  #
  # Two exits: write escalation.md, or withdraw a now-stale escalation (the blocker
  # may have been resolved in a later phase). Both leave the node consistent.
  if [ -n "$SUPERVISOR_LABEL" ] && [ -n "$API_SERVER_URL" ] && [ -n "$AGENT_RESULT" ]; then
    DECISION=$(check-decision 2>/dev/null || echo "")
    if [ "$DECISION" = "(none)" ]; then DECISION=""; fi

    if [ "$DECISION" = "escalate" ]; then
      while [ -z "$QUOTA_RESET_AT" ] && [ $ATTEMPT -lt $MAX_RETRIES ] && [ ! -f "$WORKSPACE_OUT/escalation.md" ] && { [ -n "$AGENT_SESSION_ID" ] || ! runtime_has resume; }; do
        ATTEMPT=$((ATTEMPT + 1))
        echo "=== Escalation retry $ATTEMPT/$MAX_RETRIES — escalation.md missing ==="
        ESCALATION_RETRY_PROMPT="You submitted the decision 'escalate' but did not write /workspace/out/escalation.md. Do one of two things before finishing. If you still need the Supervisor, write escalation.md now, using the front matter and section structure from your system prompt. If you resolved the blocker yourself after escalating, that escalation is stale — retract it by running: report-result --withdraw"
        run_followup "$ESCALATION_RETRY_PROMPT"
        refresh_quota_reset_at

        # Withdrawal resolves this gate without a file, so re-read the decision rather than
        # loop on escalation.md alone — else the loop ignores the exit it just offered.
        DECISION=$(check-decision 2>/dev/null || echo "")
        if [ "$DECISION" = "(none)" ]; then DECISION=""; fi
        if [ "$DECISION" != "escalate" ]; then
          echo "Escalation withdrawn by the agent; nothing left to enforce"
          break
        fi
      done

      if [ -z "$QUOTA_RESET_AT" ] && [ "$DECISION" = "escalate" ] && [ ! -f "$WORKSPACE_OUT/escalation.md" ]; then
        ESCALATION_FAILURE_MESSAGE="Decision 'escalate' requires /workspace/out/escalation.md, which was not produced after $ATTEMPT attempts"
        echo "ERROR: $ESCALATION_FAILURE_MESSAGE"
        # Append, don't overwrite (as PR verification above): the persisted message should
        # name the more fundamental problem, not only the last checked.
        if [ "$RESULT_STATUS" = "failed" ]; then
          ERROR_MESSAGE="${ERROR_MESSAGE}; additionally, ${ESCALATION_FAILURE_MESSAGE}"
        else
          RESULT_STATUS="failed"
          ERROR_MESSAGE="$ESCALATION_FAILURE_MESSAGE"
        fi
      fi
    fi
  fi

fi

# --- Agent runtime: finish ---
# Inline, on success and failure alike: whatever the runtime left running must stop before the
# safety net commits the work it may still be editing. An early exit ends the container instead.
runtime_finish

# --- Failure safety net: preserve in-progress work ---
# A failed node is retried as a brand-new pod and clone, so work only in this pod's
# filesystem is lost. Commit and push each run branch so the retry inherits it, and
# name what was pushed: an errored run has no .result and often no last-message text,
# so the callback otherwise reports a failure with no content for the retry to use.
#
# Best-effort by construction: the failure that must reach the caller is the
# original one, so no git command here may abort the pod or alter RESULT_STATUS.

# Commits and pushes one clone's run branch. Emits one summary line per repo on
# stdout (it becomes part of the reported result); diagnostics go to stderr.
preserve_repo_work() {
  local repo_name="$1" repo_path="$2" repo_branch="$3"
  (
    set +e
    # A node that was given no run branch is still on the repo's default
    # branch, which is never ours to commit to.
    [ -n "$repo_branch" ] || exit 0
    cd "$repo_path" 2>/dev/null || exit 0
    git rev-parse --git-dir >/dev/null 2>&1 || exit 0

    local current_branch
    current_branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null)
    if [ "$current_branch" != "$repo_branch" ]; then
      echo "WARNING: $repo_name is on '$current_branch', not run branch '$repo_branch' — leaving it untouched" >&2
      exit 0
    fi

    if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
      git add -A >/dev/null 2>&1
      # Told it is the safety net, an image's pre-commit hook unstages a file it would refuse, warning on
      # stderr, and fails the commit if that leaves nothing staged: work staged before and gone after was
      # left out on purpose, while nothing staged at all means the add failed.
      if git diff --cached --quiet 2>/dev/null; then
        echo "WARNING: could not commit pending changes in $repo_name" >&2
      elif ! CHORUSKUBE_SAFETY_COMMIT=1 git commit -q \
        -m "WIP: agent work preserved after node failure" \
        -m "Committed by the agent entrypoint so a retry starts from the work already done. Run $RUN_ID, node execution $NODE_EXECUTION_ID." \
        >/dev/null; then
        git diff --cached --quiet 2>/dev/null || echo "WARNING: could not commit pending changes in $repo_name" >&2
      fi
    fi

    local head_sha remote_sha
    head_sha=$(git rev-parse --short HEAD 2>/dev/null)
    [ -n "$head_sha" ] || exit 0
    remote_sha=$(git rev-parse --short --verify --quiet "refs/remotes/origin/$repo_branch" 2>/dev/null)
    if [ "$head_sha" = "$remote_sha" ]; then
      echo "- $repo_name: nothing new to push ($repo_branch @ $head_sha)"
      exit 0
    fi

    # The clone may have rebased the branch onto a newer default branch; a plain push is then rejected.
    if git push --force-with-lease origin "HEAD:$repo_branch" >/dev/null 2>&1; then
      echo "- $repo_name: pushed $repo_branch @ $head_sha"
    else
      echo "WARNING: could not push $repo_branch for $repo_name; the work stays in this pod" >&2
      echo "- $repo_name: $repo_branch @ $head_sha committed locally, push failed"
    fi
  )
}

# The same repo set Step 3 cloned, iterated the same way: every entry of `repos`
# in multi-repo mode, or the single clone at /workspace/repo.
preserve_work() {
  if [ -n "$REPOS_JSON" ] && [ "$REPOS_JSON" != "null" ]; then
    while IFS= read -r repo; do
      preserve_repo_work \
        "$(echo "$repo" | jq -r '.name')" \
        "$(echo "$repo" | jq -r '.local_path')" \
        "$(echo "$repo" | jq -r '.working_branch // empty')"
    done < <(echo "$REPOS_JSON" | jq -c '.[]')
  elif [ -n "$REPO_URL" ]; then
    preserve_repo_work "$(basename "$REPO_URL" .git)" "/workspace/repo" "$WORKING_BRANCH"
  fi
}

if [ "$RESULT_STATUS" = "failed" ]; then
  echo "=== Preserving in-progress work before reporting failure ==="
  PRESERVED_WORK=$(preserve_work) || true
  [ -n "$PRESERVED_WORK" ] || PRESERVED_WORK="- (no repository work to preserve)"
  echo "$PRESERVED_WORK"
  RESULT="Node failed: ${ERROR_MESSAGE}

Repository state preserved for the retry:
${PRESERVED_WORK}${RESULT:+

Last agent output before the failure:
${RESULT}}"
fi

# --- Quota park: carry the agent session across the pod's eviction ---
# The runtime exports the session as one redacted file. The object keeps that file's name, whose
# extension tells a later import what was parked.
SESSION_ARTIFACT_PATH=""
if [ -n "$QUOTA_RESET_AT" ]; then
  RESULT_STATUS="rate_limited"

  # A quota hit before the runtime reported a session has no id to park. A park with no session
  # is a supported degraded outcome: the next iteration starts fresh, as after a failed upload.
  if [ -z "$AGENT_SESSION_ID" ]; then
    echo "WARNING: the quota hit carries no session id; parking without one, the retry will start fresh" >&2
  elif SESSION_FILE=$(runtime_export_session "$AGENT_SESSION_ID" "$AGENT_RUNTIME_DIR/park") && [ -f "$SESSION_FILE" ]; then
    SESSION_ARTIFACT_PATH="${OUTPUT_PATH%out/}session/$(basename "$SESSION_FILE")"
    # Capture stderr to a private file so an upload failure leaves a cause behind, but only
    # excerpt a short prefix: the presign endpoint's own diagnostic, never a token.
    UPLOAD_ERR_FILE="/tmp/session_upload.err"
    if artifact put "$SESSION_FILE" "$SESSION_ARTIFACT_PATH" 2>"$UPLOAD_ERR_FILE"; then
      echo "QUOTA: parked session $AGENT_SESSION_ID at $SESSION_ARTIFACT_PATH"
    else
      SESSION_ARTIFACT_PATH=""  # upload failed; park without a session
      UPLOAD_ERR=$(head -c 200 "$UPLOAD_ERR_FILE" 2>/dev/null || true)
      echo "WARNING: could not upload the parked session; the retry will start fresh${UPLOAD_ERR:+ ($UPLOAD_ERR)}" >&2
    fi
    rm -f "$UPLOAD_ERR_FILE"
  else
    echo "WARNING: agent runtime $RUNTIME could not export the session; parking without one, the retry will start fresh" >&2
  fi
  rm -rf "$AGENT_RUNTIME_DIR/park"
fi

# --- Step 5: Push output artifacts via presigned URLs ---
# A loop in the main shell, not a subshell: a bare failing put in a subshell
# aborts it under `set -e`, and the subshell's own nonzero exit then aborts
# this shell too, before Step 6 ever sends a callback — the node would then
# surface only at its heartbeat timeout. Guarding the put with `if` here keeps
# the failure in this shell without aborting it, so Step 6 still runs.
ARTIFACT_REFS="{}"
if [ -d "$WORKSPACE_OUT" ] && [ "$(ls -A "$WORKSPACE_OUT" 2>/dev/null)" ]; then
  OUTPUT_PUT_ERR_FILE="/tmp/output_put.err"
  OUTPUT_UPLOAD_FAILED=""
  while IFS= read -r file; do
    rel_path="${file#./}"
    : > "$OUTPUT_PUT_ERR_FILE" 2>/dev/null || true
    if artifact put "$WORKSPACE_OUT/$rel_path" "${OUTPUT_PATH}${rel_path}" 2>"$OUTPUT_PUT_ERR_FILE"; then
      continue
    fi
    ERR_EXCERPT=$(tail -c 200 "$OUTPUT_PUT_ERR_FILE" 2>/dev/null || true)
    OUTPUT_UPLOAD_FAILED="$rel_path${ERR_EXCERPT:+: $ERR_EXCERPT}"
    break
  done < <(cd "$WORKSPACE_OUT" && find . -type f)
  rm -f "$OUTPUT_PUT_ERR_FILE"

  if [ -n "$OUTPUT_UPLOAD_FAILED" ]; then
    RESULT_STATUS="failed"
    ERROR_MESSAGE="${ERROR_MESSAGE:+${ERROR_MESSAGE}; }could not upload output artifact: $OUTPUT_UPLOAD_FAILED"
    ARTIFACT_REFS="{}"
    # A failed node is retried from scratch, so a park reference or reset
    # instant here would point the retry at state nothing will resume.
    SESSION_ARTIFACT_PATH=""
    QUOTA_RESET_AT=""
  else
    ARTIFACT_REFS=$(jq -n --arg path "$OUTPUT_PATH" '{"output": $path}')
  fi
fi

# --- Step 6: POST callback to orchestrator ---
# resume_at is hard-required on a rate_limited callback (400 without it) and
# send-callback has no retry, so convert first and check: if date can't render the
# epoch, fail the node instead. A failed node is retried; a silently dead pod is not.
RESUME_AT_RFC3339=""
if [ -n "$QUOTA_RESET_AT" ]; then
  RESUME_AT_RFC3339=$(date -u -d "@$QUOTA_RESET_AT" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || true)
  if [ -z "$RESUME_AT_RFC3339" ]; then
    echo "WARNING: could not render the quota reset instant ($QUOTA_RESET_AT) as RFC3339; failing the node instead of parking" >&2
    RESULT_STATUS="failed"
    ERROR_MESSAGE="${ERROR_MESSAGE:-quota exhausted}; the reset instant could not be encoded for the callback, so this node fails rather than parking"
    # A failed node is retried from scratch, so a session reference would point at an
    # object nothing reads. Clearing the path clears the id too (session_id below is
    # ${SESSION_ARTIFACT_PATH:+$AGENT_SESSION_ID}).
    SESSION_ARTIFACT_PATH=""
  fi
fi

CALLBACK_BODY=$(jq -n \
  --arg id "$NODE_EXECUTION_ID" \
  --arg run_id "$RUN_ID" \
  --arg status "$RESULT_STATUS" \
  --arg result "$RESULT" \
  --argjson artifacts "$ARTIFACT_REFS" \
  --arg error "$ERROR_MESSAGE" \
  --arg resume_at "$RESUME_AT_RFC3339" \
  --arg session_id "${SESSION_ARTIFACT_PATH:+$AGENT_SESSION_ID}" \
  --arg session_path "$SESSION_ARTIFACT_PATH" \
  '{
    node_execution_id: $id,
    run_id: $run_id,
    status: $status,
    result: $result,
    artifact_refs: $artifacts,
    error_message: (if $error == "" then null else $error end),
    resume_at: (if $resume_at == "" then null else $resume_at end),
    session_id: (if $session_id == "" then null else $session_id end),
    session_artifact_path: (if $session_path == "" then null else $session_path end)
  }')

send-callback "$CALLBACK_BODY"

# --- Diagnostic logs ---
echo "=== Agent Summary ==="
echo "Status: $RESULT_STATUS | Result length: ${#RESULT} | Artifacts: $ARTIFACT_REFS"
echo "=== Output dir contents ==="
ls -la "$WORKSPACE_OUT" 2>/dev/null || echo "(empty)"
echo "=== End diagnostics ==="
