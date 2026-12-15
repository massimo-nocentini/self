#!/bin/sh
# Lane 22: Memory allocation stress, scavenge/GC stability, and snapshot write/reload round-trip.
set -eu

SNAP="$WASM_DIR/Self-core.snap"
TMP_SNAP="$TEST_DIR/roundtrip.snap"
rm -f "$TMP_SNAP"

# 1. Allocate heavily, trigger scavenges & GC, add a marker slot, and write a new snapshot
SCRIPT1="$TEST_DIR/mem_write.self"
cat > "$SCRIPT1" <<EOF
[ | v. sum |
  sum: 0.
  1 to: 200 Do: [ | :i |
    v: vector copySize: 500 FillingWith: i.
    sum: sum + (v at: 499).
  ].
  _Scavenge.
  _GarbageCollect.
  lobby _AddSlots: (| wasmRoundTripMarker <- 0 |).
  lobby wasmRoundTripMarker: sum.
  ('MEM_STRESS_SUM=' , sum printString) printLine
] value.
_Verify.
memory snapshotOptions fileName: '$TMP_SNAP'.
memory snapshotOptions useCompression: false.
memory snapshotOptions saveObjectCode: false.
memory writeSnapshot.
_Quit.
EOF
OUT1="$(timeout 45 "$WASM_DIR/node/Self" -p -s "$SNAP" -f "$SCRIPT1" < /dev/null 2>&1)"
rm -f "$SCRIPT1"

echo "$OUT1" | grep -q 'MEM_STRESS_SUM=20100' || { echo "$OUT1" >&2; exit 1; }
[ -s "$TMP_SNAP" ] || { echo "Roundtrip snapshot not written: $TMP_SNAP" >&2; exit 1; }

# 2. Cold-reload the written snapshot and verify the marker survived intact + _Verify passes
SCRIPT2="$TEST_DIR/mem_read.self"
cat > "$SCRIPT2" <<'EOF'
('RELOAD_MARKER=' , wasmRoundTripMarker printString) printLine.
_Verify.
_Quit.
EOF
OUT2="$(timeout 30 "$WASM_DIR/node/Self" -p -s "$TMP_SNAP" -f "$SCRIPT2" < /dev/null 2>&1)"
rm -f "$SCRIPT2"

echo "$OUT2" | grep -q 'RELOAD_MARKER=20100' || { echo "$OUT2" >&2; exit 1; }
rm -f "$TMP_SNAP"
echo "MEMORY_AND_SNAPSHOT_ROUNDTRIP=OK"
