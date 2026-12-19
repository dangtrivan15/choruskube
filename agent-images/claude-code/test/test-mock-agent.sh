#!/bin/bash
# Unit tests for mock-agent.sh logic fragments (no live container needed)
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
FOREIGN_SLEEP=""
trap '[ -z "$FOREIGN_SLEEP" ] || kill "$FOREIGN_SLEEP" 2> /dev/null || true; rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

MOCK_AGENT="$(dirname "${BASH_SOURCE[0]}")/../mock-agent.sh"

# --- Harness ---
# mock-agent.sh reads an absolute path (/workspace/in), so the assertion block is extracted
# and run against a fake root via $WORKSPACE_IN rather than writing to a real /workspace.
# Same extract-the-real-fragment approach as test-config-parsing.sh's Tests 19/21, so these
# assertions track the block that ships instead of a hand-copied re-implementation.
build_expect_harness() {
  # $1 = fake /workspace/in root; remaining args = --expect-input values
  local ws_in="$1"
  shift
  {
    echo 'set -euo pipefail'
    printf 'WORKSPACE_IN=%q\n' "$ws_in"
    echo 'EXPECT_INPUTS=()'
    local rel
    for rel in "$@"; do
      printf 'EXPECT_INPUTS+=(%q)\n' "$rel"
    done
    awk '/^# --- Input artifact assertions/{f=1} /^# --- Helpers ---/{f=0} f' "$MOCK_AGENT"
    echo 'echo "SCENARIO_REACHED"'
  }
}

run_expect_harness() {
  # $1 = fake /workspace/in root; remaining args = --expect-input values.
  # Leaves combined output in EXPECT_OUT and the exit status in EXPECT_RC.
  build_expect_harness "$@" > "$TESTDIR/expect_harness.sh"
  set +e
  EXPECT_OUT=$(bash "$TESTDIR/expect_harness.sh" 2>&1)
  EXPECT_RC=$?
  set -e
}

# --- Test 1: a present, non-empty input artifact passes ---
IN_OK="$TESTDIR/in_ok"
mkdir -p "$IN_OK/step_1"
echo "step 1 output" > "$IN_OK/step_1/step-1-done"
run_expect_harness "$IN_OK" "step_1/step-1-done"
[ "$EXPECT_RC" -eq 0 ] && ok "present non-empty input artifact passes" \
  || fail "present non-empty input artifact passes ($EXPECT_OUT)"
grep -q "Input artifact present: $IN_OK/step_1/step-1-done" <<< "$EXPECT_OUT" \
  && ok "present input artifact logs one confirmation line" \
  || fail "present input artifact logs one confirmation line ($EXPECT_OUT)"
grep -q "SCENARIO_REACHED" <<< "$EXPECT_OUT" \
  && ok "assertions pass through to the scenario dispatch" \
  || fail "assertions pass through to the scenario dispatch"

# --- Test 2: a missing input artifact fails non-zero with a diagnosable error ---
# The failure mode this guards against: the api-server resolved the manifest but nothing
# reached disk. The listing of what IS present is what separates "download loop broke" from
# "manifest was empty", so assert it is emitted alongside the error.
IN_MISSING="$TESTDIR/in_missing"
mkdir -p "$IN_MISSING/step_1"
echo "some other file" > "$IN_MISSING/step_1/unrelated.txt"
run_expect_harness "$IN_MISSING" "step_1/step-1-done"
[ "$EXPECT_RC" -ne 0 ] && ok "missing input artifact exits non-zero" \
  || fail "missing input artifact exits non-zero"
grep -q "expected input artifact not found: $IN_MISSING/step_1/step-1-done" <<< "$EXPECT_OUT" \
  && ok "missing input artifact names the path it looked for" \
  || fail "missing input artifact names the path it looked for ($EXPECT_OUT)"
grep -q "unrelated.txt" <<< "$EXPECT_OUT" \
  && ok "missing input artifact lists what did arrive" \
  || fail "missing input artifact lists what did arrive ($EXPECT_OUT)"
grep -q "SCENARIO_REACHED" <<< "$EXPECT_OUT" \
  && fail "missing input artifact still ran the scenario" \
  || ok "missing input artifact aborts before the scenario runs"

# --- Test 3: an empty (zero-byte) input artifact fails ---
# A zero-byte file is the shape a half-finished/failed download leaves behind, so existence
# alone is not enough — the check is -s, not -e.
IN_EMPTY="$TESTDIR/in_empty"
mkdir -p "$IN_EMPTY/step_1"
: > "$IN_EMPTY/step_1/step-1-done"
run_expect_harness "$IN_EMPTY" "step_1/step-1-done"
[ "$EXPECT_RC" -ne 0 ] && ok "empty input artifact exits non-zero" \
  || fail "empty input artifact exits non-zero"
grep -q "expected input artifact is empty: $IN_EMPTY/step_1/step-1-done" <<< "$EXPECT_OUT" \
  && ok "empty input artifact is reported as empty, not missing" \
  || fail "empty input artifact is reported as empty, not missing ($EXPECT_OUT)"

# --- Test 4: a missing /workspace/in directory is reported, not swallowed ---
run_expect_harness "$TESTDIR/in_absent" "step_1/step-1-done"
[ "$EXPECT_RC" -ne 0 ] && ok "absent input directory exits non-zero" \
  || fail "absent input directory exits non-zero"
grep -q "No such directory: $TESTDIR/in_absent" <<< "$EXPECT_OUT" \
  && ok "absent input directory is named in the error" \
  || fail "absent input directory is named in the error ($EXPECT_OUT)"

# --- Test 5: multiple --expect-input flags are all checked ---
IN_MULTI="$TESTDIR/in_multi"
mkdir -p "$IN_MULTI/step_1" "$IN_MULTI/step_2"
echo a > "$IN_MULTI/step_1/step-1-done"
echo b > "$IN_MULTI/step_2/step-2-done"
run_expect_harness "$IN_MULTI" "step_1/step-1-done" "step_2/step-2-done"
[ "$EXPECT_RC" -eq 0 ] && ok "all present multi-flag inputs pass" \
  || fail "all present multi-flag inputs pass ($EXPECT_OUT)"
[ "$(echo "$EXPECT_OUT" | grep -c "Input artifact present:")" -eq 2 ] \
  && ok "each --expect-input gets its own confirmation line" \
  || fail "each --expect-input gets its own confirmation line ($EXPECT_OUT)"

# 5b: the SECOND flag being absent must still fail — a loop that only checks the first
# would pass this and silently stop asserting anything beyond one file.
rm "$IN_MULTI/step_2/step-2-done"
run_expect_harness "$IN_MULTI" "step_1/step-1-done" "step_2/step-2-done"
[ "$EXPECT_RC" -ne 0 ] && ok "a later --expect-input is checked too" \
  || fail "a later --expect-input is checked too"
grep -q "step_2/step-2-done" <<< "$EXPECT_OUT" \
  && ok "the failing path is the one named in the error" \
  || fail "the failing path is the one named in the error ($EXPECT_OUT)"

# --- Test 6: no --expect-input at all is a clean no-op ---
# The script runs under `set -euo pipefail`, where a bare "${ARR[@]}" over an empty array
# aborts on older bash. This is the assertion that keeps the empty-array-safe expansion
# (`${ARR[@]+"${ARR[@]}"}`, same idiom as entrypoint.sh's ADD_DIR_ARGS) in place.
run_expect_harness "$TESTDIR/in_absent"
[ "$EXPECT_RC" -eq 0 ] && ok "no --expect-input flags is a clean no-op" \
  || fail "no --expect-input flags is a clean no-op ($EXPECT_OUT)"
grep -q "SCENARIO_REACHED" <<< "$EXPECT_OUT" \
  && ok "no-op case still reaches the scenario dispatch" \
  || fail "no-op case still reaches the scenario dispatch ($EXPECT_OUT)"
grep -q "Input artifact present:" <<< "$EXPECT_OUT" \
  && fail "no-op case logged a confirmation for nothing" \
  || ok "no-op case logs no confirmation lines"

# --- Test 7: the flag is parsed and defaults to /workspace/in (structural) ---
# The harness above supplies WORKSPACE_IN/EXPECT_INPUTS directly, so it cannot see whether
# argument parsing actually populates them. Grep the real script for both, mirroring
# test-config-parsing.sh's grep-on-script-content assertions.
grep -qF -- '--expect-input)' "$MOCK_AGENT" \
  && ok "--expect-input is an accepted option" || fail "--expect-input is an accepted option"
grep -qF 'EXPECT_INPUTS+=("$2")' "$MOCK_AGENT" \
  && ok "--expect-input appends, making it repeatable" || fail "--expect-input appends, making it repeatable"
grep -qF 'WORKSPACE_IN="${WORKSPACE_IN:-/workspace/in}"' "$MOCK_AGENT" \
  && ok "input base defaults to /workspace/in" || fail "input base defaults to /workspace/in"

# --- Test 8: the assertion block precedes scenario dispatch in the real script ---
# Everything above runs an extracted fragment, which cannot prove where that fragment sits.
# If it moved below `case "$SCENARIO"`, only whichever scenario happened to fall through
# would be checked.
ASSERT_LINE=$(grep -n '^# --- Input artifact assertions' "$MOCK_AGENT" | cut -d: -f1)
DISPATCH_LINE=$(grep -n '^# --- Scenario dispatch ---' "$MOCK_AGENT" | cut -d: -f1)
PARSE_LINE=$(grep -n '^# --- Parse arguments ---' "$MOCK_AGENT" | cut -d: -f1)
[ -n "$ASSERT_LINE" ] && [ -n "$DISPATCH_LINE" ] && [ "$ASSERT_LINE" -lt "$DISPATCH_LINE" ] \
  && ok "assertions run before scenario dispatch, so every scenario is covered" \
  || fail "assertions run before scenario dispatch, so every scenario is covered"
[ -n "$PARSE_LINE" ] && [ "$ASSERT_LINE" -gt "$PARSE_LINE" ] \
  && ok "assertions run after argument parsing" || fail "assertions run after argument parsing"

# --- drift_recheck: a stale base on the first pass only ---
# The approval gate holds an approval when GitHub's compare says main moved past the
# recorded base. The E2E stack's WireMock calls a base behind main only when it matches
# the stale-base stub, so the mock's first-pass base must match that stub's pattern, and
# the base the entrypoint records on later passes must not. Run as a real subprocess
# with register-pr/record-base stubbed on PATH.
DR_BIN="$TESTDIR/dr_bin"
DR_CONFIG="$TESTDIR/dr_config.json"
DR_OUT="$TESTDIR/dr_out"
DR_BASES="$TESTDIR/dr_bases"
DR_MOCK="$TESTDIR/mock-agent_drift_recheck.sh"
COMPARE_STUBS="$(dirname "${BASH_SOURCE[0]}")/../../../e2e/wiremock-stubs/github-compare.json"
mkdir -p "$DR_BIN"
cat > "$DR_BIN/register-pr" <<STUB
#!/bin/bash
echo "\$*" >> "$TESTDIR/dr_register.log"
STUB
cat > "$DR_BIN/record-base" <<STUB
#!/bin/bash
cat "\$REPO_BASE_DIR"/*.json > "$TESTDIR/dr_recorded.json"
STUB
chmod +x "$DR_BIN/register-pr" "$DR_BIN/record-base"
sed -e "s#/workspace/config.json#$DR_CONFIG#g" -e "s#/workspace/out#$DR_OUT#g" \
  "$MOCK_AGENT" > "$DR_MOCK"

run_drift_recheck() {
  # $1 = iteration. Leaves combined output in DR_RUN_OUT and the exit status in DR_RUN_RC.
  jq -n --argjson it "$1" \
    '{iteration: $it, repos: [{id: "repo-id-1", name: "mock-repo",
      url: "https://github.com/e2e-test/mock-repo", local_path: "/unused"}]}' > "$DR_CONFIG"
  rm -f "$TESTDIR/dr_register.log" "$TESTDIR/dr_recorded.json"
  set +e
  DR_RUN_OUT=$(PATH="$DR_BIN:$PATH" REPO_BASE_DIR="$DR_BASES" bash "$DR_MOCK" drift_recheck --pr-number 7001 2>&1)
  DR_RUN_RC=$?
  set -e
}

# The stale-base stub's own pattern, matched the way WireMock matches a whole path.
STALE_PATTERN=$(jq -r '.mappings[] | select(.response.body | contains("\"behind\"")) | .request.urlPathPattern' \
  "$COMPARE_STUBS" 2>/dev/null || true)
matches_stale_stub() {
  [ -n "$STALE_PATTERN" ] && grep -Eq "^(${STALE_PATTERN})\$" <<< "/repos/e2e-test/mock-repo/compare/$1...main"
}

# --- First pass: registers the PR and records a base the compare stub calls stale ---
run_drift_recheck 1
[ "$DR_RUN_RC" -eq 0 ] && ok "drift_recheck first pass exits 0" \
  || fail "drift_recheck first pass exits 0 ($DR_RUN_OUT)"
grep -q -- "--repo-id repo-id-1 .*--pr-number 7001" "$TESTDIR/dr_register.log" 2>/dev/null \
  && ok "drift_recheck first pass registers the fixture PR" \
  || fail "drift_recheck first pass registers the fixture PR ($(cat "$TESTDIR/dr_register.log" 2>/dev/null))"
DR_BASE=$(jq -r 'select(.gitRepoId == "repo-id-1") | .baseSha' "$TESTDIR/dr_recorded.json" 2>/dev/null || true)
[ "$(jq -r 'select(.gitRepoId == "repo-id-1") | .outcome' "$TESTDIR/dr_recorded.json" 2>/dev/null)" = "clean" ] \
  && ok "drift_recheck first pass records a clean base through record-base" \
  || fail "drift_recheck first pass records a clean base through record-base ($DR_RUN_OUT)"
[ "$(jq -r 'select(.gitRepoId == "repo-id-1") | .defaultBranch' "$TESTDIR/dr_recorded.json" 2>/dev/null)" = "main" ] \
  && ok "drift_recheck first pass records the default branch the stub compares against" \
  || fail "drift_recheck first pass records the default branch the stub compares against ($(cat "$TESTDIR/dr_recorded.json" 2>/dev/null))"
matches_stale_stub "$DR_BASE" \
  && ok "drift_recheck's first-pass base hits the compare stub that reports main ahead" \
  || fail "drift_recheck's first-pass base hits the compare stub that reports main ahead (base='$DR_BASE' pattern='$STALE_PATTERN')"
matches_stale_stub "0123456789abcdef0123456789abcdef01234567" \
  && fail "the stale-base compare stub also catches an ordinary recorded base" \
  || ok "the stale-base compare stub leaves an ordinary recorded base current"
grep -q "pass 1" "$DR_OUT/result.txt" 2>/dev/null \
  && ok "drift_recheck first pass writes its result artifact" \
  || fail "drift_recheck first pass writes its result artifact"

# --- Later pass: keeps the base the entrypoint recorded ---
mkdir -p "$DR_BASES"
echo '{"gitRepoId":"repo-id-1","outcome":"clean","baseSha":"0123456789abcdef0123456789abcdef01234567","defaultBranch":"main","conflictedFiles":[]}' \
  > "$DR_BASES/mock-repo.json"
run_drift_recheck 2
[ "$DR_RUN_RC" -eq 0 ] && ok "drift_recheck later pass exits 0" \
  || fail "drift_recheck later pass exits 0 ($DR_RUN_OUT)"
[ ! -e "$TESTDIR/dr_register.log" ] && ok "drift_recheck later pass registers no second PR" \
  || fail "drift_recheck later pass registers no second PR"
[ ! -e "$TESTDIR/dr_recorded.json" ] && ok "drift_recheck later pass does not re-record a base" \
  || fail "drift_recheck later pass does not re-record a base"
[ "$(jq -r .baseSha "$DR_BASES/mock-repo.json")" = "0123456789abcdef0123456789abcdef01234567" ] \
  && ok "drift_recheck later pass leaves the entrypoint's record alone" \
  || fail "drift_recheck later pass leaves the entrypoint's record alone"
grep -q "pass 2" "$DR_OUT/result.txt" 2>/dev/null \
  && ok "drift_recheck later pass writes its result artifact" \
  || fail "drift_recheck later pass writes its result artifact"

# --- Pushes mirror the real agent's contract ---
# The entrypoint may rebase a run branch before the scenario runs; a plain push is then rejected.
if grep -nE '^[[:space:]]*git push' "$MOCK_AGENT" | grep -v -- '--force-with-lease' >/dev/null; then
  fail "every mock push uses --force-with-lease"
else
  ok "every mock push uses --force-with-lease"
fi

# --- Story Design / Task Delivery scenarios ---
# Run as a real subprocess like drift_recheck above: config.json and /workspace/out are swapped
# for fixture paths, $WORKSPACE_IN points at a fake input root, and report-result is a stub that
# records the decision the scenario submitted. The environment is a script node's: the
# entrypoint exports RUN_ID, NODE_EXECUTION_ID and API_SERVER_URL, but REPORT_RESULT_URL only
# for AI nodes, and the real report-result refuses to run without it — as the stub does.
SD_ROOT="$TESTDIR/sd"
SD_BIN="$SD_ROOT/bin"
SD_IN="$SD_ROOT/in"
SD_OUT="$SD_ROOT/out"
SD_CONFIG="$SD_ROOT/config.json"
SD_DECISION="$SD_ROOT/decision"
SD_DECISION_URL="$SD_ROOT/decision_url"
SD_MOCK="$TESTDIR/mock-agent_sd.sh"
mkdir -p "$SD_BIN"
cat > "$SD_BIN/report-result" <<STUB
#!/bin/bash
[ -n "\${REPORT_RESULT_URL:-}" ] || { echo "ERROR: REPORT_RESULT_URL not set" >&2; exit 1; }
printf '%s' "\$1" > "$SD_DECISION"
printf '%s' "\$REPORT_RESULT_URL" > "$SD_DECISION_URL"
STUB
chmod +x "$SD_BIN/report-result"
sed -e "s#/workspace/config.json#$SD_CONFIG#g" -e "s#/workspace/out#$SD_OUT#g" "$MOCK_AGENT" > "$SD_MOCK"

run_sd() {
  # $@ = scenario and its options. Leaves output in SD_RUN_OUT, exit status in SD_RUN_RC, and
  # the submitted decision (empty when none) in SD_RUN_DECISION. SD_PATH_PREFIX puts other stubs
  # ahead of these.
  rm -rf "$SD_OUT" "$SD_DECISION" "$SD_DECISION_URL"
  set +e
  SD_RUN_OUT=$(env -u REPORT_RESULT_URL PATH="${SD_PATH_PREFIX:-}$SD_BIN:$PATH" WORKSPACE_IN="$SD_IN" \
    API_SERVER_URL="http://api.test" RUN_ID="run-1" NODE_EXECUTION_ID="exec-1" \
    bash "$SD_MOCK" "$@" 2>&1)
  SD_RUN_RC=$?
  set -e
  SD_RUN_DECISION=$(cat "$SD_DECISION" 2>/dev/null || true)
}

reset_sd_inputs() {
  rm -rf "$SD_IN"
  mkdir -p "$SD_IN"
  echo '{}' > "$SD_CONFIG"
}

STORY_SECTIONS='## Context
## Approach
## Architecture
## Technical Decisions
## Caveats
## Testing Strategy
## Manual Operations
## Tasks
## Revisions'

# --- story_spec_draft: a first design writes the full spec with an empty Revisions log ---
reset_sd_inputs
run_sd story_spec_draft
[ "$SD_RUN_RC" -eq 0 ] && ok "story_spec_draft exits 0 on a first design" \
  || fail "story_spec_draft exits 0 on a first design ($SD_RUN_OUT)"
[ "$(grep '^## ' "$SD_OUT/story_spec.md" 2>/dev/null)" = "$STORY_SECTIONS" ] \
  && ok "story_spec_draft writes the nine spec sections in order" \
  || fail "story_spec_draft writes the nine spec sections in order ($(grep '^## ' "$SD_OUT/story_spec.md" 2>/dev/null))"
[ "$(tail -n 1 "$SD_OUT/story_spec.md" 2>/dev/null)" = "No revisions yet." ] \
  && ok "a first design's Revisions section reads 'No revisions yet.'" \
  || fail "a first design's Revisions section reads 'No revisions yet.'"
[ -z "$SD_RUN_DECISION" ] && ok "story_spec_draft submits no decision (its edge is unconditional)" \
  || fail "story_spec_draft submits no decision (got '$SD_RUN_DECISION')"
cp "$SD_OUT/story_spec.md" "$TESTDIR/spec_v1.md" 2>/dev/null || true

# --- story_spec_draft: a revision edits the staged spec and appends one Revisions entry ---
reset_sd_inputs
mkdir -p "$SD_IN/run_input"
cp "$TESTDIR/spec_v1.md" "$SD_IN/run_input/story_spec.md" 2>/dev/null || true
run_sd story_spec_draft
TODAY=$(date -u +%F)
[ "$SD_RUN_RC" -eq 0 ] && ok "story_spec_draft exits 0 on a revision" \
  || fail "story_spec_draft exits 0 on a revision ($SD_RUN_OUT)"
grep -qx "### v2 — $TODAY" "$SD_OUT/story_spec.md" 2>/dev/null \
  && ok "the first revision adds a v2 entry dated today" \
  || fail "the first revision adds a v2 entry dated today ($(tail -n 5 "$SD_OUT/story_spec.md" 2>/dev/null))"
grep -qx "No revisions yet." "$SD_OUT/story_spec.md" 2>/dev/null \
  && fail "the first revision replaces 'No revisions yet.'" \
  || ok "the first revision replaces 'No revisions yet.'"
V1_KEPT=$(grep -vx 'No revisions yet.' "$TESTDIR/spec_v1.md" || true)
V1_KEPT_LINES=$(printf '%s\n' "$V1_KEPT" | wc -l | tr -d ' ')
[ -n "$V1_KEPT" ] && [ "$(head -n "$V1_KEPT_LINES" "$SD_OUT/story_spec.md" 2>/dev/null)" = "$V1_KEPT" ] \
  && ok "the first revision keeps every other line of the current spec, in place" \
  || fail "the first revision keeps every other line of the current spec, in place"
[ "$(grep '^## ' "$SD_OUT/story_spec.md" 2>/dev/null)" = "$STORY_SECTIONS" ] \
  && ok "a revision keeps the nine spec sections in order" \
  || fail "a revision keeps the nine spec sections in order"
cp "$SD_OUT/story_spec.md" "$TESTDIR/spec_v2.md" 2>/dev/null || true

cp "$TESTDIR/spec_v2.md" "$SD_IN/run_input/story_spec.md" 2>/dev/null || true
run_sd story_spec_draft
[ "$(grep '^### v[0-9]' "$SD_OUT/story_spec.md" 2>/dev/null)" = "### v2 — $TODAY
### v3 — $TODAY" ] \
  && ok "a second revision appends v3 after the v2 entry" \
  || fail "a second revision appends v3 after the v2 entry ($(grep '^### v' "$SD_OUT/story_spec.md" 2>/dev/null))"

# --- story_spec_review: approves the drafter's spec unchanged ---
reset_sd_inputs
mkdir -p "$SD_IN/draft_story_spec"
cp "$TESTDIR/spec_v1.md" "$SD_IN/draft_story_spec/story_spec.md" 2>/dev/null || true
run_sd story_spec_review
[ "$SD_RUN_RC" -eq 0 ] && ok "story_spec_review exits 0" \
  || fail "story_spec_review exits 0 ($SD_RUN_OUT)"
cmp -s "$SD_OUT/story_spec.md" "$TESTDIR/spec_v1.md" \
  && ok "story_spec_review writes the drafter's spec as the reviewed copy" \
  || fail "story_spec_review writes the drafter's spec as the reviewed copy"
grep -qx "## Roadmap proposal" "$SD_OUT/story_spec_review.md" 2>/dev/null \
  && ok "story_spec_review writes review notes with a Roadmap proposal section" \
  || fail "story_spec_review writes review notes with a Roadmap proposal section"
[ "$SD_RUN_DECISION" = "approved" ] && ok "story_spec_review submits approved" \
  || fail "story_spec_review submits approved (got '$SD_RUN_DECISION')"

reset_sd_inputs
run_sd story_spec_review
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] \
  && ok "story_spec_review without a drafted spec fails before deciding" \
  || fail "story_spec_review without a drafted spec fails before deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"

# --- analyze: the Task title's marker picks the decision and the files that go with it ---
run_analyze() {
  # $1 = iteration, $2 = Task title, $3 = prompt
  reset_sd_inputs
  mkdir -p "$SD_IN/run_input"
  cp "$TESTDIR/spec_v1.md" "$SD_IN/run_input/story_spec.md" 2>/dev/null || true
  jq -n --argjson it "$1" --arg title "$2" --arg prompt "$3" \
    '{iteration: $it, prompt: $prompt, task_context: {task_id: "task-1", task_title: $title}}' > "$SD_CONFIG"
  run_sd analyze
}

assert_analyze() {
  # $1 = case name, $2 = expected decision, $3 = expected extra file ("" for none)
  [ "$SD_RUN_RC" -eq 0 ] && ok "analyze $1: exits 0" || fail "analyze $1: exits 0 ($SD_RUN_OUT)"
  [ "$SD_RUN_DECISION" = "$2" ] && ok "analyze $1: submits $2" \
    || fail "analyze $1: submits $2 (got '$SD_RUN_DECISION')"
  [ "$(head -n 1 "$SD_OUT/plan.md" 2>/dev/null)" = "Realises: Mock component, Runtime Flow, Which path does the mock take" ] \
    && ok "analyze $1: plan.md opens with the spec's Realises headings" \
    || fail "analyze $1: plan.md opens with the spec's Realises headings ($(head -n 1 "$SD_OUT/plan.md" 2>/dev/null))"
  local f
  for f in task_spec.md story_conflict.md; do
    if [ "$f" = "$3" ]; then
      [ -s "$SD_OUT/$f" ] && ok "analyze $1: writes $f" || fail "analyze $1: writes $f"
    else
      [ ! -e "$SD_OUT/$f" ] && ok "analyze $1: writes no $f" || fail "analyze $1: writes no $f"
    fi
  done
}

run_analyze 1 "Plain Task" ""
assert_analyze "with no marker" planned ""
run_analyze 1 "Task [e2e-analyze:planned]" ""
assert_analyze "with the planned marker" planned ""
run_analyze 1 "Task [e2e-analyze:needs_spec]" ""
assert_analyze "with the needs_spec marker" needs_spec task_spec.md
run_analyze 1 "Task [e2e-analyze:story_conflict]" ""
assert_analyze "with the story_conflict marker" story_conflict story_conflict.md
run_analyze 1 "Plain Task" "## Task [e2e-analyze:needs_spec]"
assert_analyze "with the marker in the prompt" needs_spec task_spec.md
run_analyze 2 "Task [e2e-analyze:story_conflict]" ""
mkdir -p "$SD_IN/await_story_revision"
printf 'The Story spec moved from v1 to v2 while this Task waited.\n' > "$SD_IN/await_story_revision/human_guidance.md"
run_sd analyze
assert_analyze "on iteration 2" planned ""

# A resume after a story conflict carries the reconciler's guidance; without it the server's
# passthrough of the Await gate's attachments regressed.
run_analyze 2 "Task [e2e-analyze:story_conflict]" ""
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] \
  && ok "analyze resumed after a story conflict without the Await gate's guidance fails before deciding" \
  || fail "analyze resumed after a story conflict without the Await gate's guidance fails before deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"
grep -q "await_story_revision/human_guidance.md" <<<"$SD_RUN_OUT" \
  && ok "analyze names the missing Await gate guidance" \
  || fail "analyze names the missing Await gate guidance ($SD_RUN_OUT)"

run_analyze 1 "Task [e2e-analyze:replan]" ""
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] \
  && ok "analyze with an unknown marker fails before deciding" \
  || fail "analyze with an unknown marker fails before deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"

run_analyze 1 "Plain Task" ""
rm -f "$SD_IN/run_input/story_spec.md"
run_sd analyze
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] \
  && ok "analyze without the story spec fails before deciding" \
  || fail "analyze without the story spec fails before deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"

# --- task_spec_review: approves the plan and Task spec unchanged ---
reset_sd_inputs
mkdir -p "$SD_IN/plan"
printf 'Realises: Mock component\n\n## Task ordering\n' > "$SD_IN/plan/plan.md"
printf '## What this adds to the Story spec\n\nA mock gap.\n' > "$SD_IN/plan/task_spec.md"
run_sd task_spec_review
[ "$SD_RUN_RC" -eq 0 ] && ok "task_spec_review exits 0" \
  || fail "task_spec_review exits 0 ($SD_RUN_OUT)"
cmp -s "$SD_OUT/plan.md" "$SD_IN/plan/plan.md" && cmp -s "$SD_OUT/task_spec.md" "$SD_IN/plan/task_spec.md" \
  && ok "task_spec_review writes the plan and Task spec it reviewed" \
  || fail "task_spec_review writes the plan and Task spec it reviewed"
[ -s "$SD_OUT/task_spec_review.md" ] && ok "task_spec_review writes review notes" \
  || fail "task_spec_review writes review notes"
[ "$SD_RUN_DECISION" = "approved" ] && ok "task_spec_review submits approved" \
  || fail "task_spec_review submits approved (got '$SD_RUN_DECISION')"
# A script node's environment has no REPORT_RESULT_URL; the decision must still reach this
# execution's own endpoint.
[ "$(cat "$SD_DECISION_URL" 2>/dev/null)" = "http://api.test/internal/runs/run-1/node-executions/exec-1/decision" ] \
  && ok "a script node's decision goes to its own execution's decision endpoint" \
  || fail "a script node's decision goes to its own execution's decision endpoint (got '$(cat "$SD_DECISION_URL" 2>/dev/null)')"

rm "$SD_IN/plan/task_spec.md"
run_sd task_spec_review
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] \
  && ok "task_spec_review without a Task spec fails before deciding" \
  || fail "task_spec_review without a Task spec fails before deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"

# --- gate_approve --artifact: Code Review's mock writes the file Final Approval requires ---
reset_sd_inputs
run_sd gate_approve --artifact review.md
[ "$SD_RUN_DECISION" = "approved" ] && [ -s "$SD_OUT/review.md" ] && [ ! -e "$SD_OUT/result.txt" ] \
  && ok "gate_approve --artifact names the file it writes" \
  || fail "gate_approve --artifact names the file it writes (decision='$SD_RUN_DECISION' $(ls "$SD_OUT" 2>/dev/null))"
run_sd gate_approve
[ -s "$SD_OUT/result.txt" ] && ok "gate_approve still writes result.txt by default" \
  || fail "gate_approve still writes result.txt by default"

# --- Story Run scenarios ---
# Run through run_sd with stubs for every CLI the scenarios call, each appending its argv to one
# call log so order is checkable. update-task-status keeps each Task's state in SR_STATE, and
# report-result refuses 'built' while a Task of rows.json is not merged there, as the server's
# Build check does. SR_REPORT_MODE=unnamed refuses naming no Task; SR_REPORT_MODE=accept accepts,
# with output naming the unmerged Task, so only the exit status shows it was accepted.
SR_ROOT="$TESTDIR/sr"
SR_BIN="$SR_ROOT/bin"
SR_LOG="$SR_ROOT/calls.log"
SR_STATE="$SR_ROOT/state"
SR_ROWS="$SR_ROOT/rows.json"
SR_GRAPH="$SR_ROOT/graph.json"
SR_PROPOSAL="$SR_ROOT/proposal.json"
SR_CLONE="$SR_ROOT/clone"
SR_SHA="0123456789abcdef0123456789abcdef01234567"
SR_BRANCH="choruskube-run-run-1"
mkdir -p "$SR_BIN" "$SR_CLONE"
for cli in list-story-tasks update-task-status get-roadmap-graph propose-roadmap register-pr git report-result; do
  cat > "$SR_BIN/$cli" <<STUB
#!/bin/bash
set -euo pipefail
echo "$cli \$*" >> "$SR_LOG"
case "$cli" in
  list-story-tasks) cat "$SR_ROWS" ;;
  get-roadmap-graph) cat "$SR_GRAPH" ;;
  propose-roadmap) cp "\$2" "$SR_PROPOSAL" ;;
  git)
    [ "\$1" != rev-parse ] || echo "$SR_SHA"
    [ "\$1" != ls-remote ] || [ -z "\${SR_REMOTE_SHA:-}" ] || printf '%s\t%s\n' "\$SR_REMOTE_SHA" "\$3"
    [ "\$1" != push ] || echo "pushed from \$PWD" >> "$SR_LOG"
    ;;
  update-task-status) mkdir -p "$SR_STATE"; echo "\$4" > "$SR_STATE/\$2"; echo '{}' ;;
  report-result)
    [ -n "\${REPORT_RESULT_URL:-}" ] || { echo "ERROR: REPORT_RESULT_URL not set" >&2; exit 1; }
    unmerged=""
    for id in \$(jq -r '.[].taskId' "$SR_ROWS"); do
      [ "\$(cat "$SR_STATE/\$id" 2>/dev/null)" = merged ] || { unmerged="\$id"; break; }
    done
    if [ "\$1" = built ] && [ -n "\$unmerged" ]; then
      case "\${SR_REPORT_MODE:-enforce}" in
        enforce) echo "ERROR: Cannot finish with 'built': Task 'T' (\$unmerged) is built, not merged" >&2; exit 1 ;;
        unnamed) echo "ERROR: Cannot finish with 'built'" >&2; exit 1 ;;
        accept) echo "Decision 'built' submitted successfully while Task \$unmerged is not merged" ;;
      esac
    fi
    printf '%s' "\$1" > "$SD_DECISION"
    ;;
esac
STUB
  chmod +x "$SR_BIN/$cli"
done

run_sr() {
  # run_sd with the story stubs first; starts from an empty call log and no Task states.
  rm -rf "$SR_LOG" "$SR_STATE" "$SR_PROPOSAL"
  SD_PATH_PREFIX="$SR_BIN:" run_sd "$@"
}

# sr_calls <cli>: that stub's calls, in order, without the CLI name.
sr_calls() { sed -n "s/^$1 //p" "$SR_LOG" 2>/dev/null || true; }

sr_config() {
  jq -n --arg clone "$SR_CLONE" --arg branch "$SR_BRANCH" \
    '{repos: [{id: "repo-id-1", name: "mock-repo", url: "https://github.com/e2e-test/mock-repo",
               local_path: $clone, working_branch: $branch}]}' > "$SD_CONFIG"
}

# --- story_plan: keeps the Story's other backlog Tasks, drops the marked ones, proposes a follow-up ---
reset_sd_inputs
sr_config
jq -n '{tasks: [
  {id: "t-a", storyId: "story-1", title: "Task A", status: "backlog"},
  {id: "t-b", storyId: "story-1", title: "Task B", status: "backlog"},
  {id: "t-c", storyId: "story-1", title: "Task C [e2e-plan:drop]", status: "backlog"},
  {id: "t-d", storyId: "story-1", title: "Task D [e2e-plan:drop]", status: "done"},
  {id: "t-e", storyId: "story-1", title: "Task E", status: "done"},
  {id: "t-f", storyId: "story-1", title: "Task F", status: "in_progress"},
  {id: "t-x", storyId: "story-2", title: "Task X", status: "backlog"}]}' > "$SR_GRAPH"
run_sr story_plan --story-id story-1 --epic-id epic-1
[ "$SD_RUN_RC" -eq 0 ] && ok "story_plan exits 0" || fail "story_plan exits 0 ($SD_RUN_OUT)"
[ "$(sr_calls get-roadmap-graph)" = "--epic-id epic-1" ] && ok "story_plan reads the Epic's roadmap graph" \
  || fail "story_plan reads the Epic's roadmap graph (got '$(sr_calls get-roadmap-graph)')"
[ "$(jq -c . "$SD_OUT/story_tasks.json" 2>/dev/null)" = '{"keep":["t-a","t-b"],"drop":[{"id":"t-c","reason":"e2e drop marker"}]}' ] \
  && ok "story_plan keeps the Story's unmarked backlog Tasks and drops the marked open ones" \
  || fail "story_plan keeps unmarked and drops marked Tasks (got $(cat "$SD_OUT/story_tasks.json" 2>/dev/null))"
[ "$(grep '^## ' "$SD_OUT/plan.md" 2>/dev/null)" = "## Approach
## Tasks
## Dropped Tasks
## Risks" ] && ok "story_plan writes plan.md with the plan's four sections in order" \
  || fail "story_plan writes plan.md with the plan's four sections ($(grep '^## ' "$SD_OUT/plan.md" 2>/dev/null))"
[ "$(jq -c . "$SR_PROPOSAL" 2>/dev/null)" = '{"epics":[{"existingId":"epic-1","stories":[{"existingId":"story-1","tasks":[{"title":"Follow-up for story-1","description":"A follow-up Task proposed by the story_plan mock-agent scenario.","key":"follow-up","repoId":"repo-id-1"}]}]}]}' ] \
  && ok "story_plan proposes one follow-up Task under the Story, in the run's first repo" \
  || fail "story_plan proposes one follow-up Task under the Story (got $(cat "$SR_PROPOSAL" 2>/dev/null))"
[ "$SD_RUN_DECISION" = "ready" ] && ok "story_plan submits ready" \
  || fail "story_plan submits ready (got '$SD_RUN_DECISION')"

echo '{}' > "$SD_CONFIG"
run_sr story_plan --story-id story-1 --epic-id epic-1
[ "$SD_RUN_RC" -eq 0 ] && [ "$(jq -c '.epics[0].stories[0].tasks[0] | has("repoId")' "$SR_PROPOSAL" 2>/dev/null)" = false ] \
  && ok "story_plan leaves repoId out when the node has no repos" \
  || fail "story_plan leaves repoId out when the node has no repos (rc=$SD_RUN_RC $(cat "$SR_PROPOSAL" 2>/dev/null))"

run_sr story_plan --epic-id epic-1
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] && [ ! -e "$SR_LOG" ] \
  && ok "story_plan without --story-id fails before reading or deciding" \
  || fail "story_plan without --story-id fails before reading or deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"

# --- story_build: every Task goes started, built, merged; the probe sees an early 'built' refused ---
reset_sd_inputs
sr_config
mkdir -p "$SD_IN/plan"
printf '## Approach\n' > "$SD_IN/plan/plan.md"
jq -n '[{taskId: "t-1", title: "One", state: "planned"}, {taskId: "t-2", title: "Two", state: "planned"}]' > "$SR_ROWS"
run_sr story_build --probe-check --expect-input plan/plan.md
[ "$SD_RUN_RC" -eq 0 ] && ok "story_build --probe-check exits 0" || fail "story_build --probe-check exits 0 ($SD_RUN_OUT)"
# Each state follows the push of the branch it names: a Task branch before built, the story
# branch before any merged.
SR_EXPECTED_MOVES="update-task-status --task-id t-1 --state started
git push --force-with-lease=refs/heads/$SR_BRANCH-task-t-1: origin $SR_SHA:refs/heads/$SR_BRANCH-task-t-1
update-task-status --task-id t-1 --state built --branch mock-repo=$SR_BRANCH-task-t-1@$SR_SHA
update-task-status --task-id t-2 --state started
git push --force-with-lease=refs/heads/$SR_BRANCH-task-t-2: origin $SR_SHA:refs/heads/$SR_BRANCH-task-t-2
update-task-status --task-id t-2 --state built --branch mock-repo=$SR_BRANCH-task-t-2@$SR_SHA
git add .story-build-marker
git commit -q -m mock-agent: story_build marker --allow-empty
git push --force-with-lease origin HEAD
update-task-status --task-id t-1 --state merged --branch mock-repo=$SR_BRANCH@$SR_SHA
report-result built
update-task-status --task-id t-2 --state merged --branch mock-repo=$SR_BRANCH@$SR_SHA
report-result built"
[ "$(grep -E '^(update-task-status|report-result|git (push|add|commit)) ' "$SR_LOG" 2>/dev/null)" = "$SR_EXPECTED_MOVES" ] \
  && ok "story_build moves every Task through started, built and merged once each branch is pushed, probing 'built' before the last merge" \
  || fail "story_build moves every Task through started, built, merged ($(grep -E '^(update-task-status|report-result|git (push|add|commit)) ' "$SR_LOG" 2>/dev/null))"
[ "$(sr_calls git | head -n 1)" = "rev-parse origin/main" ] \
  && [ "$(grep -c "^pushed from $SR_CLONE\$" "$SR_LOG")" -eq 3 ] && [ "$(grep -c '^pushed from' "$SR_LOG")" -eq 3 ] \
  && ok "story_build records origin/main's head and pushes from the repo's clone" \
  || fail "story_build records origin/main's head and pushes from the clone ($(grep -E '^(git|pushed) ' "$SR_LOG" 2>/dev/null))"
[ "$(sr_calls register-pr)" = "--repo-id repo-id-1 --pr-url https://github.com/e2e-test/mock-repo/pull/7001 --pr-number 7001 --title feat: story build (mock-repo) --repo-name mock-repo" ] \
  && ok "story_build registers PR 7001 for the run's first repo" \
  || fail "story_build registers PR 7001 for the run's first repo (got '$(sr_calls register-pr)')"
grep -qF "Cannot finish with 'built': Task 'T' (t-2) is built, not merged" "$SD_OUT/summary.md" 2>/dev/null \
  && ok "story_build's summary.md carries the refusal the probe saw" \
  || fail "story_build's summary.md carries the refusal the probe saw ($(cat "$SD_OUT/summary.md" 2>/dev/null))"
[ "$SD_RUN_DECISION" = "built" ] && ok "story_build submits built" \
  || fail "story_build submits built (got '$SD_RUN_DECISION')"

# A retried Build finds its own earlier push on the remote and leases against exactly that.
SR_REMOTE_SHA=fedcba9876543210fedcba9876543210fedcba98 run_sr story_build
[ "$SD_RUN_RC" -eq 0 ] && [ "$(sr_calls git | grep '^push --force-with-lease=refs/heads/' | head -n 1)" \
  = "push --force-with-lease=refs/heads/$SR_BRANCH-task-t-1:fedcba9876543210fedcba9876543210fedcba98 origin $SR_SHA:refs/heads/$SR_BRANCH-task-t-1" ] \
  && ok "story_build leases a Task branch's push against what the remote holds" \
  || fail "story_build leases a Task branch's push against what the remote holds (rc=$SD_RUN_RC $(sr_calls git))"

run_sr story_build
[ "$SD_RUN_RC" -eq 0 ] && [ "$(grep -c '^report-result ' "$SR_LOG")" -eq 1 ] && [ "$SD_RUN_DECISION" = "built" ] \
  && ok "story_build without --probe-check submits built once, after every merge" \
  || fail "story_build without --probe-check submits built once (rc=$SD_RUN_RC $(sr_calls report-result))"

echo '[]' > "$SR_ROWS"
run_sr story_build --probe-check
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] && [ -z "$(sr_calls update-task-status)" ] \
  && grep -q "nothing approved to build" <<<"$SD_RUN_OUT" \
  && ok "story_build with an empty Task set fails before moving or deciding" \
  || fail "story_build with an empty Task set fails before moving or deciding (rc=$SD_RUN_RC decision='$SD_RUN_DECISION')"

# --- story_build --probe-check: an early 'built' the server accepts, or refuses naming no Task, fails it ---
jq -n '[{taskId: "t-1", title: "One", state: "planned"}, {taskId: "t-2", title: "Two", state: "planned"}]' > "$SR_ROWS"
SR_REPORT_MODE=accept run_sr story_build --probe-check
[ "$SD_RUN_RC" -ne 0 ] && ! grep -q -- '--task-id t-2 --state merged' "$SR_LOG" \
  && ok "story_build --probe-check fails when 'built' is accepted before the last Task merges" \
  || fail "story_build --probe-check fails when 'built' is accepted early (rc=$SD_RUN_RC $SD_RUN_OUT)"
SR_REPORT_MODE=unnamed run_sr story_build --probe-check
[ "$SD_RUN_RC" -ne 0 ] && ! grep -q -- '--task-id t-2 --state merged' "$SR_LOG" \
  && ok "story_build --probe-check fails when the refusal does not name the unmerged Task" \
  || fail "story_build --probe-check fails when the refusal names no Task (rc=$SD_RUN_RC $SD_RUN_OUT)"

# --- story_review: approves only once every Task of the set is merged ---
reset_sd_inputs
sr_config
mkdir -p "$SD_IN/build"
printf '# Build summary\n' > "$SD_IN/build/summary.md"
jq -n '[{taskId: "t-1", title: "One", state: "merged"}, {taskId: "t-2", title: "Two", state: "built"}]' > "$SR_ROWS"
run_sr story_review --expect-input build/summary.md
[ "$SD_RUN_RC" -ne 0 ] && [ -z "$SD_RUN_DECISION" ] && grep -q "t-2" <<<"$SD_RUN_OUT" \
  && ok "story_review refuses an unmerged Task, naming it, before deciding" \
  || fail "story_review refuses an unmerged Task (rc=$SD_RUN_RC decision='$SD_RUN_DECISION': $SD_RUN_OUT)"
jq -n '[{taskId: "t-1", title: "One", state: "merged"}, {taskId: "t-2", title: "Two", state: "merged"}]' > "$SR_ROWS"
run_sr story_review --expect-input build/summary.md
[ "$SD_RUN_RC" -eq 0 ] && [ -s "$SD_OUT/review.md" ] && [ "$SD_RUN_DECISION" = "approved" ] \
  && ok "story_review writes review.md and approves a set whose every Task is merged" \
  || fail "story_review approves a fully merged set (rc=$SD_RUN_RC decision='$SD_RUN_DECISION': $SD_RUN_OUT)"

# --- session_probe: what a warm pod's node sees of an earlier node's traces ---
# Run as a real subprocess with /workspace/out, config.json, /tmp and $HOME swapped for fixture
# paths. The two probes share one fixture with no clean-up between them, so the second must see
# every trace the first left; the e2e spec asserts which of them a warm pod's clean-up removes.
SP_ROOT="$TESTDIR/sp"
SP_OUT="$SP_ROOT/out"
SP_TMP="$SP_ROOT/tmp"
SP_HOME="$SP_ROOT/home"
SP_CLONE="$SP_ROOT/clone"
SP_CONFIG="$SP_ROOT/config.json"
SP_MOCK="$TESTDIR/mock-agent_sp.sh"
SP_FIRST="first-$$"
SP_SECOND="second-$$"
mkdir -p "$SP_OUT" "$SP_TMP" "$SP_HOME" "$SP_CLONE"
printf '# fixture\n' > "$SP_CLONE/README.md"
jq -n --arg p "$SP_CLONE" '{repos: [{name: "mock-repo", url: "https://github.com/e2e-test/mock-repo", local_path: $p}]}' \
  > "$SP_CONFIG"
sed -e "s#/workspace/config.json#$SP_CONFIG#g" -e "s#/workspace/out#$SP_OUT#g" -e "s#^PROBE_TMP=/tmp\$#PROBE_TMP=$SP_TMP#" \
  "$MOCK_AGENT" > "$SP_MOCK"

run_sp() {
  # $@ = session_probe's arguments. Leaves output in SP_RUN_OUT and the exit status in SP_RUN_RC.
  set +e
  SP_RUN_OUT=$(HOME="$SP_HOME" bash "$SP_MOCK" session_probe "$@" 2>&1)
  SP_RUN_RC=$?
  set -e
}

# sp_field <key>: the last probe's value; of its process lists, only this harness's own markers.
sp_field() {
  local v w own=""
  v=$(sed -n "s/^$1=//p" "$SP_OUT/result.txt" 2> /dev/null || true)
  case "$1" in process | process_after) ;; *) printf '%s\n' "$v"; return 0 ;; esac
  for w in $v; do
    case "$w" in *-"$$") own="$own${own:+ }$w" ;; esac
  done
  printf '%s\n' "$own"
}

# argv0_pids <ERE>: the pids whose argv[0] matches, read in this shell, with no process per pid.
argv0_pids() {
  local f a0
  if [ -d "/proc/$$" ]; then
    for f in /proc/[0-9]*/cmdline; do
      IFS= read -r -d '' a0 < "$f" 2> /dev/null || continue
      [[ "$a0" =~ $1 ]] || continue
      f="${f#/proc/}"
      echo "${f%/cmdline}"
    done
  else
    ps -A -o pid=,args= | awk -v re="$1" '$2 ~ re { print $1 }'
  fi
}

# The probe's sleeps carry their marker as argv[0]; this harness must not leave them running.
sp_sleep_pids() { argv0_pids "^session-probe-sleep-[a-z]*-$$\$"; }

# Another run's probe sleep on this machine: the probe sees it, and this harness must judge only
# its own markers, which end in -$$.
bash -c 'exec -a "$0" sleep 600' "session-probe-sleep-first-other$$" < /dev/null > /dev/null 2>&1 &
FOREIGN_SLEEP=$!
disown "$FOREIGN_SLEEP" 2> /dev/null || true
for _ in $(seq 1 200); do
  [ -z "$(argv0_pids "^session-probe-sleep-first-other$$\$")" ] || break
  sleep 0.05
done
[ -n "$(argv0_pids "^session-probe-sleep-first-other$$\$")" ] && ok "another run's probe sleep runs before the first probe" \
  || fail "another run's probe sleep runs before the first probe"

SP_FIELDS="out tmp process untracked tracked ignored config cache claude_home"

run_sp "$SP_FIRST"
[ "$SP_RUN_RC" -eq 0 ] && ok "session_probe exits 0" || fail "session_probe exits 0 ($SP_RUN_OUT)"
[ "$(sp_field hostname)" = "$HOSTNAME" ] && [ "$(sp_field marker)" = "$SP_FIRST" ] \
  && ok "session_probe reports its hostname and marker" \
  || fail "session_probe reports its hostname and marker ($(cat "$SP_OUT/result.txt" 2>/dev/null))"
SP_SEEN=""
for f in $SP_FIELDS; do SP_SEEN="$SP_SEEN$(sp_field "$f")"; done
[ -z "$SP_SEEN" ] && ok "a first probe sees no earlier node's traces" \
  || fail "a first probe sees no earlier node's traces ($(cat "$SP_OUT/result.txt"))"
# The filter above is tested only if the probe really listed the other run's sleep.
case " $(sed -n 's/^process=//p' "$SP_OUT/result.txt") " in
  *" first-other$$ "*) [ -z "$(sp_field process)" ] && ok "the first probe lists another run's sleep, which the harness leaves out" \
    || fail "the harness leaves another run's sleep out ($(sp_field process))" ;;
  *) fail "the first probe lists another run's sleep ($(cat "$SP_OUT/result.txt"))" ;;
esac
grep -q '^tmp_entries=' "$SP_OUT/result.txt" && ok "session_probe lists /tmp" || fail "session_probe lists /tmp"
SP_PID1=unreadable
cat /proc/1/environ > /dev/null 2>&1 && SP_PID1=readable
[ "$(sp_field uid)" = "$(id -u)" ] && [ "$(sp_field pid1_environ)" = "$SP_PID1" ] \
  && ok "session_probe reports its uid and whether it can read PID 1's environ" \
  || fail "session_probe reports its uid and PID 1's environ ($(cat "$SP_OUT/result.txt"))"

[ -e "$SP_OUT/session-probe-$SP_FIRST" ] && [ -e "$SP_TMP/session-probe-$SP_FIRST" ] \
  && [ -e "$SP_CLONE/session-probe-untracked-$SP_FIRST" ] && [ -e "$SP_CLONE/build/session-probe-$SP_FIRST" ] \
  && [ -e "$SP_HOME/.config/session-probe/$SP_FIRST" ] && [ -e "$SP_HOME/.cache/session-probe/$SP_FIRST" ] \
  && [ "$(jq -r .sessionProbe "$SP_HOME/.claude/settings.local.json")" = "$SP_FIRST" ] \
  && grep -qx "session-probe-tracked-$SP_FIRST" "$SP_CLONE/README.md" \
  && ok "session_probe leaves a trace in every place it looks" \
  || fail "session_probe leaves a trace in every place it looks ($(find "$SP_ROOT" | sort))"
[ -n "$(sp_sleep_pids)" ] && ok "session_probe leaves a background sleep running" \
  || fail "session_probe leaves a background sleep running"
[ "$(sp_field process_after)" = "$SP_FIRST" ] && ok "session_probe sees its own sleep once it runs" \
  || fail "session_probe sees its own sleep once it runs ($(cat "$SP_OUT/result.txt"))"

run_sp "$SP_SECOND" --hold 0
SP_ALL_SEEN=1
for f in $SP_FIELDS; do
  [ "$(sp_field "$f")" = "$SP_FIRST" ] || { SP_ALL_SEEN=0; fail "a second probe sees the first's $f trace (got '$(sp_field "$f")')"; }
done
[ "$SP_RUN_RC" -eq 0 ] && [ "$SP_ALL_SEEN" = 1 ] && ok "a second probe sees every trace the first left, and only those" \
  || fail "a second probe sees every trace the first left ($SP_RUN_OUT)"
[ "$(sp_field process_after)" = "$SP_FIRST $SP_SECOND" ] && ok "a second probe sees both sleeps once its own runs" \
  || fail "a second probe sees both sleeps once its own runs (got '$(sp_field process_after)')"
for p in $(sp_sleep_pids); do kill "$p" 2> /dev/null || true; done

# --hold release: the probe stays until the release file appears, then exits 0.
SP_HELD="held-$$"
rm -f "$SP_TMP/session-probe-release"
HOME="$SP_HOME" bash "$SP_MOCK" session_probe "$SP_HELD" --hold release > /dev/null 2>&1 &
SP_HELD_PID=$!
for _ in $(seq 1 200); do
  grep -q '^process_after=' "$SP_OUT/result.txt" 2> /dev/null && [ "$(sp_field marker)" = "$SP_HELD" ] && break
  sleep 0.05
done
# Two of its one-second checks pass with no release file, so the probe is holding, not done.
sleep 2.5
kill -0 "$SP_HELD_PID" 2> /dev/null && ok "session_probe --hold release holds until released" \
  || fail "session_probe --hold release holds until released"
: > "$SP_TMP/session-probe-release"
SP_HELD_RC=124
for _ in $(seq 1 100); do
  if ! kill -0 "$SP_HELD_PID" 2> /dev/null; then
    set +e
    wait "$SP_HELD_PID"
    SP_HELD_RC=$?
    set -e
    break
  fi
  sleep 0.1
done
[ "$SP_HELD_RC" -eq 0 ] && ok "session_probe --hold release exits 0 once released" \
  || fail "session_probe --hold release exits 0 once released (rc=$SP_HELD_RC)"
kill "$SP_HELD_PID" 2> /dev/null || true
for p in $(sp_sleep_pids); do kill "$p" 2> /dev/null || true; done

run_sp "bad-hold-$$" --hold soon
[ "$SP_RUN_RC" -ne 0 ] && ok "session_probe refuses a --hold that is neither whole seconds nor release" \
  || fail "session_probe refuses a --hold that is neither whole seconds nor release"

run_sp "../escape"
[ "$SP_RUN_RC" -ne 0 ] && ok "session_probe refuses a marker that is not a plain word" \
  || fail "session_probe refuses a marker that is not a plain word"

# A loaded machine can take seconds to reach the sleep's exec. A fake setsid that stalls first makes
# that deterministic: the probe must not return before its sleep runs, or the next probe misses it.
SP_FAKEBIN="$TESTDIR/sp-fakebin"
mkdir -p "$SP_FAKEBIN"
printf '#!/bin/bash\n/bin/sleep 2\nexec "$@"\n' > "$SP_FAKEBIN/setsid"
chmod +x "$SP_FAKEBIN/setsid"
SP_SLOW="slow-$$"
PATH="$SP_FAKEBIN:$PATH" run_sp "$SP_SLOW"
[ "$SP_RUN_RC" -eq 0 ] && sp_sleep_pids | grep -q . \
  && ok "session_probe returns only once its background sleep runs, however slowly it starts" \
  || fail "session_probe returned before its sleep ran (rc=$SP_RUN_RC: $SP_RUN_OUT)"
for p in $(sp_sleep_pids); do kill "$p" 2> /dev/null || true; done

# A sleep that never starts fails the probe, naming why, instead of leaving no process trace silently.
printf '#!/bin/bash\nexit 0\n' > "$SP_FAKEBIN/nohup"
chmod +x "$SP_FAKEBIN/nohup"
PATH="$SP_FAKEBIN:$PATH" MOCK_PROBE_START_WAIT=1 run_sp "dead-$$"
[ "$SP_RUN_RC" -ne 0 ] && grep -q 'did not start' <<< "$SP_RUN_OUT" \
  && ok "session_probe fails, saying so, when its background sleep never starts" \
  || fail "session_probe with a sleep that never starts (rc=$SP_RUN_RC: $SP_RUN_OUT)"

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
