/* ==============================================
   DataStudio - App feature module: filters (app-filters.js)
   Split out of app.js; attaches its methods to the App object.
   Must be loaded after app.js (see index.html).
   ============================================== */
'use strict';

Object.assign(App, {

  _renderFilters() {
    const list = document.getElementById('filter-list');
    const page = this.getCurrentPage();
    const filters = page?.filters || [];
    if (!filters.length) { list.innerHTML='<div class="sidebar-empty">No active filters</div>'; return; }
    list.innerHTML = filters.map((f,i)=>`
      <div class="filter-chip">
        <span class="filter-chip-text">${this._esc(f.column)} ${this._esc(f.operator)} "${this._esc(f.value)}"</span>
        <div class="filter-chip-actions">
          <button class="filter-chip-edit" data-edit-filter="${i}" title="Edit filter">✏️</button>
          <button class="filter-chip-del" data-del-filter="${i}" title="Remove filter">✕</button>
        </div>
      </div>
    `).join('');
  },

  /* ─────────────────────────────────────────────
     VISUALIZATIONS PANEL (middle)
  ───────────────────────────────────────────── */
  _addFilter(col, op, val) {
    const page = this.getCurrentPage();
    if (!page) return;
    if (!page.filters) page.filters = [];
    page.filters.push({ column:col, operator:op, value:val });
    this.saveState();
    this._renderFilters();
    this._renderPage();
    this.toast('Filter applied.','success');
  },

  _editFilter(idx, col, op, val) {
    const page = this.getCurrentPage();
    if (!page?.filters || idx < 0 || idx >= page.filters.length) return;
    page.filters[idx] = { column:col, operator:op, value:val };
    this.saveState();
    this._renderFilters();
    this._renderPage();
    this.toast('Filter updated.','success');
  },

  _removeFilter(idx) {
    const page = this.getCurrentPage();
    if (!page?.filters) return;
    page.filters.splice(idx, 1);
    this.saveState();
    this._renderFilters();
    this._renderPage();
  },

  /* ── Cross-filtering (VIZ-4): click a chart segment to filter the page ── */
  toggleCrossFilter(widget, field, value) {
    const page = this.getCurrentPage();
    if (!page) return;
    if (!page.crossFilters) page.crossFilters = [];
    // A cross-filter is keyed by field so re-clicking another value on the same
    // field replaces it; clicking the same value again clears it (toggle).
    const existing = page.crossFilters.find(f => f.field === field);
    if (existing) {
      if (existing.value === value) {
        page.crossFilters = page.crossFilters.filter(f => f.field !== field);
      } else {
        existing.value = value;
      }
    } else {
      page.crossFilters.push({ field, value, sourceId: widget.config.dataSourceId });
    }
    Logger.action('Cross-filter toggled', { field, value });
    this.saveState();
    this._renderCrossFilterBar();
    this._renderPage();
    this.toast(existing && existing.value === value ? 'Cross-filter cleared' : `Filtered by ${field} = ${value}`, 'info');
  },

  clearCrossFilters() {
    const page = this.getCurrentPage();
    if (!page) return;
    page.crossFilters = [];
    this.saveState();
    this._renderCrossFilterBar();
    this._renderPage();
    this.toast('All cross-filters cleared', 'info');
  },

  /* ── Drill-down (VIZ-5): click a category to descend the widget's hierarchy ── */
  drillDown(widget, label) {
    const hier = ModelManager.getHierarchy(widget.config.hierarchy);
    if (!hier) return;
    if (!widget.drillPath) widget.drillPath = [];
    const levelIdx = widget.drillPath.length; // current level we're viewing
    // The level we just clicked is at levelIdx; descend to levelIdx+1
    widget.drillPath.push({ field: hier.levels[levelIdx]?.column || widget.config.xField, value: label });

    const nextLevel = hier.levels[levelIdx + 1];
    if (!nextLevel) {
      // Already at the deepest level — toggle back to top
      widget.drillPath = [];
      this.toast('Drill reset to top level', 'info');
    } else {
      widget.config.xField = nextLevel.column;
      this.toast(`Drilled into ${label} → ${nextLevel.column}`, 'info');
    }
    Logger.action('Drill-down', { widget: widget.id, label, hierarchy: hier.name });
    this.saveState();
    CanvasManager.refreshWidget(widget.id, this._activeFilters(this.getCurrentPage()));
    this._renderDrillBreadcrumb(widget);
  },

  resetDrill(widget) {
    widget.drillPath = [];
    const hier = ModelManager.getHierarchy(widget.config.hierarchy);
    if (hier && hier.levels[0]) widget.config.xField = hier.levels[0].column;
    this.saveState();
    CanvasManager.refreshWidget(widget.id, this._activeFilters(this.getCurrentPage()));
    this._renderDrillBreadcrumb(widget);
  },

  /* ── Drill-through (VIZ-5): jump to another page filtered to a segment ──
     Right-click a chart segment → open `widget.config.drillThroughPageId`
     with a cross-filter on (xField = label). A "back" crumb lets the user
     return to the source page and clears the injected filter. */
  drillThrough(widget, label) {
    const targetId = widget?.config?.drillThroughPageId;
    if (!targetId) { this.toast('No drill-through page set for this widget.', 'error'); return; }
    const sourcePage = this.getCurrentPage();
    const target = (this.state.pages || []).find(p => p.id === targetId);
    if (!target) { this.toast('Drill-through target page was deleted.', 'error'); return; }
    const field = widget.config.xField;
    if (!field) { this.toast('This widget has no category field to drill on.', 'error'); return; }
    if (!target.crossFilters) target.crossFilters = [];
    target.crossFilters = target.crossFilters.filter(f => f.field !== field);
    target.crossFilters.push({
      field, value: String(label),
      sourceId: widget.config.dataSourceId,
      drillThrough: true,
      fromPageId: sourcePage ? sourcePage.id : null,
    });
    this.state.currentPageId = targetId;
    Logger.action('Drill-through', { widget: widget.id, field, label, from: sourcePage?.id, to: targetId });
    this.saveState();
    this._renderTabs();
    this._renderPage();
    this._renderSidebar();
    this.toast(`Drilled through to ${target.name} — ${field} = ${label}`, 'info');
  },

  /* Return from a drill-through: back to the source page, drop the filter. */
  drillThroughBack() {
    const page = this.getCurrentPage();
    const injected = (page?.crossFilters || []).find(f => f.drillThrough && f.fromPageId);
    if (injected) {
      page.crossFilters = page.crossFilters.filter(f => f !== injected);
      const back = (this.state.pages || []).find(p => p.id === injected.fromPageId);
      if (back) this.state.currentPageId = back.id;
      this.saveState();
      this._renderTabs();
      this._renderPage();
      this._renderSidebar();
      this.toast('Back from drill-through.', 'info');
      return;
    }
    this.toast('No drill-through to go back from.', 'info');
  },

  /* Segment picker: list the widget's grouped categories so the user can
     choose which value to drill through on. */
  openDrillThroughModal(widgetId) {
    const page = this.getCurrentPage();
    const widget = page?.widgets?.find(w => w.id === widgetId);
    if (!widget) return;
    const src = DataManager.getSource(widget.config?.dataSourceId);
    const field = widget.config?.xField;
    const target = (this.state.pages || []).find(p => p.id === widget.config?.drillThroughPageId);
    if (!src || !field || !target) { this.toast('Drill-through is not configured.', 'error'); return; }
    let labels = [];
    try {
      const grouped = widget.config.yField
        ? DataManager.groupBy(src.data, field, widget.config.yField, widget.config.aggFn || 'sum')
        : null;
      labels = grouped && grouped.length
        ? grouped.map(g => String(g.label ?? ''))
        : [...new Set(src.data.map(r => String(r[field] ?? '(blank)')))];
    } catch (e) {
      labels = [...new Set(src.data.map(r => String(r[field] ?? '(blank)')))];
    }
    labels = labels.filter((v, i, a) => v !== '' && a.indexOf(v) === i).slice(0, 60);
    if (!labels.length) { this.toast('No values to drill through on.', 'error'); return; }
    let modal = document.getElementById('drillthrough-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal-overlay';
      modal.id = 'drillthrough-modal';
      modal.innerHTML = `
        <div class="modal modal-sm">
          <div class="modal-header"><h2>Drill Through</h2><button class="modal-close" data-close="drillthrough-modal">✕</button></div>
          <div class="modal-body">
            <p class="sample-intro" id="drillthrough-sub"></p>
            <div class="form-group"><label>Value</label><select class="form-input" id="drillthrough-value"></select></div>
            <div class="modal-actions">
              <button class="btn-secondary" data-close="drillthrough-modal">Cancel</button>
              <button class="btn-primary" id="drillthrough-go">Open Page</button>
            </div>
          </div>
        </div>`;
      document.body.appendChild(modal);
      modal.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => this.closeModal('drillthrough-modal')));
    }
    modal.querySelector('#drillthrough-sub').textContent =
      `"${widget.title}" → ${target.name} filtered by ${field}`;
    const sel = modal.querySelector('#drillthrough-value');
    sel.innerHTML = labels.map(l => `<option value="${this._esc(l)}">${this._esc(l)}</option>`).join('');
    const go = modal.querySelector('#drillthrough-go');
    const fresh = go.cloneNode(true);
    go.parentNode.replaceChild(fresh, go);
    fresh.addEventListener('click', () => {
      this.closeModal('drillthrough-modal');
      this.drillThrough(widget, sel.value);
    });
    this.openModal('drillthrough-modal');
  },

  _renderDrillBreadcrumb(widget) {
    const el = document.getElementById(`wbody-${widget.id}`);
    if (!el) return;
    let crumb = el.parentElement.querySelector('.drill-breadcrumb');
    if (!widget.drillPath || !widget.drillPath.length) {
      if (crumb) crumb.remove();
      return;
    }
    if (!crumb) {
      crumb = document.createElement('div');
      crumb.className = 'drill-breadcrumb';
      el.parentElement.insertBefore(crumb, el);
    }
    const parts = widget.drillPath.map(d => d.value);
    crumb.innerHTML = parts.map((p,i)=>`<span class="drill-crumb">${this._esc(p)}</span>${i<parts.length-1?'<span class="drill-sep">›</span>':''}`).join('')
      + `<button class="drill-reset" data-drill-reset="${this._esc(widget.id)}">Reset</button>`;
    crumb.querySelector('[data-drill-reset]')?.addEventListener('click', e => {
      e.stopPropagation();
      const w = this.getCurrentPage().widgets.find(x => x.id === e.target.dataset.drillReset);
      if (w) this.resetDrill(w);
    });
  },

  /* Combine manual page filters + cross-filters into a single predicate list */
  _activeFilters(page) {
    const filters = (page?.filters || []).map(f => ({ column: f.column, op: f.operator, value: f.value }));
    (page?.crossFilters || []).forEach(cf => {
      filters.push({ column: cf.field, op: cf.operator || 'equals', value: cf.value, ...(cf.multi ? { multi: true } : {}) });
    });
    return filters;
  },

  _renderCrossFilterBar() {
    let bar = document.getElementById('cross-filter-bar');
    const page = this.getCurrentPage();
    const cfs = page?.crossFilters || [];
    if (!cfs.length) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'cross-filter-bar';
      bar.className = 'cross-filter-bar';
      document.getElementById('canvas-grid')?.parentElement?.insertBefore(bar, document.getElementById('canvas-grid'));
    }
    bar.innerHTML = '<span class="cf-label">Filters:</span>' + cfs.map((cf,i)=>
      `<span class="cf-chip${cf.drillThrough ? ' drill-through' : ''}" data-cf="${i}">${cf.drillThrough ? '🔎 ' : ''}${cf.synced ? '🔗 ' : ''}${this._esc(cf.field)} ${cf.operator === 'between_dates' ? 'in' : '='} ${this._esc(cf.value)} <button class="cf-x">✕</button></span>`
    ).join('') + (cfs.some(cf => cf.drillThrough) ? `<button class="cf-back" id="cf-back-btn">← Back</button>` : ``) + `<button class="cf-clear" id="cf-clear-btn">Clear all</button>`;
    bar.querySelector('#cf-back-btn')?.addEventListener('click', () => this.drillThroughBack());
    bar.querySelector('#cf-clear-btn')?.addEventListener('click', () => this.clearCrossFilters());
    bar.querySelectorAll('[data-cf]').forEach(chip => {
      chip.querySelector('.cf-x')?.addEventListener('click', e => {
        e.stopPropagation();
        const page2 = this.getCurrentPage();
        if (page2?.crossFilters) page2.crossFilters.splice(Number(chip.dataset.cf), 1);
        this.saveState(); this._renderCrossFilterBar(); this._renderPage();
      });
    });
  },

  openFilterModal(editIdx = null) {
    const src = DataManager.getSource(this.state.activeSourceId);
    if (!src) { this.toast('Select a data source first.','error'); return; }
    const sel = document.getElementById('filter-column-select');
    sel.innerHTML = src.columns.map(c=>`<option>${this._esc(c)}</option>`).join('');
    
    const page = this.getCurrentPage();
    const modal = document.getElementById('filter-modal');
    const titleEl = document.querySelector('#filter-modal h2');
    
    if (editIdx !== null && editIdx >= 0) {
      const filter = page?.filters?.[editIdx];
      if (!filter) return;
      if (titleEl) titleEl.textContent = 'Edit Page Filter';
      document.getElementById('filter-column-select').value = filter.column;
      document.getElementById('filter-operator-select').value = filter.operator;
      document.getElementById('filter-value-input').value = filter.value;
      document.getElementById('confirm-filter-btn').textContent = 'Save Changes';
      modal.dataset.editIndex = editIdx;
    } else {
      if (titleEl) titleEl.textContent = 'Add Page Filter';
      document.getElementById('filter-column-select').value = src.columns[0] || '';
      document.getElementById('filter-operator-select').value = 'equals';
      document.getElementById('filter-value-input').value = '';
      document.getElementById('confirm-filter-btn').textContent = 'Apply Filter';
      modal.dataset.editIndex = '';
    }
    this.openModal('filter-modal');
  },

  /* ─────────────────────────────────────────────
     THEME
  ───────────────────────────────────────────── */
});
