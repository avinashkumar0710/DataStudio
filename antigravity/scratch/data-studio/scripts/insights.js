/* ==============================================
   DataStudio — AI Insights Engine (insights.js)
   ============================================== */
'use strict';

const InsightsEngine = {

  /* ── Entry point ── */
  async generate(sourceId, provider = 'heuristic', apiKey = '') {
    const src = DataManager.getSource(sourceId);
    if (!src || !src.data.length) throw new Error('No data available. Load a data source first.');

    const builtin = this._builtinAnalysis(src);

    if (provider === 'heuristic' || !apiKey.trim()) {
      return builtin;
    }

    try {
      const prompt  = this._buildPrompt(src, builtin);
      let aiText = '';
      if (provider === 'gemini') aiText = await this._callGemini(apiKey, prompt);
      if (provider === 'openai') aiText = await this._callOpenAI(apiKey, prompt);
      return { ...builtin, aiSummary: aiText };
    } catch (e) {
      console.warn('AI call failed:', e.message);
      return { ...builtin, aiError: e.message };
    }
  },

  /* ── AI-2: Optional LLM-assisted NL chart planning ── */
  async planChartWithLLM(question, source, provider = 'heuristic', apiKey = '') {
    if (!question || !source || !Array.isArray(source.columns) || !source.columns.length) return null;
    if (!provider || provider === 'heuristic' || !String(apiKey || '').trim()) return null;

    const schemaSummary = source.columns.map(c => `${c} (${source.types?.[c] || 'string'})`).join(', ');
    const prompt = [
      'Convert the user request into a single JSON chart specification. Reply with JSON ONLY (no markdown).',
      `Allowed chartType: bar, hbar, line, area, pie, donut, scatter, kpi, table`,
      `Allowed aggFn: sum, avg, count, min, max`,
      `Columns: ${schemaSummary}`,
      `Question: ${question}`,
      'JSON shape: {"chartType":"bar","xField":"<column>","yField":"<column>","aggFn":"sum","title":"<short title>"}'
    ].join('\n');

    try {
      let raw = '';
      if (provider === 'gemini') raw = await this._callGemini(apiKey, prompt);
      else if (provider === 'openai') raw = await this._callOpenAI(apiKey, prompt);
      if (!raw) return null;
      const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const allowedTypes = new Set(['bar', 'hbar', 'line', 'area', 'pie', 'donut', 'scatter', 'kpi', 'table']);
      const allowedAgg = new Set(['sum', 'avg', 'count', 'min', 'max']);
      const chartType = allowedTypes.has(String(parsed.chartType || '').toLowerCase()) ? String(parsed.chartType).toLowerCase() : 'bar';
      const xField = source.columns.includes(parsed.xField) ? parsed.xField : source.columns[0];
      const yField = source.columns.includes(parsed.yField) ? parsed.yField : (source.columns.find(c => source.types?.[c] === 'number') || source.columns[0]);
      const aggFn = allowedAgg.has(String(parsed.aggFn || '').toLowerCase()) ? String(parsed.aggFn).toLowerCase() : 'sum';
      return {
        chartType,
        metricField: yField,
        groupField: xField,
        agg: aggFn === 'avg' ? 'average' : aggFn,
        title: String(parsed.title || `${yField} by ${xField}`).slice(0, 80),
        config: {
          dataSourceId: source.id || '',
          xField,
          yField,
          valueField: yField,
          aggFn
        }
      };
    } catch (e) {
      return null;
    }
  },

  /* ── Built-in statistical analysis ── */
  _builtinAnalysis(src) {
    const { data, columns, types, name } = src;
    const numCols = columns.filter(c => types[c] === 'number');
    const strCols = columns.filter(c => types[c] === 'string');
    const insights    = [];
    const columnStats = {};

    // Compute stats for all numeric columns
    numCols.forEach(col => {
      const vals = data.map(r => r[col]).filter(v => v !== null && v !== undefined && !isNaN(Number(v)));
      const s = DataManager.stats(vals);
      if (s) columnStats[col] = s;
    });

    /* 1. Overview */
    insights.push({
      cls: '',
      title: '📋 Dataset Overview',
      text: `"${name}" contains ${data.length.toLocaleString()} rows × ${columns.length} columns. `
          + `Found ${numCols.length} numeric and ${strCols.length} categorical column(s).`
          + (numCols.length === 0 ? ' ⚠️ No numeric columns detected — most chart types need at least one.' : ''),
    });

    /* 2. Stats per numeric column (top 3) */
    numCols.slice(0, 3).forEach(col => {
      const s = columnStats[col];
      if (!s) return;
      const cv = s.mean ? Math.abs(s.stdDev / s.mean) : 0;
      const highVar = cv > 0.5;
      insights.push({
        cls: highVar ? 'c-warning' : 'c-success',
        title: `📊 "${col}" — Distribution`,
        text: `Min: ${this._fmt(s.min)} · Max: ${this._fmt(s.max)} · Mean: ${this._fmt(s.mean)} · Median: ${this._fmt(s.median)} · Std Dev: ${this._fmt(s.stdDev)}.\n`
            + (highVar
              ? `⚠️ High variability (CV ${(cv*100).toFixed(0)}%) — values are widely spread. Check for outliers.`
              : `✅ Relatively uniform distribution (CV ${(cv*100).toFixed(0)}%). Data is consistent.`),
      });
    });

    /* 3. Outlier detection (top 2 numeric cols) */
    numCols.slice(0, 2).forEach(col => {
      const s = columnStats[col];
      if (!s || s.stdDev === 0) return;
      const lo = s.mean - 2.5 * s.stdDev;
      const hi = s.mean + 2.5 * s.stdDev;
      const outliers = data.filter(r => {
        const v = Number(r[col]);
        return !isNaN(v) && (v < lo || v > hi);
      });
      if (outliers.length > 0) {
        insights.push({
          cls: 'c-warning',
          title: `⚠️ Outliers in "${col}"`,
          text: `${outliers.length} row(s) fall outside 2.5σ from the mean [${this._fmt(lo)} – ${this._fmt(hi)}].\n`
              + `Investigate these records — they may indicate data entry errors or genuine anomalies.`,
        });
      }
    });

    /* 4. Top categorical values */
    strCols.slice(0, 2).forEach(col => {
      const freq = {};
      data.forEach(r => { const v = String(r[col] ?? ''); freq[v] = (freq[v] || 0) + 1; });
      const sorted = Object.entries(freq).sort((a,b) => b[1]-a[1]);
      if (sorted.length) {
        const top3 = sorted.slice(0, 3).map(([k,v]) => `"${k}" (${v})`).join(', ');
        insights.push({
          cls: '',
          title: `🏷️ Top Values in "${col}"`,
          text: `${sorted.length} unique value(s). Most frequent: ${top3}.`
              + (sorted.length === 1 ? '\n⚠️ This column has only one unique value — it may not be useful for grouping.' : ''),
        });
      }
    });

    /* 5. Correlation between first two numeric cols */
    if (numCols.length >= 2) {
      const c1 = numCols[0], c2 = numCols[1];
      const x  = data.map(r => Number(r[c1]) || 0);
      const y  = data.map(r => Number(r[c2]) || 0);
      const r  = this._pearson(x, y);
      if (!isNaN(r)) {
        const str  = Math.abs(r) > 0.7 ? 'strong' : Math.abs(r) > 0.4 ? 'moderate' : 'weak';
        const dir  = r >= 0 ? 'positive' : 'negative';
        insights.push({
          cls: Math.abs(r) > 0.5 ? 'c-success' : '',
          title: `🔗 Correlation: "${c1}" vs "${c2}"`,
          text: `Pearson r = ${r.toFixed(3)} → ${str} ${dir} correlation.\n`
              + (Math.abs(r) > 0.7
                ? 'These variables tend to move strongly together. Consider using a scatter chart.'
                : Math.abs(r) < 0.3
                  ? 'These variables appear largely independent.'
                  : 'Some relationship exists — worth exploring with a scatter plot.'),
        });
      }
    }

    /* 6. Trend detection (first numeric col, assuming sequential rows) */
    if (numCols.length >= 1) {
      const col  = numCols[0];
      const vals = data.map(r => Number(r[col])).filter(v => !isNaN(v));
      if (vals.length > 5) {
        const n   = vals.length;
        const xi  = vals.map((_,i) => i);
        const r   = this._pearson(xi, vals);
        if (!isNaN(r) && Math.abs(r) > 0.3) {
          const trend = r > 0 ? 'upward 📈' : 'downward 📉';
          insights.push({
            cls: r > 0 ? 'c-success' : 'c-warning',
            title: `📉 Trend in "${col}"`,
            text: `Detected a ${trend} trend across the dataset (r = ${r.toFixed(2)}).\n`
                + `First value: ${this._fmt(vals[0])}, Last value: ${this._fmt(vals[n-1])}, `
                + `Change: ${r > 0 ? '+' : ''}${this._fmt(vals[n-1]-vals[0])}.`,
          });
        }
      }
    }

    /* 7. Data quality — per-column profile (MODEL-7) */
    const total   = data.length;
    const colProfile = columns.map(col => {
      let nullCount = 0;
      const seen = new Set();
      data.forEach(row => {
        const v = row[col];
        if (v === null || v === undefined || v === '') { nullCount++; }
        else { seen.add(String(v)); }
      });
      const nullPct  = total ? (nullCount / total) * 100 : 0;
      const distinct = seen.size;
      const type     = types[col];
      return { col, distinct, nullCount, nullPct, type };
    });

    // Overall completeness
    const totalCells   = total * columns.length;
    let   totalMissing = 0;
    colProfile.forEach(p => { totalMissing += p.nullCount; });
    const comp = totalCells ? (1 - totalMissing / totalCells) * 100 : 100;
    const worstCols = colProfile.filter(p => p.nullPct > 0).sort((a,b) => b.nullPct - a.nullPct);

    insights.push({
      cls: comp >= 95 ? 'c-success' : comp >= 80 ? 'c-warning' : '',
      title: '🧹 Data Quality',
      text: `Overall completeness: ${comp.toFixed(1)}% — ${totalMissing.toLocaleString()} missing cell(s) across ${columns.length} columns × ${total.toLocaleString()} rows.`
          + (worstCols.length ? `\n⚠️ Columns with nulls: ${worstCols.map(p => `${p.col} (${p.nullPct.toFixed(1)}%)`).join(', ')}.` : '')
          + (comp >= 95 ? '\n✅ Excellent data quality.' : comp >= 80 ? '\n⚠️ Some missing values — check your data pipeline.' : '\n❗ Significant missing data — cleaning is recommended.'),
      colProfile,
    });

    return { insights, columnStats };
  },

  /* ── Prompt for AI providers ── */
  _buildPrompt(src, builtin) {
    const statsText = Object.entries(builtin.columnStats || {})
      .map(([col, s]) => `  ${col}: mean=${s.mean}, min=${s.min}, max=${s.max}, stddev=${s.stdDev}`)
      .join('\n');
    const sampleRows = src.data.slice(0, 8);
    return `You are an expert data analyst. Analyze the following dataset and provide concise, actionable business insights.

Dataset: "${src.name}"
Dimensions: ${src.data.length} rows × ${src.columns.length} columns (${src.columns.join(', ')})

Sample rows (first 8):
${JSON.stringify(sampleRows, null, 2)}

Statistical summary of numeric columns:
${statsText || '  (none)'}

Instructions:
1. Identify the single most important insight or trend in the data.
2. Give one concrete, data-backed business recommendation.
3. Flag one risk or anomaly that deserves attention.

Format your response as 3 numbered points. Be specific, cite numbers, keep each point to 2 sentences maximum.`;
  },

  /* ── Gemini API call ── */
  async _callGemini(apiKey, prompt) {
    const url  = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';
    const body = { contents: [{ parts: [{ text: prompt }] }] };
    const res  = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body)
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error.message);
    return json.candidates?.[0]?.content?.parts?.[0]?.text || '(No response)';
  },

  /* ── OpenAI API call ── */
  async _callOpenAI(apiKey, prompt) {
    const res  = await fetch('https://api.openai.com/v1/chat/completions', {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({ model:'gpt-4o-mini', messages:[{ role:'user', content:prompt }], max_tokens:500 }),
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error.message);
    return json.choices?.[0]?.message?.content || '(No response)';
  },

  /* ── Render results into modal ── */
  render(container, result) {
    const { insights = [], columnStats = {}, aiSummary, aiError } = result;
    let html = '';

    if (aiSummary) {
      html += `
        <div class="insight-card c-ai">
          <div class="insight-title">🤖 AI-Powered Analysis</div>
          <div class="insight-text">${this._escHtml(aiSummary)}</div>
        </div>`;
    }
    if (aiError) {
      html += `
        <div class="insight-card c-warning">
          <div class="insight-title">⚠️ AI Unavailable</div>
          <div class="insight-text">Could not reach AI provider: ${this._escHtml(aiError)}\nShowing built-in analytics below.</div>
        </div>`;
    }

    insights.forEach(ins => {
      let cardHtml = `
        <div class="insight-card ${this._escText(ins.cls || '')}">
          <div class="insight-title">${this._escText(ins.title)}</div>
          <div class="insight-text">${this._escHtml(ins.text)}</div>`;

      // Per-column profile table (Data Quality card)
      if (ins.colProfile && ins.colProfile.length) {
        const typeLabel = t => t === 'number' ? '<span class="col-type-badge num">123</span>' : t === 'date' ? '<span class="col-type-badge date">DATE</span>' : '<span class="col-type-badge str">ABC</span>';
        cardHtml += `
          <div class="dq-table">
            <div class="dq-row dq-head">
              <span class="dq-col">Column</span>
              <span class="dq-type">Type</span>
              <span class="dq-distinct">Distinct</span>
              <span class="dq-null">Null %</span>
              <span class="dq-bar-head">Fill</span>
            </div>
            ${ins.colProfile.map(p => {
              const fillPct  = (100 - p.nullPct).toFixed(0);
              const barCls   = p.nullPct === 0 ? 'dq-fill-full' : p.nullPct < 10 ? 'dq-fill-warn' : 'dq-fill-bad';
              const nullTxt  = p.nullPct === 0 ? '<span class="dq-ok">0.0%</span>' : `<span class="dq-bad">${p.nullPct.toFixed(1)}%</span>`;
              return `<div class="dq-row">
                <span class="dq-col" title="${this._escText(p.col)}">${this._escText(p.col)}</span>
                <span class="dq-type">${typeLabel(p.type)}</span>
                <span class="dq-distinct">${p.distinct.toLocaleString()}</span>
                <span class="dq-null">${nullTxt}</span>
                <span class="dq-bar"><span class="dq-bar-fill ${barCls}" style="width:${fillPct}%"></span></span>
              </div>`;
            }).join('')}
          </div>`;
      }

      cardHtml += `</div>`;
      html += cardHtml;
    });

    // Column stats grid
    if (Object.keys(columnStats).length) {
      html += `
        <div class="insight-card">
          <div class="insight-title">📐 Column Statistics</div>
          <div class="stats-grid">
            ${Object.entries(columnStats).map(([col, s]) => `
              <div class="stat-item">
                <div class="stat-name">${this._escText(col)}</div>
                <div class="stat-val">${this._fmtNum(s.mean)}</div>
                <div class="stat-sub">avg · ${this._fmtNum(s.min)}–${this._fmtNum(s.max)}</div>
              </div>
            `).join('')}
          </div>
        </div>`;
    }

    container.innerHTML = html;
  },

  /* ── Helpers ── */
  _pearson(x, y) {
    const n = x.length;
    if (n !== y.length || n < 2) return NaN;
    const mx = x.reduce((a,b)=>a+b,0)/n;
    const my = y.reduce((a,b)=>a+b,0)/n;
    const num = x.reduce((a,b,i) => a+(b-mx)*(y[i]-my), 0);
    const den = Math.sqrt(x.reduce((a,b)=>a+(b-mx)**2,0) * y.reduce((a,b)=>a+(b-my)**2,0));
    return den ? num/den : 0;
  },
  _fmt(v) { return this._fmtNum(v); },
  _fmtNum(v) {
    if (typeof v !== 'number' || isNaN(v)) return String(v);
    const a = Math.abs(v);
    if (a >= 1e9) return (v/1e9).toFixed(2)+'B';
    if (a >= 1e6) return (v/1e6).toFixed(2)+'M';
    if (a >= 1e3) return (v/1e3).toFixed(1)+'K';
    return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(2);
  },
  /**
   * Escape insight/AI text for innerHTML. Escapes the five HTML-significant
   * characters first (so no later step can re-introduce markup), then converts
   * newlines to <br> for readability.
   */
  _escText(str) {
    return String(str ?? '')
      .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  },

  _escHtml(str) {
    return this._escText(str).replace(/\n/g,'<br>');
  },
};

if (typeof module !== 'undefined') module.exports = InsightsEngine;
