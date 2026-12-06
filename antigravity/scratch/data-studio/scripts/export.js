/* ==============================================
   DataStudio — Export (export.js)
   ============================================== */
'use strict';

const ExportManager = {

  /* PDF via browser print dialog */
  pdf() {
    window.print();
  },

  /* Open in new tab for screenshot */
  image() {
    const area = document.getElementById('canvas-area');
    if (!area) return;
    const clone = area.cloneNode(true);
    const srcCanvases = area.querySelectorAll('canvas');
    const dstCanvases = clone.querySelectorAll('canvas');
    srcCanvases.forEach((src, i) => {
      const img = document.createElement('img');
      try { img.src = src.toDataURL('image/png'); } catch (e) {}
      img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block';
      dstCanvases[i]?.replaceWith(img);
    });
    const win = window.open('', '_blank');
    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    win.document.write(`<!DOCTYPE html><html><head>
      <meta charset="UTF-8">
      <title>DataStudio Export</title>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
      <style>
        body { margin:0; font-family:Inter,sans-serif; background:${isDark?'#0c0e1a':'#f2f4fc'}; color:${isDark?'#edf2f7':'#1a1d3a'}; }
        .canvas-grid { display:grid; grid-template-columns:repeat(12,1fr); grid-auto-rows:58px; gap:14px; padding:18px; min-height:100vh; }
        .widget { background:${isDark?'#1c2038':'#fff'}; border:1px solid ${isDark?'rgba(255,255,255,0.07)':'rgba(0,0,0,0.07)'}; border-radius:12px; overflow:hidden; display:flex; flex-direction:column; }
        .widget-header { padding:9px 13px; border-bottom:1px solid ${isDark?'rgba(255,255,255,0.07)':'rgba(0,0,0,0.07)'}; font-size:0.82rem; font-weight:600; }
        .widget-body { flex:1; padding:12px; overflow:hidden; display:flex; flex-direction:column; }
        .widget-actions, .resize-handle { display:none; }
        canvas, img { max-width:100%; }
      </style>
    </head><body>${clone.innerHTML}</body></html>`);
    win.document.close();
    setTimeout(() => { win.print(); }, 800);
  },

  xlsx(sourceId) {
    const src = DataManager.getSource(sourceId);
    if (!src) { App.toast('No active data source to export.', 'error'); return; }

    const rows = Array.isArray(src.data) ? src.data : [];
    if (!rows.length) { App.toast('No rows available to export.', 'error'); return; }

    const fileName = `${(src.name || 'export').replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_\-]/g, '') || 'export'}.xlsx`;

    if (typeof globalThis.XLSX !== 'undefined' && globalThis.XLSX.utils && globalThis.XLSX.writeFile) {
      const sheet = globalThis.XLSX.utils.json_to_sheet(rows);
      let workbook;
      if (typeof globalThis.XLSX.utils.book_new === 'function') {
        workbook = globalThis.XLSX.utils.book_new();
        if (typeof globalThis.XLSX.utils.book_append_sheet === 'function') {
          globalThis.XLSX.utils.book_append_sheet(workbook, sheet, 'Data');
        }
      } else {
        workbook = { SheetNames: ['Data'], Sheets: { Data: sheet } };
      }
      globalThis.XLSX.writeFile(workbook, fileName);
      App.toast(`"${src.name}" exported as Excel workbook.`, 'success');
      return;
    }

    const csv = Papa.unparse(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    App.toast(`"${src.name}" downloaded as Excel-compatible CSV.`, 'success');
  },

  /* ── SHARE-4: PowerPoint export — one slide per dashboard page ──
     Each widget becomes a title + data-summary table. Uses PptxGenJS when
     available (CDN), otherwise falls back to a clean error toast. */
  pptx(pages, dataManager) {
    const Pptx = globalThis.PptxGenJS;
    if (typeof Pptx !== 'function') {
      App.toast('PPTX library not loaded (needs network for CDN).', 'error');
      return false;
    }
    const list = Array.isArray(pages) ? pages : [];
    if (!list.length) { App.toast('No pages to export.', 'error'); return false; }
    const theme = (typeof document !== 'undefined' &&
      document.documentElement?.getAttribute('data-theme') === 'light') ? 'light' : 'dark';
    const BG = theme === 'light' ? 'F2F4FC' : '0C0E1A';
    const FG = theme === 'light' ? '1A1D3A' : 'EDF2F7';
    const ACCENT = '6C63FF';
    try {
      const pptx = new Pptx();
      pptx.layout = 'LAYOUT_WIDE';
      pptx.author = 'DataStudio';
      pptx.title = 'DataStudio Dashboard Export';
      list.forEach((page, pi) => {
        const slide = pptx.addSlide();
        slide.background = { color: BG };
        slide.addText(String(page.name || `Page ${pi + 1}`), {
          x: 0.4, y: 0.15, w: 12.5, h: 0.6, fontSize: 26, bold: true, color: FG,
        });
        slide.addText(`${(page.widgets || []).length} widget(s) · exported ${new Date().toLocaleString()}`, {
          x: 0.4, y: 0.7, w: 12.5, h: 0.35, fontSize: 11, color: '8A93B2',
        });
        let y = 1.25;
        (page.widgets || []).slice(0, 6).forEach((w) => {
          const cfg = w.config || {};
          slide.addText(String(w.title || w.type || 'Widget'), {
            x: 0.4, y, w: 12.5, h: 0.35, fontSize: 14, bold: true, color: ACCENT,
          });
          y += 0.42;
          const rows = this._widgetTableRows(w, dataManager).slice(0, 9);
          if (rows.length > 1 && y < 6.4) {
            slide.addTable(rows, {
              x: 0.4, y, w: 12.5, fontSize: 9, color: FG,
              border: { pt: 0.5, color: '3A4060' },
              fill: { color: BG },
            });
            y += Math.min(rows.length * 0.28 + 0.25, 6.9 - y);
          } else if (y < 6.4) {
            slide.addText(cfg.xField && cfg.yField
              ? `${cfg.xField} × ${cfg.yField} (${cfg.aggFn || 'sum'})`
              : 'No tabular preview for this widget type.', {
              x: 0.4, y, w: 12.5, h: 0.3, fontSize: 10, italic: true, color: '8A93B2',
            });
            y += 0.4;
          }
        });
      });
      const fileName = `datastudio_dashboard_${Date.now()}.pptx`;
      pptx.writeFile({ fileName });
      App.toast(`Dashboard exported as ${fileName}`, 'success');
      return true;
    } catch (e) {
      App.toast(`PPTX export failed: ${e.message}`, 'error');
      return false;
    }
  },

  /* Build a [[header...],[row...]] table for a widget's grouped data. */
  _widgetTableRows(widget, dataManager) {
    try {
      const cfg = widget.config || {};
      const DM = dataManager || (typeof DataManager !== 'undefined' ? DataManager : null);
      if (!DM || !cfg.dataSourceId) return [];
      const src = DM.getSource(cfg.dataSourceId);
      if (!src || !Array.isArray(src.data) || !src.data.length) return [];
      const labelField = cfg.xField || cfg.valueField || src.columns[0];
      const valueField = cfg.yField || cfg.valueField || src.columns[1];
      if (!labelField || !valueField || labelField === valueField) {
        const cols = src.columns.slice(0, 4);
        return [cols, ...src.data.slice(0, 8).map(r => cols.map(c => String(r[c] ?? '')))];
      }
      const grouped = DM.groupBy(src.data, labelField, valueField, cfg.aggFn || 'sum');
      if (!Array.isArray(grouped) || !grouped.length) return [];
      const head = [String(labelField), `${String(valueField)} (${cfg.aggFn || 'sum'})`];
      return [head, ...grouped.slice(0, 8).map(g => [String(g.label ?? ''), String(g.value ?? '')])];
    } catch (e) { return []; }
  },

  /* CSV download of active data source */
  csv(sourceId) {
    const src = DataManager.getSource(sourceId);
    if (!src) { App.toast('No active data source to export.', 'error'); return; }
    const csv  = Papa.unparse(src.data);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = (src.name.replace(/\s+/g, '_') || 'export') + '.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    App.toast(`"${src.name}" downloaded as CSV.`, 'success');
  },
};

if (typeof module !== 'undefined') module.exports = ExportManager;
