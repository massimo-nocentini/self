// vm-driver.js - Main-thread driver wrapping vm-worker.js for Console REPL & Morphic World.

export class SelfVMDriver {
  constructor({ workerUrl = './vm-worker.js' } = {}) {
    this.workerUrl = workerUrl;
    this.worker = null;
    this.listeners = new Map();
    this._nextReqId = 1;
    this._pendingSaves = new Map();
    this._pendingFileIns = new Map();
    this.running = false;
  }

  on(event, fn) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(fn);
    return () => this.off(event, fn);
  }

  off(event, fn) {
    const set = this.listeners.get(event);
    if (set) set.delete(fn);
  }

  _emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try { fn(payload); } catch (err) { console.error('[SelfVMDriver listener]', err); }
    }
  }

  start({ snapshotBytes = null, argv = [], files = [], buildId = '', jsUrl = '', wasmUrl = '', sliceMs = 20 } = {}) {
    this.stop();

    return new Promise((resolve, reject) => {
      const worker = new Worker(this.workerUrl);
      this.worker = worker;
      let settled = false;

      worker.onerror = (ev) => {
        const err = new Error(ev.message || 'Worker script error');
        if (!settled) {
          settled = true;
          reject(err);
        }
        this._emit('error', { message: err.message });
      };

      worker.onmessage = (ev) => {
        const msg = ev.data || {};
        switch (msg.type) {
          case 'ready':
            this.running = true;
            if (!settled) {
              settled = true;
              resolve();
            }
            this._emit('ready', {});
            break;

          case 'stdout':
            this._emit('stdout', msg.text);
            break;

          case 'stderr':
            this._emit('stderr', msg.text);
            break;

          case 'exit':
            this.running = false;
            this._emit('exit', { code: msg.code });
            break;

          case 'error':
            this.running = false;
            if (!settled) {
              settled = true;
              reject(new Error(msg.message || 'VM boot error'));
            }
            this._emit('error', msg);
            break;

          case 'saveSnapshotResult': {
            const p = this._pendingSaves.get(msg.id);
            if (p) {
              this._pendingSaves.delete(msg.id);
              if (msg.ok) p.resolve(new Uint8Array(msg.bytes));
              else p.reject(new Error(msg.error || 'Snapshot save failed'));
            }
            break;
          }

          case 'fileInAck': {
            const p = this._pendingFileIns.get(msg.id);
            if (p) {
              this._pendingFileIns.delete(msg.id);
              if (msg.error) p.reject(new Error(msg.error));
              else p.resolve(msg.path);
            }
            break;
          }

          case 'displayCommands':
            this._emit('displayCommands', msg.buffer);
            break;

          case 'clipboardWrite':
            this._emit('clipboardWrite', msg.text || '');
            break;

          default:
            this._emit(msg.type, msg);
            break;
        }
      };

      const transfer = [];
      let snapBuf = null;
      if (snapshotBytes) {
        const copy = new Uint8Array(snapshotBytes.byteLength);
        copy.set(snapshotBytes instanceof Uint8Array ? snapshotBytes : new Uint8Array(snapshotBytes));
        snapBuf = copy.buffer;
        transfer.push(snapBuf);
      }

      const fileCopies = (files || []).map((f) => {
        const copy = new Uint8Array(f.bytes.byteLength);
        copy.set(f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes));
        transfer.push(copy.buffer);
        return { path: f.path, bytes: copy.buffer };
      });

      worker.postMessage(
        {
          type: 'boot',
          snapshotBytes: snapBuf,
          argv,
          files: fileCopies,
          buildId,
          jsUrl,
          wasmUrl,
          sliceMs,
        },
        transfer
      );
    });
  }

  stop() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.running = false;
    for (const p of this._pendingSaves.values()) p.reject(new Error('VM stopped'));
    this._pendingSaves.clear();
    for (const p of this._pendingFileIns.values()) p.reject(new Error('VM stopped'));
    this._pendingFileIns.clear();
  }

  sendStdin(text) {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'stdin', text });
  }

  sendEval(expr) {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'eval', expr });
  }

  interrupt() {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'signal', sig: 2 }); // SIGINT
  }

  dumpStacks() {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'dumpStacks' });
  }

  fileIn(name, textOrBytes) {
    if (!this.worker || !this.running) {
      return Promise.reject(new Error('VM not running'));
    }
    const id = this._nextReqId++;
    const bytes =
      typeof textOrBytes === 'string'
        ? new TextEncoder().encode(textOrBytes)
        : new Uint8Array(textOrBytes);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);

    return new Promise((resolve, reject) => {
      this._pendingFileIns.set(id, { resolve, reject });
      this.worker.postMessage({ type: 'fileIn', id, name, bytes: copy.buffer }, [copy.buffer]);
    });
  }

  saveSnapshot({ timeoutMs = 15000 } = {}) {
    if (!this.worker || !this.running) {
      return Promise.reject(new Error('VM not running'));
    }
    const id = this._nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pendingSaves.has(id)) {
          this._pendingSaves.delete(id);
          reject(new Error('Timed out waiting for _WriteSnapshot'));
        }
      }, timeoutMs);
      this._pendingSaves.set(id, {
        resolve: (bytes) => {
          clearTimeout(timer);
          resolve(bytes);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.worker.postMessage({ type: 'saveSnapshot', id });
    });
  }

  sendDisplayEvent(event) {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'displayEvent', event });
  }

  sendDisplayResize(width, height, dpr = 1.0) {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'displayResize', width, height, dpr });
  }

  setClipboard(text) {
    if (!this.worker || !this.running) return;
    this.worker.postMessage({ type: 'clipboardSet', text: String(text || '') });
  }
}
