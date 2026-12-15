#!/bin/sh
# Lane 05: Build hygiene, compiler/linker invariants, and staged web/ manifest integrity.
set -eu

# 1. Verify required build outputs exist
for f in \
  "$WASM_DIR/node/Self" \
  "$WASM_DIR/node/Self.js" \
  "$WASM_DIR/node/Self.wasm" \
  "$WASM_DIR/web/SelfWeb.js" \
  "$WASM_DIR/web/SelfWeb.wasm" \
  "$WASM_DIR/web/index.html" \
  "$WASM_DIR/web/world.html" \
  "$WASM_DIR/web/manifest.json" \
  "$WASM_DIR/web/.nojekyll"
do
  if [ ! -f "$f" ]; then
    echo "Missing staged file: $f" >&2
    exit 1
  fi
done

# 2. Enforce hygiene in vm/cmake/emscripten.cmake
CMAKE_FILE="$SRCDIR/vm/cmake/emscripten.cmake"
grep -q -- '-sSUPPORT_LONGJMP=0' "$CMAKE_FILE"
grep -q -- '-Wl,--fatal-warnings' "$CMAKE_FILE"
grep -q -- '-fwrapv' "$CMAKE_FILE"
if grep -qiE 'EMULATE_FUNCTION_POINTER_CASTS|ASYNCIFY|USE_PTHREADS' "$CMAKE_FILE"; then
  echo "Forbidden Emscripten flag found in $CMAKE_FILE" >&2
  exit 1
fi

# 3. Verify SelfWeb.js has zero SharedArrayBuffer / pthread requirements
if grep -q 'SharedArrayBuffer' "$WASM_DIR/web/SelfWeb.js"; then
  echo "Unexpected SharedArrayBuffer reference in SelfWeb.js" >&2
  exit 1
fi

# 4. Validate manifest.json sizes & SHA-256 hashes against files on disk
"$NODE" --input-type=module -e '
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const webDir = join(process.env.WASM_DIR, "web");
const manifest = JSON.parse(readFileSync(join(webDir, "manifest.json"), "utf8"));
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

for (const key of ["js", "wasm"]) {
  const entry = manifest.vm[key];
  const file = join(webDir, entry.url.replace(/^\.\//, ""));
  const buf = readFileSync(file);
  if (buf.length !== entry.size) throw new Error(`VM ${key} size mismatch`);
  if (sha256(buf) !== entry.sha256) throw new Error(`VM ${key} sha256 mismatch`);
}

if (!Array.isArray(manifest.snapshots) || manifest.snapshots.length === 0) {
  throw new Error("manifest.json has no snapshots");
}

for (const snap of manifest.snapshots) {
  const gzBuf = readFileSync(join(webDir, snap.path));
  if (gzBuf.length !== snap.gzSize) throw new Error(`${snap.id} gzSize mismatch`);
  if (snap.gzSha256 && sha256(gzBuf) !== snap.gzSha256) throw new Error(`${snap.id} gzSha256 mismatch`);
  const rawBuf = gunzipSync(gzBuf);
  if (rawBuf.length !== snap.size) throw new Error(`${snap.id} raw size mismatch`);
  if (sha256(rawBuf) !== snap.sha256) throw new Error(`${snap.id} raw sha256 mismatch`);
  console.log(`Manifest OK: ${snap.id} (${snap.gzSize} gz -> ${snap.size} raw, sha256=${snap.sha256.slice(0, 12)})`);
}

const expectedGz = new Set(manifest.snapshots.map((s) => s.path.replace(/^snapshots\//, "")));
for (const file of readdirSync(join(webDir, "snapshots"))) {
  if (file.endsWith(".snap.gz") && !expectedGz.has(file)) {
    throw new Error(`Stale unindexed snapshot in web/snapshots/: ${file}`);
  }
}
'
