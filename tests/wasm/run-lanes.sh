#!/bin/sh
# run-lanes.sh - Run numbered Self WebAssembly verification lanes.
# Usage: sh tests/wasm/run-lanes.sh [pattern...]
set -eu

SRCDIR="${SRCDIR:-$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)}"
WASM_DIR="${WASM_DIR:-$SRCDIR/build-wasm}"
TEST_DIR="${TEST_DIR:-$WASM_DIR/tests-run}"
NODE="${NODE:-node}"

export SRCDIR WASM_DIR TEST_DIR NODE

mkdir -p "$TEST_DIR"

LANES_DIR="$SRCDIR/tests/wasm/lanes"
PASS=0
FAIL=0
SKIP=0

for lane in "$LANES_DIR"/*.sh; do
  name="$(basename "$lane")"
  if [ "$#" -gt 0 ]; then
    matched=0
    for pat in "$@"; do
      case "$name" in
        *"$pat"*) matched=1 ;;
      esac
    done
    [ "$matched" -eq 1 ] || continue
  fi

  printf '\n=== [LANE] %s ===\n' "$name"
  t0="$(date +%s)"
  set +e
  sh "$lane"
  rc=$?
  set -e
  t1="$(date +%s)"
  dt=$((t1 - t0))

  if [ "$rc" -eq 0 ]; then
    printf '=== [PASS] %s (%ss) ===\n' "$name" "$dt"
    PASS=$((PASS + 1))
  elif [ "$rc" -eq 77 ]; then
    printf '=== [SKIP] %s (%ss) ===\n' "$name" "$dt"
    SKIP=$((SKIP + 1))
  else
    printf '=== [FAIL] %s (rc=%s, %ss) ===\n' "$name" "$rc" "$dt" >&2
    FAIL=$((FAIL + 1))
  fi
done

printf '\nSummary: %d passed, %d skipped, %d failed\n' "$PASS" "$SKIP" "$FAIL"
[ "$FAIL" -eq 0 ]
