/* ==============================================
   DataStudio — Secrets Vault & Report Lock (vault.js)
   SEC-6: encrypt API keys / credentials at rest (Web Crypto AES-GCM + PBKDF2)
   SEC-3: lightweight client-side report lock (obfuscation, NOT real auth
          without a backend — documented as such)
   ============================================== */
'use strict';

const SecretsVault = {
  _key: null,
  _ready: false,
  STORE: 'ds_vault',
  LOCK: 'ds_lock',

  async _derive(passphrase, salt) {
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  },

  async init(passphrase) {
    if (!crypto || !crypto.subtle) throw new Error('Web Crypto unavailable in this browser.');
    if (!passphrase) throw new Error('A passphrase is required.');
    const raw = localStorage.getItem(this.STORE);
    let salt;
    if (raw) {
      salt = Uint8Array.from(atob(JSON.parse(raw).salt), c => c.charCodeAt(0));
    } else {
      // First-time setup: generate the salt and persist it immediately, so the
      // key we derive from it stays decryptable on the next page load. (The
      // salt must never be regenerated in _store() -- it is what the key is
      // bound to.)
      salt = crypto.getRandomValues(new Uint8Array(16));
      localStorage.setItem(this.STORE, JSON.stringify({
        salt: btoa(String.fromCharCode(...salt)),
        iv: null,
        data: null
      }));
    }
    // _load() re-derives the key from the persisted salt using _pendingPass,
    // so it has to be set here too -- unlock() sets it, but init() used to not,
    // which made every later read attempt with the literal string "undefined".
    this._pendingPass = passphrase;
    this._key = await this._derive(passphrase, salt);
    this._ready = true;
    return true;
  },

  isUnlocked() { return this._ready && !!this._key; },

  async _store(secrets) {
    const enc = new TextEncoder();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = enc.encode(JSON.stringify(secrets));
    const buf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this._key, plain);
    // Reuse the salt this._key was derived from. Generating a fresh one here
    // would persist a salt that no longer matches the key, and every later
    // read would fail to decrypt.
    const existing = JSON.parse(localStorage.getItem(this.STORE) || '{}');
    if (!existing.salt) throw new Error('Vault salt missing - unlock the vault first.');
    const payload = {
      salt: existing.salt,
      iv: btoa(String.fromCharCode(...iv)),
      data: btoa(String.fromCharCode(...new Uint8Array(buf))),
    };
    localStorage.setItem(this.STORE, JSON.stringify(payload));
  },

  async _load() {
    const raw = localStorage.getItem(this.STORE);
    if (!raw) return {};
    const { salt, iv, data } = JSON.parse(raw);
    // A salt is written at init() time, before any secret exists. Treat the
    // absence of ciphertext as "empty vault" rather than a decrypt error.
    if (!salt || !data || !iv) return {};
    const sbuf = Uint8Array.from(atob(salt), c => c.charCodeAt(0));
    this._key = await this._derive(this._pendingPass, sbuf);
    const ibuf = Uint8Array.from(atob(iv), c => c.charCodeAt(0));
    const dbuf = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ibuf }, this._key, dbuf);
    return JSON.parse(new TextDecoder().decode(plain));
  },

  async unlock(passphrase) {
    if (!passphrase) { this._ready = false; this._key = null; return false; }
    this._pendingPass = passphrase;
    try {
      await this._load();
      // _load() skips derivation when there is no ciphertext yet (empty vault).
      // Derive here so isUnlocked() is truthful and the first setSecret() works.
      if (!this._key) {
        const raw = JSON.parse(localStorage.getItem(this.STORE) || '{}');
        if (!raw.salt) return false;
        this._key = await this._derive(passphrase, Uint8Array.from(atob(raw.salt), c => c.charCodeAt(0)));
      }
      this._ready = true;
      return true;
    }
    catch (e) { this._ready = false; this._key = null; return false; }
  },

  lock() { this._ready = false; this._key = null; this._pendingPass = null; },

  async setSecret(key, value) {
    if (!this.isUnlocked()) throw new Error('Vault locked. Unlock first.');
    const secrets = await this._load();
    secrets[key] = value;
    await this._store(secrets);
  },

  async getSecret(key) {
    if (!this.isUnlocked()) return null;
    const secrets = await this._load();
    return secrets[key] || null;
  },

  async listSecrets() {
    if (!this.isUnlocked()) return [];
    const secrets = await this._load();
    return Object.keys(secrets);
  },

  async removeSecret(key) {
    if (!this.isUnlocked()) throw new Error('Vault locked.');
    const secrets = await this._load();
    delete secrets[key];
    await this._store(secrets);
  },

  /* ── Report lock (SEC-3, client-only obfuscation) ── */
  async lockDashboard(passphrase) {
    const enc = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const dk = await crypto.subtle.deriveKey({ name:'PBKDF2', salt, iterations:100000, hash:'SHA-256' }, baseKey, { name:'AES-GCM', length:256 }, false, ['encrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const buf = await crypto.subtle.encrypt({ name:'AES-GCM', iv }, dk, enc.encode('locked'));
    localStorage.setItem(this.LOCK, JSON.stringify({
      salt: btoa(String.fromCharCode(...salt)),
      iv: btoa(String.fromCharCode(...iv)),
      data: btoa(String.fromCharCode(...new Uint8Array(buf))),
    }));
  },

  async isLocked() { return !!localStorage.getItem(this.LOCK); },

  async unlockDashboard(passphrase) {
    const raw = localStorage.getItem(this.LOCK);
    if (!raw) return true;
    const { salt, iv, data } = JSON.parse(raw);
    const sbuf = Uint8Array.from(atob(salt), c => c.charCodeAt(0));
    const ibuf = Uint8Array.from(atob(iv), c => c.charCodeAt(0));
    const dbuf = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const dk = await crypto.subtle.deriveKey({ name:'PBKDF2', salt:sbuf, iterations:100000, hash:'SHA-256' }, baseKey, { name:'AES-GCM', length:256 }, false, ['decrypt']);
    try {
      await crypto.subtle.decrypt({ name:'AES-GCM', iv:ibuf }, dk, dbuf);
      return true;
    } catch (e) { return false; }
  },

  clearLock() { localStorage.removeItem(this.LOCK); },
};

if (typeof module !== 'undefined') module.exports = SecretsVault;
