#!/bin/sh
# Lane 10: Primitive trampoline audit and smi arithmetic / overflow / shift edge cases.
set -eu

SNAP="$WASM_DIR/Self-core.snap"
[ -f "$SNAP" ] || { echo "Missing $SNAP (run make wasm-core-snap)" >&2; exit 1; }

grep -q 'static_assert(std::is_pointer_v' "$SRCDIR/vm/src/wasm/prims/prim_trampoline_wasm.hh"

SCRIPT="$TEST_DIR/prim_audit.self"
cat > "$SCRIPT" <<'EOF'
[ | ok. maxSmi. minSmi |
  maxSmi: 536870911.
  minSmi: -536870912.
  ok: true.
  ok: ok && [(3 _IntAdd: 4) = 7].
  ok: ok && [(10 _IntSub: 17) = -7].
  ok: ok && [(-6 _IntMul: 7) = -42].
  ok: ok && [(43 _IntDiv: 5) = 8].
  ok: ok && [(43 _IntMod: 5) = 3].
  ok: ok && [(maxSmi _IntAdd: 1 IfFail: [ 'overflow' ]) = 'overflow'].
  ok: ok && [(minSmi _IntSub: 1 IfFail: [ 'overflow' ]) = 'overflow'].
  ok: ok && [(100000 _IntMul: 100000 IfFail: [ 'overflow' ]) = 'overflow'].
  ok: ok && [(1 _IntDiv: 0 IfFail: [ 'div0' ]) = 'div0'].
  ok: ok && [(1 _IntArithmeticShiftLeft: 29 IfFail: [ 'ovf' ]) = 'ovf'].
  ok: ok && [(1 _IntArithmeticShiftLeft: 28) = 268435456].
  ok: ok && [(1 _IntArithmeticShiftLeft: -1 IfFail: [ 'neg' ]) = 'neg'].
  ok: ok && [(-1 _IntArithmeticShiftLeft: 29) = minSmi].
  ok: ok && [(-1 _IntArithmeticShiftLeft: 30 IfFail: [ 'ovf' ]) = 'ovf'].
  ok: ok && [(16 _IntArithmeticShiftRight: 2) = 4].
  ok: ok && [(-16 _IntArithmeticShiftRight: 2) = -4].
  ok: ok && [(3 _IntAdd: 'bad' IfFail: [ 'type' ]) = 'type'].
  ('PRIM_AUDIT_RESULT=' , ok printString) printLine
] value.
_Verify.
_Quit.
EOF

OUT="$(timeout 30 "$WASM_DIR/node/Self" -p -s "$SNAP" -f "$SCRIPT" < /dev/null 2>&1)"
rm -f "$SCRIPT"

echo "$OUT" | grep -q 'PRIM_AUDIT_RESULT=true' || { echo "$OUT" >&2; exit 1; }
echo "PRIM_AUDIT_RESULT=true"
