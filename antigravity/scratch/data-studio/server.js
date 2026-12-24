const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

// PORT can be overridden with the PORT env var (e.g. PORT=8080 node server.js).
// HOST stays on loopback unless explicitly overridden, per the SEC-1 hardening.
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DIR = __dirname;
const LOG_DIR = path.join(DIR, 'log');
const DATA_DIR = process.env.DATASTUDIO_DATA_DIR || path.join(DIR, 'data');
const ALLOWED_ORIGIN = `http://${HOST}:${PORT}`;
const PUBLISHED_REPORTS = new Map();
const ROOM_CLIENTS = new Map();
const REFRESH_JOBS = new Map();
const POLICY_RULES = new Map();
const DATASETS = new Map();
const SUBSCRIPTIONS = new Map();
const USAGE_METRICS = {
  publishes: 0,
  reportViews: 0,
  datasetQueries: 0,
  dbQueries: 0,
  oauthExchanges: 0,
  refreshRuns: 0,
  dashboardViews: 0,
  exports: 0,
  nlQueries: 0,
  topReports: {},
  lastUpdatedAt: null
};

// Directories/files that must never be reachable over HTTP even though they sit
// inside the served root: dotfile state (e.g. .freebuff/desktop-v2.db holds the
// session database), persistent data stores, and the request logs themselves.
const DENY_SEGMENTS = new Set(['log', 'data', '.freebuff', '.kilo', '.git', 'node_modules']);
const DENY_FILES = new Set(['.env', '.gitignore']);
// Server logs and the session DB are served straight off disk.
const MAX_BODY_BYTES = 256 * 1024;
const MAX_DATASET_BODY_BYTES = 2 * 1024 * 1024;
const WORKSPACE_STORE_PATH = path.join(DATA_DIR, 'workspaces.json');
const PUBLISHED_REPORTS_STORE_PATH = path.join(DATA_DIR, 'published-reports.json');
const POLICY_STORE_PATH = path.join(DATA_DIR, 'policy-rules.json');
const REFRESH_JOBS_STORE_PATH = path.join(DATA_DIR, 'refresh-jobs.json');
const DATASETS_STORE_PATH = path.join(DATA_DIR, 'datasets.json');
const SUBSCRIPTIONS_STORE_PATH = path.join(DATA_DIR, 'subscriptions.json');
const USAGE_STORE_PATH = path.join(DATA_DIR, 'usage-metrics.json');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
const DATA_SQLITE_PATH = path.join(DATA_DIR, 'datastudio-engine.sqlite');
const WORKSPACES = new Map();
const EPHEMERAL_REPORT_SECRET = crypto.randomBytes(32).toString('hex');
const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const GOOGLE_JWKS_CACHE = { keys: null, fetchedAt: 0 };

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
};
const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdn.sheetjs.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://accounts.google.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' ws: wss: https:",
  "frame-src 'self' https://accounts.google.com",
  "worker-src 'self' blob:",
].join('; ');

// ── Logging & persistence dirs ──
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function ts(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function dayStamp(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
}

// Append a line to the daily log file (async, non-blocking).
// CR/LF are stripped from every client-controlled fragment so a caller cannot
// inject a forged "[AUTH] ..." line by embedding a newline in a payload.
function sanitiseField(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').slice(0, 500);
}

function normaliseLogPayload(input = {}) {
  const payload = input && typeof input === 'object' ? input : {};
  const level = String(payload.level || 'INFO').slice(0, 16).replace(/[^A-Z0-9_-]/gi, '');
  const message = sanitiseField(payload.message || payload.msg || '(no message)')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted]')
    .slice(0, 500);

  const rawMeta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {};
  const meta = {};
  for (const [key, value] of Object.entries(rawMeta)) {
    const nextKey = String(key || 'meta');
    const lowered = nextKey.toLowerCase();
    const keyLooksSensitive = /email|token|secret|password|credential|cookie|authorization|api[_-]?key|bearer/i.test(lowered);
    if (keyLooksSensitive) {
      meta[nextKey] = '[redacted]';
      continue;
    }
    if (value == null) {
      meta[nextKey] = null;
      continue;
    }
    if (typeof value === 'string') {
      meta[nextKey] = sanitiseField(value)
        .replace(/<[^>]*>/g, ' ')
        .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted]')
        .slice(0, 500);
      continue;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      meta[nextKey] = value;
      continue;
    }
    if (typeof value === 'object') {
      meta[nextKey] = normaliseLogPayload({ meta: value }).meta;
      continue;
    }
    meta[nextKey] = String(value).slice(0, 500);
  }

  return { level: level || 'INFO', message: message || '(no message)', meta };
}

function writeLog(level, message, meta) {
  const file = path.join(LOG_DIR, `app-${dayStamp()}.log`);
  const safe = normaliseLogPayload({ level, message, meta });
  const metaStr = Object.keys(safe.meta).length ? ' ' + JSON.stringify(safe.meta) : '';
  const line = `[${ts()}] [${safe.level}] ${safe.message}${metaStr}\n`;
  fs.appendFile(file, line, err => { if (err) console.error('Log write failed:', err); });
}

function normalizeRole(role) {
  const value = String(role || 'viewer').toLowerCase();
  return value === 'owner' || value === 'editor' || value === 'viewer' ? value : 'viewer';
}

function normalizeSensitivityLabel(value) {
  const allowed = new Set(['public', 'internal', 'confidential', 'restricted']);
  const normalized = String(value || 'internal').trim().toLowerCase();
  return allowed.has(normalized) ? normalized : 'internal';
}

function createPolicyRule(spec = {}) {
  const rule = {
    id: String(spec.id || `policy_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`),
    name: String(spec.name || 'Policy Rule'),
    role: normalizeUserRole(spec.role || spec.targetRole || 'viewer'),
    source: spec.source ? String(spec.source) : '*',
    field: String(spec.field || 'tenant'),
    operator: String(spec.operator || 'equals'),
    value: spec.value ?? null,
    tenant: spec.tenant ? String(spec.tenant) : '*',
    enabled: spec.enabled !== false,
    createdAt: new Date().toISOString()
  };
  POLICY_RULES.set(rule.id, rule);
  savePolicyStore();
  return rule;
}

function requireTenantAccess(context = {}) {
  const { user, tenant } = context || {};
  if (!tenant) return true;
  if (!user) return false;
  const tenantName = String(tenant).trim();
  const role = normalizeUserRole(user.role);
  if (role === 'owner') return true;
  const userTenant = user.tenant ? String(user.tenant).trim() : '';
  return userTenant ? userTenant.toLowerCase() === tenantName.toLowerCase() : false;
}

function applyServerRLS(rows, context = {}) {
  if (!Array.isArray(rows)) return [];
  const { user, sourceId, rules } = context || {};
  const effectiveRole = normalizeUserRole(user && user.role);
  const rawRules = Array.isArray(rules) && rules.length ? rules : Array.from(POLICY_RULES.values());
  const policyRules = rawRules.filter(rule => {
    if (!rule || !rule.enabled) return false;
    if (rule.role && rule.role !== '*' && rule.role !== effectiveRole) return false;
    if (rule.source && rule.source !== '*' && sourceId && String(rule.source) !== String(sourceId)) return false;
    return true;
  });
  if (!policyRules.length) return rows;

  return rows.filter(row => policyRules.every(rule => {
    if (!rule || !rule.enabled) return true;
    if (rule.tenant && rule.tenant !== '*' && !requireTenantAccess({ user, tenant: rule.tenant })) return false;
    if (row == null || row[rule.field] === undefined) return false;
    const actual = row[rule.field];
    const target = rule.value;
    const numActual = Number(actual);
    const numTarget = Number(target);

    switch (String(rule.operator || 'equals').toLowerCase()) {
      case 'equals':
      case 'equal':
        return String(actual).toLowerCase() === String(target).toLowerCase();
      case 'not_equals':
      case 'notequals':
        return String(actual).toLowerCase() !== String(target).toLowerCase();
      case 'contains':
        return String(actual).toLowerCase().includes(String(target).toLowerCase());
      case 'gt':
        return !isNaN(numActual) && !isNaN(numTarget) ? numActual > numTarget : false;
      case 'gte':
        return !isNaN(numActual) && !isNaN(numTarget) ? numActual >= numTarget : false;
      case 'lt':
        return !isNaN(numActual) && !isNaN(numTarget) ? numActual < numTarget : false;
      case 'lte':
        return !isNaN(numActual) && !isNaN(numTarget) ? numActual <= numTarget : false;
      default:
        return true;
    }
  }));
}

function normalizeRefreshInterval(value, fallback = 5 * 60 * 1000) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return fallback;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const match = trimmed.match(/^(\d+)(ms|s|m|h|d)$/);
  if (!match) return fallback;
  const scalar = Number(match[1]);
  const scale = { ms: 1, s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };
  return scalar * (scale[match[2]] || 60000);
}

function createRefreshJob(spec = {}) {
  const sourceId = String(spec.sourceId || spec.source || 'unknown_source');
  const jobId = String(spec.id || `refresh_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);
  const job = {
    id: jobId,
    sourceId,
    enabled: Boolean(spec.enabled !== false),
    intervalMs: normalizeRefreshInterval(spec.intervalMs ?? spec.interval ?? spec.cadence ?? '5m'),
    incremental: Boolean(spec.incremental),
    cursor: spec.cursor ?? null,
    nextRunAt: spec.nextRunAt || null,
    lastRunAt: spec.lastRunAt || null,
    metadata: spec.metadata || {},
    onRun: typeof spec.onRun === 'function' ? spec.onRun : null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  REFRESH_JOBS.set(jobId, job);
  saveRefreshJobsStore();
  return job;
}

function scheduleRefreshJob(jobOrId, spec = {}) {
  const id = typeof jobOrId === 'string' ? jobOrId : (jobOrId && jobOrId.id) || spec.id;
  const existing = id ? REFRESH_JOBS.get(id) : null;
  const base = existing || createRefreshJob({ id, ...spec });
  const job = {
    ...base,
    sourceId: String(spec.sourceId || spec.source || base.sourceId || 'unknown_source'),
    enabled: spec.enabled !== undefined ? Boolean(spec.enabled) : base.enabled,
    intervalMs: normalizeRefreshInterval(spec.intervalMs ?? spec.interval ?? spec.cadence ?? base.intervalMs ?? '5m'),
    incremental: spec.incremental !== undefined ? Boolean(spec.incremental) : base.incremental,
    cursor: spec.cursor !== undefined ? spec.cursor : base.cursor,
    metadata: { ...(base.metadata || {}), ...(spec.metadata || {}) },
    onRun: typeof spec.onRun === 'function' ? spec.onRun : base.onRun || null,
    updatedAt: new Date().toISOString()
  };
  job.nextRunAt = typeof spec.nextRunAt === 'number' ? spec.nextRunAt : Date.now() + job.intervalMs;
  REFRESH_JOBS.set(job.id, job);
  saveRefreshJobsStore();
  return job;
}

function runRefreshJob(jobId, options = {}) {
  const job = typeof jobId === 'string' ? REFRESH_JOBS.get(jobId) : (jobId && jobId.id ? REFRESH_JOBS.get(jobId.id) : null);
  if (!job || !job.enabled) return null;

  const payload = Array.isArray(options.rows) ? options.rows : [];
  const cursorKey = options.key || job.metadata?.key || 'updatedAt';
  const cursorValue = options.cursor ?? job.cursor ?? null;
  const filteredRows = applyIncrementalRefresh(payload, {
    key: cursorKey,
    cursor: cursorValue,
    mode: options.mode || (job.incremental ? 'append' : 'full')
  });

  let newCursor = cursorValue;
  if (filteredRows.length > 0) {
    const rowValues = filteredRows
      .map(row => row && row[cursorKey])
      .filter(value => value !== undefined && value !== null && value !== '')
      .map(value => String(value));
    if (rowValues.length > 0) {
      newCursor = rowValues.reduce((latest, current) => {
        const latestMs = Date.parse(String(latest));
        const currentMs = Date.parse(String(current));
        if (!Number.isNaN(latestMs) && !Number.isNaN(currentMs)) return currentMs > latestMs ? current : latest;
        return String(current) > String(latest) ? current : latest;
      }, rowValues[0]);
    }
  }

  job.cursor = newCursor;
  job.lastRunAt = new Date().toISOString();
  job.nextRunAt = Date.now() + job.intervalMs;
  job.updatedAt = new Date().toISOString();
  REFRESH_JOBS.set(job.id, job);
  saveRefreshJobsStore();

  const result = { jobId: job.id, rows: filteredRows, cursor: newCursor, count: filteredRows.length, startedAt: job.lastRunAt };
  if (typeof job.onRun === 'function') {
    try {
      const callbackResult = job.onRun(result, job);
      if (callbackResult !== undefined) result.callbackValue = callbackResult;
    } catch (error) {
      result.error = String(error && error.message ? error.message : error);
    }
  }
  return result;
}

function tickRefreshJobs(now = Date.now()) {
  const due = [];
  for (const job of REFRESH_JOBS.values()) {
    if (!job || !job.enabled) continue;
    if (job.nextRunAt === null || job.nextRunAt === undefined || now < Number(job.nextRunAt)) continue;
    due.push(job.id);
  }

  return due.map(jobId => runRefreshJob(jobId, { rows: [], mode: 'append' })).filter(Boolean);
}

function startRefreshScheduler(intervalMs = 5000) {
  if (global.__DATASTUDIO_REFRESH_TIMER__) return global.__DATASTUDIO_REFRESH_TIMER__;
  global.__DATASTUDIO_REFRESH_TIMER__ = setInterval(() => {
    const due = [];
    const now = Date.now();
    for (const job of REFRESH_JOBS.values()) {
      if (!job || !job.enabled) continue;
      if (job.nextRunAt === null || job.nextRunAt === undefined || now < Number(job.nextRunAt)) continue;
      due.push(job.id);
    }
    due.forEach(jobId => { executeRefreshJob(jobId).catch(() => {}); });
  }, Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : 5000);
  if (typeof global.__DATASTUDIO_REFRESH_TIMER__.unref === 'function') {
    global.__DATASTUDIO_REFRESH_TIMER__.unref();
  }
  return global.__DATASTUDIO_REFRESH_TIMER__;
}

function applyIncrementalRefresh(rows, options = {}) {
  if (!Array.isArray(rows)) return [];
  const key = options.key || 'updatedAt' || 'timestamp';
  const cursor = options.cursor ?? options.lastCursor ?? null;
  if (!cursor || !key || options.mode === 'full') return rows;

  return rows.filter(row => {
    const value = row && row[key];
    if (value === null || value === undefined || value === '') return true;

    const rowValue = String(value);
    const cursorValue = String(cursor);
    const rowMs = Date.parse(rowValue);
    const cursorMs = Date.parse(cursorValue);

    if (!Number.isNaN(rowMs) && !Number.isNaN(cursorMs)) return rowMs > cursorMs;
    return rowValue > cursorValue;
  });
}

function readAuditTrail(limit = 20) {
  try {
    const files = fs.readdirSync(LOG_DIR)
      .filter(name => name.endsWith('.log'))
      .sort((a, b) => b.localeCompare(a));

    const entries = [];
    for (const file of files) {
      const full = path.join(LOG_DIR, file);
      const text = fs.readFileSync(full, 'utf8');
      const lines = text.split(/\r?\n/).filter(Boolean);
      for (const line of lines.slice(-limit)) {
        const match = line.match(/^\[([^\]]+)\] \[([^\]]+)\] (.*)$/);
        if (!match) continue;
        const [, timestamp, level, rawMessage] = match;
        let meta = null;
        const metaStart = rawMessage.indexOf('{');
        if (metaStart !== -1) {
          const tail = rawMessage.slice(metaStart).trim();
          try { meta = JSON.parse(tail); } catch (e) { meta = tail; }
        }
        const message = metaStart !== -1 ? rawMessage.slice(0, metaStart).trim() : rawMessage.trim();
        entries.push({ timestamp, level, message, meta });
      }
      if (entries.length >= limit) break;
    }
    return entries.slice(-limit);
  } catch (e) {
    return [];
  }
}

function loadWorkspaceStore() {
  try {
    const legacyPath = path.join(LOG_DIR, 'workspaces.json');
    if (!fs.existsSync(WORKSPACE_STORE_PATH)) {
      if (fs.existsSync(legacyPath)) {
        fs.copyFileSync(legacyPath, WORKSPACE_STORE_PATH);
      } else {
        fs.writeFileSync(WORKSPACE_STORE_PATH, '{}');
        return {};
      }
    }
    const raw = fs.readFileSync(WORKSPACE_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    Object.entries(parsed).forEach(([id, ws]) => {
      if (ws && typeof ws === 'object') {
        const members = Array.isArray(ws.members) ? ws.members.map(m => ({
          userId: String(m.userId || 'anonymous'),
          email: m.email ? String(m.email) : null,
          role: normalizeRole(m.role),
          addedAt: m.addedAt || new Date().toISOString()
        })) : [];
        WORKSPACES.set(id, {
          id: String(ws.id || id),
          name: String(ws.name || 'Workspace'),
          owner: String(ws.owner || 'anonymous'),
          members,
          createdAt: ws.createdAt || new Date().toISOString(),
          updatedAt: ws.updatedAt || new Date().toISOString(),
          reportIds: Array.isArray(ws.reportIds) ? ws.reportIds.map(String) : []
        });
      }
    });
    return Object.fromEntries(WORKSPACES);
  } catch (e) {
    return {};
  }
}

function saveWorkspaceStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const payload = Object.fromEntries(WORKSPACES);
    fs.writeFileSync(WORKSPACE_STORE_PATH, JSON.stringify(payload, null, 2));
    return true;
  } catch (e) {
    console.warn('Workspace persistence failed:', e);
    return false;
  }
}

function loadPublishedReportsStore() {
  try {
    if (!fs.existsSync(PUBLISHED_REPORTS_STORE_PATH)) {
      fs.writeFileSync(PUBLISHED_REPORTS_STORE_PATH, '{}');
      return {};
    }
    const raw = fs.readFileSync(PUBLISHED_REPORTS_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    Object.entries(parsed).forEach(([id, entry]) => {
      if (entry && typeof entry === 'object') PUBLISHED_REPORTS.set(id, entry);
    });
    return Object.fromEntries(PUBLISHED_REPORTS);
  } catch (e) {
    return {};
  }
}

function savePublishedReportsStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PUBLISHED_REPORTS_STORE_PATH, JSON.stringify(Object.fromEntries(PUBLISHED_REPORTS), null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function loadPolicyStore() {
  try {
    if (!fs.existsSync(POLICY_STORE_PATH)) {
      fs.writeFileSync(POLICY_STORE_PATH, '{}');
      return {};
    }
    const raw = fs.readFileSync(POLICY_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    Object.entries(parsed).forEach(([id, rule]) => {
      if (rule && typeof rule === 'object') POLICY_RULES.set(id, rule);
    });
    return Object.fromEntries(POLICY_RULES);
  } catch (e) {
    return {};
  }
}

function savePolicyStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(POLICY_STORE_PATH, JSON.stringify(Object.fromEntries(POLICY_RULES), null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function loadRefreshJobsStore() {
  try {
    if (!fs.existsSync(REFRESH_JOBS_STORE_PATH)) {
      fs.writeFileSync(REFRESH_JOBS_STORE_PATH, '{}');
      return {};
    }
    const raw = fs.readFileSync(REFRESH_JOBS_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    Object.entries(parsed).forEach(([id, job]) => {
      if (job && typeof job === 'object') REFRESH_JOBS.set(id, { ...job, onRun: null });
    });
    return Object.fromEntries(REFRESH_JOBS);
  } catch (e) {
    return {};
  }
}

function saveRefreshJobsStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const serializable = {};
    for (const [id, job] of REFRESH_JOBS.entries()) {
      if (!job) continue;
      const { onRun, ...rest } = job;
      serializable[id] = rest;
    }
    fs.writeFileSync(REFRESH_JOBS_STORE_PATH, JSON.stringify(serializable, null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function loadDatasetsStore() {
  try {
    if (!fs.existsSync(DATASETS_STORE_PATH)) {
      fs.writeFileSync(DATASETS_STORE_PATH, '{}');
      return {};
    }
    const parsed = JSON.parse(fs.readFileSync(DATASETS_STORE_PATH, 'utf8') || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    Object.entries(parsed).forEach(([id, ds]) => {
      if (ds && typeof ds === 'object' && Array.isArray(ds.rows)) DATASETS.set(id, ds);
    });
    return Object.fromEntries(DATASETS);
  } catch (e) {
    return {};
  }
}

function saveDatasetsStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATASETS_STORE_PATH, JSON.stringify(Object.fromEntries(DATASETS), null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function sqliteTableName(datasetId) {
  const safe = String(datasetId || 'ds').replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 40);
  const hash = crypto.createHash('sha1').update(String(datasetId || 'ds')).digest('hex').slice(0, 8);
  return `ds_${safe}_${hash}`;
}

function quoteSqliteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function syncDatasetToSqlite(record) {
  if (!record || !record.id || !Array.isArray(record.rows)) return false;
  let db = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const cols = Array.isArray(record.columns) && record.columns.length
      ? record.columns.map(String)
      : (record.rows[0] ? Object.keys(record.rows[0]) : []);
    if (!cols.length) return false;

    const tbl = sqliteTableName(record.id);
    const colTypes = cols.map(col => {
      const sample = record.rows.slice(0, 50).map(r => r && r[col]).filter(v => v !== null && v !== undefined && v !== '');
      const allNum = sample.length > 0 && sample.every(v => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))));
      return allNum ? 'REAL' : 'TEXT';
    });

    db = new DatabaseSync(DATA_SQLITE_PATH);
    db.exec(`DROP TABLE IF EXISTS ${quoteSqliteIdent(tbl)}`);
    db.exec(`CREATE TABLE ${quoteSqliteIdent(tbl)} (${cols.map((c, i) => `${quoteSqliteIdent(c)} ${colTypes[i]}`).join(', ')})`);

    const insertSql = `INSERT INTO ${quoteSqliteIdent(tbl)} (${cols.map(quoteSqliteIdent).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
    const stmt = db.prepare(insertSql);
    db.exec('BEGIN');
    try {
      for (const row of record.rows) {
        const values = cols.map((c, i) => {
          const v = row ? row[c] : null;
          if (v === undefined || v === null || v === '') return null;
          if (colTypes[i] === 'REAL') {
            const n = Number(v);
            return Number.isFinite(n) ? n : null;
          }
          return String(v);
        });
        stmt.run(...values);
      }
      db.exec('COMMIT');
    } catch (innerErr) {
      try { db.exec('ROLLBACK'); } catch (e) {}
      throw innerErr;
    }
    return true;
  } catch (e) {
    return false;
  } finally {
    if (db) { try { db.close(); } catch (e) {} }
  }
}

function buildSqliteClause(rule, validCols, params) {
  if (!rule || !rule.field || !validCols.has(rule.field)) return null;
  const colIdent = quoteSqliteIdent(rule.field);
  const op = String(rule.op || rule.operator || 'equals').toLowerCase();
  const target = rule.value;
  switch (op) {
    case 'equals':
    case 'equal':
      params.push(String(target ?? '').toLowerCase());
      return `LOWER(CAST(${colIdent} AS TEXT)) = ?`;
    case 'not_equals':
    case 'notequals':
      params.push(String(target ?? '').toLowerCase());
      return `LOWER(CAST(${colIdent} AS TEXT)) != ?`;
    case 'contains':
      params.push(`%${String(target ?? '').toLowerCase()}%`);
      return `LOWER(CAST(${colIdent} AS TEXT)) LIKE ?`;
    case 'gt':
      params.push(Number(target));
      return `CAST(${colIdent} AS REAL) > ?`;
    case 'gte':
      params.push(Number(target));
      return `CAST(${colIdent} AS REAL) >= ?`;
    case 'lt':
      params.push(Number(target));
      return `CAST(${colIdent} AS REAL) < ?`;
    case 'lte':
      params.push(Number(target));
      return `CAST(${colIdent} AS REAL) <= ?`;
    default:
      return null;
  }
}

function queryDatasetSqlite(ds, { user = null, filters = [], groupBy = '', valueField = '', aggFn = 'sum', limit = 5000 } = {}) {
  if (!ds || !ds.id || !Array.isArray(ds.columns) || !ds.columns.length) return null;
  const tbl = sqliteTableName(ds.id);
  const validCols = new Set(ds.columns);
  let db = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    if (!fs.existsSync(DATA_SQLITE_PATH)) {
      if (!syncDatasetToSqlite(ds)) return null;
    }
    db = new DatabaseSync(DATA_SQLITE_PATH, { readOnly: true });
    const exists = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`).get(tbl);
    if (!exists) {
      db.close(); db = null;
      if (!syncDatasetToSqlite(ds)) return null;
      db = new DatabaseSync(DATA_SQLITE_PATH, { readOnly: true });
    }

    const effectiveRole = normalizeUserRole(user && user.role);
    const rlsRules = Array.from(POLICY_RULES.values()).filter(rule => {
      if (!rule || !rule.enabled) return false;
      if (rule.role && rule.role !== '*' && rule.role !== effectiveRole) return false;
      if (rule.source && rule.source !== '*' && String(rule.source) !== String(ds.id)) return false;
      return true;
    });

    // If any RLS rule enforces tenant matching, fall back to JS check so requireTenantAccess stays exact
    if (rlsRules.some(r => r.tenant && r.tenant !== '*')) return null;

    const rlsParams = [];
    const rlsClauses = rlsRules.map(r => buildSqliteClause(r, validCols, rlsParams)).filter(Boolean);
    const rlsWhere = rlsClauses.length ? ` WHERE ${rlsClauses.join(' AND ')}` : '';
    const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${quoteSqliteIdent(tbl)}${rlsWhere}`).get(...rlsParams);
    const totalAfterRls = Number(countRow?.cnt ?? 0);

    const allParams = [...rlsParams];
    const allClauses = [...rlsClauses];
    if (Array.isArray(filters)) {
      for (const f of filters) {
        const clause = buildSqliteClause(f, validCols, allParams);
        if (clause) allClauses.push(clause);
      }
    }
    const whereSql = allClauses.length ? ` WHERE ${allClauses.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 5000));

    let rows;
    if (groupBy && validCols.has(groupBy)) {
      const grpCol = quoteSqliteIdent(groupBy);
      const metricName = valueField && validCols.has(valueField) ? valueField : ds.columns[0];
      const valCol = quoteSqliteIdent(metricName);
      const fnMap = { sum: 'SUM', avg: 'AVG', count: 'COUNT', min: 'MIN', max: 'MAX' };
      const sqlFn = fnMap[String(aggFn || 'sum').toLowerCase()] || 'SUM';
      const aggExpr = sqlFn === 'COUNT' ? `COUNT(*)` : `ROUND(COALESCE(${sqlFn}(CAST(${valCol} AS REAL)), 0), 4)`;
      const sql = `SELECT COALESCE(CAST(${grpCol} AS TEXT), '(blank)') AS ${quoteSqliteIdent(groupBy)}, ${aggExpr} AS ${quoteSqliteIdent(metricName)} FROM ${quoteSqliteIdent(tbl)}${whereSql} GROUP BY ${grpCol} LIMIT ?`;
      rows = db.prepare(sql).all(...allParams, safeLimit);
    } else {
      const sql = `SELECT * FROM ${quoteSqliteIdent(tbl)}${whereSql} LIMIT ?`;
      rows = db.prepare(sql).all(...allParams, safeLimit);
    }
    const columns = rows.length ? Object.keys(rows[0]) : ds.columns;
    return { totalAfterRls, rowCount: rows.length, columns, rows, engine: 'sqlite-pushdown' };
  } catch (e) {
    return null;
  } finally {
    if (db) { try { db.close(); } catch (e) {} }
  }
}

function loadSubscriptionsStore() {
  try {
    if (!fs.existsSync(SUBSCRIPTIONS_STORE_PATH)) {
      fs.writeFileSync(SUBSCRIPTIONS_STORE_PATH, '{}');
      return {};
    }
    const parsed = JSON.parse(fs.readFileSync(SUBSCRIPTIONS_STORE_PATH, 'utf8') || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    Object.entries(parsed).forEach(([id, sub]) => {
      if (sub && typeof sub === 'object') SUBSCRIPTIONS.set(id, sub);
    });
    return Object.fromEntries(SUBSCRIPTIONS);
  } catch (e) {
    return {};
  }
}

function saveSubscriptionsStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(SUBSCRIPTIONS_STORE_PATH, JSON.stringify(Object.fromEntries(SUBSCRIPTIONS), null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function loadUsageStore() {
  try {
    if (!fs.existsSync(USAGE_STORE_PATH)) {
      fs.writeFileSync(USAGE_STORE_PATH, JSON.stringify(USAGE_METRICS, null, 2));
      return USAGE_METRICS;
    }
    const parsed = JSON.parse(fs.readFileSync(USAGE_STORE_PATH, 'utf8') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      Object.assign(USAGE_METRICS, parsed);
      if (!USAGE_METRICS.topReports || typeof USAGE_METRICS.topReports !== 'object') USAGE_METRICS.topReports = {};
    }
    return USAGE_METRICS;
  } catch (e) {
    return USAGE_METRICS;
  }
}

function saveUsageStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(USAGE_STORE_PATH, JSON.stringify(USAGE_METRICS, null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function recordUsage(metric, meta = {}) {
  if (typeof USAGE_METRICS[metric] === 'number') {
    USAGE_METRICS[metric] += 1;
  }
  if (metric === 'reportViews' && meta && meta.reportId) {
    const key = String(meta.reportId).slice(0, 120);
    USAGE_METRICS.topReports[key] = (USAGE_METRICS.topReports[key] || 0) + 1;
  }
  USAGE_METRICS.lastUpdatedAt = new Date().toISOString();
  saveUsageStore();
  return USAGE_METRICS;
}

function isSafeReadOnlySql(sql) {
  if (typeof sql !== 'string') return false;
  const cleaned = sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\r\n]*/g, ' ').trim();
  if (!cleaned || cleaned.length > 10000) return false;
  const withoutTrailingSemi = cleaned.replace(/;+\s*$/, '');
  if (!withoutTrailingSemi || withoutTrailingSemi.includes(';')) return false;
  if (!/^(SELECT|WITH|EXPLAIN|SHOW|DESCRIBE)\b/i.test(withoutTrailingSemi)) return false;
  const strippedLiterals = withoutTrailingSemi.replace(/'(?:''|[^'])*'/g, "''").replace(/"(?:""|[^"])*"/g, '""');
  if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|REPLACE|ATTACH|DETACH|PRAGMA|EXEC|EXECUTE|MERGE|GRANT|REVOKE|COPY|LOAD|VACUUM)\b/i.test(strippedLiterals)) {
    return false;
  }
  return true;
}

function isSafeExternalHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (e) {
    return false;
  }
  const host = (parsed.hostname || '').toLowerCase();
  if (!host) return false;
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  if (parsed.protocol === 'http:') return isLoopback;
  if (parsed.protocol !== 'https:') return false;
  if (/^(169\.254\.|10\.|192\.168\.|0\.|127\.)/.test(host)) return isLoopback && host.startsWith('127.');
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) return false;
  if (host === 'metadata.google.internal') return false;
  return true;
}

async function executeDbQuery({ dialect = 'sqlite', connection = '', sql = '', limit = 5000 } = {}) {
  const safeLimit = Math.max(1, Math.min(5000, Number(limit) || 5000));
  if (!isSafeReadOnlySql(sql)) {
    const err = new Error('Only single-statement read-only SQL queries (SELECT/WITH/EXPLAIN) are permitted.');
    err.statusCode = 400;
    throw err;
  }
  const d = String(dialect || 'sqlite').toLowerCase();
  if (d === 'sqlite') {
    const rawConn = String(connection || ':memory:').trim() || ':memory:';
    if (rawConn !== ':memory:' && (rawConn.includes('..') || rawConn.includes('\0'))) {
      const err = new Error('Invalid SQLite database path.');
      err.statusCode = 400;
      throw err;
    }
    const { DatabaseSync } = require('node:sqlite');
    const db = rawConn === ':memory:'
      ? new DatabaseSync(':memory:')
      : new DatabaseSync(rawConn, { readOnly: true });
    try {
      const stmt = db.prepare(sql);
      const allRows = stmt.all();
      const rows = Array.isArray(allRows) ? allRows.slice(0, safeLimit) : [];
      const columns = rows.length ? Object.keys(rows[0]) : [];
      return { dialect: 'sqlite', columns, rows };
    } finally {
      try { db.close(); } catch (e) {}
    }
  }
  if (d === 'postgres' || d === 'postgresql') {
    let pg;
    try { pg = require('pg'); } catch (e) {
      const err = new Error('PostgreSQL driver ("pg") is not installed on server. Install with: npm install pg');
      err.statusCode = 501;
      throw err;
    }
    const client = new pg.Client(typeof connection === 'string' ? { connectionString: connection } : connection);
    await client.connect();
    try {
      const res = await client.query(sql);
      const rows = Array.isArray(res.rows) ? res.rows.slice(0, safeLimit) : [];
      const columns = rows.length ? Object.keys(rows[0]) : (res.fields || []).map(f => f.name);
      return { dialect: 'postgres', columns, rows };
    } finally {
      try { await client.end(); } catch (e) {}
    }
  }
  if (d === 'mysql') {
    let mysql;
    try { mysql = require('mysql2/promise'); } catch (e) {
      const err = new Error('MySQL driver ("mysql2") is not installed on server. Install with: npm install mysql2');
      err.statusCode = 501;
      throw err;
    }
    const conn = await mysql.createConnection(connection);
    try {
      const [rawRows] = await conn.query(sql);
      const rows = Array.isArray(rawRows) ? rawRows.slice(0, safeLimit) : [];
      const columns = rows.length ? Object.keys(rows[0]) : [];
      return { dialect: 'mysql', columns, rows };
    } finally {
      try { await conn.end(); } catch (e) {}
    }
  }
  if (d === 'mssql' || d === 'sqlserver') {
    let mssql;
    try { mssql = require('mssql'); } catch (e) {
      const err = new Error('SQL Server driver ("mssql") is not installed on server. Install with: npm install mssql');
      err.statusCode = 501;
      throw err;
    }
    const pool = await mssql.connect(connection);
    try {
      const res = await pool.request().query(sql);
      const rows = Array.isArray(res.recordset) ? res.recordset.slice(0, safeLimit) : [];
      const columns = rows.length ? Object.keys(rows[0]) : [];
      return { dialect: 'mssql', columns, rows };
    } finally {
      try { await pool.close(); } catch (e) {}
    }
  }
  const err = new Error(`Unsupported SQL dialect: ${d}`);
  err.statusCode = 400;
  throw err;
}

function extractByDotPath(obj, dotPath) {
  if (!dotPath || typeof dotPath !== 'string') return Array.isArray(obj) ? obj : [];
  let cur = obj;
  for (const part of dotPath.split('.').map(s => s.trim()).filter(Boolean)) {
    if (cur == null || typeof cur !== 'object') return [];
    cur = cur[part];
  }
  return Array.isArray(cur) ? cur : [];
}

async function executeRefreshJob(jobId, options = {}) {
  const job = typeof jobId === 'string' ? REFRESH_JOBS.get(jobId) : (jobId && jobId.id ? REFRESH_JOBS.get(jobId.id) : null);
  if (!job || !job.enabled) return null;

  let fetchedRows = Array.isArray(options.rows) ? options.rows : null;
  const sourceUrl = options.url || (job.metadata && job.metadata.url) || '';
  if (!fetchedRows && sourceUrl) {
    if (!isSafeExternalHttpUrl(sourceUrl)) {
      job.lastError = 'Blocked unsafe refresh source URL';
      REFRESH_JOBS.set(job.id, job);
      saveRefreshJobsStore();
      return { jobId: job.id, rows: [], count: 0, error: job.lastError };
    }
    try {
      const res = await fetch(sourceUrl, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      fetchedRows = Array.isArray(json) ? json : extractByDotPath(json, job.metadata?.path || '');
    } catch (e) {
      job.lastError = String(e.message || e);
      REFRESH_JOBS.set(job.id, job);
      saveRefreshJobsStore();
      return { jobId: job.id, rows: [], count: 0, error: job.lastError };
    }
  }

  const res = runRefreshJob(job.id, {
    rows: fetchedRows || [],
    key: options.key || job.metadata?.cursorKey || 'updatedAt',
    mode: options.mode || (job.incremental ? 'append' : 'full')
  });
  if (res) {
    job.lastError = null;
    job.lastRowCount = res.count;
    if (Array.isArray(res.rows) && res.rows.length) {
      const existingDs = DATASETS.get(job.sourceId);
      const mergedRows = (job.incremental && existingDs && Array.isArray(existingDs.rows))
        ? [...existingDs.rows, ...res.rows]
        : res.rows;
      const columns = mergedRows.length ? Object.keys(mergedRows[0]) : (existingDs?.columns || []);
      DATASETS.set(job.sourceId, {
        id: job.sourceId,
        name: existingDs?.name || job.sourceId,
        rows: mergedRows,
        columns,
        workspaceId: existingDs?.workspaceId || null,
        tenantId: existingDs?.tenantId || null,
        updatedAt: new Date().toISOString()
      });
      saveDatasetsStore();
    }
    REFRESH_JOBS.set(job.id, job);
    saveRefreshJobsStore();
    recordUsage('refreshRuns');
  }
  return res;
}

function queryDatasetRows(rows, { filters = [], groupBy = '', valueField = '', aggFn = 'sum' } = {}) {
  let out = Array.isArray(rows) ? rows : [];
  if (Array.isArray(filters) && filters.length) {
    out = out.filter(row => filters.every(f => {
      if (!f || !f.field) return true;
      const val = row[f.field];
      const op = String(f.op || f.operator || 'equals').toLowerCase();
      const target = f.value;
      if (op === 'equals') return String(val ?? '').toLowerCase() === String(target ?? '').toLowerCase();
      if (op === 'not_equals') return String(val ?? '').toLowerCase() !== String(target ?? '').toLowerCase();
      if (op === 'contains') return String(val ?? '').toLowerCase().includes(String(target ?? '').toLowerCase());
      const na = Number(val), nt = Number(target);
      if (op === 'gt') return !Number.isNaN(na) && !Number.isNaN(nt) && na > nt;
      if (op === 'gte') return !Number.isNaN(na) && !Number.isNaN(nt) && na >= nt;
      if (op === 'lt') return !Number.isNaN(na) && !Number.isNaN(nt) && na < nt;
      if (op === 'lte') return !Number.isNaN(na) && !Number.isNaN(nt) && na <= nt;
      return true;
    }));
  }
  if (!groupBy) return out;
  const groups = new Map();
  out.forEach(r => {
    const key = String(r[groupBy] ?? '(blank)');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  });
  const fn = String(aggFn || 'sum').toLowerCase();
  const metricName = valueField || 'value';
  return Array.from(groups.entries()).map(([label, grpRows]) => {
    const nums = grpRows.map(r => Number(r[metricName])).filter(n => !Number.isNaN(n));
    let val = grpRows.length;
    if (fn === 'sum') val = nums.reduce((a, b) => a + b, 0);
    else if (fn === 'avg') val = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
    else if (fn === 'min') val = nums.length ? Math.min(...nums) : 0;
    else if (fn === 'max') val = nums.length ? Math.max(...nums) : 0;
    return { [groupBy]: label, [metricName]: Number(val.toFixed(4)) };
  });
}

function createWorkspaceRecord({ id, name, owner = 'anonymous', members = [] }) {
  const workspaceId = String(id || makePublishId());
  const record = {
    id: workspaceId,
    name: String(name || 'Untitled Workspace'),
    owner: String(owner || 'anonymous'),
    members: Array.isArray(members) ? members.map(m => ({
      userId: String(m.userId || 'anonymous'),
      role: normalizeRole(m.role),
      addedAt: m.addedAt || new Date().toISOString()
    })) : [{ userId: String(owner || 'anonymous'), role: 'owner', addedAt: new Date().toISOString() }],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    reportIds: []
  };
  if (!record.members.some(m => m.userId === record.owner && m.role === 'owner')) {
    record.members.unshift({ userId: record.owner, role: 'owner', addedAt: new Date().toISOString() });
  }
  WORKSPACES.set(workspaceId, record);
  saveWorkspaceStore();
  return record;
}

function addWorkspaceMember(workspaceId, userId, role = 'viewer', email = null) {
  const workspace = WORKSPACES.get(String(workspaceId));
  if (!workspace) return null;
  const resolvedUserId = String(userId || email || 'anonymous');
  const member = {
    userId: resolvedUserId,
    email: email ? String(email) : null,
    role: normalizeRole(role),
    addedAt: new Date().toISOString()
  };
  const existingIdx = workspace.members.findIndex(m =>
    String(m.userId) === resolvedUserId ||
    (email && String(m.email || '') === String(email))
  );
  if (existingIdx >= 0) workspace.members[existingIdx] = { ...workspace.members[existingIdx], ...member };
  else workspace.members.push(member);
  workspace.updatedAt = new Date().toISOString();
  saveWorkspaceStore();
  return workspace;
}

function getReportSecret() {
  return process.env.DATASTUDIO_REPORT_SECRET || EPHEMERAL_REPORT_SECRET;
}

function getSessionSecret() {
  return process.env.DATASTUDIO_SESSION_SECRET || process.env.DATASTUDIO_REPORT_SECRET || EPHEMERAL_SESSION_SECRET;
}

function resolveServerRole(email) {
  const admins = (process.env.DATASTUDIO_ADMIN_EMAILS || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const target = String(email || '').trim().toLowerCase();
  return target && admins.includes(target) ? 'owner' : 'viewer';
}

function isLoopbackRemote(req) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(String(req?.socket?.remoteAddress || ''));
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

function normalizeUserRole(role) {
  const value = String(role || 'viewer').toLowerCase();
  if (value === 'owner' || value === 'admin') return 'owner';
  if (value === 'editor' || value === 'contributor') return 'editor';
  return 'viewer';
}

function createSessionToken(user, secret = getSessionSecret()) {
  const sessionUser = {
    id: String(user && user.id ? user.id : user && user.email ? user.email : 'anonymous'),
    name: String(user && user.name ? user.name : 'Anonymous'),
    email: String(user && user.email ? user.email : 'anonymous@local'),
    role: normalizeUserRole(user && user.role),
    authProvider: user && user.authProvider ? String(user.authProvider) : 'demo',
    loggedInAt: Date.now()
  };
  return createSignedToken({
    sub: sessionUser.id,
    email: sessionUser.email,
    name: sessionUser.name,
    role: sessionUser.role,
    authProvider: sessionUser.authProvider,
    exp: Date.now() + 1000 * 60 * 60 * 24
  }, secret);
}

function verifySessionToken(token, secret = getSessionSecret()) {
  const payload = verifySignedToken(token, secret);
  if (!payload || typeof payload !== 'object') return false;
  if (payload.exp && Number(payload.exp) < Date.now()) return false;
  return {
    id: String(payload.sub || payload.id || payload.email || 'anonymous'),
    name: String(payload.name || 'Anonymous'),
    email: String(payload.email || 'anonymous@local'),
    role: normalizeUserRole(payload.role),
    authProvider: String(payload.authProvider || 'demo')
  };
}

function resolveWorkspaceMemberRole(workspace, user) {
  if (!workspace || !user) return null;
  const userEmail = String(user.email || user.id || '');
  const userId = String(user.id || user.email || '');
  const memberMatch = Array.isArray(workspace.members)
    ? workspace.members.find(m =>
        String(m.userId || '') === userId ||
        String(m.userId || '') === userEmail ||
        String(m.email || '') === userEmail ||
        String(m.email || '') === userId
      )
    : null;
  return memberMatch ? normalizeRole(memberMatch.role) : null;
}

function requireWorkspaceAccess(context, action = 'read') {
  const { user, workspace } = context || {};
  if (!user || !workspace) return false;

  const ownerMatch = workspace.owner && (
    String(workspace.owner) === String(user.email || user.id || '') ||
    String(workspace.owner) === String(user.id || '')
  );
  const memberRole = resolveWorkspaceMemberRole(workspace, user);
  if (!ownerMatch && !memberRole) return false;
  const effectiveRole = ownerMatch ? 'owner' : memberRole;

  const permissions = {
    viewer: { read: true, write: false, delete: false },
    editor: { read: true, write: true, delete: false },
    owner: { read: true, write: true, delete: true }
  };

  const target = permissions[effectiveRole] || permissions.viewer;
  return Boolean(target[action]);
}

function getSensitivityLevel(value) {
  const levels = { public: 0, internal: 1, confidential: 2, restricted: 3 };
  return levels[normalizeSensitivityLabel(value)] ?? 1;
}

function requireSensitivityAccess(context, action = 'read') {
  const { user, report } = context || {};
  if (!report) return true;

  const effectiveRole = normalizeUserRole(user && user.role);
  const sensitivity = normalizeSensitivityLabel(report.sensitivity || report.meta?.sensitivity || 'internal');
  const reportLevel = getSensitivityLevel(sensitivity);
  const roleLevel = { viewer: 1, editor: 2, owner: 3 }[effectiveRole] || 1;

  if (action === 'read') return reportLevel <= roleLevel;
  if (action === 'write') return effectiveRole === 'editor' || effectiveRole === 'owner';
  return false;
}

function createSignedToken(payload, secret = getReportSecret()) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function decodeJwtPart(part) {
  if (typeof part !== 'string' || !part) return null;
  const padded = part.replace(/-/g, '+').replace(/_/g, '/');
  const base64 = padded + '='.repeat((4 - (padded.length % 4)) % 4);
  try {
    return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  } catch (e) {
    return null;
  }
}

function verifyGoogleCredential(token, expectedAudience = process.env.GOOGLE_CLIENT_ID || '', opts = {}) {
  if (typeof token !== 'string') return false;
  const [headerSegment, payloadSegment, signatureSegment] = token.split('.');
  if (!headerSegment || !payloadSegment || !signatureSegment) return false;

  const header = decodeJwtPart(headerSegment);
  const payload = decodeJwtPart(payloadSegment);
  if (!header || typeof header !== 'object' || !header.alg || String(header.alg).toLowerCase() === 'none') return false;
  if (!payload || typeof payload !== 'object') return false;
  if (!payload.email || typeof payload.email !== 'string') return false;

  const now = Date.now() / 1000;
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp) || exp <= now) return false;
  if (payload.nbf !== undefined && Number(payload.nbf) > now) return false;

  const issuer = String(payload.iss || '');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(issuer)) return false;

  const audience = payload.aud;
  if (expectedAudience) {
    const match = Array.isArray(audience) ? audience.includes(expectedAudience) : String(audience) === String(expectedAudience);
    if (!match) return false;
  }

  const signingInput = Buffer.from(`${headerSegment}.${payloadSegment}`);
  try {
    if (header.alg === 'RS256') {
      if (!opts || !opts.publicKey) return false;
      let keyObj = opts.publicKey;
      if (typeof keyObj === 'object' && keyObj.kty && typeof keyObj.export !== 'function') {
        keyObj = crypto.createPublicKey({ key: keyObj, format: 'jwk' });
      }
      const ok = crypto.verify('RSA-SHA256', signingInput, keyObj, Buffer.from(signatureSegment, 'base64url'));
      return ok ? payload : false;
    }
    if (header.alg === 'HS256' && opts && opts.hmacSecret) {
      const expectedSig = crypto.createHmac('sha256', opts.hmacSecret).update(signingInput).digest();
      const actualSig = Buffer.from(signatureSegment, 'base64url');
      if (expectedSig.length !== actualSig.length) return false;
      return crypto.timingSafeEqual(expectedSig, actualSig) ? payload : false;
    }
  } catch (e) {
    return false;
  }

  return false;
}

async function fetchGoogleJwks() {
  const now = Date.now();
  if (Array.isArray(GOOGLE_JWKS_CACHE.keys) && now - GOOGLE_JWKS_CACHE.fetchedAt < 60 * 60 * 1000) {
    return GOOGLE_JWKS_CACHE.keys;
  }
  if (typeof fetch !== 'function') return [];
  const res = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!res.ok) return [];
  const json = await res.json();
  const keys = Array.isArray(json && json.keys) ? json.keys : [];
  GOOGLE_JWKS_CACHE.keys = keys;
  GOOGLE_JWKS_CACHE.fetchedAt = now;
  return keys;
}

async function verifyGoogleIdToken(token, expectedAudience = process.env.GOOGLE_CLIENT_ID || '') {
  if (typeof token !== 'string') return false;
  const [headerSegment] = token.split('.');
  const header = decodeJwtPart(headerSegment);
  if (!header || !header.kid) return false;
  try {
    const keys = await fetchGoogleJwks();
    const jwk = keys.find(k => k && k.kid === header.kid);
    if (!jwk) return false;
    return verifyGoogleCredential(token, expectedAudience, { publicKey: jwk });
  } catch (e) {
    return false;
  }
}

function verifySignedToken(token, secret = getReportSecret()) {
  if (typeof token !== 'string' || !token.includes('.')) return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;

  const [body, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  if (expected.length !== sig.length) return false;

  try {
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return false;
  } catch (e) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return false;
    if (parsed.exp !== undefined && Number(parsed.exp) <= Date.now()) return false;
    return parsed;
  } catch (e) {
    return false;
  }
}


/**
 * Read a request body with a hard byte cap. Without this an unauthenticated
 * POST to /api/log could stream an arbitrarily large payload into memory.
 * Returns { tooLarge: true } instead of buffering once the cap is passed.
 */
function readBody(req, cb, maxBytes = MAX_BODY_BYTES) {
  // Refuse an oversized upload from the declared length before reading a byte.
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume(); // drain so the socket can be reused
    cb(null, { tooLarge: true });
    return;
  }
  let body = '';
  let size = 0;
  let aborted = false;
  req.on('data', c => {
    if (aborted) return;
    size += c.length;
    if (size > maxBytes) {
      aborted = true;
      // Stop buffering, but let the caller answer 413 first: destroying the
      // socket here would kill the response before it reaches the client.
      cb(null, { tooLarge: true });
      return;
    }
    body += c;
  });
  req.on('end', () => { if (!aborted) cb(null, { body }); });
  req.on('error', () => { if (!aborted) { aborted = true; cb(null, { error: true }); } });
}

const mimeTypes = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.csv': 'text/csv',
  '.txt': 'text/plain'
};

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': ALLOWED_ORIGIN, ...SECURITY_HEADERS });
  res.end(JSON.stringify(payload));
}

function makePublishId() {
  return `pub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function buildPublishUrl(reportId, token, { embed = false } = {}) {
  const baseUrl = `http://${HOST}:${PORT}/publish/${encodeURIComponent(reportId)}`;
  const params = [];
  if (token) params.push(`token=${encodeURIComponent(token)}`);
  if (embed) params.push('embed=1');
  return params.length ? `${baseUrl}?${params.join('&')}` : baseUrl;
}

function verifyReportAccess(report, providedToken) {
  if (!report || typeof report !== 'object') return false;
  if (!report.protected) return true;
  const verified = verifySignedToken(providedToken, getReportSecret());
  return Boolean(verified && verified.id === String(report.id));
}

function renderPublishedPage(reportId, payload, opts = {}) {
  const safeReportId = escapeHtml(sanitiseField(reportId || 'dashboard'));
  const valid = Boolean(opts.valid);
  const embed = Boolean(opts.embed);
  const safePayload = valid ? String(payload || '') : '';
  const redirectTarget = valid ? `/index.html#dash=${encodeURIComponent(safePayload)}` : '';

  if (embed) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Embedded dashboard</title>
  <style>
    html, body { margin: 0; width: 100%; height: 100%; background: #0b1020; }
    iframe { width: 100%; height: 100vh; border: 0; background: #0b1020; }
  </style>
</head>
<body>
  ${valid ? `<iframe src="${escapeHtml(redirectTarget)}" title="Embedded dashboard for ${safeReportId}"></iframe>` : `<div style="display:grid;place-items:center;height:100vh;color:#e5e7eb;font-family:Inter,system-ui,sans-serif;">Access denied. This dashboard requires a valid signed token.</div>`}
</body>
</html>`;
  }

  const body = valid ? `
    <h1>Loading published dashboard…</h1>
    <p>Opening the shared report for <strong>${safeReportId}</strong>.</p>
    <p><a href="${escapeHtml(redirectTarget)}">Continue to dashboard</a></p>
  ` : `
    <h1>Access denied</h1>
    <p>This published report requires a valid report token.</p>
    <p>Use the signed URL generated by the server to open it.</p>
  `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${valid ? `<meta http-equiv="refresh" content="0; url=${escapeHtml(redirectTarget)}" />` : ''}
  <title>${valid ? 'Loading published dashboard' : 'Access denied'}</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; font-family:Inter,system-ui,sans-serif; background:#111827; color:#e5e7eb; }
    .box { text-align:center; padding:2rem; border:1px solid rgba(255,255,255,.12); border-radius:16px; background:rgba(17,24,39,.9); }
    a { color:#7dd3fc; }
  </style>
</head>
<body>
  <div class="box">${body}</div>
  ${valid ? `<script>\n    window.location.replace(${JSON.stringify(redirectTarget)});\n  </script>` : ''}
</body>
</html>`;
}

const wss = new WebSocketServer({ noServer: true });

wss.on('connection', (ws, req) => {
  const roomId = new URL(req.url || '/', `http://${req.headers.host || HOST}`).searchParams.get('room') || 'default_workspace';
  let clients = ROOM_CLIENTS.get(roomId);
  if (!clients) {
    clients = new Set();
    ROOM_CLIENTS.set(roomId, clients);
  }
  clients.add(ws);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch (e) {
      return;
    }

    if (!msg || typeof msg !== 'object') return;
    const nextRoom = ROOM_CLIENTS.get(roomId);
    if (!nextRoom) return;

    msg.roomId = roomId;
    const payload = JSON.stringify(msg);
    for (const peer of nextRoom) {
      if (peer !== ws && peer.readyState === peer.OPEN) {
        peer.send(payload);
      }
    }
  });

  ws.on('close', () => {
    const active = ROOM_CLIENTS.get(roomId);
    if (active) {
      active.delete(ws);
      if (active.size === 0) ROOM_CLIENTS.delete(roomId);
    }
  });
});

const server = http.createServer((req, res) => {
  const start = Date.now();
  writeLog('REQ', `${req.method} ${sanitiseField(req.url)}`, { ip: req.socket.remoteAddress });

  const cors = { 'Access-Control-Allow-Origin': ALLOWED_ORIGIN };

  function getRequestSession(req) {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) return verifySessionToken(match[1], getSessionSecret());
    const rawUrl = new URL(req.url || '/', `http://${req.headers.host || HOST}`);
    const token = rawUrl.searchParams.get('token') || rawUrl.searchParams.get('session');
    return token ? verifySessionToken(token, getSessionSecret()) : null;
  }

  // ── Health and publish API endpoints ──
  if (req.url === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, status: 'healthy', rooms: ROOM_CLIENTS.size, publishedReports: PUBLISHED_REPORTS.size });
    return;
  }

  if (req.url === '/api/auth/login' && req.method === 'POST') {
    if (process.env.DATASTUDIO_DISABLE_DEMO_AUTH === '1' || !isLoopbackRemote(req)) {
      sendJson(res, 403, { ok: false, error: 'demo login disabled' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const user = payload.user || payload;
        if (!user || (!user.email && !user.id)) {
          sendJson(res, 400, { ok: false, error: 'missing user identity' });
          return;
        }
        const email = String(user.email || `${user.id || 'anonymous'}@local`);
        const sessionUser = {
          id: String(user.id || user.email || 'anonymous'),
          name: String(user.name || user.email || 'Anonymous'),
          email,
          role: resolveServerRole(email) === 'owner' ? 'owner' : 'editor',
          authProvider: String(user.authProvider || 'demo')
        };
        const token = createSessionToken(sessionUser, getSessionSecret());
        sendJson(res, 200, { ok: true, token, user: sessionUser });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid auth payload' });
      }
    });
    return;
  }

  if (req.url === '/api/auth/session' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    sendJson(res, 200, { ok: true, user: sessionUser });
    return;
  }

  if (req.url === '/api/audit' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner') {
      sendJson(res, 403, { ok: false, error: 'owner role required' });
      return;
    }
    sendJson(res, 200, { ok: true, entries: readAuditTrail(50) });
    return;
  }

  if (req.url === '/api/refresh/jobs' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    sendJson(res, 200, { ok: true, jobs: Array.from(REFRESH_JOBS.values()) });
    return;
  }

  if (req.url === '/api/refresh/jobs' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const job = createRefreshJob({
          id: payload.id,
          sourceId: payload.sourceId || payload.source || 'unknown_source',
          intervalMs: payload.intervalMs ?? payload.interval ?? payload.cadence ?? '5m',
          enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : true,
          incremental: Boolean(payload.incremental),
          cursor: payload.cursor ?? null,
          metadata: payload.metadata || {}
        });
        sendJson(res, 200, { ok: true, job });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid refresh job payload' });
      }
    });
    return;
  }

  if (req.url.startsWith('/api/refresh/jobs/') && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const parts = rawUrl.pathname.split('/').filter(Boolean);
    const jobId = decodeURIComponent(parts[3] || '');
    const action = parts[4];
    if (!jobId || action !== 'run') {
      sendJson(res, 400, { ok: false, error: 'unsupported refresh job action' });
      return;
    }
    if (!REFRESH_JOBS.has(jobId)) {
      sendJson(res, 404, { ok: false, error: 'refresh job not found' });
      return;
    }
    readBody(req, async (err, result) => {
      if (err || (result && result.tooLarge)) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = result && result.body ? JSON.parse(result.body) : {};
        const runResult = await executeRefreshJob(jobId, payload);
        const updatedJob = REFRESH_JOBS.get(jobId);
        const { onRun, ...cleanJob } = updatedJob || {};
        sendJson(res, 200, { ok: true, result: runResult, job: cleanJob });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e.message || 'refresh job execution failed' });
      }
    });
    return;
  }

  if (req.url === '/api/db/query' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    readBody(req, async (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const out = await executeDbQuery({
          dialect: payload.dialect || 'sqlite',
          connection: payload.connection ?? payload.connectionString ?? '',
          sql: payload.sql || '',
          limit: payload.limit || 5000
        });
        recordUsage('dbQueries');
        writeLog('INFO', 'Executed SQL proxy query', { dialect: out.dialect, rows: out.rows.length, user: sessionUser.email || sessionUser.id });
        sendJson(res, 200, { ok: true, ...out });
      } catch (e) {
        sendJson(res, e.statusCode || 400, { ok: false, error: e.message || 'query failed' });
      }
    });
    return;
  }

  if (req.url === '/api/oauth/token' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    readBody(req, async (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const tokenUrl = String(payload.tokenUrl || payload.token_url || '').trim();
        if (!isSafeExternalHttpUrl(tokenUrl)) {
          sendJson(res, 400, { ok: false, error: 'invalid or disallowed OAuth tokenUrl' });
          return;
        }
        const grantType = String(payload.grantType || payload.grant_type || 'authorization_code').trim();
        const form = new URLSearchParams();
        form.set('grant_type', grantType);
        if (payload.clientId || payload.client_id) form.set('client_id', String(payload.clientId || payload.client_id));
        if (payload.clientSecret || payload.client_secret) form.set('client_secret', String(payload.clientSecret || payload.client_secret));
        if (payload.code) form.set('code', String(payload.code));
        if (payload.redirectUri || payload.redirect_uri) form.set('redirect_uri', String(payload.redirectUri || payload.redirect_uri));
        if (payload.codeVerifier || payload.code_verifier) form.set('code_verifier', String(payload.codeVerifier || payload.code_verifier));
        if (payload.refreshToken || payload.refresh_token) form.set('refresh_token', String(payload.refreshToken || payload.refresh_token));
        if (payload.scope) form.set('scope', String(payload.scope));

        const tokenRes = await fetch(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: form.toString()
        });
        const tokenJson = await tokenRes.json().catch(() => ({}));
        if (!tokenRes.ok || tokenJson.error) {
          sendJson(res, tokenRes.status >= 400 ? tokenRes.status : 400, {
            ok: false,
            error: tokenJson.error_description || tokenJson.error || `OAuth endpoint returned HTTP ${tokenRes.status}`
          });
          return;
        }
        recordUsage('oauthExchanges');
        writeLog('AUTH', 'OAuth2 token exchange succeeded', { user: sessionUser.email || sessionUser.id, grantType });
        sendJson(res, 200, {
          ok: true,
          access_token: tokenJson.access_token || '',
          token_type: tokenJson.token_type || 'Bearer',
          expires_in: tokenJson.expires_in ?? null,
          refresh_token: tokenJson.refresh_token || null,
          scope: tokenJson.scope || ''
        });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e.message || 'OAuth token exchange failed' });
      }
    });
    return;
  }

  if (req.url === '/api/datasets' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    const items = Array.from(DATASETS.values()).map(ds => ({
      id: ds.id,
      name: ds.name,
      rowCount: Array.isArray(ds.rows) ? ds.rows.length : 0,
      columns: ds.columns || [],
      workspaceId: ds.workspaceId || null,
      updatedAt: ds.updatedAt || null
    }));
    sendJson(res, 200, { ok: true, datasets: items });
    return;
  }

  if (req.url === '/api/datasets' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const id = String(payload.id || '').trim();
        const rows = Array.isArray(payload.rows) ? payload.rows : null;
        if (!id || !rows) {
          sendJson(res, 400, { ok: false, error: 'dataset id and rows[] are required' });
          return;
        }
        const columns = Array.isArray(payload.columns) && payload.columns.length
          ? payload.columns.map(String)
          : (rows.length && rows[0] ? Object.keys(rows[0]) : []);
        const record = {
          id,
          name: String(payload.name || id),
          rows,
          columns,
          workspaceId: payload.workspaceId || null,
          tenantId: payload.tenantId || null,
          updatedBy: sessionUser.email || sessionUser.id,
          updatedAt: new Date().toISOString()
        };
        DATASETS.set(id, record);
        saveDatasetsStore();
        syncDatasetToSqlite(record);
        sendJson(res, 200, { ok: true, dataset: { id: record.id, name: record.name, rowCount: rows.length, columns } });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid dataset payload' });
      }
    }, MAX_DATASET_BODY_BYTES);
    return;
  }

  if (req.url.startsWith('/api/datasets/') && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const parts = rawUrl.pathname.split('/').filter(Boolean);
    const datasetId = decodeURIComponent(parts[2] || '');
    const action = parts[3];
    if (!datasetId || action !== 'query') {
      sendJson(res, 400, { ok: false, error: 'unsupported dataset route' });
      return;
    }
    const ds = DATASETS.get(datasetId);
    if (!ds) {
      sendJson(res, 404, { ok: false, error: 'dataset not found' });
      return;
    }
    if (ds.tenantId && !requireTenantAccess({ user: sessionUser, tenant: ds.tenantId })) {
      sendJson(res, 403, { ok: false, error: 'tenant access denied' });
      return;
    }
    readBody(req, (err, result) => {
      if (err || (result && result.tooLarge)) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = result && result.body ? JSON.parse(result.body) : {};
        const limit = Math.max(1, Math.min(5000, Number(payload.limit) || 5000));
        const filters = Array.isArray(payload.filters) ? payload.filters : [];
        const groupBy = payload.groupBy || '';
        const valueField = payload.valueField || '';
        const aggFn = payload.aggFn || 'sum';

        const pushed = queryDatasetSqlite(ds, { user: sessionUser, filters, groupBy, valueField, aggFn, limit });
        if (pushed) {
          recordUsage('datasetQueries');
          sendJson(res, 200, { ok: true, id: datasetId, ...pushed });
          return;
        }

        const rlsRows = applyServerRLS(ds.rows, { user: sessionUser, sourceId: datasetId });
        const queried = queryDatasetRows(rlsRows, { filters, groupBy, valueField, aggFn });
        const sliced = queried.slice(0, limit);
        const cols = sliced.length ? Object.keys(sliced[0]) : (ds.columns || []);
        recordUsage('datasetQueries');
        sendJson(res, 200, { ok: true, id: datasetId, totalAfterRls: rlsRows.length, rowCount: sliced.length, columns: cols, rows: sliced, engine: 'js-fallback' });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid dataset query payload' });
      }
    });
    return;
  }

  if (req.url === '/api/usage' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      metrics: {
        ...USAGE_METRICS,
        activeRooms: ROOM_CLIENTS.size,
        workspaceCount: WORKSPACES.size,
        datasetCount: DATASETS.size,
        refreshJobCount: REFRESH_JOBS.size,
        subscriptionCount: SUBSCRIPTIONS.size,
        publishedReportCount: PUBLISHED_REPORTS.size
      }
    });
    return;
  }

  if (req.url === '/api/usage' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    readBody(req, (err, result) => {
      if (err || (result && result.tooLarge)) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = result && result.body ? JSON.parse(result.body) : {};
        const allowed = new Set(['dashboardViews', 'exports', 'nlQueries']);
        const event = String(payload.event || '');
        if (!allowed.has(event)) {
          sendJson(res, 400, { ok: false, error: 'unsupported telemetry event' });
          return;
        }
        recordUsage(event, payload.meta || {});
        sendJson(res, 200, { ok: true, metrics: USAGE_METRICS });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid telemetry payload' });
      }
    });
    return;
  }

  if (req.url === '/api/subscriptions' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    sendJson(res, 200, { ok: true, subscriptions: Array.from(SUBSCRIPTIONS.values()) });
    return;
  }

  if (req.url === '/api/subscriptions' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const channel = String(payload.channel || 'email_digest').toLowerCase() === 'webhook' ? 'webhook' : 'email_digest';
        const webhookUrl = payload.webhookUrl ? String(payload.webhookUrl).trim() : '';
        if (channel === 'webhook' && !isSafeExternalHttpUrl(webhookUrl)) {
          sendJson(res, 400, { ok: false, error: 'valid webhookUrl is required for webhook channel' });
          return;
        }
        const id = String(payload.id || `sub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`);
        const sub = {
          id,
          reportId: String(payload.reportId || 'active_dashboard'),
          recipient: String(payload.recipient || sessionUser.email || 'team@local'),
          channel,
          webhookUrl,
          cadence: String(payload.cadence || 'daily'),
          enabled: payload.enabled !== undefined ? Boolean(payload.enabled) : true,
          createdBy: sessionUser.email || sessionUser.id,
          lastSentAt: null,
          createdAt: new Date().toISOString()
        };
        SUBSCRIPTIONS.set(id, sub);
        saveSubscriptionsStore();
        sendJson(res, 200, { ok: true, subscription: sub });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid subscription payload' });
      }
    });
    return;
  }

  if (req.url.startsWith('/api/subscriptions/') && req.method === 'DELETE') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const id = decodeURIComponent(rawUrl.pathname.split('/').filter(Boolean)[2] || '');
    if (!id || !SUBSCRIPTIONS.has(id)) {
      sendJson(res, 404, { ok: false, error: 'subscription not found' });
      return;
    }
    SUBSCRIPTIONS.delete(id);
    saveSubscriptionsStore();
    sendJson(res, 200, { ok: true, deletedId: id });
    return;
  }

  if (req.url.startsWith('/api/subscriptions/') && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner' && sessionUser.role !== 'editor') {
      sendJson(res, 403, { ok: false, error: 'editor or owner role required' });
      return;
    }
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const parts = rawUrl.pathname.split('/').filter(Boolean);
    const id = decodeURIComponent(parts[2] || '');
    const action = parts[3];
    if (!id || action !== 'dispatch') {
      sendJson(res, 400, { ok: false, error: 'unsupported subscription action' });
      return;
    }
    const sub = SUBSCRIPTIONS.get(id);
    if (!sub) {
      sendJson(res, 404, { ok: false, error: 'subscription not found' });
      return;
    }
    (async () => {
      try {
        const report = PUBLISHED_REPORTS.get(sub.reportId);
        const snapshot = {
          subscriptionId: sub.id,
          reportId: sub.reportId,
          reportTitle: report?.meta?.title || sub.reportId,
          recipient: sub.recipient,
          cadence: sub.cadence,
          channel: sub.channel,
          dispatchedAt: new Date().toISOString()
        };
        let delivery = { channel: sub.channel };
        if (sub.channel === 'webhook') {
          if (!isSafeExternalHttpUrl(sub.webhookUrl)) {
            sendJson(res, 400, { ok: false, error: 'unsafe webhookUrl' });
            return;
          }
          const hookRes = await fetch(sub.webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(snapshot)
          });
          if (!hookRes.ok) {
            sendJson(res, 502, { ok: false, error: `Webhook returned HTTP ${hookRes.status}` });
            return;
          }
          delivery.status = hookRes.status;
        } else {
          if (!fs.existsSync(SNAPSHOTS_DIR)) fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
          const fileName = `${sub.id.replace(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now()}.json`;
          const snapshotPath = path.join(SNAPSHOTS_DIR, fileName);
          fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));
          delivery.snapshotFile = fileName;
        }
        sub.lastSentAt = snapshot.dispatchedAt;
        SUBSCRIPTIONS.set(sub.id, sub);
        saveSubscriptionsStore();
        writeLog('AUDIT', 'Dispatched subscription snapshot', { subscriptionId: sub.id, channel: sub.channel, recipient: sub.recipient });
        sendJson(res, 200, { ok: true, delivery, subscription: sub });
      } catch (e) {
        sendJson(res, 500, { ok: false, error: e.message || 'subscription dispatch failed' });
      }
    })();
    return;
  }

  if (req.url === '/api/rls' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    sendJson(res, 200, { ok: true, rules: Array.from(POLICY_RULES.values()) });
    return;
  }

  if (req.url === '/api/rls' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    if (sessionUser.role !== 'owner') {
      sendJson(res, 403, { ok: false, error: 'owner role required' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const rule = createPolicyRule({
          id: payload.id,
          name: payload.name,
          role: payload.role,
          source: payload.source,
          field: payload.field,
          operator: payload.operator,
          value: payload.value,
          tenant: payload.tenant,
          enabled: payload.enabled
        });
        sendJson(res, 200, { ok: true, rule });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid rls policy payload' });
      }
    });
    return;
  }

  if (req.url === '/api/workspaces' && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    const visible = Array.from(WORKSPACES.values()).filter(ws => requireWorkspaceAccess({ user: sessionUser, workspace: ws }, 'read'));
    sendJson(res, 200, { ok: true, workspaces: visible });
    return;
  }

  if (req.url === '/api/workspaces' && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const payload = JSON.parse(result.body || '{}');
        const owner = String(payload.owner || sessionUser.email || sessionUser.id);
        const workspace = createWorkspaceRecord({
          id: payload.id,
          name: payload.name,
          owner,
          members: Array.isArray(payload.members)
            ? payload.members.map(m => ({
                userId: String(m.userId || m.email || 'anonymous'),
                email: m.email ? String(m.email) : null,
                role: normalizeRole(m.role)
              }))
            : [{ userId: sessionUser.id || sessionUser.email, email: sessionUser.email || null, role: 'owner' }]
        });
        sendJson(res, 200, { ok: true, workspace });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid workspace payload' });
      }
    });
    return;
  }

  if (req.url.startsWith('/api/workspaces/') && req.method === 'GET') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const parts = rawUrl.pathname.split('/').filter(Boolean);
    const workspaceId = decodeURIComponent(parts[2] || '');
    if (!workspaceId) {
      sendJson(res, 400, { ok: false, error: 'bad workspace route' });
      return;
    }
    const workspace = WORKSPACES.get(String(workspaceId));
    if (!workspace) {
      sendJson(res, 404, { ok: false, error: 'workspace not found' });
      return;
    }
    if (!requireWorkspaceAccess({ user: sessionUser, workspace }, 'read')) {
      sendJson(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    sendJson(res, 200, { ok: true, workspace });
    return;
  }

  if (req.url.startsWith('/api/workspaces/') && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const parts = rawUrl.pathname.split('/').filter(Boolean);
    const workspaceId = decodeURIComponent(parts[2] || '');
    const mode = parts[3];
    if (!workspaceId || !mode) {
      sendJson(res, 400, { ok: false, error: 'bad workspace route' });
      return;
    }
    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }
      try {
        const workspace = WORKSPACES.get(String(workspaceId));
        if (!workspace) return sendJson(res, 404, { ok: false, error: 'workspace not found' });
        if (!requireWorkspaceAccess({ user: sessionUser, workspace }, 'write')) {
          return sendJson(res, 403, { ok: false, error: 'forbidden' });
        }
        const payload = JSON.parse(result.body || '{}');
        if (mode === 'members') {
          const updated = addWorkspaceMember(workspaceId, payload.userId, payload.role || 'viewer', payload.email || null);
          return sendJson(res, updated ? 200 : 404, { ok: Boolean(updated), workspace: updated });
        }
        if (mode === 'share') {
          const userId = String(payload.userId || sessionUser.id || sessionUser.email || workspace.owner || 'anonymous');
          const role = normalizeUserRole(payload.role || 'viewer');
          const token = createSignedToken({ workspaceId, userId, role, exp: Date.now() + 1000 * 60 * 60 * 24 }, getReportSecret());
          const shareUrl = `http://${HOST}:${PORT}/workspace/${workspaceId}?token=${encodeURIComponent(token)}`;
          return sendJson(res, 200, { ok: true, workspaceId, userId, role, token, shareUrl });
        }
        sendJson(res, 400, { ok: false, error: 'unsupported workspace action' });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid workspace action payload' });
      }
    });
    return;
  }

  if (req.url.startsWith('/workspace/') && req.method === 'GET') {
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const parts = rawUrl.pathname.split('/').filter(Boolean);
    const workspaceId = decodeURIComponent(parts[1] || '');
    const token = rawUrl.searchParams.get('token');
    const workspace = WORKSPACES.get(String(workspaceId));
    if (!workspace) {
      res.writeHead(404, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: false, error: 'workspace not found' }));
      return;
    }
    const verified = verifySignedToken(token, getReportSecret());
    if (token && verified && verified.workspaceId === workspaceId) {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: true, workspace, role: verified.role || 'viewer' }));
      return;
    }
    if (!token) {
      res.writeHead(401, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: false, error: 'workspace token required' }));
      return;
    }
    res.writeHead(403, { 'Content-Type': 'application/json', ...cors });
    res.end(JSON.stringify({ ok: false, error: 'invalid workspace token' }));
    return;
  }

  if (req.url.startsWith('/api/publish') && req.method === 'POST') {
    const sessionUser = getRequestSession(req);
    if (!sessionUser) {
      sendJson(res, 401, { ok: false, error: 'session required' });
      return;
    }

    readBody(req, (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        sendJson(res, result && result.tooLarge ? 413 : 400, { ok: false, error: 'bad request' });
        return;
      }

      try {
        const payload = JSON.parse(result.body || '{}');
        const data = payload.payload ?? payload.data ?? payload.state ?? payload;
        const roomId = String(payload.roomId || 'default_workspace');
        const workspace = payload.workspaceId ? WORKSPACES.get(String(payload.workspaceId)) : null;
        if (payload.workspaceId && (!workspace || !requireWorkspaceAccess({ user: sessionUser, workspace }, 'write'))) {
          sendJson(res, 403, { ok: false, error: 'workspace access required' });
          return;
        }
        const rawId = typeof payload.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(payload.id) ? payload.id : null;
        const id = rawId || makePublishId();
        const secret = payload.password || payload.secret || payload.accessPassword || null;
        const sensitivity = normalizeSensitivityLabel(payload.sensitivity || payload.label || payload.classification || 'internal');
        const token = secret ? createSignedToken({ id, type: 'report', exp: Date.now() + 1000 * 60 * 60 * 24, locked: true }, getReportSecret()) : null;
        const embedToken = createSignedToken({ id, type: 'embed', exp: Date.now() + 1000 * 60 * 60 * 24 }, getReportSecret());
        const entry = {
          id,
          createdAt: new Date().toISOString(),
          payload: typeof data === 'string' ? data : JSON.stringify(data),
          meta: {
            title: payload.title || 'dashboard',
            roomId,
            workspaceId: payload.workspaceId || null,
            publishedBy: sessionUser.email || sessionUser.id,
            sensitivity
          },
          protected: Boolean(secret),
          accessPasswordHash: secret ? crypto.createHash('sha256').update(String(secret)).digest('hex') : null,
          token,
          embedToken,
          sensitivity
        };
        PUBLISHED_REPORTS.set(id, entry);
        savePublishedReportsStore();
        recordUsage('publishes', { reportId: id });
        const resolvedUrl = buildPublishUrl(id, token);
        const embedUrl = buildPublishUrl(id, token || embedToken, { embed: true });
        sendJson(res, 200, {
          ok: true,
          id,
          url: resolvedUrl,
          publicUrl: resolvedUrl,
          embedUrl,
          protected: entry.protected
        });
        writeLog('INFO', 'Published dashboard', { id, roomId: entry.meta.roomId, publishedBy: sessionUser.email || sessionUser.id, bytes: String(entry.payload).length, protected: entry.protected, sensitivity });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: 'invalid publish payload' });
      }
    });
    return;
  }

  if (req.url.startsWith('/api/publish/') && req.method === 'GET') {
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const id = decodeURIComponent(rawUrl.pathname.split('/').filter(Boolean).slice(2).join('/'));
    const providedToken = rawUrl.searchParams.get('token');
    const report = PUBLISHED_REPORTS.get(id);
    const sessionUser = getRequestSession(req);
    if (!report) {
      sendJson(res, 404, { ok: false, error: 'publish not found' });
      return;
    }
    if (report.protected) {
      const hasToken = verifyReportAccess(report, providedToken);
      const isPublisherOrOwner = Boolean(sessionUser && (sessionUser.role === 'owner' || String(sessionUser.email || sessionUser.id) === String(report.meta?.publishedBy || '')));
      if (!hasToken && !isPublisherOrOwner) {
        sendJson(res, 401, { ok: false, error: 'valid report token or authorized session required' });
        return;
      }
    }
    const effectiveUser = sessionUser || { role: 'viewer' };
    if (!requireSensitivityAccess({ user: effectiveUser, report }, 'read')) {
      sendJson(res, sessionUser ? 403 : 401, { ok: false, error: 'sensitivity policy denied access' });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      report: {
        id: report.id,
        createdAt: report.createdAt,
        payload: report.payload,
        meta: report.meta,
        protected: report.protected,
        sensitivity: report.sensitivity
      }
    });
    return;
  }

  if (req.url.startsWith('/publish/') && req.method === 'GET') {
    const rawUrl = new URL(req.url, `http://${req.headers.host || HOST}`);
    const id = decodeURIComponent(rawUrl.pathname.split('/').filter(Boolean).slice(1).join('/'));
    const report = PUBLISHED_REPORTS.get(id);
    if (!report) {
      res.writeHead(404, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: false, error: 'publish not found' }));
      return;
    }

    const providedToken = rawUrl.searchParams.get('token');
    const embedMode = rawUrl.searchParams.get('embed') === '1';
    const valid = verifyReportAccess(report, providedToken);
    const page = renderPublishedPage(id, report.payload, { valid: Boolean(valid), id, embed: embedMode });
    if (!valid) {
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', ...cors, ...SECURITY_HEADERS, 'Content-Security-Policy': HTML_CSP });
      res.end(page);
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...cors, ...SECURITY_HEADERS, 'Content-Security-Policy': HTML_CSP });
    recordUsage('reportViews', { reportId: id });
    res.end(page);
    return;
  }

  // ── Log API endpoint (client → server) ──
  if (req.url.startsWith('/api/log') && req.method === 'POST') {
    readBody(req, (err, result) => {
      if (result && result.tooLarge) {
        writeLog('WARN', 'Rejected oversized log payload');
        res.writeHead(413, { 'Content-Type': 'application/json', ...cors });
        res.end(JSON.stringify({ ok: false, error: 'payload too large' }));
        return;
      }
      if (err || !result || result.error) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...cors });
        res.end(JSON.stringify({ ok: false, error: 'bad request' }));
        return;
      }
      const body = result.body;
      try {
        const data = JSON.parse(body || '{}');
        const safe = normaliseLogPayload(data);
        if (safe.meta && safe.meta.audit) writeLog('AUDIT', safe.message, safe.meta);
        else writeLog(safe.level, safe.message, safe.meta);
      } catch (e) {
        writeLog('WARN', 'Invalid log payload', { raw: sanitiseField(body.slice(0, 200)) });
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: true }));
    });
    return;
  }

  // ── Auth verification API endpoint ──
  if (req.url.startsWith('/api/auth/google') && req.method === 'POST') {
    readBody(req, async (err, result) => {
      if (!result || result.tooLarge || result.error || err) {
        res.writeHead(result && result.tooLarge ? 413 : 400, { 'Content-Type': 'application/json', ...cors });
        res.end(JSON.stringify({ ok: false, error: 'bad request' }));
        return;
      }
      try {
        const data = JSON.parse(result.body || '{}');
        const googleToken = typeof data.credential === 'string' ? data.credential : typeof data.token === 'string' ? data.token : null;
        const validatedGoogleUser = googleToken ? await verifyGoogleIdToken(googleToken, process.env.GOOGLE_CLIENT_ID || '') : false;

        if (!validatedGoogleUser || !validatedGoogleUser.email) {
          res.writeHead(401, { 'Content-Type': 'application/json', ...cors });
          res.end(JSON.stringify({ ok: false, error: 'invalid Google credential' }));
          return;
        }

        const sessionUser = {
          id: String(validatedGoogleUser.sub || validatedGoogleUser.email),
          name: String(validatedGoogleUser.name || validatedGoogleUser.email),
          email: String(validatedGoogleUser.email),
          role: resolveServerRole(validatedGoogleUser.email),
          authProvider: 'google'
        };
        const token = createSessionToken(sessionUser, getSessionSecret());
        writeLog('AUTH', `User logged in: ${sanitiseField(sessionUser.email)}`, sessionUser);
        res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
        res.end(JSON.stringify({ ok: true, session: 'active', token, user: sessionUser }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...cors });
        res.end(JSON.stringify({ ok: false, error: 'invalid auth payload' }));
      }
    });
    return;
  }

  // SEC-1: strip query, decode URL, block null bytes, ".." and backslash traversal
  const rawPath = (req.url || '/').split('?')[0];
  let urlPath;
  try {
    urlPath = decodeURIComponent(rawPath);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain', ...cors });
    res.end('400 - Bad request');
    return;
  }
  if (urlPath.includes('\0') || urlPath.includes('..') || urlPath.includes('\\')) {
    writeLog('WARN', `403 path traversal blocked: ${sanitiseField(req.url)}`);
    res.writeHead(403, { 'Content-Type': 'text/plain', ...cors });
    res.end('403 - Forbidden');
    return;
  }

  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');

  // SEC-2: never serve dotfile state, the request logs, or other sensitive
  // directories that happen to live inside the served root (case-insensitive for Windows).
  const segments = rel.split(/[/\\]+/).filter(Boolean);
  if (segments.some(seg => {
    const lower = seg.toLowerCase();
    return DENY_SEGMENTS.has(lower) || DENY_FILES.has(lower) || lower.startsWith('.');
  })) {
    writeLog('WARN', `403 blocked path: ${sanitiseField(req.url)}`);
    res.writeHead(403, { 'Content-Type': 'text/plain', ...cors });
    res.end('403 - Forbidden');
    return;
  }

  const filePath = path.normalize(path.join(DIR, rel));

  // SEC-1: ensure resolved path stays within DIR (case-insensitive on Windows)
  const cmpFile = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
  const cmpDir = process.platform === 'win32' ? DIR.toLowerCase() : DIR;
  if (cmpFile !== cmpDir && !cmpFile.startsWith(cmpDir + path.sep)) {
    writeLog('WARN', `403 escaped root: ${sanitiseField(req.url)}`);
    res.writeHead(403, { 'Content-Type': 'text/plain', ...cors });
    res.end('403 - Forbidden');
    return;
  }

  try {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      writeLog('WARN', `404 ${sanitiseField(req.url)}`);
      res.writeHead(404, { 'Content-Type': 'text/plain', ...cors });
      res.end('404 - File not found');
      return;
    }
    const data = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType, ...cors, ...SECURITY_HEADERS, 'Cache-Control': 'no-cache' };
    if (ext === '.html') headers['Content-Security-Policy'] = HTML_CSP;
    res.writeHead(200, headers);
    res.end(data);
    writeLog('RES', `${req.method} ${sanitiseField(req.url)} → 200 (${Date.now()-start}ms)`);
  } catch (err) {
    writeLog('ERROR', `500 ${sanitiseField(req.url)}: ${err.message}`);
    res.writeHead(500, { 'Content-Type': 'text/plain', ...cors });
    res.end('500 - Server error');
  }
});

// Clients that send "Expect: 100-continue" (curl does this for bodies >1KB)
// wait for permission before uploading. Reject an oversized body here, before
// a single byte is accepted, so the cap is real rather than advisory.
server.on('checkContinue', (req, res) => {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    writeLog('WARN', `413 rejected oversized body (${declared} bytes) on ${sanitiseField(req.url)}`);
    res.writeHead(413, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'payload too large' }));
    return;
  }
  res.writeContinue();
});

server.on('upgrade', (req, socket, head) => {
  const origin = req.headers.origin;
  if (origin && origin !== ALLOWED_ORIGIN) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const url = new URL(req.url || '/', `http://${req.headers.host || HOST}`);
  if (url.pathname !== '/ws/collab') {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

loadWorkspaceStore();
loadPublishedReportsStore();
loadPolicyStore();
loadRefreshJobsStore();
loadDatasetsStore();
loadSubscriptionsStore();
loadUsageStore();

if (require.main === module) {
  startRefreshScheduler(30000);
  server.listen(PORT, HOST, () => {
    console.log(`\n🚀 DataStudio Server running at http://${HOST}:${PORT} (bound to loopback only)`);
    console.log(`📂 Serving files from: ${DIR}`);
    console.log(`📝 Logs written to: ${LOG_DIR}`);
    console.log(`🔄 Collaboration relay enabled at ws://${HOST}:${PORT}/ws/collab`);
    console.log(`\n Press Ctrl+C to stop the server\n`);
    writeLog('INFO', 'Server started', { port: PORT });
  });
}

module.exports = {
  renderPublishedPage,
  escapeHtml,
  createSignedToken,
  verifyGoogleCredential,
  verifyGoogleIdToken,
  verifySignedToken,
  createSessionToken,
  verifySessionToken,
  requireWorkspaceAccess,
  requireSensitivityAccess,
  createPolicyRule,
  requireTenantAccess,
  applyServerRLS,
  normalizeSensitivityLabel,
  normalizeRefreshInterval,
  createRefreshJob,
  scheduleRefreshJob,
  runRefreshJob,
  executeRefreshJob,
  tickRefreshJobs,
  startRefreshScheduler,
  applyIncrementalRefresh,
  isSafeReadOnlySql,
  isSafeExternalHttpUrl,
  executeDbQuery,
  queryDatasetRows,
  syncDatasetToSqlite,
  queryDatasetSqlite,
  recordUsage,
  readAuditTrail,
  createWorkspaceRecord,
  addWorkspaceMember,
  DATA_DIR,
  loadWorkspaceStore,
  saveWorkspaceStore,
  loadPublishedReportsStore,
  savePublishedReportsStore,
  loadPolicyStore,
  savePolicyStore,
  loadRefreshJobsStore,
  saveRefreshJobsStore,
  loadDatasetsStore,
  saveDatasetsStore,
  loadSubscriptionsStore,
  saveSubscriptionsStore,
  loadUsageStore,
  saveUsageStore,
  WORKSPACES,
  DATASETS,
  SUBSCRIPTIONS,
  USAGE_METRICS,
  server,
  PUBLISHED_REPORTS,
  normaliseLogPayload,
  writeLog,
  ts,
  dayStamp
};
