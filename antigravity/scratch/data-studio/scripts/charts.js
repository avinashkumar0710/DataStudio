/* ==============================================
   DataStudio — Chart Engine (charts.js)
   ============================================== */
'use strict';

/* ── Chart type definitions ── */
const CHART_TYPES = [
  { id:'bar',      label:'Bar Chart',    icon:'📊', fields:['xField','yField','aggFn'] },
  { id:'hbar',     label:'H. Bar',       icon:'📉', fields:['xField','yField','aggFn'] },
  { id:'line',     label:'Line Chart',   icon:'📈', fields:['xField','yField','aggFn'] },
  { id:'area',     label:'Area Chart',   icon:'🏔️', fields:['xField','yField','aggFn'] },
  { id:'pie',      label:'Pie Chart',    icon:'🥧', fields:['xField','yField','aggFn'] },
  { id:'donut',    label:'Donut',        icon:'🍩', fields:['xField','yField','aggFn'] },
  { id:'scatter',  label:'Scatter',      icon:'🔵', fields:['xField','yField'] },
  { id:'bubble',   label:'Bubble',       icon:'⭕', fields:['xField','yField','sizeField'] },
  { id:'mixed',    label:'Bar + Line',   icon:'🎛️', fields:['xField','yField','y2Field','aggFn'] },
  { id:'kpi',      label:'KPI Card',     icon:'🎯', fields:['valueField','aggFn'] },
  { id:'table',    label:'Data Table',   icon:'📋', fields:['columns'] },
  { id:'gauge',    label:'Gauge',        icon:'🕐', fields:['valueField','aggFn','maxValue'] },
  { id:'slicer',   label:'Slicer',       icon:'🔍', fields:['xField'] },
  { id:'dateslicer',label:'Date Range',  icon:'📅', fields:['xField'] },
  { id:'narrative',label:'Narrative',    icon:'📝', fields:[] },
  { id:'text',     label:'Text / Banner',icon:'🏷️', fields:[] },
  { id:'treemap',  label:'Treemap',      icon:'🗂️', fields:['xField','valueField','aggFn'] },
  { id:'waterfall',label:'Waterfall',    icon:'🌊', fields:['xField','valueField','aggFn'] },
  { id:'funnel',   label:'Funnel',       icon:'🔻', fields:['xField','valueField','aggFn'] },
  { id:'heatmap',  label:'Heatmap',      icon:'🔥', fields:['xField','yField','valueField'] },
  { id:'histogram',label:'Histogram',    icon:'📊', fields:['valueField','binCount'] },
  { id:'box',      label:'Box Plot',     icon:'📦', fields:['xField','valueField'] },
  { id:'geo',      label:'Geo Map',      icon:'🌍', fields:['xField','valueField','aggFn'] },
];

/* ── Colour palette ── */
const PALETTE = [
  'rgba(108,99,255,0.85)',  'rgba(0,212,170,0.85)',   'rgba(255,169,77,0.85)',
  'rgba(255,77,109,0.85)',  'rgba(99,179,237,0.85)',  'rgba(255,206,84,0.85)',
  'rgba(165,94,234,0.85)',  'rgba(0,198,255,0.85)',   'rgba(255,128,63,0.85)',
  'rgba(50,214,120,0.85)',  'rgba(255,82,160,0.85)',  'rgba(52,211,153,0.85)',
];
const PALETTE_SOLID = PALETTE.map(c => c.replace('0.85','1'));

const ChartEngine = {
  instances: {}, // canvasId → Chart

  /* ── Helpers ── */
  _isDark() { return document.documentElement.getAttribute('data-theme') !== 'light'; },
  _scaleDefaults() {
    const dark  = this._isDark();
    const grid  = dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)';
    const tick  = dark ? '#6a7390' : '#8a93b2';
    const font  = { family:'Inter', size:10.5 };
    return {
      grid: { color: grid, drawBorder: false },
      ticks: { color: tick, font },
    };
  },

  _matchesConditionalRule(value, rule, activeField = null) {
    if (!rule || typeof rule !== 'object') return false;
    const num = Number(value);
    const op = (rule.op || rule.operator || '').toLowerCase();
    const valueTarget = Number(rule.value ?? rule.target ?? rule.threshold ?? NaN);
    const minTarget = Number(rule.min ?? rule.start ?? NaN);
    const maxTarget = Number(rule.max ?? rule.end ?? NaN);

    if (rule.field && activeField && String(rule.field).trim().toLowerCase() !== String(activeField).trim().toLowerCase()) {
      return false;
    }

    switch (op) {
      case 'greaterthan':
      case 'gt':
        return !Number.isNaN(num) && !Number.isNaN(valueTarget) && num > valueTarget;
      case 'greaterthanorequal':
      case 'gte':
        return !Number.isNaN(num) && !Number.isNaN(valueTarget) && num >= valueTarget;
      case 'lessthan':
      case 'lt':
        return !Number.isNaN(num) && !Number.isNaN(valueTarget) && num < valueTarget;
      case 'lessthanorequal':
      case 'lte':
        return !Number.isNaN(num) && !Number.isNaN(valueTarget) && num <= valueTarget;
      case 'equals':
      case 'equal':
        return !Number.isNaN(num) && !Number.isNaN(valueTarget) && num === valueTarget;
      case 'between':
        return !Number.isNaN(num) && !Number.isNaN(minTarget) && !Number.isNaN(maxTarget) && num >= minTarget && num <= maxTarget;
      default:
        return false;
    }
  },

  _applyConditionalPalette(values, rules, fallbackColors, activeField = null) {
    if (!Array.isArray(values) || !Array.isArray(rules) || !rules.length || !Array.isArray(fallbackColors)) {
      return fallbackColors || [];
    }

    return values.map((value, index) => {
      const matchedRule = rules.find(rule => this._matchesConditionalRule(value, rule, activeField));
      return matchedRule && matchedRule.color ? matchedRule.color : fallbackColors[index % fallbackColors.length];
    });
  },

  _applyTooltipTemplate(template, context, fallbackLabel) {
    if (!template || typeof template !== 'string') {
      return fallbackLabel || '';
    }
    const raw = context?.raw;
    const rawValue = (raw && typeof raw === 'object')
      ? (raw.v ?? raw.y ?? JSON.stringify(raw))
      : (raw ?? context?.parsed?.y ?? context?.parsed ?? '');
    const label = context?.label ?? context?.dataset?.label ?? fallbackLabel ?? '';
    const value = Number.isFinite(Number(rawValue)) ? String(Number(rawValue)) : String(rawValue ?? '');
    return template
      .replace(/\{label\}/gi, String(label))
      .replace(/\{value\}/gi, String(value))
      .replace(/\{series\}/gi, String(context?.dataset?.label ?? ''))
      .replace(/\{field\}/gi, String(context?.dataset?.label ?? ''))
      .replace(/\{raw\}/gi, String(rawValue ?? ''));
  },

  _tooltipPlugin(config, defaultLabelFn = null) {
    const template = config && typeof config.tooltipTemplate === 'string' ? config.tooltipTemplate.trim() : '';
    if (template) {
      return {
        callbacks: {
          label: (ctx) => {
            const fallback = defaultLabelFn ? defaultLabelFn(ctx) : `${ctx.label ?? ''}: ${ctx.raw ?? ''}`;
            return this._applyTooltipTemplate(template, ctx, fallback);
          }
        }
      };
    }
    return defaultLabelFn ? { callbacks: { label: defaultLabelFn } } : {};
  },

  explainVisual(widget, data) {
    if (!widget || !Array.isArray(data) || !data.length) {
      return 'This visual is empty, so there is no meaningful pattern to explain yet.';
    }

    const config = widget.config || {};
    const xField = config.xField || widget.xField || null;
    const yField = config.yField || config.valueField || widget.yField || widget.valueField || null;
    const aggFn = config.aggFn || 'sum';

    if (!xField || !yField) {
      return 'This visual is missing the fields needed to explain the trend or segment mix.';
    }

    const grouped = typeof DataManager !== 'undefined' && DataManager && typeof DataManager.groupBy === 'function'
      ? DataManager.groupBy(data, xField, yField, aggFn)
      : data.reduce((acc, row) => {
          const label = String(row[xField] ?? 'Other');
          const raw = Number(row[yField] ?? 0);
          const current = acc.get(label) || 0;
          acc.set(label, current + raw);
          return acc;
        }, new Map()).entries();

    const entries = Array.isArray(grouped) ? grouped : Array.from(grouped).map(([label, value]) => ({ label, value }));
    if (!entries.length) {
      return 'This visual has no measurable values, so there is no obvious story to explain.';
    }

    const total = entries.reduce((sum, item) => sum + Number(item.value || 0), 0);
    const top = entries.reduce((best, item) => {
      const value = Number(item.value || 0);
      return value > Number(best.value || 0) ? item : best;
    }, entries[0]);

    if (Number(total) <= 0 || !top) {
      return `${xField} has no positive value in the current view, so the chart is effectively flat.`;
    }

    const share = ((Number(top.value || 0) / total) * 100) || 0;
    const label = String(top.label ?? 'the leading segment');
    const direction = Number(top.value || 0) > 0 ? 'largest contribution' : 'the lowest contribution';

    if (['line', 'area', 'mixed'].includes(String(widget.type || '').toLowerCase())) {
      const sorted = [...entries].sort((a, b) => String(a.label).localeCompare(String(b.label)));
      const first = Number(sorted[0]?.value || 0);
      const last = Number(sorted[sorted.length - 1]?.value || 0);
      const trend = last >= first ? 'upward trend' : 'downward trend';
      return `${label} is the ${direction}, accounting for ${share.toFixed(1)}% of the total ${yField}. The overall view shows an ${trend} across the categories, with the strongest move coming from ${label}.`;
    }

    return `${label} is the largest contributor, accounting for ${share.toFixed(1)}% of the total ${yField}. It drives the chart more than the other segments, which makes it the clearest story in the current view.`;
  },

  _fieldLabel(fieldSpec) {
    const s = String(fieldSpec || '');
    return s.startsWith('measure:') ? s.slice('measure:'.length) : s;
  },

  _evalMeasureOnRows(measureName, rows, xField, label, srcName) {
    const MM = typeof ModelManager !== 'undefined' ? ModelManager : globalThis.ModelManager;
    const ME = typeof MeasureEvaluator !== 'undefined' ? MeasureEvaluator : globalThis.MeasureEvaluator;
    const m = MM && typeof MM.getMeasure === 'function' ? MM.getMeasure(measureName) : null;
    if (!m) return 0;
    try {
      let val;
      if (/\b(YTD|QTD|MTD|YOY|MOM|MOVINGAVG)\s*\(/i.test(m.expression)) {
        const ctx = (xField && srcName) ? [{ table: srcName, column: xField, values: [label] }] : [];
        val = MM.evaluateMeasure(measureName, ctx);
      } else if (typeof ME === 'function') {
        val = new ME(rows, m.table, [], MM).evaluate(m.expression);
      } else {
        val = MM.evaluateMeasure(measureName, (xField && srcName) ? [{ table: srcName, column: xField, values: [label] }] : []);
      }
      const num = Number(val);
      return Number.isFinite(num) ? num : 0;
    } catch (e) {
      return 0;
    }
  },

  _groupValues(data, config, xField, valueSpec, aggFn) {
    if (typeof valueSpec === 'string' && valueSpec.startsWith('measure:')) {
      const measureName = valueSpec.slice('measure:'.length);
      const src = typeof DataManager !== 'undefined' && DataManager.getSource ? DataManager.getSource(config?.dataSourceId) : null;
      const groups = {};
      (data || []).forEach(row => {
        const key = String(row[xField] ?? '(blank)');
        if (!groups[key]) groups[key] = [];
        groups[key].push(row);
      });
      return Object.entries(groups).map(([label, groupRows]) => {
        const val = this._evalMeasureOnRows(measureName, groupRows, xField, label, src?.name);
        return { label, value: parseFloat(Number(val || 0).toFixed(4)) };
      });
    }
    return DataManager.groupBy(data, xField, valueSpec, aggFn);
  },

  /* ── Build Chart.js config ── */
  buildConfig(widget, data) {
    const { type, config } = widget;
    const aggFn = config.aggFn || 'sum';
    const sd    = this._scaleDefaults();
    const dark  = this._isDark();
    const legendColor = dark ? '#a0aec0' : '#4a5270';
    const legendFont  = { family:'Inter', size:11 };

    /* --- Grouped bar / horizontal bar --- */
    if (type === 'bar' || type === 'hbar') {
      const grouped = this._groupValues(data, config, config.xField, config.yField, aggFn);
      if (!grouped.length) return null;
      const yLabel = this._fieldLabel(config.yField);
      const baseColors = grouped.map((_, i) => PALETTE[i % PALETTE.length]);
      const colors = this._applyConditionalPalette(grouped.map(d => d.value), config.conditionalFormatting, baseColors, yLabel);
      const tooltipTemplate = config.tooltipTemplate || '';
      return {
        type: 'bar',
        data: {
          labels: grouped.map(d => d.label),
          datasets: [{
            label: yLabel,
            data: grouped.map(d => d.value),
            backgroundColor: colors,
            borderColor:     colors.map(c => c && c.includes('rgba(') ? c.replace(/0\.85\)/, '1)') : c),
            borderWidth: 1, borderRadius: 5, borderSkipped: false,
          }],
        },
        options: {
          indexAxis: type === 'hbar' ? 'y' : 'x',
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: this._tooltipPlugin(config, (ctx) => `${ctx.label}: ${ctx.raw}`)
          },
          scales: { x: sd, y: sd },
        },
      };
    }

    /* --- Line / Area --- */
    if (type === 'line' || type === 'area') {
      const grouped = this._groupValues(data, config, config.xField, config.yField, aggFn);
      if (!grouped.length) return null;
      const fill  = type === 'area';
      const color = PALETTE[0];
      const yLabel = this._fieldLabel(config.yField);
      const forecastSteps = Math.max(0, Math.min(24, Math.floor(Number(config.forecastSteps) || 0)));
      const labels = grouped.map(d => d.label);
      const actualData = grouped.map(d => d.value);
      const datasets = [{
        label: yLabel,
        data: actualData,
        borderColor: PALETTE_SOLID[0],
        backgroundColor: fill ? color.replace('0.85','0.18') : 'transparent',
        fill, tension: 0.38,
        pointRadius: 4, pointBackgroundColor: PALETTE_SOLID[0],
        borderWidth: 2,
      }];
      let hasForecast = false;
      if (forecastSteps > 0 && grouped.length >= 2) {
        const TI = typeof TimeIntel !== 'undefined' ? TimeIntel : globalThis.TimeIntel;
        const fc = TI && typeof TI.forecast === 'function' ? TI.forecast(grouped, 'label', 'value', forecastSteps) : null;
        if (fc && Array.isArray(fc.series) && fc.series.length) {
          hasForecast = true;
          labels.push(...fc.series.map((_, i) => `Forecast +${i + 1}`));
          actualData.push(...Array(fc.series.length).fill(null));
          datasets.push({
            label: `${yLabel} (Forecast)`,
            data: [...Array(grouped.length - 1).fill(null), grouped[grouped.length - 1].value, ...fc.series],
            borderColor: PALETTE_SOLID[1],
            backgroundColor: 'transparent',
            borderDash: [6, 4],
            fill: false,
            tension: 0.25,
            pointRadius: 3,
            pointBackgroundColor: PALETTE_SOLID[1],
            borderWidth: 2,
          });
        }
      }
      return {
        type: 'line',
        data: { labels, datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: hasForecast ? { display: true, labels: { color: legendColor, font: legendFont, boxWidth: 12 } } : { display: false },
            tooltip: this._tooltipPlugin(config)
          },
          scales: { x: sd, y: sd },
        },
      };
    }

    /* --- Pie / Donut --- */
    if (type === 'pie' || type === 'donut') {
      const grouped = this._groupValues(data, config, config.xField, config.yField, aggFn);
      if (!grouped.length) return null;
      const baseColors = grouped.map((_, i) => PALETTE[i % PALETTE.length]);
      const colors = this._applyConditionalPalette(grouped.map(d => d.value), config.conditionalFormatting, baseColors, this._fieldLabel(config.yField));
      const borderColor = dark ? '#171b2e' : '#fff';
      return {
        type: 'doughnut',
        data: {
          labels: grouped.map(d => d.label),
          datasets: [{
            data: grouped.map(d => d.value),
            backgroundColor: colors,
            borderColor, borderWidth: 2,
            hoverOffset: 8,
          }],
        },
        options: {
          cutout: type === 'donut' ? '58%' : '0%',
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: {
              position: 'right',
              labels: { color: legendColor, font: legendFont, padding: 14, usePointStyle: true, pointStyleWidth: 8 },
            },
            tooltip: this._tooltipPlugin(config),
          },
        },
      };
    }

    /* --- Scatter --- */
    if (type === 'scatter') {
      const pts = data.slice(0, 600).map(row => ({
        x: Number(row[config.xField]) || 0,
        y: Number(row[config.yField]) || 0,
      }));
      return {
        type: 'scatter',
        data: { datasets: [{ label: `${config.xField} vs ${config.yField}`, data: pts, backgroundColor: PALETTE[0], pointRadius: 4, pointHoverRadius: 6 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: this._tooltipPlugin(config) },
          scales: {
            x: { ...sd, title: { display: true, text: config.xField, color: sd.ticks.color, font: sd.ticks.font } },
            y: { ...sd, title: { display: true, text: config.yField, color: sd.ticks.color, font: sd.ticks.font } },
          },
        },
      };
    }

    /* --- Bubble --- */
    if (type === 'bubble') {
      const szField = config.sizeField || config.yField;
      const szVals  = data.map(r => Number(r[szField]) || 0);
      const maxSz   = Math.max(...szVals) || 1;
      const pts = data.slice(0, 150).map(row => ({
        x: Number(row[config.xField]) || 0,
        y: Number(row[config.yField]) || 0,
        r: Math.max(3, Math.min(22, ((Number(row[szField]) || 0) / maxSz) * 22)),
      }));
      return {
        type: 'bubble',
        data: { datasets: [{ label: config.yField, data: pts, backgroundColor: PALETTE[0], borderColor: PALETTE_SOLID[0] }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: this._tooltipPlugin(config)
          },
          scales: { x: sd, y: sd },
        },
      };
    }

    /* --- Mixed Bar + Line --- */
    if (type === 'mixed') {
      const g1 = this._groupValues(data, config, config.xField, config.yField, aggFn);
      const g2 = this._groupValues(data, config, config.xField, config.y2Field || config.yField, aggFn);
      if (!g1.length) return null;
      return {
        type: 'bar',
        data: {
          labels: g1.map(d => d.label),
          datasets: [
            { type:'bar',  label: this._fieldLabel(config.yField),  data: g1.map(d=>d.value), backgroundColor: PALETTE[0], borderRadius: 5 },
            { type:'line', label: this._fieldLabel(config.y2Field || config.yField), data: g2.map(d=>d.value), borderColor: PALETTE_SOLID[1], backgroundColor:'transparent', tension:0.38, borderWidth:2, pointRadius:4, yAxisID:'y2' },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { labels: { color: legendColor, font: legendFont, usePointStyle: true } },
            tooltip: this._tooltipPlugin(config),
          },
          scales: {
            x: sd,
            y:  sd,
            y2: { ...sd, position:'right', grid:{ display:false } },
          },
        },
      };
    }

    /* --- Treemap (approximated as horizontal bar, sorted desc, colored by value) --- */
    if (type === 'treemap') {
      const grouped = this._groupValues(data, config, config.xField, config.valueField, aggFn);
      if (!grouped.length) return null;
      grouped.sort((a,b) => b.value - a.value);
      const valLabel = this._fieldLabel(config.valueField);
      const baseColors = grouped.map((_, i) => PALETTE[i % PALETTE.length]);
      const colors = this._applyConditionalPalette(grouped.map(d => d.value), config.conditionalFormatting, baseColors, valLabel);
      return {
        type: 'bar',
        data: {
          labels: grouped.map(d => d.label),
          datasets: [{
            label: valLabel,
            data: grouped.map(d => d.value),
            backgroundColor: colors,
            borderColor:     colors.map(c => c && c.includes('rgba(') ? c.replace(/0\.85\)/, '1)') : c),
            borderWidth: 1, borderRadius: 5, borderSkipped: false,
          }],
        },
        options: {
          indexAxis: 'y',
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: 'Treemap (approx.: horizontal bars, size = value)', color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config, ctx => `${ctx.label}: ${ctx.raw.toLocaleString()} (${((ctx.raw / grouped.reduce((s,d)=>s+d.value,0))*100).toFixed(1)}%)`)
          },
          scales: { x: { ...sd, title: { display: true, text: valLabel, color: sd.ticks.color, font: sd.ticks.font } }, y: sd },
        },
      };
    }

    /* --- Waterfall (cumulative bar with floating bars via base/end) --- */
    if (type === 'waterfall') {
      const grouped = this._groupValues(data, config, config.xField, config.valueField, aggFn);
      if (!grouped.length) return null;
      const valLabel = this._fieldLabel(config.valueField);
      let running = 0;
      const dataPoints = grouped.map((d, i) => {
        const start = running;
        running += d.value;
        const end = running;
        const isLast = i === grouped.length - 1;
        return { x: d.label, y: [start, end], total: end, isLast };
      });
      return {
        type: 'bar',
        data: {
          labels: dataPoints.map(d => d.x),
          datasets: [{
            label: valLabel,
            data: dataPoints.map(d => ({ x: d.x, y: d.y })),
            backgroundColor: dataPoints.map(d => d.y[1] >= d.y[0] ? 'rgba(0,212,170,0.85)' : 'rgba(255,77,109,0.85)'),
            borderColor:     dataPoints.map(d => d.y[1] >= d.y[0] ? 'rgba(0,212,170,1)' : 'rgba(255,77,109,1)'),
            borderWidth: 1, borderRadius: 3, borderSkipped: false,
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: 'Waterfall (cumulative)', color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config, ctx => {
              const dp = dataPoints[ctx.dataIndex];
              return `${ctx.label}: ${dp.y[0].toLocaleString()} → ${dp.y[1].toLocaleString()} (Δ ${(dp.y[1]-dp.y[0]).toLocaleString()})`;
            })
          },
          scales: { x: sd, y: { ...sd, title: { display: true, text: valLabel, color: sd.ticks.color, font: sd.ticks.font } } },
        },
      };
    }

    /* --- Funnel (descending horizontal bars) --- */
    if (type === 'funnel') {
      const grouped = this._groupValues(data, config, config.xField, config.valueField, aggFn);
      if (!grouped.length) return null;
      grouped.sort((a,b) => b.value - a.value);
      const maxVal = grouped[0].value;
      const valLabel = this._fieldLabel(config.valueField);
      const baseColors = grouped.map((_, i) => PALETTE[i % PALETTE.length]);
      const colors = this._applyConditionalPalette(grouped.map(d => d.value), config.conditionalFormatting, baseColors, valLabel);
      return {
        type: 'bar',
        data: {
          labels: grouped.map(d => d.label),
          datasets: [{
            label: valLabel,
            data: grouped.map(d => d.value),
            backgroundColor: colors,
            borderColor:     colors.map(c => c && c.includes('rgba(') ? c.replace(/0\.85\)/, '1)') : c),
            borderWidth: 1, borderRadius: 0, borderSkipped: false,
            barPercentage: 0.9, categoryPercentage: 0.9,
          }],
        },
        options: {
          indexAxis: 'y',
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: 'Funnel (descending)', color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config, ctx => {
              const pct = maxVal ? ((ctx.raw / maxVal) * 100).toFixed(1) : '100';
              return `${ctx.label}: ${ctx.raw.toLocaleString()} (${pct}%)`;
            })
          },
          scales: { x: { ...sd, title: { display: true, text: valLabel, color: sd.ticks.color, font: sd.ticks.font } }, y: sd },
        },
      };
    }

    /* --- Heatmap (scatter with rectangular points, colored by value) --- */
    if (type === 'heatmap') {
      const groups = {};
      data.forEach(row => {
        const x = String(row[config.xField] ?? '(blank)');
        const y = String(row[config.yField] ?? '(blank)');
        const v = Number(row[config.valueField]);
        if (isNaN(v)) return;
        const key = x + '|' + y;
        if (!groups[key]) groups[key] = { x, y, vals: [] };
        groups[key].vals.push(v);
      });
      const grouped = Object.values(groups).map(g => ({ x: g.x, y: g.y, value: g.vals.reduce((a,b)=>a+b,0) / g.vals.length }));
      if (!grouped.length) return null;
      const xVals = [...new Set(grouped.map(d => d.x))].sort();
      const yVals = [...new Set(grouped.map(d => d.y))].sort();
      const vals = grouped.map(d => d.value);
      const minV = Math.min(...vals), maxV = Math.max(...vals);
      const norm = v => maxV > minV ? (v - minV) / (maxV - minV) : 0.5;
      const pts = grouped.map(d => ({
        x: xVals.indexOf(d.x),
        y: yVals.indexOf(d.y),
        v: d.value,
        bg: `rgba(108,99,255,${0.3 + 0.7 * norm(d.value)})`,
        bc: `rgba(108,99,255,${0.6 + 0.4 * norm(d.value)})`,
      }));
      return {
        type: 'scatter',
        data: {
          datasets: [{
            label: config.valueField,
            data: pts,
            pointStyle: 'rectRot',
            pointRadius: 16,
            backgroundColor: pts.map(p => p.bg),
            borderColor: pts.map(p => p.bc),
            borderWidth: 1,
            showLine: false,
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: 'Heatmap (approx.: colored grid)', color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config, ctx => `${xVals[ctx.raw.x]} / ${yVals[ctx.raw.y]}: ${ctx.raw.v.toLocaleString()}`)
          },
          scales: {
            x: { ...sd, ticks: { ...sd.ticks, callback: (v) => xVals[v] ?? '' }, title: { display: true, text: config.xField, color: sd.ticks.color, font: sd.ticks.font } },
            y: { ...sd, reverse: true, ticks: { ...sd.ticks, callback: (v) => yVals[v] ?? '' }, title: { display: true, text: config.yField, color: sd.ticks.color, font: sd.ticks.font } },
          },
        },
      };
    }

    /* --- Histogram (bucket numeric column into N bins) --- */
    if (type === 'histogram') {
      const vals = data.map(r => Number(r[config.valueField])).filter(v => !isNaN(v));
      if (!vals.length) return null;
      const binCount = Math.max(1, Math.min(50, Number(config.binCount) || 10));
      const minV = Math.min(...vals), maxV = Math.max(...vals);
      const binWidth = maxV > minV ? (maxV - minV) / binCount : 1;
      const bins = Array.from({ length: binCount }, (_, i) => ({
        start: minV + i * binWidth,
        end: minV + (i + 1) * binWidth,
        count: 0,
      }));
      vals.forEach(v => {
        const idx = v === maxV ? binCount - 1 : Math.min(binCount - 1, Math.floor((v - minV) / binWidth));
        bins[idx].count++;
      });
      const labels = bins.map(b => `${b.start.toFixed(2)}–${b.end.toFixed(2)}`);
      return {
        type: 'bar',
        data: {
          labels,
          datasets: [{
            label: 'Count',
            data: bins.map(b => b.count),
            backgroundColor: PALETTE[0],
            borderColor: PALETTE_SOLID[0],
            borderWidth: 1, borderRadius: 2, borderSkipped: false,
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: `Histogram (${binCount} bins)`, color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config),
          },
          scales: { x: sd, y: { ...sd, title: { display: true, text: 'Count', color: sd.ticks.color, font: sd.ticks.font }, beginAtZero: true } },
        },
      };
    }

    /* --- Box Plot (approx. with floating bars: min-q1, q1-q3, q3-max + median line) --- */
    if (type === 'box') {
      const groups = {};
      data.forEach(row => {
        const key = String(row[config.xField] ?? '(blank)');
        const v = Number(row[config.valueField]);
        if (isNaN(v)) return;
        if (!groups[key]) groups[key] = [];
        groups[key].push(v);
      });
      const stats = Object.entries(groups).map(([label, vals]) => {
        const arr = vals.sort((a,b)=>a-b);
        if (!arr.length) return { label, min:0, q1:0, med:0, q3:0, max:0 };
        const q = (p) => arr[Math.floor(p * (arr.length - 1))];
        return { label, min: arr[0], q1: q(0.25), med: q(0.5), q3: q(0.75), max: arr[arr.length-1] };
      });
      if (!stats.length) return null;
      const iqrDatasets = [
        { label: 'Min–Q1', data: stats.map(s => ({ x: s.label, y: [s.min, s.q1] })), backgroundColor: 'rgba(0,0,0,0)', borderColor: 'rgba(0,0,0,0)', borderWidth: 0 },
        { label: 'Q1–Q3',  data: stats.map(s => ({ x: s.label, y: [s.q1, s.q3] })), backgroundColor: PALETTE[0], borderColor: PALETTE_SOLID[0], borderWidth: 1, borderRadius: 2 },
        { label: 'Q3–Max', data: stats.map(s => ({ x: s.label, y: [s.q3, s.max] })), backgroundColor: 'rgba(0,0,0,0)', borderColor: 'rgba(0,0,0,0)', borderWidth: 0 },
      ];
      const medianData = stats.map(s => ({ x: s.label, y: s.med }));
      return {
        type: 'bar',
        data: { labels: stats.map(s => s.label), datasets: [...iqrDatasets, { label: 'Median', data: medianData, type: 'scatter', showLine: false, pointStyle: 'line', pointRadius: 6, pointHoverRadius: 8, borderColor: '#fff', borderWidth: 2, backgroundColor: '#fff' }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: 'Box Plot (approx.: Q1–Q3 bar + median line)', color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config, ctx => {
              const s = stats[ctx.dataIndex];
              return `${ctx.label}: min=${s.min.toFixed(2)}, Q1=${s.q1.toFixed(2)}, med=${s.med.toFixed(2)}, Q3=${s.q3.toFixed(2)}, max=${s.max.toFixed(2)}`;
            })
          },
          scales: { x: sd, y: { ...sd, title: { display: true, text: config.valueField, color: sd.ticks.color, font: sd.ticks.font } } },
        },
      };
    }

    /* --- Geo Map: real Leaflet pins when coordinates resolve, bar fallback --- */
    if (type === 'geo') {
      const geo = this._prepareGeoPoints(data, config, aggFn);
      if (geo && geo.points.length) return { leaflet: true, ...geo };
      // Fallback: bar-by-region when no coordinates resolve
      const grouped = this._groupValues(data, config, config.xField, config.valueField, aggFn);
      if (!grouped.length) return null;
      grouped.sort((a,b) => b.value - a.value);
      const valLabel = this._fieldLabel(config.valueField);
      const baseColors = grouped.map((_, i) => PALETTE[i % PALETTE.length]);
      const colors = this._applyConditionalPalette(grouped.map(d => d.value), config.conditionalFormatting, baseColors, valLabel);
      return {
        type: 'bar',
        data: {
          labels: grouped.map(d => d.label),
          datasets: [{
            label: valLabel,
            data: grouped.map(d => d.value),
            backgroundColor: colors,
            borderColor:     colors.map(c => c && c.includes('rgba(') ? c.replace(/0\.85\)/, '1)') : c),
            borderWidth: 1, borderRadius: 5, borderSkipped: false,
          }],
        },
        options: {
          indexAxis: 'y',
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            title: { display: true, text: '🌍 Geo (no coordinates — bar fallback)', color: legendColor, font: { family:'Inter', size:11 } },
            tooltip: this._tooltipPlugin(config, ctx => `${ctx.label}: ${ctx.raw.toLocaleString()}`)
          },
          scales: { x: { ...sd, title: { display: true, text: valLabel, color: sd.ticks.color, font: sd.ticks.font } }, y: sd },
        },
      };
    }

    return null;
  },

  /* Find lat/lon columns (lat/latitude, lon/lng/longitude) or geocode names. */
  _prepareGeoPoints(data, config, aggFn) {
    if (!Array.isArray(data) || !data.length) return null;
    const cols = Object.keys(data[0] || {});
    const lower = {};
    cols.forEach(c => { lower[String(c).toLowerCase()] = c; });
    const latCol = lower.latitude || lower.lat || null;
    const lonCol = lower.longitude || lower.long || lower.lon || lower.lng || null;
    const labelCol = config.xField || cols[0];
    const valueCol = config.valueField || config.yField || cols[1];
    const points = [];
    if (latCol && lonCol) {
      const byKey = new Map();
      data.forEach(r => {
        const lat = Number(r[latCol]), lon = Number(r[lonCol]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
        const label = String(r[labelCol] ?? `${lat.toFixed(2)},${lon.toFixed(2)}`);
        const val = aggFn === 'count' ? 1 : (Number(r[valueCol] ?? 1) || 0);
        const key = `${lat.toFixed(3)},${lon.toFixed(3)}|${label}`;
        const prev = byKey.get(key) || { lat, lon, label, value: 0 };
        prev.value += val;
        byKey.set(key, prev);
      });
      byKey.forEach(p => points.push(p));
    } else {
      let grouped = [];
      try { grouped = DataManager.groupBy(data, labelCol, valueCol, aggFn || 'sum') || []; } catch (e) {}
      grouped.forEach(g => {
        const hit = this._geocodeName(String(g.label ?? ''));
        if (hit) points.push({ lat: hit[0], lon: hit[1], label: String(g.label), value: Number(g.value || 0) });
      });
    }
    if (!points.length) return null;
    const max = Math.max.apply(null, points.map(p => Math.abs(p.value) || 1).concat([1]));
    return { points, labelCol, valueCol, max };
  },

  /* Compact centroid table: sample regions, countries, US states, world cities. */
  _geocodeName(name) {
    const N = String(name || '').trim().toLowerCase();
    const T = {
      north: [40, -100], south: [32, -100], east: [40, -75], west: [38, -122],
      usa: [39.8, -98.5], 'united states': [39.8, -98.5], canada: [56, -106],
      mexico: [23.6, -102.5], brazil: [-14.2, -51.9], argentina: [-38.4, -63.6],
      uk: [54, -2], france: [46.6, 2.4], germany: [51.1, 10.4], russia: [61, 90],
      china: [35.8, 104.1], india: [21, 78], japan: [36.2, 138.2],
      indonesia: [-2.5, 118], pakistan: [30.3, 69.3], nigeria: [9.6, 8],
      egypt: [26.8, 30.8], 'south africa': [-30.5, 22.9], ethiopia: [9.1, 40.4],
      bangladesh: [23.6, 90.3], philippines: [12.8, 121.7],
      california: [36.7, -119.6], texas: [31, -100], florida: [27.9, -81.7],
      'new york': [40.7, -74], washington: [47.3, -120.5], illinois: [40, -89.2],
      london: [51.5, -0.12], paris: [48.85, 2.35], berlin: [52.5, 13.4],
      tokyo: [35.6, 139.6], sydney: [-33.8, 151.2], toronto: [43.6, -79.3],
    };
    return T[N] || null;
  },

  /* Mount a Leaflet map into the widget body. */
  renderLeafletMap(body, widget, geo) {
    try { widget._leafletMap?.remove?.(); } catch (e) {}
    widget._leafletMap = null;
    body.innerHTML = '';
    const L = globalThis.L;
    if (!L || !L.map) {
      body.innerHTML = '<div class="widget-no-data"><span>🌍</span>Map library not loaded (needs network)</div>';
      return;
    }
    const div = document.createElement('div');
    div.style.cssText = 'position:absolute;inset:0;z-index:1;';
    body.style.position = 'relative';
    body.appendChild(div);
    try {
      const map = L.map(div, { scrollWheelZoom: false }).setView([geo.points[0].lat, geo.points[0].lon], 2);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18, attribution: '© OpenStreetMap contributors',
      }).addTo(map);
      const bounds = [];
      geo.points.forEach(p => {
        const r = 4 + 14 * Math.sqrt(Math.abs(p.value || 1) / (geo.max || 1));
        L.circleMarker([p.lat, p.lon], {
          radius: r, color: '#6c63ff', weight: 2, fillColor: '#6c63ff', fillOpacity: 0.55,
        }).addTo(map).bindPopup(`<strong>${App._esc(p.label)}</strong><br>${App._esc(geo.valueCol)}: ${Number(p.value).toLocaleString()}`);
        bounds.push([p.lat, p.lon]);
      });
      if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30] });
      else map.setView(bounds[0], 4);
      setTimeout(() => map.invalidateSize(), 250);
      widget._leafletMap = map;
    } catch (e) {
      body.innerHTML = `<div class="widget-no-data"><span>🌍</span>Map failed: ${App._esc(e.message)}</div>`;
    }
  },

  /* ── Render to a canvas ── */
  render(canvasId, widget, data) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;

    if (this.instances[canvasId]) {
      try { this.instances[canvasId].destroy(); } catch(e) {}
      delete this.instances[canvasId];
    }

    const cfg = this.buildConfig(widget, data);
    if (!cfg) { canvas.parentElement.innerHTML = '<div class="widget-no-data"><span>📭</span>Not enough data to render</div>'; return; }

    // Leaflet geo widgets mount a map into the widget body, not a canvas
    if (cfg.leaflet) {
      const body = canvas.parentElement;
      this.renderLeafletMap(body, widget, cfg);
      if (typeof CanvasManager !== 'undefined') CanvasManager._appendAnnotationBanner?.(body, widget);
      return;
    }

    // ── Cross-filtering + drill-down: click a segment ──
    const xField = widget.config.xField;
    if (xField && !cfg.options.plugins) cfg.options.plugins = {};
    cfg.options.onClick = (evt, elements) => {
      if (!elements || !elements.length || !xField) return;
      const el = elements[0];
      const label = Array.isArray(cfg.data?.labels) ? cfg.data.labels[el.index] : undefined;
      if (label === undefined) return;
      // Drill-down takes priority if a hierarchy is assigned (VIZ-5)
      if (widget.config.hierarchy && ModelManager.getHierarchy(widget.config.hierarchy)) {
        App.drillDown(widget, String(label));
      } else {
        App.toggleCrossFilter(widget, xField, String(label));
      }
    };

    try {
      this.instances[canvasId] = new Chart(canvas, cfg);
    } catch(e) {
      console.warn('Chart render error:', e);
    }
  },

  /* ── Destroy ── */
  destroy(canvasId) {
    if (this.instances[canvasId]) {
      try { this.instances[canvasId].destroy(); } catch(e) {}
      delete this.instances[canvasId];
    }
  },

  /* ── Update colours on theme change ── */
  rerenderAll(widgets, filters) {
    widgets.forEach(w => {
      const id  = `canvas-${w.id}`;
      const src = DataManager.getSource(w.config.dataSourceId);
      if (!src) return;
      const filtered = DataManager.applyFilters(src.data, filters, w.config.dataSourceId);
      this.render(id, w, filtered);
    });
  },
};

if (typeof module !== 'undefined') module.exports = ChartEngine;
