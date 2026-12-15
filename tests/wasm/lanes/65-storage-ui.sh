#!/bin/sh
# Lane 65: Unit-test v2 multi-slot storage helpers, legacy migration, and staged @BUILD@ hygiene
set -eu

"$NODE" --input-type=module -e '
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canOpenInPage,
  DB_NAME,
  DB_VERSION,
  formatAutoSlotName,
  isValidSlotId,
  legacyToSlot,
  newSlotId,
  openStore,
  sanitizeDownloadFilename,
  sortSlots,
} from "./packaging/emscripten/web/vm-storage.js";

// 1. Database compatibility & graceful Node fallback
assert.equal(DB_VERSION, 2);
assert.ok(DB_NAME.startsWith("self-wasm-storage:"));
assert.equal(await openStore(), null, "openStore should return null when indexedDB is absent");

// 2. Slot ID generation and validation
const id1 = newSlotId(1700000000000);
const id2 = newSlotId(1700000000000);
assert.ok(isValidSlotId(id1), "generated id1 valid");
assert.ok(isValidSlotId(id2), "generated id2 valid");
assert.notEqual(id1, id2, "consecutive slot ids unique");
assert.equal(isValidSlotId(""), false);
assert.equal(isValidSlotId("../etc"), false);
assert.equal(isValidSlotId("UPPER"), false);
assert.equal(isValidSlotId("legacy-console"), true);

// 3. Legacy v1 -> v2 migration mapping
const fakeBytes = new Uint8Array([1, 2, 3, 4]);
const lc = legacyToSlot({ key: "console-user-snap", bytes: fakeBytes, size: 4, savedAt: 1000 });
assert.equal(lc.meta.id, "legacy-console");
assert.equal(lc.meta.kind, "core");
assert.equal(lc.lastKey, "last:console");
assert.equal(lc.meta.rev, 1);

const lm = legacyToSlot({ key: "morphic-user-snap", bytes: fakeBytes, size: 4, savedAt: 2000 });
assert.equal(lm.meta.id, "legacy-morphic");
assert.equal(lm.meta.kind, "morphic");
assert.equal(lm.lastKey, "last:world");

// 4. Sorting (newest savedAt first, tie-break by name)
const sorted = sortSlots([
  { id: "a", name: "Beta", savedAt: 100 },
  { id: "b", name: "Alpha", savedAt: 300 },
  { id: "c", name: "Gamma", savedAt: 300 },
]);
assert.deepEqual(sorted.map((s) => s.id), ["b", "c", "a"]);

// 5. Page compatibility rules
assert.equal(canOpenInPage("core", "console"), true);
assert.equal(canOpenInPage("morphic", "console"), true);
assert.equal(canOpenInPage("morphic", "world"), true);
assert.equal(canOpenInPage("core", "world"), false);

// 6. Filename sanitization & auto naming
assert.equal(sanitizeDownloadFilename("My Self / World: v2.snap"), "My-Self-World-v2.snap");
assert.ok(formatAutoSlotName("morphic").startsWith("Self Morphic"));

// 7. Staged build-wasm/web/ has zero unreplaced @BUILD@ placeholders and includes CSP + favicon
const webDir = join(process.env.WASM_DIR, "web");
const manifest = JSON.parse(readFileSync(join(webDir, "manifest.json"), "utf8"));
assert.match(manifest.buildId, /^[0-9a-f]{12}$/);

for (const name of ["index.html", "world.html", "page.js", "world.js", "snapshots.js", "display-worker.js"]) {
  const src = readFileSync(join(webDir, name), "utf8");
  assert.ok(!src.includes("@BUILD@"), `${name} still contains unreplaced @BUILD@`);
  assert.ok(src.includes(manifest.buildId), `${name} missing buildId ${manifest.buildId}`);
}
for (const html of ["index.html", "world.html"]) {
  const src = readFileSync(join(webDir, html), "utf8");
  assert.ok(src.includes("Content-Security-Policy"), `${html} missing CSP meta`);
  assert.ok(src.includes("./favicon.svg?v=" + manifest.buildId), `${html} missing versioned favicon`);
}

console.log(`STORAGE_UI_OK (buildId=${manifest.buildId})`);
'
