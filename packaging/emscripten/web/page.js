// page.js - Self Browser Console REPL controller.

import { fetchSnapshot, loadManifest, pickSnapshot } from './catalog.js';
import { SelfVMDriver } from './vm-driver.js';
import { deleteSnapshot, loadSnapshot, saveSnapshot } from './vm-storage.js';

const SAVED_KEY = 'console-user-snap';

const els = {
  terminal: document.getElementById('terminal'),
  input: document.getElementById('input'),
  btnRun: document.getElementById('btn-run'),
  btnStop: document.getElementById('btn-stop'),
  btnSave: document.getElementById('btn-save'),
  btnDownload: document.getElementById('btn-download'),
  btnOpen: document.getElementById('btn-open'),
  btnFileIn: document.getElementById('btn-filein'),
  btnReset: document.getElementById('btn-reset'),
  fileOpenSnap: document.getElementById('file-open-snap'),
  fileInSelf: document.getElementById('file-in-self'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  buildBadge: document.getElementById('build-badge'),
  storageInfo: document.getElementById('storage-info'),
  linkWorld: document.getElementById('link-world'),
};

const driver = new SelfVMDriver({ workerUrl: './vm-worker.js' });
let manifest = null;
const history = [];
let historyIdx = -1;

function setStatus(state, text) {
  els.statusDot.className = 'dot' + (state === 'ready' ? ' ready' : state === 'error' ? ' error' : '');
  els.statusText.textContent = text;
}

function setControlsEnabled(enabled) {
  els.btnRun.disabled = !enabled;
  els.btnStop.disabled = !enabled;
  els.btnSave.disabled = !enabled;
  els.btnDownload.disabled = !enabled;
  els.btnFileIn.disabled = !enabled;
}

function appendTerminal(text, cls = '') {
  if (!text) return;
  const span = document.createElement('span');
  if (cls) span.className = cls;
  span.textContent = text;
  els.terminal.appendChild(span);
  // Cap terminal nodes to keep DOM fast on huge output
  while (els.terminal.childNodes.length > 4000) {
    els.terminal.removeChild(els.terminal.firstChild);
  }
  els.terminal.scrollTop = els.terminal.scrollHeight;
}

driver.on('stdout', (text) => appendTerminal(text));
driver.on('stderr', (text) => appendTerminal(text, 'chunk-err'));
driver.on('exit', ({ code }) => {
  setStatus('error', `Exited (${code})`);
  setControlsEnabled(false);
  appendTerminal(`\n[Self VM exited with code ${code}]\n`, 'chunk-sys');
});
driver.on('error', ({ message }) => {
  setStatus('error', 'Error');
  setControlsEnabled(false);
  appendTerminal(`\n[VM Error: ${message}]\n`, 'chunk-err');
});

async function bootWithBytes(snapshotBytes, label = 'snapshot') {
  setControlsEnabled(false);
  setStatus('loading', `Booting ${label}…`);
  els.terminal.textContent = '';
  appendTerminal(`[Loading ${label} (${(snapshotBytes.byteLength / 1048576).toFixed(2)} MiB)…]\n`, 'chunk-sys');

  const buildId = manifest?.buildId || '';
  await driver.start({
    snapshotBytes,
    buildId,
    jsUrl: `./SelfWeb.js${buildId ? `?v=${encodeURIComponent(buildId)}` : ''}`,
    wasmUrl: `./SelfWeb.wasm${buildId ? `?v=${encodeURIComponent(buildId)}` : ''}`,
  });

  setStatus('ready', 'Running');
  setControlsEnabled(true);
  els.input.focus();
}

async function bootDefault({ ignoreSaved = false } = {}) {
  try {
    setStatus('loading', 'Fetching manifest…');
    manifest = await loadManifest('./manifest.json');
    els.buildBadge.textContent = `build ${manifest.buildId || 'dev'}`;

    const hasMorphic = (manifest.snapshots || []).some((s) => s.id === 'morphic');
    if (!hasMorphic) {
      els.linkWorld.title = 'Build Self-morphic.snap to enable Morphic World';
    }

    if (!ignoreSaved) {
      const saved = await loadSnapshot(SAVED_KEY).catch(() => null);
      if (saved && saved.bytes && saved.bytes.byteLength > 0) {
        const dt = new Date(saved.savedAt).toLocaleString();
        els.storageInfo.textContent = `Storage: saved snapshot (${(saved.size / 1048576).toFixed(2)} MiB, ${dt})`;
        await bootWithBytes(saved.bytes, 'saved IndexedDB snapshot');
        return;
      }
    }

    const entry = pickSnapshot(manifest, 'core');
    if (!entry) {
      throw new Error('No snapshot listed in manifest.json');
    }

    els.storageInfo.textContent = `Storage: stock ${entry.fileName} (${(entry.gzSize / 1048576).toFixed(2)} MiB gz)`;
    const bytes = await fetchSnapshot(entry, {
      buildId: manifest.buildId,
      onProgress: ({ phase, loaded, total }) => {
        if (phase === 'download') {
          const pct = total ? Math.round((loaded / total) * 100) : 0;
          setStatus('loading', total ? `Downloading ${pct}%` : `Downloading ${(loaded / 1048576).toFixed(1)} MiB`);
        } else if (phase === 'inflate') {
          setStatus('loading', 'Decompressing…');
        }
      },
    });
    await bootWithBytes(bytes, entry.fileName);
  } catch (err) {
    setStatus('error', 'Boot failed');
    appendTerminal(`[Boot error: ${err && err.message ? err.message : String(err)}]\n`, 'chunk-err');
  }
}

function submitExpression(raw) {
  const trimmed = raw.trim();
  if (!trimmed || !driver.running) return;
  history.push(trimmed);
  historyIdx = history.length;

  // Self prompt expects expressions terminated with '.' or newline
  const line = trimmed.endsWith('.') ? trimmed : `${trimmed}.`;
  appendTerminal(`${line}\n`, 'chunk-echo');
  driver.sendStdin(`${line}\n`);
}

els.btnRun.addEventListener('click', () => {
  submitExpression(els.input.value);
  els.input.value = '';
  els.input.focus();
});

els.btnStop.addEventListener('click', () => {
  appendTerminal('\n[^C SIGINT sent]\n', 'chunk-sys');
  driver.interrupt();
});

els.input.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    submitExpression(els.input.value);
    els.input.value = '';
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    driver.interrupt();
  } else if (ev.key === 'ArrowUp' && !els.input.value.includes('\n')) {
    if (history.length > 0 && historyIdx > 0) {
      ev.preventDefault();
      historyIdx--;
      els.input.value = history[historyIdx];
    }
  } else if (ev.key === 'ArrowDown' && !els.input.value.includes('\n')) {
    if (historyIdx < history.length - 1) {
      ev.preventDefault();
      historyIdx++;
      els.input.value = history[historyIdx];
    } else if (historyIdx === history.length - 1) {
      ev.preventDefault();
      historyIdx = history.length;
      els.input.value = '';
    }
  }
});

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    const expr = chip.getAttribute('data-expr');
    if (expr) submitExpression(expr);
  });
}

let saveInFlight = false;
async function captureAndPersistSnapshot({ download = false } = {}) {
  if (saveInFlight) return;
  saveInFlight = true;
  els.btnSave.disabled = true;
  els.btnDownload.disabled = true;
  try {
    setStatus('loading', 'Saving snapshot…');
    const bytes = await driver.saveSnapshot();
    const ok = await saveSnapshot(SAVED_KEY, bytes, { name: 'Self-saved.snap' }).catch(() => false);
    const mb = (bytes.byteLength / 1048576).toFixed(2);
    if (ok) {
      els.storageInfo.textContent = `Storage: saved snapshot (${mb} MiB, just now)`;
      appendTerminal(`[Saved ${mb} MiB snapshot to browser IndexedDB]\n`, 'chunk-sys');
    }
    if (download) {
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Self-saved.snap';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    setStatus('ready', 'Running');
  } catch (err) {
    setStatus('ready', 'Running');
    appendTerminal(`[Save failed: ${err.message}]\n`, 'chunk-err');
  } finally {
    saveInFlight = false;
    if (driver.running) {
      els.btnSave.disabled = false;
      els.btnDownload.disabled = false;
    }
  }
}

els.btnSave.addEventListener('click', () => captureAndPersistSnapshot({ download: false }));
els.btnDownload.addEventListener('click', () => captureAndPersistSnapshot({ download: true }));

els.btnOpen.addEventListener('click', () => els.fileOpenSnap.click());
els.fileOpenSnap.addEventListener('change', async () => {
  const file = els.fileOpenSnap.files?.[0];
  els.fileOpenSnap.value = '';
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  await bootWithBytes(bytes, file.name);
});

els.btnFileIn.addEventListener('click', () => els.fileInSelf.click());
els.fileInSelf.addEventListener('change', async () => {
  const file = els.fileInSelf.files?.[0];
  els.fileInSelf.value = '';
  if (!file) return;
  const bytes = new Uint8Array(await file.arrayBuffer());
  appendTerminal(`[Filing in ${file.name}…]\n`, 'chunk-sys');
  await driver.fileIn(file.name, bytes);
});

els.btnReset.addEventListener('click', async () => {
  await deleteSnapshot(SAVED_KEY).catch(() => {});
  await bootDefault({ ignoreSaved: true });
});

bootDefault();
