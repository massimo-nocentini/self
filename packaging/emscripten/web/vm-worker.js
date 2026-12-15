// vm-worker.js - Dedicated Web Worker driving the cooperative Self WebAssembly VM.
// Zero pthreads, zero SharedArrayBuffer, zero COOP/COEP headers.

/* global self, importScripts, createSelfModule */

const STATUS_BUSY = 0;
const STATUS_SLEEPING = 1;
const STATUS_EXITED = 2;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let Module = null;
let started = false;
let exited = false;
let pumpTimer = null;
let pumpScheduled = false;
let currentSnapshotPath = '/self/Self.snap';
let pendingSaveRequest = null;

// Fast macrotask yield (avoids 4ms nested setTimeout clamp while keeping worker responsive)
const yieldChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
if (yieldChannel) {
  yieldChannel.port1.onmessage = () => {
    pumpScheduled = false;
    pump();
  };
}

function clearTimers() {
  if (pumpTimer !== null) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
  }
}

function scheduleImmediate() {
  if (exited || !started || pumpScheduled) return;
  clearTimers();
  pumpScheduled = true;
  if (yieldChannel) {
    yieldChannel.port2.postMessage(0);
  } else {
    pumpTimer = setTimeout(() => {
      pumpTimer = null;
      pumpScheduled = false;
      pump();
    }, 0);
  }
}

function scheduleAfter(ms) {
  if (exited || !started) return;
  clearTimers();
  const delay = Math.max(1, Math.min(Math.ceil(ms), 250));
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    pump();
  }, delay);
}

function post(msg, transfer = []) {
  self.postMessage(msg, transfer);
}

function ensureDir(fs, dirPath) {
  const parts = dirPath.split('/').filter(Boolean);
  let cur = '';
  for (const part of parts) {
    cur += '/' + part;
    try {
      fs.mkdir(cur);
    } catch {
      // already exists
    }
  }
}

function checkPendingSave() {
  if (!pendingSaveRequest || !Module) return;
  const { id, path } = pendingSaveRequest;
  try {
    const stat = Module.FS.stat(path);
    if (stat && stat.size > 0) {
      // Check if snapshot write finished by verifying file exists and is non-empty
      // Wait for sentinel file written right after _WriteSnapshot:
      const donePath = path + '.done';
      if (Module.FS.analyzePath(donePath).exists) {
        const data = Module.FS.readFile(path);
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        try { Module.FS.unlink(donePath); } catch {}
        try { Module.FS.unlink(path); } catch {}
        pendingSaveRequest = null;
        post({ type: 'saveSnapshotResult', id, ok: true, bytes: copy.buffer }, [copy.buffer]);
      }
    }
  } catch {
    // not ready yet
  }
}

function pump() {
  if (!Module || !started || exited) return;
  try {
    const status = Module._vm_resume();
    checkPendingSave();

    // Flush any Phase 5 Web display command buffer if exported
    if (typeof Module._web_display_flush_len === 'function') {
      const len = Module._web_display_flush_len();
      if (len > 0) {
        const ptr = Module._web_display_flush_ptr();
        const copy = new Uint8Array(len);
        copy.set(Module.HEAPU8.subarray(ptr, ptr + len));
        Module._web_display_flush_consume();
        post({ type: 'displayCommands', buffer: copy.buffer }, [copy.buffer]);
      }
    }

    // Forward any Self clipboard writes to the main thread
    if (typeof Module._web_clipboard_dirty === 'function' && Module._web_clipboard_dirty()) {
      const len = Module._web_clipboard_len();
      const ptr = Module._web_clipboard_ptr();
      const text = len > 0 ? textDecoder.decode(Module.HEAPU8.subarray(ptr, ptr + len)) : '';
      Module._web_clipboard_consume();
      post({ type: 'clipboardWrite', text });
    }

    if (status === STATUS_EXITED) {
      exited = true;
      clearTimers();
      const code = Module._vm_exit_code ? Module._vm_exit_code() : 0;
      post({ type: 'exit', code });
      return;
    }

    if (status === STATUS_BUSY) {
      scheduleImmediate();
      return;
    }

    if (status === STATUS_SLEEPING) {
      const wakeup = Module._vm_wakeup_ms ? Module._vm_wakeup_ms() : -1;
      if (wakeup >= 0) {
        scheduleAfter(wakeup);
      }
      return;
    }
  } catch (err) {
    exited = true;
    clearTimers();
    post({
      type: 'error',
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : '',
    });
  }
}

function pushStdinBytes(bytes) {
  if (!Module || exited || !bytes || bytes.length === 0) return;
  const ptr = Module._malloc(bytes.length);
  if (!ptr) return;
  try {
    Module.HEAPU8.set(bytes, ptr);
    Module._vm_stdin_push(ptr, bytes.length);
  } finally {
    Module._free(ptr);
  }
  scheduleImmediate();
}

function pushEvalString(expr) {
  if (!Module || exited || !expr) return;
  const bytes = textEncoder.encode(expr);
  const ptr = Module._malloc(bytes.length + 1);
  if (!ptr) return;
  try {
    Module.HEAPU8.set(bytes, ptr);
    Module.HEAPU8[ptr + bytes.length] = 0;
    Module._vm_eval_string(ptr);
  } finally {
    Module._free(ptr);
  }
  scheduleImmediate();
}

function uploadMeasuredFontWidths() {
  if (!Module || typeof Module._web_display_set_font_widths !== 'function') return;
  if (typeof OffscreenCanvas === 'undefined') return;
  try {
    const c = new OffscreenCanvas(16, 16);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const fonts = [
      '100px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif',
      'bold 100px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif',
      '100px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
      '100px Georgia, "Times New Roman", serif',
    ];
    const ptr = Module._malloc(95 * 2);
    if (!ptr) return;
    try {
      const u16 = new Uint16Array(95);
      for (let slot = 0; slot < fonts.length; slot++) {
        ctx.font = fonts[slot];
        for (let i = 0; i < 95; i++) {
          const w = Math.ceil(ctx.measureText(String.fromCharCode(32 + i)).width * 10);
          u16[i] = Math.max(100, Math.min(2000, w));
        }
        Module.HEAPU8.set(new Uint8Array(u16.buffer), ptr);
        Module._web_display_set_font_widths(slot, ptr);
      }
    } finally {
      Module._free(ptr);
    }
  } catch {
    // Fallback to built-in width table
  }
}

function pushClipboardText(text) {
  if (!Module || exited || typeof Module._web_clipboard_push !== 'function') return;
  const bytes = textEncoder.encode(text || '');
  const ptr = bytes.length > 0 ? Module._malloc(bytes.length) : 0;
  try {
    if (ptr && bytes.length > 0) Module.HEAPU8.set(bytes, ptr);
    Module._web_clipboard_push(ptr, bytes.length);
  } finally {
    if (ptr) Module._free(ptr);
  }
}

async function handleBoot(msg) {
  try {
    const buildId = msg.buildId || '';
    const vSuffix = buildId ? `?v=${encodeURIComponent(buildId)}` : '';
    const jsUrl = msg.jsUrl || `./SelfWeb.js${vSuffix}`;
    const wasmUrl = msg.wasmUrl || `./SelfWeb.wasm${vSuffix}`;

    if (typeof createSelfModule === 'undefined') {
      importScripts(jsUrl);
    }

    let outLineBuf = '';
    let errLineBuf = '';

    Module = await createSelfModule({
      noInitialRun: true,
      locateFile: (file) => (file.endsWith('.wasm') ? wasmUrl : file),
      print: (line) => {
        post({ type: 'stdout', text: line + '\n' });
      },
      printErr: (line) => {
        post({ type: 'stderr', text: line + '\n' });
      },
    });

    // Override Emscripten's default line-buffered stdout/stderr writer so partial prompts
    // (like "owner@host 0> ") appear immediately without waiting for a newline!
    if (Module.FS && Module.FS.init) {
      const decOut = new TextDecoder();
      const decErr = new TextDecoder();
      const outChunk = [];
      const errChunk = [];
      const flushOut = () => {
        if (outChunk.length === 0) return;
        const text = decOut.decode(new Uint8Array(outChunk), { stream: true });
        outChunk.length = 0;
        if (text) post({ type: 'stdout', text });
      };
      const flushErr = () => {
        if (errChunk.length === 0) return;
        const text = decErr.decode(new Uint8Array(errChunk), { stream: true });
        errChunk.length = 0;
        if (text) post({ type: 'stderr', text });
      };
      const origStdoutWrite = Module.FS.streams?.[1]?.stream_ops?.write;
      const origStderrWrite = Module.FS.streams?.[2]?.stream_ops?.write;
      if (Module.FS.streams?.[1]?.stream_ops) {
        Module.FS.streams[1].stream_ops.write = (stream, buffer, offset, length) => {
          const slice = buffer.subarray(offset, offset + length);
          const text = decOut.decode(slice, { stream: true });
          if (text) post({ type: 'stdout', text });
          return length;
        };
      }
      if (Module.FS.streams?.[2]?.stream_ops) {
        Module.FS.streams[2].stream_ops.write = (stream, buffer, offset, length) => {
          const slice = buffer.subarray(offset, offset + length);
          const text = decErr.decode(slice, { stream: true });
          if (text) post({ type: 'stderr', text });
          return length;
        };
      }
      void origStdoutWrite;
      void origStderrWrite;
      void flushOut;
      void flushErr;
      void outLineBuf;
      void errLineBuf;
    }

    ensureDir(Module.FS, '/self');

    // Mount any restored workspace files
    if (Array.isArray(msg.files)) {
      for (const f of msg.files) {
        const fullPath = f.path.startsWith('/') ? f.path : `/self/${f.path}`;
        const dir = fullPath.slice(0, fullPath.lastIndexOf('/'));
        if (dir) ensureDir(Module.FS, dir);
        Module.FS.writeFile(fullPath, new Uint8Array(f.bytes));
      }
    }

    // Mount snapshot if provided
    const argv = Array.isArray(msg.argv) ? [...msg.argv] : [];
    if (msg.snapshotBytes) {
      currentSnapshotPath = msg.snapshotPath || '/self/Self.snap';
      const dir = currentSnapshotPath.slice(0, currentSnapshotPath.lastIndexOf('/'));
      if (dir) ensureDir(Module.FS, dir);
      Module.FS.writeFile(currentSnapshotPath, new Uint8Array(msg.snapshotBytes));
      if (!argv.includes('-s')) {
        argv.push('-s', currentSnapshotPath);
      }
    }

    if (typeof msg.sliceMs === 'number' && msg.sliceMs > 0 && Module._vm_set_slice_ms) {
      Module._vm_set_slice_ms(msg.sliceMs);
    }

    uploadMeasuredFontWidths();

    Module.onVMStarted = () => {
      started = true;
      post({ type: 'ready' });
      scheduleImmediate();
    };

    Module.callMain(argv);
    if (!started) {
      started = true;
      post({ type: 'ready' });
      scheduleImmediate();
    }
  } catch (err) {
    post({
      type: 'error',
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : '',
    });
  }
}

self.onmessage = (ev) => {
  const msg = ev.data || {};
  switch (msg.type) {
    case 'boot':
      handleBoot(msg);
      break;

    case 'stdin':
      if (typeof msg.text === 'string') {
        pushStdinBytes(textEncoder.encode(msg.text));
      } else if (msg.bytes) {
        pushStdinBytes(new Uint8Array(msg.bytes));
      }
      break;

    case 'stdinEof':
      if (Module && !exited && Module._vm_stdin_eof) {
        Module._vm_stdin_eof();
        scheduleImmediate();
      }
      break;

    case 'eval':
      if (typeof msg.expr === 'string') {
        pushEvalString(msg.expr);
      }
      break;

    case 'signal':
      if (Module && !exited && Module._vm_signal) {
        Module._vm_signal(typeof msg.sig === 'number' ? msg.sig : 2);
        scheduleImmediate();
      }
      break;

    case 'setSliceMs':
      if (Module && !exited && Module._vm_set_slice_ms && typeof msg.ms === 'number') {
        Module._vm_set_slice_ms(msg.ms);
      }
      break;

    case 'dumpStacks':
      if (Module && !exited && Module._vm_dump_stacks) {
        Module._vm_dump_stacks();
      }
      break;

    case 'fileIn':
      if (Module && !exited && msg.name && msg.bytes) {
        try {
          const safeName = msg.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const path = `/self/${safeName}`;
          Module.FS.writeFile(path, new Uint8Array(msg.bytes));
          const escaped = path.replace(/'/g, "\\'");
          const cmd = `'${escaped}' _RunScript.\n`;
          pushStdinBytes(textEncoder.encode(cmd));
          post({ type: 'fileInAck', id: msg.id, path });
        } catch (err) {
          post({ type: 'fileInAck', id: msg.id, error: String(err) });
        }
      }
      break;

    case 'saveSnapshot':
      if (Module && !exited) {
        if (pendingSaveRequest) {
          post({ type: 'saveSnapshotResult', id: msg.id, ok: false, error: 'Snapshot save already in progress' });
          break;
        }
        const savePath = '/self/Self-saved.snap';
        const donePath = savePath + '.done';
        try { Module.FS.unlink(savePath); } catch {}
        try { Module.FS.unlink(donePath); } catch {}
        pendingSaveRequest = { id: msg.id, path: savePath };
        // Ask Self to write a snapshot to MEMFS, then create the sentinel file
        const expr = `[ '${savePath}' _WriteSnapshot. (os_file openForWriting: '${donePath}') close. 'Snapshot saved.' printLine ] value.\n`;
        pushStdinBytes(textEncoder.encode(expr));
      }
      break;

    case 'clipboardSet':
      if (typeof msg.text === 'string') {
        pushClipboardText(msg.text);
      }
      break;

    case 'displayEvent':
      if (Module && !exited && typeof Module._web_display_push_event === 'function') {
        const e = msg.event;
        Module._web_display_push_event(
          e.type | 0,
          e.x | 0,
          e.y | 0,
          e.code | 0,
          e.mods | 0,
          e.ch | 0,
          e.ts | 0
        );
        scheduleImmediate();
      }
      break;

    case 'displayResize':
      if (Module && !exited && typeof Module._web_display_set_size === 'function') {
        Module._web_display_set_size(msg.width | 0, msg.height | 0, msg.dpr || 1.0);
        scheduleImmediate();
      }
      break;

    default:
      break;
  }
};
