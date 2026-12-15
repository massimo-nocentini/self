#!/bin/sh
# Lane 50: Performance benchmark regression gate (richards, deltablue, loop20k).
set -eu

SNAP="$WASM_DIR/Self-core.snap"
[ -f "$SNAP" ] || { echo "Missing $SNAP" >&2; exit 1; }

OUT="$(timeout 60 "$WASM_DIR/node/Self" -p -s "$SNAP" 2>&1 <<EOF
[ | t0. t1. | '$SRCDIR/objects/tests/richards.self' _RunScript. t0: times user. benchmarks richards benchmark copy run. t1: times user. ('BENCH_RICHARDS_MS=' , (t1 - t0) printString) printLine ] value.
[ | t0. t1. | '$SRCDIR/objects/tests/deltablue.self' _RunScript. t0: times user. deltablue benchmark: 50 Iters: 20. t1: times user. ('BENCH_DELTABLUE_MS=' , (t1 - t0) printString) printLine ] value.
[ | t0. t1. s. | t0: times user. s: 0. 20000 do: [ | :i | s: s + i ]. t1: times user. ('BENCH_LOOP20K_MS=' , (t1 - t0) printString , ' SUM=' , s printString) printLine ] value.
_Verify.
_Quit.
EOF
)"

echo "$OUT" | grep -E '^BENCH_'
echo "$OUT" | grep -q 'SUM=199990000' || { echo "$OUT" >&2; exit 1; }
echo "$OUT" | grep -q 'BENCH_RICHARDS_MS=' || { echo "$OUT" >&2; exit 1; }
echo "$OUT" | grep -q 'BENCH_DELTABLUE_MS=' || { echo "$OUT" >&2; exit 1; }
