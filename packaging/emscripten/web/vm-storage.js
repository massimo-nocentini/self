// vm-storage.js - IndexedDB persistence for Self snapshots and /self workspace files.
// Graceful no-op fallback when IndexedDB is unavailable (private mode / headless Node).

// Scope IndexedDB name by site base path so multiple GitHub Pages project sites
// on the same user.github.io origin never collide.
const SITE_SCOPE =
  typeof location !== 'undefined' && location.pathname
    ? location.pathname.replace(/\/[^/]*$/, '') || '/'
    : '/';
const DB_NAME = `self-wasm-storage:${SITE_SCOPE}`;
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_FILES = 'files';

function openDB() {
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
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'path' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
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

export async function saveSnapshot(key, bytes, meta = {}) {
  const db = await openDB();
  if (!db) return false;
  try {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
    tx.objectStore(STORE_SNAPSHOTS).put({
      key,
      bytes: data,
      size: data.byteLength,
      savedAt: Date.now(),
      ...meta,
    });
    await txDone(tx);
    return true;
  } finally {
    db.close();
  }
}

export async function loadSnapshot(key) {
  const db = await openDB();
  if (!db) return null;
  try {
    const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
    const rec = await reqDone(tx.objectStore(STORE_SNAPSHOTS).get(key));
    if (!rec || !rec.bytes) return null;
    const bytes = rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes);
    return { ...rec, bytes };
  } finally {
    db.close();
  }
}

export async function deleteSnapshot(key) {
  const db = await openDB();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
    tx.objectStore(STORE_SNAPSHOTS).delete(key);
    await txDone(tx);
    return true;
  } finally {
    db.close();
  }
}

export async function listSnapshots() {
  const db = await openDB();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
    const all = await reqDone(tx.objectStore(STORE_SNAPSHOTS).getAll());
    return (all || []).map(({ key, size, savedAt, name }) => ({ key, size, savedAt, name }));
  } finally {
    db.close();
  }
}

export async function saveWorkspaceFile(path, bytes) {
  const db = await openDB();
  if (!db) return false;
  try {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const tx = db.transaction(STORE_FILES, 'readwrite');
    tx.objectStore(STORE_FILES).put({ path, bytes: data, savedAt: Date.now() });
    await txDone(tx);
    return true;
  } finally {
    db.close();
  }
}

export async function loadAllWorkspaceFiles() {
  const db = await openDB();
  if (!db) return [];
  try {
    const tx = db.transaction(STORE_FILES, 'readonly');
    const all = await reqDone(tx.objectStore(STORE_FILES).getAll());
    return (all || []).map((rec) => ({
      path: rec.path,
      bytes: rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes),
    }));
  } finally {
    db.close();
  }
}

export async function clearWorkspaceFiles() {
  const db = await openDB();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_FILES, 'readwrite');
    tx.objectStore(STORE_FILES).clear();
    await txDone(tx);
    return true;
  } finally {
    db.close();
  }
}
