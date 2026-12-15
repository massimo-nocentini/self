// world.js - Pharo-style Self Morphic (UI2) browser desktop controller.

import { fetchSnapshot, gunzipBytes, loadManifest, pickSnapshot } from './catalog.js?v=@BUILD@';
import { WebDisplayRenderer } from './display-renderer.js?v=@BUILD@';
import {
  encodeModifiers,
  EVT_EXPOSE,
  EVT_KEY_DOWN,
  EVT_KEY_UP,
  EVT_LEFT_DOWN,
  EVT_LEFT_UP,
  EVT_MIDDLE_DOWN,
  EVT_MIDDLE_UP,
  EVT_MOTION,
  EVT_RIGHT_DOWN,
  EVT_RIGHT_UP,
  EVT_WHEEL_X,
  EVT_WHEEL_Y,
  mapKeyEvent,
  resolveSelfButton,
} from './keymap.js?v=@BUILD@';
import { createSnapshotsDialog } from './snapshots.js?v=@BUILD@';
import { bindThemeButton } from './theme.js?v=@BUILD@';
import { SelfVMDriver } from './vm-driver.js?v=@BUILD@';
import {
  canOpenInPage,
  formatAutoSlotName,
  isValidSlotId,
  openStore,
  sanitizeDownloadFilename,
} from './vm-storage.js?v=@BUILD@';

const els = {
  stage: document.getElementById('stage'),
  canvas: document.getElementById('world-canvas'),
  overlay: document.getElementById('overlay'),
  overlayTitle: document.getElementById('overlay-title'),
  overlaySub: document.getElementById('overlay-sub'),
  track: document.getElementById('track'),
  fill: document.getElementById('fill'),
  status: document.getElementById('status'),
  statusText: document.getElementById('status-text'),
  statusLive: document.getElementById('status-live'),
  activeSlotName: document.getElementById('active-slot-name'),
  linkConsole: document.getElementById('link-console'),
  btnStop: document.getElementById('btn-stop'),
  btnSave: document.getElementById('btn-save'),
  btnSaveAs: document.getElementById('btn-save-as'),
  btnDownload: document.getElementById('btn-download'),
  btnOpen: document.getElementById('btn-open'),
  btnFileIn: document.getElementById('btn-filein'),
  btnSnapshots: document.getElementById('btn-snapshots'),
  btnDrawer: document.getElementById('btn-drawer'),
  btnTheme: document.getElementById('btn-theme'),
  themeLabel: document.getElementById('theme-label'),
  fileOpenSnap: document.getElementById('file-open-snap'),
  fileInSelf: document.getElementById('file-in-self'),
  drawer: document.getElementById('console-drawer'),
  consoleLog: document.getElementById('console-log'),
  consoleInput: document.getElementById('console-input'),
  btnEval: document.getElementById('btn-eval'),
  notice: document.getElementById('notice'),
  noticeText: document.getElementById('notice-text'),
  noticeAction: document.getElementById('notice-action'),
  noticeAlt: document.getElementById('notice-alt'),
  noticeClose: document.getElementById('notice-close'),
  drop: document.getElementById('drop'),
};

bindThemeButton(els.btnTheme, els.themeLabel);

const driver = new SelfVMDriver({ workerUrl: './vm-worker.js?v=@BUILD@' });
let displayWorker = null;
let fallbackRenderer = null;
let manifest = null;
let store = null;
let runningSlot = null;
let currentChoice = { fresh: 'morphic' };
let currentLabel = 'Self Morphic';
let currentOrigin = 'fresh:morphic';
let lastUploadedBytes = null;
let activeButton = -1;
let lastClipboardText = '';
let saveInFlight = false;

function setStatus(state, text) {
  els.status.dataset.state = state;
  els.statusText.textContent = text;
  els.statusLive.textContent = text;
}

function setProgress(pct = null) {
  if (pct === null || pct === undefined) {
    els.track.classList.add('indefinite');
    els.fill.style.width = '';
  } else {
    els.track.classList.remove('indefinite');
    els.fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }
}

function setControlsEnabled(enabled) {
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
  if (runningSlot) {
    els.linkConsole.href = `./index.html?slot=${encodeURIComponent(runningSlot.id)}`;
  } else {
    els.linkConsole.href = './index.html';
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

function logConsole(text) {
  if (!text) return;
  els.consoleLog.textContent += text;
  if (els.consoleLog.textContent.length > 60000) {
    els.consoleLog.textContent = els.consoleLog.textContent.slice(-40000);
  }
  els.consoleLog.scrollTop = els.consoleLog.scrollHeight;
}

// Use clientWidth/clientHeight (inside the 1px stage border) so CSS width/height
// match the HiDPI backing buffer 1:1 with zero subpixel stretching.
function getViewportSize() {
  const cw = els.stage.clientWidth;
  const ch = els.stage.clientHeight;
  return {
    width: Math.max(320, Math.floor(cw || window.innerWidth || 1280)),
    height: Math.max(240, Math.floor(ch || window.innerHeight - 60 || 760)),
    dpr: Math.min(window.devicePixelRatio || 1, 4),
  };
}

function applyCanvasCSSSize(width, height) {
  els.canvas.style.width = `${width}px`;
  els.canvas.style.height = `${height}px`;
}

function initDisplayRenderer() {
  const { width, height, dpr } = getViewportSize();
  applyCanvasCSSSize(width, height);
  if (typeof els.canvas.transferControlToOffscreen === 'function' && typeof Worker !== 'undefined') {
    try {
      const offscreen = els.canvas.transferControlToOffscreen();
      displayWorker = new Worker('./display-worker.js?v=@BUILD@', { type: 'module' });
      displayWorker.onmessage = (ev) => {
        if (ev.data?.type === 'frame') {
          els.overlay.classList.add('hidden');
        }
      };
      displayWorker.postMessage({ type: 'init', canvas: offscreen, width, height, dpr }, [offscreen]);
      return;
    } catch {
      displayWorker = null;
    }
  }
  fallbackRenderer = new WebDisplayRenderer(els.canvas);
  fallbackRenderer.resize(width, height, dpr);
}

function sendResize({ forceExpose = false } = {}) {
  const { width, height, dpr } = getViewportSize();
  applyCanvasCSSSize(width, height);
  if (displayWorker) {
    displayWorker.postMessage({ type: 'resize', width, height, dpr });
  } else if (fallbackRenderer) {
    fallbackRenderer.resize(width, height, dpr);
  }
  if (driver.running) {
    driver.sendDisplayResize(width, height, dpr);
    if (forceExpose) {
      driver.sendDisplayEvent({ type: EVT_EXPOSE, x: 0, y: 0, code: 0, mods: 0, ch: 0, ts: 0 });
    }
  }
}

let dprMediaQuery = null;
function watchDevicePixelRatio() {
  if (typeof window.matchMedia !== 'function') return;
  if (dprMediaQuery) dprMediaQuery.onchange = null;
  dprMediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
  dprMediaQuery.onchange = () => {
    watchDevicePixelRatio();
    sendResize({ forceExpose: true });
  };
}
watchDevicePixelRatio();

driver.on('stdout', (text) => logConsole(text));
driver.on('stderr', (text) => logConsole(text));
driver.on('displayCommands', (buffer) => {
  if (displayWorker) {
    displayWorker.postMessage({ type: 'commands', buffer }, [buffer]);
  } else if (fallbackRenderer) {
    const stats = fallbackRenderer.replay(buffer);
    if (stats.sawFlush) els.overlay.classList.add('hidden');
  }
});
driver.on('clipboardWrite', (text) => {
  lastClipboardText = text || '';
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(lastClipboardText).catch(() => {});
  }
});
driver.on('exit', ({ code }) => {
  setStatus('exited', `Exited (${code})`);
  setControlsEnabled(false);
  showNotice(`Self Morphic VM exited with status ${code}.`, {
    action: { label: 'Restart', onClick: () => restartCurrent() },
  });
});
driver.on('error', ({ message }) => {
  setStatus('error', 'Error');
  setControlsEnabled(false);
  els.overlayTitle.textContent = 'Self Morphic VM Error';
  els.overlaySub.textContent = message;
  els.overlay.classList.remove('hidden');
});

const snapshotsDialog = createSnapshotsDialog({
  page: 'world',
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
    currentChoice = { fresh: 'morphic' };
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
        currentChoice = { fresh: 'morphic' };
        syncUrl({});
      }
      updateHeaderLinks();
    }
  },
  refocus: () => els.canvas.focus(),
});

els.btnSnapshots.addEventListener('click', () => snapshotsDialog.open());

function canvasPoint(ev) {
  const rect = els.canvas.getBoundingClientRect();
  return {
    x: Math.round(ev.clientX - rect.left),
    y: Math.round(ev.clientY - rect.top),
  };
}

els.canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

els.canvas.addEventListener('pointerdown', (ev) => {
  els.canvas.focus();
  els.canvas.setPointerCapture?.(ev.pointerId);
  const { x, y } = canvasPoint(ev);
  const btn = resolveSelfButton(ev);
  activeButton = btn;
  const type = btn === 0 ? EVT_LEFT_DOWN : btn === 1 ? EVT_MIDDLE_DOWN : EVT_RIGHT_DOWN;
  driver.sendDisplayEvent({
    type,
    x,
    y,
    code: btn,
    mods: encodeModifiers(ev),
    ch: 0,
    ts: Math.round(ev.timeStamp) & 0x3fffffff,
  });
});

els.canvas.addEventListener('pointerup', (ev) => {
  const { x, y } = canvasPoint(ev);
  const btn = activeButton >= 0 ? activeButton : resolveSelfButton(ev);
  activeButton = -1;
  const type = btn === 0 ? EVT_LEFT_UP : btn === 1 ? EVT_MIDDLE_UP : EVT_RIGHT_UP;
  driver.sendDisplayEvent({
    type,
    x,
    y,
    code: btn,
    mods: encodeModifiers(ev),
    ch: 0,
    ts: Math.round(ev.timeStamp) & 0x3fffffff,
  });
});

els.canvas.addEventListener('pointermove', (ev) => {
  const { x, y } = canvasPoint(ev);
  driver.sendDisplayEvent({
    type: EVT_MOTION,
    x,
    y,
    code: 0,
    mods: encodeModifiers(ev),
    ch: 0,
    ts: Math.round(ev.timeStamp) & 0x3fffffff,
  });
});

els.canvas.addEventListener(
  'wheel',
  (ev) => {
    ev.preventDefault();
    const { x, y } = canvasPoint(ev);
    const dy = Math.round(ev.deltaY);
    const dx = Math.round(ev.deltaX);
    if (dy !== 0) {
      driver.sendDisplayEvent({
        type: EVT_WHEEL_Y,
        x,
        y,
        code: dy,
        mods: encodeModifiers(ev),
        ch: 0,
        ts: Math.round(ev.timeStamp) & 0x3fffffff,
      });
    } else if (dx !== 0) {
      driver.sendDisplayEvent({
        type: EVT_WHEEL_X,
        x,
        y,
        code: dx,
        mods: encodeModifiers(ev),
        ch: 0,
        ts: Math.round(ev.timeStamp) & 0x3fffffff,
      });
    }
  },
  { passive: false }
);

els.canvas.addEventListener('keydown', (ev) => {
  if (snapshotsDialog.isOpen) return;
  if (ev.key === 'Tab' || ev.key.startsWith('Arrow') || ev.key === 'Backspace') {
    ev.preventDefault();
  }
  const mapped = mapKeyEvent(ev);
  driver.sendDisplayEvent({
    type: EVT_KEY_DOWN,
    x: 0,
    y: 0,
    code: mapped.code,
    mods: mapped.mods,
    ch: mapped.ch,
    ts: Math.round(ev.timeStamp) & 0x3fffffff,
  });
});

els.canvas.addEventListener('keyup', (ev) => {
  if (snapshotsDialog.isOpen) return;
  const mapped = mapKeyEvent(ev);
  driver.sendDisplayEvent({
    type: EVT_KEY_UP,
    x: 0,
    y: 0,
    code: mapped.code,
    mods: mapped.mods,
    ch: mapped.ch,
    ts: Math.round(ev.timeStamp) & 0x3fffffff,
  });
});

// Guard clipboard hooks so dialogs and inputs retain normal copy/paste
window.addEventListener('paste', (ev) => {
  if (snapshotsDialog.isOpen || document.activeElement !== els.canvas) return;
  const text = ev.clipboardData?.getData('text/plain');
  if (typeof text === 'string' && text.length > 0) {
    lastClipboardText = text;
    driver.setClipboard(text);
  }
});

window.addEventListener('copy', (ev) => {
  if (snapshotsDialog.isOpen || document.activeElement !== els.canvas) return;
  if (lastClipboardText && ev.clipboardData) {
    ev.clipboardData.setData('text/plain', lastClipboardText);
    ev.preventDefault();
  }
});

if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => sendResize()).observe(els.stage);
} else {
  window.addEventListener('resize', () => sendResize());
}

els.btnDrawer.addEventListener('click', () => {
  els.drawer.classList.toggle('open');
  sendResize();
});

els.btnStop.addEventListener('click', () => {
  driver.interrupt();
  logConsole('\n[^C SIGINT sent]\n');
});

function runConsoleExpr() {
  const raw = els.consoleInput.value.trim();
  if (!raw || !driver.running) return;
  const line = raw.endsWith('.') ? raw : `${raw}.`;
  driver.sendStdin(`${line}\n`);
  els.consoleInput.value = '';
}
els.btnEval.addEventListener('click', runConsoleExpr);
els.consoleInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    runConsoleExpr();
  }
});

const PAGE_BUILD = '@BUILD@';

async function bootWithBytes(snapshotBytes, { label, origin, slotMeta = null, preserveNotice = false }) {
  if (!preserveNotice) hideNotice();
  setControlsEnabled(false);
  els.overlay.classList.remove('hidden');
  els.overlayTitle.textContent = `Starting ${label}…`;
  els.overlaySub.textContent = `${(snapshotBytes.byteLength / 1048576).toFixed(2)} MiB`;
  setProgress(null);
  setStatus('starting', 'Starting…');

  const vmBuild = PAGE_BUILD !== '@' + 'BUILD@' ? PAGE_BUILD : manifest?.buildId || '';
  await driver.start({
    snapshotBytes,
    buildId: vmBuild,
    jsUrl: `./SelfWeb.js${vmBuild ? `?v=${encodeURIComponent(vmBuild)}` : ''}`,
    wasmUrl: `./SelfWeb.wasm${vmBuild ? `?v=${encodeURIComponent(vmBuild)}` : ''}`,
  });

  runningSlot = slotMeta;
  currentLabel = label;
  currentOrigin = origin;
  updateHeaderLinks();

  const { width, height, dpr } = getViewportSize();
  applyCanvasCSSSize(width, height);
  driver.sendDisplayResize(width, height, dpr);
  driver.sendDisplayEvent({ type: EVT_EXPOSE, x: 0, y: 0, code: 0, mods: 0, ch: 0, ts: 0 });
  driver.sendStdin('webGlobals openDesktop.\n');

  setStatus('running', 'Running');
  setControlsEnabled(true);
  els.canvas.focus();
}

async function startChoice(choice) {
  try {
    if (choice.slot) {
      if (!store) {
        snapshotsDialog.open('Browser storage is unavailable here.');
        return;
      }
      els.overlay.classList.remove('hidden');
      els.overlayTitle.textContent = 'Opening saved snapshot…';
      els.overlaySub.textContent = '';
      setProgress(null);
      setStatus('loading', 'Opening…');

      const loaded = await store.load(choice.slot);
      if (!loaded) {
        snapshotsDialog.open('That saved snapshot is not in this browser.');
        await startChoice({ fresh: 'morphic' });
        return;
      }
      if (!canOpenInPage(loaded.meta.kind, 'world')) {
        await startChoice({ fresh: 'morphic' });
        showNotice(`'${loaded.meta.name}' is a Core Console snapshot (no Morphic UI2).`, {
          action: {
            label: 'Open in Console',
            onClick: () => {
              window.location.href = `./index.html?slot=${encodeURIComponent(loaded.meta.id)}`;
            },
          },
        });
        return;
      }

      currentChoice = { slot: loaded.meta.id };
      lastUploadedBytes = null;
      await store.setLast('world', loaded.meta.id).catch(() => {});
      syncUrl(currentChoice);
      await bootWithBytes(loaded.bytes, {
        label: loaded.meta.name,
        origin: loaded.meta.origin || 'saved',
        slotMeta: loaded.meta,
      });
      return;
    }

    if (choice.file && choice.bytes) {
      currentChoice = { file: choice.file };
      lastUploadedBytes = choice.bytes;
      syncUrl({});
      await bootWithBytes(choice.bytes, {
        label: choice.file,
        origin: `upload:${choice.file}`,
        slotMeta: null,
      });
      return;
    }

    const entry = pickSnapshot(manifest, 'morphic');
    if (!entry || entry.id !== 'morphic') {
      throw new Error('Self-morphic.snap is not staged in manifest.json');
    }
    currentChoice = { fresh: 'morphic' };
    lastUploadedBytes = null;
    syncUrl(currentChoice);

    els.overlay.classList.remove('hidden');
    els.overlayTitle.textContent = 'Loading Self Morphic World…';
    setStatus('loading', 'Downloading…');

    const bytes = await fetchSnapshot(entry, {
      buildId: manifest.buildId,
      onProgress: ({ phase, loaded, total }) => {
        if (phase === 'download') {
          const pct = total ? Math.round((loaded / total) * 100) : null;
          setProgress(pct);
          els.overlaySub.textContent = total
            ? `Downloading ${entry.fileName} (${pct}%)…`
            : `Downloading ${(loaded / 1048576).toFixed(1)} MiB…`;
        } else if (phase === 'inflate') {
          setProgress(null);
          els.overlaySub.textContent = 'Decompressing snapshot…';
        }
      },
    });

    await bootWithBytes(bytes, {
      label: entry.name || entry.fileName,
      origin: 'fresh:morphic',
      slotMeta: null,
    });
  } catch (err) {
    setStatus('error', 'Failed');
    els.overlayTitle.textContent = 'Could not start Morphic World';
    els.overlaySub.textContent = err?.message || String(err);
    els.overlay.classList.remove('hidden');
  }
}

async function restartCurrent() {
  if (runningSlot) {
    await startChoice({ slot: runningSlot.id });
  } else if (currentChoice.file && lastUploadedBytes) {
    await startChoice({ file: currentChoice.file, bytes: lastUploadedBytes });
  } else {
    await startChoice({ fresh: 'morphic' });
  }
}

async function persistSnapshot({ saveAs = false, download = false } = {}) {
  if (saveInFlight || !driver.running) return;

  let chosenName = null;
  if (saveAs) {
    const suggested = runningSlot ? `${runningSlot.name} copy` : formatAutoSlotName('morphic');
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
            name: chosenName || formatAutoSlotName('morphic'),
            kind: 'morphic',
            origin: saveAs && runningSlot ? `save-as:${runningSlot.id}` : currentOrigin,
            build: manifest?.buildId || '',
            page: 'world',
          }
        : {
            id: runningSlot.id,
            expectRev: runningSlot.rev,
            kind: 'morphic',
            build: manifest?.buildId || '',
            page: 'world',
          };

      let res = await store.save(bytes, saveOpts);
      if (res.conflict) {
        if (res.deleted) {
          res = await store.save(bytes, {
            name: runningSlot.name,
            kind: 'morphic',
            origin: runningSlot.origin || currentOrigin,
            build: manifest?.buildId || '',
            page: 'world',
          });
        } else {
          const overwrite = window.confirm(
            `'${runningSlot.name}' was saved in another tab since you opened it. Click OK to overwrite it, or Cancel to save as a new copy.`
          );
          res = overwrite
            ? await store.save(bytes, { ...saveOpts, expectRev: undefined })
            : await store.save(bytes, {
                name: `${runningSlot.name} (copy)`,
                kind: 'morphic',
                origin: `save-as:${runningSlot.id}`,
                build: manifest?.buildId || '',
                page: 'world',
              });
        }
      }

      if (!res.conflict && res.meta) {
        runningSlot = res.meta;
        currentChoice = { slot: res.meta.id };
        downloadName = sanitizeDownloadFilename(res.meta.name);
        syncUrl(currentChoice);
        updateHeaderLinks();
        showNotice(`Saved '${res.meta.name}' (${mb} MiB) in this browser.`);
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
    showNotice(`Save failed: ${err?.message || err}`);
    logConsole(`[Save failed: ${err?.message || err}]\n`);
  } finally {
    saveInFlight = false;
    setControlsEnabled(driver.running);
    els.canvas.focus();
  }
}

els.btnSave.addEventListener('click', () => persistSnapshot({ saveAs: false, download: false }));
els.btnSaveAs.addEventListener('click', () => persistSnapshot({ saveAs: true, download: false }));
els.btnDownload.addEventListener('click', () => persistSnapshot({ saveAs: false, download: true }));

async function openLocalSnapshotFile(file) {
  if (!file) return;
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (file.name.endsWith('.gz')) {
    els.overlay.classList.remove('hidden');
    els.overlayTitle.textContent = 'Decompressing snapshot…';
    bytes = await gunzipBytes(bytes);
  }
  await startChoice({ file: file.name, bytes });
}

async function fileInLocalScripts(files) {
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    logConsole(`[Filing in ${file.name}…]\n`);
    await driver.fileIn(file.name, bytes);
  }
  showNotice(`Filed in ${files.map((f) => f.name).join(', ')}.`);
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
  initDisplayRenderer();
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

    const params = new URLSearchParams(window.location.search);
    const reqSlot = params.get('slot');
    const reqFresh = params.get('fresh');

    if (reqSlot && isValidSlotId(reqSlot)) {
      await startChoice({ slot: reqSlot });
    } else if (reqFresh) {
      await startChoice({ fresh: 'morphic' });
    } else if (store) {
      const last = await store.last('world').catch(() => null);
      if (last) await startChoice({ slot: last.id });
      else await startChoice({ fresh: 'morphic' });
    } else {
      await startChoice({ fresh: 'morphic' });
    }
  } catch (err) {
    setStatus('error', 'Failed');
    els.overlayTitle.textContent = 'Could not start Morphic World';
    els.overlaySub.textContent = err?.message || String(err);
  }
}

init();
