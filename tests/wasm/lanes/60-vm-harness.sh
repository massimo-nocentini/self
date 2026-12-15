#!/bin/sh
# Lane 60: Browser Console REPL Worker harness (serve.mjs + SelfWeb.js + vm-worker.js + saveSnapshot).
set -eu

"$NODE" --input-type=module -e '
import { serve } from "./packaging/emscripten/tools/serve.mjs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import vm from "node:vm";

const webDir = join(process.env.WASM_DIR, "web");
const { url, close } = await serve(webDir, { port: 0 });
try {
  // Verify zero COOP/COEP headers (GitHub Pages compatible)
  const idxRes = await fetch(url);
  if (!idxRes.ok) throw new Error("GET / failed");
  if (idxRes.headers.get("cross-origin-opener-policy")) throw new Error("unexpected COOP header");
  if (idxRes.headers.get("cross-origin-embedder-policy")) throw new Error("unexpected COEP header");

  const wasmRes = await fetch(url + "SelfWeb.wasm", { method: "HEAD" });
  if (wasmRes.headers.get("content-type") !== "application/wasm") {
    throw new Error("Wrong .wasm Content-Type: " + wasmRes.headers.get("content-type"));
  }

  const manifest = await (await fetch(url + "manifest.json")).json();
  const entry = manifest.snapshots.find((s) => s.id === "core");
  if (!entry) throw new Error("core snapshot missing from manifest.json");

  const rawBuf = gunzipSync(Buffer.from(await (await fetch(url + entry.path)).arrayBuffer()));
  const sha = createHash("sha256").update(rawBuf).digest("hex");
  if (sha !== entry.sha256) throw new Error("core snapshot sha256 mismatch");

  const workerSrc = await (await fetch(url + "vm-worker.js")).text();
  const selfWebSrc = await (await fetch(url + "SelfWeb.js")).text();

  let out = "";
  let resolveReady, resolveEval, resolveSigint, resolveSave, resolveExit;
  const pReady  = new Promise((r) => (resolveReady = r));
  const pEval   = new Promise((r) => (resolveEval = r));
  const pSigint = new Promise((r) => (resolveSigint = r));
  const pSave   = new Promise((r) => (resolveSave = r));
  const pExit   = new Promise((r) => (resolveExit = r));

  const workerGlobal = {
    console, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL,
    WebAssembly, Uint8Array, Int32Array, Uint32Array, Float64Array, ArrayBuffer, DataView,
    performance, crypto, Promise, Error, TypeError, RangeError, Map, Set, Array, Object, Math, Date, Number, String, Boolean, JSON, RegExp, Symbol,
    location: { href: url + "vm-worker.js" },
    importScripts: () => vm.runInContext(selfWebSrc, ctx, { filename: "SelfWeb.js" }),
    fetch: (u) => fetch(new URL(u, url).href),
    postMessage: (msg) => {
      if (msg.type === "stdout" || msg.type === "stderr") {
        out += msg.text;
        if (out.includes("98765")) resolveEval();
        if (out.includes("POST_SIGINT_OK")) resolveSigint();
      } else if (msg.type === "ready") resolveReady();
      else if (msg.type === "saveSnapshotResult") resolveSave(msg);
      else if (msg.type === "exit") resolveExit(msg.code);
      else if (msg.type === "error") throw new Error("Worker error: " + msg.message);
    },
  };
  workerGlobal.self = workerGlobal;
  workerGlobal.globalThis = workerGlobal;
  const ctx = vm.createContext(workerGlobal);
  vm.runInContext(workerSrc, ctx, { filename: "vm-worker.js" });

  workerGlobal.onmessage({
    data: {
      type: "boot",
      snapshotBytes: rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength),
      jsUrl: "./SelfWeb.js",
      wasmUrl: url + "SelfWeb.wasm",
    },
  });
  await Promise.race([pReady, new Promise((_, rej) => setTimeout(() => rej(new Error("boot timeout")), 10000))]);

  workerGlobal.onmessage({ data: { type: "stdin", text: "98700 + 65.\n" } });
  await Promise.race([pEval, new Promise((_, rej) => setTimeout(() => rej(new Error("eval timeout: " + out)), 10000))]);

  // Test SIGINT interrupting an infinite loop without crashing the scheduler
  workerGlobal.onmessage({ data: { type: "stdin", text: "[ ] loop.\n" } });
  await new Promise((r) => setTimeout(r, 300));
  workerGlobal.onmessage({ data: { type: "signal", sig: 2 } });
  await new Promise((r) => setTimeout(r, 400));
  workerGlobal.onmessage({ data: { type: "stdin", text: "[ times delay: 20. '\''POST_SIGINT_OK'\'' printLine ] value.\n" } });
  await Promise.race([pSigint, new Promise((_, rej) => setTimeout(() => rej(new Error("post-SIGINT eval timeout:\n" + out)), 10000))]);
  if (out.includes("cannot yield in scheduler")) {
    throw new Error("SIGINT crashed scheduler:\n" + out);
  }

  workerGlobal.onmessage({ data: { type: "saveSnapshot", id: 1 } });
  const saved = await Promise.race([pSave, new Promise((_, rej) => setTimeout(() => rej(new Error("save timeout")), 15000))]);
  if (!saved.ok || saved.bytes.byteLength < 1000000) throw new Error("saveSnapshot invalid");

  workerGlobal.onmessage({ data: { type: "stdin", text: "_Verify.\n_Quit.\n" } });
  const code = await Promise.race([pExit, new Promise((_, rej) => setTimeout(() => rej(new Error("exit timeout")), 10000))]);
  if (code !== 0) throw new Error("non-zero exit: " + code);
  console.log(`VM_HARNESS_OK (eval=98765, sigint=OK, saveSnapshot=${saved.bytes.byteLength} bytes, exit=0)`);
} finally {
  await close();
}
'
