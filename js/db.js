/* ============================================================
   db.js — Persistencia local con IndexedDB
   ============================================================ */

const DB_NAME = 'ferrelink-inventario';
const DB_VERSION = 1;

export const STORES = {
  products: 'products',
  counts: 'counts',
  sessions: 'sessions',
  settings: 'settings',
};

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.products)) {
        const s = db.createObjectStore(STORES.products, { keyPath: 'id' });
        s.createIndex('code', 'code', { unique: false });
        s.createIndex('barcode', 'barcode', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.counts)) {
        const s = db.createObjectStore(STORES.counts, { keyPath: 'key' });
        s.createIndex('sessionId', 'sessionId', { unique: false });
        s.createIndex('productId', 'productId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.sessions)) {
        db.createObjectStore(STORES.sessions, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.settings)) {
        db.createObjectStore(STORES.settings, { keyPath: 'k' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function store(name, mode) {
  const db = await openDB();
  return db.transaction(name, mode).objectStore(name);
}

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function getAll(name) {
  return wrap((await store(name, 'readonly')).getAll());
}

export async function put(name, value) {
  return wrap((await store(name, 'readwrite')).put(value));
}

export async function putMany(name, values) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, 'readwrite');
    const s = tx.objectStore(name);
    for (const v of values) s.put(v);
    tx.oncomplete = () => resolve(values.length);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción abortada'));
  });
}

export async function del(name, key) {
  return wrap((await store(name, 'readwrite')).delete(key));
}

export async function clear(name) {
  return wrap((await store(name, 'readwrite')).clear());
}

export async function count(name) {
  return wrap((await store(name, 'readonly')).count());
}

/* ----- ajustes como pares clave/valor ----- */

export async function loadSettings(defaults = {}) {
  const rows = await getAll(STORES.settings);
  const out = { ...defaults };
  for (const row of rows) out[row.k] = row.v;
  return out;
}

export async function setSetting(key, value) {
  return put(STORES.settings, { k: key, v: value });
}

export async function estimateStorage() {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  try {
    const { usage, quota } = await navigator.storage.estimate();
    return { usage, quota };
  } catch {
    return null;
  }
}

export async function requestPersistence() {
  if (!navigator.storage || !navigator.storage.persist) return false;
  try {
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
