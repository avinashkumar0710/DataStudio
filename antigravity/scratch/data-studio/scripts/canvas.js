/* ==============================================
   DataStudio — Canvas / Widget Manager (canvas.js)
   ============================================== */
'use strict';

const CanvasManager = {

  /* ── Render entire page ── */
  renderPage(page, filters = []) {
    const grid  = document.getElementById('canvas-grid');
    const empty = document.getElementById('canvas-empty-state');

    // Remove existing widgets (not the empty state)
    Array.from(grid.querySelectorAll('.widget')).forEach(el => el.remove());

    if (!page || !page.widgets || !page.widgets.length) {
      empty.style.display = 'flex';
      return;
    }
    empty.style.display = 'none';
    const isMobile = Boolean(document.getElementById('canvas-area')?.classList?.contains('mobile-preview'));
    const widgets = page.widgets.slice();
    if (isMobile) {
      widgets.sort((a, b) => ((a.mobileOrder ?? page.widgets.indexOf(a)) - (b.mobileOrder ?? page.widgets.indexOf(b))));
    }
    widgets.forEach(w => this.appendWidget(w, page, filters));
  },

  /* ── Append one widget ── */
  appendWidget(widget, page, filters) {
    const grid = document.getElementById('canvas-grid');
    const el   = this.buildElement(widget);
    grid.appendChild(el);
    this.renderContent(widget, el, filters);
    this.bindWidgetEvents(el, widget, page);
  },

  /* ── Build the DOM element ── */
  buildElement(w) {
    const safeId = App._esc(w.id);
    const el = document.createElement('div');
    el.className = `widget${w.mobileHidden ? ' mobile-hidden' : ''}`;
    el.id = `widget-${w.id}`;
    el.style.cssText = `grid-column:${w.x+1} / span ${w.w}; grid-row:${w.y+1} / span ${w.h};`;
    el.innerHTML = `
      <div class="widget-header">
        <span class="widget-title" title="${App._esc(w.title)}">${App._esc(w.title)}</span>
        <div class="widget-actions">
          <button class="wact-btn mobile-only-btn" data-waction="m-up" title="Move Up (Mobile)">↑</button>
          <button class="wact-btn mobile-only-btn" data-waction="m-down" title="Move Down (Mobile)">↓</button>
          <button class="wact-btn mobile-only-btn" data-waction="m-hide" title="${w.mobileHidden ? 'Show on Mobile' : 'Hide on Mobile'}">${w.mobileHidden ? '👁‍🗨' : '👁'}</button>
          <button class="wact-btn${w.annotation ? ' active' : ''}" data-waction="note" title="${w.annotation ? 'Annotation: ' + App._esc(w.annotation) : 'Add Annotation Note'}">${w.annotation ? '💬' : '🗨️'}</button>
          <button class="wact-btn" data-waction="bm"   title="Quick Bookmark View">🔖</button>
          <button class="wact-btn" data-waction="exp"  title="Export Chart Data">📥</button>
          <button class="wact-btn" data-waction="edit" title="Edit">✏️</button>
          <button class="wact-btn danger" data-waction="del" title="Delete">🗑</button>
        </div>
      </div>
      <div class="widget-body${w.type === 'table' ? ' no-padding' : ''}" id="wbody-${safeId}"></div>
      <div class="resize-handle" data-wid="${safeId}" title="Drag corner to resize">
        <span class="resize-size-badge" id="rsz-${safeId}">${w.w}×${w.h}</span>
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
          <line x1="11" y1="4"  x2="4"  y2="11"/>
          <line x1="11" y1="8"  x2="8"  y2="11"/>
          <line x1="11" y1="11" x2="11" y2="11" stroke-width="2"/>
        </svg>
      </div>
    `;
    return el;
  },

  /* ── Render widget content by type ── */
  renderContent(widget, el, filters) {
    const body = el.querySelector(`#wbody-${widget.id}`);
    if (!body) return;

    const { type } = widget;

    if (type === 'kpi')   { this._renderKPI(body, widget, filters);   return; }
    if (type === 'table') { this._renderTable(body, widget, filters); return; }
    if (type === 'gauge') { this._renderGauge(body, widget, filters); return; }
    if (type === 'slicer'){ this._renderSlicer(body, widget, filters); return; }
    if (type === 'dateslicer') { this._renderDateSlicer(body, widget, filters); return; }
    if (type === 'narrative')  { this._renderNarrative(body, widget, filters);  return; }
    if (type === 'text')       { this._renderText(body, widget);                return; }

    // Chart types
    const wrap = document.createElement('div');
    wrap.className = 'chart-canvas-wrap';
    wrap.style.cssText = 'flex:1;min-height:0;position:relative;';
    const canvas = document.createElement('canvas');
    canvas.id = `canvas-${widget.id}`;
    wrap.appendChild(canvas);
    body.appendChild(wrap);

    const src = DataManager.getSource(widget.config.dataSourceId);
    if (!src) { body.innerHTML = '<div class="widget-no-data"><span>🔌</span>No data source</div>'; return; }

    // Optional Server SQLite Pushdown mode for large synced datasets
    if (widget.config.usePushdown && typeof DataManager.queryPushdown === 'function') {
      const valField = widget.config.yField || widget.config.valueField || '';
      const canPush = valField && !String(valField).startsWith('measure:') && widget.config.xField;
      if (canPush) {
        DataManager.queryPushdown(widget.config.dataSourceId, {
          filters,
          groupBy: widget.config.xField,
          valueField: valField,
          aggFn: widget.config.aggFn || 'sum'
        }).then(res => {
          const rows = (res && res.ok && Array.isArray(res.rows) && res.rows.length)
            ? res.rows
            : DataManager.applyFilters(src.data, filters, widget.config.dataSourceId);
          if (!rows.length) { body.innerHTML = '<div class="widget-no-data"><span>📭</span>No data after filters</div>'; return; }
          ChartEngine.render(`canvas-${widget.id}`, widget, rows);
          this._appendAnnotationBanner(body, widget);
        }).catch(() => {
          const fallback = DataManager.applyFilters(src.data, filters, widget.config.dataSourceId);
          ChartEngine.render(`canvas-${widget.id}`, widget, fallback);
          this._appendAnnotationBanner(body, widget);
        });
        return;
      }
    }

    const filtered = DataManager.applyFilters(src.data, filters, widget.config.dataSourceId);
    if (!filtered.length) { body.innerHTML = '<div class="widget-no-data"><span>📭</span>No data after filters</div>'; return; }

    requestAnimationFrame(() => {
      ChartEngine.render(`canvas-${widget.id}`, widget, filtered);
      this._appendAnnotationBanner(body, widget);
    });
  },

  _appendAnnotationBanner(body, widget) {
    // SHARE-6: threaded comments. Legacy single `annotation` string is shown
    // as the first thread entry so old dashboards keep their note.
    const threads = Array.isArray(widget.comments) ? widget.comments : [];
    const legacy = widget.annotation ? [{ text: widget.annotation, legacy: true }] : [];
    const all = [...legacy, ...threads];
    if (!all.length) return;
    const open = threads.filter(c => !c.resolved).length + (widget.annotation ? 1 : 0);
    const existing = body.querySelector('.widget-annotation-banner');
    if (existing) existing.remove();
    const banner = document.createElement('div');
    banner.className = 'widget-annotation-banner';
    banner.style.cssText = 'padding:4px 9px; background:var(--accent-muted); border-top:1px dashed var(--accent); color:var(--accent); font-size:0.75rem; display:flex; align-items:center; justify-content:space-between; gap:6px; flex-shrink:0; margin-top:auto; cursor:pointer;';
    const latest = all[all.length - 1];
    const latestText = String(latest.text || '').slice(0, 80);
    const escapedLegacy = widget.annotation ? App._esc(widget.annotation) : '';

    banner.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;overflow:hidden;">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${App._esc(latestText)}${all.length > 1 ? ` <em>(${all.length} threads${open ? `, ${open} open` : ''})</em>` : ''}</span>
        ${widget.annotation ? `<span style="font-size:0.6rem;opacity:0.55;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📌 ${escapedLegacy}</span>` : ''}
      </div>
      <span style="font-size:0.7rem;opacity:0.8;">Open →</span>
    `;
    banner.addEventListener('click', (e) => {
      e.stopPropagation();
      App.openCommentsModal(widget.id);
    });
    body.appendChild(banner);
  },

  /* ── KPI Card ── */
  _renderKPI(body, widget, filters) {
    const { config } = widget;
    const src = DataManager.getSource(config.dataSourceId);
    if (!src) { body.innerHTML = '<div class="kpi-wrap"><div class="kpi-value">—</div></div>'; return; }

    const data   = DataManager.applyFilters(src.data, filters, config.dataSourceId);
    const fieldSpec = String(config.valueField || '');
    if (fieldSpec.startsWith('measure:')) {
      const measureName = fieldSpec.slice('measure:'.length);
      const MM = typeof ModelManager !== 'undefined' ? ModelManager : globalThis.ModelManager;
      const ME = typeof MeasureEvaluator !== 'undefined' ? MeasureEvaluator : globalThis.MeasureEvaluator;
      const m = MM && typeof MM.getMeasure === 'function' ? MM.getMeasure(measureName) : null;
      let rawVal = 0;
      if (m) {
        try {
          rawVal = /\b(YTD|QTD|MTD|YOY|MOM|MOVINGAVG)\s*\(/i.test(m.expression)
            ? MM.evaluateMeasure(measureName, [])
            : (typeof ME === 'function' ? new ME(data, m.table, [], MM).evaluate(m.expression) : MM.evaluateMeasure(measureName, []));
        } catch (e) { rawVal = 0; }
      }
      const numVal = Number(rawVal);
      const val = Number.isFinite(numVal) ? numVal : 0;
      const fmt = m?.format === 'percent' ? `${val.toFixed(1)}%` : m?.format === 'currency' ? `$${this.fmtNum(val)}` : this.fmtNum(val);
      body.innerHTML = `
        <div class="kpi-wrap">
          <div class="kpi-value">${App._esc(fmt)}</div>
          <div class="kpi-label">${App._esc(measureName)} <span style="opacity:0.6">(measure)</span></div>
          <div class="kpi-bar"><div class="kpi-bar-fill" style="width:100%"></div></div>
        </div>
      `;
      return;
    }

    const vals   = data.map(r => Number(r[config.valueField])).filter(v => !isNaN(v));
    const minVal = vals.length ? vals.reduce((a, b) => (b < a ? b : a), vals[0]) : 0;
    const maxVal = vals.length ? vals.reduce((a, b) => (b > a ? b : a), vals[0]) : 0;
    const aggFn  = config.aggFn || 'sum';
    let value    = 0;
    switch (aggFn) {
      case 'sum':   value = vals.reduce((a,b)=>a+b,0); break;
      case 'avg':   value = vals.reduce((a,b)=>a+b,0) / (vals.length||1); break;
      case 'count': value = data.length; break;
      case 'min':   value = minVal; break;
      case 'max':   value = maxVal; break;
      default:      value = vals.reduce((a,b)=>a+b,0);
    }

    // Trend: compare first vs last half
    let changeClass = 'neutral', changeText = '';
    if (vals.length > 4) {
      const mid  = Math.floor(vals.length / 2);
      const avg1 = vals.slice(0, mid).reduce((a,b)=>a+b,0) / mid;
      const avg2 = vals.slice(mid).reduce((a,b)=>a+b,0) / (vals.length - mid);
      const pct  = avg1 ? ((avg2 - avg1) / avg1) * 100 : 0;
      changeClass = pct > 0 ? 'up' : pct < 0 ? 'down' : 'neutral';
      changeText  = `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}% vs prior period`;
    }

    const pct = vals.length ? Math.min(1, (value / (maxVal || 1))) : 0;

    body.innerHTML = `
      <div class="kpi-wrap">
        <div class="kpi-value">${this.fmtNum(value)}</div>
        <div class="kpi-label">${App._esc(config.valueField)} <span style="opacity:0.6">(${App._esc(aggFn)})</span></div>
        ${changeText ? `<div class="kpi-sub ${changeClass}">${changeText}</div>` : ''}
        <div class="kpi-bar"><div class="kpi-bar-fill" style="width:${pct*100}%"></div></div>
      </div>
    `;
  },

  /* ── Data Table ── */
  _renderTable(body, widget, filters) {
    const { config } = widget;
    const src = DataManager.getSource(config.dataSourceId);
    if (!src) { body.innerHTML = '<div class="widget-no-data"><span>🔌</span>No data source</div>'; return; }

    const data = DataManager.applyFilters(src.data, filters, config.dataSourceId);
    const cols = (config.columns && config.columns.length) ? config.columns : src.columns.slice(0, 7);
    const rows = data.slice(0, 200);

    body.innerHTML = `
      <div class="widget-table-wrap">
        <table class="widget-table">
          <thead><tr>${cols.map(c=>`<th title="${App._esc(c)}">${App._esc(c)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td title="${App._esc(r[c]??'')}">${App._esc(r[c]??'—')}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>
      </div>
    `;
  },

  /* ── Gauge ── */
  _renderGauge(body, widget, filters) {
    const { config } = widget;
    const src = DataManager.getSource(config.dataSourceId);
    if (!src) { body.innerHTML = ''; return; }

    const data  = DataManager.applyFilters(src.data, filters, config.dataSourceId);
    const fieldSpec = String(config.valueField || '');
    let value = 0, maxVal = config.maxValue ? Number(config.maxValue) : 100, labelText = `${App._esc(config.valueField)} (${App._esc(config.aggFn || 'avg')})`;
    if (fieldSpec.startsWith('measure:')) {
      const measureName = fieldSpec.slice('measure:'.length);
      const MM = typeof ModelManager !== 'undefined' ? ModelManager : globalThis.ModelManager;
      const ME = typeof MeasureEvaluator !== 'undefined' ? MeasureEvaluator : globalThis.MeasureEvaluator;
      const m = MM && typeof MM.getMeasure === 'function' ? MM.getMeasure(measureName) : null;
      if (m) {
        try {
          const rawVal = /\b(YTD|QTD|MTD|YOY|MOM|MOVINGAVG)\s*\(/i.test(m.expression)
            ? MM.evaluateMeasure(measureName, [])
            : (typeof ME === 'function' ? new ME(data, m.table, [], MM).evaluate(m.expression) : MM.evaluateMeasure(measureName, []));
          const numVal = Number(rawVal);
          value = Number.isFinite(numVal) ? numVal : 0;
        } catch (e) { value = 0; }
      }
      if (!config.maxValue) maxVal = m?.format === 'percent' ? 100 : (Math.abs(value) * 1.25 || 100);
      labelText = `${App._esc(measureName)} (measure)`;
    } else {
      const vals  = data.map(r => Number(r[config.valueField])).filter(v => !isNaN(v));
      const minVal = vals.length ? vals.reduce((a, b) => (b < a ? b : a), vals[0]) : 0;
      const maxDataVal = vals.length ? vals.reduce((a, b) => (b > a ? b : a), vals[0]) : 0;
      const aggFn = config.aggFn || 'avg';
      switch (aggFn) {
        case 'avg':   value = vals.reduce((a,b)=>a+b,0) / (vals.length||1); break;
        case 'sum':   value = vals.reduce((a,b)=>a+b,0); break;
        case 'min':   value = minVal; break;
        case 'max':   value = maxDataVal; break;
        case 'count': value = data.length; break;
        default:      value = vals.reduce((a,b)=>a+b,0) / (vals.length||1);
      }
      maxVal = config.maxValue ? Number(config.maxValue) : (maxDataVal || 100);
    }
    const pct     = Math.max(0, Math.min(1, value / maxVal));
    // Arc from -135° to 135° (270° total) → dasharray of 170 (radius=34)
    const arc     = 170; // circumference portion used
    const filled  = pct * arc;
    const color   = pct < 0.5 ? '#00d4aa' : pct < 0.8 ? '#ffa94d' : '#ff4d6d';

    body.innerHTML = `
      <div class="gauge-wrap">
        <svg viewBox="0 0 120 80" style="width:min(170px,100%);height:auto;overflow:visible">
          <circle cx="60" cy="62" r="34" fill="none" stroke="var(--border)" stroke-width="9"
            stroke-dasharray="${arc} 300" stroke-dashoffset="-${(300-arc)/2}"
            stroke-linecap="round" transform="rotate(135 60 62)"/>
          <circle cx="60" cy="62" r="34" fill="none" stroke="${color}" stroke-width="9"
            stroke-dasharray="${filled} 300" stroke-dashoffset="-${(300-arc)/2}"
            stroke-linecap="round" transform="rotate(135 60 62)"
            style="transition:stroke-dasharray 0.6s ease"/>
          <text x="60" y="65" text-anchor="middle" fill="var(--text-1)" font-size="13"
            font-weight="800" font-family="Inter">${this.fmtNum(value)}</text>
          <text x="60" y="74" text-anchor="middle" fill="var(--text-3)" font-size="5.5"
            font-family="Inter">${Math.round(pct*100)}% of ${this.fmtNum(maxVal)}</text>
        </svg>
        <div class="gauge-label">${labelText}</div>
      </div>
    `;
  },

  /* ── Slicer (VIZ-3): list of distinct values that filter the page ── */
  _renderSlicer(body, widget, filters) {
    const { config } = widget;
    const src = DataManager.getSource(config.dataSourceId);
    if (!src) { body.innerHTML = '<div class="widget-no-data"><span>🔌</span>No data source</div>'; return; }
    const field = config.xField;
    if (!field) { body.innerHTML = '<div class="widget-no-data"><span>🔍</span>Pick a field</div>'; return; }

    const otherFilters = (filters || []).filter(f => f.column !== field);
    const data    = DataManager.applyFilters(src.data, otherFilters, config.dataSourceId);
    const values  = [...new Set(data.map(r => r[field]).filter(v => v !== null && v !== undefined && v !== ''))];
    const page    = App.getCurrentPage();
    const active  = (page?.crossFilters || [])
      .filter(cf => cf.field === field)
      .flatMap(cf => (cf.multi && typeof cf.value === 'string') ? cf.value.split('||') : [String(cf.value)]);

    const esc = s => App._esc(s);
    const isSynced = Boolean(config.syncAcrossPages);
    body.innerHTML = `
      <div class="slicer-wrap">
        <div class="slicer-search" style="display:flex;gap:6px;align-items:center;">
          <input class="slicer-search-input" placeholder="Search ${esc(field)}…" style="flex:1;">
          <label title="Sync this slicer across all pages" style="display:flex;align-items:center;gap:3px;font-size:0.68rem;color:var(--text-3);white-space:nowrap;cursor:pointer;">
            <input type="checkbox" class="slicer-sync-toggle" ${isSynced ? 'checked' : ''}>🔗
          </label>
        </div>
        <div class="slicer-list">
          ${values.map(v=>`
            <label class="slicer-item ${active.includes(String(v))?'active':''}">
              <input type="checkbox" class="slicer-check" data-val="${esc(String(v))}" ${active.includes(String(v))?'checked':''}>
              <span class="slicer-val">${esc(String(v))}</span>
            </label>`).join('')}
        </div>
      </div>
    `;

    const list = body.querySelector('.slicer-list');
    const syncToggle = body.querySelector('.slicer-sync-toggle');
    const apply = () => {
      const checked = [...list.querySelectorAll('.slicer-check:checked')].map(c => c.dataset.val);
      const synced = Boolean(syncToggle ? syncToggle.checked : config.syncAcrossPages);
      config.syncAcrossPages = synced;
      const targetPages = synced ? (App.state?.pages || []) : [App.getCurrentPage()].filter(Boolean);
      targetPages.forEach(p => {
        if (!p.crossFilters) p.crossFilters = [];
        p.crossFilters = p.crossFilters.filter(cf => cf.field !== field || cf.slicer !== field);
        if (checked.length) {
          p.crossFilters.push({ field, value: checked.join('||'), slicer: field, multi: true, ...(synced ? { synced: true } : {}) });
        }
      });
      App.saveState();
      App._renderCrossFilterBar();
      // Re-render OTHER widgets (not this slicer) so the slicer's own checked
      // state isn't reset by a full re-render mid-event.
      App._renderOtherWidgets(widget.id);
    };
    list.querySelectorAll('.slicer-check').forEach(c => c.addEventListener('change', apply));
    syncToggle?.addEventListener('change', apply);

    const search = body.querySelector('.slicer-search-input');
    search?.addEventListener('input', () => {
      const q = search.value.toLowerCase();
      list.querySelectorAll('.slicer-item').forEach(it => {
        const txt = it.querySelector('.slicer-val')?.textContent.toLowerCase() || '';
        it.style.display = txt.includes(q) ? '' : 'none';
      });
    });
  },

  /* ── Date Range Slicer (From/To + quick presets) ── */
  _renderDateSlicer(body, widget, filters) {
    const { config } = widget;
    const src = DataManager.getSource(config.dataSourceId);
    if (!src) { body.innerHTML = '<div class="widget-no-data"><span>🔌</span>No data source</div>'; return; }
    const field = config.xField;
    if (!field) { body.innerHTML = '<div class="widget-no-data"><span>📅</span>Pick a date field</div>'; return; }

    const page = App.getCurrentPage();
    const existing = (page?.crossFilters || []).find(cf => cf.slicer === field && cf.operator === 'between_dates');
    const [curFrom = '', curTo = ''] = existing && typeof existing.value === 'string' ? existing.value.split('|') : ['', ''];
    const esc = s => App._esc(s);

    body.innerHTML = `
      <div class="slicer-wrap" style="display:flex;flex-direction:column;gap:8px;padding:4px;">
        <div style="font-size:0.75rem;color:var(--text-3);font-weight:600;">${esc(field)} Range</div>
        <div style="display:flex;flex-direction:column;gap:6px;">
          <label style="font-size:0.7rem;color:var(--text-3);">From <input type="date" class="form-input ds-date-from" value="${esc(curFrom)}" style="margin-top:2px;padding:4px 6px;font-size:0.76rem;"></label>
          <label style="font-size:0.7rem;color:var(--text-3);">To <input type="date" class="form-input ds-date-to" value="${esc(curTo)}" style="margin-top:2px;padding:4px 6px;font-size:0.76rem;"></label>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          <button type="button" class="btn-secondary" data-preset="all" style="padding:3px 7px;font-size:0.7rem;">All</button>
          <button type="button" class="btn-secondary" data-preset="30d" style="padding:3px 7px;font-size:0.7rem;">30d</button>
          <button type="button" class="btn-secondary" data-preset="90d" style="padding:3px 7px;font-size:0.7rem;">90d</button>
          <button type="button" class="btn-secondary" data-preset="ytd" style="padding:3px 7px;font-size:0.7rem;">YTD</button>
        </div>
      </div>
    `;

    const fromInp = body.querySelector('.ds-date-from');
    const toInp = body.querySelector('.ds-date-to');
    const applyRange = (f, t) => {
      const p = App.getCurrentPage();
      if (!p) return;
      if (!p.crossFilters) p.crossFilters = [];
      p.crossFilters = p.crossFilters.filter(cf => cf.slicer !== field || cf.operator !== 'between_dates');
      if (f || t) {
        p.crossFilters.push({ field, value: `${f || ''}|${t || ''}`, slicer: field, operator: 'between_dates' });
      }
      App.saveState();
      App._renderCrossFilterBar();
      App._renderOtherWidgets(widget.id);
    };
    fromInp?.addEventListener('change', () => applyRange(fromInp.value, toInp.value));
    toInp?.addEventListener('change', () => applyRange(fromInp.value, toInp.value));

    const fmtDate = d => d.toISOString().slice(0, 10);
    body.querySelectorAll('[data-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.preset;
        const today = new Date();
        let f = '', t = '';
        if (preset === '30d') { const d = new Date(today); d.setDate(d.getDate() - 30); f = fmtDate(d); t = fmtDate(today); }
        else if (preset === '90d') { const d = new Date(today); d.setDate(d.getDate() - 90); f = fmtDate(d); t = fmtDate(today); }
        else if (preset === 'ytd') { f = `${today.getFullYear()}-01-01`; t = fmtDate(today); }
        if (fromInp) fromInp.value = f;
        if (toInp) toInp.value = t;
        applyRange(f, t);
      });
    });
  },

  /* ── Smart Narrative Visual (live cross-filtered summary) ── */
  _renderNarrative(body, widget, filters) {
    const { config } = widget;
    const src = DataManager.getSource(config.dataSourceId);
    if (!src) { body.innerHTML = '<div class="widget-no-data"><span>🔌</span>No data source</div>'; return; }
    const rows = DataManager.applyFilters(src.data, filters, config.dataSourceId);
    if (!rows.length) { body.innerHTML = '<div class="widget-no-data"><span>📭</span>No matching rows</div>'; return; }

    const filteredSrc = { ...src, data: rows, rowCount: rows.length };
    const IE = typeof InsightsEngine !== 'undefined' ? InsightsEngine : globalThis.InsightsEngine;
    const analysis = IE && typeof IE._builtinAnalysis === 'function' ? IE._builtinAnalysis(filteredSrc) : { insights: [] };
    const bullets = (analysis.insights || []).slice(0, 4).map(ins => {
      const firstLine = String(ins.text || '').split('\n')[0];
      return `<li style="margin-bottom:6px;line-height:1.45;"><strong>${App._esc(ins.title)}</strong>: ${App._esc(firstLine)}</li>`;
    }).join('');
    body.innerHTML = `
      <div style="overflow:auto;height:100%;padding:4px 6px;font-size:0.78rem;color:var(--text-2);">
        <div style="font-size:0.72rem;color:var(--accent);font-weight:700;margin-bottom:8px;">✨ LIVE SUMMARY · ${rows.length.toLocaleString()} ROW(S)</div>
        <ul style="padding-left:16px;margin:0;">${bullets || '<li>Loaded data ready for analysis.</li>'}</ul>
      </div>
    `;
  },

  /* ── Text / Banner Widget (executive headers & notes) ── */
  _renderText(body, widget) {
    const cfg = widget.config || (widget.config = {});
    const txt = String(cfg.text || 'Click here to add a dashboard heading, executive summary, or annotation…');
    body.innerHTML = `<textarea class="form-input" style="width:100%;height:100%;resize:none;border:none;background:transparent;font-size:0.9rem;line-height:1.5;color:var(--text-1);padding:6px;" aria-label="Dashboard text widget">${App._esc(txt)}</textarea>`;
    const area = body.querySelector('textarea');
    area?.addEventListener('change', () => {
      cfg.text = area.value;
      App.saveState();
    });
  },

  /* ── Number formatter ── */
  fmtNum(v) {
    if (typeof v !== 'number' || isNaN(v)) return String(v);
    const abs = Math.abs(v);
    if (abs >= 1e12) return (v/1e12).toFixed(2)+'T';
    if (abs >= 1e9)  return (v/1e9).toFixed(2)+'B';
    if (abs >= 1e6)  return (v/1e6).toFixed(2)+'M';
    if (abs >= 1e3)  return (v/1e3).toFixed(1)+'K';
    return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2);
  },

  /* ── Widget events: select, drag-to-move, action buttons, right-click, resize ── */
  bindWidgetEvents(el, widget, page) {

    // ── Select on click ──
    el.addEventListener('mousedown', e => {
      if (e.target.closest('.wact-btn') || e.target.closest('.resize-handle')) return;
      document.querySelectorAll('.widget.selected').forEach(w => w.classList.remove('selected'));
      el.classList.add('selected');
      App.selectedWidgetId = widget.id;
    });

    // ── Drag-to-move on header ──
    const header = el.querySelector('.widget-header');
    if (header) {
      let isDragging = false;
      let ghost = null, placeholder = null;
      let startMouseX, startMouseY;
      let pendingCol = widget.x, pendingRow = widget.y;

      const getGridCell = (clientX, clientY) => {
        const grid = document.getElementById('canvas-grid');
        const rect = grid.getBoundingClientRect();
        const PAD  = 18, GAP = 14, ROW_H = 58;
        const usableW = rect.width - PAD * 2 - GAP * 11;
        const colW    = usableW / 12;
        const col = Math.max(0, Math.min(12 - widget.w, Math.floor((clientX - rect.left - PAD) / (colW + GAP))));
        const row = Math.max(0, Math.floor((clientY - rect.top - PAD) / (ROW_H + GAP)));
        return { col, row };
      };

      const onMove = e => {
        const dx = Math.abs(e.clientX - startMouseX);
        const dy = Math.abs(e.clientY - startMouseY);

        // Start dragging after 6px of movement
        if (!isDragging && (dx > 6 || dy > 6)) {
          isDragging = true;

          // Ghost: floating semi-transparent copy
          ghost = document.createElement('div');
          ghost.className = 'widget-drag-ghost';
          ghost.style.cssText = `width:${el.offsetWidth}px;height:${el.offsetHeight}px;`;
          ghost.innerHTML = `<div class="widget-header" style="cursor:grabbing">
            <span class="widget-title">${App._esc(widget.title)}</span></div>
            <div class="widget-body" style="display:flex;align-items:center;justify-content:center;color:var(--text-3);font-size:0.8rem">Drop to move</div>`;
          document.body.appendChild(ghost);

          // Placeholder: dashed grid cell indicator
          placeholder = document.createElement('div');
          placeholder.className = 'widget-drop-placeholder';
          placeholder.style.gridColumn = `${widget.x+1} / span ${widget.w}`;
          placeholder.style.gridRow    = `${widget.y+1} / span ${widget.h}`;
          el.parentElement.appendChild(placeholder);

          // Dim the original
          el.style.opacity = '0.25';
          el.style.pointerEvents = 'none';
          document.body.style.userSelect = 'none';
          document.body.style.cursor = 'grabbing';
        }

        if (!isDragging) return;

        // Move ghost with cursor
        ghost.style.left = `${e.clientX - ghost.offsetWidth  / 2}px`;
        ghost.style.top  = `${e.clientY - 24}px`;

        // Update placeholder position
        const { col, row } = getGridCell(e.clientX, e.clientY);
        pendingCol = col;
        pendingRow = row;
        placeholder.style.gridColumn = `${col+1} / span ${widget.w}`;
        placeholder.style.gridRow    = `${row+1} / span ${widget.h}`;
      };

      const onUp = e => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup',   onUp);
        document.body.style.userSelect = '';
        document.body.style.cursor     = '';

        if (isDragging) {
          isDragging = false;
          ghost?.remove();       ghost       = null;
          placeholder?.remove(); placeholder = null;

          el.style.opacity       = '';
          el.style.pointerEvents = '';

          // Apply new position
          widget.x = pendingCol;
          widget.y = pendingRow;
          el.style.gridColumn = `${widget.x+1} / span ${widget.w}`;
          el.style.gridRow    = `${widget.y+1} / span ${widget.h}`;

          App.saveState();
          App.toast('Widget moved!', 'info');
        }
      };

      header.addEventListener('mousedown', e => {
        if (e.target.closest('.wact-btn')) return;
        e.preventDefault();
        startMouseX = e.clientX;
        startMouseY = e.clientY;
        pendingCol  = widget.x;
        pendingRow  = widget.y;
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup',   onUp);
      });
    }

    // ── Action buttons ──
    el.querySelectorAll('[data-waction]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        if (btn.dataset.waction === 'note') {
          App.openCommentsModal(widget.id);
        }
        if (btn.dataset.waction === 'bm')   App.quickBookmarkWidget(widget.id);
        if (btn.dataset.waction === 'exp')  App.exportWidgetData(widget.id);
        if (btn.dataset.waction === 'edit') App.openWidgetModal(widget.id);
        if (btn.dataset.waction === 'del')  App.deleteWidget(widget.id);
        if (btn.dataset.waction === 'm-hide') {
          widget.mobileHidden = !widget.mobileHidden;
          App.saveState(); App._renderPage();
        }
        if (btn.dataset.waction === 'm-up' || btn.dataset.waction === 'm-down') {
          const ordered = page.widgets.slice().sort((a, b) => ((a.mobileOrder ?? page.widgets.indexOf(a)) - (b.mobileOrder ?? page.widgets.indexOf(b))));
          ordered.forEach((w, i) => { w.mobileOrder = i; });
          const curIdx = ordered.findIndex(w => w.id === widget.id);
          const swapIdx = btn.dataset.waction === 'm-up' ? curIdx - 1 : curIdx + 1;
          if (swapIdx >= 0 && swapIdx < ordered.length) {
            const tmp = ordered[curIdx].mobileOrder;
            ordered[curIdx].mobileOrder = ordered[swapIdx].mobileOrder;
            ordered[swapIdx].mobileOrder = tmp;
            App.saveState(); App._renderPage();
          }
        }
      });
    });

    // ── Right-click context menu ──
    el.addEventListener('contextmenu', e => {
      e.preventDefault();
      App.showContextMenu(e.clientX, e.clientY, widget.id);
    });

    // ── Resize handle ──
    const handle = el.querySelector('.resize-handle');
    const sizeBadge = el.querySelector(`#rsz-${widget.id}`);
    if (handle) {
      let startX, startY, startCol, startRow;
      let isResizing = false;

      const onResizeMove = e => {
        const grid = document.getElementById('canvas-grid');
        const rect = grid.getBoundingClientRect();
        const PAD   = 18, GAP = 14, ROW_H = 58;
        const colW  = (rect.width - PAD * 2 - GAP * 11) / 12;
        const dx    = e.clientX - startX;
        const dy    = e.clientY - startY;

        // Snap to grid increments
        const deltaCol = Math.round(dx / (colW + GAP));
        const deltaRow = Math.round(dy / (ROW_H + GAP));
        const newW = Math.max(2, Math.min(12 - widget.x, startCol + deltaCol));
        const newH = Math.max(2, Math.min(20, startRow + deltaRow));

        widget.w = newW;
        widget.h = newH;
        el.style.gridColumn = `${widget.x+1} / span ${newW}`;
        el.style.gridRow    = `${widget.y+1} / span ${newH}`;

        // Live size badge
        if (sizeBadge) {
          sizeBadge.textContent = `${newW}×${newH}`;
          sizeBadge.style.opacity = '1';
        }
      };

      const onResizeUp = () => {
        document.removeEventListener('mousemove', onResizeMove);
        document.removeEventListener('mouseup',   onResizeUp);
        document.body.style.cursor     = '';
        document.body.style.userSelect = '';
        el.classList.remove('resizing');
        isResizing = false;

        // Fade out the badge
        if (sizeBadge) setTimeout(() => { sizeBadge.style.opacity = ''; }, 800);

        // ✅ Re-render the chart so it fills the new size
        const page = App.getCurrentPage();
        if (page) {
          const filters = typeof App._activeFilters === 'function' ? App._activeFilters(page) : (page.filters || []);
          // For Chart.js types: destroy & re-render
          const inst = ChartEngine.instances[`canvas-${widget.id}`];
          if (inst) {
            requestAnimationFrame(() => inst.resize());
          } else {
            // KPI / Table / Gauge — just re-render
            CanvasManager.refreshWidget(widget.id, filters);
          }
        }
        App.saveState();
      };

      handle.addEventListener('mousedown', e => {
        e.preventDefault(); e.stopPropagation();
        isResizing = true;
        startX   = e.clientX; startY   = e.clientY;
        startCol = widget.w;  startRow = widget.h;
        document.body.style.cursor     = 'se-resize';
        document.body.style.userSelect = 'none';
        el.classList.add('resizing');
        if (sizeBadge) sizeBadge.style.opacity = '1';
        document.addEventListener('mousemove', onResizeMove);
        document.addEventListener('mouseup',   onResizeUp);
      });
    }
  },

  /* ── Refresh a single widget ── */
  refreshWidget(widgetId, filters) {
    const page   = App.getCurrentPage();
    const widget = page?.widgets.find(w => w.id === widgetId);
    if (!widget) return;
    ChartEngine.destroy(`canvas-${widgetId}`);
    const el = document.getElementById(`widget-${widgetId}`);
    if (!el) return;
    const body = el.querySelector(`#wbody-${widgetId}`);
    if (body) { body.innerHTML = ''; body.className = `widget-body${widget.type==='table'?' no-padding':''}`; }
    this.renderContent(widget, el, filters);
  },

  /* ── Find first free (x, y) grid slot scanning left-to-right across each row ── */
  findNextSlot(widgets = [], w = 6, h = 5, maxCols = 12) {
    const list = Array.isArray(widgets) ? widgets : [];
    const width = Math.max(1, Math.min(maxCols, Number(w) || 6));
    const height = Math.max(1, Number(h) || 5);
    const maxY = list.length
      ? Math.max(...list.map(ew => (Number(ew?.y) || 0) + (Number(ew?.h) || 1)))
      : 0;

    const overlaps = (x, y) => list.some(ew => {
      if (!ew) return false;
      const ex = Number(ew.x) || 0;
      const ey = Number(ew.y) || 0;
      const ewW = Math.max(1, Number(ew.w) || 1);
      const ewH = Math.max(1, Number(ew.h) || 1);
      return x < ex + ewW && x + width > ex && y < ey + ewH && y + height > ey;
    });

    for (let y = 0; y <= maxY; y++) {
      for (let x = 0; x <= maxCols - width; x++) {
        if (!overlaps(x, y)) return { x, y };
      }
    }
    return { x: 0, y: maxY };
  },
};

if (typeof module !== 'undefined') module.exports = CanvasManager;
