/* ==============================================
   DataStudio — Row-Level Security (RLS) Manager (rls.js)
   ============================================== */
'use strict';

const RLSManager = {
  STORAGE_KEY: 'ds_rls_config',
  roles: [],
  activeRoleId: null,

  init() {
    try {
      const saved = localStorage.getItem(this.STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        this.roles = parsed.roles || [];
        this.activeRoleId = parsed.activeRoleId || null;
      }
    } catch(e) {
      this.roles = [];
      this.activeRoleId = null;
    }
  },

  save() {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify({
        roles: this.roles,
        activeRoleId: this.activeRoleId
      }));
    } catch(e) {}
  },

  createRole(name, rules = [], hiddenColumns = []) {
    const role = {
      id: 'role_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      name: name.trim() || 'New Role',
      rules, // [{ sourceId, field, operator, value }]
      hiddenColumns: Array.isArray(hiddenColumns) ? hiddenColumns.map(String).filter(Boolean) : []
    };
    this.roles.push(role);
    this.save();
    return role;
  },

  setHiddenColumns(roleId, columns = []) {
    const role = this.roles.find(r => r.id === roleId);
    if (!role) return null;
    role.hiddenColumns = Array.isArray(columns) ? columns.map(String).filter(Boolean) : [];
    this.save();
    return role;
  },

  getHiddenColumns(sourceId = null) {
    const role = this.getActiveRole();
    if (!role || !Array.isArray(role.hiddenColumns)) return [];
    return role.hiddenColumns.filter(col => {
      if (!col.includes('.')) return true;
      const [prefix] = col.split('.');
      return !sourceId || prefix === sourceId;
    }).map(col => col.includes('.') ? col.split('.').slice(1).join('.') : col);
  },

  applyOLS(sourceId, rows) {
    const hidden = this.getHiddenColumns(sourceId);
    if (!hidden.length || !Array.isArray(rows)) return rows;
    const hideSet = new Set(hidden.map(c => c.toLowerCase()));
    return rows.map(row => {
      if (!row || typeof row !== 'object') return row;
      const out = {};
      Object.keys(row).forEach(k => {
        if (!hideSet.has(k.toLowerCase())) out[k] = row[k];
      });
      return out;
    });
  },

  deleteRole(roleId) {
    this.roles = this.roles.filter(r => r.id !== roleId);
    if (this.activeRoleId === roleId) this.activeRoleId = null;
    this.save();
  },

  setActiveRole(roleId) {
    this.activeRoleId = roleId || null;
    this.save();
    if (typeof App !== 'undefined') {
      if (typeof App._renderPage === 'function') App._renderPage();
      const roleName = this.roles.find(r => r.id === roleId)?.name || 'None (Full Access)';
      if (typeof App.toast === 'function') App.toast(`RLS Role active: ${roleName}`, 'info');
    }
  },

  getActiveRole() {
    return this.roles.find(r => r.id === this.activeRoleId) || null;
  },

  /**
   * Filter dataset rows according to current active RLS role
   */
  filterRows(sourceId, rows) {
    const role = this.getActiveRole();
    if (!role || !role.rules || !role.rules.length || !Array.isArray(rows)) return rows;

    const sourceRules = role.rules.filter(r => !r.sourceId || r.sourceId === sourceId);
    if (!sourceRules.length) return rows;

    return rows.filter(row => {
      return sourceRules.every(rule => {
        const val = row[rule.field];
        if (val === undefined) return true;
        const target = rule.value;

        switch (rule.operator) {
          case 'equals': return String(val).toLowerCase() === String(target).toLowerCase();
          case 'not_equals': return String(val).toLowerCase() !== String(target).toLowerCase();
          case 'contains': return String(val).toLowerCase().includes(String(target).toLowerCase());
          case 'gt': return Number(val) > Number(target);
          case 'gte': return Number(val) >= Number(target);
          case 'lt': return Number(val) < Number(target);
          case 'lte': return Number(val) <= Number(target);
          default: return true;
        }
      });
    });
  }
};

if (typeof module !== 'undefined') module.exports = RLSManager;
