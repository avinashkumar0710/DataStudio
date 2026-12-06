/* ==============================================
   DataStudio — Time Intelligence (timeintel.js)
   MODEL-5: date dimension + time-based measures
   Assumes calendar fiscal year (Jan–Dec) unless
   fiscalStartMonth is supplied (1–12).
   ============================================== */
'use strict';

const TimeIntel = {
  /* Normalise any raw cell value to a *local-midnight* Date so calendar-day
     math never round-trips through UTC.
     Regression: the old code did `new Date(r[col])` on date-only strings (which
     JS parses as UTC midnight), rebuilt a Date from local getters, then emitted
     `toISOString()` (UTC again). In any timezone east of UTC every generated
     day shifted back one day (2025-03-20 -> 2025-03-19) and west of UTC it
     shifted forward, silently corrupting YTD/QTD/YoY window boundaries. */
  _normalizeDate(value) {
    if (value instanceof Date) {
      return isNaN(value.getTime())
        ? null
        : new Date(value.getFullYear(), value.getMonth(), value.getDate());
    }
    if (typeof value === 'number') {
      const d = new Date(value);
      return isNaN(d.getTime())
        ? null
        : new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }
    if (typeof value === 'string') {
      const s = value.trim();
      // Date-only (optionally with an explicit midnight time and no zone
      // designator) is a calendar date: read the digits directly and never let
      // JS reinterpret it as a UTC instant.
      const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?)?$/.exec(s);
      if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
      const d = new Date(s);
      return isNaN(d.getTime())
        ? null
        : new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }
    return null;
  },

  /* Local calendar date -> YYYY-MM-DD without a UTC round-trip. */
  _isoDate(d) {
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  },

  /* Build a Date dimension table from min..max of a date column. */
  generateDateTable(sourceId, dateColumn, opts = {}) {
    const src = DataManager.getSource(sourceId);
    if (!src) throw new Error('Source not found');
    const fiscalStart = opts.fiscalStartMonth || 1;
    const dates = src.data
      .map(r => this._normalizeDate(r[dateColumn]))
      .filter(d => d !== null);
    if (!dates.length) throw new Error('No valid dates in column: ' + dateColumn);
    const minTime = Math.min(...dates.map(d => d.getTime()));
    const maxTime = Math.max(...dates.map(d => d.getTime()));
    const out = [];
    const d = new Date(minTime);
    while (d.getTime() <= maxTime) {
      const year = d.getFullYear();
      const month = d.getMonth() + 1;
      const q = Math.floor((month - 1) / 3) + 1;
      const fy = (fiscalStart > 1 && month >= fiscalStart) ? year + 1 : year;
      out.push({
        Date: this._isoDate(d),
        Year: year,
        Quarter: 'Q' + q,
        QuarterNo: q,
        Month: d.toLocaleString('en-US', { month: 'short' }),
        MonthNo: month,
        MonthYear: year + '-' + String(month).padStart(2, '0'),
        YearMonth: year * 100 + month,
        DayOfWeek: d.toLocaleString('en-US', { weekday: 'short' }),
        DayOfYear: Math.floor((d - new Date(year, 0, 0)) / 86400000),
        WeekOfYear: Math.ceil((((d - new Date(year, 0, 1)) / 86400000) + new Date(year, 0, 1).getDay() + 1) / 7),
        IsWeekend: (d.getDay() === 0 || d.getDay() === 6) ? 1 : 0,
        FiscalYear: fy,
      });
      d.setDate(d.getDate() + 1);
    }
    const id = (typeof App !== 'undefined' && App && typeof App._uid === 'function')
      ? App._uid()
      : 'dimdate_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    const name = 'DimDate_' + dateColumn;
    const table = DataManager.addSource(id, name, out);
    return table;
  },

  /* Resolve a DimDate table by either sourceId or table name. */
  _resolveDateSource(dateTable) {
    if (!dateTable) return null;
    const direct = DataManager.getSource(dateTable);
    if (direct) return direct;
    const MM = typeof ModelManager !== 'undefined' ? ModelManager : globalThis.ModelManager;
    if (MM && typeof MM.getSourceForTable === 'function') {
      const viaModel = MM.getSourceForTable(dateTable);
      if (viaModel) return viaModel;
    }
    return Object.values(DataManager.sources || {}).find(s => s && s.name === dateTable) || null;
  },

  /* Resolve a measure value for a given period window (inclusive date range). */
  _periodValue(measureName, dateTable, dateCol, from, to, baseCtx) {
    const MM = typeof ModelManager !== 'undefined' ? ModelManager : globalThis.ModelManager;
    if (!MM || typeof MM.evaluateMeasure !== 'function') return 0;
    const ctx = (baseCtx || []).slice();
    ctx.push({ table: dateTable, column: dateCol || 'Date', op: '>=', value: from });
    ctx.push({ table: dateTable, column: dateCol || 'Date', op: '<=', value: to });
    try { return MM.evaluateMeasure(measureName, ctx); }
    catch (e) { return 0; }
  },

  /* Map a row's date to period boundaries using the DimDate table. */
  _bounds(dateTable, dateCol, period, dateStr) {
    const dt = this._resolveDateSource(dateTable);
    if (!dt || !Array.isArray(dt.data)) return null;
    const col = dateCol || 'Date';
    const row = dt.data.find(r => r[col] === dateStr) || dt.data.find(r => String(r[col]).slice(0, 10) === String(dateStr).slice(0, 10));
    if (!row) return null;
    const y = row.Year, m = row.MonthNo, q = row.QuarterNo;
    const pad = n => String(n).padStart(2, '0');
    const startOf = (yy, mm) => yy + '-' + pad(mm) + '-01';
    const endOf = (yy, mm) => {
      const last = new Date(yy, mm, 0).getDate();
      return yy + '-' + pad(mm) + '-' + pad(last);
    };
    if (period === 'current') return { from: startOf(y, m), to: endOf(y, m) };
    if (period === 'YTD')  return { from: startOf(y, 1), to: row.Date };
    if (period === 'QTD')  return { from: startOf(y, (q - 1) * 3 + 1), to: row.Date };
    if (period === 'MTD')  return { from: startOf(y, m), to: row.Date };
    if (period === 'YoY')  return { from: startOf(y - 1, m), to: endOf(y - 1, m) };
    if (period === 'MoM')  return { from: startOf(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1), to: endOf(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1) };
    return null;
  },

  /* Generic time comparison: returns { current, prior, delta, pct }. */
  compare(measureName, dateTable, dateCol, period, refDate, baseCtx) {
    const curPeriod = (period === 'YoY' || period === 'MoM') ? 'current' : period;
    const curB = this._bounds(dateTable, dateCol, curPeriod, refDate);
    const priorB = this._bounds(dateTable, dateCol, period, refDate);
    if (!curB || !priorB) return { current: 0, prior: 0, delta: 0, pct: 0 };
    const cur = this._periodValue(measureName, dateTable, dateCol, curB.from, curB.to, baseCtx);
    const prior = this._periodValue(measureName, dateTable, dateCol, priorB.from, priorB.to, baseCtx);
    const pct = prior ? ((cur - prior) / Math.abs(prior)) * 100 : 0;
    return { current: cur, prior, delta: cur - prior, pct };
  },

  /* Time-intel measure helpers (return numbers). */
  YoY(measureName, dateTable, dateCol, refDate, baseCtx) {
    return this.compare(measureName, dateTable, dateCol, 'YoY', refDate, baseCtx).pct;
  },
  MoM(measureName, dateTable, dateCol, refDate, baseCtx) {
    return this.compare(measureName, dateTable, dateCol, 'MoM', refDate, baseCtx).pct;
  },
  MTD(measureName, dateTable, dateCol, refDate, baseCtx) {
    const b = this._bounds(dateTable, dateCol, 'MTD', refDate);
    return b ? this._periodValue(measureName, dateTable, dateCol, b.from, b.to, baseCtx) : 0;
  },
  QTD(measureName, dateTable, dateCol, refDate, baseCtx) {
    const b = this._bounds(dateTable, dateCol, 'QTD', refDate);
    return b ? this._periodValue(measureName, dateTable, dateCol, b.from, b.to, baseCtx) : 0;
  },
  YTD(measureName, dateTable, dateCol, refDate, baseCtx) {
    const b = this._bounds(dateTable, dateCol, 'YTD', refDate);
    return b ? this._periodValue(measureName, dateTable, dateCol, b.from, b.to, baseCtx) : 0;
  },
  movingAverage(measureName, dateTable, dateCol, window, refDate, baseCtx) {
    const dt = this._resolveDateSource(dateTable);
    if (!dt || !Array.isArray(dt.data)) return 0;
    const col = dateCol || 'Date';
    const idx = dt.data.findIndex(r => String(r[col]).slice(0, 10) === String(refDate).slice(0, 10));
    if (idx < 0) return 0;
    const slice = dt.data.slice(Math.max(0, idx - window + 1), idx + 1);
    const vals = slice.map(r => this._periodValue(measureName, dateTable, col, r.Date, r.Date, baseCtx));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  },

  /* Simple linear projection for a time series, used as a lightweight forecast. */
  forecast(rows, dateKey = 'Date', valueKey = 'Value', horizon = 1) {
    const safeRows = Array.isArray(rows) ? rows.filter(row => row && !Number.isNaN(Number(row[valueKey]))) : [];
    if (!safeRows.length) {
      return { series: [], lastValue: 0, nextValue: 0, slope: 0, intercept: 0, horizon: 0 };
    }

    const numeric = safeRows.map((row, index) => ({
      index,
      date: row[dateKey],
      value: Number(row[valueKey])
    }));

    if (numeric.length === 1) {
      const value = numeric[0].value;
      const steps = Math.max(1, Number(horizon) || 1);
      const series = Array.from({ length: steps }, (_, i) => value + (i + 1) * 0);
      return { series, lastValue: value, nextValue: value, slope: 0, intercept: value, horizon: steps };
    }

    const xMean = numeric.reduce((sum, point) => sum + point.index, 0) / numeric.length;
    const yMean = numeric.reduce((sum, point) => sum + point.value, 0) / numeric.length;
    const numerator = numeric.reduce((sum, point) => sum + ((point.index - xMean) * (point.value - yMean)), 0);
    const denominator = numeric.reduce((sum, point) => sum + ((point.index - xMean) ** 2), 0) || 1;
    const slope = numerator / denominator;
    const intercept = yMean - (slope * xMean);
    const steps = Math.max(1, Number(horizon) || 1);
    const series = Array.from({ length: steps }, (_, i) => {
      const futureIndex = numeric.length + i;
      return Number((intercept + slope * futureIndex).toFixed(2));
    });
    const lastValue = numeric[numeric.length - 1].value;
    const nextValue = series[series.length - 1];

    return { series, lastValue, nextValue, slope, intercept, horizon: steps };
  },

  /* Quick-add measure templates referencing a base measure over a date table. */
  templates(baseMeasure, dateTable, dateCol) {
    return [
      { name: baseMeasure + ' YTD', expr: 'YTD(' + baseMeasure + ')', note: 'Year-to-date' },
      { name: baseMeasure + ' QTD', expr: 'QTD(' + baseMeasure + ')', note: 'Quarter-to-date' },
      { name: baseMeasure + ' MTD', expr: 'MTD(' + baseMeasure + ')', note: 'Month-to-date' },
      { name: baseMeasure + ' YoY %', expr: 'YoY(' + baseMeasure + ')', note: 'Year-over-year %' },
      { name: baseMeasure + ' MoM %', expr: 'MoM(' + baseMeasure + ')', note: 'Month-over-month %' },
    ];
  },
};

if (typeof module !== 'undefined') module.exports = TimeIntel;
