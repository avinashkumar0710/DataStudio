/* ==============================================
   DataStudio - App feature module: visuals (app-visuals.js)
   Split out of app.js; attaches its methods to the App object.
   Must be loaded after app.js (see index.html).
   ============================================== */
'use strict';

Object.assign(App, {

  _addPage(save = true) {
    const id   = this._uid();
    const page = { id, name:`Page ${this.state.pages.length+1}`, widgets:[], filters:[] };
    this.state.pages.push(page);
    this.state.currentPageId = id;
    if (save) { this.saveState(); this._renderTabs(); this._renderPage(); this._renderSidebar(); }
    return page;
  },

  _deletePage(id) {
    if (this.state.pages.length <= 1) { this.toast('Cannot delete the last page.','error'); return; }
    // Destroy chart instances on that page
    const page = this.state.pages.find(p=>p.id===id);
    page?.widgets.forEach(w => ChartEngine.destroy(`canvas-${w.id}`));
    this.state.pages = this.state.pages.filter(p=>p.id!==id);
    if (this.state.currentPageId === id) this.state.currentPageId = this.state.pages[0].id;
    this.saveState(); this._renderTabs(); this._renderPage();
  },

  _renamePage(id, name) {
    const page = this.state.pages.find(p=>p.id===id);
    if (page && name) { page.name = name.trim(); this.saveState(); this._renderTabs(); }
  },

  getCurrentPage() { return this.state.pages.find(p=>p.id===this.state.currentPageId) || null; },

  /* ─────────────────────────────────────────────
     FILTERS
  ───────────────────────────────────────────── */

  _switchPage(id) {
    this.state.currentPageId = id;
    this.saveState();
    this._renderTabs();
    this._renderPage();
    this._renderSidebar();
  },

  /* ─────────────────────────────────────────────
     RENDER TABS
  ───────────────────────────────────────────── */
  _renderTabs() {
    const container = document.getElementById('page-tabs');
    container.innerHTML = this.state.pages.map(p => `
      <button class="page-tab ${p.id===this.state.currentPageId?'active':''}" data-page-id="${this._esc(p.id)}">
        ${this._esc(p.name)}
        <span class="tab-close" data-close-page="${this._esc(p.id)}" title="Delete page">✕</span>
      </button>
    `).join('');
  },

  /* ─────────────────────────────────────────────
     RENDER PAGE
  ───────────────────────────────────────────── */
  _renderPage() {
    const page = this.getCurrentPage();
    if (!page) return;
    const filters = this._activeFilters(page);
    CanvasManager.renderPage(page, filters);
    this._renderCrossFilterBar();
  },

  /* Re-render all widgets on the page EXCEPT the one with skipId.
     Used by slicers so toggling a checkbox doesn't reset the slicer's own DOM. */
  _renderOtherWidgets(skipId) {
    const page = this.getCurrentPage();
    if (!page) return;
    const filters = this._activeFilters(page);
    page.widgets.forEach(w => {
      if (w.id === skipId) return;
      const el = document.getElementById(`widget-${w.id}`);
      if (el) CanvasManager.refreshWidget(w.id, filters);
    });
  },

  /* ─────────────────────────────────────────────
     SIDEBAR
  ───────────────────────────────────────────── */
  _renderVizPanel() {
    const dsSelect = document.getElementById('viz-ds-select');
    const list     = document.getElementById('viz-list');
    if (!dsSelect || !list) return;

    const sources = Object.values(DataManager.sources);
    dsSelect.innerHTML = '<option value="">Select data source…</option>'
      + sources.map(s=>`<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`).join('');
    if (this.state.activeSourceId) dsSelect.value = this.state.activeSourceId;

    if (!sources.length) {
      list.innerHTML = '<div class="viz-empty">Load a data source to add visualizations.</div>';
      return;
    }

    list.innerHTML = CHART_TYPES.map(ct=>`
      <div class="viz-card" data-viz="${ct.id}">
        <div class="viz-card-head">
          <span class="viz-card-icon">${ct.icon}</span>
          <span class="viz-card-label">${ct.label}</span>
          <button class="viz-card-add" data-add-viz="${ct.id}" title="Add ${ct.label}">+</button>
        </div>
        <div class="viz-card-body" id="viz-body-${ct.id}"></div>
      </div>
    `).join('');

    // Populate config bodies for the currently selected source
    this._refreshVizBodies();
  },

  /* Fill each viz card's config body based on the selected data source. */
  _refreshVizBodies() {
    const dsId = document.getElementById('viz-ds-select')?.value;
    const src  = DataManager.getSource(dsId);
    CHART_TYPES.forEach(ct => {
      const body = document.getElementById(`viz-body-${ct.id}`);
      if (!body) return;
      if (!src) { body.innerHTML = '<div class="viz-empty">Select a data source above.</div>'; return; }
      body.innerHTML = this._buildFieldInputs(ct, src, {}, 'vz', body);
    });
  },

  /* ─────────────────────────────────────────────
     WIDGET MODAL (Add / Edit)
  ───────────────────────────────────────────── */
  openWidgetModal(editId = null) {
    const modal  = document.getElementById('widget-modal');
    const isEdit = !!editId;
    document.getElementById('widget-modal-title').textContent = isEdit ? 'Edit Widget' : 'Add Widget';
    document.getElementById('confirm-widget-btn').textContent = isEdit ? 'Save Changes' : 'Add to Dashboard';

    let editWidget = null;
    if (isEdit) editWidget = this.getCurrentPage()?.widgets.find(w=>w.id===editId) || null;

    let selectedType = editWidget?.type || 'bar';

    /* Build chart type grid */
    const grid = document.getElementById('chart-type-grid');
    grid.innerHTML = CHART_TYPES.map(ct=>`
      <div class="ct-card ${ct.id===selectedType?'active':''}" data-ct="${ct.id}">
        <span class="ct-icon">${ct.icon}</span>
        <span>${ct.label}</span>
      </div>
    `).join('');

    /* Populate data source select */
    const dsSelect = document.getElementById('widget-ds-select');
    const sources  = Object.values(DataManager.sources);
    dsSelect.innerHTML = '<option value="">Select data source…</option>'
      + sources.map(s=>`<option value="${this._esc(s.id)}">${this._esc(s.name)}</option>`).join('');
    if (editWidget) dsSelect.value = editWidget.config.dataSourceId || '';
    else if (this.state.activeSourceId) dsSelect.value = this.state.activeSourceId;

    /* Pre-fill title */
    document.getElementById('widget-title-input').value = editWidget?.title || '';

    const updateFields = () => {
      const dsId = dsSelect.value;
      const src  = DataManager.getSource(dsId);
      const ct   = CHART_TYPES.find(c=>c.id===selectedType);
      const cont = document.getElementById('widget-field-inputs');
      if (!src || !ct) { cont.innerHTML='<div class="sidebar-empty">Select a data source first</div>'; return; }
      cont.innerHTML = this._buildFieldInputs(ct, src, editWidget?.config || {}, 'wf');
      this._updatePreview(selectedType, dsId);
    };

    /* Attach type card clicks (overwrite via onclick/onchange to avoid listener leaks) */
    grid.onclick = e => {
      const card = e.target.closest('.ct-card');
      if (!card) return;
      grid.querySelectorAll('.ct-card').forEach(c=>c.classList.remove('active'));
      card.classList.add('active');
      selectedType = card.dataset.ct;
      updateFields();
    };

    dsSelect.onchange = updateFields;
    document.getElementById('widget-field-inputs').onchange = () => {
      // Rebuild from the CURRENT selections (not the saved config) so the user's
      // in-progress X/Y change is preserved and the hint/preview stay in sync.
      const dsId = dsSelect.value;
      const src  = DataManager.getSource(dsId);
      const ct   = CHART_TYPES.find(c=>c.id===selectedType);
      const cont = document.getElementById('widget-field-inputs');
      if (!src || !ct) return;
      const current = this._collectConfig(selectedType, dsId, src, 'wf', cont);
      cont.innerHTML = this._buildFieldInputs(ct, src, current, 'wf', cont);
      this._updatePreview(selectedType, dsId);
    };

    /* Confirm button */
    const btn    = document.getElementById('confirm-widget-btn');
    const newBtn = btn.cloneNode(true);
    btn.parentNode.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', () => {
      const dsId   = dsSelect.value;
      const src    = DataManager.getSource(dsId);
      const title  = document.getElementById('widget-title-input').value.trim() || CHART_TYPES.find(c=>c.id===selectedType)?.label || 'Widget';
      if (!dsId || !src) { this.toast('Select a data source.','error'); return; }
      const config = this._collectConfig(selectedType, dsId, src);

      if (isEdit) {
        const w = this.getCurrentPage()?.widgets.find(w=>w.id===editId);
        if (w) { w.type=selectedType; w.title=title; w.config=config; }
      } else {
        const page = this.getCurrentPage();
        const { w, h } = this._defaultSize();
        const page_widgets = page.widgets;
        const pos = CanvasManager.findNextSlot(page_widgets, w, h);
        page_widgets.push({ id:this._uid(), type:selectedType, title, x:pos.x, y:pos.y, w, h, config });
      }

      this.saveState();
      Logger.action(isEdit ? 'Widget edited' : 'Widget added (modal)', { type: selectedType, dsId, title });
      this.closeModal('widget-modal');
      this._renderPage();
      this.toast(isEdit ? 'Widget updated!':'Widget added! 🎉','success');
    });

    modal.classList.add('open');
    updateFields();
  },

  _defaultSize() {
    const sz = this.state.settings?.defaultWidgetSize || 'medium';
    const map = { small:{w:4,h:4}, medium:{w:6,h:5}, large:{w:8,h:6}, full:{w:12,h:5} };
    return map[sz] || map.medium;
  },

  _collectConfig(type, dsId, src, idPrefix='wf', container=document) {
    const q  = id => container.querySelector(`#${idPrefix}-${id}`);
    const g  = id => q(id)?.value;
    const gM = id => Array.from(q(id)?.selectedOptions||[]).map(o=>o.value);
    let conditionalFormatting = [];
    const rawConditionalFormatting = String(g('conditionalFormatting') || '').trim();
    if (rawConditionalFormatting) {
      try {
        const parsed = JSON.parse(rawConditionalFormatting);
        conditionalFormatting = Array.isArray(parsed) ? parsed : [parsed];
      } catch (e) {
        conditionalFormatting = [];
      }
    }
    const tooltipTemplate = String(g('tooltipTemplate') || '').trim();
    const hierarchy = g('hierarchy');
    const drillThroughPageId = g('drillThroughPageId');
    const rawForecast = g('forecastSteps');
    const forecastSteps = rawForecast ? Math.max(0, Math.min(24, Math.floor(Number(rawForecast) || 0))) : 0;
    const usePushdown = Boolean(q('usePushdown')?.checked);
    return {
      dataSourceId: dsId,
      xField:    g('xField'),   yField:   g('yField'),
      y2Field:   g('y2Field'),  sizeField:g('sizeField'),
      valueField:g('valueField'), aggFn:  g('aggFn') || 'sum',
      maxValue:  g('maxValue') ? Number(g('maxValue')) : null,
      binCount:  g('binCount') ? Number(g('binCount')) : null,
      columns:   gM('columns'),
      conditionalFormatting,
      tooltipTemplate: tooltipTemplate || undefined,
      ...(forecastSteps > 0 ? { forecastSteps } : {}),
      ...(usePushdown ? { usePushdown: true } : {}),
      ...(hierarchy ? { hierarchy } : {}),
      ...(drillThroughPageId ? { drillThroughPageId } : {}),
    };
  },

  /* Build the field configuration HTML for a chart type.
     `idPrefix` keeps element ids unique (e.g. 'wf' for modal, 'vz' for viz panel). */
  _buildFieldInputs(ct, src, saved, idPrefix) {
    const num = src.columns.filter(c=>src.types[c]==='number');
    const all = src.columns;
    const agg = `<option value="sum">Sum</option><option value="avg">Average</option><option value="count">Count</option><option value="min">Min</option><option value="max">Max</option>`;

    const measures = (typeof ModelManager !== 'undefined' && Array.isArray(ModelManager.measures)) ? ModelManager.measures : [];
    const sel = (id, opts, current, includeMeasures = false) => {
      const colOpts = opts.map(o=>`<option value="${this._esc(o)}" ${o===current?'selected':''}>${this._esc(o)}</option>`).join('');
      const measOpts = (includeMeasures && measures.length)
        ? `<optgroup label="📐 Measures">${measures.map(m => {
            const val = 'measure:' + m.name;
            return `<option value="${this._esc(val)}" ${val===current?'selected':''}>📐 ${this._esc(m.name)}</option>`;
          }).join('')}</optgroup>`
        : '';
      return `<select class="form-input" id="${this._esc(idPrefix)}-${this._esc(id)}">${colOpts}${measOpts}</select>`;
    };

    let html = '';
    if (ct.fields.includes('xField'))     html += `<div class="form-group"><label>X Axis (Category)</label>${sel('xField', all, saved.xField||all[0])}</div>`;
    if (ct.fields.includes('yField'))     html += `<div class="form-group"><label>Y Axis (Value)</label>${sel('yField', num.length?num:all, saved.yField||(num[0]||all[0]), true)}</div>`;
    if (ct.fields.includes('y2Field'))    html += `<div class="form-group"><label>Second Y (Line)</label>${sel('y2Field', num.length?num:all, saved.y2Field||(num[1]||num[0]||all[0]), true)}</div>`;
    if (ct.fields.includes('sizeField'))  html += `<div class="form-group"><label>Bubble Size</label>${sel('sizeField', num.length?num:all, saved.sizeField||(num[0]||all[0]))}</div>`;
    if (ct.fields.includes('valueField')) html += `<div class="form-group"><label>Value Column</label>${sel('valueField', num.length?num:all, saved.valueField||(num[0]||all[0]), true)}</div>`;
    if (ct.fields.includes('aggFn')) {
      const curAgg = saved.aggFn || 'sum';
      html += `<div class="form-group"><label>Aggregation</label><select class="form-input" id="${idPrefix}-aggFn">${agg.replace(`value="${curAgg}"`,`value="${curAgg}" selected`)}</select></div>`;
    }
    if (ct.fields.includes('maxValue'))   html += `<div class="form-group"><label>Max Value (Gauge)</label><input type="number" class="form-input" id="${idPrefix}-maxValue" placeholder="Auto" value="${saved.maxValue||''}"></div>`;
    if (ct.fields.includes('binCount'))   html += `<div class="form-group"><label>Bin Count (Histogram)</label><input type="number" class="form-input" id="${idPrefix}-binCount" placeholder="10" min="1" max="50" value="${saved.binCount||10}"></div>`;
    if (ct.id === 'line' || ct.id === 'area') {
      html += `<div class="form-group"><label>Forecast Periods (0 = off)</label><input type="number" class="form-input" id="${idPrefix}-forecastSteps" min="0" max="24" value="${Number(saved.forecastSteps) || 0}"><small>Linear trend projection using TimeIntel.forecast</small></div>`;
    }
    if (ct.fields.includes('columns')) {
      const savedCols = saved.columns || [];
      html += `<div class="form-group"><label>Columns to Show</label><select class="form-input" id="${this._esc(idPrefix)}-columns" multiple size="5">${all.map(c=>`<option value="${this._esc(c)}" ${savedCols.includes(c)?'selected':''}>${this._esc(c)}</option>`).join('')}</select><small>Hold Ctrl/Cmd to select multiple</small></div>`;
    }
    // Drill-down hierarchy (VIZ-5): only for category-based charts
    if (ct.fields.includes('xField') && ModelManager.hierarchies.length) {
      const hierOpts = '<option value="">— None —</option>' + ModelManager.hierarchies.map(h=>`<option value="${this._esc(h.name)}" ${saved.hierarchy===h.name?'selected':''}>${this._esc(h.name)}</option>`).join('');
      html += `<div class="form-group"><label>Drill-down Hierarchy</label><select class="form-input" id="${idPrefix}-hierarchy">${hierOpts}</select><small>Click a bar to drill into the next level</small></div>`;
    }
    // VIZ-5 drill-through: right-click a segment → open another page filtered to it
    if (ct.fields.includes('xField') && (this.state.pages || []).length > 1) {
      const pageOpts = '<option value="">— None —</option>' + (this.state.pages || []).map(p=>`<option value="${this._esc(p.id)}" ${saved.drillThroughPageId===p.id?'selected':''}>${this._esc(p.name)}</option>`).join('');
      html += `<div class="form-group"><label>Drill-through Target Page</label><select class="form-input" id="${idPrefix}-drillThroughPageId">${pageOpts}</select><small>Right-click a segment → open this page filtered to that value</small></div>`;
    }
    if (ct.fields.some(field => ['xField', 'yField', 'valueField', 'y2Field', 'sizeField'].includes(field))) {
      const rules = Array.isArray(saved.conditionalFormatting) ? JSON.stringify(saved.conditionalFormatting, null, 2) : '[]';
      html += `<div class="form-group"><label>Conditional Formatting (JSON)</label><textarea class="form-input" id="${idPrefix}-conditionalFormatting" rows="3" placeholder='[{"field":"Revenue","op":"greaterThan","value":600,"color":"#10b981"}]'>${this._esc(rules)}</textarea><small>Example: [{"field":"Revenue","op":"greaterThan","value":600,"color":"#10b981"}]</small></div>`;
      html += `<div class="form-group"><label>Tooltip Template</label><input class="form-input" id="${idPrefix}-tooltipTemplate" value="${this._esc(saved.tooltipTemplate || '{label}: {value}')}"><small>Use {label}, {value}, {series}</small></div>`;
      html += `<div class="form-group"><label class="checkbox-row" style="font-size:0.78rem;color:var(--text-2);"><input type="checkbox" id="${idPrefix}-usePushdown" ${saved.usePushdown ? 'checked' : ''}><span>⚡ Use Server SQLite Pushdown (synced datasets)</span></label></div>`;
    }
    return (html || '<div class="sidebar-empty">No configuration needed</div>') + this._cardinalityHint(ct, src, saved, idPrefix);
  },

  /* Warn when the chosen X-axis has a 1:1 relationship with the value column,
     which makes switching the category field produce an identical-looking chart. */
  _cardinalityHint(ct, src, saved, idPrefix) {
    if (!ct.fields.includes('xField') || !ct.fields.includes('yField')) return '';
    const xField = saved.xField || src.columns[0];
    const yField = saved.yField || src.columns.filter(c=>src.types[c]==='number')[0];
    if (!xField || !yField || String(yField).startsWith('measure:')) return '';

    const rows = src.data;
    const xVals = new Set();
    const yPerX = {};
    let xUnique = 0, yUnique = 0;
    rows.forEach(r => {
      const x = String(r[xField] ?? '(blank)');
      const y = String(r[yField] ?? '(blank)');
      if (!xVals.has(x)) { xVals.add(x); xUnique++; }
      if (!yPerX[x]) yPerX[x] = new Set();
      yPerX[x].add(y);
      yUnique++;
    });
    const yDistinct = new Set(rows.map(r => String(r[yField] ?? '(blank)'))).size;

    // 1:1 if every X maps to exactly one Y AND X count ≈ Y distinct count
    const isOneToOne = xUnique > 1 && Object.values(yPerX).every(s => s.size === 1) && xUnique === yDistinct;
    if (!isOneToOne) return '';

    return `<div class="field-hint warn">
      ⚠️ "${this._esc(xField)}" is unique per row (1:1 with "${this._esc(yField)}"). Switching the X-axis to another unique column will show the <strong>same values</strong> — only labels change. Pick a column with repeated values (e.g. a category) to see grouped/aggregated bars.
    </div>`;
  },

  /* Add a widget directly from the Visualizations panel (no review step). */
  _addWidgetDirect(type, dsId, configOverride = null, titleOverride = null) {
    const src = DataManager.getSource(dsId);
    if (!src) { this.toast('Select a data source first.','error'); return; }
    const ct  = CHART_TYPES.find(c=>c.id===type);
    const body = document.getElementById(`viz-body-${type}`) || document;
    const config = configOverride ? { dataSourceId: dsId, ...configOverride } : this._collectConfig(type, dsId, src, 'vz', body);
    const title  = titleOverride || ct?.label || 'Widget';
    const page   = this.getCurrentPage();
    const { w, h } = this._defaultSize();
    const pos = CanvasManager.findNextSlot(page.widgets, w, h);
    page.widgets.push({ id:this._uid(), type, title, x:pos.x, y:pos.y, w, h, config });
    Logger.action('Widget added', { type, dsId, title });
    this.saveState();
    this._renderPage();
    this.toast('Widget added! 🎉','success');
  },

  _updatePreview(type, dsId) {
    const src  = DataManager.getSource(dsId);
    const box  = document.getElementById('chart-preview-box');
    if (!box) return;

    if (!src) { box.innerHTML='<span class="preview-placeholder">Select a data source</span>'; return; }

    const config = this._collectConfig(type, dsId, src);
    const tmpW   = { id:'_prev', type, config };

    // Non-chart types
    if (['kpi','table','gauge'].includes(type)) {
      box.innerHTML='<span class="preview-placeholder">' + (type==='kpi'?'KPI Card':type==='table'?'Data Table':'Gauge') + ' preview not available here.</span>';
      return;
    }

    if (this._previewChart) { try{this._previewChart.destroy();}catch(e){} this._previewChart=null; }
    box.innerHTML = '<canvas id="preview-canvas" style="max-height:220px"></canvas>';
    const cfg = ChartEngine.buildConfig(tmpW, src.data.slice(0,200));
    if (cfg) {
      try { this._previewChart = new Chart(document.getElementById('preview-canvas'), cfg); } catch(e){}
    } else {
      box.innerHTML = '<span class="preview-placeholder">Not enough data to preview</span>';
    }
  },

  /* ─────────────────────────────────────────────
     DELETE WIDGET
  ───────────────────────────────────────────── */
  deleteWidget(id) {
    const page = this.getCurrentPage();
    if (!page) return;
    Logger.action('Widget deleted', { id });
    ChartEngine.destroy(`canvas-${id}`);
    page.widgets = page.widgets.filter(w=>w.id!==id);
    if (this.selectedWidgetId === id) this.selectedWidgetId = null;
    // Compact layout — remove any empty gaps left behind
    this._compactWidgets(page.widgets);
    this.saveState();
    this._renderPage();
    this.toast('Widget deleted.','info');
  },

  /* Gravity-pack: move every widget up to fill empty rows */
  _compactWidgets(widgets) {
    if (!widgets || widgets.length < 2) return;
    // Sort top-to-bottom, left-to-right
    widgets.sort((a, b) => a.y !== b.y ? a.y - b.y : a.x - b.x);

    const occupied = {};
    const key      = (c, r) => `${c},${r}`;

    const isFree = (x, y, w, h) => {
      for (let r = y; r < y + h; r++)
        for (let c = x; c < x + w; c++)
          if (occupied[key(c, r)]) return false;
      return true;
    };
    const occupy = (x, y, w, h) => {
      for (let r = y; r < y + h; r++)
        for (let c = x; c < x + w; c++)
          occupied[key(c, r)] = true;
    };

    widgets.forEach(widget => {
      // Try to move the widget as far up as possible
      let bestY = widget.y;
      for (let tryY = 0; tryY < widget.y; tryY++) {
        if (isFree(widget.x, tryY, widget.w, widget.h)) {
          bestY = tryY;
          break;
        }
      }
      widget.y = bestY;
      occupy(widget.x, widget.y, widget.w, widget.h);
    });
  },

  /* ─────────────────────────────────────────────
     DATA SOURCES
  ───────────────────────────────────────────── */

  /** Quick bookmark a widget/chart state directly from header menu or widget header button */
  quickBookmarkWidget(widgetId) {
    const page = this.getCurrentPage();
    const widget = page?.widgets?.find(w => w.id === widgetId);
    const title = widget ? widget.title : 'Chart View';
    this._captureBookmark(`🔖 ${title}`);
  },

  /** Export data for a specific widget to CSV */
  exportWidgetData(widgetId) {
    const page = this.getCurrentPage();
    const widget = page?.widgets?.find(w => w.id === widgetId);
    if (!widget) return;

    const src = DataManager.getSource(widget.config?.dataSourceId);
    if (!src || !src.data || !src.data.length) {
      this.toast('No data available to export.', 'error');
      return;
    }

    const filtered = DataManager.applyFilters(src.data, this._activeFilters(page), widget.config?.dataSourceId);
    if (typeof Papa !== 'undefined') {
      const csv = Papa.unparse(filtered);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(widget.title || 'chart_data').toLowerCase().replace(/\s+/g, '_')}_data.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      this.toast(`Exported ${widget.title || 'chart'} data as CSV.`, 'success');
    } else {
      this.toast('CSV exporter not available.', 'error');
    }
  },

  /* ── Presentation Mode ── */

  _presentIdx: 0,

  /** Wire presentation overlay prev/next/exit buttons */
  _bindPresentation() {
    document.getElementById('present-prev')?.addEventListener('click', () => this._navigatePresentation(-1));
    document.getElementById('present-next')?.addEventListener('click', () => this._navigatePresentation(+1));
    document.getElementById('present-exit')?.addEventListener('click', () => this._exitPresentation());
    // Keyboard navigation inside presentation mode
    document.addEventListener('keydown', e => {
      const overlay = document.getElementById('present-overlay');
      if (!overlay || overlay.style.display === 'none') return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); this._navigatePresentation(+1); }
      if (e.key === 'ArrowLeft'  || e.key === 'ArrowUp')   { e.preventDefault(); this._navigatePresentation(-1); }
      if (e.key === 'Escape')                               { e.preventDefault(); this._exitPresentation(); }
    });
  },

  /**
   * Enter presentation mode.
   * If bookmarks exist, cycle through them.
   * Otherwise fall back to cycling through all pages.
   */
  _enterPresentation() {
    const bms = this.state.bookmarks || [];
    const slides = bms.length
      ? bms.map(bm => ({ type: 'bookmark', id: bm.id, label: bm.name }))
      : this.state.pages.map(p => ({ type: 'page', id: p.id, label: p.name || 'Page' }));

    if (!slides.length) { this.toast('Nothing to present. Add bookmarks or pages first.', 'error'); return; }
    this._presentSlides = slides;
    this._presentIdx    = 0;
    document.getElementById('present-overlay').style.display = 'flex';
    document.body.style.overflow = 'hidden';
    this._showSlide(0);
    Logger.action('presentation-enter', { slides: slides.length });
  },

  /** Exit presentation mode and restore the normal view */
  _exitPresentation() {
    const overlay = document.getElementById('present-overlay');
    if (overlay) overlay.style.display = 'none';
    document.body.style.overflow = '';
    // Restore to slide that was showing
    const slide = (this._presentSlides || [])[this._presentIdx];
    if (slide) {
      if (slide.type === 'bookmark') {
        this._applyBookmark(slide.id);
      } else {
        this._switchPage(slide.id);
      }
    }
    Logger.action('presentation-exit');
  },

  /** Navigate to the next (+1) or previous (-1) slide */
  _navigatePresentation(dir) {
    const slides = this._presentSlides || [];
    if (!slides.length) return;
    this._presentIdx = (this._presentIdx + dir + slides.length) % slides.length;
    this._showSlide(this._presentIdx);
  },

  /**
   * Render the given slide index into the presentation stage.
   * Clones the live canvas element so charts render correctly.
   */
  async _showSlide(idx) {
    const slides = this._presentSlides || [];
    const slide  = slides[idx];
    if (!slide) return;

    // Apply the slide state first (switches page / applies bookmark)
    if (slide.type === 'bookmark') {
      this._applyBookmark(slide.id);
    } else {
      this._switchPage(slide.id);
    }

    // Update label
    const label = document.getElementById('present-label');
    if (label) label.textContent = `${idx + 1} / ${slides.length}  —  ${slide.label}`;

    // Wait for ChartEngine animation frame & Chart.js rendering to complete
    await new Promise(r => setTimeout(r, 120));

    // Snapshot the canvas grid into the stage
    const stage  = document.getElementById('present-stage');
    const canvas = document.getElementById('canvas-grid') || document.querySelector('.canvas-grid');
    if (stage && canvas) {
      // Remove any previous snapshot
      stage.innerHTML = '';
      // Use a screenshot-like clone (charts are on <canvas> so we convert to img)
      const clone = canvas.cloneNode(true);
      // Copy all <canvas> elements as images
      const srcCanvases = canvas.querySelectorAll('canvas');
      const dstCanvases = clone.querySelectorAll('canvas');
      srcCanvases.forEach((src, i) => {
        const img = document.createElement('img');
        try {
          img.src = src.toDataURL('image/png');
        } catch(e){}
        img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block';
        dstCanvases[i]?.replaceWith(img);
      });
      clone.style.cssText = 'width:100%;min-height:100%;overflow:visible;pointer-events:auto;background:var(--bg-base)';
      stage.appendChild(clone);
    }
  },

  /* ── Auto-Refresh Logic ── */
  _refreshTimer: null,
  
  _openRefreshModal() {
    this.openModal('refresh-modal');
    // Set initial select value based on running timer
    const select = document.getElementById('refresh-interval-select');
    if (select) {
      select.value = this._refreshInterval || '0';
    }
  },

  _bindRefreshEvents() {
    document.getElementById('refresh-interval-select')?.addEventListener('change', (e) => {
      const ms = Number(e.target.value);
      this._refreshInterval = ms;
      if (this._refreshTimer) clearInterval(this._refreshTimer);
      
      if (ms > 0) {
        this._refreshTimer = setInterval(() => this._triggerRefresh(), ms);
        this.toast(`Auto-refresh enabled: runs every ${ms / 1000}s.`, 'success');
      } else {
        this.toast('Auto-refresh disabled.', 'info');
      }
    });

    document.getElementById('refresh-now-btn')?.addEventListener('click', () => {
      this._triggerRefresh();
      this.closeModal('refresh-modal');
    });
  },

  async _triggerRefresh() {
    Logger.action('refresh-sources-start');
    const sources = Object.values(DataManager.sources);
    if (!sources.length) {
      this.toast('No active data sources to refresh.', 'warning');
      return;
    }
    
    this.toast('Refreshing data...', 'info');
    let successCount = 0;
    
    for (const src of sources) {
      if (src._apiMeta && src._apiMeta.url) {
        try {
          const req = this._buildApiRequestConfig(src._apiMeta);
          const res = await fetch(src._apiMeta.url, req);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const raw = await res.json();
          const rows = DataManager.parseJSON(JSON.stringify(raw), src._apiMeta.path || '');
          const updated = DataManager.addSource(src.id, src.name, rows);
          updated._apiMeta = src._apiMeta;
          successCount++;
        } catch(e) {
          console.warn(`Failed to refresh API source ${src.name}:`, e);
        }
      } else if (/^https?:\/\//i.test(src.name)) {
        try {
          const res = await fetch(src.name);
          const raw = await res.json();
          DataManager.addSource(src.id, src.name, raw);
          successCount++;
        } catch(e) {
          console.warn(`Failed to refresh API source ${src.name}:`, e);
        }
      } else {
        // Fallback: local CSV/JSON/SQLite sources simply get re-notified as success
        successCount++;
      }
    }
    
    // Rerender active page widgets
    const page = this.getCurrentPage();
    if (page) {
      ChartEngine.rerenderAll(page.widgets, this._activeFilters(page));
    }
    this.toast(`Refreshed ${successCount} data source(s).`, 'success');
  },

  /* ── Auto-Arrange Logic ── */
  _autoArrangeWidgets() {
    const page = this.getCurrentPage();
    if (!page || !page.widgets || !page.widgets.length) {
      this.toast('No widgets to arrange.', 'warning');
      return;
    }

    Logger.action('widgets-auto-arrange');
    
    // Sort widgets by type/complexity or layout
    // We will place them in a responsive, clean grid:
    // 2-column or 3-column layout depending on size, starting from top left
    let currentX = 0;
    let currentY = 0;
    let rowHeight = 0;
    const maxCols = 12;

    page.widgets.forEach(w => {
      const width = Math.max(1, Math.min(maxCols, Number(w.w) || 6));
      const height = Math.max(1, Number(w.h) || 5);

      if (currentX + width > maxCols) {
        currentX = 0;
        currentY += (rowHeight || height);
        rowHeight = 0;
      }

      w.x = currentX;
      w.y = currentY;

      currentX += width;
      rowHeight = Math.max(rowHeight, height);
    });

    // Save and render
    this.saveState();
    CanvasManager.renderPage(page, this._activeFilters(page));
    this.toast('Auto-arranged dashboard layout!', 'success');
  },
});
