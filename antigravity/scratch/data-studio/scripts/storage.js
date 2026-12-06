/* ==============================================
   DataStudio — Storage Layer (storage.js)
   -------------------------------------------------
   SHARE-1: Real persistence via IndexedDB with a
   transparent localStorage fallback. All methods
   are Promise-based so callers can await them.
   ============================================== */
'use strict';

const Storage = (function () {
  const DB_NAME = 'datastudio';
  const DB_VERSION = 1;
  const STORE = 'kv';
  const LS_PREFIX = 'ds_';          // fallback key prefix

  let _dbPromise = null;
  let _useFallback = false;

  /* ── Open (and upgrade) the database ── */
  function _openDB() {
    if (_dbPromise) return _dbPromise;

    _dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        _useFallback = true;
        return reject(new Error('IndexedDB unavailable'));
      }
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        _useFallback = true;
        return reject(e);
      }
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { _useFallback = true; reject(req.error); };
    });

    // If the DB ever fails to open, permanently use the fallback.
    _dbPromise.catch(() => { _useFallback = true; });
    return _dbPromise;
  }

  function _store(mode) {
    return _openDB().then((db) => db.transaction(STORE, mode).objectStore(STORE));
  }

  /* ── Public API ── */
  async function set(key, value) {
    try {
      const store = await _store('readwrite');
      await new Promise((resolve, reject) => {
        const r = store.put({ key, value });
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
      });
    } catch (e) {
      // Fallback to localStorage
      try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); }
      catch (_) { console.warn('Storage.set fallback failed:', _); }
    }
  }

  async function get(key) {
    try {
      const store = await _store('readonly');
      const rec = await new Promise((resolve, reject) => {
        const r = store.get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      return rec ? rec.value : undefined;
    } catch (e) {
      try {
        const raw = localStorage.getItem(LS_PREFIX + key);
        return raw ? JSON.parse(raw) : undefined;
      } catch (_) { return undefined; }
    }
  }

  async function del(key) {
    try {
      const store = await _store('readwrite');
      await new Promise((resolve, reject) => {
        const r = store.delete(key);
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
      });
    } catch (e) {
      try { localStorage.removeItem(LS_PREFIX + key); } catch (_) {}
    }
  }

  async function clearAll() {
    try {
      const store = await _store('readwrite');
      await new Promise((resolve, reject) => {
        const r = store.clear();
        r.onsuccess = () => resolve();
        r.onerror = () => reject(r.error);
      });
    } catch (e) {
      try {
        Object.keys(localStorage)
          .filter((k) => k.startsWith(LS_PREFIX))
          .forEach((k) => localStorage.removeItem(k));
      } catch (_) {}
    }
  }

  function available() { return !_useFallback; }

  return { set, get, del, clearAll, available };
})();

if (typeof module !== 'undefined') module.exports = Storage;
