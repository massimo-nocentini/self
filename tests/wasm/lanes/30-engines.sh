#!/bin/sh
# Lane 30: Verify execution under both default V8 (TurboFan) and V8 Liftoff-only tier.
set -eu

SNAP="$WASM_DIR/Self-core.snap"
[ -f "$SNAP" ] || { echo "Missing $SNAP" >&2; exit 1; }

SCRIPT="$TEST_DIR/tier_check.self"
cat > "$SCRIPT" <<'EOF'
[ | s |
  s: 0.
  1000 do: [ | :i | s: s + i ].
  ('TIER_OK=' , s printString) printLine
] value.
_Verify.
_Quit.
EOF

run_tier() {
  label="$1"
  shift
  out="$(timeout 45 "$@" "$WASM_DIR/node/Self" -p -s "$SNAP" -f "$SCRIPT" < /dev/null 2>&1)"
  echo "$out" | grep -q 'TIER_OK=499500' || { echo "Failed tier $label: $out" >&2; rm -f "$SCRIPT"; exit 1; }
  echo "Engine tier $label: OK (499500)"
}

run_tier "default(turbofan)" env
run_tier "liftoff-only" env NODE_OPTIONS_WASM="--liftoff-only"
rm -f "$SCRIPT"
