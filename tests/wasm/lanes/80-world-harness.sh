#!/bin/sh
# Lane 80: Browser Morphic (UI2) World harness (Self-morphic.snap + WebDisplayRenderer + input events).
set -eu

"$NODE" --input-type=module -e '
import { serve } from "./packaging/emscripten/tools/serve.mjs";
import { WebDisplayRenderer } from "./packaging/emscripten/web/display-renderer.js";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import vm from "node:vm";

const webDir = join(process.env.WASM_DIR, "web");
const { url, close } = await serve(webDir, { port: 0 });
try {
  const manifest = await (await fetch(url + "manifest.json")).json();
  const entry = manifest.snapshots.find((s) => s.id === "morphic");
  if (!entry) {
    console.log("Self-morphic.snap not staged; skipping lane 80");
    process.exit(77);
  }

  const rawBuf = gunzipSync(Buffer.from(await (await fetch(url + entry.path)).arrayBuffer()));
  const workerSrc = await (await fetch(url + "vm-worker.js")).text();
  const selfWebSrc = await (await fetch(url + "SelfWeb.js")).text();

  const drawCounts = { fillRect: 0, strokeRect: 0, line: 0, poly: 0, arc: 0, bezier: 0, text: 0, drawImage: 0, putImageData: 0, clip: 0 };
  const drawnTexts = [];
  const makeMockCanvas = (w = 1280, h = 800) => ({
    width: w, height: h,
    getContext: () => ({
      setTransform() {}, save() {}, restore() {},
      beginPath() {}, closePath() {}, rect() {}, clip() { drawCounts.clip++; },
      moveTo() {}, lineTo() {}, bezierCurveTo() { drawCounts.bezier++; },
      ellipse() { drawCounts.arc++; },
      fillRect() { drawCounts.fillRect++; },
      strokeRect() { drawCounts.strokeRect++; },
      stroke() { drawCounts.line++; },
      fill() { drawCounts.poly++; },
      fillText(t) { drawCounts.text++; if (drawnTexts.length < 30) drawnTexts.push(t); },
      drawImage() { drawCounts.drawImage++; },
      createImageData(iw, ih) { return { data: new Uint8ClampedArray(iw * ih * 4) }; },
      putImageData() { drawCounts.putImageData++; },
    }),
  });
  const renderer = new WebDisplayRenderer(makeMockCanvas(1280, 800), { createOffscreen: makeMockCanvas });
  renderer.resize(1280, 800, 2);

  let out = "";
  let totalCmdBytes = 0;
  let resolveReady, resolveFrame, resolveExit;
  const pReady = new Promise((r) => (resolveReady = r));
  const pFrame = new Promise((r) => (resolveFrame = r));
  const pExit  = new Promise((r) => (resolveExit = r));

  const workerGlobal = {
    console, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL,
    WebAssembly, Uint8Array, Int32Array, Uint32Array, Float64Array, ArrayBuffer, DataView,
    performance, crypto, Promise, Error, TypeError, RangeError, Map, Set, Array, Object, Math, Date, Number, String, Boolean, JSON, RegExp, Symbol,
    location: { href: url + "vm-worker.js" },
    importScripts: () => vm.runInContext(selfWebSrc, ctx, { filename: "SelfWeb.js" }),
    fetch: (u) => fetch(new URL(u, url).href),
    postMessage: (msg) => {
      if (msg.type === "stdout" || msg.type === "stderr") out += msg.text;
      else if (msg.type === "ready") resolveReady();
      else if (msg.type === "displayCommands") {
        totalCmdBytes += msg.buffer.byteLength;
        const st = renderer.replay(msg.buffer);
        if (st.framesRendered >= 2) resolveFrame();
      } else if (msg.type === "exit") resolveExit(msg.code);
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

  workerGlobal.onmessage({ data: { type: "displayResize", width: 1280, height: 800, dpr: 1 } });
  workerGlobal.onmessage({ data: { type: "stdin", text: "webGlobals openDesktop.\n" } });

  await Promise.race([pFrame, new Promise((_, rej) => setTimeout(() => rej(new Error("frame timeout:\n" + out)), 12000))]);

  // Inject mouse motion + right-click + keyDown
  workerGlobal.onmessage({ data: { type: "displayEvent", event: { type: 7, x: 400, y: 300, code: 0, mods: 0, ch: 0, ts: 100 } } });
  workerGlobal.onmessage({ data: { type: "displayEvent", event: { type: 5, x: 400, y: 300, code: 2, mods: 64, ch: 0, ts: 120 } } });
  workerGlobal.onmessage({ data: { type: "displayEvent", event: { type: 6, x: 400, y: 300, code: 2, mods: 0, ch: 0, ts: 160 } } });
  workerGlobal.onmessage({ data: { type: "displayEvent", event: { type: 8, x: 400, y: 300, code: 65, mods: 0, ch: 97, ts: 200 } } });
  await new Promise((r) => setTimeout(r, 500));

  // Verify fontStruct protocol (maxCharHeight etc.) & clipboard round-trip
  let lastClipboard = "";
  const origPost = workerGlobal.postMessage;
  workerGlobal.postMessage = (msg) => {
    if (msg.type === "clipboardWrite") lastClipboard = msg.text;
    else origPost(msg);
  };
  workerGlobal.onmessage({ data: { type: "clipboardSet", text: "hello-from-browser" } });
  workerGlobal.onmessage({
    data: {
      type: "stdin",
      text: "[ | fs. c1 | fs: (webGlobals fontStruct copyForFontSpec: (fontSpec copyName: '\''courier'\'' Size: 12)). c1: webGlobals display fetchFromClipboard. webGlobals display storeInClipboard: '\''hello-from-self'\''. ((fs maxCharHeight > 0) && [c1 = '\''hello-from-browser'\'']) ifTrue: ['\''WEB_PROTO_OK'\'' printLine] ] value.\n",
    },
  });
  await new Promise((r) => setTimeout(r, 600));
  if (!out.includes("WEB_PROTO_OK")) {
    throw new Error("webGlobals fontStruct/clipboard protocol failed:\n" + out);
  }
  if (lastClipboard !== "hello-from-self") {
    throw new Error("clipboardWrite not received from worker: " + JSON.stringify(lastClipboard));
  }

  // Verify Retina (2x) offscreen backing buffers stay sharp while 1x bitmaps keep native pixels
  const offscreenSurfaces = [...renderer.surfaces.entries()].filter(([id]) => id !== 0).map(([, s]) => s);
  const vectorSurfaces = offscreenSurfaces.filter((s) => !s.isBitmap);
  const bitmapSurfaces = offscreenSurfaces.filter((s) => s.isBitmap);
  if (vectorSurfaces.length < 1 || vectorSurfaces.some((s) => s.scale !== 2 || s.canvas.width !== Math.round(s.width * 2))) {
    throw new Error("Retina vector backing buffer scaling broken: " + JSON.stringify(vectorSurfaces.map((s) => ({ w: s.width, cw: s.canvas.width, scale: s.scale }))));
  }
  if (bitmapSurfaces.length < 1 || bitmapSurfaces.some((s) => s.scale !== 1 || s.canvas.width !== s.width)) {
    throw new Error("Bitmap surface 1x pixel preservation broken");
  }

  // Verify display-renderer gracefully ignores truncated command buffers (no RangeError)
  renderer.replay(new Uint8Array([0x04, 0x00, 0x00]));

  if (out.includes("error --") || out.includes("To debug")) {
    throw new Error("Self error during Morphic test:\n" + out);
  }
  if (renderer.framesRendered < 2 || drawCounts.fillRect < 5 || drawCounts.text < 1 || drawCounts.putImageData < 1) {
    throw new Error("Insufficient Morphic draw activity: " + JSON.stringify(drawCounts));
  }

  workerGlobal.onmessage({ data: { type: "stdin", text: "_Verify.\n_Quit.\n" } });
  const rc = await Promise.race([pExit, new Promise((_, rej) => setTimeout(() => rej(new Error("exit timeout")), 10000))]);
  if (rc !== 0) throw new Error("non-zero exit: " + rc);
  console.log(`WORLD_HARNESS_OK (frames=${renderer.framesRendered}, ops=${renderer.opsExecuted}, bytes=${totalCmdBytes}, clipboard=OK, texts=${JSON.stringify(drawnTexts.slice(0, 8))})`);
} finally {
  await close();
}
'
