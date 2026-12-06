/* ==============================================
   DataStudio — Database Connector (db.js)
   SQLite via sql.js (WASM)
   ============================================== */
'use strict';

const DBManager = {
  _sql: null,
  _db: null,

  async init() {
    if (this._sql) return this._sql;
    const initSqlJs = window.initSqlJs;
    if (!initSqlJs) throw new Error('sql.js not loaded. Ensure sql-wasm.js script is included.');
    this._sql = await initSqlJs({
      locateFile: f => `https://cdn.jsdelivr.net/npm/sql.js@1.10.3/dist/${f}`
    });
    return this._sql;
  },

  async loadFile(arrayBuffer) {
    await this.init();
    const u8 = new Uint8Array(arrayBuffer);
    this._db = new this._sql.Database(u8);
    return this._db;
  },

  tables() {
    if (!this._db) return [];
    try {
      const res = this._db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';");
      if (!res.length || !res[0].values) return [];
      return res[0].values.map(v => v[0]);
    } catch (e) {
      console.error('DBManager.tables error:', e);
      return [];
    }
  },

  query(sql) {
    if (!this._db) throw new Error('No database loaded. Call loadFile() first.');
    try {
      const res = this._db.exec(sql);
      if (!res.length) return [];
      const { columns, values } = res[0];
      return values.map(row => {
        const obj = {};
        columns.forEach((col, i) => { obj[col] = row[i]; });
        return obj;
      });
    } catch (e) {
      console.error('DBManager.query error:', e);
      throw e;
    }
  },

  close() {
    if (this._db) {
      this._db.close();
      this._db = null;
    }
  },

  get db() { return this._db; }
};
if (typeof module !== 'undefined') module.exports = DBManager;
