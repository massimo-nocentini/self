// page.js - Pharo-style Self Browser Console REPL controller.

import { fetchSnapshot, gunzipBytes, loadManifest, pickSnapshot } from './catalog.js?v=@BUILD@';
import { createSnapshotsDialog } from './snapshots.js?v=@BUILD@';
import { bindThemeButton } from './theme.js?v=@BUILD@';
import { SelfVMDriver } from './vm-driver.js?v=@BUILD@';
import {
  formatAutoSlotName,
  isValidSlotId,
  openStore,
  sanitizeDownloadFilename,
} from './vm-storage.js?v=@BUILD@';

const els = {
  term: document.getElementById('term'),
  entry: document.getElementById('entry'),
  line: document.getElementById('line'),
  btnRun: document.getElementById('btn-run'),
  btnStop: document.getElementById('btn-stop'),
  btnRestart: document.getElementById('btn-restart'),
  btnSave: document.getElementById('btn-save'),
  btnSaveAs: document.getElementById('btn-save-as'),
  btnDownload: document.getElementById('btn-download'),
  btnOpen: document.getElementById('btn-open'),
  btnFileIn: document.getElementById('btn-filein'),
  btnSnapshots: document.getElementById('btn-snapshots'),
  btnClear: document.getElementById('btn-clear'),
  btnTheme: document.getElementById('btn-theme'),
  themeLabel: document.getElementById('theme-label'),
  histUp: document.getElementById('hist-up'),
  histDown: document.getElementById('hist-down'),
  fileOpenSnap: document.getElementById('file-open-snap'),
  fileInSelf: document.getElementById('file-in-self'),
  status: document.getElementById('status'),
  statusText: document.getElementById('status-text'),
  statusLive: document.getElementById('status-live'),
  activeSlotName: document.getElementById('active-slot-name'),
  buildInfo: document.getElementById('build-info'),
  linkWorld: document.getElementById('link-world'),
  notice: document.getElementById('notice'),
  noticeText: document.getElementById('notice-text'),
  noticeAction: document.getElementById('notice-action'),
  noticeAlt: document.getElementById('notice-alt'),
  noticeClose: document.getElementById('notice-close'),
  drop: document.getElementById('drop'),
};

bindThemeButton(els.btnTheme, els.themeLabel);

const driver = new SelfVMDriver({ workerUrl: './vm-worker.js?v=@BUILD@' });
let manifest = null;
let store = null;
let currentChoice = { fresh: 'core' }; // { slot } | { fresh } | { file }
let runningSlot = null;                // slot meta when running a saved slot
let currentKind = 'core';
let currentLabel = 'Self Core';
let currentOrigin = 'fresh:core';
let lastUploadedBytes = null;
let saveInFlight = false;

const history = [];
let historyIdx = -1;

function setStatus(state, text) {
  els.status.dataset.state = state;
  els.statusText.textContent = text;
  els.statusLive.textContent = text;
}

function setControlsEnabled(enabled) {
  els.line.disabled = !enabled;
  els.btnRun.disabled = !enabled;
  els.btnStop.disabled = !enabled;
  els.btnSave.disabled = !enabled || !store || saveInFlight;
  els.btnSaveAs.disabled = !enabled || !store || saveInFlight;
  els.btnDownload.disabled = !enabled || saveInFlight;
  els.btnFileIn.disabled = !enabled;
}

function showNotice(text, { action = null, alt = null } = {}) {
  els.noticeText.textContent = text;
  if (action) {
    els.noticeAction.textContent = action.label;
    els.noticeAction.hidden = false;
    els.noticeAction.onclick = () => {
      hideNotice();
      action.onClick();
    };
  } else {
    els.noticeAction.hidden = true;
    els.noticeAction.onclick = null;
  }
  if (alt) {
    els.noticeAlt.textContent = alt.label;
    els.noticeAlt.hidden = false;
    els.noticeAlt.onclick = () => {
      hideNotice();
      alt.onClick();
    };
  } else {
    els.noticeAlt.hidden = true;
    els.noticeAlt.onclick = null;
  }
  els.notice.hidden = false;
}

function hideNotice() {
  els.notice.hidden = true;
}
els.noticeClose.addEventListener('click', hideNotice);

function updateHeaderLinks() {
  els.activeSlotName.textContent = runningSlot ? runningSlot.name : currentLabel;
  if (runningSlot && runningSlot.kind === 'morphic') {
    els.linkWorld.href = `./world.html?slot=${encodeURIComponent(runningSlot.id)}`;
  } else {
    els.linkWorld.href = './world.html';
  }
}

function syncUrl(choice) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('slot');
    url.searchParams.delete('fresh');
    if (choice.slot) url.searchParams.set('slot', choice.slot);
    else if (choice.fresh) url.searchParams.set('fresh', choice.fresh);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch {
    // ignore
  }
}

function appendTerminal(text, cls = '') {
  if (!text) return;
  const span = document.createElement('span');
  if (cls) span.className = cls;
  span.textContent = text;
  els.term.appendChild(span);
  while (els.term.childNodes.length > 4000) {
    els.term.removeChild(els.term.firstChild);
  }
  els.term.scrollTop = els.term.scrollHeight;
}

driver.on('stdout', (text) => appendTerminal(text));
driver.on('stderr', (text) => appendTerminal(text, 'chunk-err'));
driver.on('exit', ({ code }) => {
  setStatus('exited', `Exited (${code})`);
  setControlsEnabled(false);
  appendTerminal(`\n[Self VM exited with code ${code}]\n`, 'chunk-sys');
  showNotice(`Self VM exited with status ${code}.`, {
    action: { label: 'Restart', onClick: () => restartCurrent() },
  });
});
driver.on('error', ({ message }) => {
  setStatus('error', 'Error');
  setControlsEnabled(false);
  appendTerminal(`\n[VM Error: ${message}]\n`, 'chunk-err');
  showNotice(`VM error: ${message}`, {
    action: { label: 'Restart', onClick: () => restartCurrent() },
  });
});

const snapshotsDialog = createSnapshotsDialog({
  page: 'console',
  store: () => store,
  manifest: () => manifest,
  running: () => runningSlot?.id || null,
  onOpen: async (choice) => {
    await startChoice(choice);
    return true;
  },
  onOpenFile: () => els.fileOpenSnap.click(),
  onDeleteRunning: async () => {
    runningSlot = null;
    currentChoice = { fresh: currentKind };
    syncUrl({});
    updateHeaderLinks();
  },
  onChange: async () => {
    if (runningSlot && store) {
      const freshMeta = await store.get(runningSlot.id).catch(() => null);
      if (freshMeta) {
        // Keep our local rev so cross-tab overwrite conflict detection still fires on Save
        runningSlot = { ...freshMeta, rev: runningSlot.rev };
      } else {
        runningSlot = null;
        currentChoice = { fresh: currentKind };
        syncUrl({});
      }
      updateHeaderLinks();
    }
  },
  refocus: () => {
    if (!els.line.disabled) els.line.focus();
  },
});

els.btnSnapshots.addEventListener('click', () => snapshotsDialog.open());

const PAGE_BUILD = '@BUILD@';

async function bootWithBytes(snapshotBytes, { label, kind, origin, slotMeta = null, preserveNotice = false }) {
  if (!preserveNotice) hideNotice();
  setControlsEnabled(false);
  setStatus('starting', `Booting ${label}…`);
  els.term.textContent = '';
  appendTerminal(`[Loading ${label} (${(snapshotBytes.byteLength / 1048576).toFixed(2)} MiB)…]\n`, 'chunk-sys');

  const vmBuild = PAGE_BUILD !== '@' + 'BUILD@' ? PAGE_BUILD : manifest?.buildId || '';
  await driver.start({
    snapshotBytes,
    buildId: vmBuild,
    jsUrl: `./SelfWeb.js${vmBuild ? `?v=${encodeURIComponent(vmBuild)}` : ''}`,
    wasmUrl: `./SelfWeb.wasm${vmBuild ? `?v=${encodeURIComponent(vmBuild)}` : ''}`,
  });

  runningSlot = slotMeta;
  currentKind = kind;
  currentLabel = label;
  currentOrigin = origin;
  updateHeaderLinks();
  setStatus('running', 'Running');
  setControlsEnabled(true);
  els.line.focus();
}

async function startChoice(choice) {
  try {
    if (choice.slot) {
      if (!store) {
        snapshotsDialog.open('Browser storage is unavailable here.');
        return;
      }
      setStatus('loading', 'Opening saved snapshot…');
      const loaded = await store.load(choice.slot);
      if (!loaded) {
        snapshotsDialog.open('That saved snapshot is not in this browser.');
        await startChoice({ fresh: 'core' });
        return;
      }
      currentChoice = { slot: loaded.meta.id };
      lastUploadedBytes = null;
      await store.setLast('console', loaded.meta.id).catch(() => {});
      syncUrl(currentChoice);
      await bootWithBytes(loaded.bytes, {
        label: loaded.meta.name,
        kind: loaded.meta.kind || 'core',
        origin: loaded.meta.origin || 'saved',
        slotMeta: loaded.meta,
      });
      return;
    }

    if (choice.file && choice.bytes) {
      currentChoice = { file: choice.file };
      lastUploadedBytes = choice.bytes;
      syncUrl({});
      const kind = /morphic/i.test(choice.file) ? 'morphic' : 'core';
      await bootWithBytes(choice.bytes, {
        label: choice.file,
        kind,
        origin: `upload:${choice.file}`,
        slotMeta: null,
      });
      return;
    }

    const freshId = choice.fresh || 'core';
    const entry = pickSnapshot(manifest, freshId);
    if (!entry) throw new Error('No snapshot listed in manifest.json');

    currentChoice = { fresh: entry.id };
    lastUploadedBytes = null;
    syncUrl(currentChoice);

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

    await bootWithBytes(bytes, {
      label: entry.name || entry.fileName,
      kind: entry.id === 'morphic' ? 'morphic' : 'core',
      origin: `fresh:${entry.id}`,
      slotMeta: null,
    });
  } catch (err) {
    setStatus('error', 'Boot failed');
    appendTerminal(`[Boot error: ${err?.message || err}]\n`, 'chunk-err');
    showNotice(`Could not start snapshot: ${err?.message || err}`);
  }
}

async function restartCurrent() {
  if (runningSlot) {
    await startChoice({ slot: runningSlot.id });
  } else if (currentChoice.file && lastUploadedBytes) {
    await startChoice({ file: currentChoice.file, bytes: lastUploadedBytes });
  } else {
    await startChoice({ fresh: currentChoice.fresh || 'core' });
  }
}

async function persistSnapshot({ saveAs = false, download = false } = {}) {
  if (saveInFlight || !driver.running) return;

  let chosenName = null;
  if (saveAs) {
    const suggested = runningSlot ? `${runningSlot.name} copy` : formatAutoSlotName(currentKind);
    const input = window.prompt('Save snapshot in this browser as:', suggested);
    if (input === null) return;
    chosenName = input.trim().slice(0, 200);
    if (!chosenName) return;
  }

  saveInFlight = true;
  setControlsEnabled(true);
  setStatus('saving', 'Saving…');

  try {
    const bytes = await driver.saveSnapshot();
    const mb = (bytes.byteLength / 1048576).toFixed(2);
    let downloadName = sanitizeDownloadFilename(runningSlot?.name || currentLabel);

    if (store && !download) {
      const saveOpts = saveAs || !runningSlot
        ? {
            name: chosenName || formatAutoSlotName(currentKind),
            kind: currentKind,
            origin: saveAs && runningSlot ? `save-as:${runningSlot.id}` : currentOrigin,
            build: manifest?.buildId || '',
            page: 'console',
          }
        : {
            id: runningSlot.id,
            expectRev: runningSlot.rev,
            kind: runningSlot.kind || currentKind,
            build: manifest?.buildId || '',
            page: 'console',
          };

      let res = await store.save(bytes, saveOpts);
      if (res.conflict) {
        if (res.deleted) {
          res = await store.save(bytes, {
            name: runningSlot.name,
            kind: runningSlot.kind || currentKind,
            origin: runningSlot.origin || currentOrigin,
            build: manifest?.buildId || '',
            page: 'console',
          });
        } else {
          const overwrite = window.confirm(
            `'${runningSlot.name}' was saved in another tab since you opened it. Click OK to overwrite it, or Cancel to save as a new copy.`
          );
          res = overwrite
            ? await store.save(bytes, { ...saveOpts, expectRev: undefined })
            : await store.save(bytes, {
                name: `${runningSlot.name} (copy)`,
                kind: runningSlot.kind || currentKind,
                origin: `save-as:${runningSlot.id}`,
                build: manifest?.buildId || '',
                page: 'console',
              });
        }
      }

      if (!res.conflict && res.meta) {
        runningSlot = res.meta;
        currentChoice = { slot: res.meta.id };
        downloadName = sanitizeDownloadFilename(res.meta.name);
        syncUrl(currentChoice);
        updateHeaderLinks();
        appendTerminal(`[Saved '${res.meta.name}' (${mb} MiB) in browser storage]\n`, 'chunk-sys');
      }
    }

    if (download) {
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    setStatus('running', 'Running');
  } catch (err) {
    setStatus('running', 'Running');
    appendTerminal(`[Save failed: ${err?.message || err}]\n`, 'chunk-err');
    showNotice(`Save failed: ${err?.message || err}`);
  } finally {
    saveInFlight = false;
    setControlsEnabled(driver.running);
  }
}

function submitExpression(raw) {
  const trimmed = raw.trim();
  if (!trimmed || !driver.running) return;
  history.push(trimmed);
  historyIdx = history.length;
  const line = trimmed.endsWith('.') ? trimmed : `${trimmed}.`;
  appendTerminal(`${line}\n`, 'chunk-echo');
  driver.sendStdin(`${line}\n`);
}

function autoSizeEntry() {
  els.line.style.height = 'auto';
  els.line.style.height = `${Math.min(els.line.scrollHeight, 180)}px`;
}
els.line.addEventListener('input', autoSizeEntry);

els.entry.addEventListener('submit', (ev) => {
  ev.preventDefault();
  submitExpression(els.line.value);
  els.line.value = '';
  autoSizeEntry();
  els.line.focus();
});

function recallHistory(dir) {
  if (history.length === 0) return;
  if (dir < 0) {
    if (historyIdx > 0) historyIdx--;
    els.line.value = history[historyIdx] || '';
  } else if (historyIdx < history.length - 1) {
    historyIdx++;
    els.line.value = history[historyIdx] || '';
  } else {
    historyIdx = history.length;
    els.line.value = '';
  }
  autoSizeEntry();
  els.line.focus();
}

els.histUp.addEventListener('click', () => recallHistory(-1));
els.histDown.addEventListener('click', () => recallHistory(1));

els.line.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault();
    submitExpression(els.line.value);
    els.line.value = '';
    autoSizeEntry();
  } else if (ev.key === 'Escape') {
    ev.preventDefault();
    appendTerminal('\n[^C SIGINT sent]\n', 'chunk-sys');
    driver.interrupt();
  } else if (ev.key === 'ArrowUp' && !els.line.value.includes('\n')) {
    ev.preventDefault();
    recallHistory(-1);
  } else if (ev.key === 'ArrowDown' && !els.line.value.includes('\n')) {
    ev.preventDefault();
    recallHistory(1);
  } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'l') {
    ev.preventDefault();
    els.term.textContent = '';
  }
});

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    const expr = chip.getAttribute('data-expr');
    if (expr) submitExpression(expr);
  });
}

els.btnStop.addEventListener('click', () => {
  appendTerminal('\n[^C SIGINT sent]\n', 'chunk-sys');
  driver.interrupt();
});
els.btnRestart.addEventListener('click', () => restartCurrent());
els.btnSave.addEventListener('click', () => persistSnapshot({ saveAs: false, download: false }));
els.btnSaveAs.addEventListener('click', () => persistSnapshot({ saveAs: true, download: false }));
els.btnDownload.addEventListener('click', () => persistSnapshot({ saveAs: false, download: true }));
els.btnClear.addEventListener('click', () => {
  els.term.textContent = '';
  els.line.focus();
});

async function openLocalSnapshotFile(file) {
  if (!file) return;
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (file.name.endsWith('.gz')) {
    setStatus('loading', 'Decompressing…');
    bytes = await gunzipBytes(bytes);
  }
  await startChoice({ file: file.name, bytes });
}

async function fileInLocalScripts(files) {
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    appendTerminal(`[Filing in ${file.name}…]\n`, 'chunk-sys');
    await driver.fileIn(file.name, bytes);
  }
}

els.btnOpen.addEventListener('click', () => els.fileOpenSnap.click());
els.fileOpenSnap.addEventListener('change', async () => {
  const file = els.fileOpenSnap.files?.[0];
  els.fileOpenSnap.value = '';
  if (file) await openLocalSnapshotFile(file);
});

els.btnFileIn.addEventListener('click', () => els.fileInSelf.click());
els.fileInSelf.addEventListener('change', async () => {
  const files = [...(els.fileInSelf.files || [])];
  els.fileInSelf.value = '';
  if (files.length) await fileInLocalScripts(files);
});

// Drag & drop support for .snap / .snap.gz / .self files
let dragDepth = 0;
window.addEventListener('dragenter', (ev) => {
  if (!ev.dataTransfer?.types?.includes('Files')) return;
  ev.preventDefault();
  dragDepth++;
  els.drop.hidden = false;
});
window.addEventListener('dragover', (ev) => {
  if (!ev.dataTransfer?.types?.includes('Files')) return;
  ev.preventDefault();
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) els.drop.hidden = true;
});
window.addEventListener('drop', async (ev) => {
  ev.preventDefault();
  dragDepth = 0;
  els.drop.hidden = true;
  const files = [...(ev.dataTransfer?.files || [])];
  if (!files.length) return;
  const snapFile = files.find((f) => /\.snap(\.gz)?$/i.test(f.name));
  if (snapFile) {
    await openLocalSnapshotFile(snapFile);
    return;
  }
  const scripts = files.filter((f) => /\.(self|txt)$/i.test(f.name));
  if (scripts.length && driver.running) {
    await fileInLocalScripts(scripts);
  }
});

async function init() {
  try {
    setStatus('loading', 'Fetching manifest…');
    const [m, st] = await Promise.all([
      loadManifest('./manifest.json'),
      openStore({
        onBlocked: () => showNotice('Close other Self tabs to finish upgrading browser storage.'),
      }),
    ]);
    manifest = m;
    store = st;
    if (manifest?.buildId) {
      els.buildInfo.textContent = `build ${manifest.buildId}`;
    }

    const params = new URLSearchParams(window.location.search);
    const reqSlot = params.get('slot');
    const reqFresh = params.get('fresh');

    if (reqSlot && isValidSlotId(reqSlot)) {
      await startChoice({ slot: reqSlot });
    } else if (reqFresh) {
      await startChoice({ fresh: reqFresh });
    } else if (store) {
      const last = await store.last('console').catch(() => null);
      if (last) await startChoice({ slot: last.id });
      else await startChoice({ fresh: 'core' });
    } else {
      await startChoice({ fresh: 'core' });
    }
  } catch (err) {
    setStatus('error', 'Boot failed');
    appendTerminal(`[Boot error: ${err?.message || err}]\n`, 'chunk-err');
    showNotice(`Boot failed: ${err?.message || err}`);
  }
}

init();
