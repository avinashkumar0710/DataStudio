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

  createRole(name, rules = []) {
    const role = {
      id: 'role_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      name: name.trim() || 'New Role',
      rules // [{ sourceId, field, operator, value }]
    };
    this.roles.push(role);
    this.save();
    return role;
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
      App._renderPage();
      const roleName = this.roles.find(r => r.id === roleId)?.name || 'None (Full Access)';
      App.toast(`RLS Role active: ${roleName}`, 'info');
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
