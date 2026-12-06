/* ==============================================
   DataStudio — Transform Engine (transforms.js)
   MODEL-3: Power Query-like transforms
   Steps is an array of { op, ...params }. Each op
   returns a new array of row objects (never mutates input).
   ============================================== */
'use strict';

const TransformEngine = {
  /* Apply an ordered list of transform steps to base data. */
  apply(steps, baseData) {
    let data = baseData.map(r => ({ ...r }));
    (steps || []).forEach(step => {
      data = this._run(step, data);
    });
    return data;
  },

  /* Preview first `limit` rows after applying steps. */
  preview(steps, baseData, limit = 50) {
    return this.apply(steps, baseData).slice(0, limit);
  },

  _run(step, data) {
    switch (step.op) {
      case 'merge':      return this._merge(step, data);
      case 'append':     return this._append(step, data);
      case 'pivot':      return this._pivot(step, data);
      case 'unpivot':    return this._unpivot(step, data);
      case 'splitColumn':return this._split(step, data);
      case 'fill':       return this._fill(step, data);
      case 'replace':    return this._replace(step, data);
      case 'dedupe':     return this._dedupe(step, data);
      case 'customColumn':return this._custom(step, data);
      default: throw new Error('Unknown transform op: ' + step.op);
    }
  },

  /* merge: join two sources by key (uses DataManager for the right source). */
  _merge(step, left) {
    const right = DataManager.getSource(step.rightSource);
    if (!right) throw new Error('Right source not found: ' + step.rightSource);
    const rData = right.data;
    const lk = step.leftKey, rk = step.rightKey || step.leftKey;
    const join = step.join || 'left';
    const rMap = new Map();
    rData.forEach(r => {
      const k = String(r[rk]);
      if (!rMap.has(k)) rMap.set(k, []);
      rMap.get(k).push(r);
    });
    const matchedRightKeys = new Set();
    const out = [];
    left.forEach(l => {
      const key = String(l[lk]);
      const matches = rMap.get(key);
      if (matches && matches.length) {
        matchedRightKeys.add(key);
        matches.forEach(r => out.push({ ...l, ...r }));
      } else if (join === 'left' || join === 'outer') {
        out.push({ ...l });
      }
    });
    if (join === 'right' || join === 'outer') {
      rData.forEach(r => {
        const key = String(r[rk]);
        if (!matchedRightKeys.has(key)) out.push({ ...r });
      });
    }
    return out;
  },

  /* append: union rows of two sources, aligning by column name. */
  _append(step, left) {
    const right = DataManager.getSource(step.rightSource);
    if (!right) throw new Error('Right source not found: ' + step.rightSource);
    return left.concat(right.data.map(r => ({ ...r })));
  },

  /* pivot: index rows x columns(values), aggregated. */
  _pivot(step, data) {
    const { index, columns, values, agg = 'sum' } = step;
    const groups = {};
    data.forEach(r => {
      const i = String(r[index] ?? '(blank)');
      const c = String(r[columns] ?? '(blank)');
      const key = i + '||' + c;
      if (!groups[key]) groups[key] = { [index]: r[index], [columns]: r[columns], _vals: [] };
      const n = Number(r[values]);
      if (!isNaN(n)) groups[key]._vals.push(n);
    });
    return Object.values(groups).map(g => {
      const arr = g._vals;
      let v = 0;
      if (arr.length) {
        switch (agg) {
          case 'avg': v = arr.reduce((a,b)=>a+b,0)/arr.length; break;
          case 'count': v = arr.length; break;
          case 'min': v = Math.min(...arr); break;
          case 'max': v = Math.max(...arr); break;
          default: v = arr.reduce((a,b)=>a+b,0);
        }
      }
      const out = {}; out[index] = g[index]; out[columns] = g[columns];
      out[values + '_' + agg] = parseFloat(v.toFixed(4));
      return out;
    });
  },

  /* unpivot: idCols kept, valueCols melted into Attribute/Value. */
  _unpivot(step, data) {
    const idCols = step.idCols || [];
    const valueCols = step.valueCols || [];
    const out = [];
    data.forEach(r => {
      valueCols.forEach(c => {
        const row = {};
        idCols.forEach(k => { row[k] = r[k]; });
        row.Attribute = c;
        row.Value = r[c];
        out.push(row);
      });
    });
    return out;
  },

  /* splitColumn: split one column into N by delimiter. */
  _split(step, data) {
    const { column, delimiter = ',', into = [] } = step;
    return data.map(r => {
      const parts = String(r[column] ?? '').split(delimiter);
      const out = { ...r };
      into.forEach((name, i) => { out[name] = parts[i] !== undefined ? parts[i] : ''; });
      return out;
    });
  },

  /* fill: fill nulls in a column up or down with last/next non-null. */
  _fill(step, data) {
    const { column, direction = 'down', value } = step;
    const out = data.map(r => ({ ...r }));
    if (direction === 'down') {
      let last = value;
      out.forEach(r => {
        if (r[column] === null || r[column] === undefined || r[column] === '') r[column] = last;
        else last = r[column];
      });
    } else {
      let last = value;
      for (let i = out.length - 1; i >= 0; i--) {
        if (out[i][column] === null || out[i][column] === undefined || out[i][column] === '') out[i][column] = last;
        else last = out[i][column];
      }
    }
    return out;
  },

  /* replace: find/replace within a column. */
  _replace(step, data) {
    const { column, find, replace = '', match = 'exact' } = step;
    return data.map(r => {
      const v = r[column];
      let out = { ...r };
      if (v === null || v === undefined) return out;
      const s = String(v);
      if (match === 'contains') out[column] = s.split(String(find)).join(String(replace));
      else out[column] = (s === String(find)) ? replace : v;
      return out;
    });
  },

  /* dedupe: remove duplicate rows on given columns (or all if empty). */
  _dedupe(step, data) {
    const cols = step.columns || [];
    const seen = new Set();
    const out = [];
    data.forEach(r => {
      const key = cols.length ? cols.map(c => String(r[c])).join('||') : JSON.stringify(r);
      if (!seen.has(key)) { seen.add(key); out.push(r); }
    });
    return out;
  },

  /* customColumn: add a column via a small safe arithmetic expression over fields. */
  _custom(step, data) {
    const { name, expression } = step;
    if (!name || !expression) throw new Error('customColumn needs name and expression');
    const evalr = new TransformExpr();
    return data.map(r => {
      const out = { ...r };
      try { out[name] = evalr.evaluate(expression, r); }
      catch (e) { out[name] = null; }
      return out;
    });
  },
};

/* Tiny arithmetic evaluator for customColumn (field refs + numbers + + - * / ^ and Math). */
class TransformExpr {
  constructor() { this.pos = 0; }
  evaluate(expr, row) {
    this.expr = expr; this.row = row; this.tokens = this._scan(expr); this.pos = 0;
    const v = this._expr();
    return (typeof v === 'number' && isFinite(v)) ? v : 0;
  }
  _scan(s) {
    const toks = []; const re = /\s*([A-Za-z_][A-Za-z0-9_]*|[-+*/^().,]|\d+\.?\d*)\s*/g;
    let m;
    while ((m = re.exec(s)) !== null) {
      const t = m[1];
      if (/^[A-Za-z_]/.test(t)) toks.push({ type:'word', value:t });
      else if (/^\d/.test(t)) toks.push({ type:'num', value:parseFloat(t) });
      else toks.push({ type:'op', value:t });
    }
    return toks;
  }
  _peek() { return this.tokens[this.pos]; }
  _next() { return this.tokens[this.pos++]; }
  _expr() { return this._add(); }
  _add() {
    let l = this._mul();
    while (this._peek() && ['+','-'].includes(this._peek().value)) {
      const o = this._next().value; const r = this._mul();
      l = o === '+' ? l + r : l - r;
    }
    return l;
  }
  _mul() {
    let l = this._pow();
    while (this._peek() && ['*','/'].includes(this._peek().value)) {
      const o = this._next().value; const r = this._pow();
      l = o === '*' ? l * r : (r === 0 ? 0 : l / r);
    }
    return l;
  }
  _pow() {
    let l = this._unary();
    while (this._peek() && this._peek().value === '^') { this._next(); l = Math.pow(l, this._unary()); }
    return l;
  }
  _unary() {
    if (this._peek() && this._peek().value === '-') { this._next(); return -this._unary(); }
    if (this._peek() && this._peek().value === '+') { this._next(); return this._unary(); }
    return this._primary();
  }
  _primary() {
    const t = this._peek();
    if (!t) throw new Error('Unexpected end');
    if (t.type === 'num') { this._next(); return t.value; }
    if (t.value === '(') { this._next(); const v = this._expr(); this._next(); return v; }
    if (t.type === 'word') {
      this._next();
      if (this._peek() && this._peek().value === '(') {
        this._next();
        const args = [];
        if (!(this._peek() && this._peek().value === ')')) {
          args.push(this._expr());
          while (this._peek() && this._peek().value === ',') { this._next(); args.push(this._expr()); }
        }
        this._next();
        const fn = String(t.value).toUpperCase();
        const nums = args.map(a => Number(a) || 0);
        if (fn === 'ABS') return Math.abs(nums[0]);
        if (fn === 'ROUND') return Math.round(nums[0]);
        if (fn === 'MIN') return Math.min(...nums);
        if (fn === 'MAX') return Math.max(...nums);
        if (fn === 'SQRT') return Math.sqrt(nums[0]);
        if (fn === 'POWER') return Math.pow(nums[0], nums[1]);
        throw new Error('Unknown function: ' + t.value);
      }
      const v = this.row[t.value];
      return (typeof v === 'number') ? v : (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);
    }
    throw new Error('Unexpected token: ' + t.value);
  }
}

if (typeof module !== 'undefined') module.exports = TransformEngine;
