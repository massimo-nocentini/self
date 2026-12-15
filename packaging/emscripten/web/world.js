// world.js - Self Morphic (UI2) browser desktop page controller.

import { fetchSnapshot, loadManifest, pickSnapshot } from './catalog.js';
import { WebDisplayRenderer } from './display-renderer.js';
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
} from './keymap.js';
import { SelfVMDriver } from './vm-driver.js';
import { deleteSnapshot, loadSnapshot, saveSnapshot } from './vm-storage.js';

const SAVED_KEY = 'morphic-user-snap';

const els = {
  stage: document.getElementById('stage'),
  canvas: document.getElementById('world-canvas'),
  overlay: document.getElementById('overlay'),
  overlayTitle: document.getElementById('overlay-title'),
  overlaySub: document.getElementById('overlay-sub'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  btnConsole: document.getElementById('btn-console'),
  btnSave: document.getElementById('btn-save'),
  btnDownload: document.getElementById('btn-download'),
  btnReset: document.getElementById('btn-reset'),
  drawer: document.getElementById('console-drawer'),
  consoleLog: document.getElementById('console-log'),
  consoleInput: document.getElementById('console-input'),
  btnEval: document.getElementById('btn-eval'),
};

const driver = new SelfVMDriver({ workerUrl: './vm-worker.js' });
let displayWorker = null;
let fallbackRenderer = null;
let manifest = null;
let activeButton = -1;
let lastClipboardText = '';
let saveInFlight = false;

function setStatus(state, text) {
  els.statusDot.className = 'dot' + (state === 'ready' ? ' ready' : state === 'error' ? ' error' : '');
  els.statusText.textContent = text;
}

function logConsole(text) {
  if (!text) return;
  els.consoleLog.textContent += text;
  if (els.consoleLog.textContent.length > 60000) {
    els.consoleLog.textContent = els.consoleLog.textContent.slice(-40000);
  }
  els.consoleLog.scrollTop = els.consoleLog.scrollHeight;
}

function getViewportSize() {
  const rect = els.stage.getBoundingClientRect();
  return {
    width: Math.max(320, Math.floor(rect.width || window.innerWidth || 1280)),
    height: Math.max(240, Math.floor(rect.height || window.innerHeight - 44 || 760)),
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
      displayWorker = new Worker('./display-worker.js', { type: 'module' });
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

// Re-render sharply when browser zoom or display DPR changes
let dprMediaQuery = null;
function watchDevicePixelRatio() {
  if (typeof window.matchMedia !== 'function') return;
  if (dprMediaQuery) {
    dprMediaQuery.onchange = null;
  }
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
  setStatus('error', `Exited (${code})`);
  els.btnSave.disabled = true;
  els.btnDownload.disabled = true;
});
driver.on('error', ({ message }) => {
  setStatus('error', 'Error');
  els.overlayTitle.textContent = 'Self Morphic VM Error';
  els.overlaySub.textContent = message;
  els.overlay.classList.remove('hidden');
});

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

// Sync browser clipboard <-> Self VM clipboard (Safari-safe via DOM copy/paste events)
window.addEventListener('paste', (ev) => {
  if (document.activeElement === els.consoleInput) return;
  const text = ev.clipboardData?.getData('text/plain');
  if (typeof text === 'string' && text.length > 0) {
    lastClipboardText = text;
    driver.setClipboard(text);
  }
});

window.addEventListener('copy', (ev) => {
  if (document.activeElement === els.consoleInput) return;
  if (lastClipboardText && ev.clipboardData) {
    ev.clipboardData.setData('text/plain', lastClipboardText);
    ev.preventDefault();
  }
});

if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => sendResize()).observe(els.stage);
} else {
  window.addEventListener('resize', sendResize);
}

els.btnConsole.addEventListener('click', () => {
  els.drawer.classList.toggle('open');
  sendResize();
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

async function persistSnapshot({ download = false } = {}) {
  if (saveInFlight) return;
  saveInFlight = true;
  els.btnSave.disabled = true;
  els.btnDownload.disabled = true;
  try {
    setStatus('loading', 'Saving…');
    const bytes = await driver.saveSnapshot();
    await saveSnapshot(SAVED_KEY, bytes, { name: 'Self-morphic-saved.snap' }).catch(() => false);
    if (download) {
      const blob = new Blob([bytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'Self-morphic-saved.snap';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }
    setStatus('ready', 'Running');
  } catch (err) {
    setStatus('ready', 'Running');
    logConsole(`[Save failed: ${err.message}]\n`);
  } finally {
    saveInFlight = false;
    if (driver.running) {
      els.btnSave.disabled = false;
      els.btnDownload.disabled = false;
    }
  }
}

els.btnSave.addEventListener('click', () => persistSnapshot({ download: false }));
els.btnDownload.addEventListener('click', () => persistSnapshot({ download: true }));
els.btnReset.addEventListener('click', async () => {
  await deleteSnapshot(SAVED_KEY).catch(() => {});
  await bootMorphic({ ignoreSaved: true });
});

async function bootMorphic({ ignoreSaved = false } = {}) {
  try {
    els.overlay.classList.remove('hidden');
    els.overlayTitle.textContent = 'Loading Self Morphic World…';
    setStatus('loading', 'Fetching manifest…');

    manifest = await loadManifest('./manifest.json');
    let snapshotBytes = null;

    if (!ignoreSaved) {
      const saved = await loadSnapshot(SAVED_KEY).catch(() => null);
      if (saved && saved.bytes && saved.bytes.byteLength > 0) {
        snapshotBytes = saved.bytes;
        els.overlaySub.textContent = `Restoring saved snapshot (${(saved.size / 1048576).toFixed(2)} MiB)…`;
      }
    }

    if (!snapshotBytes) {
      const entry = pickSnapshot(manifest, 'morphic');
      if (!entry || entry.id !== 'morphic') {
        throw new Error('Self-morphic.snap is not staged in manifest.json');
      }
      snapshotBytes = await fetchSnapshot(entry, {
        buildId: manifest.buildId,
        onProgress: ({ phase, loaded, total }) => {
          if (phase === 'download') {
            const pct = total ? Math.round((loaded / total) * 100) : 0;
            els.overlaySub.textContent = total
              ? `Downloading ${entry.fileName} (${pct}%)…`
              : `Downloading ${(loaded / 1048576).toFixed(1)} MiB…`;
          } else if (phase === 'inflate') {
            els.overlaySub.textContent = 'Decompressing snapshot…';
          }
        },
      });
    }

    const buildId = manifest.buildId || '';
    els.overlaySub.textContent = 'Starting Self WebAssembly VM…';
    await driver.start({
      snapshotBytes,
      buildId,
      jsUrl: `./SelfWeb.js${buildId ? `?v=${encodeURIComponent(buildId)}` : ''}`,
      wasmUrl: `./SelfWeb.wasm${buildId ? `?v=${encodeURIComponent(buildId)}` : ''}`,
    });

    const { width, height, dpr } = getViewportSize();
    driver.sendDisplayResize(width, height, dpr);
    driver.sendDisplayEvent({ type: EVT_EXPOSE, x: 0, y: 0, code: 0, mods: 0, ch: 0, ts: 0 });
    // Launch the Morphic desktop on the browser web canvas
    driver.sendStdin('webGlobals openDesktop.\n');

    setStatus('ready', 'Running');
    els.btnSave.disabled = false;
    els.btnDownload.disabled = false;
    els.canvas.focus();
  } catch (err) {
    setStatus('error', 'Failed');
    els.overlayTitle.textContent = 'Could not start Morphic World';
    els.overlaySub.textContent = err && err.message ? err.message : String(err);
  }
}

initDisplayRenderer();
bootMorphic();
