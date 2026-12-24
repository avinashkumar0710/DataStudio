/* ============================================================
   DataStudio — AI Agentic BI Orchestrator
   Multi-step Plan -> Act -> Observe -> Verify/Self-Correct loop
   over real DataStudio tools (works with LLM API key OR offline
   local autonomous planner).
   ============================================================ */

const AgentOrchestrator = {
  maxSteps: 8,
  _running: false,
  _abortRequested: false,
  lastTrace: [],

  _esc(str) {
    if (typeof App !== 'undefined' && App && typeof App._esc === 'function') {
      return App._esc(str);
    }
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  _getDM() {
    return typeof DataManager !== 'undefined' ? DataManager : globalThis.DataManager;
  },
  _getMM() {
    return typeof ModelManager !== 'undefined' ? ModelManager : globalThis.ModelManager;
  },
  _getTE() {
    return typeof TransformEngine !== 'undefined' ? TransformEngine : globalThis.TransformEngine;
  },
  _getCE() {
    return typeof ChartEngine !== 'undefined' ? ChartEngine : globalThis.ChartEngine;
  },
  _getCM() {
    return typeof CanvasManager !== 'undefined' ? CanvasManager : globalThis.CanvasManager;
  },
  _getIE() {
    return typeof InsightsEngine !== 'undefined' ? InsightsEngine : globalThis.InsightsEngine;
  },

  _activeSourceId(preferredId) {
    const dm = this._getDM();
    if (!dm || !dm.sources) return null;
    if (preferredId && dm.sources[preferredId]) return preferredId;
    if (typeof App !== 'undefined' && App?.state?.activeSourceId && dm.sources[App.state.activeSourceId]) {
      return App.state.activeSourceId;
    }
    const keys = Object.keys(dm.sources);
    return keys.length ? keys[0] : null;
  },

  _currentPage(createIfMissing = false) {
    if (typeof App === 'undefined' || !App?.state?.pages) return null;
    if (!App.state.pages.length && createIfMissing) {
      App.state.pages.push({
        id: 'page_' + Date.now(),
        name: 'Agent View',
        widgets: [],
        filters: [],
        crossFilters: []
      });
      App.state.currentPageId = App.state.pages[0].id;
    }
    return App.state.pages.find(p => p.id === App.state.currentPageId) || App.state.pages[0] || null;
  },

  _toolSchemas() {
    return [
      { name: 'list_sources', args: '{}', desc: 'List all loaded datasets with row counts and columns.' },
      { name: 'profile_data', args: '{"sourceId":"..."}', desc: 'Profile column types, missing values, stats, and outlier counts.' },
      { name: 'query_data', args: '{"sourceId":"...","groupBy":"col","valueField":"numCol","aggFn":"sum|avg|count|min|max","limit":10}', desc: 'Aggregate and inspect top rows from a dataset.' },
      { name: 'auto_detect_relationships', args: '{}', desc: 'Detect shared key columns across loaded tables and link them in ModelManager.' },
      { name: 'create_measure', args: '{"name":"TotalRev","table":"...","expression":"SUM(Revenue)","format":"currency|number|percent"}', desc: 'Create and test-evaluate a DAX measure.' },
      { name: 'run_transform', args: '{"sourceId":"...","op":"dedupe|fill","column":"..."}', desc: 'Apply a clean data transform step (dedupe or fill-down) to a dataset.' },
      { name: 'add_widget', args: '{"type":"kpi|bar|line|donut|scatter|mixed|narrative|table","title":"...","sourceId":"...","xField":"...","yField":"...","valueField":"...","aggFn":"sum|avg|count"}', desc: 'Add a widget to the current dashboard page without overlapping.' },
      { name: 'verify_widgets', args: '{}', desc: 'Validate every widget on the current page and flag broken or empty charts.' },
      { name: 'remove_widget', args: '{"id":"..."}', desc: 'Remove a broken/redundant widget by ID (used during self-correction).' }
    ];
  },

  async executeTool(name, args = {}) {
    const dm = this._getDM();
    const mm = this._getMM();
    const te = this._getTE();
    const ce = this._getCE();
    const cm = this._getCM();

    switch (name) {
      case 'list_sources': {
        const list = dm ? Object.values(dm.sources || {}).map(s => ({
          id: s.id,
          name: s.name,
          rows: (s.data || []).length,
          columns: s.columns || []
        })) : [];
        return { ok: true, count: list.length, sources: list };
      }

      case 'profile_data': {
        const srcId = this._activeSourceId(args.sourceId);
        const src = srcId && dm ? dm.getSource(srcId) : null;
        if (!src || !src.data?.length) return { ok: false, error: 'Source not found or empty.' };
        const rows = src.data;
        const columns = src.columns || Object.keys(rows[0]);
        const types = src.types || {};
        const numCols = columns.filter(c => types[c] === 'number');
        const catCols = columns.filter(c => types[c] !== 'number');
        const nulls = {};
        columns.forEach(c => {
          const missing = rows.filter(r => r[c] === null || r[c] === undefined || r[c] === '').length;
          if (missing > 0) nulls[c] = missing;
        });
        const stats = {};
        const outliers = {};
        numCols.slice(0, 4).forEach(c => {
          const vals = rows.map(r => Number(r[c])).filter(v => Number.isFinite(v));
          const s = dm.stats ? dm.stats(vals) : null;
          if (s) {
            stats[c] = { min: s.min, max: s.max, mean: Number(s.mean.toFixed(2)), stdDev: Number(s.stdDev.toFixed(2)) };
            if (s.stdDev > 0) {
              const lo = s.mean - 2.5 * s.stdDev;
              const hi = s.mean + 2.5 * s.stdDev;
              const n = vals.filter(v => v < lo || v > hi).length;
              if (n > 0) outliers[c] = n;
            }
          }
        });
        const seen = new Set();
        let duplicates = 0;
        const dedupeSample = rows.length > 50000 ? rows.slice(0, 50000) : rows;
        dedupeSample.forEach(r => {
          const sig = JSON.stringify(r);
          if (seen.has(sig)) duplicates++;
          else seen.add(sig);
        });
        return {
          ok: true,
          sourceId: src.id,
          name: src.name,
          rowCount: rows.length,
          numCols,
          catCols,
          nulls,
          duplicates,
          duplicatesSampled: rows.length > 50000,
          stats,
          outliers
        };
      }

      case 'query_data': {
        const srcId = this._activeSourceId(args.sourceId);
        const src = srcId && dm ? dm.getSource(srcId) : null;
        if (!src || !src.data?.length) return { ok: false, error: 'Source not found or empty.' };
        const rows = dm.applyFilters ? dm.applyFilters(src.data, args.filters || [], src.id) : src.data;
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 8));
        if (args.groupBy && args.valueField && dm.groupBy) {
          const grouped = dm.groupBy(rows, args.groupBy, args.valueField, args.aggFn || 'sum');
          grouped.sort((a, b) => Number(b.value) - Number(a.value));
          return {
            ok: true,
            sourceId: src.id,
            groupBy: args.groupBy,
            valueField: args.valueField,
            aggFn: args.aggFn || 'sum',
            totalGroups: grouped.length,
            topRows: grouped.slice(0, limit)
          };
        }
        return { ok: true, sourceId: src.id, rowCount: rows.length, sample: rows.slice(0, limit) };
      }

      case 'auto_detect_relationships': {
        if (!mm || typeof mm.autoDetectRelationships !== 'function') {
          return { ok: false, error: 'ModelManager.autoDetectRelationships unavailable.' };
        }
        mm.syncFromDataManager?.();
        const added = mm.autoDetectRelationships();
        return {
          ok: true,
          addedCount: added.length,
          totalRelationships: (mm.relationships || []).length,
          added: added.map(r => `${r.from.table}.${r.from.column} -> ${r.to.table}.${r.to.column}`)
        };
      }

      case 'create_measure': {
        if (!mm || typeof mm.addMeasure !== 'function') {
          return { ok: false, error: 'ModelManager unavailable.' };
        }
        const srcId = this._activeSourceId(args.sourceId);
        const src = srcId && dm ? dm.getSource(srcId) : null;
        const table = args.table || (src ? src.name : '');
        if (!args.name || !args.expression || !table) {
          return { ok: false, error: 'name, table, and expression are required.' };
        }
        mm.syncFromDataManager?.();
        const exists = (mm.measures || []).find(m => m.name === args.name);
        if (exists) {
          return { ok: true, reused: true, name: args.name, expression: exists.expression };
        }
        try {
          mm.addMeasure(args.name, table, args.expression, args.format || 'number');
          const value = mm.evaluateMeasure(args.name);
          if (typeof App !== 'undefined' && typeof App._renderModel === 'function') App._renderModel();
          return { ok: true, name: args.name, table, expression: args.expression, value };
        } catch (err) {
          mm.measures = (mm.measures || []).filter(m => m.name !== args.name);
          return { ok: false, error: err.message };
        }
      }

      case 'run_transform': {
        const srcId = this._activeSourceId(args.sourceId);
        const src = srcId && dm ? dm.getSource(srcId) : null;
        if (!src || !te || typeof te.apply !== 'function') {
          return { ok: false, error: 'Source or TransformEngine unavailable.' };
        }
        const before = src.data.length;
        const op = args.op || 'dedupe';
        const step = op === 'dedupe'
          ? { op: 'dedupe', columns: args.columns || (args.column ? [args.column] : src.columns) }
          : { op: 'fill', column: args.column, direction: 'down' };
        const nextRows = te.apply([step], src.data);
        src.data = nextRows;
        src.rowCount = nextRows.length;
        if (typeof App !== 'undefined' && typeof App.saveState === 'function') App.saveState();
        return { ok: true, op, sourceId: src.id, beforeRows: before, afterRows: nextRows.length, changed: before !== nextRows.length };
      }

      case 'add_widget': {
        const page = this._currentPage(true);
        const srcId = this._activeSourceId(args.sourceId);
        if (!page) return { ok: false, error: 'No active dashboard page (headless mode).' };
        if (!srcId) return { ok: false, error: 'No data source available.' };
        const w = args.w || (args.type === 'kpi' ? 4 : args.type === 'narrative' ? 12 : 6);
        const h = args.h || (args.type === 'kpi' ? 3 : args.type === 'narrative' ? 3 : 5);
        const slot = cm && typeof cm.findNextSlot === 'function'
          ? cm.findNextSlot(page.widgets || [], w, h)
          : { x: 0, y: (page.widgets || []).length * 4 };
        const widget = {
          id: 'w_agent_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
          type: args.type || 'bar',
          title: args.title || `${args.type || 'Chart'} (${args.valueField || args.yField || 'Data'})`,
          x: slot.x,
          y: slot.y,
          w,
          h,
          config: {
            dataSourceId: srcId,
            ...(args.xField ? { xField: args.xField } : {}),
            ...(args.yField ? { yField: args.yField } : {}),
            ...(args.y2Field ? { y2Field: args.y2Field } : {}),
            ...(args.valueField ? { valueField: args.valueField } : {}),
            ...(args.aggFn ? { aggFn: args.aggFn } : {}),
            ...(args.columns ? { columns: args.columns } : {}),
            ...(args.forecastSteps ? { forecastSteps: args.forecastSteps } : {})
          }
        };
        page.widgets.push(widget);
        if (typeof App !== 'undefined') {
          if (typeof App._renderPage === 'function') App._renderPage();
          if (typeof App.saveState === 'function') App.saveState();
        }
        return { ok: true, id: widget.id, type: widget.type, title: widget.title, x: widget.x, y: widget.y };
      }

      case 'verify_widgets': {
        const page = this._currentPage(false);
        if (!page) return { ok: true, checked: 0, invalid: [], note: 'No active DOM page.' };
        const invalid = [];
        let checked = 0;
        (page.widgets || []).forEach(w => {
          checked++;
          const src = dm && w.config?.dataSourceId ? dm.getSource(w.config.dataSourceId) : null;
          if (!['text', 'narrative', 'slicer', 'dateslicer'].includes(w.type)) {
            if (!src || !src.data?.length) {
              invalid.push({ id: w.id, title: w.title, reason: 'Missing or empty data source.' });
              return;
            }
            if (!['kpi', 'gauge', 'table'].includes(w.type) && ce && typeof ce.buildConfig === 'function') {
              try {
                const cfg = ce.buildConfig(w, src.data);
                if (!cfg) invalid.push({ id: w.id, title: w.title, reason: 'ChartEngine returned empty config.' });
              } catch (err) {
                invalid.push({ id: w.id, title: w.title, reason: err.message || 'ChartEngine error.' });
              }
            }
          }
        });
        return { ok: true, checked, invalidCount: invalid.length, invalid };
      }

      case 'remove_widget': {
        const page = this._currentPage(false);
        if (!page || !args.id) return { ok: false, error: 'Page or widget id missing.' };
        const before = page.widgets.length;
        page.widgets = page.widgets.filter(w => w.id !== args.id);
        if (typeof App !== 'undefined') {
          if (typeof App._renderPage === 'function') App._renderPage();
          if (typeof App.saveState === 'function') App.saveState();
        }
        return { ok: true, removed: before - page.widgets.length };
      }

      default:
        return { ok: false, error: `Unknown tool: ${name}` };
    }
  },

  async _callLLM(provider, apiKey, messages) {
    const p = String(provider || '').toLowerCase();
    const sys = messages.find(m => m.role === 'system')?.content || '';
    const userText = messages.filter(m => m.role !== 'system').map(m => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n');

    if (p === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${sys}\n\n${userText}` }] }],
          generationConfig: { temperature: 0.1 }
        })
      });
      if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
      const json = await res.json();
      return json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    if (p === 'anthropic' || p === 'claude') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: 'claude-3-5-sonnet-latest',
          max_tokens: 700,
          system: sys,
          messages: [{ role: 'user', content: userText }]
        })
      });
      if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}`);
      const json = await res.json();
      return json?.content?.[0]?.text || '';
    }

    // Default: OpenAI-compatible chat completions
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.1,
        messages
      })
    });
    if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
    const json = await res.json();
    return json?.choices?.[0]?.message?.content || '';
  },

  _extractJson(raw) {
    const text = String(raw || '').trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? fenced[1].trim() : text;
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start === -1 || end === -1) return null;
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch {
      return null;
    }
  },

  async run(goal, opts = {}) {
    if (this._running) return { ok: false, error: 'Agent is already running.' };
    this._running = true;
    this._abortRequested = false;
    const trace = [];
    const onStep = typeof opts.onStep === 'function' ? opts.onStep : () => {};
    const maxSteps = Math.max(2, Math.min(12, Number(opts.maxSteps) || this.maxSteps));
    const emit = (entry) => {
      trace.push(entry);
      this.lastTrace = trace;
      onStep(entry);
    };

    try {
      let apiKey = opts.apiKey || '';
      const provider = opts.provider || (typeof App !== 'undefined' ? App?.state?.settings?.aiProvider : '') || 'openai';
      if (!apiKey && !opts.forceLocal && typeof App !== 'undefined' && typeof App._getAiApiKey === 'function') {
        try { apiKey = (await App._getAiApiKey()) || ''; } catch { apiKey = ''; }
      }

      const useLLM = Boolean(apiKey && !opts.forceLocal);
      emit({
        phase: 'plan',
        title: useLLM ? `Starting LLM Agent (${provider})` : 'Starting Local Autonomous Agent',
        detail: `Goal: ${goal}`
      });

      let finalSummary = '';
      if (useLLM) {
        finalSummary = await this._runLLMLoop(goal, provider, apiKey, maxSteps, emit);
      } else {
        finalSummary = await this._runLocalLoop(goal, emit);
      }

      emit({ phase: 'final', title: 'Agent completed goal', detail: finalSummary });
      return { ok: true, mode: useLLM ? 'llm' : 'local', trace, summary: finalSummary };
    } catch (err) {
      emit({ phase: 'error', title: 'Agent encountered an error', detail: err.message });
      return { ok: false, error: err.message, trace };
    } finally {
      this._running = false;
    }
  },

  async _runLLMLoop(goal, provider, apiKey, maxSteps, emit) {
    const toolList = this._toolSchemas().map(t => `- ${t.name}(${t.args}): ${t.desc}`).join('\n');
    const messages = [
      {
        role: 'system',
        content: [
          'You are DataStudio Agentic BI, an autonomous analytics agent.',
          'You work in a step-by-step loop: respond with ONLY a single valid JSON object.',
          'To call a tool: {"thought":"why","tool":"tool_name","args":{...}}',
          'To finish: {"thought":"verification complete","final":"concise executive summary of what you found and built"}',
          'Always profile_data first, take real actions to satisfy the goal, call verify_widgets after adding widgets, and self-correct any invalid widget before finishing.',
          'Available tools:',
          toolList
        ].join('\n')
      },
      { role: 'user', content: `Goal: ${goal}` }
    ];

    for (let step = 1; step <= maxSteps; step++) {
      if (this._abortRequested) return 'Stopped by user.';
      const raw = await this._callLLM(provider, apiKey, messages);
      const parsed = this._extractJson(raw);
      if (!parsed) {
        messages.push({ role: 'assistant', content: raw });
        messages.push({ role: 'user', content: 'Invalid JSON. Respond with ONLY {"thought","tool","args"} or {"thought","final"}.' });
        emit({ phase: 'self_correct', title: `Step ${step}: Retrying malformed LLM output`, detail: raw.slice(0, 140) });
        continue;
      }
      if (parsed.final) {
        return String(parsed.final);
      }
      emit({ phase: 'tool_call', title: `Step ${step}: ${parsed.tool}`, detail: parsed.thought || '', args: parsed.args || {} });
      const result = await this.executeTool(parsed.tool, parsed.args || {});
      emit({
        phase: result.ok ? 'tool_result' : 'self_correct',
        title: `${parsed.tool} → ${result.ok ? 'OK' : 'Error'}`,
        detail: JSON.stringify(result).slice(0, 260)
      });
      messages.push({ role: 'assistant', content: JSON.stringify(parsed) });
      messages.push({ role: 'user', content: `OBSERVATION: ${JSON.stringify(result).slice(0, 2000)}` });
    }
    return 'Reached step limit after completing available actions.';
  },

  async _runLocalLoop(goal, emit) {
    const g = String(goal || '').toLowerCase();
    const wantsClean = /clean|dedup|duplicate|null|missing|fix/.test(g);
    const wantsRel = /relation|link|join|model|schema|star/.test(g);
    const wantsMeasure = /measure|dax|kpi|metric|margin|ratio|total/.test(g);
    const wantsBuild = /dashboard|chart|build|visual|trend|analy|report|executive|overview/.test(g) || (!wantsClean && !wantsRel && !wantsMeasure);
    const wantsNarrative = /narrat|summar|outlier|why|drop|explain|insight|root/.test(g) || wantsBuild;

    // Step 1: Observe available datasets
    emit({ phase: 'tool_call', title: 'Step 1: list_sources', detail: 'Inspecting loaded datasets in workspace.' });
    const srcList = await this.executeTool('list_sources');
    emit({ phase: 'tool_result', title: `Found ${srcList.count} dataset(s)`, detail: (srcList.sources || []).map(s => `${s.name} (${s.rows} rows)`).join(', ') || 'None' });
    if (!srcList.count) {
      return 'No datasets are loaded yet. Load a sample dataset or upload CSV/Excel, then run the agent again.';
    }

    const activeId = this._activeSourceId();
    // Step 2: Profile active dataset
    emit({ phase: 'tool_call', title: 'Step 2: profile_data', detail: `Profiling schema, nulls, duplicates & outliers for ${activeId}.` });
    const profile = await this.executeTool('profile_data', { sourceId: activeId });
    emit({
      phase: 'tool_result',
      title: `Profiled ${profile.name}`,
      detail: `${profile.rowCount} rows · ${profile.numCols.length} numeric · ${profile.catCols.length} categorical · ${profile.duplicates} duplicate(s) · ${Object.keys(profile.outliers || {}).length} col(s) with outliers`
    });

    const actions = [];

    // Step 3 (optional): Self-clean duplicates or missing values
    if (wantsClean || profile.duplicates > 0) {
      if (profile.duplicates > 0) {
        emit({ phase: 'tool_call', title: 'run_transform (dedupe)', detail: `Detected ${profile.duplicates} duplicate row(s); deduplicating.` });
        const ded = await this.executeTool('run_transform', { sourceId: activeId, op: 'dedupe' });
        emit({ phase: 'tool_result', title: 'Deduplicated dataset', detail: `${ded.beforeRows} → ${ded.afterRows} rows` });
        actions.push(`Removed ${ded.beforeRows - ded.afterRows} duplicate rows.`);
      }
      const firstNullCol = Object.keys(profile.nulls || {})[0];
      if (firstNullCol && wantsClean) {
        emit({ phase: 'tool_call', title: `run_transform (fill ${firstNullCol})`, detail: `Filling ${profile.nulls[firstNullCol]} missing cell(s) downward.` });
        const filled = await this.executeTool('run_transform', { sourceId: activeId, op: 'fill', column: firstNullCol });
        emit({ phase: 'tool_result', title: `Filled ${firstNullCol}`, detail: `Rows verified: ${filled.afterRows}` });
        actions.push(`Filled missing values in ${firstNullCol}.`);
      }
    }

    // Step 4 (optional): Auto-detect semantic relationships
    if (wantsRel || srcList.count > 1) {
      emit({ phase: 'tool_call', title: 'auto_detect_relationships', detail: 'Scanning shared keys across loaded tables.' });
      const relRes = await this.executeTool('auto_detect_relationships');
      emit({
        phase: 'tool_result',
        title: `Linked ${relRes.addedCount} new relationship(s)`,
        detail: relRes.addedCount ? relRes.added.join('; ') : `Total active relationships: ${relRes.totalRelationships}`
      });
      if (relRes.addedCount) actions.push(`Added ${relRes.addedCount} relationship(s).`);
    }

    // Pick meaningful dimension & metric (skip index/ID/clock-time/date-part columns and rank business metrics)
    const isMetaNum = (c) => /^(row_?index|index|idx|id|.*_id|year|month|day|hour|minute|flight|tailnum|zip|postal|phone|code|time|dep_time|arr_time|sched_dep_time|sched_arr_time)$/i.test(String(c || '').trim());
    const scoreNum = (c) => {
      const lc = String(c).toLowerCase();
      if (/revenue|sales|income|turnover|gdp/.test(lc)) return 100;
      if (/profit|margin|ebit|net/.test(lc)) return 90;
      if (/delay|distance|air_time|duration|latency/.test(lc)) return 85;
      if (/amount|value|total|volume|units|qty|quantity|population|close/.test(lc)) return 80;
      if (/price|cost|spend|budget|satisfaction|score|rate/.test(lc)) return 70;
      return 10;
    };
    const metricCandidates = profile.numCols.filter(c => !isMetaNum(c)).sort((a, b) => scoreNum(b) - scoreNum(a));
    const metricCol = metricCandidates[0] || profile.numCols[0];

    // Step 5 (optional): Create and validate a DAX measure
    if (wantsMeasure && metricCol) {
      const col = metricCol;
      const mName = `Agent_Total_${col.replace(/[^A-Za-z0-9_]/g, '_')}`;
      emit({ phase: 'tool_call', title: `create_measure (${mName})`, detail: `Creating and test-evaluating SUM(${col}) on ${profile.name}.` });
      const mRes = await this.executeTool('create_measure', {
        name: mName,
        table: profile.name,
        expression: `SUM(${col})`,
        format: /rev|sale|profit|cost|price|amount/i.test(col) ? 'currency' : 'number'
      });
      emit({
        phase: mRes.ok ? 'tool_result' : 'self_correct',
        title: mRes.ok ? `Measure ${mName} ready` : `Measure failed`,
        detail: mRes.ok ? (mRes.reused ? 'Already exists' : `Evaluated value: ${Number(mRes.value).toLocaleString()}`) : mRes.error
      });
      if (mRes.ok && !mRes.reused) actions.push(`Created measure ${mName}.`);
    }

    // Step 6: Query top segment to ground conclusions
    const dimCol = profile.catCols.find(c => !/id|code|uuid|tailnum/i.test(c)) || profile.catCols[0];
    let topFinding = '';
    if (dimCol && metricCol) {
      emit({ phase: 'tool_call', title: 'query_data', detail: `Ranking top ${dimCol} segments by SUM(${metricCol}).` });
      const q = await this.executeTool('query_data', {
        sourceId: activeId,
        groupBy: dimCol,
        valueField: metricCol,
        aggFn: 'sum',
        limit: 5
      });
      const leader = q.topRows?.[0];
      topFinding = leader ? `Top ${dimCol}: ${leader.label} (${Number(leader.value).toLocaleString()} ${metricCol}).` : '';
      emit({ phase: 'tool_result', title: `Analyzed ${q.totalGroups || 0} segment(s)`, detail: topFinding || 'No groups returned.' });
    }

    // Step 7: Build widgets on active page
    const addedWidgets = [];
    if (wantsBuild && metricCol && this._currentPage(false)) {
      const kpi = await this.executeTool('add_widget', {
        type: 'kpi',
        title: `Total ${metricCol}`,
        sourceId: activeId,
        valueField: metricCol,
        aggFn: 'sum',
        w: 4, h: 3
      });
      if (kpi.ok) addedWidgets.push(kpi.title);

      if (dimCol) {
        const bar = await this.executeTool('add_widget', {
          type: 'bar',
          title: `${metricCol} by ${dimCol}`,
          sourceId: activeId,
          xField: dimCol,
          yField: metricCol,
          aggFn: 'sum',
          w: 8, h: 5
        });
        if (bar.ok) addedWidgets.push(bar.title);
      }

      if (wantsNarrative) {
        const nar = await this.executeTool('add_widget', {
          type: 'narrative',
          title: `Agent Summary: ${profile.name}`,
          sourceId: activeId,
          valueField: metricCol,
          xField: dimCol,
          w: 12, h: 3
        });
        if (nar.ok) addedWidgets.push(nar.title);
      }
      if (addedWidgets.length) {
        emit({ phase: 'tool_result', title: `Added ${addedWidgets.length} widget(s)`, detail: addedWidgets.join(', ') });
        actions.push(`Added widgets: ${addedWidgets.join(', ')}.`);
      }
    }

    // Step 8: Verify & self-correct
    emit({ phase: 'verify', title: 'verify_widgets', detail: 'Validating rendered configs for all widgets on the active page.' });
    const vRes = await this.executeTool('verify_widgets');
    if (vRes.invalidCount > 0) {
      for (const bad of vRes.invalid) {
        emit({ phase: 'self_correct', title: `Self-correcting "${bad.title}"`, detail: bad.reason });
        await this.executeTool('remove_widget', { id: bad.id });
      }
      actions.push(`Removed ${vRes.invalidCount} invalid widget(s) during self-correction.`);
    } else {
      emit({ phase: 'tool_result', title: `Verified ${vRes.checked} widget(s)`, detail: 'All widget configs passed validation.' });
    }

    const parts = [
      `Analyzed **${profile.name}** (${profile.rowCount} rows).`,
      topFinding,
      actions.length ? `Actions: ${actions.join(' ')}` : 'No changes required.'
    ].filter(Boolean);
    return parts.join(' ');
  },

  stop() {
    this._abortRequested = true;
  },

  _bindUI() {
    if (typeof document === 'undefined') return;
    const openBtn = document.getElementById('agent-btn');
    const modal = document.getElementById('agent-modal');
    const runBtn = document.getElementById('agent-run-btn');
    const stopBtn = document.getElementById('agent-stop-btn');
    const input = document.getElementById('agent-goal-input');
    const traceEl = document.getElementById('agent-trace');
    const sumEl = document.getElementById('agent-summary');
    const modeBadge = document.getElementById('agent-mode-badge');
    if (!modal || !runBtn || !input || !traceEl) return;

    const refreshBadge = async () => {
      if (!modeBadge) return;
      let hasKey = false;
      const provider = (typeof App !== 'undefined' ? App?.state?.settings?.aiProvider : '') || 'openai';
      if (typeof App !== 'undefined' && typeof App._getAiApiKey === 'function') {
        try { hasKey = Boolean(await App._getAiApiKey()); } catch { hasKey = false; }
      }
      modeBadge.textContent = hasKey ? `LLM Agent (${provider})` : 'Local Autonomous Mode';
    };

    if (openBtn) {
      openBtn.addEventListener('click', () => {
        modal.classList.add('open');
        refreshBadge();
      });
    }

    modal.querySelectorAll('[data-agent-goal]').forEach(chip => {
      chip.addEventListener('click', () => {
        input.value = chip.dataset.agentGoal || '';
        input.focus();
      });
    });

    const renderStep = (entry) => {
      const iconMap = {
        plan: '🧭',
        tool_call: '🛠️',
        tool_result: '✅',
        verify: '🔎',
        self_correct: '🔄',
        final: '🏁',
        error: '⚠️'
      };
      const row = document.createElement('div');
      row.className = 'model-item';
      row.style.cssText = 'display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:7px 10px;border-left:3px solid '
        + (entry.phase === 'error' ? '#ff6b6b' : entry.phase === 'self_correct' ? '#ffd93d' : entry.phase === 'final' ? '#00d4aa' : '#6c63ff');
      row.innerHTML = `<div style="font-weight:600;font-size:0.8rem;">${iconMap[entry.phase] || '•'} ${this._esc(entry.title)}</div>`
        + (entry.detail ? `<div style="font-size:0.74rem;color:var(--text-2);word-break:break-word;">${this._esc(entry.detail)}</div>` : '');
      traceEl.appendChild(row);
      traceEl.scrollTop = traceEl.scrollHeight;
    };

    runBtn.addEventListener('click', async () => {
      const goal = input.value.trim();
      if (!goal) return;
      traceEl.innerHTML = '';
      if (sumEl) { sumEl.style.display = 'none'; sumEl.textContent = ''; }
      runBtn.disabled = true;
      if (stopBtn) stopBtn.style.display = '';
      const res = await this.run(goal, { onStep: renderStep });
      runBtn.disabled = false;
      if (stopBtn) stopBtn.style.display = 'none';
      if (sumEl && res.summary) {
        sumEl.style.display = '';
        sumEl.innerHTML = `<strong>Agent Result:</strong> ${this._esc(res.summary.replace(/\*\*/g, ''))}`;
      }
    });

    if (stopBtn) {
      stopBtn.addEventListener('click', () => this.stop());
    }
  }
};

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => AgentOrchestrator._bindUI());
  } else {
    AgentOrchestrator._bindUI();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = AgentOrchestrator;
}
