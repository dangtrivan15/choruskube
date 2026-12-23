#!/bin/bash
# Behavioural tests of entrypoint.sh's Step 1 input download: every input key is
# read as data and judged against the <label>/<file>-with-plain-segments rule
# before any transfer starts, and an admitted key only ever names a path inside
# the inputs folder. Drives the real fail_node_before_run helper and Step 1 block
# against a stubbed `artifact` and `send-callback`, the same way
# test-config-parsing.sh's Test 19 does.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENTRYPOINT="$SCRIPT_DIR/../entrypoint.sh"
# The table PlainFileNameTableTest also asserts against UploadService.isPlainFileName,
# so a change to either statement of the rule that the other misses fails one suite.
TABLE="$(cd "$SCRIPT_DIR/../../.." && pwd)/api-server/src/test/resources/plain-file-names.json"
if [ ! -f "$TABLE" ]; then
  echo "FAIL: shared name table not found at $TABLE"
  exit 1
fi

FRAGMENT=$(awk '/^# --- Failing a node before the agent runs/{f=1} /^# --- Agent runtime: selection/{f=0} /^# --- Step 1: Pull input artifacts/{f=1} /^# --- Step 2: Configure/{f=0} f' "$ENTRYPOINT")
grep -q 'input_key_is_plain' <<< "$FRAGMENT" || { echo "FAIL: Step 1 fragment has no name check"; exit 1; }

CALLBACK_CAPTURE="$TESTDIR/callback.json"
TRANSFER_LOG="$TESTDIR/transfers.log"

# Whether the captured callback is a name refusal whose error_message holds only
# printable ASCII (U+0020-U+007E), judged on jq's decoded code points so a control,
# DEL or non-ASCII character fails it even where a shell would drop a NUL.
is_safe_refusal_callback() {
  jq -e '.status == "failed"
    and (.error_message | startswith("input artifact name refused"))
    and (.error_message | explode | all(.[]; . >= 32 and . <= 126))' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1
}

# Writes a harness script to stdout: a stubbed `artifact` that logs every object
# key it is asked for to $TRANSFER_LOG, a stubbed `send-callback`, then the real
# fragment. $1 = config, $2 = workspace-in dir, $3 = object key the stub fails on
# ("" never fails), $4 = exit code for that failure, $5 = stub stderr on failure
# ("" = none), $6 = extra preamble lines ("" = none).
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
  printf '  printf "get:%%s\\n" "$2" >> "$TRANSFER_LOG"\n'
  printf '  if [ "$2" = %q ]; then\n' "$fail_path"
  if [ -n "$stderr_msg" ]; then
    printf '    echo %q >&2\n' "$stderr_msg"
  fi
  printf '    return %q\n' "${fail_code:-1}"
  printf '  fi\n'
  printf '  printf stub > "$3"\n'
  printf '  return 0\n'
  printf '}\n'
  if [ -n "$extra" ]; then printf '%s\n' "$extra"; fi
  printf '%s\n' "$FRAGMENT"
}

# Runs the harness under locale $1; $2..$7 as build_harness's $1..$6. Sets OUT and RC.
run_harness() {
  local locale="$1"
  shift
  rm -f "$CALLBACK_CAPTURE" "$TRANSFER_LOG"
  build_harness "$@" > "$TESTDIR/harness.sh"
  set +e
  OUT=$(LC_ALL="$locale" bash "$TESTDIR/harness.sh" 2>&1 </dev/null)
  RC=$?
  set -e
}

# Whether every file under $1 lies under $2 — nothing escaped the inputs folder.
only_inside() {
  local parent="$1" inside="$2" f
  while IFS= read -r -d '' f; do
    case "$f" in
      "$inside"/*) ;;
      *) return 1 ;;
    esac
  done < <(find "$parent" -type f -print0)
  return 0
}

# Writes a config holding one input whose key is the JSON string $1 and whose
# object key is $2, to $3.
config_with_key_json() {
  jq -n --argjson k "$1" --arg v "$2" '{input_artifacts: {($k): $v}, required_input_artifacts: []}' > "$3"
}

UTF8_LOCALE=$(locale -a 2>/dev/null | grep -iE '^(C|en_US)\.utf-?8$' | head -n1 || true)
UTF8_LOCALE=${UTF8_LOCALE:-C.UTF-8}

# Every case runs once per locale: the check pins LC_ALL=C itself, and this
# proves the caller's ambient locale cannot widen it.
run_suite() {
  local LOCALE="$1"
  local TAG="[$LOCALE]"
  local D="$TESTDIR/$(tr -cd 'A-Za-z0-9' <<< "$LOCALE")"
  mkdir -p "$D"

  # --- Unchanged behaviour for honest configs ---
  local TODAY="$D/today.json"
  cat > "$TODAY" <<'EOF'
{
  "input_artifacts": {
    "spec_review/spec_and_plan.md": "org/runs/r/e/out/spec_and_plan.md",
    "spec_review/spec_review.md": "org/runs/r/e/out/spec_review.md",
    "run_input/notes.txt": "org/runs/r/inputs/notes.txt"
  },
  "required_input_artifacts": ["spec_review/spec_and_plan.md"]
}
EOF
  run_harness "$LOCALE" "$TODAY" "$D/in_a" "" "" "" ""
  [ "$RC" -eq 0 ] && ok "$TAG honest: every input downloads" || fail "$TAG honest: every input downloads ($OUT)"
  [ -f "$D/in_a/spec_review/spec_and_plan.md" ] && [ -f "$D/in_a/spec_review/spec_review.md" ] \
    && [ -f "$D/in_a/run_input/notes.txt" ] \
    && ok "$TAG honest: each key lands in its label's folder" || fail "$TAG honest: each key lands in its label's folder"
  [ ! -f "$CALLBACK_CAPTURE" ] && ok "$TAG honest: no callback sent" || fail "$TAG honest: no callback sent"
  [ "$(wc -l < "$TRANSFER_LOG")" -eq 3 ] && grep -qxF "get:org/runs/r/inputs/notes.txt" "$TRANSFER_LOG" \
    && ok "$TAG honest: each object key is fetched once, verbatim" \
    || fail "$TAG honest: each object key is fetched once, verbatim ($(cat "$TRANSFER_LOG"))"

  run_harness "$LOCALE" "$TODAY" "$D/in_b" "org/runs/r/e/out/spec_review.md" 4 "" ""
  [ "$RC" -eq 0 ] && ok "$TAG optional absent: does not fail the node" \
    || fail "$TAG optional absent: does not fail the node ($OUT)"
  grep -q "Optional input artifact absent, skipping: spec_review/spec_review.md" <<< "$OUT" \
    && ok "$TAG optional absent: logged with its key" || fail "$TAG optional absent: logged with its key"
  [ -f "$D/in_b/spec_review/spec_and_plan.md" ] && ok "$TAG optional absent: the others still land" \
    || fail "$TAG optional absent: the others still land"

  run_harness "$LOCALE" "$TODAY" "$D/in_c" "org/runs/r/e/out/spec_and_plan.md" 4 "" ""
  [ "$RC" -ne 0 ] && ok "$TAG required absent: fails the node" || fail "$TAG required absent: fails the node"
  jq -e '.status == "failed" and .error_message == "required input artifact missing: spec_review/spec_and_plan.md (org/runs/r/e/out/spec_and_plan.md)"' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
    && ok "$TAG required absent: callback names the key and object" \
    || fail "$TAG required absent: callback names the key and object ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

  run_harness "$LOCALE" "$TODAY" "$D/in_d" "org/runs/r/e/out/spec_review.md" 1 "stub: transfer refused" ""
  [ "$RC" -ne 0 ] && ok "$TAG fetch error: fails the node" || fail "$TAG fetch error: fails the node"
  jq -e '.status == "failed" and (.error_message | startswith("input artifact could not be fetched: spec_review/spec_review.md (org/runs/r/e/out/spec_review.md)")) and (.error_message | contains("stub: transfer refused"))' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
    && ok "$TAG fetch error: callback names the key and passes the stub's stderr through" \
    || fail "$TAG fetch error: callback names the key and passes the stub's stderr through ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

  local EMPTY="$D/empty.json"
  echo '{}' > "$EMPTY"
  run_harness "$LOCALE" "$EMPTY" "$D/in_e" "" "" "" ""
  [ "$RC" -eq 0 ] && [ ! -s "$TRANSFER_LOG" ] && ok "$TAG no inputs: nothing fetched, node not failed" \
    || fail "$TAG no inputs: nothing fetched, node not failed ($OUT)"

  # --- Required membership is exact on the encoded key ---
  local REQ_A="$D/req_a.json"
  echo '{"input_artifacts": {"x/a.mdx": "obj/x-a-mdx"}, "required_input_artifacts": ["x/a.md"]}' > "$REQ_A"
  run_harness "$LOCALE" "$REQ_A" "$D/in_req_a" "obj/x-a-mdx" 4 "" ""
  [ "$RC" -eq 0 ] && ok "$TAG required: a required key does not make a longer key required" \
    || fail "$TAG required: a required key does not make a longer key required ($OUT)"
  local REQ_B="$D/req_b.json"
  jq -n '{input_artifacts: {"x/a.md": "obj/x-a-md"}, required_input_artifacts: [("x/a.md" + "\n")]}' > "$REQ_B"
  run_harness "$LOCALE" "$REQ_B" "$D/in_req_b" "obj/x-a-md" 4 "" ""
  [ "$RC" -eq 0 ] && ok "$TAG required: a trailing-newline required entry matches no key" \
    || fail "$TAG required: a trailing-newline required entry matches no key ($OUT)"

  # --- Refused key shapes: each refused before any transfer ---
  local shapes=(
    "one segment:solo"
    "three segments:a/b/c"
    "an absolute key:/a/b"
    "a parent label:../b"
    "a parent file:a/.."
    "a dot label:./b"
    "a dot file:a/."
    "an empty label:/b"
    "an empty file:a/"
    "a double slash:a//b"
    "only a slash:/"
  )
  local entry label key cfg
  for entry in "${shapes[@]}"; do
    label="${entry%%:*}"
    key="${entry#*:}"
    cfg="$D/shape.json"
    config_with_key_json "$(jq -n --arg k "$key" '$k')" "obj/x" "$cfg"
    run_harness "$LOCALE" "$cfg" "$D/shape_ws/in" "" "" "" ""
    [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
      && ok "$TAG refused shape ($label): node failed, nothing fetched, safe callback" \
      || fail "$TAG refused shape ($label): node failed, nothing fetched, safe callback ($OUT)"
  done

  # --- One refused key among honest ones: nothing is fetched at all ---
  local MIXED="$D/mixed.json"
  echo '{"input_artifacts": {"good/file.md": "obj/good", "bad/..": "obj/bad"}, "required_input_artifacts": []}' > "$MIXED"
  run_harness "$LOCALE" "$MIXED" "$D/in_mixed" "" "" "" ""
  [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && [ ! -e "$D/in_mixed/good/file.md" ] \
    && ok "$TAG mixed: one refused key downloads nothing, the honest key included" \
    || fail "$TAG mixed: one refused key downloads nothing, the honest key included ($OUT)"

  # --- Embedded newline: one key, never split into two ---
  local NL="$D/newline.json"
  jq -n '{input_artifacts: {("a/b.md" + "\n" + "c/d.md"): "obj/nl"}, required_input_artifacts: []}' > "$NL"
  run_harness "$LOCALE" "$NL" "$D/in_nl" "" "" "" ""
  [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
    && ok "$TAG newline: refused as one key, neither half fetched" \
    || fail "$TAG newline: refused as one key, neither half fetched ($OUT)"

  # --- Embedded NUL: refused, never judged as the key with the NUL dropped ---
  local NUL="$D/nul.json"
  jq -n '{input_artifacts: {("run_input/a" + "\u0000" + ".md"): "obj/nul"}, required_input_artifacts: []}' > "$NUL"
  run_harness "$LOCALE" "$NUL" "$D/in_nul" "" "" "" ""
  [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && [ ! -e "$D/in_nul/run_input/a.md" ] && is_safe_refusal_callback \
    && ok "$TAG NUL: refused, nothing lands at the NUL-dropped path" \
    || fail "$TAG NUL: refused, nothing lands at the NUL-dropped path ($OUT)"

  # --- Containment: a traversal key creates nothing outside the inputs folder ---
  local PARENT="$D/contain"
  mkdir -p "$PARENT"
  local CONTAIN="$D/contain.json"
  echo '{"input_artifacts": {"../escaped/file": "obj/esc", "run_input/../../escaped": "obj/esc2"}, "required_input_artifacts": []}' > "$CONTAIN"
  local BEFORE AFTER
  BEFORE=$(find "$PARENT" | sort)
  run_harness "$LOCALE" "$CONTAIN" "$PARENT/in" "" "" "" ""
  AFTER=$(find "$PARENT" | sort)
  [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] \
    && [ "$AFTER" = "$(printf '%s\n%s' "$PARENT" "$PARENT/in" | sort)" ] \
    && ok "$TAG containment: a traversal key is refused and nothing appears outside the inputs folder" \
    || fail "$TAG containment: a traversal key is refused and nothing appears outside the inputs folder (before=[$BEFORE] after=[$AFTER])"

  # --- Lookup syntax in a key: inert data, never run ---
  local SENTINEL="sentinel-value-$RANDOM$RANDOM"
  local LOOKUP="$D/lookup.json"
  local LOOKUP_KEY='x" // env.CK_INPUT_SENTINEL // "y'
  jq -n --arg k "$LOOKUP_KEY" '{input_artifacts: {($k): "obj/x", "good/f.md": "obj/good"}, required_input_artifacts: []}' > "$LOOKUP"
  run_harness "$LOCALE" "$LOOKUP" "$D/in_lookup" "" "" "" "export CK_INPUT_SENTINEL=$SENTINEL"
  [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
    && ok "$TAG lookup syntax: a key shaped like a lookup is refused before any fetch" \
    || fail "$TAG lookup syntax: a key shaped like a lookup is refused before any fetch ($OUT)"
  [[ "$OUT" != *"$SENTINEL"* ]] && [[ "$(cat "$CALLBACK_CAPTURE" 2>/dev/null)" != *"$SENTINEL"* ]] \
    && ok "$TAG lookup syntax: the value it targets reaches neither the output nor the callback" \
    || fail "$TAG lookup syntax: the value it targets reaches neither the output nor the callback"

  # An object key is passed to `artifact` verbatim, whatever it looks like.
  local ODD_VALUE='x" // env.CK_INPUT_SENTINEL // "$(echo y)`z`'
  local VALUE_CFG="$D/value.json"
  jq -n --arg v "$ODD_VALUE" '{input_artifacts: {"good/f.md": $v}, required_input_artifacts: []}' > "$VALUE_CFG"
  run_harness "$LOCALE" "$VALUE_CFG" "$D/in_value" "" "" "" "export CK_INPUT_SENTINEL=$SENTINEL"
  [ "$RC" -eq 0 ] && grep -qxF "get:$ODD_VALUE" "$TRANSFER_LOG" && [[ "$(cat "$TRANSFER_LOG")" != *"$SENTINEL"* ]] \
    && ok "$TAG object key: passed to artifact verbatim, never evaluated" \
    || fail "$TAG object key: passed to artifact verbatim, never evaluated ($(cat "$TRANSFER_LOG" 2>/dev/null))"

  # --- Shared table: the entrypoint judges every example as the server does ---
  local row_label name_json is_plain n=0
  while IFS=$'\t' read -r is_plain name_json row_label; do
    n=$((n+1))
    local file_cfg="$D/row_file.json" label_cfg="$D/row_label.json"
    config_with_key_json "$(jq -n --argjson n "$name_json" '"run_input/" + $n')" "obj/a" "$file_cfg"
    config_with_key_json "$(jq -n --argjson n "$name_json" '$n + "/f.md"')" "obj/b" "$label_cfg"
    if [ "$is_plain" = "true" ]; then
      local name
      name=$(jq -r . <<< "$name_json")
      rm -rf "$D/row_ws"
      mkdir -p "$D/row_ws"
      run_harness "$LOCALE" "$file_cfg" "$D/row_ws/in" "" "" "" ""
      [ "$RC" -eq 0 ] && [ -f "$D/row_ws/in/run_input/$name" ] && only_inside "$D/row_ws" "$D/row_ws/in" \
        && ok "$TAG table: plain ($row_label) as the file downloads inside the inputs folder" \
        || fail "$TAG table: plain ($row_label) as the file downloads inside the inputs folder ($OUT)"
      run_harness "$LOCALE" "$label_cfg" "$D/row_ws/in" "" "" "" ""
      [ "$RC" -eq 0 ] && [ -f "$D/row_ws/in/$name/f.md" ] && only_inside "$D/row_ws" "$D/row_ws/in" \
        && ok "$TAG table: plain ($row_label) as the label downloads inside the inputs folder" \
        || fail "$TAG table: plain ($row_label) as the label downloads inside the inputs folder ($OUT)"
    else
      run_harness "$LOCALE" "$file_cfg" "$D/row_ws/in" "" "" "" ""
      [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
        && ok "$TAG table: not plain ($row_label) as the file is refused" \
        || fail "$TAG table: not plain ($row_label) as the file is refused ($OUT)"
      run_harness "$LOCALE" "$label_cfg" "$D/row_ws/in" "" "" "" ""
      [ "$RC" -ne 0 ] && [ ! -s "$TRANSFER_LOG" ] && is_safe_refusal_callback \
        && ok "$TAG table: not plain ($row_label) as the label is refused" \
        || fail "$TAG table: not plain ($row_label) as the label is refused ($OUT)"
    fi
  done < <(jq -r '.names[] | [(.plain | tostring), (.name | @json), .label] | join("\t")' "$TABLE")
  [ "$n" -eq "$(jq '.names | length' "$TABLE")" ] && ok "$TAG table: every row was asserted" \
    || fail "$TAG table: every row was asserted ($n rows read)"
}

run_suite "C"
run_suite "$UTF8_LOCALE"

echo
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
