/* ==============================================
   DataStudio - App feature module: measures (app-measures.js)
   Split out of app.js; attaches its methods to the App object.
   Must be loaded after app.js (see index.html).
   ============================================== */
'use strict';

Object.assign(App, {

  /* ── Data Model panel (relationships / measures / hierarchies) ── */
  _renderModel() {
    const relList  = document.getElementById('relationship-list');
    const measList = document.getElementById('measure-list');
    const hierList = document.getElementById('hierarchy-list');
    const badge    = document.getElementById('model-count');
    if (!relList || !measList || !hierList) return;

    const total = ModelManager.relationships.length + ModelManager.measures.length + ModelManager.hierarchies.length;
    if (badge) badge.textContent = total;

    relList.innerHTML = ModelManager.relationships.length
      ? ModelManager.relationships.map(r=>`
        <div class="model-item">
          <span class="model-item-text">${this._esc(r.from.table)}.${this._esc(r.from.column)} → ${this._esc(r.to.table)}.${this._esc(r.to.column)}</span>
          <button class="model-item-del" data-del-rel="${this._esc(r.id)}" title="Remove">✕</button>
        </div>`).join('')
      : '<div class="sidebar-empty">No relationships</div>';

    measList.innerHTML = ModelManager.measures.length
      ? ModelManager.measures.map(m=>`
        <div class="model-item">
          <span class="model-item-text"><strong>${this._esc(m.name)}</strong> <span class="model-expr">${this._esc(m.expression)}</span></span>
          <button class="model-item-del" data-del-meas="${this._esc(m.id)}" title="Remove">✕</button>
        </div>`).join('')
      : '<div class="sidebar-empty">No measures</div>';

    hierList.innerHTML = ModelManager.hierarchies.length
      ? ModelManager.hierarchies.map(h=>`
        <div class="model-item">
          <span class="model-item-text"><strong>${this._esc(h.name)}</strong> <span class="model-expr">${h.levels.map(l=>this._esc(l.column)).join(' › ')}</span></span>
          <button class="model-item-del" data-del-hier="${this._esc(h.id)}" title="Remove">✕</button>
        </div>`).join('')
      : '<div class="sidebar-empty">No hierarchies</div>';
  },
  openModelModal() {
    ModelManager.syncFromDataManager();
    this._populateModelSelects();
    this._renderModelModal();
    this.openModal('model-modal');
  },

  _populateModelSelects() {
    const tables = Object.keys(ModelManager.tables);
    const opts = tables.map(t=>`<option value="${this._esc(t)}">${this._esc(t)}</option>`).join('');
    ['rel-from-table','rel-to-table','meas-table','hier-table'].forEach(id=>{
      const el = document.getElementById(id);
      if (el) el.innerHTML = opts;
    });
    // Column selects depend on chosen table
    const fillCols = (tableSel, colSel) => {
      const t = ModelManager.getTable(document.getElementById(tableSel)?.value);
      const c = document.getElementById(colSel);
      if (c && t) c.innerHTML = t.columns.map(col=>`<option>${this._esc(col)}</option>`).join('');
    };
    fillCols('rel-from-table','rel-from-col');
    fillCols('rel-to-table','rel-to-col');
    fillCols('hier-table','hier-col');
    const relFrom = document.getElementById('rel-from-table');
    const relTo   = document.getElementById('rel-to-table');
    const hierTbl = document.getElementById('hier-table');
    if (relFrom) relFrom.onchange = ()=>fillCols('rel-from-table','rel-from-col');
    if (relTo)   relTo.onchange   = ()=>fillCols('rel-to-table','rel-to-col');
    if (hierTbl) hierTbl.onchange = ()=>fillCols('hier-table','hier-col');

    // Keep Transform & Time Intel tabs synced with current sources and measures
    const tfBase = document.getElementById('tf-base-source');
    if (tfBase) {
      const prev = tfBase.value;
      tfBase.innerHTML = Object.values(DataManager.sources).map(s=>`<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`).join('');
      if (prev && DataManager.getSource(prev)) tfBase.value = prev;
      tfBase.dispatchEvent(new Event('change'));
    }
    const tiSource = document.getElementById('ti-source');
    const tiCol    = document.getElementById('ti-datecol');
    const tiMeas   = document.getElementById('ti-measure');
    if (tiSource) {
      const prev = tiSource.value;
      tiSource.innerHTML = Object.values(DataManager.sources).map(s=>`<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`).join('');
      if (prev && DataManager.getSource(prev)) tiSource.value = prev;
      if (tiCol) {
        const s = DataManager.getSource(tiSource.value);
        tiCol.innerHTML = s ? s.columns.map(c=>`<option value="${this._esc(c)}">${this._esc(c)}</option>`).join('') : '';
      }
    }
    if (tiMeas) {
      tiMeas.innerHTML = ModelManager.measures.map(m=>`<option value="${this._esc(m.name)}">${this._esc(m.name)}</option>`).join('')
        || '<option value="">(no measures)</option>';
    }

    // RLS role builder source/column selectors
    const rlsSource = document.getElementById('rls-source');
    const rlsField  = document.getElementById('rls-field');
    if (rlsSource) {
      const prev = rlsSource.value;
      const srcOptions = Object.values(DataManager.sources)
        .map(s => `<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`)
        .join('');
      rlsSource.innerHTML = `<option value="">All sources</option>${srcOptions}`;
      if (prev && DataManager.getSource(prev)) rlsSource.value = prev;
      const fillRlsFields = () => {
        if (!rlsField) return;
        const selected = DataManager.getSource(rlsSource.value);
        const cols = selected
          ? selected.columns
          : Array.from(new Set(Object.values(DataManager.sources).flatMap(s => s.columns || [])));
        rlsField.innerHTML = cols.map(c => `<option value="${this._esc(c)}">${this._esc(c)}</option>`).join('')
          || '<option value="">(no columns)</option>';
      };
      fillRlsFields();
      rlsSource.onchange = fillRlsFields;
    }
  },

  _renderModelModal() {
    // Relationships + Visual ER Diagram
    const relDiagram = document.getElementById('rel-diagram-wrap');
    if (relDiagram) {
      const tableNames = Object.keys(ModelManager.tables || {});
      if (!tableNames.length) {
        relDiagram.innerHTML = '<div class="sidebar-empty">Load data sources to visualize the schema diagram.</div>';
      } else {
        const cardW = 160, gapX = 56, padX = 16, padY = 16, headerH = 26, rowH = 18;
        const maxPerRow = 3;
        const nodes = {};
        let maxHeight = 140;
        tableNames.forEach((name, idx) => {
          const tbl = ModelManager.tables[name];
          const cols = (tbl.columns || []).slice(0, 6);
          const colIdx = idx % maxPerRow;
          const rowIdx = Math.floor(idx / maxPerRow);
          const x = padX + colIdx * (cardW + gapX);
          const y = padY + rowIdx * 165;
          const h = headerH + Math.max(1, cols.length) * rowH + 8;
          nodes[name] = { name, cols, x, y, w: cardW, h, totalCols: (tbl.columns || []).length };
          maxHeight = Math.max(maxHeight, y + h + padY);
        });
        const svgW = Math.max(460, padX * 2 + Math.min(maxPerRow, tableNames.length) * cardW + Math.max(0, Math.min(maxPerRow, tableNames.length) - 1) * gapX);
        const linesSvg = (ModelManager.relationships || []).map(r => {
          const from = nodes[r.from.table];
          const to = nodes[r.to.table];
          if (!from || !to) return '';
          const x1 = from.x + (to.x >= from.x ? from.w : 0);
          const y1 = from.y + headerH + 10;
          const x2 = to.x + (to.x >= from.x ? 0 : to.w);
          const y2 = to.y + headerH + 10;
          const mx = (x1 + x2) / 2;
          const label = `${this._esc(r.from.column)} → ${this._esc(r.to.column)}`;
          return `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" fill="none" stroke="var(--accent)" stroke-width="2" marker-end="url(#er-arrow)"/>
            <text x="${mx}" y="${(y1 + y2) / 2 - 4}" text-anchor="middle" fill="var(--text-2)" font-size="9.5" font-family="Inter">${label}</text>`;
        }).join('');
        const cardsSvg = Object.values(nodes).map(n => {
          const colText = n.cols.map((c, i) => `<text x="${n.x + 8}" y="${n.y + headerH + 13 + i * rowH}" fill="var(--text-2)" font-size="10" font-family="Inter">${this._esc(String(c).slice(0, 20))}</text>`).join('');
          const more = n.totalCols > n.cols.length ? `<text x="${n.x + 8}" y="${n.y + headerH + 13 + n.cols.length * rowH}" fill="var(--text-3)" font-size="9" font-family="Inter">+${n.totalCols - n.cols.length} more</text>` : '';
          return `<g>
            <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="var(--bg-card)" stroke="var(--border-hover)" stroke-width="1"/>
            <rect x="${n.x}" y="${n.y}" width="${n.w}" height="${headerH}" rx="6" fill="var(--accent-muted)"/>
            <text x="${n.x + 8}" y="${n.y + 17}" fill="var(--text-1)" font-size="10.5" font-weight="700" font-family="Inter">${this._esc(n.name.slice(0, 18))}</text>
            ${colText}${more}
          </g>`;
        }).join('');
        relDiagram.innerHTML = `<svg width="${svgW}" height="${maxHeight}" viewBox="0 0 ${svgW} ${maxHeight}" style="display:block;min-width:100%;">
          <defs><marker id="er-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L7,3 z" fill="var(--accent)"/></marker></defs>
          ${linesSvg}${cardsSvg}
        </svg>`;
      }
    }

    const relList = document.getElementById('rel-list');
    if (relList) relList.innerHTML = ModelManager.relationships.length
      ? ModelManager.relationships.map(r=>`
        <div class="model-item">
          <span class="model-item-text">${this._esc(r.from.table)}.${this._esc(r.from.column)} → ${this._esc(r.to.table)}.${this._esc(r.to.column)}</span>
          <button class="model-item-del" data-del-rel="${this._esc(r.id)}">✕</button>
        </div>`).join('')
      : '<div class="sidebar-empty">No relationships yet. Add one above.</div>';

    // Measures
    const measList = document.getElementById('meas-list');
    if (measList) measList.innerHTML = ModelManager.measures.length
      ? ModelManager.measures.map(m=>`
        <div class="model-item">
          <span class="model-item-text"><strong>${this._esc(m.name)}</strong> <span class="model-expr">${this._esc(m.expression)}</span></span>
          <button class="model-item-del" data-del-meas="${this._esc(m.id)}">✕</button>
        </div>`).join('')
      : '<div class="sidebar-empty">No measures yet. Add one above.</div>';

    // Hierarchies
    const hierList = document.getElementById('hier-list');
    if (hierList) hierList.innerHTML = ModelManager.hierarchies.length
      ? ModelManager.hierarchies.map(h=>`
        <div class="model-item">
          <span class="model-item-text"><strong>${this._esc(h.name)}</strong> <span class="model-expr">${h.levels.map(l=>this._esc(l.column)).join(' › ')}</span></span>
          <button class="model-item-del" data-del-hier="${this._esc(h.id)}">✕</button>
        </div>`).join('')
      : '<div class="sidebar-empty">No hierarchies yet.</div>';

    // RLS Roles
    const rls = typeof RLSManager !== 'undefined' ? RLSManager : null;
    const rlsActiveSel = document.getElementById('rls-active-role');
    const rlsList = document.getElementById('rls-list');
    if (rls && rlsActiveSel) {
      rlsActiveSel.innerHTML = '<option value="">None (Full Access)</option>' +
        rls.roles.map(r => `<option value="${this._esc(r.id)}">${this._esc(r.name)}</option>`).join('');
      rlsActiveSel.value = rls.activeRoleId || '';
    }
    if (rls && rlsList) {
      rlsList.innerHTML = rls.roles.length
        ? rls.roles.map(r => {
            const active = r.id === rls.activeRoleId;
            const ruleSummary = (r.rules || []).map(rule => {
              const srcName = rule.sourceId ? (DataManager.getSource(rule.sourceId)?.name || rule.sourceId) : 'All sources';
              return `${srcName}: ${rule.field} ${rule.operator} "${rule.value}"`;
            }).join(' AND ');
            return `
              <div class="model-item">
                <span class="model-item-text">
                  <strong>${this._esc(r.name)}</strong>${active ? ' <span class="model-expr">(Active)</span>' : ''}
                  <span class="model-expr">${this._esc(ruleSummary || 'No rules')}</span>
                </span>
                <div style="display:flex;gap:6px;align-items:center;">
                  <button class="btn-secondary" style="padding:3px 8px;font-size:0.75rem;" data-rls-activate="${this._esc(r.id)}">${active ? 'Clear' : 'Activate'}</button>
                  <button class="model-item-del" data-rls-del="${this._esc(r.id)}" title="Delete role">✕</button>
                </div>
              </div>`;
          }).join('')
        : '<div class="sidebar-empty">No RLS roles defined yet.</div>';
    }

    // Data Lineage & Impact View (#mtab-lineage)
    const lineageList = document.getElementById('lineage-list');
    if (lineageList) {
      const sources = Object.values(DataManager.sources || {});
      const allWidgets = (this.state?.pages || []).flatMap(p => (p.widgets || []).map(w => ({ ...w, pageName: p.name })));
      lineageList.innerHTML = sources.length
        ? sources.map(s => {
            const wCount = allWidgets.filter(w => w.config?.dataSourceId === s.id).length;
            const mCount = (ModelManager.measures || []).filter(m => m.table === s.name).length;
            const rCount = (ModelManager.relationships || []).filter(r => r.from.table === s.name || r.to.table === s.name).length;
            const hCount = (ModelManager.hierarchies || []).filter(h => (h.levels || []).some(l => l.table === s.name)).length;
            return `
              <div class="model-item">
                <span class="model-item-text">
                  <strong>${this._esc(s.name)}</strong> <span class="model-expr">(${s.rowCount} rows · ${(s.columns || []).length} cols)</span>
                  <div class="model-expr">${wCount} widget(s) · ${mCount} measure(s) · ${rCount} relationship(s) · ${hCount} hierarchy(s)</div>
                </span>
              </div>`;
          }).join('')
        : '<div class="sidebar-empty">No data sources loaded yet.</div>';
    }
  },

  _bindModelModal() {
    // Tab switching
    document.querySelectorAll('.model-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.model-tab').forEach(t=>t.classList.remove('active'));
        document.querySelectorAll('.model-tab-content').forEach(c=>c.classList.remove('active'));
        tab.classList.add('active');
        document.getElementById('mtab-' + tab.dataset.mtab)?.classList.add('active');
      });
    });

    this._bindTransforms();
    this._bindTimeIntel();

    // Add relationship
    document.getElementById('rel-add-btn')?.addEventListener('click', () => {
      const fromT = document.getElementById('rel-from-table').value;
      const fromC = document.getElementById('rel-from-col').value;
      const toT   = document.getElementById('rel-to-table').value;
      const toC   = document.getElementById('rel-to-col').value;
      if (!fromT || !toT) { this.toast('Pick both tables.','error'); return; }
      ModelManager.addRelationship(fromT, fromC, toT, toC);
      this.saveState(); this._renderModelModal(); this._renderModel();
      this.toast('Relationship added.','success');
    });

    // Auto-detect relationships
    document.getElementById('rel-autodetect-btn')?.addEventListener('click', () => {
      const found = ModelManager.autoDetectRelationships();
      if (!found.length) {
        this.toast('No new matching relationships detected.', 'info');
        return;
      }
      this.saveState(); this._renderModelModal(); this._renderModel();
      this.toast(`Detected & added ${found.length} relationship(s) ✨`, 'success');
    });

    // Add measure
    document.getElementById('meas-add-btn')?.addEventListener('click', () => {
      const name = document.getElementById('meas-name').value.trim();
      const table = document.getElementById('meas-table').value;
      const expr  = document.getElementById('meas-expr').value.trim();
      if (!name || !expr) { this.toast('Name and expression required.','error'); return; }
      try {
        ModelManager.addMeasure(name, table, expr, document.getElementById('meas-format').value);
        this.saveState(); this._renderModelModal(); this._renderModel(); this._renderVizPanel();
        document.getElementById('meas-name').value=''; document.getElementById('meas-expr').value='';
        this.toast('Measure added.','success');
      } catch(e) { this.toast('Invalid measure: ' + e.message,'error'); }
    });

    // Hierarchy level builder (collect levels then create)
    const levels = [];
    const renderLevels = () => {
      const box = document.getElementById('hier-levels');
      if (!box) return;
      box.innerHTML = levels.map((l,i)=>`<div class="model-item"><span class="model-item-text">${i+1}. ${this._esc(l.table)}.${this._esc(l.column)}</span><button class="model-item-del" data-rm-hier-level="${i}">✕</button></div>`).join('');
      box.querySelectorAll('[data-rm-hier-level]').forEach(b=>b.addEventListener('click',()=>{
        levels.splice(Number(b.dataset.rmHierLevel),1);
        renderLevels();
      }));
    };
    document.getElementById('hier-add-level-btn')?.addEventListener('click', () => {
      const table = document.getElementById('hier-table').value;
      const col   = document.getElementById('hier-col').value;
      if (!col) return;
      levels.push({ table, column: col });
      renderLevels();
    });
    document.getElementById('hier-add-btn')?.addEventListener('click', () => {
      const name = document.getElementById('hier-name').value.trim();
      if (!name || !levels.length) { this.toast('Name and at least one level required.','error'); return; }
      ModelManager.addHierarchy(name, levels.slice());
      levels.length = 0;
      document.getElementById('hier-levels').innerHTML='';
      document.getElementById('hier-name').value='';
      this.saveState(); this._renderModelModal(); this._renderModel();
      this.toast('Hierarchy added.','success');
    });

    // RLS role controls
    document.getElementById('rls-active-role')?.addEventListener('change', e => {
      if (typeof RLSManager === 'undefined') return;
      RLSManager.setActiveRole(e.target.value || null);
      this._renderModelModal();
    });

    document.getElementById('rls-add-btn')?.addEventListener('click', () => {
      if (typeof RLSManager === 'undefined') return;
      const name = document.getElementById('rls-role-name')?.value.trim() || '';
      const sourceId = document.getElementById('rls-source')?.value || '';
      const field = document.getElementById('rls-field')?.value || '';
      const op = document.getElementById('rls-op')?.value || 'equals';
      const val = document.getElementById('rls-value')?.value.trim() || '';
      const hiddenRaw = document.getElementById('rls-hidden-cols')?.value || '';
      const hiddenColumns = hiddenRaw.split(',').map(s => s.trim()).filter(Boolean);
      if (!name || (!field && !hiddenColumns.length) || (!val && !hiddenColumns.length)) {
        this.toast('Role name and either a row rule or OLS hidden columns are required.', 'error');
        return;
      }
      const rules = (field && val) ? [{ sourceId: sourceId || null, field, operator: op, value: val }] : [];
      RLSManager.createRole(name, rules, hiddenColumns);
      document.getElementById('rls-role-name').value = '';
      document.getElementById('rls-value').value = '';
      const hcEl = document.getElementById('rls-hidden-cols');
      if (hcEl) hcEl.value = '';
      this._renderModelModal();
      this.toast('RLS / OLS role created.', 'success');
    });

    // Server Dataset & RLS policy sync buttons (#mtab-rls)
    const setRlsServerStatus = (msg) => {
      const el = document.getElementById('rls-server-status');
      if (el) { el.style.display = 'block'; el.textContent = msg; }
    };
    document.getElementById('rls-upload-dataset-btn')?.addEventListener('click', async () => {
      const token = localStorage.getItem('ds_session_token');
      if (!token) { this.toast('Sign in first to sync dataset to server.', 'error'); return; }
      const src = DataManager.getSource(this.state.activeSourceId);
      if (!src) { this.toast('Load or select an active dataset first.', 'error'); return; }
      try {
        const res = await fetch('/api/datasets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ id: src.id, name: src.name, rows: src.data, columns: src.columns })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) { setRlsServerStatus(json.error || 'Sync failed.'); this.toast(json.error || 'Dataset sync failed.', 'error'); return; }
        setRlsServerStatus(`☁️ Synced "${src.name}" (${src.rowCount} rows) to server dataset store (id: ${src.id}).`);
        this.toast('Dataset synced to server.', 'success');
      } catch (e) { setRlsServerStatus(`Error: ${e.message}`); }
    });
    document.getElementById('rls-sync-server-btn')?.addEventListener('click', async () => {
      const token = localStorage.getItem('ds_session_token');
      if (!token) { this.toast('Sign in first.', 'error'); return; }
      const role = typeof RLSManager !== 'undefined' ? RLSManager.getActiveRole() : null;
      if (!role || !role.rules?.length) { this.toast('Activate an RLS role first.', 'error'); return; }
      try {
        const r = role.rules[0];
        const res = await fetch('/api/rls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ name: role.name, role: '*', source: r.sourceId || '*', field: r.field, operator: r.operator, value: r.value, enabled: true })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          setRlsServerStatus(res.status === 403 ? 'Owner session role required to modify server RLS policies.' : (json.error || 'Sync failed.'));
          return;
        }
        setRlsServerStatus(`🛡️ Server RLS policy "${role.name}" persisted.`);
        this.toast('Role synced to server RLS.', 'success');
      } catch (e) { setRlsServerStatus(`Error: ${e.message}`); }
    });
    document.getElementById('rls-test-server-btn')?.addEventListener('click', async () => {
      const token = localStorage.getItem('ds_session_token');
      if (!token) { this.toast('Sign in first.', 'error'); return; }
      const srcId = this.state.activeSourceId;
      if (!srcId) { this.toast('Select an active dataset first.', 'error'); return; }
      try {
        const res = await fetch(`/api/datasets/${encodeURIComponent(srcId)}/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ limit: 100 })
        });
        const json = await res.json();
        if (!res.ok || !json.ok) { setRlsServerStatus(json.error || 'Sync dataset first, then query.'); return; }
        setRlsServerStatus(`🔍 Server RLS query returned ${json.rowCount} row(s) (${json.totalAfterRls} total after server RLS).`);
      } catch (e) { setRlsServerStatus(`Error: ${e.message}`); }
    });

    // Delete & RLS action handlers (delegated)
    document.getElementById('model-modal')?.addEventListener('click', e => {
      const delRel  = e.target.closest('[data-del-rel]');
      const delMeas = e.target.closest('[data-del-meas]');
      const delHier = e.target.closest('[data-del-hier]');
      const rlsAct  = e.target.closest('[data-rls-activate]');
      const rlsDel  = e.target.closest('[data-rls-del]');
      if (delRel)  { ModelManager.removeRelationship(delRel.dataset.delRel); }
      if (delMeas) { ModelManager.removeMeasure(delMeas.dataset.delMeas); }
      if (delHier) { ModelManager.removeHierarchy(delHier.dataset.delHier); }
      if (rlsAct && typeof RLSManager !== 'undefined') {
        const id = rlsAct.dataset.rlsActivate;
        RLSManager.setActiveRole(RLSManager.activeRoleId === id ? null : id);
        this._renderModelModal();
      }
      if (rlsDel && typeof RLSManager !== 'undefined') {
        RLSManager.deleteRole(rlsDel.dataset.rlsDel);
        this._renderPage();
        this._renderModelModal();
        this.toast('RLS role deleted.', 'info');
      }
      if (delRel || delMeas || delHier) {
        this.saveState(); this._renderModelModal(); this._renderModel();
        if (delMeas) this._renderVizPanel();
      }
    });
  },

  /* ─────────────────────────────────────────────
     TRANSFORMS (MODEL-3) — Power Query-like steps
     ───────────────────────────────────────────── */
  _bindTransforms() {
    const baseSel = document.getElementById('tf-base-source');
    const opSel   = document.getElementById('tf-op');
    const params  = document.getElementById('tf-step-params');
    if (!baseSel || !opSel || !params) return;

    let steps = [];

    const srcOpts = () => Object.values(DataManager.sources).map(s=>`<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`).join('');
    baseSel.innerHTML = srcOpts();

    const colOpts = (srcId) => {
      const src = DataManager.getSource(srcId);
      return src ? src.columns.map(c=>`<option value="${this._esc(c)}">${this._esc(c)}</option>`).join('') : '';
    };

    const renderParams = () => {
      const op = opSel.value;
      let h = '';
      if (op === 'merge' || op === 'append') {
        h += `<select class="form-input" id="tf-right">${srcOpts()}</select>`;
        if (op === 'merge') {
          h += `<input class="form-input" id="tf-lkey" placeholder="Left key col">`;
          h += `<input class="form-input" id="tf-rkey" placeholder="Right key col (optional)">`;
          h += `<select class="form-input" id="tf-join"><option value="inner">Inner</option><option value="left">Left</option><option value="right">Right</option><option value="outer">Outer</option></select>`;
        }
      } else if (op === 'pivot') {
        h += `<select class="form-input" id="tf-index">${colOpts(baseSel.value)}</select>`;
        h += `<select class="form-input" id="tf-cols">${colOpts(baseSel.value)}</select>`;
        h += `<select class="form-input" id="tf-vals">${colOpts(baseSel.value)}</select>`;
        h += `<select class="form-input" id="tf-agg"><option value="sum">Sum</option><option value="avg">Avg</option><option value="count">Count</option><option value="min">Min</option><option value="max">Max</option></select>`;
      } else if (op === 'unpivot') {
        h += `<input class="form-input" id="tf-idcols" placeholder="Id cols (comma)">`;
        h += `<input class="form-input" id="tf-valcols" placeholder="Value cols (comma)">`;
      } else if (op === 'splitColumn') {
        h += `<select class="form-input" id="tf-col">${colOpts(baseSel.value)}</select>`;
        h += `<input class="form-input" id="tf-delim" value="," placeholder="Delimiter">`;
        h += `<input class="form-input" id="tf-into" placeholder="New cols (comma)">`;
      } else if (op === 'fill') {
        h += `<select class="form-input" id="tf-col">${colOpts(baseSel.value)}</select>`;
        h += `<select class="form-input" id="tf-dir"><option value="down">Down</option><option value="up">Up</option></select>`;
      } else if (op === 'replace') {
        h += `<select class="form-input" id="tf-col">${colOpts(baseSel.value)}</select>`;
        h += `<input class="form-input" id="tf-find" placeholder="Find">`;
        h += `<input class="form-input" id="tf-repl" placeholder="Replace">`;
        h += `<select class="form-input" id="tf-match"><option value="exact">Exact</option><option value="contains">Contains</option></select>`;
      } else if (op === 'dedupe') {
        h += `<input class="form-input" id="tf-dcols" placeholder="Cols (blank = all)">`;
      } else if (op === 'customColumn') {
        h += `<input class="form-input" id="tf-cname" placeholder="New column name">`;
        h += `<input class="form-input" id="tf-expr" placeholder="e.g. Price * Qty">`;
      }
      params.innerHTML = h;
    };
    opSel.addEventListener('change', renderParams);
    baseSel.addEventListener('change', renderParams);
    renderParams();

    const stepsList = document.getElementById('tf-steps-list');
    const renderSteps = () => {
      if (!stepsList) return;
      stepsList.innerHTML = steps.length
        ? steps.map((st, idx) => `
          <div class="model-item">
            <span class="model-item-text"><strong>${idx + 1}. ${this._esc(st.op)}</strong> <span class="model-expr">${this._esc(JSON.stringify(st))}</span></span>
            <div style="display:flex;gap:4px;">
              <button type="button" class="model-item-del" data-tf-up="${idx}" title="Move step up">↑</button>
              <button type="button" class="model-item-del" data-tf-down="${idx}" title="Move step down">↓</button>
              <button type="button" class="model-item-del" data-tf-del="${idx}" title="Remove step">✕</button>
            </div>
          </div>`).join('')
        : '<div class="sidebar-empty">No applied transform steps yet.</div>';
    };
    renderSteps();

    stepsList?.addEventListener('click', e => {
      const up = e.target.closest('[data-tf-up]');
      const down = e.target.closest('[data-tf-down]');
      const del = e.target.closest('[data-tf-del]');
      if (up) {
        const i = Number(up.dataset.tfUp);
        if (i > 0) { const t = steps[i - 1]; steps[i - 1] = steps[i]; steps[i] = t; renderSteps(); }
      } else if (down) {
        const i = Number(down.dataset.tfDown);
        if (i < steps.length - 1) { const t = steps[i + 1]; steps[i + 1] = steps[i]; steps[i] = t; renderSteps(); }
      } else if (del) {
        steps.splice(Number(del.dataset.tfDel), 1);
        renderSteps();
      }
    });

    document.getElementById('tf-add-step-btn')?.addEventListener('click', () => {
      const op = opSel.value;
      const step = { op };
      const g = id => document.getElementById(id)?.value;
      if (op === 'merge' || op === 'append') {
        step.rightSource = g('tf-right');
        if (op === 'merge') { step.leftKey = g('tf-lkey'); step.rightKey = g('tf-rkey'); step.join = g('tf-join'); }
      } else if (op === 'pivot') {
        step.index = g('tf-index'); step.columns = g('tf-cols'); step.values = g('tf-vals'); step.agg = g('tf-agg');
      } else if (op === 'unpivot') {
        step.idCols = (g('tf-idcols')||'').split(',').map(s=>s.trim()).filter(Boolean);
        step.valueCols = (g('tf-valcols')||'').split(',').map(s=>s.trim()).filter(Boolean);
      } else if (op === 'splitColumn') {
        step.column = g('tf-col'); step.delimiter = g('tf-delim') || ','; step.into = (g('tf-into')||'').split(',').map(s=>s.trim()).filter(Boolean);
      } else if (op === 'fill') {
        step.column = g('tf-col'); step.direction = g('tf-dir');
      } else if (op === 'replace') {
        step.column = g('tf-col'); step.find = g('tf-find'); step.replace = g('tf-repl'); step.match = g('tf-match');
      } else if (op === 'dedupe') {
        step.columns = (g('tf-dcols')||'').split(',').map(s=>s.trim()).filter(Boolean);
      } else if (op === 'customColumn') {
        step.name = g('tf-cname'); step.expression = g('tf-expr');
      }
      steps.push(step);
      renderSteps();
    });

    document.getElementById('tf-preview-btn')?.addEventListener('click', () => {
      const src = DataManager.getSource(baseSel.value);
      const box = document.getElementById('tf-preview');
      if (!src) { box.innerHTML = '<div class="sidebar-empty">Pick a base source</div>'; return; }
      try {
        const rows = TransformEngine.preview(steps, src.data, 20);
        const cols = rows.length ? Object.keys(rows[0]) : [];
        box.innerHTML = `<div class="preview-info">${rows.length} rows · ${cols.length} cols</div>`
          + `<div class="preview-scroll"><table class="preview-table"><thead><tr>${cols.map(c=>`<th>${this._esc(c)}</th>`).join('')}</tr></thead>`
          + `<tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td>${this._esc(r[c]??'')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      } catch (e) { box.innerHTML = `<div class="sidebar-empty">Error: ${this._esc(e.message)}</div>`; }
    });

    document.getElementById('tf-create-btn')?.addEventListener('click', () => {
      const src = DataManager.getSource(baseSel.value);
      if (!src) { this.toast('Pick a base source.','error'); return; }
      if (!steps.length) { this.toast('Add at least one step.','error'); return; }
      try {
        const result = TransformEngine.apply(steps, src.data);
        const id = this._uid();
        const name = `Transformed: ${src.name}`;
        const out = DataManager.addSource(id, name, result);
        out.transform = { baseSource: src.id, steps };
        this.state.activeSourceId = id;
        ModelManager.syncFromDataManager();
        this.saveState();
        this.closeModal('model-modal');
        this._renderSidebar();
        this.toast(`"${out.name}" created — ${out.rowCount} rows ✅`,'success');
      } catch (e) { this.toast('Transform failed: ' + e.message, 'error'); }
    });
  },

  /* ─────────────────────────────────────────────
     TIME INTELLIGENCE (MODEL-5)
     ───────────────────────────────────────────── */
  _bindTimeIntel() {
    const srcSel = document.getElementById('ti-source');
    const colSel = document.getElementById('ti-datecol');
    const measSel = document.getElementById('ti-measure');
    const status = document.getElementById('ti-status');
    if (!srcSel || !colSel || !measSel) return;

    const fillCols = () => {
      const src = DataManager.getSource(srcSel.value);
      colSel.innerHTML = src ? src.columns.map(c=>`<option>${this._esc(c)}</option>`).join('') : '';
    };
    srcSel.innerHTML = Object.values(DataManager.sources).map(s=>`<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`).join('');
    fillCols();
    srcSel.addEventListener('change', fillCols);

    measSel.innerHTML = ModelManager.measures.map(m=>`<option>${this._esc(m.name)}</option>`).join('')
      || '<option value="">(no measures)</option>';

    document.getElementById('ti-gen-btn')?.addEventListener('click', () => {
      try {
        const table = TimeIntel.generateDateTable(srcSel.value, colSel.value);
        ModelManager.syncFromDataManager();
        this._renderSidebar();
        if (status) status.textContent = `Created ${table.name} (${table.rowCount} rows). Relate it to your data, then add time measures.`;
        this.toast('Date table generated.','success');
      } catch (e) { this.toast('Date table error: ' + e.message, 'error'); }
    });

    document.getElementById('ti-add-meas-btn')?.addEventListener('click', () => {
      const base = measSel.value;
      const tpl = document.getElementById('ti-template').value;
      if (!base || base === '(no measures)') { this.toast('Add a measure first.','error'); return; }
      const map = { YTD:'YTD', QTD:'QTD', MTD:'MTD', YoY:'YoY', MoM:'MoM' };
      const name = base + ' ' + tpl;
      const expr = map[tpl] + '(' + base + ')';
      try {
        ModelManager.addMeasure(name, ModelManager.measures.find(m=>m.name===base)?.table || Object.keys(ModelManager.tables)[0], expr, 'number');
        ModelManager.syncFromDataManager();
        this._renderModelModal(); this._renderModel(); this._renderVizPanel();
        this.toast('Time measure added: ' + name, 'success');
      } catch (e) { this.toast('Error: ' + e.message, 'error'); }
    });
  },

  /* ─────────────────────────────────────────────
     AI INSIGHTS MODAL
   ───────────────────────────────────────────── */
  _openInsights() {
    if (!Object.keys(DataManager.sources).length) { this.toast('Load a data source first.','error'); return; }
    this.openModal('insights-modal');
    const loading = document.getElementById('insights-loading');
    const results = document.getElementById('insights-results');
    loading.style.display = 'flex'; results.style.display = 'none';
    const srcId = this.state.activeSourceId || Object.keys(DataManager.sources)[0];
    this._getAiApiKey()
      .then(apiKey => InsightsEngine.generate(srcId, this.state.settings.aiProvider, apiKey))
      .then(r => {
        loading.style.display = 'none';
        results.style.display = 'flex';
        InsightsEngine.render(results, r);
      })
      .catch(e => {
        loading.style.display = 'none';
        results.style.display = 'flex';
        results.innerHTML = `<div class="insight-card"><div class="insight-title">Error</div><div class="insight-text">${this._esc(e.message)}</div></div>`;
      });
  },

  /* ─────────────────────────────────────────────
     SETTINGS MODAL
  ───────────────────────────────────────────── */
});
