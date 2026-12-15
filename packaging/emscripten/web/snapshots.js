// snapshots.js - Pharo-style Snapshots dialog for Self WebAssembly.
// Lists fresh catalog snapshots and all saved snapshots in browser IndexedDB storage,
// with Open, Rename, Download, Delete, cross-page links (Console <-> World),
// Open a file..., storage usage / persist, and Delete all.

import {
  canOpenInPage,
  sanitizeDownloadFilename,
  subscribeStorageChanges,
} from './vm-storage.js?v=@BUILD@';

const STYLE = `
#snapshots-dialog {
  width: min(600px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  padding: 0;
  border: 1px solid var(--border, #d7dde4);
  border-radius: var(--radius, 10px);
  background: var(--surface, #ffffff);
  color: var(--text, #1b1f24);
  box-shadow: var(--float, var(--shadow, 0 8px 28px rgb(15 30 50 / .14)));
  overflow: auto;
  font: 15px/1.5 var(--sans, system-ui, sans-serif);
}
#snapshots-dialog::backdrop { background: var(--scrim, rgb(15 30 50 / .32)); }
#snapshots-dialog [hidden] { display: none !important; }
#snapshots-dialog .snaps-body { display: flex; flex-direction: column; gap: 14px; padding: 18px 18px 14px; }
#snapshots-dialog h2 { margin: 0; font-size: 16px; font-weight: 650; }
#snapshots-dialog h3 {
  margin: 0 0 6px; font-size: 12px; font-weight: 650; letter-spacing: .03em;
  text-transform: uppercase; color: var(--muted, #5b6471);
}
#snapshots-dialog p { margin: 0; }
#snapshots-note {
  padding: 8px 10px; border-radius: 8px; background: var(--accent-soft, #e2eefa);
  font-size: 13.5px; overflow-wrap: anywhere;
}
#snapshots-dialog .snaps-btn {
  appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 32px; padding: 0 10px; border: 1px solid var(--border, #d7dde4); border-radius: 8px;
  background: var(--surface, #ffffff); color: var(--text, #1b1f24); font: inherit; font-size: 13px;
  font-weight: 520; cursor: pointer; white-space: nowrap; text-decoration: none;
  transition: background-color .12s, border-color .12s;
}
#snapshots-dialog .snaps-btn:hover { background: var(--surface-2, #eaeef2); }
#snapshots-dialog .snaps-btn.danger { color: var(--bad, #b42318); }
#snapshots-dialog .snaps-btn.ghost { border-color: transparent; background: none; }
#snapshots-dialog .snaps-btn.ghost:hover { background: var(--surface-2, #eaeef2); }
#snapshots-dialog .snaps-btn:disabled { opacity: .45; cursor: default; }
#snapshots-dialog :focus-visible { outline: 2px solid var(--focus, #2563eb); outline-offset: 2px; }
#snapshots-fresh .snaps-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px;
}
#snapshots-fresh .fresh-card {
  appearance: none; display: flex; flex-direction: column; align-items: flex-start; gap: 3px;
  min-width: 0; padding: 10px 12px; border: 1px solid var(--border, #d7dde4); border-radius: 8px;
  background: var(--surface, #ffffff); color: var(--text, #1b1f24); font: inherit; text-align: left;
  text-decoration: none; cursor: pointer; transition: border-color .12s, background-color .12s;
}
#snapshots-fresh .fresh-card:hover {
  border-color: var(--accent, #1d6fb8); background: var(--accent-soft, #e2eefa);
}
#snapshots-fresh .fresh-card[data-default] { border-color: var(--accent, #1d6fb8); }
#snapshots-fresh .label { font-size: 14.5px; font-weight: 600; }
#snapshots-fresh .sub, #snapshots-saved .sub {
  font-size: 12.5px; color: var(--muted, #5b6471); overflow-wrap: anywhere;
}
#snapshots-saved ul { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
#snapshots-saved li {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 8px 10px;
  border: 1px solid var(--border, #d7dde4); border-radius: 8px; min-width: 0;
}
#snapshots-saved li[data-running] { border-color: var(--accent, #1d6fb8); }
#snapshots-saved .what { display: flex; flex-direction: column; flex: 1 1 210px; min-width: 0; }
#snapshots-saved .name { font-weight: 600; overflow-wrap: anywhere; }
#snapshots-saved .acts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
#snapshots-saved .badge {
  display: inline-flex; align-items: center; min-height: 30px; padding: 0 10px; border-radius: 999px;
  background: var(--accent-soft, #e2eefa); color: var(--accent, #1d6fb8); font-size: 12.5px; font-weight: 600;
}
#snapshots-saved .empty { font-size: 13.5px; color: var(--muted, #5b6471); }
#snapshots-dialog .snaps-foot {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding-top: 10px;
  border-top: 1px solid var(--border, #d7dde4);
}
#snapshots-usage { flex: 1 1 100%; font-size: 12.5px; color: var(--muted, #5b6471); }
#snapshots-dialog .grow { flex: 1; }
`;

const fmtMB = (bytes) => `${((bytes || 0) / 1048576).toFixed(1)} MB`;
const fmtDate = (ts) => {
  try { return new Date(ts).toLocaleString(); } catch { return String(ts); }
};

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function createSnapshotsDialog(o) {
  const doc = o.doc || document;
  const win = doc.defaultView || window;
  const page = o.page === 'world' ? 'world' : 'console';
  const getManifest = () => (typeof o.manifest === 'function' ? o.manifest() : o.manifest) || null;
  const getRunning = () => (typeof o.running === 'function' ? o.running() : null) || null;
  const getStore = () => (typeof o.store === 'function' ? o.store() : o.store) || null;

  let note = null;
  let storageNote = null;
  let launcher = false;
  let listed = [];
  let gen = 0;

  if (!doc.getElementById('snapshots-style')) {
    const style = doc.createElement('style');
    style.id = 'snapshots-style';
    style.textContent = STYLE;
    doc.head.appendChild(style);
  }

  const el = (tag, props, ...kids) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'hidden') node.hidden = !!v;
      else node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid) node.appendChild(kid);
    return node;
  };

  const dialog = el('dialog', { id: 'snapshots-dialog', 'aria-labelledby': 'snapshots-title' });
  const noteEl = el('p', { id: 'snapshots-note', role: 'status', hidden: true });
  const freshGrid = el('div', { class: 'snaps-grid' });
  const freshSection = el(
    'section',
    { id: 'snapshots-fresh', 'aria-labelledby': 'snapshots-fresh-title' },
    el('h3', { id: 'snapshots-fresh-title', text: 'Start fresh' }),
    freshGrid
  );

  const savedUl = el('ul', { 'aria-labelledby': 'snapshots-saved-title' });
  const emptyMsg = el('p', {
    class: 'empty',
    text: 'Snapshots you save appear here. They stay in this browser only; Download keeps a copy.',
  });
  const savedSection = el(
    'section',
    { id: 'snapshots-saved', 'aria-labelledby': 'snapshots-saved-title' },
    el('h3', { id: 'snapshots-saved-title', text: 'Saved in this browser' }),
    savedUl,
    emptyMsg
  );

  const openFileBtn = el('button', {
    id: 'snapshots-open-file',
    class: 'snaps-btn',
    type: 'button',
    title: 'Open a local .snap or .snap.gz file from your computer',
    text: 'Open a file…',
  });
  const usageEl = el('p', { id: 'snapshots-usage', hidden: true });
  const persistBtn = el('button', {
    id: 'snapshots-persist',
    class: 'snaps-btn',
    type: 'button',
    hidden: true,
    title: 'Ask the browser not to evict saved snapshots when disk space runs low',
    text: 'Keep my snapshots safe from cleanup',
  });
  const deleteAllBtn = el('button', {
    id: 'snapshots-delete-all',
    class: 'snaps-btn danger',
    type: 'button',
    text: 'Delete all',
  });
  const closeBtn = el('button', {
    id: 'snapshots-close',
    class: 'snaps-btn',
    type: 'button',
    text: 'Close',
  });

  const body = el(
    'div',
    { class: 'snaps-body' },
    el('h2', { id: 'snapshots-title', text: 'Snapshots' }),
    noteEl,
    freshSection,
    savedSection,
    el('div', {}, openFileBtn),
    el('div', { class: 'snaps-foot' }, usageEl, persistBtn, deleteAllBtn, el('span', { class: 'grow' }), closeBtn)
  );
  dialog.appendChild(body);
  doc.body.appendChild(dialog);

  function showNote() {
    const text = [note, storageNote].filter(Boolean).join(' ');
    noteEl.textContent = text;
    noteEl.hidden = !text;
  }

  function renderFresh() {
    const m = getManifest();
    const list = m && Array.isArray(m.snapshots) ? m.snapshots : [];
    const defaultId = page === 'world' ? 'morphic' : 'core';
    const active = doc.activeElement;
    const hadEl = active && freshGrid.contains(active) ? active.closest('[data-fresh]') : null;
    const hadId = hadEl ? hadEl.dataset.fresh : null;

    freshGrid.textContent = '';
    freshSection.hidden = list.length === 0;

    for (const entry of list) {
      const isDefault = entry.id === defaultId;
      const opensInConsole = page === 'world' && entry.id !== 'morphic';
      const subParts = [
        entry.fileName || entry.id,
        `${fmtMB(entry.gzSize || entry.size)} download`,
      ];
      if (opensInConsole) subParts.push('Opens in Console');
      else if (isDefault && list.length > 1) subParts.push('default');

      const card = opensInConsole
        ? el(
            'a',
            {
              class: 'fresh-card',
              href: `./index.html?fresh=${encodeURIComponent(entry.id)}`,
              'data-fresh': entry.id,
            },
            el('span', { class: 'label', text: entry.name || entry.id }),
            el('span', { class: 'sub', text: subParts.join(' · ') })
          )
        : el(
            'button',
            { type: 'button', class: 'fresh-card', 'data-fresh': entry.id },
            el('span', { class: 'label', text: entry.name || entry.id }),
            el('span', { class: 'sub', text: subParts.join(' · ') })
          );

      if (isDefault) card.setAttribute('data-default', '');
      if (!opensInConsole) {
        card.addEventListener('click', () => choose({ fresh: entry.id }));
      }
      freshGrid.appendChild(card);
      if (entry.id === hadId) card.focus();
    }
  }

  async function renderSaved() {
    const g = ++gen;
    const store = getStore();
    let all = [];
    storageNote = null;

    if (!store) {
      storageNote = 'This browser cannot keep snapshots here (private window?): Start fresh and Open a file still work.';
    } else {
      try {
        all = await store.list();
      } catch {
        storageNote = 'Could not read browser storage: Start fresh and Open a file still work.';
      }
    }
    if (g !== gen) return;

    listed = all;
    showNote();

    const active = doc.activeElement;
    const activeRow = active && savedUl.contains(active) ? active.closest('li[data-slot]') : null;
    const had = activeRow ? { slot: activeRow.dataset.slot, act: active.dataset.act } : null;

    savedUl.textContent = '';
    emptyMsg.hidden = all.length > 0;
    deleteAllBtn.hidden = all.length === 0;

    const here = getRunning();
    for (const s of all) {
      const kindLabel = s.kind === 'morphic' ? 'Morphic' : 'Core';
      const subParts = [kindLabel];
      if (s.savedAt) subParts.push(`saved ${fmtDate(s.savedAt)}`);
      subParts.push(fmtMB(s.size));

      const li = el(
        'li',
        { 'data-slot': s.id },
        el(
          'span',
          { class: 'what' },
          el('span', { class: 'name', text: s.name }),
          el('span', { class: 'sub', text: subParts.join(' · ') })
        )
      );

      const acts = el('span', { class: 'acts' });
      const compatibleHere = canOpenInPage(s.kind, page);

      if (s.id === here) {
        li.setAttribute('data-running', '');
        acts.appendChild(el('span', { class: 'badge', text: 'Running here' }));
      } else if (compatibleHere) {
        const openBtn = el('button', {
          class: 'snaps-btn',
          type: 'button',
          'data-act': 'open',
          text: 'Open',
          'aria-label': `Open ${s.name}`,
        });
        openBtn.addEventListener('click', () => choose({ slot: s.id }));
        acts.appendChild(openBtn);
      } else {
        const consoleLink = el('a', {
          class: 'snaps-btn',
          'data-act': 'other',
          href: `./index.html?slot=${encodeURIComponent(s.id)}`,
          text: 'Open in Console',
        });
        acts.appendChild(consoleLink);
      }

      const dlBtn = el('button', {
        class: 'snaps-btn ghost',
        type: 'button',
        'data-act': 'download',
        text: 'Download',
        'aria-label': `Download ${s.name}`,
      });
      dlBtn.addEventListener('click', () => downloadSlot(s));

      const renameBtn = el('button', {
        class: 'snaps-btn ghost',
        type: 'button',
        'data-act': 'rename',
        text: 'Rename',
        'aria-label': `Rename ${s.name}`,
      });
      renameBtn.addEventListener('click', () => renameSlot(s));

      const delBtn = el('button', {
        class: 'snaps-btn ghost danger',
        type: 'button',
        'data-act': 'delete',
        text: 'Delete',
        'aria-label': `Delete ${s.name}`,
      });
      delBtn.addEventListener('click', () => deleteSlot(s));

      acts.append(dlBtn, renameBtn, delBtn);

      if (page === 'console' && s.kind === 'morphic') {
        acts.appendChild(
          el('a', {
            class: 'snaps-btn ghost',
            'data-act': 'other',
            href: `./world.html?slot=${encodeURIComponent(s.id)}`,
            text: 'World',
            title: `Open ${s.name} in Morphic World`,
          })
        );
      } else if (page === 'world' && compatibleHere) {
        acts.appendChild(
          el('a', {
            class: 'snaps-btn ghost',
            'data-act': 'other',
            href: `./index.html?slot=${encodeURIComponent(s.id)}`,
            text: 'Console',
            title: `Open ${s.name} in Console`,
          })
        );
      }

      li.appendChild(acts);
      savedUl.appendChild(li);
    }

    if (dialog.open && (had || !dialog.contains(doc.activeElement))) {
      const row = had && [...savedUl.children].find((n) => n.dataset.slot === had.slot);
      const again = row && [...row.querySelectorAll('[data-act]')].find((n) => n.dataset.act === had.act);
      (again || (had && savedUl.querySelector('button, a')) || firstButton()).focus();
    }
  }

  async function renderUsage() {
    const store = getStore();
    if (!store) {
      usageEl.hidden = true;
      persistBtn.hidden = true;
      return;
    }
    const est = await store.estimate().catch(() => null);
    usageEl.hidden = !(est && est.quota);
    if (est && est.quota) {
      usageEl.textContent = `Using ${fmtMB(est.usage || 0)} of about ${fmtMB(est.quota)} in this browser (shared across this origin)`;
    }
    const canPersist = !!(win.navigator && win.navigator.storage && win.navigator.storage.persist);
    persistBtn.hidden = !canPersist || (await store.persisted().catch(() => false));
  }

  function refresh() {
    renderFresh();
    showNote();
    return Promise.all([renderSaved(), renderUsage()]).catch((err) => {
      console.warn('[snapshots]', err);
    });
  }

  async function choose(choice) {
    const res = o.onOpen ? await o.onOpen(choice) : true;
    if (res !== false) close();
  }

  async function downloadSlot(s) {
    const store = getStore();
    if (!store) return;
    try {
      const rec = await store.blob(s.id);
      if (!rec) {
        note = `Snapshot '${s.name}' is no longer in browser storage.`;
        refresh();
        return;
      }
      triggerBlobDownload(rec.blob, sanitizeDownloadFilename(s.name));
    } catch (err) {
      note = `Could not download '${s.name}': ${err?.message || err}`;
      refresh();
    }
  }

  async function renameSlot(s) {
    const store = getStore();
    if (!store) return;
    const next = win.prompt('Rename snapshot', s.name);
    if (next === null) return;
    const trimmed = next.trim().slice(0, 200);
    if (!trimmed || trimmed === s.name) return;
    try {
      await store.rename(s.id, trimmed);
    } catch (err) {
      note = `Could not rename snapshot: ${err?.message || err}`;
    }
    if (o.onChange) o.onChange();
    refresh();
  }

  async function deleteSlot(s) {
    const store = getStore();
    if (!store) return;
    const runningHere = s.id === getRunning();
    const extra = runningHere
      ? ' It is running here: your live session stays open, and the next Save will create a new slot.'
      : '';
    if (!win.confirm(`Delete '${s.name}' from this browser?${extra}`)) return;
    try {
      await store.remove(s.id);
      if (runningHere && o.onDeleteRunning) await o.onDeleteRunning(s.id);
    } catch (err) {
      note = `Could not delete snapshot: ${err?.message || err}`;
    }
    if (o.onChange) o.onChange();
    if (dialog.open) refresh();
  }

  function firstButton() {
    return (
      (launcher && freshGrid.querySelector('[data-default]')) ||
      freshGrid.querySelector('button, a') ||
      savedUl.querySelector('button, a') ||
      openFileBtn
    );
  }

  function open(text = null, asLauncher = false) {
    note = text || null;
    launcher = !!asLauncher;
    closeBtn.hidden = launcher;
    dialog.toggleAttribute('data-launcher', launcher);
    const done = refresh();
    if (!dialog.open) dialog.showModal();
    if (launcher || !dialog.contains(doc.activeElement)) {
      firstButton().focus();
    }
    return done;
  }

  function close() {
    launcher = false;
    if (dialog.open) dialog.close();
  }

  openFileBtn.addEventListener('click', () => {
    if (!launcher) close();
    if (o.onOpenFile) o.onOpenFile();
  });

  persistBtn.addEventListener('click', async () => {
    const store = getStore();
    if (!store) return;
    const ok = await store.persist().catch(() => false);
    note = ok
      ? 'This browser now marks your Self snapshots as persistent.'
      : 'The browser did not grant persistent storage; Download keeps a local copy.';
    refresh();
  });

  deleteAllBtn.addEventListener('click', async () => {
    const store = getStore();
    if (!store || listed.length === 0) return;
    const here = getRunning();
    const runs = here ? listed.find((s) => s.id === here) : null;
    const msg =
      `Delete every Self snapshot saved in this browser (${listed.length})?` +
      (runs ? ` '${runs.name}' is running here: your live session stays open, and the next Save will create a new slot.` : '');
    if (!win.confirm(msg)) return;
    try {
      await store.removeAll();
      if (o.onDeleteRunning) await o.onDeleteRunning(null);
    } catch (err) {
      note = `Could not delete snapshots: ${err?.message || err}`;
    }
    if (o.onChange) o.onChange();
    if (dialog.open) refresh();
  });

  closeBtn.addEventListener('click', close);
  dialog.addEventListener('cancel', (ev) => {
    if (launcher) ev.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    if (launcher) {
      dialog.showModal();
      firstButton().focus();
      return;
    }
    if (o.refocus) o.refocus();
  });
  dialog.addEventListener('click', (ev) => {
    if (ev.target === dialog && !launcher) close();
  });

  win.addEventListener('focus', () => {
    if (dialog.open) refresh();
  });
  doc.addEventListener('visibilitychange', () => {
    if (!doc.hidden && dialog.open) refresh();
  });
  subscribeStorageChanges(() => {
    if (dialog.open) refresh();
    if (o.onChange) o.onChange();
  });

  return {
    open,
    close,
    refresh,
    get isOpen() { return dialog.open; },
  };
}
