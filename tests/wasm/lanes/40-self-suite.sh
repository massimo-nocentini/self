#!/bin/sh
# Lane 40: Run Self's real non-JIT test suites under the full scheduler + _Verify.
set -eu

SNAP="$WASM_DIR/Self-core.snap"
[ -f "$SNAP" ] || { echo "Missing $SNAP" >&2; exit 1; }

OUT="$(timeout 120 "$WASM_DIR/node/Self" -s "$SNAP" 2>&1 <<'EOF'
tests runSelfSuite.
tests lowLevel run.
tests number run.
tests programming run.
tests diProgramming run.
tests programmingPrims run.
tests branches runWithoutNicOrScheduler.
tests immediateTest.
tests lookupTest.
tests parentInMethodTest.
tests inheritanceTest.
tests diTest.
tests unwindProtectTest.
tests nlrInliningTest.
tests lowLevelTest.
tests resending run.
tests mirrorTest.
tests enumerationTest.
tests timeTest.
tests stackTest.
tests performTest.
tests positionTableTest.
tests divAndModTest.
tests messageTest.
tests parserTest.
_Verify.
'SELF_SUITES_COMPLETE' printLine.
_Quit.
EOF
)"

if echo "$OUT" | grep -qE 'error --|To debug in ui2|assertion failed'; then
  echo "$OUT" >&2
  exit 1
fi
echo "$OUT" | grep -q 'SELF_SUITES_COMPLETE' || { echo "$OUT" >&2; exit 1; }
echo "SELF_SUITES_COMPLETE (runSelfSuite + lowLevel + number + programming + diProgramming + branches + VM suite + _Verify)"
