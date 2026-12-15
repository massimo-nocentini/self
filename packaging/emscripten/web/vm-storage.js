// vm-storage.js - Multi-slot IndexedDB storage for Self snapshots in the browser.
//
// Schema v2 (in DB_NAME = `self-wasm-storage:${SITE_SCOPE}`, preserving legacy saves):
//   slots: keyPath 'id'   { id, name, kind: 'core'|'morphic', origin, size, createdAt, savedAt, rev, build }
//   blobs: keyPath 'id'   { id, data: Blob }   (never read by list())
//   kv:    keyPath 'k'    { k: 'last:console'|'last:world', v: slotId }
//   files: keyPath 'path' (workspace files, unchanged from v1)
//
// Pure helpers are exported so Node tests (lane 65) can validate migration,
// id checks, sorting, and page compatibility without IndexedDB.

const SITE_SCOPE =
  typeof location !== 'undefined' && location.pathname
    ? location.pathname.replace(/\/[^/]*$/, '') || '/'
    : '/';
export const DB_NAME = `self-wasm-storage:${SITE_SCOPE}`;
export const DB_VERSION = 2;

const STORE_SLOTS = 'slots';
const STORE_BLOBS = 'blobs';
const STORE_KV = 'kv';
const STORE_FILES = 'files';
const STORE_LEGACY_SNAPSHOTS = 'snapshots';
const CHANNEL_NAME = `self-wasm-storage:${SITE_SCOPE}`;

const SLOT_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
let idSeq = 0;

export function isValidSlotId(id) {
  return typeof id === 'string' && SLOT_ID_RE.test(id);
}

export function newSlotId(now = Date.now()) {
  idSeq = (idSeq + 1) & 0xfff;
  const rand = Math.floor(Math.random() * 0x100000).toString(36).padStart(4, '0').slice(-4);
  return `${Math.max(0, Math.floor(now)).toString(36)}-${idSeq.toString(36)}-${rand}`;
}

export function sanitizeSnapshotName(name, fallback = 'Self snapshot') {
  const cleaned = String(name || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
  return cleaned || fallback;
}

export function sanitizeDownloadFilename(name) {
  const base = sanitizeSnapshotName(name, 'Self-snapshot')
    .replace(/\.snap(\.gz)?$/i, '')
    .replace(/[^a-zA-Z0-9._ -]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120);
  return `${base || 'Self-snapshot'}.snap`;
}

export function formatAutoSlotName(kind = 'core', now = Date.now()) {
  const prefix = kind === 'morphic' ? 'Self Morphic' : 'Self Core';
  try {
    const d = new Date(now);
    const stamp = d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${prefix} · ${stamp}`;
  } catch {
    return prefix;
  }
}

export function canOpenInPage(kind, page) {
  if (page === 'world') return kind === 'morphic';
  return kind === 'core' || kind === 'morphic';
}

export function sortSlots(list) {
  return [...(list || [])].sort((a, b) => {
    const dt = (b?.savedAt || 0) - (a?.savedAt || 0);
    if (dt !== 0) return dt;
    return String(a?.name || '').localeCompare(String(b?.name || ''));
  });
}

export function legacyToSlot(rec) {
  if (!rec || typeof rec.key !== 'string') return null;
  const savedAt = typeof rec.savedAt === 'number' && Number.isFinite(rec.savedAt) ? rec.savedAt : Date.now();
  const rawBytes = rec.bytes instanceof Uint8Array ? rec.bytes : rec.bytes ? new Uint8Array(rec.bytes) : null;
  const size = typeof rec.size === 'number' && rec.size >= 0 ? rec.size : rawBytes ? rawBytes.byteLength : 0;

  if (rec.key === 'console-user-snap') {
    return {
      meta: {
        id: 'legacy-console',
        name: 'Console snapshot (saved before update)',
        kind: 'core',
        origin: 'legacy',
        size,
        createdAt: savedAt,
        savedAt,
        rev: 1,
        build: '',
      },
      lastKey: 'last:console',
      bytes: rawBytes,
    };
  }
  if (rec.key === 'morphic-user-snap') {
    return {
      meta: {
        id: 'legacy-morphic',
        name: 'Morphic snapshot (saved before update)',
        kind: 'morphic',
        origin: 'legacy',
        size,
        createdAt: savedAt,
        savedAt,
        rev: 1,
        build: '',
      },
      lastKey: 'last:world',
      bytes: rawBytes,
    };
  }

  const slug = rec.key.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'snap';
  const kind = /morphic/i.test(rec.key) || /morphic/i.test(rec.name || '') ? 'morphic' : 'core';
  return {
    meta: {
      id: `legacy-${slug}`.slice(0, 40),
      name: sanitizeSnapshotName(rec.name || rec.key, 'Saved snapshot'),
      kind,
      origin: 'legacy',
      size,
      createdAt: savedAt,
      savedAt,
      rev: 1,
      build: '',
    },
    lastKey: null,
    bytes: rawBytes,
  };
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function reqDone(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function broadcastChange(detail = {}) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.postMessage({ type: 'slots-changed', at: Date.now(), ...detail });
    ch.close();
  } catch {
    // ignore
  }
}

export function subscribeStorageChanges(callback) {
  if (typeof BroadcastChannel === 'undefined' || typeof callback !== 'function') {
    return () => {};
  }
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.onmessage = (ev) => callback(ev.data || {});
    return () => {
      try { ch.close(); } catch { /* ignore */ }
    };
  } catch {
    return () => {};
  }
}

function openDB({ onBlocked = null } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    req.onblocked = () => {
      if (typeof onBlocked === 'function') onBlocked();
    };

    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const tx = req.transaction;
      if (!db.objectStoreNames.contains(STORE_SLOTS)) {
        db.createObjectStore(STORE_SLOTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_KV)) {
        db.createObjectStore(STORE_KV, { keyPath: 'k' });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'path' });
      }

      if (ev.oldVersion < 2 && db.objectStoreNames.contains(STORE_LEGACY_SNAPSHOTS)) {
        const legacyStore = tx.objectStore(STORE_LEGACY_SNAPSHOTS);
        const slotsStore = tx.objectStore(STORE_SLOTS);
        const blobsStore = tx.objectStore(STORE_BLOBS);
        const kvStore = tx.objectStore(STORE_KV);

        const cursorReq = legacyStore.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const converted = legacyToSlot(cursor.value);
            if (converted && converted.bytes && converted.bytes.byteLength > 0) {
              slotsStore.put(converted.meta);
              blobsStore.put({
                id: converted.meta.id,
                data: new Blob([converted.bytes], { type: 'application/octet-stream' }),
              });
              if (converted.lastKey) {
                kvStore.put({ k: converted.lastKey, v: converted.meta.id });
              }
            }
            cursor.delete();
            cursor.continue();
          } else {
            try {
              db.deleteObjectStore(STORE_LEGACY_SNAPSHOTS);
            } catch {
              // ignore if already removed
            }
          }
        };
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try { db.close(); } catch { /* ignore */ }
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function openStore({ onBlocked = null } = {}) {
  let db = await openDB({ onBlocked }).catch(() => null);
  if (!db) return null;

  async function withDB(fn) {
    if (!db) db = await openDB({ onBlocked });
    if (!db) throw new Error('IndexedDB unavailable');
    try {
      return await fn(db);
    } catch (err) {
      if (err && err.name === 'InvalidStateError') {
        db = await openDB({ onBlocked });
        if (!db) throw err;
        return await fn(db);
      }
      throw err;
    }
  }

  return {
    async list() {
      return withDB(async (conn) => {
        const tx = conn.transaction(STORE_SLOTS, 'readonly');
        const all = await reqDone(tx.objectStore(STORE_SLOTS).getAll());
        return sortSlots(all || []);
      });
    },

    async get(id) {
      if (!isValidSlotId(id)) return null;
      return withDB(async (conn) => {
        const tx = conn.transaction(STORE_SLOTS, 'readonly');
        return (await reqDone(tx.objectStore(STORE_SLOTS).get(id))) || null;
      });
    },

    async load(id) {
      if (!isValidSlotId(id)) return null;
      return withDB(async (conn) => {
        const tx = conn.transaction([STORE_SLOTS, STORE_BLOBS], 'readonly');
        const [meta, blobRec] = await Promise.all([
          reqDone(tx.objectStore(STORE_SLOTS).get(id)),
          reqDone(tx.objectStore(STORE_BLOBS).get(id)),
        ]);
        if (!meta || !blobRec || !blobRec.data) return null;
        const data = blobRec.data;
        const bytes =
          data instanceof Blob
            ? new Uint8Array(await data.arrayBuffer())
            : data instanceof Uint8Array
              ? data
              : new Uint8Array(data);
        return { meta, bytes };
      });
    },

    async blob(id) {
      if (!isValidSlotId(id)) return null;
      return withDB(async (conn) => {
        const tx = conn.transaction([STORE_SLOTS, STORE_BLOBS], 'readonly');
        const [meta, blobRec] = await Promise.all([
          reqDone(tx.objectStore(STORE_SLOTS).get(id)),
          reqDone(tx.objectStore(STORE_BLOBS).get(id)),
        ]);
        if (!meta || !blobRec || !blobRec.data) return null;
        const data =
          blobRec.data instanceof Blob
            ? blobRec.data
            : new Blob([blobRec.data], { type: 'application/octet-stream' });
        return { meta, blob: data };
      });
    },

    async save(bytes, opts = {}) {
      const dataBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const blob = new Blob([dataBytes], { type: 'application/octet-stream' });
      const now = Date.now();
      const kind = opts.kind === 'morphic' ? 'morphic' : 'core';

      const result = await withDB(async (conn) => {
        const tx = conn.transaction([STORE_SLOTS, STORE_BLOBS, STORE_KV], 'readwrite');
        const slotsStore = tx.objectStore(STORE_SLOTS);
        const blobsStore = tx.objectStore(STORE_BLOBS);
        const kvStore = tx.objectStore(STORE_KV);

        let id = opts.id && isValidSlotId(opts.id) ? opts.id : null;
        let existing = id ? await reqDone(slotsStore.get(id)) : null;

        if (id && typeof opts.expectRev === 'number' && (!existing || existing.rev !== opts.expectRev)) {
          tx.abort();
          return { conflict: true, deleted: !existing, current: existing || null };
        }

        if (!id) id = newSlotId(now);
        const meta = existing
          ? {
              ...existing,
              name: opts.name ? sanitizeSnapshotName(opts.name, existing.name) : existing.name,
              kind: existing.kind || kind,
              size: dataBytes.byteLength,
              savedAt: now,
              rev: (existing.rev || 1) + 1,
              build: opts.build || existing.build || '',
            }
          : {
              id,
              name: sanitizeSnapshotName(opts.name, formatAutoSlotName(kind, now)),
              kind,
              origin: opts.origin || `fresh:${kind}`,
              size: dataBytes.byteLength,
              createdAt: now,
              savedAt: now,
              rev: 1,
              build: opts.build || '',
            };

        slotsStore.put(meta);
        blobsStore.put({ id, data: blob });
        if (opts.page === 'console' || opts.page === 'world') {
          kvStore.put({ k: `last:${opts.page}`, v: id });
        }
        await txDone(tx);
        return { conflict: false, meta };
      });

      if (!result.conflict) {
        broadcastChange({ action: 'save', id: result.meta.id });
      }
      return result;
    },

    async rename(id, newName) {
      if (!isValidSlotId(id)) return null;
      const clean = sanitizeSnapshotName(newName, '');
      if (!clean) return null;
      const updated = await withDB(async (conn) => {
        const tx = conn.transaction(STORE_SLOTS, 'readwrite');
        const store = tx.objectStore(STORE_SLOTS);
        const rec = await reqDone(store.get(id));
        if (!rec) return null;
        const next = { ...rec, name: clean };
        store.put(next);
        await txDone(tx);
        return next;
      });
      if (updated) broadcastChange({ action: 'rename', id });
      return updated;
    },

    async remove(id) {
      if (!isValidSlotId(id)) return false;
      await withDB(async (conn) => {
        const tx = conn.transaction([STORE_SLOTS, STORE_BLOBS, STORE_KV], 'readwrite');
        tx.objectStore(STORE_SLOTS).delete(id);
        tx.objectStore(STORE_BLOBS).delete(id);
        const kv = tx.objectStore(STORE_KV);
        const [lc, lw] = await Promise.all([
          reqDone(kv.get('last:console')),
          reqDone(kv.get('last:world')),
        ]);
        if (lc && lc.v === id) kv.delete('last:console');
        if (lw && lw.v === id) kv.delete('last:world');
        await txDone(tx);
      });
      broadcastChange({ action: 'remove', id });
      return true;
    },

    async removeAll() {
      await withDB(async (conn) => {
        const tx = conn.transaction([STORE_SLOTS, STORE_BLOBS, STORE_KV], 'readwrite');
        tx.objectStore(STORE_SLOTS).clear();
        tx.objectStore(STORE_BLOBS).clear();
        tx.objectStore(STORE_KV).clear();
        await txDone(tx);
      });
      broadcastChange({ action: 'removeAll' });
      return true;
    },

    async last(page) {
      const key = page === 'world' ? 'last:world' : 'last:console';
      return withDB(async (conn) => {
        const tx = conn.transaction([STORE_KV, STORE_SLOTS], 'readonly');
        const kvRec = await reqDone(tx.objectStore(STORE_KV).get(key));
        if (kvRec && isValidSlotId(kvRec.v)) {
          const meta = await reqDone(tx.objectStore(STORE_SLOTS).get(kvRec.v));
          if (meta && canOpenInPage(meta.kind, page)) return meta;
        }
        const all = sortSlots((await reqDone(tx.objectStore(STORE_SLOTS).getAll())) || []);
        return all.find((s) => canOpenInPage(s.kind, page)) || null;
      });
    },

    async setLast(page, id) {
      const key = page === 'world' ? 'last:world' : 'last:console';
      return withDB(async (conn) => {
        const tx = conn.transaction(STORE_KV, 'readwrite');
        if (id && isValidSlotId(id)) tx.objectStore(STORE_KV).put({ k: key, v: id });
        else tx.objectStore(STORE_KV).delete(key);
        await txDone(tx);
      });
    },

    async estimate() {
      if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.estimate) {
        return null;
      }
      return navigator.storage.estimate();
    },

    async persisted() {
      if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.persisted) {
        return false;
      }
      return navigator.storage.persisted();
    },

    async persist() {
      if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.persist) {
        return false;
      }
      return navigator.storage.persist();
    },

    close() {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
        db = null;
      }
    },
  };
}
