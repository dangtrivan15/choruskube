#!/bin/bash
# Behavioural tests of entrypoint.sh's Step 1 input-download fragment: every
# input name must be judged, as data, against the <label>/<file>-with-plain-
# segments rule before any transfer starts, under a stubbed `artifact` and
# `send-callback`. Mirrors test-config-parsing.sh's Test 19 harness, but adds
# the refusal coverage for a name that is not plain.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENTRYPOINT="$SCRIPT_DIR/../entrypoint.sh"
# Shared with PlainFileNameTableTest (api-server/src/test/resources), read from the
# classpath there and by repo-relative path here, so a change to either statement
# of the rule that the other misses fails one of the two suites.
FIXTURE="$(cd "$SCRIPT_DIR/../../.." && pwd)/api-server/src/test/resources/plain-file-names.json"
if [ ! -f "$FIXTURE" ]; then
  echo "FAIL: shared fixture not found at $FIXTURE"
  exit 1
fi

STEP1_FRAGMENT=$(awk '/^# --- Step 1: Pull input artifacts/{f=1} /^# --- Step 2: Configure/{f=0} f' "$ENTRYPOINT")

CALLBACK_CAPTURE="$TESTDIR/callback.json"
TRANSFER_LOG="$TESTDIR/transfers.log"

# Whether the captured callback is a name refusal whose error_message holds only
# printable ASCII (U+0020-U+007E): judged on jq's decoded code points, so a C0,
# DEL, C1 or non-ASCII character fails it even where a shell would drop a NUL.
is_safe_refusal_callback() {
  jq -e '.status == "failed"
    and (.error_message | startswith("input artifact name refused"))
    and (.error_message | explode | all(.[]; . >= 32 and . <= 126))' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1
}

# Builds a harness script to stdout: a stubbed `artifact` (logs every object
# key it is asked to fetch, to $TRANSFER_LOG, before deciding success/failure)
# and `send-callback`, then the real Step 1 fragment.
# $1=config file, $2=workspace-in dir, $3=object key the stub fails on
# ("" never fails), $4=exit code for that failure, $5=stub stderr on failure
# ("" = none), $6=extra preamble lines appended verbatim ("" = none).
build_harness() {
  local config="$1" ws_in="$2" fail_path="$3" fail_code="$4" stderr_msg="$5" extra="$6"
  echo 'set -euo pipefail'
  printf 'CONFIG_FILE=%q\n' "$config"
  printf 'WORKSPACE_IN=%q\n' "$ws_in"
  echo 'RUN_LOG_PATH=""'
  echo 'NODE_EXECUTION_ID=exec-1'
  echo 'RUN_ID=run-1'
  printf 'CALLBACK_CAPTURE=%q\n' "$CALLBACK_CAPTURE"
  printf 'TRANSFER_LOG=%q\n' "$TRANSFER_LOG"
  echo 'send-callback() { printf %s "$1" > "$CALLBACK_CAPTURE"; }'
  printf 'artifact() {\n'
  printf '  echo "get:$2" >> "$TRANSFER_LOG"\n'
  printf '  if [ "$2" = %q ]; then\n' "$fail_path"
  if [ -n "$stderr_msg" ]; then
    printf '    echo %q >&2\n' "$stderr_msg"
  fi
  printf '    return %q\n' "$fail_code"
  printf '  fi\n'
  printf '  printf stub > "$3"\n'
  printf '  return 0\n'
  printf '}\n'
  [ -n "$extra" ] && printf '%s\n' "$extra"
  printf '%s\n' "$STEP1_FRAGMENT"
}

# Runs the harness under locale $1. $2..$7 as build_harness's $1..$6, $8 =
# script path to write. Sets STEP1_OUT and STEP1_RC.
run_harness() {
  local locale="$1" config="$2" ws_in="$3" fail_path="$4" fail_code="$5" stderr_msg="$6" extra="$7" script="$8"
  rm -f "$CALLBACK_CAPTURE" "$TRANSFER_LOG"
  build_harness "$config" "$ws_in" "$fail_path" "$fail_code" "$stderr_msg" "$extra" > "$script"
  set +e
  STEP1_OUT=$(LC_ALL="$locale" bash "$script" 2>&1)
  STEP1_RC=$?
  set -e
}

# Every case below runs once per locale: the entrypoint's own check forces
# LC_ALL=C internally, and this proves that holds regardless of the caller's
# ambient locale.
run_suite() {
  local LOCALE="$1"
  local TAG="[$LOCALE]"
  local L
  L=$(echo "$LOCALE" | tr -cd 'A-Za-z0-9')
  local D="$TESTDIR/$L"
  mkdir -p "$D"

  # --- Today's configs: unchanged behaviour (nested keys, absent, required, failed) ---
  local TODAY_CONFIG="$D/today_config.json"
  cat > "$TODAY_CONFIG" <<EOF
{
  "input_artifacts": {
    "spec_review/spec_and_plan.md": "org/runs/r/e/out/spec_and_plan.md",
    "spec_review/spec_review.md": "org/runs/r/e/out/spec_review.md"
  },
  "required_input_artifacts": ["spec_review/spec_and_plan.md"]
}
EOF

  run_harness "$LOCALE" "$TODAY_CONFIG" "$D/in_today_a" "org/runs/r/e/out/spec_review.md" 4 "" "" "$D/s_today_a.sh"
  [ "$STEP1_RC" -eq 0 ] && ok "$TAG today: absent optional input does not fail the node" \
    || fail "$TAG today: absent optional input does not fail the node ($STEP1_OUT)"
  [ -f "$D/in_today_a/spec_review/spec_and_plan.md" ] && ok "$TAG today: nested key creates its label folder" \
    || fail "$TAG today: nested key creates its label folder"
  grep -q "Optional input artifact absent" <<< "$STEP1_OUT" \
    && ok "$TAG today: absent optional input is logged" || fail "$TAG today: absent optional input is logged"

  run_harness "$LOCALE" "$TODAY_CONFIG" "$D/in_today_b" "org/runs/r/e/out/spec_and_plan.md" 4 "" "" "$D/s_today_b.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG today: absent required input fails the node" \
    || fail "$TAG today: absent required input fails the node"
  grep -q "required input artifact missing: spec_review/spec_and_plan.md" <<< "$STEP1_OUT" \
    && ok "$TAG today: missing-required error names the key" || fail "$TAG today: missing-required error names the key"
  jq -e '.status == "failed"' "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
    && ok "$TAG today: callback reports status failed" || fail "$TAG today: callback reports status failed"

  run_harness "$LOCALE" "$TODAY_CONFIG" "$D/in_today_c" "org/runs/r/e/out/spec_review.md" 1 "stub: transfer refused" "" \
    "$D/s_today_c.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG today: a failed (not absent) transfer fails the node" \
    || fail "$TAG today: a failed (not absent) transfer fails the node"
  jq -e '.status == "failed" and (.error_message | contains("spec_review/spec_review.md")) and (.error_message | contains("stub: transfer refused"))' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
    && ok "$TAG today: callback names the key and carries the stub's stderr" \
    || fail "$TAG today: callback names the key and carries the stub's stderr ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

  # --- Newline: one key, never split into two lookups ---
  local NEWLINE_CONFIG="$D/newline_config.json"
  jq -n '{input_artifacts: {("a/b.md" + "\n" + "c/d.md"): "obj/mixed"}, required_input_artifacts: []}' \
    > "$NEWLINE_CONFIG"
  run_harness "$LOCALE" "$NEWLINE_CONFIG" "$D/in_newline" "" "" "" "" "$D/s_newline.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG newline: an embedded-newline key is refused" \
    || fail "$TAG newline: an embedded-newline key is refused ($STEP1_OUT)"
  [ ! -s "$TRANSFER_LOG" ] && ok "$TAG newline: no transfer is attempted for either half" \
    || fail "$TAG newline: no transfer is attempted for either half ($(cat "$TRANSFER_LOG"))"

  # --- NUL: refused, never judged or downloaded as the shorter dropped key ---
  local NUL_CONFIG="$D/nul_config.json"
  jq -n '{input_artifacts: {("run_input/a" + "\u0000" + ".md"): "obj/nul"}, required_input_artifacts: []}' \
    > "$NUL_CONFIG"
  run_harness "$LOCALE" "$NUL_CONFIG" "$D/in_nul" "" "" "" "" "$D/s_nul.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG NUL: an embedded-NUL key is refused" \
    || fail "$TAG NUL: an embedded-NUL key is refused ($STEP1_OUT)"
  [ ! -s "$TRANSFER_LOG" ] && ok "$TAG NUL: no transfer is attempted" \
    || fail "$TAG NUL: no transfer is attempted ($(cat "$TRANSFER_LOG"))"
  [ ! -f "$D/in_nul/run_input/a.md" ] && ok "$TAG NUL: no file lands at the NUL-dropped path" \
    || fail "$TAG NUL: no file lands at the NUL-dropped path"

  # --- Exact required membership ---
  local REQ_A_CONFIG="$D/req_a_config.json"
  cat > "$REQ_A_CONFIG" <<'EOF'
{"input_artifacts": {"x/a.mdx": "obj/x-a-mdx"}, "required_input_artifacts": ["x/a.md"]}
EOF
  run_harness "$LOCALE" "$REQ_A_CONFIG" "$D/in_req_a" "obj/x-a-mdx" 4 "" "" "$D/s_req_a.sh"
  [ "$STEP1_RC" -eq 0 ] && ok "$TAG required: a required entry does not make its own prefix required" \
    || fail "$TAG required: a required entry does not make its own prefix required ($STEP1_OUT)"
  grep -q "Optional input artifact absent" <<< "$STEP1_OUT" \
    && ok "$TAG required: the near-miss key is treated as optional" \
    || fail "$TAG required: the near-miss key is treated as optional"

  local REQ_B_CONFIG="$D/req_b_config.json"
  jq -n '{input_artifacts: {"x/a.md": "obj/x-a-md"}, required_input_artifacts: [("x/a.md" + "\n")]}' \
    > "$REQ_B_CONFIG"
  run_harness "$LOCALE" "$REQ_B_CONFIG" "$D/in_req_b" "obj/x-a-md" 4 "" "" "$D/s_req_b.sh"
  [ "$STEP1_RC" -eq 0 ] && ok "$TAG required: a trailing-newline required entry does not match" \
    || fail "$TAG required: a trailing-newline required entry does not match ($STEP1_OUT)"
  grep -q "Optional input artifact absent" <<< "$STEP1_OUT" \
    && ok "$TAG required: the near-miss key (trailing newline) is treated as optional" \
    || fail "$TAG required: the near-miss key (trailing newline) is treated as optional"

  # --- Refused shapes: each refused before any transfer, with a failed callback ---
  local shapes=(
    "a parent segment:good/.."
    "a dot segment:good/."
    "an absolute key:/good/file"
    "a single-segment key:solo"
    "a key of three segments:a/b/c"
    "an empty segment (double slash):a//b"
    "an empty segment (leading slash):/a"
    "an empty segment (trailing slash):a/"
    "a non-plain segment (space):a/b c"
    "a non-plain segment (quote):a/b\"c"
  )
  local entry label key shape_cfg
  for entry in "${shapes[@]}"; do
    label="${entry%%:*}"
    key="${entry#*:}"
    shape_cfg="$D/shape_cfg.json"
    jq -n --arg k "$key" '{input_artifacts: {($k): "obj/x"}, required_input_artifacts: []}' > "$shape_cfg"
    run_harness "$LOCALE" "$shape_cfg" "$D/shape_ws" "" "" "" "" "$D/s_shape.sh"
    [ "$STEP1_RC" -ne 0 ] && ok "$TAG refused shape ($label): fails the node" \
      || fail "$TAG refused shape ($label): fails the node ($STEP1_OUT)"
    [ ! -s "$TRANSFER_LOG" ] && ok "$TAG refused shape ($label): no transfer is attempted" \
      || fail "$TAG refused shape ($label): no transfer is attempted"
    is_safe_refusal_callback \
      && ok "$TAG refused shape ($label): callback reports the refusal" \
      || fail "$TAG refused shape ($label): callback reports the refusal ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"
  done

  # --- Refused key among valid ones: no transfer happens at all ---
  local MIXED_CONFIG="$D/mixed_config.json"
  cat > "$MIXED_CONFIG" <<'EOF'
{"input_artifacts": {"good/file.md": "obj/good", "bad/..": "obj/bad"}, "required_input_artifacts": []}
EOF
  run_harness "$LOCALE" "$MIXED_CONFIG" "$D/in_mixed" "" "" "" "" "$D/s_mixed.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG mixed: one refused key fails the whole config" \
    || fail "$TAG mixed: one refused key fails the whole config"
  [ ! -s "$TRANSFER_LOG" ] && ok "$TAG mixed: no transfer happens for any key, honest ones included" \
    || fail "$TAG mixed: no transfer happens for any key, honest ones included ($(cat "$TRANSFER_LOG"))"
  [ ! -f "$D/in_mixed/good/file.md" ] && ok "$TAG mixed: the honest key is not downloaded either" \
    || fail "$TAG mixed: the honest key is not downloaded either"

  # --- Containment: nothing is created outside the inputs folder after a refusal ---
  local CONTAIN_PARENT="$D/contain_parent"
  mkdir -p "$CONTAIN_PARENT"
  local CONTAIN_WS="$CONTAIN_PARENT/in"
  local CONTAIN_CONFIG="$D/contain_config.json"
  jq -n '{input_artifacts: {"../evil/file": "obj/evil"}, required_input_artifacts: []}' > "$CONTAIN_CONFIG"
  local BEFORE AFTER EXPECTED
  BEFORE=$(find "$CONTAIN_PARENT" | sort)
  run_harness "$LOCALE" "$CONTAIN_CONFIG" "$CONTAIN_WS" "" "" "" "" "$D/s_contain.sh"
  AFTER=$(find "$CONTAIN_PARENT" | sort)
  EXPECTED=$(printf '%s\n%s' "$CONTAIN_PARENT" "$CONTAIN_WS" | sort)
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG containment: the parent-segment key is refused" \
    || fail "$TAG containment: the parent-segment key is refused"
  [ "$AFTER" = "$EXPECTED" ] && ok "$TAG containment: nothing appears outside the inputs folder" \
    || fail "$TAG containment: nothing appears outside the inputs folder (before=[$BEFORE] after=[$AFTER])"

  # --- Callback text: no control or non-ASCII byte in a refusal's error_message ---
  local CTRL_CONFIG="$D/ctrl_config.json"
  jq -n '{input_artifacts: {("bad/" + "café" + ".md"): "obj/ctrl"}, required_input_artifacts: []}' \
    > "$CTRL_CONFIG"
  run_harness "$LOCALE" "$CTRL_CONFIG" "$D/in_ctrl" "" "" "" "" "$D/s_ctrl.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG callback text: a non-ASCII key is refused" \
    || fail "$TAG callback text: a non-ASCII key is refused"
  is_safe_refusal_callback \
    && ok "$TAG callback text: error_message carries no control or non-ASCII character" \
    || fail "$TAG callback text: error_message carries no control or non-ASCII character"

  # --- Lookup syntax: refused, and the sentinel it targets never leaks ---
  local SENTINEL_VALUE="do-not-leak-$L"
  local LOOKUP_KEY='foo" // env.CK_INPUT_SENTINEL // "bar'
  local LOOKUP_CONFIG="$D/lookup_config.json"
  jq -n --arg k "$LOOKUP_KEY" '{input_artifacts: {($k): "obj/x"}, required_input_artifacts: []}' > "$LOOKUP_CONFIG"
  run_harness "$LOCALE" "$LOOKUP_CONFIG" "$D/in_lookup" "" "" "" "export CK_INPUT_SENTINEL=$SENTINEL_VALUE" \
    "$D/s_lookup.sh"
  [ "$STEP1_RC" -ne 0 ] && ok "$TAG lookup syntax: a key shaped like a jq lookup is refused" \
    || fail "$TAG lookup syntax: a key shaped like a jq lookup is refused ($STEP1_OUT)"
  local CALLBACK_TEXT
  CALLBACK_TEXT=$(cat "$CALLBACK_CAPTURE" 2>/dev/null || true)
  [[ "$STEP1_OUT" != *"$SENTINEL_VALUE"* ]] && ok "$TAG lookup syntax: the sentinel never reaches stdout/stderr" \
    || fail "$TAG lookup syntax: the sentinel never reaches stdout/stderr"
  [[ "$CALLBACK_TEXT" != *"$SENTINEL_VALUE"* ]] && ok "$TAG lookup syntax: the sentinel never reaches the callback" \
    || fail "$TAG lookup syntax: the sentinel never reaches the callback"

  # --- Shared table: the server's rule and the entrypoint's agree on every example ---
  local name_json name plain_cfg_a plain_cfg_b
  while IFS= read -r name; do
    [ -z "$name" ] && continue
    plain_cfg_a="$D/plain_a.json"
    jq -n --arg n "$name" '{input_artifacts: {("run_input/" + $n): "obj/a"}, required_input_artifacts: []}' \
      > "$plain_cfg_a"
    run_harness "$LOCALE" "$plain_cfg_a" "$D/in_plain_a" "" "" "" "" "$D/s_plain_a.sh"
    [ "$STEP1_RC" -eq 0 ] && [ -f "$D/in_plain_a/run_input/$name" ] \
      && ok "$TAG shared table: plain '$name' as the file segment downloads" \
      || fail "$TAG shared table: plain '$name' as the file segment downloads ($STEP1_OUT)"

    plain_cfg_b="$D/plain_b.json"
    jq -n --arg n "$name" '{input_artifacts: {($n + "/f.md"): "obj/b"}, required_input_artifacts: []}' \
      > "$plain_cfg_b"
    run_harness "$LOCALE" "$plain_cfg_b" "$D/in_plain_b" "" "" "" "" "$D/s_plain_b.sh"
    [ "$STEP1_RC" -eq 0 ] && [ -f "$D/in_plain_b/$name/f.md" ] \
      && ok "$TAG shared table: plain '$name' as the label segment downloads" \
      || fail "$TAG shared table: plain '$name' as the label segment downloads ($STEP1_OUT)"
  done < <(jq -r '.plain[]' "$FIXTURE")

  local i=0
  while IFS= read -r name_json; do
    [ -z "$name_json" ] && continue
    i=$((i+1))
    local notplain_cfg_a="$D/notplain_a.json"
    jq -n --argjson n "$name_json" '{input_artifacts: {("run_input/" + $n): "obj/a"}, required_input_artifacts: []}' \
      > "$notplain_cfg_a"
    run_harness "$LOCALE" "$notplain_cfg_a" "$D/in_notplain_a" "" "" "" "" "$D/s_notplain_a.sh"
    [ "$STEP1_RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
      && ok "$TAG shared table: notPlain[$i] as the file segment is refused" \
      || fail "$TAG shared table: notPlain[$i] as the file segment is refused ($STEP1_OUT)"

    local notplain_cfg_b="$D/notplain_b.json"
    jq -n --argjson n "$name_json" '{input_artifacts: {($n + "/f.md"): "obj/b"}, required_input_artifacts: []}' \
      > "$notplain_cfg_b"
    run_harness "$LOCALE" "$notplain_cfg_b" "$D/in_notplain_b" "" "" "" "" "$D/s_notplain_b.sh"
    [ "$STEP1_RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
      && ok "$TAG shared table: notPlain[$i] as the label segment is refused" \
      || fail "$TAG shared table: notPlain[$i] as the label segment is refused ($STEP1_OUT)"
  done < <(jq -c '.notPlain[]' "$FIXTURE")
}

run_suite "C"
run_suite "C.UTF-8"

echo
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
