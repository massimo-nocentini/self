// node-pump.js -- Emscripten --post-js for the Self VM Node CLI (-sNODERAWFS)
//
// main() initializes the Self VM, calls Module.onVMStarted(), and returns
// with -sEXIT_RUNTIME=0. This pump drives cooperative slices via _vm_resume(),
// feeds non-blocking stdin into the VM ring buffer (_vm_stdin_push/_vm_stdin_eof),
// and forwards SIGINT to _vm_signal(2).

Module['onVMStarted'] = () => {
  const BUSY = 0;
  const SLEEPING = 1;
  const EXITED = 2;

  let timer = null;
  let immediate = null;
  let gone = false;
  let stdinWired = false;

  const soon = () => {
    if (gone || immediate) return;
    if (timer) { clearTimeout(timer); timer = null; }
    immediate = setImmediate(pump);
  };

  const pushStdinBytes = (chunk) => {
    if (gone || !chunk || chunk.length === 0) return;
    const len = chunk.length;
    const ptr = Module['_malloc'](len);
    if (!ptr) return;
    Module['HEAPU8'].set(chunk, ptr);
    Module['_vm_stdin_push'](ptr, len);
    Module['_free'](ptr);
    soon();
  };

  const onStdinData = (chunk) => {
    pushStdinBytes(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  };

  const onStdinEnd = () => {
    if (gone) return;
    Module['_vm_stdin_eof']();
    soon();
  };

  const onSigInt = () => {
    if (gone) return;
    Module['_vm_signal'](2); // SIGINT
    soon();
  };

  const wireStdin = () => {
    if (stdinWired) return;
    stdinWired = true;
    try {
      process.stdin.on('data', onStdinData);
      process.stdin.on('end', onStdinEnd);
      process.stdin.on('error', onStdinEnd);
      process.stdin.resume();
    } catch (_) {
      // ignore if stdin is closed/unavailable
    }
    process.on('SIGINT', onSigInt);
  };

  const end = (code) => {
    if (gone) return;
    gone = true;
    if (immediate) { clearImmediate(immediate); immediate = null; }
    if (timer) { clearTimeout(timer); timer = null; }
    if (stdinWired) {
      process.stdin.removeListener('data', onStdinData);
      process.stdin.removeListener('end', onStdinEnd);
      process.stdin.removeListener('error', onStdinEnd);
      process.stdin.pause();
      process.removeListener('SIGINT', onSigInt);
    }
    if (typeof code === 'number') {
      process.exitCode = code;
    } else if (typeof Module['_vm_exit_code'] === 'function') {
      process.exitCode = Module['_vm_exit_code']();
    }
  };

  const pump = () => {
    immediate = null;
    timer = null;
    if (gone) return;

    let state;
    try {
      state = Module['_vm_resume']();
    } catch (e) {
      if (e && e.name === 'ExitStatus') {
        end(e.status || 0);
        return;
      }
      process.stderr.write(`${(e && e.stack) || e}\n`);
      end(1);
      return;
    }

    if (state === BUSY) {
      soon();
    } else if (state === SLEEPING) {
      wireStdin();
      const wakeMs = Module['_vm_wakeup_ms']();
      if (wakeMs >= 0 && !immediate) {
        timer = setTimeout(pump, Math.max(1, Math.min(wakeMs, 1000)));
      }
    } else if (state === EXITED) {
      end(Module['_vm_exit_code']());
    } else {
      end(0);
    }
  };

  // Start piping stdin immediately if piped (non-TTY) so initial expressions
  // and EOF are queued before the first SLEEPING cycle.
  if (!process.stdin.isTTY) {
    wireStdin();
  }

  Module['hostWake'] = soon;
  soon();
};
