/* ==============================================
   DataStudio â€” Data Model & Measures Engine (model.js)
   -------------------------------------------------
   Phase 1 (Power BI-class) foundation:
     MODEL-1  Multi-table model with named tables
     MODEL-2  Relationships (one-to-many / many-to-one, cross-filter)
     MODEL-4  Measures via a small DAX-like expression language
     MODEL-6  Hierarchies for drill-down
   ============================================== */
'use strict';

const ModelManager = {
  /* Named tables mirror DataManager.sources: name -> { name, sourceId, columns, types } */
  tables: {},
  /* Relationships: { id, from:{table,column}, to:{table,column}, cardinality:'one-to-many'|'many-to-one', crossFilter:'both'|'single' } */
  relationships: [],
  /* Measures: { id, name, table, expression, format } */
  measures: [],
  /* Hierarchies: { id, name, levels:[{table,column}] } */
  hierarchies: [],

  /* â”€â”€ Sync table registry from DataManager â”€â”€ */
  syncFromDataManager() {
    this.tables = {};
    Object.values(DataManager.sources).forEach(src => {
      this.tables[src.name] = {
        name: src.name,
        sourceId: src.id,
        columns: src.columns.slice(),
        types: { ...src.types },
      };
    });
  },

  getTable(name) { return this.tables[name] || null; },
  getSourceForTable(name) {
    const t = this.tables[name];
    return t ? DataManager.getSource(t.sourceId) : null;
  },

  /* â”€â”€ Relationships â”€â”€ */
  addRelationship(fromTable, fromColumn, toTable, toColumn, cardinality = 'one-to-many', crossFilter = 'both') {
    const rel = {
      id: this._uid(),
      from: { table: fromTable, column: fromColumn },
      to:   { table: toTable,   column: toColumn },
      cardinality, crossFilter,
    };
    this.relationships.push(rel);
    return rel;
  },
  removeRelationship(id) { this.relationships = this.relationships.filter(r => r.id !== id); },

  /* ── Auto-detect likely star-schema relationships between loaded tables ── */
  autoDetectRelationships() {
    this.syncFromDataManager();
    const tableNames = Object.keys(this.tables);
    const added = [];
    for (let i = 0; i < tableNames.length; i++) {
      for (let j = i + 1; j < tableNames.length; j++) {
        const tA = this.tables[tableNames[i]];
        const tB = this.tables[tableNames[j]];
        const srcA = this.getSourceForTable(tA.name);
        const srcB = this.getSourceForTable(tB.name);
        if (!srcA || !srcB || !srcA.data.length || !srcB.data.length) continue;

        for (const colA of tA.columns) {
          const colB = tB.columns.find(c => c.toLowerCase() === colA.toLowerCase());
          if (!colB) continue;
          const already = this.relationships.some(r =>
            (r.from.table === tA.name && r.from.column === colA && r.to.table === tB.name && r.to.column === colB) ||
            (r.from.table === tB.name && r.from.column === colB && r.to.table === tA.name && r.to.column === colA)
          );
          if (already) continue;
          // Prefer ID / Date / key columns or columns with >= 50% distinct value overlap
          const isKeyName = /(id$|key$|code$|^date$|^month$|^region$|^product$|^country$)/i.test(colA);
          const valsA = new Set(srcA.data.slice(0, 200).map(r => String(r[colA] ?? '')).filter(Boolean));
          const valsB = new Set(srcB.data.slice(0, 200).map(r => String(r[colB] ?? '')).filter(Boolean));
          if (valsA.size < 2 || valsB.size < 2) continue;
          let overlap = 0;
          valsA.forEach(v => { if (valsB.has(v)) overlap++; });
          const ratio = overlap / Math.min(valsA.size, valsB.size);
          if ((isKeyName && ratio >= 0.4) || ratio >= 0.7) {
            added.push(this.addRelationship(tA.name, colA, tB.name, colB, 'one-to-many', 'both'));
            break;
          }
        }
      }
    }
    return added;
  },

  /* â”€â”€ Measures â”€â”€ */
  addMeasure(name, table, expression, format = 'number') {
    const m = { id: this._uid(), name, table, expression: expression.trim(), format };
    this.measures.push(m);
    return m;
  },
  removeMeasure(id) { this.measures = this.measures.filter(m => m.id !== id); },
  getMeasure(name) { return this.measures.find(m => m.name === name) || null; },

  /* â”€â”€ Hierarchies â”€â”€ */
  addHierarchy(name, levels) {
    const h = { id: this._uid(), name, levels };
    this.hierarchies.push(h);
    return h;
  },
  removeHierarchy(id) { this.hierarchies = this.hierarchies.filter(h => h.id !== id); },
  getHierarchy(name) { return this.hierarchies.find(h => h.name === name) || null; },

  _uid() { return 'm' + Math.random().toString(36).slice(2, 9); },

  /* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
     FILTER CONTEXT
     A filter context is an array of predicates:
       { table, column, values:[...] }   (row kept if row[column] IN values)
       { table, column, op, value }      (comparison predicate)
     Relationships propagate filters across tables.
  â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  _rowsForTable(tableName, filterContext) {
    const src = this.getSourceForTable(tableName);
    if (!src) return [];
    // Expand filter context through relationships (one hop each direction)
    const expanded = this._expandFilters(tableName, filterContext);
    let rows = src.data;
    expanded.forEach(pred => {
      if (pred.table !== tableName) return; // only apply predicates that target this table
      rows = rows.filter(r => this._match(r, pred));
    });
    return rows;
  },

  _expandFilters(tableName, filterContext) {
    const out = filterContext.slice();
    const seen = new Set();
    let changed = true;
    // Propagate up to a few hops (handles star schemas)
    let guard = 0;
    while (changed && guard++ < 6) {
      changed = false;
      this.relationships.forEach(rel => {
        const canFromTo = rel.crossFilter !== 'single' || rel.cardinality !== 'many-to-one';
        const canToFrom = rel.crossFilter !== 'single' || rel.cardinality === 'many-to-one';

        if (canFromTo && out.some(p => p.table === rel.from.table)) {
          const key = `${rel.id}:${rel.from.table}->${rel.to.table}`;
          if (!seen.has(key)) {
            const vals = this._valuesFor(rel.from.table, rel.from.column, out);
            out.push({ table: rel.to.table, column: rel.to.column, values: vals });
            seen.add(key);
            changed = true;
          }
        }

        if (canToFrom && out.some(p => p.table === rel.to.table)) {
          const key = `${rel.id}:${rel.to.table}->${rel.from.table}`;
          if (!seen.has(key)) {
            const vals = this._valuesFor(rel.to.table, rel.to.column, out);
            out.push({ table: rel.from.table, column: rel.from.column, values: vals });
            seen.add(key);
            changed = true;
          }
        }
      });
    }
    return out;
  },

  _valuesFor(tableName, column, predsOrPred) {
    const src = this.getSourceForTable(tableName);
    if (!src) return [];
    const preds = Array.isArray(predsOrPred) ? predsOrPred : [predsOrPred];
    const matchingRows = src.data.filter(r =>
      preds.every(p => p.table !== tableName || this._match(r, p))
    );
    return [...new Set(matchingRows.map(r => r[column]))];
  },

  _match(row, pred) {
    const v = row[pred.column];
    if (pred.values) {
      return pred.values.map(x => String(x)).includes(String(v));
    }
    const fv = pred.value;
    const sv = String(v ?? ''), sfv = String(fv ?? '');
    const nv = Number(v), nfv = Number(fv);
    const bothNum = !Number.isNaN(nv) && !Number.isNaN(nfv) && sv.trim() !== '' && sfv.trim() !== '';
    switch (pred.op) {
      case '=': case 'equals':     return sv.toLowerCase() === sfv.toLowerCase();
      case '<>': case 'not_equals': return sv.toLowerCase() !== sfv.toLowerCase();
      case '>':  case 'gt':  return bothNum ? nv > nfv : sv > sfv;
      case '<':  case 'lt':  return bothNum ? nv < nfv : sv < sfv;
      case '>=': case 'gte': return bothNum ? nv >= nfv : sv >= sfv;
      case '<=': case 'lte': return bothNum ? nv <= nfv : sv <= sfv;
      case 'contains': return sv.toLowerCase().includes(sfv.toLowerCase());
      default: return true;
    }
  },

  /* ─────────────────────────────────────────────
     MEASURE EXPRESSION ENGINE (DAX-like subset)
     Supported:
       SUM(col) AVG(col) MIN(col) MAX(col)
       COUNT(col) COUNTROWS() DISTINCTCOUNT(col)
       DIVIDE(a,b[,alt])  IF(cond,a,b)  AND(a,b) OR(a,b) NOT(a)
       arithmetic + - * / ^   comparisons = <> < > <= >=
       parentheses, numbers, column refs, measure refs
  ───────────────────────────────────────────── */
  evaluateMeasure(measureName, filterContext = []) {
    const m = this.getMeasure(measureName);
    if (!m) throw new Error('Measure not found: ' + measureName);
    this._evalStack = this._evalStack || new Set();
    if (this._evalStack.has(measureName)) {
      throw new Error('Circular measure reference: ' + measureName);
    }
    this._evalStack.add(measureName);
    try {
      const rows = this._rowsForTable(m.table, filterContext);
      const evalr = new MeasureEvaluator(rows, m.table, filterContext, this);
      return evalr.evaluate(m.expression);
    } finally {
      this._evalStack.delete(measureName);
    }
  },

  /* Group a measure by a category column (for charts) */
  groupMeasureBy(measureName, groupColumn, groupTable, filterContext = []) {
    const m = this.getMeasure(measureName);
    if (!m) return [];
    const src = this.getSourceForTable(groupTable);
    if (!src) return [];
    const groups = {};
    src.data.forEach(row => {
      const key = String(row[groupColumn] ?? '(blank)');
      if (!groups[key]) groups[key] = [];
      groups[key].push(row);
    });
    return Object.entries(groups).map(([label, rowsInGroup]) => {
      // Build a filter context that restricts the measure's base table to this group
      const groupFilter = this._groupFilterFor(m.table, groupTable, groupColumn, label, filterContext);
      const value = this.evaluateMeasure(measureName, groupFilter);
      return { label, value: typeof value === 'number' ? parseFloat(value.toFixed(4)) : value };
    });
  },

  /* Build a filter context that, given a group on groupTable.groupColumn=label,
     restricts the measure's base table (m.table) via relationships. */
  _groupFilterFor(measureTable, groupTable, groupColumn, label, baseContext) {
    const ctx = baseContext.slice();
    ctx.push({ table: groupTable, column: groupColumn, values: [label] });
    return ctx;
  },

  /* â”€â”€ Serialise / restore â”€â”€ */
  serialise() {
    return {
      relationships: this.relationships,
      measures: this.measures,
      hierarchies: this.hierarchies,
    };
  },
  restore(saved) {
    if (!saved) return;
    this.relationships = saved.relationships || [];
    this.measures      = saved.measures || [];
    this.hierarchies   = saved.hierarchies || [];
  },
};

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
   MeasureEvaluator â€” recursive-descent parser + evaluator
   â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
class MeasureEvaluator {
  constructor(rows, baseTable, filterContext, model, vars = null, rowScalarMode = false) {
    this.rows = rows;            // row-set for aggregations
    this.baseTable = baseTable;
    this.filterContext = filterContext;
    this.model = model;
    this.vars = vars ? new Map(vars) : new Map();
    this.rowScalarMode = Boolean(rowScalarMode);
    this.tokens = [];
    this.pos = 0;
  }

  evaluate(expr) {
    this.expression = expr;
    this.tokens = this._scan(expr);
    this.pos = 0;
    const v = this._parseStatement();
    if (this.pos < this.tokens.length) {
      const rest = this.tokens.slice(this.pos).map(t => t.value).join(' ');
      throw new Error('Unexpected trailing input: ' + rest);
    }
    return v;
  }

  /* Support DAX VAR name = expr ... RETURN expr */
  _parseStatement() {
    while (this._peek() && this._peek().type === 'word' && this._peek().value.toUpperCase() === 'VAR') {
      this._next(); // consume VAR
      const nameTok = this._next();
      if (!nameTok || nameTok.type !== 'word') throw new Error('Expected variable name after VAR');
      this._expect('=');
      // Capture tokens until next top-level VAR or RETURN
      const exprTokens = [];
      let depth = 0;
      while (this._peek()) {
        const cur = this._peek();
        if (cur.value === '(') depth++;
        else if (cur.value === ')') depth--;
        if (depth === 0 && cur.type === 'word' && ['VAR', 'RETURN'].includes(cur.value.toUpperCase())) break;
        exprTokens.push(this._next());
      }
      const sub = new MeasureEvaluator(this.rows, this.baseTable, this.filterContext, this.model, this.vars, this.rowScalarMode);
      const val = sub._evalTokenSlice(exprTokens);
      this.vars.set(nameTok.value, val);
    }
    if (this._peek() && this._peek().type === 'word' && this._peek().value.toUpperCase() === 'RETURN') {
      this._next();
    }
    return this._parseExpr();
  }

  _evalTokenSlice(slice) {
    const prevTokens = this.tokens;
    const prevPos = this.pos;
    this.tokens = slice;
    this.pos = 0;
    try {
      const v = this._parseStatement();
      if (this.pos < this.tokens.length) {
        const rest = this.tokens.slice(this.pos).map(t => t.value).join(' ');
        throw new Error('Unexpected trailing input: ' + rest);
      }
      return v;
    } finally {
      this.tokens = prevTokens;
      this.pos = prevPos;
    }
  }

  _readArgSlices() {
    const args = [];
    let current = [];
    let depth = 0;
    while (this._peek()) {
      const tok = this._peek();
      if (tok.value === '(') { depth++; current.push(this._next()); continue; }
      if (tok.value === ')') {
        if (depth === 0) break;
        depth--;
        current.push(this._next());
        continue;
      }
      if (tok.value === ',' && depth === 0) {
        this._next();
        args.push(current);
        current = [];
        continue;
      }
      current.push(this._next());
    }
    if (current.length) args.push(current);
    this._expect(')');
    return args;
  }

  _allTableRows(tableName) {
    const src = this.model && this.model.getSourceForTable ? this.model.getSourceForTable(tableName || this.baseTable) : null;
    return src && Array.isArray(src.data) ? src.data : this.rows;
  }

  _evalSpecialFn(upper, argSlices) {
    if (upper === 'ALL') {
      if (!argSlices.length) return this._allTableRows(this.baseTable);
      const tok = argSlices[0][0];
      if (tok && tok.type === 'word' && this.model.getTable && this.model.getTable(tok.value)) {
        return this._allTableRows(tok.value);
      }
      return this._allTableRows(this.baseTable);
    }

    if (upper === 'FILTER') {
      if (argSlices.length < 2) throw new Error('FILTER requires (table, condition)');
      const srcRows = this._resolveRowsArg(argSlices[0]);
      const condTokens = argSlices[1];
      return srcRows.filter(row => {
        const sub = new MeasureEvaluator([row], this.baseTable, this.filterContext, this.model, this.vars, true);
        return Boolean(sub._evalTokenSlice(condTokens));
      });
    }

    if (upper === 'SUMX' || upper === 'AVERAGEX') {
      if (argSlices.length < 2) throw new Error(`${upper} requires (table, expression)`);
      const srcRows = this._resolveRowsArg(argSlices[0]);
      if (!srcRows.length) return 0;
      const exprTokens = argSlices[1];
      const vals = srcRows.map(row => {
        const sub = new MeasureEvaluator([row], this.baseTable, this.filterContext, this.model, this.vars, true);
        return Number(sub._evalTokenSlice(exprTokens));
      }).filter(n => !Number.isNaN(n));
      if (!vals.length) return 0;
      const total = vals.reduce((a, b) => a + b, 0);
      return upper === 'SUMX' ? total : total / vals.length;
    }

    if (upper === 'RANKX') {
      if (argSlices.length < 2) throw new Error('RANKX requires (table, expression)');
      const srcRows = this._resolveRowsArg(argSlices[0]);
      if (!srcRows.length) return 0;
      const exprTokens = argSlices[1];
      const orderDesc = argSlices[2] ? Boolean(new MeasureEvaluator(this.rows, this.baseTable, this.filterContext, this.model, this.vars)._evalTokenSlice(argSlices[2])) : false;
      const currentVal = Number(new MeasureEvaluator(this.rows, this.baseTable, this.filterContext, this.model, this.vars)._evalTokenSlice(exprTokens));
      const allVals = srcRows.map(r => Number(new MeasureEvaluator([r], this.baseTable, this.filterContext, this.model, this.vars, true)._evalTokenSlice(exprTokens))).filter(n => !Number.isNaN(n));
      allVals.sort((a, b) => orderDesc ? a - b : b - a);
      const idx = allVals.findIndex(v => v <= currentVal && !orderDesc || v >= currentVal && orderDesc);
      return idx >= 0 ? idx + 1 : allVals.length + 1;
    }

    if (upper === 'CALCULATE') {
      if (!argSlices.length) throw new Error('CALCULATE requires an expression');
      let nextCtx = this.filterContext.slice();
      let explicitRows = null;
      for (let i = 1; i < argSlices.length; i++) {
        const fToks = argSlices[i];
        if (!fToks.length) continue;
        // ALL() or ALL(table) or ALL(column)
        if (fToks[0].type === 'word' && fToks[0].value.toUpperCase() === 'ALL') {
          if (fToks.length === 3) {
            nextCtx = [];
          } else if (fToks.length >= 4 && fToks[2].type === 'word') {
            const target = fToks[2].value;
            if (this.model.getTable && this.model.getTable(target)) {
              nextCtx = nextCtx.filter(p => p.table !== target);
            } else {
              nextCtx = nextCtx.filter(p => p.column !== target);
            }
          }
          continue;
        }
        // FILTER(...)
        if (fToks[0].type === 'word' && fToks[0].value.toUpperCase() === 'FILTER') {
          explicitRows = new MeasureEvaluator(this.rows, this.baseTable, nextCtx, this.model, this.vars)._evalTokenSlice(fToks);
          continue;
        }
        // Simple predicate: Col = value / Col > value / etc.
        if (fToks.length >= 3 && fToks[0].type === 'word' && ['=', '<>', '<', '>', '<=', '>='].includes(fToks[1].value)) {
          const col = fToks[0].value;
          const op = fToks[1].value;
          const val = new MeasureEvaluator(this.rows, this.baseTable, nextCtx, this.model, this.vars)._evalTokenSlice(fToks.slice(2));
          nextCtx = nextCtx.filter(p => !(p.table === this.baseTable && p.column === col));
          nextCtx.push({ table: this.baseTable, column: col, op, value: val });
        }
      }
      const rowsToUse = Array.isArray(explicitRows)
        ? explicitRows
        : this.model._rowsForTable(this.baseTable, nextCtx);
      const sub = new MeasureEvaluator(rowsToUse, this.baseTable, nextCtx, this.model, this.vars, false);
      return sub._evalTokenSlice(argSlices[0]);
    }
    throw new Error('Unknown special function: ' + upper);
  }

  _resolveRowsArg(slice) {
    if (!slice || !slice.length) return this.rows;
    if (slice.length === 1 && slice[0].type === 'word') {
      const tbl = this.model.getTable && this.model.getTable(slice[0].value);
      if (tbl) return this.model._rowsForTable(slice[0].value, this.filterContext);
    }
    const evaluated = new MeasureEvaluator(this.rows, this.baseTable, this.filterContext, this.model, this.vars)._evalTokenSlice(slice);
    return Array.isArray(evaluated) ? evaluated : this.rows;
  }

  /**
   * Tokenise a DAX-like expression.
   *
   * String literals (single or double quoted) must be matched BEFORE bare
   * identifiers, otherwise the quote character is silently dropped by the
   * scanner and the enclosed text is read as a column reference — which made
   * e.g. IF(SUM(Revenue)>1000000,"big","small") evaluate to an array of zeros.
   */
  _scan(s) {
    const toks = [];
    // The string alternative deliberately also matches an UNTERMINATED run
    // (the closing quote is optional) so that a malformed literal is reported
    // as an error instead of being silently rescanned as a column reference.
    const re = /\s*("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[A-Za-z_][A-Za-z0-9_]*|<=|>=|<>|[-+*/^()=<>.,&]|\d+\.?\d*)\s*/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const t = m[1];
      if (t[0] === '"' || t[0] === "'") {
        const quote = t[0];
        const body = t.slice(1, t[t.length - 1] === quote ? -1 : undefined);
        if (body.length && body[body.length - 1] === '\\') {
          throw new Error('Unterminated string literal (trailing escape): ' + t);
        }
        if (t[t.length - 1] !== quote || t.length < 2) {
          throw new Error('Unterminated string literal: ' + t);
        }
        // strip the surrounding quotes and resolve backslash escapes
        toks.push({ type: 'str', value: body.replace(/\\(["'\\])/g, '$1') });
      } else if (/^[A-Za-z_]/.test(t)) {
        toks.push({ type: 'word', value: t });
      } else if (/^\d/.test(t)) {
        toks.push({ type: 'num', value: parseFloat(t) });
      } else {
        toks.push({ type: 'op', value: t });
      }
    }
    return toks;
  }

  _peek() { return this.tokens[this.pos]; }
  _next() { return this.tokens[this.pos++]; }
  _expect(v) {
    const t = this._next();
    if (!t || t.value !== v) throw new Error('Expected "' + v + '"');
  }

  /* expression := comparison */
  _parseExpr() { return this._parseCompare(); }

  _parseCompare() {
    let left = this._parseConcat();
    while (this._peek() && ['=', '<>', '<', '>', '<=', '>='].includes(this._peek().value)) {
      const op = this._next().value;
      const right = this._parseConcat();
      left = this._applyCompare(op, left, right);
    }
    return left;
  }

  /**
   * String concatenation via `&`, e.g. Region & " / " & Product.
   * Sits between comparison and addition, mirroring DAX precedence.
   *
   * A column reference yields an array, so concatenation is element-wise when
   * either operand is an array (broadcasting a scalar across it). Two scalars
   * produce a single string.
   */
  _parseConcat() {
    let left = this._parseAdd();
    while (this._peek() && this._peek().value === '&') {
      this._next();
      const right = this._parseAdd();
      const asText = v => (v === null || v === undefined) ? '' : String(v);
      // Snapshot both operands before building the result, otherwise the
      // callback below would observe `left` while it is being reassigned.
      const lhs = left, rhs = right;
      const l = Array.isArray(lhs) ? lhs : null;
      const r = Array.isArray(rhs) ? rhs : null;
      if (l || r) {
        const n = Math.max(l ? l.length : 0, r ? r.length : 0);
        left = Array.from({ length: n }, (_, i) =>
          asText(l ? l[i] : lhs) + asText(r ? r[i] : rhs));
      } else {
        left = asText(lhs) + asText(rhs);
      }
    }
    return left;
  }

  _parseAdd() {
    let left = this._parseMul();
    while (this._peek() && ['+', '-'].includes(this._peek().value)) {
      const op = this._next().value;
      const right = this._parseMul();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  _parseMul() {
    let left = this._parsePow();
    while (this._peek() && ['*', '/'].includes(this._peek().value)) {
      const op = this._next().value;
      const right = this._parsePow();
      left = op === '*' ? left * right : (right === 0 ? 0 : left / right);
    }
    return left;
  }

  _parsePow() {
    let left = this._parseUnary();
    while (this._peek() && this._peek().value === '^') {
      this._next();
      const right = this._parseUnary();
      left = Math.pow(left, right);
    }
    return left;
  }

  _parseUnary() {
    if (this._peek() && this._peek().value === '-') { this._next(); return -this._parseUnary(); }
    if (this._peek() && this._peek().value === '+') { this._next(); return this._parseUnary(); }
    return this._parsePrimary();
  }

  _parsePrimary() {
    const t = this._peek();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.type === 'num') { this._next(); return t.value; }
    if (t.type === 'str') { this._next(); return t.value; }
    if (t.value === '(') {
      this._next();
      const v = this._parseExpr();
      this._expect(')');
      return v;
    }
    if (t.type === 'word') {
      this._next();
      // function call?
      if (this._peek() && this._peek().value === '(') {
        this._next();
        const upper = t.value.toUpperCase();
        if (['CALCULATE', 'FILTER', 'ALL', 'SUMX', 'AVERAGEX', 'RANKX'].includes(upper)) {
          const argSlices = this._readArgSlices();
          return this._evalSpecialFn(upper, argSlices);
        }
        const args = [];
        const isTimeFn = ['YTD', 'QTD', 'MTD', 'YOY', 'MOM', 'MOVINGAVG'].includes(upper);
        if (!(this._peek() && this._peek().value === ')')) {
          if (isTimeFn && this._peek() && this._peek().type === 'word' &&
              (!this.tokens[this.pos + 1] || [',', ')'].includes(this.tokens[this.pos + 1].value))) {
            args.push(this._next().value);
          } else {
            args.push(this._parseExpr());
          }
          while (this._peek() && this._peek().value === ',') { this._next(); args.push(this._parseExpr()); }
        }
        this._expect(')');
        return this._callFn(t.value, args);
      }
      // VAR binding reference
      if (this.vars && this.vars.has(t.value)) return this.vars.get(t.value);
      // measure reference
      const meas = this.model.getMeasure(t.value);
      if (meas) return this.model.evaluateMeasure(t.value, this.filterContext);
      // column reference -> scalar in row iterator mode, else array of values
      const colVals = this._columnValues(t.value);
      return this.rowScalarMode ? colVals[0] : colVals;
    }
    throw new Error('Unexpected token: ' + t.value);
  }

  /**
   * Materialise a column reference as an array of values.
   *
   * Numbers are coerced for arithmetic; genuine text is preserved as a string
   * so that DISTINCTCOUNT and `&` concatenation work on categorical columns.
   * Blanks/nulls become 0 so they never pollute numeric aggregates.
   */
  _columnValues(col) {
    return this.rows.map(r => {
      const v = r[col];
      if (typeof v === 'number') return v;
      if (v === null || v === undefined || v === '') return 0;
      if (typeof v === 'boolean') return v ? 1 : 0;
      const n = Number(v);
      // Preserve real text (e.g. 'Laptop'); only fall back to 0 when the
      // value is non-numeric junk that cannot be stringified meaningfully.
      return Number.isNaN(n) ? String(v) : n;
    });
  }

  _callFn(name, args) {
    const upper = name.toUpperCase();
    // Numeric aggregation input: flatten column arrays, keep only real numbers.
    const nums = args.map(a => Array.isArray(a) ? a : [a]).flat()
      .map(v => (typeof v === 'boolean') ? (v ? 1 : 0) : v)
      .filter(v => typeof v === 'number' && !isNaN(v));
    switch (upper) {
      case 'SUM':            return nums.reduce((a, b) => a + b, 0);
      case 'AVG': case 'AVERAGE': return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
      case 'MIN':            return nums.length ? Math.min(...nums) : 0;
      case 'MAX':            return nums.length ? Math.max(...nums) : 0;
      case 'COUNT': {
        if (args[0] == null) return 0;
        const vals = Array.isArray(args[0]) ? args[0] : [args[0]];
        return vals.filter(v => v !== null && v !== undefined && v !== '').length;
      }
      case 'COUNTROWS':      return this.rows.length;
      case 'DISTINCTCOUNT': {
        const arg = args[0];
        if (arg == null) return 0;
        const vals = Array.isArray(arg) ? arg : [arg];
        const set = new Set(vals.filter(v => v !== null && v !== undefined && v !== '').map(v => String(v)));
        return set.size;
      }
      case 'DIVIDE': {
        const denom = args[1];
        if (denom === 0 || denom == null) return args[2] !== undefined ? args[2] : 0;
        return args[0] / denom;
      }
      case 'IF':   return args[0] ? args[1] : (args[2] !== undefined ? args[2] : 0);
      case 'AND':  return (args[0] && args[1]) ? 1 : 0;
      case 'OR':   return (args[0] || args[1]) ? 1 : 0;
      case 'NOT':  return args[0] ? 0 : 1;
      case 'YTD':  return this._timeAgg('YTD', args);
      case 'QTD':  return this._timeAgg('QTD', args);
      case 'MTD':  return this._timeAgg('MTD', args);
      case 'YOY':  return this._timeAgg('YoY', args);
      case 'MOM':  return this._timeAgg('MoM', args);
      case 'MOVINGAVG': {
        const w = args[1] !== undefined ? Number(args[1]) : 3;
        return this._timeAgg('MOVINGAVG', [args[0], w]);
      }
      default: throw new Error('Unknown function: ' + name);
    }
  }

  _timeAgg(kind, args) {
    const TI = typeof TimeIntel !== 'undefined' ? TimeIntel : globalThis.TimeIntel;
    if (!TI) return 0;
    const measureName = args[0];
    if (typeof measureName !== 'string') return 0;
    const dateTable = Object.keys(this.model.tables).find(t => t.toLowerCase().startsWith('dimdate'));
    if (!dateTable) return 0;
    const dateCol = 'Date';
    const refDate = this._refDate(dateTable, dateCol);
    const baseCtx = this.filterContext;
    const win = args[1] !== undefined ? Number(args[1]) : 3;
    switch (kind) {
      case 'YTD':  return TI.YTD(measureName, dateTable, dateCol, refDate, baseCtx);
      case 'QTD':  return TI.QTD(measureName, dateTable, dateCol, refDate, baseCtx);
      case 'MTD':  return TI.MTD(measureName, dateTable, dateCol, refDate, baseCtx);
      case 'YoY':  return TI.YoY(measureName, dateTable, dateCol, refDate, baseCtx);
      case 'MoM':  return TI.MoM(measureName, dateTable, dateCol, refDate, baseCtx);
      case 'MOVINGAVG': return TI.movingAverage(measureName, dateTable, dateCol, win, refDate, baseCtx);
      default: return 0;
    }
  }

  _refDate(dateTable, dateCol) {
    const src = this.model.getSourceForTable(dateTable);
    if (!src || !src.data.length) return new Date().toISOString().slice(0, 10);
    let max = src.data[0][dateCol];
    src.data.forEach(r => { if (r[dateCol] > max) max = r[dateCol]; });
    return String(max).slice(0, 10);
  }

  _applyCompare(op, a, b) {
    switch (op) {
      case '=':  return a === b;
      case '<>': return a !== b;
      case '<':  return a < b;
      case '>':  return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
      default: return 0;
    }
  }
}

if (typeof module !== 'undefined') module.exports = { ModelManager, MeasureEvaluator };
