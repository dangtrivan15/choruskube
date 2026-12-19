#!/bin/bash
# scripts/mock-agent.sh — Mock agent script for E2E testing
#
# Simulates various agent behaviors deterministically. Designed to be used
# as the COMMAND for script-executor nodes in test graph templates.
#
# Usage:
#   mock-agent.sh <scenario> [options]
#
# Scenarios:
#   success          Exit 0 with a success message and optional artifact
#   failure          Exit 1 with an error message
#   timeout          Sleep forever (tests timeout enforcement)
#   slow             Sleep for --delay seconds, then succeed
#   flaky            Fail on iterations < --succeed-after, then succeed
#   gate_approve     Submit "approved" decision via API (for human-type nodes)
#   gate_reject      Submit "rejected" decision via API (for human-type nodes)
#   multi_repo_pr    Register PRs for all repos in a multi-repo run
#   drift_recheck    First pass registers a PR per repo and records a base the E2E
#                    compare stub calls behind main, so an approval gate with
#                    drift_recheck holds; later passes keep the entrypoint's real base
#   check_prs_gate   Drives the real check-prs/register-pr CLI contract end to end
#                    (PR completion gate): the FIRST repo in this
#                    run's config.json repos[] is left unchanged but pushed at parity
#                    (`git push --force-with-lease origin HEAD` with no commits
#                    added — entrypoint.sh's Step 3 already checked the run branch
#                    out at the default branch's tip, so this publishes it to origin
#                    with nothing new),
#                    exercising check-prs's branch_adds_commits `ahead == 0` exemption
#                    path rather than the branch-absent-on-origin skip path (both exit
#                    0, but for different reasons — see Part 2's E2E coverage note).
#                    Every OTHER repo pushes a marker commit to origin and registers a
#                    PR for it via register-pr, same as before. Finally runs check-prs
#                    for real and asserts it reports nothing missing — same contract
#                    entrypoint.sh's PR-verification block exercises against a real
#                    agent when a node has needs_pr: true. No-op (exit 0) if no
#                    repos are configured for this node.
#   roadmap_status_update  Fetch an Epic's Roadmap Graph View, then report a Task's outcome
#                          via update-task-status — same contract a real
#                          agent uses; requires --epic-id and --task-id
#   roadmap_status_update_env_default  Same contract as roadmap_status_update, but calls
#                          get-roadmap-graph/update-task-status with NO --epic-id/--task-id
#                          flags at all, proving the $EPIC_ID/$TASK_ID environment-default
#                          path a task-triggered run's entrypoint.sh exports actually works
#                          end to end; requires this run to have been started from a Task
#   roadmap_status_update_missing_task_id  Negative-path counterpart: simulates a
#                          manually-started run (unsets $TASK_ID) and asserts a bare
#                          update-task-status call exits 1 with a clear message instead of
#                          sending a malformed/empty id
#   roadmap_candidates     Analyzer stand-in for the Roadmap Provisioner's structured
#                          candidate-breakdown gate: writes both
#                          roadmap_analysis.md and roadmap_candidates.json, matching the
#                          two-artifact contract BaseRoadmapProvisionerSeeder's real
#                          "Roadmap Analyzer" node declares. roadmap_candidates.json is
#                          the document shape { milestones[], epics[], dependencies[] }
#                          — one Milestone, one keyed Epic/Story/Task each
#                          carrying a priority, and one dependency edge — so this
#                          exercises the new fields directly rather than the resolver's
#                          legacy-bare-array back-compat path.
#   roadmap_imperative_links  Imperative counterpart to roadmap_candidates:
#                          drives create-proposal/create-story/create-task (the latter
#                          with --priority) to build an Epic/Story/two Tasks, then
#                          create-dependency to link the two Tasks, then
#                          create-milestone plus update-proposal --milestone-id to
#                          assign the Epic to it — the same write surface the
#                          declarative roadmap_candidates.json artifact expresses, but
#                          called live against the real API server, no JSON artifact
#                          or human gate involved.
#   roadmap_extension      Drives the propose-roadmap CLI contract end to end for a
#                          gated (roadmap_extension mode) run: confirms direct writes
#                          are refused and reads still work, discovers this run's
#                          Epic's Story/Task ids via get-roadmap-graph, confirms a
#                          deliberately-invalid document is rejected by
#                          propose-roadmap --check, then installs a valid document
#                          mixing existing-item anchors and new Stories/Tasks (plus,
#                          optionally, a wholly new top-level Epic) under it. Requires
#                          --epic-id; --new-epic is optional (default false)
#   single_repo_claude_md  Verify SYSTEM_PROMPT is exported (tests the export fix)
#   dind_isolation   Verify DinD isolation: DOCKER_HOST set, no ChorusKube services visible
#   dind_network_connectivity  Verify the control plane (Worker) is reachable from DinD agent
#   many_artifacts   Write --count small output files (default: 40), for E2E fixtures
#                    exercising the artifact viewer's many-files layout (see
#                    ArtifactViewerDialog.tsx)
#   story_spec_draft  Story Design's drafter: writes story_spec.md in the nine-section
#                    shape the real drafter uses. A revision run stages the current spec
#                    as run_input/story_spec.md, and the scenario edits that copy instead,
#                    appending one Revisions entry
#   story_spec_review  Story Spec Review: approves draft_story_spec/story_spec.md
#                    unchanged, writing it back with story_spec_review.md
#   analyze          Task Delivery's Analyze: decides on the marker
#                    [e2e-analyze:planned|needs_spec|story_conflict] in the prompt
#                    (MOCK_PROMPT under the mock runtime, else config.json's) or the Task
#                    title (TASK_TITLE, else config.json's) (default planned; always
#                    planned on iteration 2+), writing plan.md plus the file that decision requires. With the
#                    story_conflict marker, iteration 2+ is a resume from Await Story
#                    Revision and requires await_story_revision/human_guidance.md
#   task_spec_review  Task Spec Review: approves plan/plan.md and plan/task_spec.md
#                    unchanged, writing them back with task_spec_review.md
#   session_probe [marker]  A warm pod's node: writes to /workspace/out/result.txt its
#                    hostname, its uid, whether it can read PID 1's environ, a /tmp listing,
#                    and the markers of the traces earlier nodes
#                    left that it can still see; then leaves its own traces under
#                    [marker] (default: probe): files in /workspace/out, /tmp, ~/.config,
#                    ~/.cache, ~/.claude and each clone (untracked, git-ignored under
#                    build/, a tracked README.md line), and a background sleep; then adds
#                    the probe sleeps it sees once its own runs (process_after)
#   story_plan       Story Run's Plan: reads the Story's open Tasks from get-roadmap-graph and
#                    writes plan.md and story_tasks.json, dropping every Task whose title holds
#                    [e2e-plan:drop] (reason "e2e drop marker") and keeping every other backlog
#                    Task; proposes one new Task "Follow-up for <story id>" under the Story, then
#                    submits ready. Requires --story-id and --epic-id
#   story_build      Story Run's Build: moves every Task list-story-tasks prints through started,
#                    built and merged, recording the first repo's origin/main head as each Task's
#                    commit: pushes each Task branch at that commit before reporting it built, and
#                    a marker commit on the story branch before reporting any merged; then
#                    registers PR 7001 for that repo, writes summary.md and submits built
#   story_review     Story Run's Review: requires every Task of the set merged, then writes
#                    review.md and submits approved
#
# Options:
#   --delay <seconds>         Sleep duration for 'slow' scenario (default: 30)
#   --succeed-after <n>       Iteration on which 'flaky' succeeds (default: 3)
#   --artifact <name>         Write the success/slow/gate_approve artifact to
#                             /workspace/out/<name> (default: result.txt). The uploaded artifact's name IS
#                             this filename, so gate templates that declare
#                             requiredInputArtifacts by name must match it.
#   --decision <value>        Custom decision value for gate scenarios
#   --escalate-after <n>      'gate_approve' only: once the current iteration (read from
#                             /workspace/config.json, same key the real agent reads, or MOCK_ITERATION
#                             when the mock runtime runs this script) is >=
#                             <n>, submit --escalate-decision's value instead of the normal
#                             decision. Lets the mock deterministically reach a human
#                             escalation without relying on any server-side cap override.
#                             Requires --escalate-decision. Default: unset (disabled) —
#                             gate_approve's existing behavior is unchanged when omitted.
#   --escalate-decision <value>  Decision value to submit for 'gate_approve' once
#                             --escalate-after's threshold is reached. Required if
#                             --escalate-after is passed.
#   --epic-id <uuid>          Epic UUID for 'roadmap_status_update' / 'roadmap_extension' /
#                             'story_plan'
#   --story-id <uuid>         Story UUID for 'story_plan'
#   --probe-check             'story_build' only: before merging the last Task, submit 'built'
#                             and require the server to refuse it naming that Task, else exit 1
#   --task-id <uuid>          Task UUID for 'roadmap_status_update' (must already be
#                             in_progress — e.g. this run was started via Task-start)
#   --new-epic <true|false>   'roadmap_extension' only: also propose a wholly new
#                             top-level Epic alongside the extension of --epic-id
#                             (default: false)
#   --count <n>               Number of files to write for 'many_artifacts' (default: 40)
#   --hold <seconds|release>  'session_probe' only: stay running this long after probing
#                             (default: 0), or with 'release' until /tmp/session-probe-release
#                             exists
#   --expect-input <relpath>  Assert $WORKSPACE_IN/<relpath> (default base /workspace/in)
#                             exists and is non-empty before the scenario runs; exit 1 with
#                             a listing of what IS present otherwise. Repeatable. <relpath>
#                             is the manifest key the api-server resolves and the entrypoint
#                             downloads — "<source_node_label>/<filename>". Applies to every
#                             scenario, so any template declaring requiredInputArtifacts can
#                             prove the declaration actually reached disk.
#   --pr-number <n>           'multi_repo_pr'/'drift_recheck': register every repo's PR under this fixed
#                             number instead of a random one, so a template can pin which
#                             WireMock PR-read/merge stub fixture (keyed by PR number) its run
#                             exercises. Default: unset — multi_repo_pr's existing random
#                             1-1000 behavior is unchanged when this flag is absent.
set -euo pipefail

# --- Defaults ---
SCENARIO="${1:-}"
# A warm pod's later node runs on the config the session loop wrote, not the first node's mount.
MOCK_CONFIG="${CHORUSKUBE_CONFIG:-/workspace/config.json}"
DELAY=30
SUCCEED_AFTER=3
ARTIFACT_TEXT=""
CUSTOM_DECISION=""
ESCALATE_AFTER=""
ESCALATE_DECISION=""
EPIC_ID_ARG=""
STORY_ID_ARG=""
PROBE_CHECK=false
TASK_ID_ARG=""
NEW_EPIC_ARG=""
ARTIFACT_COUNT=40
EXPECT_INPUTS=()
PR_NUMBER=""
PROBE_MARKER="probe"
PROBE_HOLD=0

# --- Parse arguments ---
shift || true
if [ "$SCENARIO" = session_probe ] && [ $# -gt 0 ] && [ "${1#--}" = "$1" ]; then
  PROBE_MARKER="$1"
  shift
fi
while [[ $# -gt 0 ]]; do
  case "$1" in
    --delay)
      DELAY="$2"
      shift 2
      ;;
    --succeed-after)
      SUCCEED_AFTER="$2"
      shift 2
      ;;
    --artifact)
      ARTIFACT_TEXT="$2"
      shift 2
      ;;
    --decision)
      CUSTOM_DECISION="$2"
      shift 2
      ;;
    --escalate-after)
      ESCALATE_AFTER="$2"
      shift 2
      ;;
    --escalate-decision)
      ESCALATE_DECISION="$2"
      shift 2
      ;;
    --epic-id)
      EPIC_ID_ARG="$2"
      shift 2
      ;;
    --story-id)
      STORY_ID_ARG="$2"
      shift 2
      ;;
    --probe-check)
      PROBE_CHECK=true
      shift
      ;;
    --task-id)
      TASK_ID_ARG="$2"
      shift 2
      ;;
    --new-epic)
      NEW_EPIC_ARG="$2"
      shift 2
      ;;
    --count)
      ARTIFACT_COUNT="$2"
      shift 2
      ;;
    --expect-input)
      EXPECT_INPUTS+=("$2")
      shift 2
      ;;
    --pr-number)
      PR_NUMBER="$2"
      shift 2
      ;;
    --hold)
      PROBE_HOLD="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

# --- Input artifact assertions (--expect-input) ---
# Sits between argument parsing and scenario dispatch so every scenario gets the check,
# not just 'success'. The api-server resolves a node's requiredInputArtifacts into a
# manifest and entrypoint.sh downloads each key to $WORKSPACE_IN/<key> before this script
# runs, so an absent or zero-byte file here means one of manifest resolution, config.json
# plumbing, or the entrypoint download loop regressed — a listing of what did arrive is
# what tells the three apart.
#
# The base directory is a variable purely so this block is runnable against a fake root in
# test/test-mock-agent.sh; in a pod nothing sets it and it stays /workspace/in.
WORKSPACE_IN="${WORKSPACE_IN:-/workspace/in}"
for expected in ${EXPECT_INPUTS[@]+"${EXPECT_INPUTS[@]}"}; do
  expected_path="${WORKSPACE_IN}/${expected}"
  if [ ! -s "$expected_path" ]; then
    if [ -e "$expected_path" ]; then
      echo "ERROR: expected input artifact is empty: $expected_path" >&2
    else
      echo "ERROR: expected input artifact not found: $expected_path" >&2
    fi
    if [ -d "$WORKSPACE_IN" ]; then
      echo "Contents of ${WORKSPACE_IN}:" >&2
      ls -laR "$WORKSPACE_IN" >&2
    else
      echo "No such directory: ${WORKSPACE_IN}" >&2
    fi
    exit 1
  fi
  echo "Input artifact present: $expected_path ($(wc -c < "$expected_path" | tr -d ' ') bytes)"
done

# --- Helpers ---
# write_artifact <filename> [content]
#   Writes <content> (default: a generic stamp) to /workspace/out/<filename>.
#   The uploaded artifact's name is the filename, so gate templates that declare
#   requiredInputArtifacts must reference this exact name (see E2eTestDataSeeder).
write_artifact() {
  local fname="$1"
  local text="${2:-Mock artifact ${fname} written at $(date -u +%Y-%m-%dT%H:%M:%SZ)}"
  mkdir -p /workspace/out
  echo "$text" > "/workspace/out/${fname}"
  echo "Artifact written to /workspace/out/${fname}"
}

# Read iteration from config.json if available
get_iteration() {
  if [ -n "${MOCK_ITERATION:-}" ]; then
    echo "$MOCK_ITERATION"
  elif [ -f "$MOCK_CONFIG" ]; then
    jq -r '.iteration // 1' "$MOCK_CONFIG"
  else
    echo "1"
  fi
}

# require_input <relpath>
#   Exits 1 when $WORKSPACE_IN/<relpath> is missing or empty: the node it stands in for cannot do
#   its work without that input either.
require_input() {
  if [ ! -s "${WORKSPACE_IN}/$1" ]; then
    echo "ERROR: $SCENARIO needs ${WORKSPACE_IN}/$1, which is missing or empty" >&2
    exit 1
  fi
}

# spec_headings <story_spec.md>
#   The spec's ### headings above "## Tasks", comma-separated: what plan.md's Realises line names.
spec_headings() {
  awk '/^## Tasks$/ { exit } /^### / { sub(/^### /, ""); printf "%s%s", sep, $0; sep = ", " }' "$1"
}

# The entrypoint exports REPORT_RESULT_URL only for AI nodes; a script node's report-result needs it
# pointed at this execution's own decision endpoint.
export_report_result_url() {
  if [ -z "${REPORT_RESULT_URL:-}" ] && [ -n "${API_SERVER_URL:-}" ] && [ -n "${RUN_ID:-}" ] \
    && [ -n "${NODE_EXECUTION_ID:-}" ]; then
    export REPORT_RESULT_URL="${API_SERVER_URL}/internal/runs/${RUN_ID}/node-executions/${NODE_EXECUTION_ID}/decision"
  fi
}

submit_decision() {
  local decision="$1"

  # Mock parity: the real agent queries list-decisions before submitting so it
  # knows which decisions are routable. Exercising it here keeps the contract
  # warm in E2E even when the mock's chosen decision is hardcoded.
  if command -v list-decisions &>/dev/null; then
    echo "[mock-agent] Fetching valid decisions..."
    list-decisions || echo "[mock-agent] list-decisions failed (continuing for mock test)"
  fi

  export_report_result_url

  # Primary path: report-result, always available inside agent pods. The entrypoint's own report of
  # this script's passed/failed is refused with an HTTP 400 on a node with no such edge, so the
  # decision made here is the one that stands.
  if command -v report-result &>/dev/null; then
    report-result "$decision"
    echo "Decision '$decision' submitted via report-result"
    return
  fi

  # Fallback: direct API call for running outside an agent pod (e.g. local dev/testing).
  # This constructs the same URL that report-result would use, but from individual env vars
  # since REPORT_RESULT_URL is only set by the agent pod entrypoint.
  if [ -n "${API_SERVER_URL:-}" ] && [ -n "${RUN_ID:-}" ] && [ -n "${NODE_EXECUTION_ID:-}" ]; then
    local url="${API_SERVER_URL}/internal/runs/${RUN_ID}/node-executions/${NODE_EXECUTION_ID}/decision"
    curl -sf -X PUT "$url" \
      -H "Content-Type: application/json" \
      -H "Authorization: Bearer ${JOB_SECRET:-}" \
      -d "{\"decision\": \"$decision\"}"
    echo "Decision '$decision' submitted via API"
  else
    echo "ERROR: Cannot submit decision — report-result not on PATH and API_SERVER_URL/RUN_ID/NODE_EXECUTION_ID not set" >&2
    exit 1
  fi
}

# --- session_probe ---
# Every trace is named for its node's marker, so a probe reports which earlier nodes' traces it
# still sees. The script tests point PROBE_TMP at a fixture.
PROBE_TMP=/tmp

# probe_clones: each clone the node's config names, one per line.
probe_clones() {
  jq -r 'if (.repos | type) == "array" and (.repos | length) > 0 then .repos[] | (.local_path // empty)
         elif (.repo_url // "") != "" then "/workspace/repo" else empty end' "$MOCK_CONFIG" 2> /dev/null \
    | sed 's#/*$##'
}

# probe_list: stdin's lines, sorted, unique and space-separated.
probe_list() { sort -u | tr '\n' ' ' | sed 's/ $//'; }

# probe_names <prefix> <path>...: for each path that exists, its name without <prefix>.
probe_names() {
  local prefix="$1" p name
  shift
  for p in "$@"; do
    [ -e "$p" ] || [ -L "$p" ] || continue
    name="${p##*/}"
    printf '%s\n' "${name#"$prefix"}"
  done
}

# probe_sleeps: the markers of the probe sleeps still running in this pod.
probe_sleeps() {
  local f
  if [ -d "/proc/$$" ]; then
    for f in /proc/[0-9]*/cmdline; do
      tr '\0' ' ' < "$f" 2> /dev/null || true
      echo
    done
  else
    ps -A -o args= 2> /dev/null || true
  fi | { grep -oE 'session-probe-sleep-[A-Za-z0-9_-]+' || true; } | sed 's/^session-probe-sleep-//'
}

# probe_report: what this node sees of the traces earlier nodes left, as key=value lines.
probe_report() {
  local clone
  local -a clones=()
  while IFS= read -r clone; do
    [ -n "$clone" ] && clones+=("$clone")
  done < <(probe_clones)
  echo "hostname=$HOSTNAME"
  echo "marker=$PROBE_MARKER"
  echo "uid=$(id -u)"
  # PID 1 is the pod's session loop, whose environ holds the session token.
  if cat /proc/1/environ > /dev/null 2>&1; then echo "pid1_environ=readable"; else echo "pid1_environ=unreadable"; fi
  echo "out=$(probe_names session-probe- /workspace/out/session-probe-* | probe_list)"
  echo "tmp=$(probe_names session-probe- "$PROBE_TMP"/session-probe-* | probe_list)"
  echo "process=$(probe_sleeps | probe_list)"
  echo "untracked=$(for clone in ${clones[@]+"${clones[@]}"}; do
    probe_names session-probe-untracked- "$clone"/session-probe-untracked-*
  done | probe_list)"
  echo "tracked=$(for clone in ${clones[@]+"${clones[@]}"}; do
    [ -f "$clone/README.md" ] && sed -n 's/^session-probe-tracked-//p' "$clone/README.md"
  done | probe_list)"
  echo "ignored=$(for clone in ${clones[@]+"${clones[@]}"}; do
    probe_names session-probe- "$clone"/build/session-probe-*
  done | probe_list)"
  echo "config=$(probe_names "" "$HOME"/.config/session-probe/* | probe_list)"
  echo "cache=$(probe_names "" "$HOME"/.cache/session-probe/* | probe_list)"
  echo "claude_home=$(jq -r '.sessionProbe // empty' "$HOME/.claude/settings.local.json" 2> /dev/null | probe_list)"
  echo "tmp_entries=$(ls -A "$PROBE_TMP" 2> /dev/null | probe_list)"
}

# probe_leave_traces: everything a node could leave behind for the next one, under PROBE_MARKER.
probe_leave_traces() {
  local m="$PROBE_MARKER" clone settings
  settings=$(jq -cn --arg m "$m" '{sessionProbe: $m}')
  : > "/workspace/out/session-probe-$m"
  : > "$PROBE_TMP/session-probe-$m"
  mkdir -p "$HOME/.config/session-probe" "$HOME/.cache/session-probe" "$HOME/.claude"
  : > "$HOME/.config/session-probe/$m"
  : > "$HOME/.cache/session-probe/$m"
  printf '%s\n' "$settings" > "$HOME/.claude/settings.local.json"
  while IFS= read -r clone; do
    [ -d "$clone" ] || continue
    : > "$clone/session-probe-untracked-$m"
    mkdir -p "$clone/build"
    : > "$clone/build/session-probe-$m"
    [ ! -f "$clone/README.md" ] || echo "session-probe-tracked-$m" >> "$clone/README.md"
  done < <(probe_clones)
  # Off every stream the driver reads, or the node would wait for the sleep; in a session of its
  # own where setsid exists, as a daemon an agent starts would be.
  local -a detach=()
  local tries="${MOCK_PROBE_START_WAIT:-10}"
  ! command -v setsid > /dev/null || detach=(setsid)
  nohup ${detach[@]+"${detach[@]}"} bash -c 'exec -a "$0" sleep 3600' "session-probe-sleep-$m" \
    < /dev/null > /dev/null 2>&1 &
  # Not done until the sleep runs: on a loaded machine its exec can come after the next probe looks.
  tries=$((tries * 10))
  until probe_sleep_running "$m"; do
    tries=$((tries - 1))
    if [ "$tries" -le 0 ]; then
      echo "ERROR: session_probe's background sleep did not start" >&2
      return 1
    fi
    sleep 0.1
  done
}

# probe_sleep_running <marker>: whether the probe sleep for <marker> runs, its argv[0] set.
probe_sleep_running() {
  local f
  if [ -d "/proc/$$" ]; then
    for f in /proc/[0-9]*/cmdline; do
      [ "$(tr '\0' '\n' < "$f" 2> /dev/null | head -n 1)" != "session-probe-sleep-$1" ] || return 0
    done
    return 1
  fi
  ps -A -o args= 2> /dev/null | awk -v n="session-probe-sleep-$1" '$1 == n { found = 1 } END { exit !found }'
}

# --- Scenario dispatch ---
case "$SCENARIO" in
  success)
    echo "Mock agent: success scenario"
    # --artifact names the output file (default result.txt); the content is a stamp.
    write_artifact "${ARTIFACT_TEXT:-result.txt}" \
      "Mock agent completed successfully at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "Mock agent completed successfully"
    exit 0
    ;;

  failure)
    echo "Mock agent: failure scenario"
    echo "Simulated error: task failed as expected" >&2
    exit 1
    ;;

  timeout)
    echo "Mock agent: timeout scenario — sleeping indefinitely"
    # Sleep in a loop to avoid shell sleep limits
    while true; do
      sleep 3600
    done
    ;;

  slow)
    echo "Mock agent: slow scenario — sleeping ${DELAY}s"
    sleep "$DELAY"
    write_artifact "${ARTIFACT_TEXT:-result.txt}" "Slow agent completed after ${DELAY}s delay"
    echo "Mock agent completed after ${DELAY}s delay"
    exit 0
    ;;

  flaky)
    ITERATION=$(get_iteration)
    echo "Mock agent: flaky scenario — iteration=$ITERATION, succeed_after=$SUCCEED_AFTER"
    if [ "$ITERATION" -ge "$SUCCEED_AFTER" ]; then
      write_artifact "result.txt" "Flaky agent succeeded on iteration $ITERATION"
      echo "Mock agent succeeded (iteration $ITERATION >= $SUCCEED_AFTER)"
      exit 0
    else
      echo "Mock agent failed (iteration $ITERATION < $SUCCEED_AFTER)" >&2
      exit 1
    fi
    ;;

  gate_approve)
    # --escalate-after/--escalate-decision let the mock deterministically reach a human
    # escalation on its own, now that the server always stores the reviewer's decision
    # verbatim (no more server-side iteration-cap override). When --escalate-after is
    # unset this scenario behaves exactly as before.
    if [ -n "$ESCALATE_AFTER" ] && [ -z "$ESCALATE_DECISION" ]; then
      echo "ERROR: gate_approve --escalate-after requires --escalate-decision" >&2
      exit 1
    fi

    if [ -n "$ESCALATE_AFTER" ]; then
      ITERATION=$(get_iteration)
      if [ "$ITERATION" -ge "$ESCALATE_AFTER" ]; then
        DECISION="$ESCALATE_DECISION"
        echo "Mock agent: gate_approve scenario — iteration=$ITERATION >= escalate-after=$ESCALATE_AFTER, escalating with decision '$DECISION'"
      else
        DECISION="${CUSTOM_DECISION:-approved}"
        echo "Mock agent: gate_approve scenario — iteration=$ITERATION < escalate-after=$ESCALATE_AFTER, submitting decision '$DECISION'"
      fi
    else
      DECISION="${CUSTOM_DECISION:-approved}"
      echo "Mock agent: gate_approve scenario — submitting decision '$DECISION'"
    fi
    submit_decision "$DECISION"
    write_artifact "${ARTIFACT_TEXT:-result.txt}" "Gate approved with decision: $DECISION"
    exit 0
    ;;

  gate_reject)
    DECISION="${CUSTOM_DECISION:-rejected}"
    echo "Mock agent: gate_reject scenario — submitting decision '$DECISION'"
    submit_decision "$DECISION"
    write_artifact "result.txt" "Gate rejected with decision: $DECISION"
    exit 0
    ;;

  multi_repo_pr)
    echo "Mock agent: multi_repo_pr scenario — registering PRs for all repos"
    REPOS_JSON=$(jq -r '.repos // empty' "$MOCK_CONFIG" 2>/dev/null || true)

    if [ -n "$REPOS_JSON" ] && [ "$REPOS_JSON" != "null" ]; then
      # Use process substitution for set -e compatibility
      while IFS= read -r repo; do
        repo_id=$(echo "$repo" | jq -r '.id')
        repo_name=$(echo "$repo" | jq -r '.name')
        repo_url=$(echo "$repo" | jq -r '.url')

        pr_number="${PR_NUMBER:-$((RANDOM % 1000 + 1))}"
        pr_url="${repo_url}/pull/${pr_number}"

        register-pr \
          --repo-id "$repo_id" \
          --pr-url "$pr_url" \
          --pr-number "$pr_number" \
          --title "feat: multi-repo changes (${repo_name})" \
          --repo-name "$repo_name"
      done < <(echo "$REPOS_JSON" | jq -c '.[]')
    fi

    write_artifact "result.txt" "PRs created for all repositories"
    echo "Mock agent: multi_repo_pr completed"
    exit 0
    ;;

  drift_recheck)
    # First pass: report a base WireMock's compare stub calls behind main, and register the PR.
    # Later passes keep the base the entrypoint recorded, which the stubs call current.
    echo "Mock agent: drift_recheck scenario"
    iteration=$(get_iteration)
    REPOS_JSON=$(jq -r '.repos // empty' "$MOCK_CONFIG" 2>/dev/null || true)
    if [ "$iteration" -le 1 ] && [ -n "$REPOS_JSON" ] && [ "$REPOS_JSON" != "null" ]; then
      mkdir -p "${REPO_BASE_DIR:-/tmp/choruskube-repo-bases}"
      while IFS= read -r repo; do
        repo_id=$(echo "$repo" | jq -r '.id')
        repo_name=$(echo "$repo" | jq -r '.name')
        repo_url=$(echo "$repo" | jq -r '.url')
        pr_number="${PR_NUMBER:-$((RANDOM % 1000 + 1))}"
        register-pr --repo-id "$repo_id" --pr-url "${repo_url}/pull/${pr_number}" \
          --pr-number "$pr_number" --title "feat: drift recheck (${repo_name})" --repo-name "$repo_name"
        jq -n --arg id "$repo_id" \
          '{gitRepoId: $id, outcome: "clean", baseSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
            defaultBranch: "main", conflictedFiles: []}' \
          > "${REPO_BASE_DIR:-/tmp/choruskube-repo-bases}/${repo_name}.json"
      done < <(echo "$REPOS_JSON" | jq -c '.[]')
      record-base
    fi
    write_artifact "result.txt" "drift_recheck: pass ${iteration}"
    exit 0
    ;;

  check_prs_gate)
    # Exercises the check-prs/register-pr CLI contract end to end (PR completion
    # gate), the same way multi_repo_pr exercises register-pr's
    # contract: real CLI calls against the live API, not faked output. The FIRST
    # repo in this run's config.json repos[] is left UNCHANGED but pushed at
    # parity with the default branch (`git push --force-with-lease origin HEAD`
    # with no commits added — entrypoint.sh's Step 3 already checked the run
    # branch out at the default branch's tip, so this publishes it to origin
    # with nothing new): no
    # marker file, no register-pr call. This drives check-prs through
    # branch_adds_commits's `ahead == 0` exemption path (branch found on origin
    # via `ls-remote`, GitHub compare shows zero-ahead → exempt), distinct from
    # the branch-absent-on-origin skip path (`ls-remote` exits 2 → continue) that
    # a repo which was never pushed at all would take — both exit 0, but for
    # different reasons (Part 2's E2E coverage gap this scenario closes). Every
    # OTHER repo (already cloned onto its working branch by entrypoint.sh's Step
    # 3, before this scenario ever runs) pushes a marker commit to origin
    # (`git push --force-with-lease origin HEAD`, no `-u` — matching the real
    # Implement/Code Review prompts' own push convention) so check-prs's `git
    # ls-remote` detects the repo as pushed, then registers a PR for it via the
    # real register-pr CLI (same fabricated-PR-URL convention as multi_repo_pr,
    # since there is no real `gh pr create` call here). Finally runs the real
    # check-prs CLI and asserts it reports nothing missing — proving
    # entrypoint.sh's PR-verification block has something real to gate on when a
    # node has needs_pr: true, without a live Claude call.
    echo "Mock agent: check_prs_gate scenario"
    REPOS_JSON=$(jq -r '.repos // empty' "$MOCK_CONFIG" 2>/dev/null || true)

    if [ -z "$REPOS_JSON" ] || [ "$REPOS_JSON" = "null" ]; then
      echo "No repos configured for this node — nothing for check-prs to gate on."
      write_artifact "result.txt" "check_prs_gate: no repos configured; nothing to verify"
      exit 0
    fi

    repo_index=0
    while IFS= read -r repo; do
      repo_id=$(echo "$repo" | jq -r '.id')
      repo_name=$(echo "$repo" | jq -r '.name')
      repo_url=$(echo "$repo" | jq -r '.url')
      repo_dir=$(echo "$repo" | jq -r '.local_path')

      if [ "$repo_index" -eq 0 ]; then
        echo "[check_prs_gate] $repo_name: left unchanged, pushing the run branch at parity with the default branch"
        (
          cd "$repo_dir"
          git push --force-with-lease origin HEAD
        ) || { echo "ERROR: check_prs_gate: git push failed for $repo_name" >&2; exit 1; }
        repo_index=$((repo_index + 1))
        continue
      fi

      echo "[check_prs_gate] $repo_name: committing + pushing a marker change"
      (
        cd "$repo_dir"
        echo "check_prs_gate marker $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .check-prs-gate-marker
        git add .check-prs-gate-marker
        git commit -q -m "mock-agent: check_prs_gate marker" --allow-empty
        git push --force-with-lease origin HEAD
      ) || { echo "ERROR: check_prs_gate: git push failed for $repo_name" >&2; exit 1; }

      pr_number=$((RANDOM % 1000 + 1))
      pr_url="${repo_url}/pull/${pr_number}"

      register-pr \
        --repo-id "$repo_id" \
        --pr-url "$pr_url" \
        --pr-number "$pr_number" \
        --title "chore: check_prs_gate marker (${repo_name})" \
        --repo-name "$repo_name"
      repo_index=$((repo_index + 1))
    done < <(echo "$REPOS_JSON" | jq -c '.[]')

    echo "[check_prs_gate] running check-prs..."
    if check-prs; then
      echo "check-prs passed: the parity repo is exempt and every repo carrying commits has a registered PR"
      write_artifact "result.txt" "check_prs_gate: check-prs passed with one repo at parity (exempt) and the rest pushed + registered"
      echo "Mock agent: check_prs_gate completed"
      exit 0
    else
      echo "ERROR: check_prs_gate: check-prs reported missing PR(s) after registering every repo carrying commits" >&2
      exit 1
    fi
    ;;

  roadmap_status_update)
    # Exercises the get-roadmap-graph / update-task-status CLI contract (Roadmap Graph View)
    # the same way multi_repo_pr exercises register-pr's contract: calls the
    # real API server so E2E drives the same protocol a real agent would, without a live
    # Claude call. The Task is expected to already be in_progress (this run's own
    # Task-start is what created it), matching the internal status endpoint's whitelist.
    echo "Mock agent: roadmap_status_update scenario"
    if [ -z "$EPIC_ID_ARG" ] || [ -z "$TASK_ID_ARG" ]; then
      echo "ERROR: roadmap_status_update requires --epic-id and --task-id" >&2
      exit 1
    fi

    GRAPH=$(get-roadmap-graph --epic-id "$EPIC_ID_ARG")
    if ! echo "$GRAPH" | jq -e --arg id "$TASK_ID_ARG" '.tasks[] | select(.id == $id)' > /dev/null; then
      echo "ERROR: Task $TASK_ID_ARG not found in Epic $EPIC_ID_ARG's graph" >&2
      exit 1
    fi

    update-task-status --task-id "$TASK_ID_ARG" --status done --note "Completed by mock agent"

    write_artifact "result.txt" "Task $TASK_ID_ARG marked done via update-task-status"
    echo "Mock agent: roadmap_status_update completed"
    exit 0
    ;;

  roadmap_status_update_env_default)
    # Exercises the environment-default path: get-roadmap-graph and
    # update-task-status are called with NO --epic-id/--task-id flags at all,
    # relying purely on $TASK_ID/$EPIC_ID as ordinary inherited environment.
    # mock-agent.sh runs as entrypoint.sh's $COMMAND (script executor), after
    # entrypoint.sh's unconditional config-parsing/export block already ran, so
    # it inherits TASK_ID/EPIC_ID for free exactly like RUN_ID/API_SERVER_URL
    # today — no independent config.json parsing needed here.
    echo "Mock agent: roadmap_status_update_env_default scenario"
    if [ -z "${TASK_ID:-}" ]; then
      echo "ERROR: roadmap_status_update_env_default requires \$TASK_ID to be set (start this run from a Task)" >&2
      exit 1
    fi

    GRAPH=$(get-roadmap-graph)
    if [ -n "${EPIC_ID:-}" ] && ! echo "$GRAPH" | jq -e --arg id "$TASK_ID" '.tasks[] | select(.id == $id)' > /dev/null; then
      echo "ERROR: Task $TASK_ID not found in Epic $EPIC_ID's graph" >&2
      exit 1
    fi

    update-task-status --status done --note "Completed by mock agent (env default)"

    write_artifact "result.txt" "Task $TASK_ID marked done via update-task-status (no --task-id flag)"
    echo "Mock agent: roadmap_status_update_env_default completed"
    exit 0
    ;;

  roadmap_status_update_missing_task_id)
    # Negative path backing the Behavioral claim: $TASK_ID unset (manual run)
    # plus a bare update-task-status call must exit non-zero with a clear
    # message, not send a malformed/empty id. Unsets $TASK_ID even if
    # entrypoint.sh happened to export one, so this scenario always simulates
    # a manually-started run regardless of how it was launched.
    echo "Mock agent: roadmap_status_update_missing_task_id scenario"
    unset TASK_ID || true

    set +e
    ERROR_OUTPUT=$(update-task-status --status done 2>&1)
    EXIT_CODE=$?
    set -e

    if [ "$EXIT_CODE" -eq 0 ]; then
      echo "ERROR: update-task-status succeeded with no --task-id and \$TASK_ID unset; expected exit 1" >&2
      echo "$ERROR_OUTPUT" >&2
      exit 1
    fi
    if ! grep -q "no task id available" <<< "$ERROR_OUTPUT"; then
      echo "ERROR: update-task-status failed as expected (exit $EXIT_CODE) but without the 'no task id available' message:" >&2
      echo "$ERROR_OUTPUT" >&2
      exit 1
    fi

    write_artifact "result.txt" "update-task-status correctly rejected missing --task-id/\$TASK_ID"
    echo "Mock agent: roadmap_status_update_missing_task_id completed (update-task-status correctly failed)"
    exit 0
    ;;

  roadmap_candidates)
    # Analyzer stand-in for the Roadmap Provisioner's structured candidate-breakdown gate.
    # Writes the same two artifacts BaseRoadmapProvisionerSeeder's real
    # "Roadmap Analyzer" node declares in its outputSpec — roadmap_analysis.md (free-text,
    # unused by materialization) and roadmap_candidates.json (structured, read by
    # RoadmapCandidatesArtifactResolver via the ARTIFACT_FILENAME contract). The JSON is the
    # document shape { milestones[], epics[], dependencies[] } and must satisfy
    # the same Bean Validation constraints as RoadmapCandidatesDocument/CandidateMilestone/
    # CandidateEpicProposal/CandidateStoryProposal/CandidateTaskProposal/CandidateDependency
    # (non-blank titles/names, <=255 chars, <=8 items per Epic/Story/Task list, <=32 per
    # milestones/dependencies list) or the resolver degrades to null and materialization is
    # skipped. Two Tasks (not one) so the dependency edge below has two distinct keys to
    # reference — a self-edge would be rejected as a trivial cycle.
    echo "Mock agent: roadmap_candidates scenario"
    write_artifact "roadmap_analysis.md" \
      "Mock roadmap analysis: one candidate Epic proposed for E2E coverage of the structured candidate-breakdown gate, with a Milestone, per-level priorities, and a dependency edge."

    mkdir -p /workspace/out
    cat > /workspace/out/roadmap_candidates.json <<'JSON'
{
  "milestones": [
    {
      "key": "mock-milestone",
      "name": "Mock Roadmap Milestone",
      "description": "A mock Milestone proposed by the roadmap_candidates mock-agent scenario.",
      "targetDate": "2027-01-01"
    }
  ],
  "epics": [
    {
      "key": "mock-epic",
      "title": "Mock Roadmap Candidate Epic",
      "description": "A mock Epic proposed by the roadmap_candidates mock-agent scenario.",
      "motivation": "Exercises the structured candidate-breakdown gate end-to-end in E2E.",
      "repos": ["e2e-test/mock-repo"],
      "priority": "High",
      "milestone": "mock-milestone",
      "stories": [
        {
          "key": "mock-story",
          "title": "Mock Candidate Story",
          "description": "A mock Story under the candidate Epic.",
          "priority": "Medium",
          "tasks": [
            {
              "key": "mock-task-a",
              "title": "Mock Candidate Task A (blocking)",
              "description": "First mock Task under the candidate Story; blocks Task B.",
              "priority": "High"
            },
            {
              "key": "mock-task-b",
              "title": "Mock Candidate Task B (blocked)",
              "description": "Second mock Task under the candidate Story; blocked by Task A.",
              "priority": "Low"
            }
          ]
        }
      ]
    }
  ],
  "dependencies": [
    {
      "blocking": "mock-task-a",
      "blocked": "mock-task-b"
    }
  ]
}
JSON
    echo "Artifact written to /workspace/out/roadmap_candidates.json"
    echo "Mock agent: roadmap_candidates completed"
    exit 0
    ;;

  roadmap_imperative_links)
    # Imperative counterpart to roadmap_candidates above: drives the real
    # create-proposal/create-story/create-task/create-dependency/create-milestone/
    # update-proposal CLI contract against the API server instead of writing a JSON
    # artifact for a human gate to approve — mirroring how roadmap_status_update above
    # exercises get-roadmap-graph/update-task-status live rather than through a fixture.
    # Each create-* call's JSON response is captured and picked apart with jq for the
    # next call, the same id-chaining idiom check_prs_gate/multi_repo_pr use to thread
    # repo/PR ids through register-pr.
    #
    # Two Tasks (not one) so create-dependency has two distinct ids to link — a
    # self-edge would be rejected as a trivial cycle, same reasoning as the two-Task
    # shape in roadmap_candidates' JSON above. The Epic is created first with
    # --priority high and only assigned to the Milestone at the end via
    # update-proposal --milestone-id, since create-milestone (unlike the declarative
    # artifact's milestone-by-key resolution) returns a real id only once the
    # Milestone itself has been created.
    echo "Mock agent: roadmap_imperative_links scenario"

    EPIC=$(create-proposal \
      --title "Mock Imperative Links Epic" \
      --description "Epic created by the roadmap_imperative_links mock-agent scenario." \
      --priority high)
    EPIC_ID=$(echo "$EPIC" | jq -r '.id')
    echo "Created Epic $EPIC_ID"

    STORY=$(create-story \
      --epic-id "$EPIC_ID" \
      --title "Mock Imperative Links Story" \
      --description "Story created by the roadmap_imperative_links mock-agent scenario." \
      --priority medium)
    STORY_ID=$(echo "$STORY" | jq -r '.id')
    echo "Created Story $STORY_ID"

    TASK_A=$(create-task \
      --epic-id "$EPIC_ID" --story-id "$STORY_ID" \
      --title "Mock Imperative Links Task A (blocking)" \
      --description "First Task; blocks Task B below." \
      --priority high)
    TASK_A_ID=$(echo "$TASK_A" | jq -r '.id')
    echo "Created Task A $TASK_A_ID (priority high)"

    TASK_B=$(create-task \
      --epic-id "$EPIC_ID" --story-id "$STORY_ID" \
      --title "Mock Imperative Links Task B (blocked)" \
      --description "Second Task; blocked by Task A above." \
      --priority low)
    TASK_B_ID=$(echo "$TASK_B" | jq -r '.id')
    echo "Created Task B $TASK_B_ID (priority low)"

    DEPENDENCY=$(create-dependency \
      --blocking-type task --blocking-id "$TASK_A_ID" \
      --blocked-type task --blocked-id "$TASK_B_ID")
    DEPENDENCY_ID=$(echo "$DEPENDENCY" | jq -r '.id')
    echo "Created dependency $DEPENDENCY_ID ($TASK_A_ID blocks $TASK_B_ID)"

    MILESTONE=$(create-milestone \
      --name "Mock Imperative Links Milestone" \
      --description "Milestone created by the roadmap_imperative_links mock-agent scenario." \
      --target-date "2027-01-01")
    MILESTONE_ID=$(echo "$MILESTONE" | jq -r '.id')
    echo "Created Milestone $MILESTONE_ID"

    update-proposal --proposal-id "$EPIC_ID" --milestone-id "$MILESTONE_ID" > /dev/null
    echo "Assigned Epic $EPIC_ID to Milestone $MILESTONE_ID"

    write_artifact "result.txt" \
      "roadmap_imperative_links: epic=$EPIC_ID story=$STORY_ID task_a=$TASK_A_ID(blocking) task_b=$TASK_B_ID(blocked) dependency=$DEPENDENCY_ID milestone=$MILESTONE_ID"
    echo "Mock agent: roadmap_imperative_links completed"
    exit 0
    ;;

  roadmap_extension)
    # Drives propose-roadmap's real CLI contract against a gated (roadmap_extension
    # mode) run: unlike roadmap_imperative_links above, direct writes are refused
    # here, so this confirms the refusal, confirms reads still work, discovers this
    # run's own Epic's Story/Task ids to anchor into, exercises the reject path with
    # a deliberately-invalid document, then installs a valid one.
    echo "Mock agent: roadmap_extension scenario"

    ANCHOR="${EPIC_ID_ARG:-}"
    if [ -z "$ANCHOR" ]; then
      echo "ERROR: roadmap_extension needs --epic-id" >&2
      exit 1
    fi
    NEW_EPIC="${NEW_EPIC_ARG:-false}"

    # (1) Direct writes are refused for a gated run — propose-roadmap is the only
    # path left, and the refusal names it.
    set +e
    CREATE_OUTPUT=$(create-proposal --title "Should be refused" --description "Direct write must be rejected in a gated run." 2>&1)
    CREATE_RC=$?
    set -e
    if [ "$CREATE_RC" -eq 0 ]; then
      echo "ERROR: create-proposal unexpectedly succeeded in a gated run" >&2
      exit 1
    fi
    grep -q "propose-roadmap" <<< "$CREATE_OUTPUT" \
      || { echo "ERROR: create-proposal's refusal did not mention propose-roadmap: $CREATE_OUTPUT" >&2; exit 1; }
    echo "Confirmed: create-proposal is refused, and points at propose-roadmap"

    # (2) Reads stay available in a gated run.
    list-proposals | jq -e --arg id "$ANCHOR" 'any(.[]; .id == $id)' >/dev/null \
      || { echo "ERROR: list-proposals did not include this run's anchor Epic $ANCHOR" >&2; exit 1; }
    echo "Confirmed: list-proposals still reads, and includes anchor Epic $ANCHOR"

    # (3) Discover a Story and a Task under the anchor Epic to reference by existingId.
    GRAPH=$(get-roadmap-graph --epic-id "$ANCHOR")
    STORY=$(echo "$GRAPH" | jq -er '.stories[0].id')
    TASK=$(echo "$GRAPH" | jq -er --arg s "$STORY" '[.tasks[] | select(.storyId == $s)][0].id')
    echo "Discovered anchor Story $STORY and anchor Task $TASK under Epic $ANCHOR"

    WORKDIR=$(mktemp -d)

    # (4) A deliberately-invalid document: a new Story with no Tasks violates the
    # addressable invariant. propose-roadmap --check must reject it and must not
    # install anything.
    jq -n --arg anchor "$ANCHOR" \
      '{
        epics: [
          {
            existingId: $anchor,
            stories: [
              {
                title: "Mock Bad Story With No Tasks",
                description: "Deliberately invalid: a new story needs at least one task.",
                key: "bad-story"
              }
            ]
          }
        ]
      }' > "$WORKDIR/bad.json"
    if BAD_OUTPUT=$(propose-roadmap --check --file "$WORKDIR/bad.json" 2>&1); then
      echo "ERROR: propose-roadmap --check unexpectedly accepted an invalid document" >&2
      echo "$BAD_OUTPUT" >&2
      exit 1
    fi
    echo "Confirmed: propose-roadmap --check rejects an invalid document"

    # (5) A valid document: existing Story/Task anchors get a new sibling Task and a
    # new sibling Story, linked by dependencies, plus — when --new-epic is true — a
    # wholly new top-level Epic unrelated to the anchor. Built with jq rather than a
    # hand-written heredoc so the optional new-Epic entry doesn't need fragile
    # string-splicing of the surrounding JSON array.
    ANCHOR_EPIC=$(jq -n \
      --arg anchor "$ANCHOR" --arg story "$STORY" --arg task "$TASK" \
      '{
        existingId: $anchor,
        stories: [
          {
            existingId: $story,
            tasks: [
              { existingId: $task, key: "existing-task" },
              {
                title: "Mock Follow-up Task",
                description: "A follow-up Task proposed by the roadmap_extension mock-agent scenario.",
                key: "follow-up",
                priority: "High"
              }
            ]
          },
          {
            title: "Mock Deferred Story",
            description: "A deferred Story proposed by the roadmap_extension mock-agent scenario.",
            key: "deferred-story",
            tasks: [
              {
                title: "Mock Deferred Task",
                description: "A deferred Task proposed by the roadmap_extension mock-agent scenario.",
                key: "deferred-task"
              }
            ]
          }
        ]
      }')

    EPICS_JSON="[$ANCHOR_EPIC]"
    if [ "$NEW_EPIC" = "true" ]; then
      NEW_INITIATIVE_EPIC=$(jq -n --arg anchor "$ANCHOR" \
        '{
          title: ("Mock New Initiative Epic " + $anchor),
          description: "A wholly new, unrelated Epic proposed by the roadmap_extension mock-agent scenario.",
          key: "new-epic",
          stories: [
            {
              title: "Mock New Initiative Story",
              description: "Story under the new-initiative Epic.",
              key: "new-epic-story",
              tasks: [
                {
                  title: "Mock New Initiative Task",
                  description: "Task under the new-initiative Story.",
                  key: "new-epic-task"
                }
              ]
            }
          ]
        }')
      EPICS_JSON=$(jq -n --argjson a "$ANCHOR_EPIC" --argjson b "$NEW_INITIATIVE_EPIC" '[$a, $b]')
    fi

    jq -n --argjson epics "$EPICS_JSON" \
      '{
        epics: $epics,
        dependencies: [
          { blocking: "existing-task", blocked: "follow-up" },
          { blocking: "follow-up", blocked: "deferred-task" }
        ]
      }' > "$WORKDIR/good.json"

    propose-roadmap --file "$WORKDIR/good.json"
    echo "Installed a valid roadmap extension proposal (new-epic=$NEW_EPIC)"

    write_artifact "result.txt" "roadmap_extension: proposal installed"
    echo "Mock agent: roadmap_extension completed"
    exit 0
    ;;

  single_repo_claude_md)
    echo "Mock agent: single_repo_claude_md scenario"
    # Verify SYSTEM_PROMPT is exported by entrypoint.sh and visible here.
    # This exercises the 'export SYSTEM_PROMPT' fix (Task C5).
    if [ -n "${SYSTEM_PROMPT:-}" ]; then
      echo "SYSTEM_PROMPT is exported (length: ${#SYSTEM_PROMPT})"
      write_artifact "result.txt" "SYSTEM_PROMPT exported: YES (length=${#SYSTEM_PROMPT})"
    else
      echo "ERROR: SYSTEM_PROMPT is not exported or empty" >&2
      write_artifact "result.txt" "SYSTEM_PROMPT exported: NO"
      exit 1
    fi
    exit 0
    ;;

  dind_isolation)
    echo "Mock agent: dind_isolation scenario"
    if [ -z "${DOCKER_HOST:-}" ]; then
      echo "FAIL: DOCKER_HOST is not set — DinD is not active" >&2
      exit 1
    fi

    echo "DOCKER_HOST=$DOCKER_HOST"
    docker version --format '{{.Server.Version}}' || {
      echo "FAIL: Cannot connect to Docker daemon at $DOCKER_HOST" >&2
      exit 1
    }

    CONTAINER_NAMES=$(docker ps --format '{{.Names}}' 2>/dev/null || true)
    echo "Containers visible from DinD: ${CONTAINER_NAMES:-<none>}"

    for svc in api-server orchestrator postgres temporal object-storage wiremock; do
      if grep -q "$svc" <<< "$CONTAINER_NAMES"; then
        echo "FAIL: Found ChorusKube service '$svc' in docker ps — isolation broken" >&2
        exit 1
      fi
    done

    write_artifact "result.txt" "PASS: DinD isolation verified — no ChorusKube service containers visible"
    echo "PASS: DinD isolation verified — no ChorusKube service containers visible"
    exit 0
    ;;

  dind_network_connectivity)
    echo "Mock agent: dind_network_connectivity scenario"
    if [ -z "${DOCKER_HOST:-}" ]; then
      echo "FAIL: DOCKER_HOST is not set — DinD is not active" >&2
      exit 1
    fi

    API_URL=$(jq -r '.api_server_url // empty' "$MOCK_CONFIG")
    if [ -z "$API_URL" ]; then
      echo "FAIL: api_server_url not in config.json" >&2
      exit 1
    fi

    HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" "${API_URL}/healthz" \
        2>/dev/null || echo "000")

    if [ "$HTTP_CODE" = "200" ]; then
      write_artifact "result.txt" "PASS: control plane (Worker) reachable from DinD agent (HTTP $HTTP_CODE)"
      echo "PASS: control plane (Worker) reachable from DinD agent (HTTP $HTTP_CODE)"
    else
      echo "FAIL: control plane (Worker) unreachable from DinD agent (HTTP $HTTP_CODE)" >&2
      exit 1
    fi
    exit 0
    ;;

  many_artifacts)
    # Fixture scenario for the artifact viewer's "content pane collapses when a node
    # has many files" layout regression. Writes $ARTIFACT_COUNT small distinct files
    # so E2E can exercise the file-switcher pill row at realistic-to-large scale.
    echo "Mock agent: many_artifacts scenario — writing ${ARTIFACT_COUNT} files"
    mkdir -p /workspace/out
    for ((i = 1; i <= ARTIFACT_COUNT; i++)); do
      printf 'Mock artifact %d of %d\n' "$i" "$ARTIFACT_COUNT" \
        > "/workspace/out/$(printf 'report-%03d.txt' "$i")"
    done
    echo "Mock agent: many_artifacts completed — wrote ${ARTIFACT_COUNT} files"
    exit 0
    ;;

  story_spec_draft)
    echo "Mock agent: story_spec_draft scenario"
    mkdir -p /workspace/out
    CURRENT_SPEC="${WORKSPACE_IN}/run_input/story_spec.md"
    # A script node's config.json carries no prompt, so a script node's revision context never reaches
    # this scenario (the mock runtime passes it as MOCK_PROMPT); the current spec, which only a revision run stages, is what marks a revision.
    if [ -s "$CURRENT_SPEC" ]; then
      # A first approval leaves no entry, so its first revision is v2.
      PRIOR_ENTRIES=$(grep -c '^### v[0-9]' "$CURRENT_SPEC" || true)
      REVISION="v$((PRIOR_ENTRIES + 2))"
      grep -vx 'No revisions yet.' "$CURRENT_SPEC" > /workspace/out/story_spec.md || true
      if [ -n "$(tail -n 1 /workspace/out/story_spec.md)" ]; then
        echo "" >> /workspace/out/story_spec.md
      fi
      cat >> /workspace/out/story_spec.md <<EOF
### ${REVISION} — $(date -u +%F)
- **Triggered by:** this run's revision context
- **Guidance:** holds — the mock drafter changes no other section
EOF
      echo "Mock agent: revised the current spec with a ${REVISION} Revisions entry"
    else
      cat > /workspace/out/story_spec.md <<'EOF'
## Context

A mock Story spec, written by mock-agent.sh's story_spec_draft scenario.

## Approach

The mock design takes the one path it knows.

## Architecture

### Mock component

The one seam this mock Story touches.

### Runtime Flow

The mock agent writes its files; nothing else runs.

## Technical Decisions

### Which path does the mock take

| Option | Gives us | Costs us |
|---|---|---|
| ✅ The fixed path | A deterministic run | Nothing |
| Any other path | Nothing | Determinism |

Decided by: the mock agent.

## Caveats

None.

## Testing Strategy

The e2e suite drives this spec through Story Design and Task Delivery.

## Manual Operations

Checked, nothing needed: every environment.

## Tasks

None proposed: the Story's existing Tasks stand as they are.

## Revisions

No revisions yet.
EOF
      echo "Artifact written to /workspace/out/story_spec.md"
    fi
    exit 0
    ;;

  story_spec_review)
    echo "Mock agent: story_spec_review scenario"
    require_input draft_story_spec/story_spec.md
    mkdir -p /workspace/out
    cp "${WORKSPACE_IN}/draft_story_spec/story_spec.md" /workspace/out/story_spec.md
    write_artifact "story_spec_review.md" "# Story spec review

No flaws found: the drafted spec is approved unchanged.

## Roadmap proposal

None."
    submit_decision "approved"
    exit 0
    ;;

  analyze)
    ITERATION=$(get_iteration)
    echo "Mock agent: analyze scenario — iteration=$ITERATION"
    require_input run_input/story_spec.md
    SPEC="${WORKSPACE_IN}/run_input/story_spec.md"
    # A script node's config.json carries no prompt template, so there the Task title is where a
    # marker reaches this scenario; the mock runtime passes MOCK_PROMPT and TASK_TITLE.
    # Set-ness, not emptiness, picks the source: agent-runtime-mock exports both and must never reach config.json.
    STEERING_PROMPT="${MOCK_PROMPT-}"
    STEERING_TITLE="${TASK_TITLE-}"
    if [ -z "${MOCK_PROMPT+x}" ]; then
      STEERING_PROMPT=$(jq -r '.prompt // ""' "$MOCK_CONFIG" 2>/dev/null || true)
    fi
    if [ -z "${TASK_TITLE+x}" ]; then
      STEERING_TITLE=$(jq -r '.task_context.task_title // ""' "$MOCK_CONFIG" 2>/dev/null || true)
    fi
    STEERING="${STEERING_PROMPT}"$'\n'"${STEERING_TITLE}"
    MARKER_RE='\[e2e-analyze:([a-z_]+)\]'
    DECISION="planned"
    if [[ $STEERING =~ $MARKER_RE ]]; then
      DECISION="${BASH_REMATCH[1]}"
    fi
    case "$DECISION" in
      planned | needs_spec | story_conflict) ;;
      *)
        echo "ERROR: unknown analyze marker [e2e-analyze:$DECISION]" >&2
        exit 1
        ;;
    esac
    # The marker outlives a resume; deciding story_conflict again would loop the Task through
    # Story revisions forever. The resume itself must deliver the Await gate's guidance, which
    # is what the real prompt reads to re-plan.
    if [ "$ITERATION" -ge 2 ]; then
      if [ "$DECISION" = "story_conflict" ]; then
        require_input await_story_revision/human_guidance.md
      fi
      DECISION="planned"
    fi
    REALISES=$(spec_headings "$SPEC")

    write_artifact "plan.md" "Realises: ${REALISES}

## Task ordering

1. Make the mock change.

## Cross-repo sync points

None

## Expected Changed Files

None: the mock agent changes no file.

## File-level test cases

None.

## Migrations

None

## Verification commands

None."
    if [ "$DECISION" = "needs_spec" ]; then
      write_artifact "task_spec.md" "## What this adds to the Story spec

A design choice the Story spec leaves open, settled for this Task by the mock agent."
    elif [ "$DECISION" = "story_conflict" ]; then
      write_artifact "story_conflict.md" "## What the spec says

${REALISES}, as written in the Story spec.

## What the code shows

Nothing that contradicts it: the mock agent raises this conflict on request.

## Proposed amendment

A Revisions entry; no section needs to change."
    fi
    submit_decision "$DECISION"
    exit 0
    ;;

  task_spec_review)
    echo "Mock agent: task_spec_review scenario"
    require_input plan/plan.md
    require_input plan/task_spec.md
    mkdir -p /workspace/out
    cp "${WORKSPACE_IN}/plan/plan.md" /workspace/out/plan.md
    cp "${WORKSPACE_IN}/plan/task_spec.md" /workspace/out/task_spec.md
    write_artifact "task_spec_review.md" "# Task spec review

No flaws found: the plan and Task spec are approved unchanged."
    submit_decision "approved"
    exit 0
    ;;

  session_probe)
    echo "Mock agent: session_probe scenario (marker $PROBE_MARKER)"
    if ! [[ "$PROBE_MARKER" =~ ^[A-Za-z0-9_-]+$ ]] || ! [[ "$PROBE_HOLD" =~ ^([0-9]+|release)$ ]]; then
      echo "ERROR: session_probe needs a marker of letters, digits, _ and -, and a --hold of whole seconds or release" >&2
      exit 1
    fi
    mkdir -p /workspace/out
    probe_report > /workspace/out/result.txt
    cat /workspace/out/result.txt
    probe_leave_traces
    # The positive control for the process row: the same lookup, once this node's own sleep runs.
    echo "process_after=$(probe_sleeps | probe_list)" | tee -a /workspace/out/result.txt
    if [ "$PROBE_HOLD" = release ]; then
      until [ -e "$PROBE_TMP/session-probe-release" ]; do sleep 1; done
    else
      sleep "$PROBE_HOLD"
    fi
    exit 0
    ;;

  story_plan)
    echo "Mock agent: story_plan scenario"
    if [ -z "$STORY_ID_ARG" ] || [ -z "$EPIC_ID_ARG" ]; then
      echo "ERROR: story_plan requires --story-id and --epic-id" >&2
      exit 1
    fi
    OPEN_TASKS=$(get-roadmap-graph --epic-id "$EPIC_ID_ARG" \
      | jq -c --arg story "$STORY_ID_ARG" '[.tasks[] | select(.storyId == $story and .status != "done")]')
    # Approval refuses a plan whose story_tasks.json holds any key but these two, or a drop without a reason.
    STORY_TASKS=$(jq -c '{
        keep: [.[] | select(.status == "backlog" and (.title | contains("[e2e-plan:drop]") | not)) | .id],
        drop: [.[] | select(.title | contains("[e2e-plan:drop]")) | {id, reason: "e2e drop marker"}]}' \
      <<< "$OPEN_TASKS")
    mkdir -p /workspace/out
    printf '%s\n' "$STORY_TASKS" > /workspace/out/story_tasks.json
    echo "Artifact written to /workspace/out/story_tasks.json"
    FOLLOW_UP="Follow-up for ${STORY_ID_ARG}"
    KEPT=$(jq -r --argjson plan "$STORY_TASKS" \
      '.[] | select(.id as $id | $plan.keep | any(. == $id)) | "- \(.title) (existing)"' <<< "$OPEN_TASKS")
    DROPPED=$(jq -r --argjson plan "$STORY_TASKS" \
      '.[] | select(.id as $id | $plan.drop | any(.id == $id)) | "- \(.title): e2e drop marker"' <<< "$OPEN_TASKS")
    write_artifact "plan.md" "## Approach

The mock plan builds the Story's kept Tasks, then one follow-up Task.

## Tasks

${KEPT:+$KEPT
}- ${FOLLOW_UP} (new)

## Dropped Tasks

${DROPPED:-None.}

## Risks

None: the mock agent changes no file."
    REPO_ID=$(jq -r '(.repos // [])[0].id // empty' "$MOCK_CONFIG" 2>/dev/null || true)
    PROPOSAL=$(mktemp)
    jq -n --arg epic "$EPIC_ID_ARG" --arg story "$STORY_ID_ARG" --arg title "$FOLLOW_UP" --arg repo "$REPO_ID" \
      '{epics: [{existingId: $epic, stories: [{existingId: $story, tasks: [
          {title: $title, description: "A follow-up Task proposed by the story_plan mock-agent scenario.",
           key: "follow-up"} + (if $repo == "" then {} else {repoId: $repo} end)]}]}]}' > "$PROPOSAL"
    propose-roadmap --file "$PROPOSAL"
    rm -f "$PROPOSAL"
    submit_decision "ready"
    exit 0
    ;;

  story_build)
    echo "Mock agent: story_build scenario"
    ROWS=$(list-story-tasks)
    TASK_IDS=()
    while IFS= read -r id; do
      [ -n "$id" ] && TASK_IDS+=("$id")
    done < <(jq -r '.[].taskId' <<< "$ROWS")
    if [ "${#TASK_IDS[@]}" -eq 0 ]; then
      echo "ERROR: story_build: list-story-tasks shows no Task, so there is nothing approved to build" >&2
      exit 1
    fi
    REPO=$(jq -c '(.repos // [])[0] // empty' "$MOCK_CONFIG" 2>/dev/null || true)
    STORY_BRANCH=""
    [ -z "$REPO" ] || STORY_BRANCH=$(jq -r '.working_branch // empty' <<< "$REPO")
    if [ -z "$STORY_BRANCH" ]; then
      echo "ERROR: story_build needs a repo with its story branch (working_branch) in $MOCK_CONFIG" >&2
      exit 1
    fi
    REPO_ID=$(jq -r '.id' <<< "$REPO")
    REPO_NAME=$(jq -r '.name' <<< "$REPO")
    REPO_URL=$(jq -r '.url' <<< "$REPO")
    REPO_DIR=$(jq -r '.local_path' <<< "$REPO")
    # Test may run on a fresh copy of the image's file remote, which holds only main: a Task commit
    # other than main's head would fail Test's commit check there.
    BASE=$(cd "$REPO_DIR" && git rev-parse origin/main)
    LAST_TASK="${TASK_IDS[${#TASK_IDS[@]}-1]}"
    PROBE_REFUSAL="Not probed: --probe-check was not set."
    # Each state is reported only once the branch it names is pushed, as the agent contract has it.
    for id in "${TASK_IDS[@]}"; do
      update-task-status --task-id "$id" --state started > /dev/null
      (
        cd "$REPO_DIR"
        TASK_REF="refs/heads/${STORY_BRANCH}-task-${id}"
        # A retried Build re-pushes over its own earlier push, which a fresh clone has no tracking
        # ref for: the lease names what the remote holds now (nothing on a first push).
        EXPECTED=$(git ls-remote origin "$TASK_REF" | cut -f1)
        git push --force-with-lease="${TASK_REF}:${EXPECTED}" origin "${BASE}:${TASK_REF}"
      ) || { echo "ERROR: story_build: pushing Task $id's branch failed for $REPO_NAME" >&2; exit 1; }
      update-task-status --task-id "$id" --state built --branch "${REPO_NAME}=${STORY_BRANCH}-task-${id}@${BASE}" \
        > /dev/null
    done
    (
      cd "$REPO_DIR"
      echo "story_build marker $(date -u +%Y-%m-%dT%H:%M:%SZ)" > .story-build-marker
      git add .story-build-marker
      git commit -q -m "mock-agent: story_build marker" --allow-empty
      git push --force-with-lease origin HEAD
    ) || { echo "ERROR: story_build: git push failed for $REPO_NAME" >&2; exit 1; }
    for id in "${TASK_IDS[@]}"; do
      if [ "$PROBE_CHECK" = true ] && [ "$id" = "$LAST_TASK" ]; then
        export_report_result_url
        PROBE_RC=0
        PROBE_REFUSAL=$(report-result built 2>&1) || PROBE_RC=$?
        if [ "$PROBE_RC" -eq 0 ] || ! grep -qF "$id" <<< "$PROBE_REFUSAL"; then
          echo "ERROR: story_build --probe-check: 'built' with Task $id unmerged was not refused naming it" \
            "(exit $PROBE_RC): $PROBE_REFUSAL" >&2
          exit 1
        fi
        echo "Build check refused an early 'built': $PROBE_REFUSAL"
      fi
      update-task-status --task-id "$id" --state merged --branch "${REPO_NAME}=${STORY_BRANCH}@${BASE}" > /dev/null
      echo "Task $id merged at $BASE"
    done
    register-pr --repo-id "$REPO_ID" --pr-url "${REPO_URL}/pull/7001" --pr-number 7001 \
      --title "feat: story build (${REPO_NAME})" --repo-name "$REPO_NAME"
    write_artifact "summary.md" "# Build summary

## ${REPO_NAME}

Every Task's commit is ${BASE} on ${STORY_BRANCH}; this pass pushed a marker commit on top.

## Tasks

$(jq -r '.[] | "- \(.title) (\(.taskId)): merged"' <<< "$ROWS")

## Build check

${PROBE_REFUSAL}"
    submit_decision "built"
    exit 0
    ;;

  story_review)
    echo "Mock agent: story_review scenario"
    UNMERGED=$(list-story-tasks | jq -r '[.[] | select(.state != "merged") | "\(.title) (\(.taskId)) is \(.state)"]
      | join("; ")')
    if [ -n "$UNMERGED" ]; then
      echo "ERROR: story_review: every Task must be merged before review: $UNMERGED" >&2
      exit 1
    fi
    write_artifact "review.md" "# Story review

No flaws found: every Task of the set is merged, and the Story is approved unchanged."
    submit_decision "approved"
    exit 0
    ;;

  "")
    echo "ERROR: No scenario specified" >&2
    echo "Usage: mock-agent.sh <scenario> [options]" >&2
    echo "Scenarios: success, failure, timeout, slow, flaky, gate_approve, gate_reject, multi_repo_pr, drift_recheck, check_prs_gate, roadmap_status_update, roadmap_status_update_env_default, roadmap_status_update_missing_task_id, roadmap_candidates, roadmap_imperative_links, roadmap_extension, single_repo_claude_md, dind_isolation, dind_network_connectivity, many_artifacts, story_spec_draft, story_spec_review, analyze, task_spec_review, session_probe, story_plan, story_build, story_review" >&2
    exit 1
    ;;

  *)
    echo "ERROR: Unknown scenario '$SCENARIO'" >&2
    echo "Scenarios: success, failure, timeout, slow, flaky, gate_approve, gate_reject, multi_repo_pr, drift_recheck, check_prs_gate, roadmap_status_update, roadmap_status_update_env_default, roadmap_status_update_missing_task_id, roadmap_candidates, roadmap_imperative_links, roadmap_extension, single_repo_claude_md, dind_isolation, dind_network_connectivity, many_artifacts, story_spec_draft, story_spec_review, analyze, task_spec_review, session_probe, story_plan, story_build, story_review" >&2
    exit 1
    ;;
esac
