/* ==============================================
   DataStudio — Automated Unit Test Suite (runner.js)
   ============================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

// Mock browser globals for Node testing
global.localStorage = {
  _data: {},
  getItem(k) { return this._data[k] || null; },
  setItem(k, v) { this._data[k] = String(v); },
  removeItem(k) { delete this._data[k]; }
};

const DataManager = require('../scripts/data.js');
const { ModelManager, MeasureEvaluator } = require('../scripts/model.js');
const TransformEngine = require('../scripts/transforms.js');
const RLSManager = require('../scripts/rls.js');
global.RLSManager = RLSManager;
const PersistenceManager = require('../scripts/persistence.js');

global.window = { addEventListener() {} };
global.document = {
  documentElement: { getAttribute: () => 'dark' },
  addEventListener() {},
  getElementById() { return null; },
  querySelectorAll() { return []; }
};
const ChartEngine = require('../scripts/charts.js');
// charts.js/app.js resolve ChartEngine + DataManager as bare globals in the
// browser; mirror that for Node so explainSelectedWidget() works headlessly.
global.ChartEngine = ChartEngine;
global.DataManager = DataManager;
global.App = require('../scripts/app.js');
const App = global.App;
require('../scripts/app-visuals.js');
require('../scripts/app-data.js');

// timeintel.js talks to the browser globals DataManager / App._uid(); expose
// them for Node so the date dimension can be tested headlessly.
global.DataManager = DataManager;
global.App = {
  _uid: (() => { let n = 0; return () => 'uid-' + (++n); })(),
  _renderPage() {},
  toast() {},
};
const TimeIntel = require('../scripts/timeintel.js');
const AuthManager = require('../scripts/auth.js');
const Storage = require('../scripts/storage.js');
const ExportManager = require('../scripts/export.js');

// Async checks are collected here and awaited before the summary is printed.
const asyncChecks = [];

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  }
}

console.log('==============================================');
console.log('🚀 Running DataStudio Automated Unit Tests');
console.log('==============================================\n');

// ── Test 1: DataManager ──
console.log('📦 Testing DataManager...');
const sample = DataManager.getSampleData('sales');
assert(sample && sample.rows.length > 0, 'Sample dataset returned rows');
const src = DataManager.addSource('test_src', 'Test Sales', sample.rows);
assert(src.rowCount === sample.rows.length, 'Source registered with correct rowCount');
const filtered = DataManager.applyFilters(src.data, [{ column: 'Region', op: 'equals', value: 'North' }]);
assert(filtered.every(r => r.Region === 'North'), 'applyFilters correctly filters rows');
const grouped = DataManager.groupBy(filtered, 'Product', 'Revenue', 'sum');
assert(grouped.length > 0 && typeof grouped[0].value === 'number', 'groupBy calculates aggregated values');

console.log('\n🎨 Testing conditional formatting...');
const conditionalWidget = {
  type: 'bar',
  config: {
    xField: 'Region',
    yField: 'Revenue',
    aggFn: 'sum',
    conditionalFormatting: [
      { field: 'Revenue', op: 'greaterThan', value: 600, color: '#10b981' }
    ]
  }
};
const conditionalCfg = ChartEngine.buildConfig(conditionalWidget, sample.rows);
assert(conditionalCfg && Array.isArray(conditionalCfg.data.datasets[0].backgroundColor),
  'Chart engine builds a dataset with a colour array when formatting rules exist');
assert(conditionalCfg.data.datasets[0].backgroundColor.some(c => c === '#10b981'),
  'Conditional formatting applies the matching highlight colour to the qualifying bar');

const configContainer = {
  querySelector(sel) {
    const id = sel.replace(/^#/, '');
    const map = {
      'wf-xField': 'Region',
      'wf-yField': 'Revenue',
      'wf-aggFn': 'sum',
      'wf-conditionalFormatting': '[{"field":"Revenue","op":"greaterThan","value":600,"color":"#10b981"}]'
    };
    return { value: map[id] ?? '' };
  }
};
const uiConfig = App._collectConfig('bar', 'test_src', sample, 'wf', configContainer);
assert(Array.isArray(uiConfig.conditionalFormatting) && uiConfig.conditionalFormatting[0].color === '#10b981',
  'Widget config preserves conditional-formatting rules from the editor form');

console.log('\n🧩 Testing tooltip template support...');
const tooltipWidget = {
  type: 'bar',
  config: {
    xField: 'Region',
    yField: 'Revenue',
    aggFn: 'sum',
    tooltipTemplate: '{label}: {value}'
  }
};
const tooltipCfg = ChartEngine.buildConfig(tooltipWidget, sample.rows);
assert(tooltipCfg && tooltipCfg.options && typeof tooltipCfg.options.plugins.tooltip.callbacks.label === 'function',
  'Chart engine wires a custom tooltip label callback when a tooltip template is configured');
const tooltipText = tooltipCfg.options.plugins.tooltip.callbacks.label({ label: 'North', raw: 2500, datasetIndex: 0, dataIndex: 0 });
assert(tooltipText.includes('North') && tooltipText.includes('2500'),
  'Custom tooltip template renders the label and value in the hover text');

console.log('\n🧠 Testing explain-a-visual...');
const explanation = ChartEngine.explainVisual({
  type: 'bar',
  config: { xField: 'Region', yField: 'Revenue', aggFn: 'sum' }
}, sample.rows);
assert(typeof explanation === 'string' && /north|south|east|west/i.test(explanation) && /largest|contribution|drives|highest/i.test(explanation),
  'Chart explanation identifies the largest contributing segment and the reason it stands out');
assert(typeof App.explainSelectedWidget === 'function', 'App exposes the explain-selected-widget action');
const appInsight = App.explainSelectedWidget('widget-1', {
  state: { pages: [{ id: 'p1', widgets: [{ id: 'widget-1', type: 'bar', config: { xField: 'Region', yField: 'Revenue', aggFn: 'sum' } }] }], activeSourceId: 'sales' },
  getCurrentPage() { return this.state.pages[0]; },
  toast: (msg) => msg,
  _esc: (v) => String(v)
}, sample.rows);
assert(typeof appInsight === 'string' && /north|south|east|west/i.test(appInsight), 'App explainSelectedWidget produces a chart story using the active widget');

console.log('\n🌐 Testing API transport helpers...');
assert(typeof App._buildApiRequestConfig === 'function', 'App exposes a helper for API request configuration');
const graphqlCfg = App._buildApiRequestConfig({
  url: 'https://example.com/graphql',
  method: 'POST',
  auth: 'Bearer demo-token',
  body: 'query { sales { total } }',
  isGraphQL: true,
  path: 'data.sales'
});
assert(graphqlCfg.method === 'POST', 'GraphQL requests use POST');
assert(graphqlCfg.headers.Authorization === 'Bearer demo-token', 'Bearer auth is forwarded on the request');
assert(graphqlCfg.headers['Content-Type'] === 'application/json', 'GraphQL payloads are sent as JSON');
assert(JSON.parse(graphqlCfg.body).query.includes('sales'), 'GraphQL query text is preserved in the JSON body');
const apiKeyCfg = App._buildApiRequestConfig({
  url: 'https://example.com/items',
  method: 'GET',
  auth: 'ApiKey:X-API-Key:abc123',
  body: ''
});
assert(apiKeyCfg.headers['X-API-Key'] === 'abc123', 'API key headers are normalized for custom auth schemes');

console.log('\n📦 Testing Excel export and secure embed URLs...');
assert(typeof ExportManager.xlsx === 'function', 'ExportManager exposes an XLSX download helper');
const xlsxCapture = { fileName: '' };
global.XLSX = {
  utils: { json_to_sheet: rows => ({ rows }) },
  writeFile: (wb, fileName) => { xlsxCapture.fileName = fileName; xlsxCapture.wb = wb; }
};
const xlsxSource = DataManager.addSource('xlsx_export_test', 'Export Demo', [{ Region: 'North', Revenue: 120 }, { Region: 'South', Revenue: 90 }]);
ExportManager.xlsx('xlsx_export_test');
assert(xlsxSource && xlsxCapture.fileName.endsWith('.xlsx'), 'XLSX export downloads a workbook with an .xlsx filename');

// ── Test 2: RLSManager ──
console.log('\n🛡️ Testing RLSManager...');
RLSManager.init();
const role = RLSManager.createRole('North Region Only', [{ field: 'Region', operator: 'equals', value: 'North' }]);
RLSManager.setActiveRole(role.id);
const rlsFiltered = RLSManager.filterRows('test_src', sample.rows);
const rlsWithFilterRole = RLSManager.createRole('North Only Filter Test', [{ field: 'Region', operator: 'equals', value: 'North' }]);
RLSManager.setActiveRole(rlsWithFilterRole.id);
const rlsAndFilterRows = DataManager.applyFilters(sample.rows, [{ column: 'Product', op: 'equals', value: 'Laptop' }], 'test_src');
assert(
  rlsAndFilterRows.length > 0 && rlsAndFilterRows.every(r => r.Region === 'North' && r.Product === 'Laptop'),
  'DataManager.applyFilters preserves RLS enforcement when page/cross filters are active'
);
RLSManager.setActiveRole(null);

// ── Test 3: MeasureEvaluator ──
console.log('\n📐 Testing MeasureEvaluator & ModelManager...');
const model = ModelManager.serialise();
assert(model && Array.isArray(model.measures), 'ModelManager serialises model state');
const evaluator = new MeasureEvaluator(sample.rows, 'sales', [], ModelManager);
const sumRes = evaluator.evaluate('SUM(Revenue)');
assert(sumRes > 0, `MeasureEvaluator SUM(Revenue) returned ${sumRes}`);

// ── Test 3b: MeasureEvaluator string literals (regression) ──
// Regression: the tokenizer had no string-literal rule, so quoted text was
// rescanned as a column reference. IF(cond,"big","small") silently returned an
// array of zeros the length of the row-set instead of a scalar string.
console.log('\n🔤 Testing MeasureEvaluator string literals...');

// Truthy branch / falsy branch both return scalars, never arrays.
const bigTotal = sample.rows.reduce((a, r) => a + r.Revenue, 0);
const strTrue = evaluator.evaluate(`IF(SUM(Revenue)>${Math.floor(bigTotal / 2)},"big","small")`);
const strFalse = evaluator.evaluate(`IF(SUM(Revenue)>${bigTotal * 2},"big","small")`);
assert(strTrue === 'big', `IF with string literals returns "big" (got ${JSON.stringify(strTrue)})`);
assert(strFalse === 'small', `IF with string literals returns "small" (got ${JSON.stringify(strFalse)})`);

// The original failure mode: a bare identifier lookup produced a row-length
// array. Assert the scalar shape explicitly so this cannot regress silently.
assert(!Array.isArray(strTrue) && !Array.isArray(strFalse),
  'String-literal IF returns a scalar, not a row-length array');

// Single quotes and nesting must work too.
assert(evaluator.evaluate("IF(SUM(Revenue)>0,'yes','no')") === 'yes',
  'IF accepts single-quoted string literals');
assert(evaluator.evaluate('IF(SUM(Units)>0,IF(SUM(Revenue)>0,"hi","lo"),"none")') === 'hi',
  'Nested IF returns the inner string branch');

// Backslash escapes inside a string must survive.
assert(evaluator.evaluate('"a\\nb"') === 'a\\nb',
  'Backslash escapes are preserved literally inside string literals');
assert(evaluator.evaluate('"Esc\\"aped"') === 'Esc"aped',
  'Escaped double quote inside a string is decoded');
assert(evaluator.evaluate('""') === '',
  'Empty string literal evaluates to an empty string');

// Concatenation with `&`.
assert(evaluator.evaluate('"a" & "b"') === 'ab',
  'String concatenation with & works on two literals');
// Concatenation against a column must be element-wise (one value per row),
// not a single string joining every row together.
const colConcat = evaluator.evaluate('"P: " & Product');
assert(Array.isArray(colConcat) && colConcat.length === sample.rows.length,
  'Literal & column concatenates element-wise (one value per row)');
assert(colConcat[0] === 'P: ' + sample.rows[0].Product,
  'Element-wise concat uses the matching row value');
assert(colConcat[1] === 'P: ' + sample.rows[1].Product,
  'Element-wise concat stays aligned with the source rows');

// Categorical columns must keep their text, so DISTINCTCOUNT is correct.
// Regression: text columns were coerced with Number(v) || 0, collapsing every
// distinct category to 0 and making DISTINCTCOUNT(Product) return 1.
const distinctProducts = new Set(sample.rows.map(r => r.Product)).size;
assert(evaluator.evaluate('DISTINCTCOUNT(Product)') === distinctProducts,
  `DISTINCTCOUNT(Product) returns ${distinctProducts}, not 1`);
assert(evaluator.evaluate('DISTINCTCOUNT(Region)') === 4,
  'DISTINCTCOUNT(Region) returns 4');

// Malformed input must throw loudly rather than returning a plausible-looking
// partial result.
assert((() => { try { evaluator.evaluate('"unterminated'); return false; } catch { return true; } })(),
  'Unterminated string literal throws instead of returning garbage');
assert((() => { try { evaluator.evaluate('IF(1=1,"a",)'); return false; } catch { return true; } })(),
  'Malformed argument list throws instead of returning garbage');

// Numeric behaviour must be unchanged by the tokenizer changes.
assert(evaluator.evaluate('COUNTROWS()') === sample.rows.length,
  'COUNTROWS still returns the full row count');
assert(evaluator.evaluate('IF(SUM(Revenue)>0,1,0)') === 1,
  'Numeric IF still returns 1');
assert(Math.abs(evaluator.evaluate('DIVIDE(SUM(Profit),SUM(Revenue))*100')) > 0,
  'DIVIDE over numeric columns still computes a percentage');
assert(evaluator.evaluate('IF(SUM(Revenue)>999999999999,1,0)') === 0,
  'Numeric comparison false-branch still returns 0');

// ── Forecasting regression: trend detection should project future values in the
// direction of a consistent series. This is one of the remaining AI/analytics gaps.
console.log('\n📈 Testing time-series forecasting...');
const forecastRows = [
  { Date: '2025-01-01', Revenue: 10 },
  { Date: '2025-01-02', Revenue: 20 },
  { Date: '2025-01-03', Revenue: 30 },
  { Date: '2025-01-04', Revenue: 40 },
  { Date: '2025-01-05', Revenue: 50 },
];
const forecast = TimeIntel.forecast(forecastRows, 'Date', 'Revenue', 3);
assert(forecast && Array.isArray(forecast.series) && forecast.series.length === 3 && forecast.nextValue > forecast.lastValue,
  'forecast predicts a rising trend from a steadily increasing series');

// ── Test 3c: TimeIntel date dimension (timezone regression) ──
// Regression: generateDateTable parsed date-only strings as UTC midnight,
// rebuilt the date with local getters, then emitted d.toISOString() (UTC
// again). East of UTC every generated day shifted back one (2025-03-20 ->
// 2025-03-19), silently corrupting YTD/QTD/YoY window boundaries. These
// assertions pin the calendar day under several forced timezones.
console.log('\n📅 Testing TimeIntel date dimension...');
DataManager.addSource('time_src', 'Time Sales', [
  { OrderDate: '2025-03-01', Amount: 30 },
  { OrderDate: '2025-01-15', Amount: 10 },
  { OrderDate: '2025-02-28', Amount: 20 },
]);
const dim = TimeIntel.generateDateTable('time_src', 'OrderDate');
assert(dim && Array.isArray(dim.data) && dim.data.length > 0, 'generateDateTable returns a populated table');

// Build the expected contiguous calendar range from local midnights and compare
// every single row, so a one-day shift or a dropped/duplicated day fails.
const expectedDays = (() => {
  const out = [];
  const p = n => String(n).padStart(2, '0');
  const d = new Date(2025, 0, 15);   // 2025-01-15 local
  const end = new Date(2025, 2, 1);  // 2025-03-01 local
  while (d.getTime() <= end.getTime()) {
    out.push(d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()));
    d.setDate(d.getDate() + 1);
  }
  return out;
})();
assert(dim.data[0].Date === '2025-01-15',
  `DimDate starts on the real first day (got ${dim.data[0].Date}, expected 2025-01-15)`);
assert(dim.data[dim.data.length - 1].Date === '2025-03-01',
  `DimDate ends on the real last day (got ${dim.data[dim.data.length - 1].Date}, expected 2025-03-01)`);
assert(dim.data.length === expectedDays.length,
  `DimDate contains no dropped/duplicated days (got ${dim.data.length}, expected ${expectedDays.length})`);
assert(dim.data.every((r, i) => r.Date === expectedDays[i]),
  'Every generated DimDate row is on the correct calendar day with no off-by-one');

// Derived fields must use the same corrected local date.
const jan15 = dim.data.find(r => r.Date === '2025-01-15');
const mar01 = dim.data.find(r => r.Date === '2025-03-01');
assert(jan15 && jan15.Year === 2025 && jan15.MonthNo === 1 && jan15.Month === 'Jan' && jan15.Quarter === 'Q1',
  'DimDate Year/Month/Quarter match the corrected date');
assert(jan15 && jan15.DayOfWeek === 'Wed' && jan15.IsWeekend === 0, '2025-01-15 resolves to Wednesday (not weekend)');
assert(mar01 && mar01.DayOfWeek === 'Sat' && mar01.IsWeekend === 1, '2025-03-01 resolves to Saturday (weekend)');

// A date with an explicit local midnight time and no zone must stay on its
// day rather than leaking into the previous one.
assert(TimeIntel._isoDate(TimeIntel._normalizeDate('2025-01-15T00:00:00')) === '2025-01-15',
  'Explicit local-midnight timestamp preserves the calendar day');

// Timezone independence: rebuild in child processes under TZs east, west and
// offset-by-half-hour from UTC. 2025-01-15..2025-12-31 inclusive is 351 days.
const tzProbe = [
  `const DataManager = require(${JSON.stringify(path.join(__dirname, '..', 'scripts', 'data.js'))});`,
  `global.DataManager = DataManager;`,
  `global.App = { _uid: () => 'tz' };`,
  `const TimeIntel = require(${JSON.stringify(path.join(__dirname, '..', 'scripts', 'timeintel.js'))});`,
  `DataManager.addSource('tz_src', 'TZ', [{ D: '2025-03-20' }, { D: '2025-01-15' }, { D: '2025-12-31' }]);`,
  `const t = TimeIntel.generateDateTable('tz_src', 'D');`,
  `process.stdout.write(JSON.stringify({ first: t.data[0].Date, last: t.data[t.data.length - 1].Date, len: t.data.length }));`,
].join('\n');
const tzFailures = [];
for (const tz of ['Asia/Calcutta', 'Asia/Kathmandu', 'America/New_York', 'Pacific/Kiritimati', 'UTC']) {
  try {
    const raw = execFileSync(process.execPath, ['-e', tzProbe], {
      env: { ...process.env, TZ: tz }, encoding: 'utf8'
    });
    const r = JSON.parse(raw);
    if (r.first !== '2025-01-15' || r.last !== '2025-12-31' || r.len !== 351) tzFailures.push(`${tz}=${raw}`);
  } catch (e) {
    tzFailures.push(`${tz}=\u2717 ${String(e.message).split('\n')[0]}`);
  }
}
assert(tzFailures.length === 0,
  `DimDate calendar days hold in every timezone${tzFailures.length ? ' (failed: ' + tzFailures.join(', ') + ')' : ' (5 TZs checked)'}`);

// ── Test 4: TransformEngine ──
console.log('\n⚡ Testing TransformEngine...');
// Regression: this step used to pass `column` (singular) while _dedupe reads
// `step.columns`, so it deduped on the whole row and matched every row. The old
// assertion (`length <= rows.length`) was a tautology that passed even if
// _dedupe were the identity function. Assert the real collapse (240 -> 4).
const transformed = TransformEngine.apply([{ op: 'dedupe', columns: ['Region'] }], sample.rows);
assert(transformed.length === 4 && new Set(transformed.map(r => r.Region)).size === 4,
  `TransformEngine dedupe on ['Region'] collapses ${sample.rows.length} rows to 4 regions (got ${transformed.length})`);

// merge: left/right join keyed on a column.
DataManager.addSource('tf_left', 'Left', [{ K: 'a', L: 1 }, { K: 'b', L: 2 }, { K: 'c', L: 3 }]);
DataManager.addSource('tf_right', 'Right', [{ K: 'a', R: 10 }, { K: 'b', R: 20 }]);
const leftData = DataManager.getSource('tf_left').data;
const mergedLeft = TransformEngine.apply(
  [{ op: 'merge', rightSource: 'tf_right', leftKey: 'K', rightKey: 'K', join: 'left' }], leftData);
assert(mergedLeft.length === 3 && mergedLeft[0].R === 10 && mergedLeft[1].R === 20 && mergedLeft[2].R === undefined,
  'TransformEngine merge (left join) keeps unmatched left rows');
const mergedInner = TransformEngine.apply(
  [{ op: 'merge', rightSource: 'tf_right', leftKey: 'K', rightKey: 'K', join: 'inner' }], leftData);
assert(mergedInner.length === 2 && mergedInner.every(r => r.R !== undefined),
  'TransformEngine merge (inner join) drops unmatched left rows');

// append: union of two sources.
const appended = TransformEngine.apply([{ op: 'append', rightSource: 'tf_right' }], leftData);
assert(appended.length === 5, 'TransformEngine append unions both sources (3 + 2)');

// pivot: index x columns aggregated on a value, checked against a manual sum.
const pivoted = TransformEngine.apply(
  [{ op: 'pivot', index: 'Region', columns: 'Product', values: 'Revenue', agg: 'sum' }], sample.rows);
const northLaptop = sample.rows
  .filter(r => r.Region === 'North' && r.Product === 'Laptop')
  .reduce((a, r) => a + Number(r.Revenue), 0);
const pivotCell = pivoted.find(r => r.Region === 'North' && r.Product === 'Laptop');
assert(pivoted.length === 20 && pivotCell && pivotCell['Revenue_sum'] === northLaptop,
  `TransformEngine pivot aggregates 4x5 cells and matches the manual sum (${northLaptop})`);

// ── Test 4b: AuthManager JWT decoding ──
console.log('\n🔑 Testing AuthManager JWT decoding...');
const jwtPayload = { sub: '12345', email: 'analyst@example.com', name: 'Analyst' };
const jwtToken = 'hdr.' + Buffer.from(JSON.stringify(jwtPayload)).toString('base64url') + '.sig';
const decoded = AuthManager._parseJwt(jwtToken);
assert(decoded && decoded.email === 'analyst@example.com' && decoded.sub === '12345',
  'AuthManager._parseJwt decodes the payload from a base64url token');
assert(AuthManager._parseJwt('not-a-jwt') === null,
  'AuthManager._parseJwt returns null (never throws) on a malformed token');

// ── Test 6: Storage round-trip (localStorage fallback) ──
console.log('\n💾 Testing Storage round-trip...');
asyncChecks.push(async () => {
  await Storage.set('runner_key', { ok: 1, nested: { n: 2 } });
  const v = await Storage.get('runner_key');
  assert(v && v.ok === 1 && v.nested && v.nested.n === 2,
    'Storage.set/get round-trips a nested object through the fallback');
  await Storage.del('runner_key');
  assert((await Storage.get('runner_key')) === undefined, 'Storage.del removes the key');
});

// ── Test 5: PersistenceManager secret sanitisation (HIGH-1) ──
console.log('\n🔐 Testing share-payload secret sanitisation (HIGH-1)...');
const dirtySettings = {
  aiProvider: 'gemini',
  aiApiKey: 'SUPER-SECRET-KEY-123',
  googleClientSecret: 'client-secret-abc',
  someToken: 'token-xyz',
  vaultPassword: 'hunter2',
  userAuth: 'auth-stuff',
  aiKeyring: 'false-positive-ok',
  defaultWidgetSize: 'medium'
};
const clean = PersistenceManager._sanitizeShareableSettings(dirtySettings);
assert(clean.aiApiKey === undefined, 'aiApiKey stripped from shareable settings');
assert(
  clean.googleClientSecret === undefined && clean.someToken === undefined &&
  clean.vaultPassword === undefined && clean.userAuth === undefined,
  'token/secret/password/credential/auth-named keys stripped (fail closed)'
);
assert(clean.aiProvider === 'gemini' && clean.defaultWidgetSize === 'medium', 'harmless settings survive sanitisation');
assert(!JSON.stringify(clean).includes('SUPER-SECRET-KEY-123'), 'sanitised settings serialise without any secret value');

const fakeDataManager = { serialise: () => ({ src1: { id: 'src1', name: 'S', columns: [], types: {}, rowCount: 0, data: [] } }) };
const sharePayload = PersistenceManager._buildSharePayload(
  { pages: [], currentPageId: null, activeSourceId: null, theme: 'dark', settings: dirtySettings, bookmarks: [] },
  fakeDataManager
);
const flatPayload = JSON.stringify(sharePayload);
assert(!flatPayload.includes('SUPER-SECRET-KEY-123') && !flatPayload.includes('client-secret-abc'), 'full share payload (share + publish path) contains no secrets');
assert(sharePayload.state.settings.aiProvider === 'gemini', 'share payload still carries non-secret preferences');

console.log('\n🌐 Testing published report redirect page...');
const serverModule = require('../server.js');
const publishedRedirect = serverModule.renderPublishedPage('pub_test_123', 'rZm9v', { valid: true, id: 'pub_test_123' });
assert(typeof publishedRedirect === 'string' && publishedRedirect.includes('/index.html#dash=') && publishedRedirect.includes('rZm9v'), 'published report page redirects to the dashboard loader with the stored share payload');
const signed = serverModule.createSignedToken({ id: 'pub_test_123' }, 'demo-secret');
assert(serverModule.verifySignedToken(signed, 'demo-secret') && serverModule.verifySignedToken(signed, 'wrong-secret') === false, 'published report tokens are signed and verified with a shared secret');
const embedToken = serverModule.createSignedToken({ id: 'pub_test_123', type: 'embed' }, 'demo-secret');
assert(serverModule.verifySignedToken(embedToken, 'demo-secret') && serverModule.verifySignedToken(embedToken, 'wrong-secret') === false, 'embed tokens are signed and fail closed when the shared secret does not match');
assert(serverModule.normalizeSensitivityLabel('Confidential') === 'confidential', 'sensitivity tags are normalized to a safe enum');
assert(Array.isArray(serverModule.readAuditTrail(10)), 'audit log reader returns a list of recent server events');

console.log('\n🏢 Testing workspace persistence and role tokens...');
const created = serverModule.createWorkspaceRecord({ id: 'ws_test_1', name: 'Finance Ops', owner: 'alice' });
assert(created && created.name === 'Finance Ops' && created.members.some(m => m.userId === 'alice' && m.role === 'owner'), 'workspace records persist owner metadata and role membership');
const updated = serverModule.addWorkspaceMember('ws_test_1', 'bob', 'editor');
assert(updated && updated.members.some(m => m.userId === 'bob' && m.role === 'editor'), 'workspace member roles are persisted and updated');
const workspaceToken = serverModule.createSignedToken({ workspaceId: 'ws_test_1', userId: 'bob', role: 'editor' }, 'demo-secret');
const tokenPayload = serverModule.verifySignedToken(workspaceToken, 'demo-secret');
assert(tokenPayload && tokenPayload.workspaceId === 'ws_test_1' && tokenPayload.role === 'editor', 'workspace tokens carry signed role metadata');

console.log('\n�️ Testing sensitivity-based report access enforcement...');
assert(serverModule.requireSensitivityAccess({ user: { id: 'user_99', role: 'viewer' }, report: { sensitivity: 'confidential' } }) === false, 'viewers cannot read confidential reports');
assert(serverModule.requireSensitivityAccess({ user: { id: 'user_42', role: 'owner' }, report: { sensitivity: 'confidential' } }) === true, 'owners can read confidential reports');
assert(serverModule.requireSensitivityAccess({ user: { id: 'user_99', role: 'viewer' }, report: { sensitivity: 'internal' } }) === true, 'viewers can read internal reports');

console.log('\n�🔐 Testing server-side auth sessions and RBAC...');
const authLogin = serverModule.createSessionToken({ id: 'user_42', email: 'alice@example.com', name: 'Alice', role: 'owner' }, 'demo-secret');
const authPayload = serverModule.verifySessionToken(authLogin, 'demo-secret');
assert(authPayload && authPayload.email === 'alice@example.com' && authPayload.role === 'owner', 'server session tokens carry signed user identity and role');
assert(serverModule.requireWorkspaceAccess({ user: { id: 'user_42', role: 'owner' }, workspace: { owner: 'alice@example.com', members: [{ userId: 'user_42', role: 'owner' }] } }, 'read'), 'owner can read their own workspace');
assert(serverModule.requireWorkspaceAccess({ user: { id: 'user_99', role: 'viewer' }, workspace: { owner: 'alice@example.com', members: [{ userId: 'user_99', role: 'viewer' }] } }, 'read'), 'member with viewer role can read a workspace');
assert(serverModule.requireWorkspaceAccess({ user: { id: 'user_99', role: 'viewer' }, workspace: { owner: 'alice@example.com', members: [{ userId: 'user_99', role: 'viewer' }] } }, 'write') === false, 'viewer role cannot write to a workspace');
assert(serverModule.verifySignedToken('abc', 'demo-secret') === false, 'malformed signed tokens fail closed without throwing');
assert(serverModule.verifySignedToken('not.a.valid.token', 'demo-secret') === false, 'invalid signed tokens are rejected');
const expiredToken = serverModule.createSignedToken({ id: 'exp_1', exp: Date.now() - 1000 }, 'demo-secret');
assert(serverModule.verifySignedToken(expiredToken, 'demo-secret') === false, 'expired signed tokens are rejected');
assert(
  serverModule.requireWorkspaceAccess({ user: { id: 'outsider_owner', role: 'owner' }, workspace: { owner: 'alice@example.com', members: [{ userId: 'alice@example.com', role: 'owner' }] } }, 'read') === false,
  'non-members cannot access workspaces even with global owner role'
);
const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const googleHeader = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-k1' })).toString('base64url');
const futureExp = Math.floor((Date.now() + 60 * 60 * 1000) / 1000);
const googlePayload = Buffer.from(JSON.stringify({ sub: 'google-123', email: 'alice@google.com', aud: 'test-client', iss: 'https://accounts.google.com', exp: futureExp })).toString('base64url');
const googleSig = crypto.sign('RSA-SHA256', Buffer.from(`${googleHeader}.${googlePayload}`), rsaPriv).toString('base64url');
const googleToken = `${googleHeader}.${googlePayload}.${googleSig}`;
assert(
  serverModule.verifyGoogleCredential(googleToken, 'test-client', { publicKey: rsaPub }) &&
  serverModule.verifyGoogleCredential(googleToken, 'test-client', { publicKey: rsaPub }).email === 'alice@google.com',
  'Google ID tokens with valid RS256 signature are accepted'
);
assert(serverModule.verifyGoogleCredential(`${googleHeader}.${googlePayload}.fake-sig`, 'test-client', { publicKey: rsaPub }) === false, 'Google ID tokens with forged signatures are rejected');
assert(serverModule.verifyGoogleCredential(googleToken, 'test-client') === false, 'Google ID tokens without a verification key fail closed');
assert(serverModule.verifyGoogleCredential('not-a-jwt') === false, 'non-JWT strings are rejected by Google auth validation');

console.log('\n🧪 Testing log payload sanitization...');
const cleanedLog = serverModule.normaliseLogPayload({
  level: 'INFO',
  message: 'User logged in\n<script>alert(1)</script> alice@example.com',
  meta: { email: 'alice@example.com', audit: true, route: '/api/log', note: 'ok' }
});
assert(cleanedLog.level === 'INFO' && !cleanedLog.message.includes('\n') && !cleanedLog.message.includes('<script>') && !cleanedLog.message.includes('alice@example.com'), 'log payload strips line breaks, HTML, and email addresses from server logs');
assert(cleanedLog.meta && cleanedLog.meta.email === '[redacted]' && cleanedLog.meta.route === '/api/log', 'log metadata preserves safe keys and redacts PII');

console.log('\n🔄 Testing refresh service and incremental refresh...');
const refreshJob = serverModule.createRefreshJob({
  id: 'job_refresh_1',
  sourceId: 'sales',
  intervalMs: 60000,
  enabled: true,
  incremental: true,
  cursor: '2025-01-01'
});
assert(refreshJob && refreshJob.sourceId === 'sales' && refreshJob.intervalMs === 60000 && refreshJob.enabled === true,
  'refresh job creation stores source, cadence, and active state');
const deltaRows = serverModule.applyIncrementalRefresh([
  { id: 1, ts: '2025-01-01', value: 10 },
  { id: 2, ts: '2025-01-02', value: 20 },
  { id: 3, ts: '2025-01-03', value: 30 }
], {
  cursor: '2025-01-01',
  key: 'ts',
  mode: 'append'
});
assert(deltaRows.length === 2 && deltaRows.every(r => r.ts !== '2025-01-01'),
  'incremental refresh keeps only rows newer than the saved cursor');
assert(serverModule.normalizeRefreshInterval('5m') === 300000, 'schedule parser converts human-readable intervals into milliseconds');
const scheduled = serverModule.scheduleRefreshJob('job_refresh_1', { intervalMs: 60000, onRun: () => ({ count: 2 }) });
assert(scheduled && scheduled.nextRunAt && scheduled.nextRunAt > Date.now(), 'refresh scheduler assigns a future run time');
const executed = serverModule.runRefreshJob('job_refresh_1', {
  rows: [
    { id: 2, ts: '2025-01-02', value: 20 },
    { id: 3, ts: '2025-01-03', value: 30 }
  ],
  key: 'ts',
  cursor: '2025-01-01',
  mode: 'append'
});
assert(executed && executed.rows && executed.rows.length === 2 && executed.cursor === '2025-01-03',
  'server refresh runner executes rows and advances the cursor');

console.log('\n🛡️ Testing server-enforced RLS policies...');
const tenantRows = [
  { Region: 'North', Revenue: 100, Tenant: 'alpha' },
  { Region: 'South', Revenue: 200, Tenant: 'beta' },
  { Region: 'North', Revenue: 330, Tenant: 'alpha' }
];
const policy = serverModule.createPolicyRule({
  name: 'alpha region access',
  role: 'viewer',
  source: 'sales',
  field: 'Tenant',
  operator: 'equals',
  value: 'alpha'
});
const policyFiltered = serverModule.applyServerRLS(tenantRows, {
  sourceId: 'sales',
  user: { role: 'viewer', email: 'analyst@example.com' },
  rules: [policy]
});
assert(policyFiltered.length === 2 && policyFiltered.every(r => r.Tenant === 'alpha'),
  'server policy filter keeps only the caller-approved tenant rows');
assert(serverModule.requireTenantAccess({ user: { role: 'viewer' }, tenant: 'beta' }) === false,
  'tenant policy denies non-matching tenant access');
assert(serverModule.requireTenantAccess({ user: null, tenant: 'alpha' }) === false,
  'tenant policy fails closed when user is missing');
assert(serverModule.requireTenantAccess({ user: { role: 'owner' }, tenant: 'beta' }) === true,
  'owners retain tenant-level access for admin override');
const missingFieldRows = [{ Region: 'North' }, { Region: 'North', Tenant: 'alpha' }];
const closedPolicy = serverModule.applyServerRLS(missingFieldRows, {
  sourceId: 'sales',
  user: { role: 'viewer', email: 'analyst@example.com' },
  rules: [policy]
});
assert(closedPolicy.length === 1 && closedPolicy[0].Tenant === 'alpha',
  'server RLS fails closed when the policy field is missing on a row');
const ownerBypassCheck = serverModule.applyServerRLS(tenantRows, {
  sourceId: 'sales',
  user: { role: 'owner', email: 'boss@example.com' },
  rules: [policy]
});
assert(ownerBypassCheck.length === tenantRows.length,
  'viewer-scoped RLS policy does not restrict owner role');

console.log('\n🧠 Testing natural-language chart intents...');
const chatApp = { _esc: (v) => String(v) };
global.App = chatApp;
delete require.cache[require.resolve('../scripts/app-share.js')];
require('../scripts/app-share.js');
const nlSource = {
  name: 'Sales',
  columns: ['Region', 'Revenue', 'Profit', 'Product', 'Month'],
  types: { Region: 'string', Revenue: 'number', Profit: 'number', Product: 'string', Month: 'string' },
  data: [
    { Region: 'North', Revenue: 120, Profit: 30, Product: 'Laptop', Month: 'Jan' },
    { Region: 'South', Revenue: 80, Profit: 20, Product: 'Laptop', Month: 'Jan' },
    { Region: 'North', Revenue: 90, Profit: 25, Product: 'Tablet', Month: 'Feb' },
  ]
};
const nlReply = global.App.generateChatResponse('show revenue by region', [], nlSource);
assert(/region/i.test(nlReply) && /north|south/i.test(nlReply) && /revenue/i.test(nlReply), 'natural-language request identifies a metric and grouping field');
const nlIntent = global.App._parseNaturalLanguageChartIntent('show revenue by region', nlSource);
assert(nlIntent && nlIntent.metricField === 'Revenue' && nlIntent.groupField === 'Region' && nlIntent.chartType === 'bar', 'natural-language parser exposes a chart-ready metric/group/chart type');
const nlAliasIntent = global.App._parseNaturalLanguageChartIntent('show total sales by month', nlSource);
assert(nlAliasIntent && nlAliasIntent.metricField === 'Revenue' && nlAliasIntent.groupField === 'Month' && nlAliasIntent.agg === 'sum', 'natural-language alias parser resolves sales to the numeric revenue field');
const nlAvgIntent = global.App._parseNaturalLanguageChartIntent('show average profit by month', nlSource);
assert(nlAvgIntent && nlAvgIntent.metricField === 'Profit' && nlAvgIntent.groupField === 'Month' && nlAvgIntent.agg === 'average', 'natural-language average parser resolves profit aliases and grouping fields');
const chartApp = {
  _esc: (v) => String(v),
  state: { pages: [{ id: 'p1', name: 'Page 1', widgets: [] }], currentPageId: 'p1', activeSourceId: 'sales' },
  getCurrentPage() { return this.state.pages[0]; },
  _uid() { return 'widget-' + this.state.pages[0].widgets.length; },
  _defaultSize() { return { w: 6, h: 5 }; },
  saveState() {},
  _renderPage() {},
};
global.App = chartApp;
delete require.cache[require.resolve('../scripts/app-share.js')];
require('../scripts/app-share.js');
const chartWidget = chartApp._applyNaturalLanguageChartIntent('show revenue by region', { ...nlSource, id: 'sales' });
assert(chartWidget && chartWidget.type === 'bar' && chartWidget.title === 'Revenue by Region', 'natural-language prompt creates a chart widget on the current page');
const nlAverage = global.App.generateChatResponse('what is the average revenue', [], nlSource);
assert(/average/i.test(nlAverage) && /revenue/i.test(nlAverage), 'natural-language average request returns a numeric summary');

console.log('\n🔐 Testing vault-only AI key storage...');
const freshVault = () => {
  delete require.cache[require.resolve('../scripts/vault.js')];
  return require('../scripts/vault.js');
};
const vault = freshVault();
global.SecretsVault = vault;
delete require.cache[require.resolve('../scripts/app-auth.js')];
const aiApp = { state: { settings: { aiProvider: 'gemini', aiApiKey: '' } } };
global.App = aiApp;
require('../scripts/app-auth.js');
const runVaultAiTest = async () => {
  const store = global.localStorage;
  const fresh = freshVault();
  global.SecretsVault = fresh;
  store._data = {};
  fresh.lock();
  await fresh.init('ai-vault-pass');
  await aiApp._saveAiApiKey('sk-test-vault-key');
  assert(aiApp.state.settings.aiApiKey === '', 'AI key is cleared from the in-memory settings object after being saved to the vault');
  const stored = JSON.stringify(JSON.parse(store.getItem(fresh.STORE) || '{}'));
  assert(!stored.includes('sk-test-vault-key'), 'AI key is not persisted in the vault payload in plain text');
  const key = await aiApp._getAiApiKey();
  assert(key === 'sk-test-vault-key', 'AI key is read back from the vault for active use');
};

// ── Test 7: app.js feature-module split (inventory) ──
// The split moved methods out of app.js into feature modules that do
// `Object.assign(App, {...})`. Prove headlessly that every moved member still
// lands on App exactly once and that app.js no longer defines any of them.
console.log('\n🧩 Testing app.js feature-module split...');
const APP_MODULES = [
    'app-filters',
    'app-measures',
    'app-visuals',
    'app-share',
    'app-auth',
    'app-data',
  ];
const MOVED_MEMBERS = [
    '_renderFilters',
    '_addFilter',
    '_editFilter',
    '_removeFilter',
    'toggleCrossFilter',
    'clearCrossFilters',
    'drillDown',
    'resetDrill',
    '_renderDrillBreadcrumb',
    '_activeFilters',
    '_renderCrossFilterBar',
    'openFilterModal',
    '_renderModel',
    'openModelModal',
    '_populateModelSelects',
    '_renderModelModal',
    '_bindModelModal',
    '_bindTransforms',
    '_bindTimeIntel',
    '_openInsights',
    '_addPage',
    '_deletePage',
    '_renamePage',
    'getCurrentPage',
    '_switchPage',
    '_renderTabs',
    '_renderPage',
    '_renderOtherWidgets',
    '_renderVizPanel',
    '_refreshVizBodies',
    'openWidgetModal',
    '_defaultSize',
    '_collectConfig',
    '_buildFieldInputs',
    '_cardinalityHint',
    '_addWidgetDirect',
    '_updatePreview',
    'deleteWidget',
    '_compactWidgets',
    'quickBookmarkWidget',
    'exportWidgetData',
    '_presentIdx',
    '_bindPresentation',
    '_enterPresentation',
    '_exitPresentation',
    '_navigatePresentation',
    '_showSlide',
    '_refreshTimer',
    '_openRefreshModal',
    '_bindRefreshEvents',
    '_triggerRefresh',
    '_autoArrangeWidgets',
    'openShareModal',
    'generateShareLink',
    'openPublishModal',
    'publishDashboard',
    '_loadFromShareHash',
    'openChatModal',
    'closeChatModal',
    'sendChatMessage',
    '_parseNaturalLanguageChartIntent',
    '_buildNaturalLanguageChartIntent',
    '_applyNaturalLanguageChartIntent',
    'generateChatResponse',
    '_openBookmarkModal',
    '_captureBookmark',
    '_renderBookmarkList',
    '_renderBookmarkBar',
    '_applyBookmark',
    '_deleteBookmark',
    '_bindBookmarks',
    '_getAiApiKey',
    '_saveAiApiKey',
    '_openSettings',
    '_lockReport',
    '_openVault',
    '_bindVault',
    '_openConnectionsModal',
    '_renderConnections',
    'openDataModal',
    '_bindFileUpload',
    '_showFilePreview',
    '_normalizeApiAuth',
    '_buildApiRequestConfig',
    '_bindAPISource',
    '_bindDBSource',
    '_activeStreams',
    '_bindStreamSource',
    'drillThrough',
    'drillThroughBack',
    'openDrillThroughModal',
    '_commentAuthor',
    'openCommentsModal',
    '_renderComments',
    'addComment',
    'resolveComment',
    'deleteComment',
  ];
const splitApp = {};
global.App = splitApp;
let attachedMembers = 0;
APP_MODULES.forEach((f) => {
  const abs = path.join(__dirname, '..', 'scripts', f + '.js');
  delete require.cache[require.resolve(abs)];
  const before = Object.keys(splitApp).length;
  require(abs);
  const added = Object.keys(splitApp).length - before;
  assert(added > 0, f + '.js attaches methods to App (' + added + ' members)');
  attachedMembers += added;
});
assert(attachedMembers === MOVED_MEMBERS.length,
  'all ' + MOVED_MEMBERS.length + ' split-out members attach via modules (got ' + attachedMembers + ')');
assert(MOVED_MEMBERS.every((n) => typeof splitApp[n] !== 'undefined'), 'no member lost in the split');
assert(MOVED_MEMBERS.length === 97 && new Set(MOVED_MEMBERS).size === 97,
  'split-out inventory is 97 distinct members');

// app.js core must define only core members (parse the App object literal).
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'app.js'), 'utf8');
const appBody = appSrc.slice(appSrc.indexOf('\n', appSrc.indexOf('const App = {')) + 1);
const appBodyOnly = appBody.slice(0, appBody.indexOf('\n};'));
const coreDefined = appBodyOnly.split('\n')
  .filter((l) => /^  (?:async\s+|get\s+|set\s+)?[A-Za-z_$][A-Za-z0-9_$]*\s*[(:]/.test(l))
  .map((l) => l.trim().match(/^(?:async\s+|get\s+|set\s+)?([A-Za-z_$][A-Za-z0-9_$]*)/)[1]);
assert(coreDefined.length === 28,
  'app.js core defines only the 28 core members (got ' + coreDefined.length + ')');
const leaked = coreDefined.filter((n) => MOVED_MEMBERS.includes(n));
assert(leaked.length === 0,
  'app.js no longer defines any split-out member' + (leaked.length ? ' (leaked: ' + leaked.join(', ') + ')' : ''));

/* ============================================================
   HIGH-A regression: HTML escaping on every untrusted render path.
   A share/import payload is fully attacker-controlled, so source
   names, column names, filter values and page/widget ids must be
   escaped before reaching innerHTML.
   ============================================================ */
console.log('\n🛡️  Testing XSS escaping (HIGH-A)...');

// Pull the canonical escaper off a bare App (app.js touches window at load,
// so it is parsed here rather than require()d - same technique as above).
const escApp = { _escHtml(s) { return this._esc(s); } };
(function () {
  const m = appSrc.match(/  _esc\(str\) \{[\s\S]*?\n  \},/);
  assert(!!m, '_esc() is defined in app.js');
  // Turn the captured method shorthand into an evaluatable object literal.
  if (m) escApp._esc = eval('({' + m[0].trim().replace(/,\s*$/, '') + '})._esc');
})();

const XSS = '<img src=x onerror="window.__pwned=1">';
const esc = escApp._esc;
assert(esc(XSS).indexOf('<img') === -1, '_esc neutralises a raw <img> tag');
assert(esc(XSS).indexOf('onerror=') === -1 || esc(XSS).indexOf('"') === -1,
  '_esc neutralises attribute-breaking quotes');
assert(esc('a"b\'c&d<e>f').indexOf('&quot;') !== -1, '_esc escapes double quotes');
assert(esc("a'b").indexOf('&#39;') !== -1, '_esc escapes single quotes');
assert(esc('a&b').indexOf('&amp;') !== -1, '_esc escapes ampersands');
assert(esc(XSS).indexOf('&lt;img') !== -1, '_esc keeps the payload visible as inert text');
assert(esc(123) === '123' && esc(true) === 'true', '_esc handles non-string input');
assert(esc(null) === 'null' && esc(undefined) === 'undefined', '_esc handles null/undefined');

// Every render path that receives untrusted data must route through the escaper.
const RENDER_SINKS = [
  ['scripts/app.js', '_renderSources source name', /_esc\(s\.name\)/],
  ['scripts/app.js', '_renderSources source id', /_esc\(s\.id\)/],
  ['scripts/app.js', '_renderFields column name', /_esc\(col\)/],
  ['scripts/app-visuals.js', '_renderTabs page id', /_esc\(p\.id\)/],
  ['scripts/app-visuals.js', '_renderTabs page name', /_esc\(p\.name\)/],
  ['scripts/app.js', 'import filename', /_esc\(file\.name\)/],
  ['scripts/app-filters.js', 'filter chip value', /_esc\(f\.value\)/],
  ['scripts/app-filters.js', 'filter chip column', /_esc\(f\.column\)/],
  ['scripts/app-filters.js', 'cross-filter chip', /_esc\(cf\.value\)/],
  ['scripts/app-filters.js', 'drill breadcrumb', /_esc\(p\)/],
  ['scripts/app-data.js', 'file preview cells', /_esc\(r\[c\]\?\?''\)/],
  ['scripts/app-data.js', 'api preview cells', /_esc\(r\[c\]\?\?''\)/],
  ['scripts/app-data.js', 'stream preview cells', /_esc\(r\[c\]\?\?''\)/],
  ['scripts/app-measures.js', 'measure name/expression', /_esc\(m\.name\)/],
  ['scripts/app-measures.js', 'relationship table/column', /_esc\(r\.from\.table\)/],
  ['scripts/app-share.js', 'chat user message', /_esc\(message\)/],
  ['scripts/app-share.js', 'chat bot response', /_esc\(response\)/],
  ['scripts/app-visuals.js', 'viz source select', /_esc\(s\.name\)/],
  ['scripts/canvas.js', 'widget title', /App\._esc\(w\.title\)/],
  ['scripts/canvas.js', 'table cells', /App\._esc\(r\[c\]\?\?'—'\)/],
  ['scripts/canvas.js', 'widget annotation', /App\._esc\(widget\.annotation\)/],
  ['scripts/canvas.js', 'gauge valueField', /App\._esc\(config\.valueField\)/],
  ['scripts/app-data.js', 'openDataModal column header', /this\._esc\(c\)/],
  ['scripts/app-data.js', 'openDataModal cell value', /this\._esc\(txt\)/],
  ['scripts/app-measures.js', '_renderModelModal measure name', /this\._esc\(m\.name\)/],
  ['scripts/app-visuals.js', '_cardinalityHint fields', /this\._esc\(xField\)/],
  ['scripts/app-share.js', '_renderBookmarkBar id', /this\._esc\(bm\.id\)/],
  ['scripts/insights.js', 'InsightsEngine render title', /this\._escText\(ins\.title\)/],
];
RENDER_SINKS.forEach(([file, label, re]) => {
  const srcText = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert(re.test(srcText), file + ' escapes ' + label);
});

// Defence in depth: restore() must not let a malformed payload through.
console.log('\n🔒 Testing DataManager.restore() payload hardening...');
const HOSTILE = '<img src=x onerror="window.__pwned=1">';
DataManager.restore({
  evil: {
    id: 'evil', name: HOSTILE, types: null,
    columns: [HOSTILE], rowCount: 'NaN', data: null
  }
});
const restored = DataManager.sources.evil;
assert(!!restored, 'restore() keeps a well-formed-enough source');
assert(Array.isArray(restored.columns) && restored.columns.length === 1,
  'restore() guarantees columns is an array');
assert(Array.isArray(restored.data), 'restore() coerces null data to an array');
assert(restored.rowCount === 0, 'restore() coerces a non-numeric rowCount');
assert(typeof restored.types === 'object' && restored.types !== null,
  'restore() coerces null types to an object');
const beforeNull = Object.keys(DataManager.sources).length;
DataManager.restore(null);
assert(Object.keys(DataManager.sources).length === beforeNull,
  'restore(null) is a no-op that preserves existing sources');

// Restore the fixture the later suites rely on.
DataManager.addSource('test_src', 'Test Sales', sample.rows);

/* ============================================================
   HIGH-B regression: the Secrets Vault must round-trip a secret.
   The bug was a salt that init() never persisted plus a
   _pendingPass that only unlock() ever set.
   ============================================================ */
console.log('\n🔐 Testing SecretsVault round-trip (HIGH-B)...');
const loadVault = () => {
  delete require.cache[require.resolve('../scripts/vault.js')];
  return require('../scripts/vault.js');
};

asyncChecks.push(async () => {
  const deniedHtml = serverModule.renderPublishedPage('"><script>alert(1)</script>', 'TOP_SECRET_PAYLOAD', { valid: false });
  assert(
    !deniedHtml.includes('<script>alert(1)</script>') &&
    !deniedHtml.includes('<meta http-equiv="refresh"') &&
    !deniedHtml.includes('TOP_SECRET_PAYLOAD'),
    'renderPublishedPage escapes reportId and omits refresh/payload when invalid'
  );

  const port = await new Promise((resolve) => {
    const s = serverModule.server.listen(0, '127.0.0.1', () => resolve(s.address().port));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x', payload: 'abc' })
    });
    assert(res.status === 401, 'unauthenticated publish requests are rejected');

    const upperDeny = await fetch(`http://127.0.0.1:${port}/LOG/workspaces.json`);
    assert(upperDeny.status === 403, 'uppercase Windows denylist bypass (/LOG/workspaces.json) is blocked with 403');

    const slashDeny = await fetch(`http://127.0.0.1:${port}/log%5Cworkspaces.json`);
    assert(slashDeny.status === 403, 'encoded backslash denylist bypass (/log%5Cworkspaces.json) is blocked with 403');

    const googleSpoof = await fetch(`http://127.0.0.1:${port}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: { email: 'evil@x.com', role: 'owner' } })
    });
    assert(googleSpoof.status === 401, 'POST /api/auth/google rejects unsigned/raw user payloads with 401');

    const demoRes = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: { email: 'demo@local', role: 'owner' } })
    });
    const demoJson = await demoRes.json();
    assert(demoRes.status === 200 && demoJson.user && demoJson.user.role === 'editor' && demoJson.token,
      'POST /api/auth/login caps demo user role at editor (no self-escalation to owner)');

    const auditDenied = await fetch(`http://127.0.0.1:${port}/api/audit`, {
      headers: { Authorization: `Bearer ${demoJson.token}` }
    });
    assert(auditDenied.status === 403, 'GET /api/audit rejects non-owner sessions with 403');

    const rlsDenied = await fetch(`http://127.0.0.1:${port}/api/rls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${demoJson.token}` },
      body: JSON.stringify({ name: 'test', field: 'Region', value: 'North' })
    });
    assert(rlsDenied.status === 403, 'POST /api/rls rejects non-owner sessions with 403');

    const pubRes = await fetch(`http://127.0.0.1:${port}/api/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${demoJson.token}` },
      body: JSON.stringify({ title: 'Secret', payload: 'enc_payload_xyz', password: 'pw-secret-999', sensitivity: 'confidential' })
    });
    const pubJson = await pubRes.json();
    assert(pubRes.status === 200 && pubJson.id && pubJson.url, 'authenticated editor can publish protected report');

    const unauthPubGet = await fetch(`http://127.0.0.1:${port}/api/publish/${encodeURIComponent(pubJson.id)}`);
    assert(unauthPubGet.status === 401, 'GET /api/publish/:id rejects unauthenticated access to protected/confidential report');

    const parsedPubUrl = new URL(pubJson.url);
    const reportToken = parsedPubUrl.searchParams.get('token');
    const authPubGet = await fetch(`http://127.0.0.1:${port}/api/publish/${encodeURIComponent(pubJson.id)}?token=${encodeURIComponent(reportToken)}`, {
      headers: { Authorization: `Bearer ${demoJson.token}` }
    });
    const authPubText = await authPubGet.text();
    const authPubJson = JSON.parse(authPubText);
    assert(
      authPubGet.status === 200 &&
      authPubJson.report &&
      authPubJson.report.accessPassword === undefined &&
      authPubJson.report.accessPasswordHash === undefined &&
      authPubJson.report.token === undefined &&
      authPubJson.report.embedToken === undefined &&
      !authPubText.includes('pw-secret-999'),
      'GET /api/publish/:id strips accessPassword, hashes, and tokens from response'
    );

    // P1: /api/workspaces/:id routing (GET, POST members, POST share -> GET /workspace/:id)
    const wsCreateRes = await fetch(`http://127.0.0.1:${port}/api/workspaces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${demoJson.token}` },
      body: JSON.stringify({ id: 'ws_http_1', name: 'Ops Team' })
    });
    const wsCreateJson = await wsCreateRes.json();
    assert(wsCreateRes.status === 200 && wsCreateJson.workspace && wsCreateJson.workspace.id === 'ws_http_1',
      'POST /api/workspaces creates a workspace');

    const wsGetRes = await fetch(`http://127.0.0.1:${port}/api/workspaces/ws_http_1`, {
      headers: { Authorization: `Bearer ${demoJson.token}` }
    });
    const wsGetJson = await wsGetRes.json();
    assert(wsGetRes.status === 200 && wsGetJson.workspace && wsGetJson.workspace.id === 'ws_http_1',
      'GET /api/workspaces/:id resolves workspaceId from parts[2]');

    const wsMemRes = await fetch(`http://127.0.0.1:${port}/api/workspaces/ws_http_1/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${demoJson.token}` },
      body: JSON.stringify({ userId: 'bob', email: 'bob@local', role: 'editor' })
    });
    const wsMemJson = await wsMemRes.json();
    assert(wsMemRes.status === 200 && wsMemJson.workspace.members.some(m => m.userId === 'bob' && m.role === 'editor'),
      'POST /api/workspaces/:id/members adds workspace member');

    const wsShareRes = await fetch(`http://127.0.0.1:${port}/api/workspaces/ws_http_1/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${demoJson.token}` },
      body: JSON.stringify({ userId: 'bob', role: 'viewer' })
    });
    const wsShareJson = await wsShareRes.json();
    assert(wsShareRes.status === 200 && wsShareJson.token && wsShareJson.shareUrl,
      'POST /api/workspaces/:id/share generates a signed workspace share URL');

    const wsPublicGet = await fetch(`http://127.0.0.1:${port}/workspace/ws_http_1?token=${encodeURIComponent(wsShareJson.token)}`);
    const wsPublicJson = await wsPublicGet.json();
    assert(wsPublicGet.status === 200 && wsPublicJson.workspace && wsPublicJson.workspace.id === 'ws_http_1' && wsPublicJson.role === 'viewer',
      'GET /workspace/:id accepts signed workspace share token');

    // P2: /data denylist & security headers + CSP + persistence round-trip
    const dataDeny = await fetch(`http://127.0.0.1:${port}/data/workspaces.json`);
    assert(dataDeny.status === 403, 'GET /data/workspaces.json is blocked with 403');
    const dataUpperDeny = await fetch(`http://127.0.0.1:${port}/DATA/published-reports.json`);
    assert(dataUpperDeny.status === 403, 'GET /DATA/published-reports.json is blocked with 403');

    const rootRes = await fetch(`http://127.0.0.1:${port}/`);
    assert(
      rootRes.status === 200 &&
      rootRes.headers.get('x-content-type-options') === 'nosniff' &&
      rootRes.headers.get('x-frame-options') === 'SAMEORIGIN' &&
      rootRes.headers.get('referrer-policy') === 'no-referrer' &&
      String(rootRes.headers.get('content-security-policy') || '').includes("default-src 'self'"),
      'HTML responses include nosniff, X-Frame-Options, Referrer-Policy, and Content-Security-Policy'
    );

    assert(serverModule.savePublishedReportsStore() && Object.keys(serverModule.loadPublishedReportsStore()).includes(pubJson.id),
      'Published reports persist to DATA_DIR and reload cleanly');
    assert(serverModule.savePolicyStore() && typeof serverModule.loadPolicyStore() === 'object',
      'RLS policies persist to DATA_DIR and reload cleanly');
    assert(serverModule.saveRefreshJobsStore() && typeof serverModule.loadRefreshJobsStore() === 'object',
      'Refresh jobs persist to DATA_DIR and reload cleanly');
  } finally {
    serverModule.server.closeAllConnections?.();
    await new Promise((resolve) => serverModule.server.close(() => resolve()));
  }
});

asyncChecks.push(async () => {
  const V = 'ds_vault_test_' + Date.now();
  const realStore = global.localStorage;
  // The module reads globalThis.localStorage at call time, so a fresh shim is enough.
  const shim = {
    _d: {},
    getItem(k) { return k in this._d ? this._d[k] : null; },
    setItem(k, v) { this._d[k] = String(v); },
    removeItem(k) { delete this._d[k]; },
  };
  global.localStorage = shim;
  // Each step is guarded: a broken vault must surface as a clean FAIL, not an
  // unhandled rejection that aborts the whole runner.
  const step = async (name, fn) => {
    try { await fn(); } catch (e) { assert(false, name + ' (threw: ' + (e && e.name) + ')'); }
  };
  try {
    const Fresh = loadVault();
    await step('init() succeeds', async () => {
      await Fresh.init('pass-phrase-1');
      assert(Fresh.isUnlocked(), 'vault reports unlocked after init()');
    });

    await step('setSecret/getSecret round-trip', async () => {
      await Fresh.setSecret('geminiApiKey', 'sk-TEST-VALUE');
      const same = await Fresh.getSecret('geminiApiKey');
      assert(same === 'sk-TEST-VALUE',
        'getSecret returns what setSecret stored, in the same session' + (same === null ? ' (got null)' : ''));
    });

    await step('ciphertext at rest', async () => {
      const stored = shim.getItem(Fresh.STORE);
      assert(!String(stored).includes('sk-TEST-VALUE'),
        'stored payload does not contain the plaintext secret');
      assert(!!JSON.parse(stored).salt && !!JSON.parse(stored).data,
        'stored payload has both salt and ciphertext');
    });

    // Re-load the module so nothing is carried over in memory: this is the
    // "next page load" case that failed before the fix.
    await step('unlock after reload', async () => {
      const Reloaded = loadVault();
      const ok = await Reloaded.unlock('pass-phrase-1');
      assert(ok === true, 'correct passphrase unlocks after a reload' + (ok === false ? ' (got false)' : ''));
      const reloaded = await Reloaded.getSecret('geminiApiKey');
      assert(reloaded === 'sk-TEST-VALUE',
        'secret survives reload' + (reloaded === null ? ' (got null)' : ''));
    });

    // Wrong passphrase must still be refused (do not "fix" by weakening auth).
    await step('wrong passphrase refused', async () => {
      const Wrong = loadVault();
      assert((await Wrong.unlock('not-the-passphrase')) === false,
        'wrong passphrase is still rejected');
      assert(Wrong.isUnlocked() === false, 'vault stays locked after a wrong passphrase');
    });

    // A locked vault must not leak secrets or retain passphrase in memory.
    await step('locked vault hides secrets and clears _pendingPass', async () => {
      const Locked = loadVault();
      assert((await Locked.getSecret('geminiApiKey')) === null,
        'locked vault returns null rather than the secret');
      const Temp = loadVault();
      await Temp.init('temp-pass-1');
      Temp.lock();
      assert(Temp._pendingPass === null && Temp.isUnlocked() === false,
        'lock() clears _pendingPass and marks vault locked');
    });
  } finally {
    global.localStorage = realStore;
  }
});

(async () => {
  await runVaultAiTest();
  for (const check of asyncChecks) {
    await check();
  }
  console.log('\n🧪 Testing P1 functional fixes...');
  // 1. Publish button wiring
  assert(appSrc.includes('this.openPublishModal()') && !appSrc.includes('this._openPublishModal()'),
    'app.js wires publish-btn to App.openPublishModal() (no underscore typo)');

  // 2. Conditional formatting on non-Revenue column (Profit)
  const profitRuleWidget = {
    type: 'bar',
    config: {
      xField: 'Region',
      yField: 'Profit',
      aggFn: 'sum',
      conditionalFormatting: [{ field: 'Profit', op: 'greaterThan', value: 100, color: '#ff0000' }]
    }
  };
  const profitCfg = ChartEngine.buildConfig(profitRuleWidget, sample.rows);
  assert(profitCfg && profitCfg.data.datasets[0].backgroundColor.some(c => c === '#ff0000'),
    'Conditional formatting applies to non-Revenue columns such as Profit');

  // 3. TransformEngine fill down & merge right/outer joins
  const fillResult = TransformEngine.apply(
    [{ op: 'fill', column: 'Region', direction: 'down' }],
    [{ Region: 'North', Val: 1 }, { Region: '', Val: 2 }, { Region: null, Val: 3 }, { Region: 'South', Val: 4 }]
  );
  assert(
    fillResult[0].Region === 'North' && fillResult[1].Region === 'North' &&
    fillResult[2].Region === 'North' && fillResult[3].Region === 'South',
    'TransformEngine fill down populates empty cells from prior value and keeps non-empty values'
  );
  DataManager.addSource('p1_left', 'P1 Left', [{ K: 'a', L: 1 }, { K: 'b', L: 2 }]);
  DataManager.addSource('p1_right', 'P1 Right', [{ K: 'b', R: 20 }, { K: 'c', R: 30 }]);
  const p1LeftRows = DataManager.getSource('p1_left').data;
  const mergedRight = TransformEngine.apply(
    [{ op: 'merge', rightSource: 'p1_right', leftKey: 'K', rightKey: 'K', join: 'right' }],
    p1LeftRows
  );
  assert(mergedRight.length === 2 && mergedRight.some(r => r.K === 'c' && r.R === 30) && !mergedRight.some(r => r.K === 'a'),
    'TransformEngine merge (right join) keeps unmatched right rows');
  const mergedOuter = TransformEngine.apply(
    [{ op: 'merge', rightSource: 'p1_right', leftKey: 'K', rightKey: 'K', join: 'outer' }],
    p1LeftRows
  );
  assert(mergedOuter.length === 3 && mergedOuter.some(r => r.K === 'a') && mergedOuter.some(r => r.K === 'c'),
    'TransformEngine merge (outer join) keeps both unmatched left and right rows');

  // 4. Multi-select slicer via _activeFilters + DataManager.applyFilters
  delete require.cache[require.resolve('../scripts/app-filters.js')];
  global.App = { _esc: v => String(v) };
  require('../scripts/app-filters.js');
  const slicerPage = { filters: [], crossFilters: [{ field: 'Region', value: 'North||South', slicer: 'Region', multi: true }] };
  const slicerFilters = global.App._activeFilters(slicerPage);
  const slicerFiltered = DataManager.applyFilters(sample.rows, slicerFilters, 'test_src');
  assert(
    slicerFilters[0].multi === true &&
    slicerFiltered.length > 0 &&
    slicerFiltered.some(r => r.Region === 'North') &&
    slicerFiltered.some(r => r.Region === 'South') &&
    slicerFiltered.every(r => r.Region === 'North' || r.Region === 'South'),
    'Multi-select slicer crossFilters preserve multi flag and filter IN set'
  );

  // 5. Chat count aggregation
  const chatCountApp = { _esc: v => String(v) };
  global.App = chatCountApp;
  delete require.cache[require.resolve('../scripts/app-share.js')];
  require('../scripts/app-share.js');
  const chatCountReply = global.App.generateChatResponse('count of revenue by region', [], nlSource);
  assert(chatCountReply.includes('North: 2') && chatCountReply.includes('South: 1'),
    'Chat count aggregation reports row counts rather than numeric sums');

  // 6. Scatter click safety when cfg.data.labels is undefined
  let scatterClickOk = false;
  const origChart = global.Chart;
  try {
    global.Chart = function(canvas, cfg) {
      cfg.options.onClick({}, [{ index: 0 }]);
      scatterClickOk = true;
    };
    const fakeBody = { innerHTML: '', querySelector: () => null, appendChild() {} };
    const origGetById = global.document.getElementById;
    global.document.getElementById = () => ({ parentElement: fakeBody });
    ChartEngine.render('scatter_click_test', { id: 'sc1', type: 'scatter', config: { xField: 'Revenue', yField: 'Profit' } }, sample.rows);
    global.document.getElementById = origGetById;
  } finally {
    global.Chart = origChart;
  }
  assert(scatterClickOk, 'ChartEngine onClick safely handles scatter charts without data.labels');

  // 7. Time Intelligence end-to-end (DimDate + Relationship + Measures + Circular guard)
  global.ModelManager = ModelManager;
  global.TimeIntel = TimeIntel;
  ModelManager.relationships = [];
  ModelManager.measures = [];
  DataManager.addSource('ti_sales', 'TI_Sales', [
    { OrderDate: '2025-01-10', Revenue: 100 },
    { OrderDate: '2025-02-15', Revenue: 200 },
    { OrderDate: '2025-03-20', Revenue: 400 },
  ]);
  const tiDim = TimeIntel.generateDateTable('ti_sales', 'OrderDate');
  ModelManager.syncFromDataManager();
  ModelManager.addRelationship(tiDim.name, 'Date', 'TI_Sales', 'OrderDate', 'one-to-many', 'both');
  ModelManager.addMeasure('TotalRev', 'TI_Sales', 'SUM(Revenue)');
  ModelManager.addMeasure('RevYTD', 'TI_Sales', 'YTD(TotalRev)');
  ModelManager.addMeasure('RevMTD', 'TI_Sales', 'MTD(TotalRev)');
  ModelManager.addMeasure('RevMoM', 'TI_Sales', 'MoM(TotalRev)');
  assert(tiDim.data[0].FiscalYear === 2025, 'generateDateTable sets FiscalYear to calendar year when fiscalStartMonth is 1');
  assert(ModelManager.evaluateMeasure('RevYTD') === 700, 'ModelManager YTD(TotalRev) evaluates across full DimDate range');
  assert(TimeIntel.YTD('TotalRev', tiDim.name, 'Date', '2025-02-20') === 300, 'TimeIntel.YTD excludes later months (March)');
  assert(TimeIntel.MoM('TotalRev', tiDim.name, 'Date', '2025-02-20') === 100, 'TimeIntel.MoM computes month-over-month % growth (100 -> 200 = +100%)');
  ModelManager.addMeasure('CircA', 'TI_Sales', 'CircB + 1');
  ModelManager.addMeasure('CircB', 'TI_Sales', 'CircA + 1');
  let circThrew = false;
  try { ModelManager.evaluateMeasure('CircA'); } catch (e) { circThrew = /Circular/i.test(e.message); }
  assert(circThrew, 'Circular measure references throw cleanly instead of overflowing the call stack');

  console.log('\n📐 Testing P2 measures in visuals & CDN hardening...');
  global.ModelManager = ModelManager;
  global.MeasureEvaluator = MeasureEvaluator;
  DataManager.addSource('test_src', 'Test Sales', sample.rows);
  ModelManager.syncFromDataManager();
  ModelManager.addMeasure('MarginPct', 'Test Sales', 'DIVIDE(SUM(Profit), SUM(Revenue)) * 100', 'percent');
  const measBarCfg = ChartEngine.buildConfig({
    type: 'bar',
    config: { dataSourceId: 'test_src', xField: 'Region', yField: 'measure:MarginPct' }
  }, sample.rows);
  const northRows = sample.rows.filter(r => r.Region === 'North');
  const expectedNorthMargin = parseFloat(((northRows.reduce((a, r) => a + r.Profit, 0) / northRows.reduce((a, r) => a + r.Revenue, 0)) * 100).toFixed(4));
  const northIdx = measBarCfg ? measBarCfg.data.labels.indexOf('North') : -1;
  assert(
    measBarCfg && measBarCfg.data.datasets[0].label === 'MarginPct' &&
    northIdx >= 0 && Math.abs(measBarCfg.data.datasets[0].data[northIdx] - expectedNorthMargin) < 0.001,
    'ChartEngine evaluates measure:MarginPct per category group and matches manual calculation'
  );

  global.App = { _esc: v => String(v) };
  const CanvasManager = require('../scripts/canvas.js');
  const kpiBody = { innerHTML: '' };
  CanvasManager._renderKPI(kpiBody, { config: { dataSourceId: 'test_src', valueField: 'measure:MarginPct' } }, []);
  assert(kpiBody.innerHTML.includes('MarginPct') && kpiBody.innerHTML.includes('%'),
    'CanvasManager._renderKPI renders measure:MarginPct with percent formatting');
  const gaugeBody = { innerHTML: '' };
  CanvasManager._renderGauge(gaugeBody, { config: { dataSourceId: 'test_src', valueField: 'measure:MarginPct' } }, []);
  assert(gaugeBody.innerHTML.includes('MarginPct (measure)'),
    'CanvasManager._renderGauge renders measure:MarginPct');

  const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const sriTags = indexHtml.match(/integrity="sha384-[^"]+" crossorigin="anonymous"/g) || [];
  assert(!indexHtml.includes('xlsx@0.18.5') && indexHtml.includes('xlsx-0.20.3') && sriTags.length >= 7,
    'index.html upgrades xlsx to 0.20.3 and pins SHA-384 SRI + crossorigin on all 7 CDN assets');
  assert(indexHtml.includes('hyparquet@1.14.0/+esm') && !indexHtml.includes('hyparquet@1.2.3/src/hyparquet.min.js'),
    'index.html uses valid hyparquet@1.14.0/+esm modulepreload URL');

  let gisInitCalled = false;
  global.google = { accounts: { id: { initialize() { gisInitCalled = true; }, renderButton() {} } } };
  global.localStorage.removeItem('ds_google_client_id');
  AuthManager.initGoogleSDK();
  assert(gisInitCalled === false, 'AuthManager.initGoogleSDK skips google.accounts.id.initialize when no real client ID is configured');
  delete global.google;

  const tplOpts = { xField: 'Region', yField: 'Revenue', valueField: 'Revenue', y2Field: 'Profit', tooltipTemplate: '{label} -> {value}' };
  const tplTypesOk = ['line', 'pie', 'mixed', 'funnel'].every(t => {
    const c = ChartEngine.buildConfig({ type: t, config: tplOpts }, sample.rows);
    const fn = c?.options?.plugins?.tooltip?.callbacks?.label;
    return typeof fn === 'function' && fn({ label: 'North', raw: 42 }).includes('North -> 42');
  });
  assert(tplTypesOk, 'ChartEngine wires custom tooltipTemplate across line, pie, mixed, and funnel charts');

  console.log('\n🔭 Testing #2 forecast overlay & UI surfaces...');
  const fcRows = [
    { Period: '2025-01', Sales: 100 },
    { Period: '2025-02', Sales: 120 },
    { Period: '2025-03', Sales: 140 },
    { Period: '2025-04', Sales: 160 },
  ];
  const fcCfg = ChartEngine.buildConfig({
    type: 'line',
    config: { xField: 'Period', yField: 'Sales', forecastSteps: 3 }
  }, fcRows);
  const expectedFc = TimeIntel.forecast(
    ChartEngine._groupValues(fcRows, { xField: 'Period', yField: 'Sales' }, 'Period', 'Sales', 'sum'),
    'label', 'value', 3
  );
  assert(
    fcCfg && fcCfg.data.datasets.length === 2 &&
    fcCfg.data.labels.length === 7 &&
    Array.isArray(fcCfg.data.datasets[1].borderDash) &&
    fcCfg.data.datasets[1].data[3] === 160 &&
    fcCfg.data.datasets[1].data[0] === null &&
    fcCfg.data.datasets[1].data.slice(4).every((v, idx) => Math.abs(v - expectedFc.series[idx]) < 0.001) &&
    fcCfg.options.plugins.legend.display === true,
    'ChartEngine line chart overlays TimeIntel.forecast series with dashed line and legend'
  );
  const noFcCfg = ChartEngine.buildConfig({
    type: 'area',
    config: { xField: 'Period', yField: 'Sales', forecastSteps: 0 }
  }, fcRows);
  assert(
    noFcCfg && noFcCfg.data.datasets.length === 1 && noFcCfg.options.plugins.legend.display === false,
    'ChartEngine area chart keeps single series and hides legend when forecastSteps is 0'
  );
  assert(
    ['#mtab-rls', 'id="rls-active-role"', 'id="rls-add-btn"', 'id="workspace-collab-btn"', 'id="workspace-modal"', 'id="collab-join-btn"', 'id="ws-create-btn"', 'id="audit-refresh-btn"']
      .every(marker => indexHtml.includes(marker.replace('#', 'id="') + (marker.startsWith('#') ? '"' : '')) || indexHtml.includes(marker)),
    'index.html includes RLS Roles tab and Workspaces/Collab/Audit modal controls'
  );

  console.log('\n📱 Testing #3 narrow-viewport layout & Refresh Jobs UI...');
  const modalsCss = fs.readFileSync(path.join(__dirname, '..', 'styles', 'modals.css'), 'utf8');
  const canvasCss = fs.readFileSync(path.join(__dirname, '..', 'styles', 'canvas.css'), 'utf8');
  const sidebarCss = fs.readFileSync(path.join(__dirname, '..', 'styles', 'sidebar.css'), 'utf8');
  const mainCss = fs.readFileSync(path.join(__dirname, '..', 'styles', 'main.css'), 'utf8');
  assert(
    modalsCss.includes('min-width: 0') && modalsCss.includes('@media (max-width: 900px)') && modalsCss.includes('grid-template-columns: 150px minmax(0, 1fr)'),
    'modals.css fixes .wm-section min-width and adds responsive .modal-body-flex breakpoints'
  );
  assert(
    canvasCss.includes('.widget-actions') && canvasCss.includes('position: absolute;') && canvasCss.includes('min-width: 0;'),
    'canvas.css overlays .widget-actions and preserves .widget-title width on narrow widgets'
  );
  assert(
    sidebarCss.includes('.section-header.collapsed + #model-list'),
    'sidebar.css hides #model-list when #model-header is collapsed'
  );
  assert(
    mainCss.includes('.user-name-text { display: none; }'),
    'main.css hides .user-name-text at <=1180px to fit authenticated avatar in side-panel header'
  );
  assert(
    ['id="wstab-refresh"', 'id="rj-create-btn"', 'id="rj-refresh-btn"'].every(m => indexHtml.includes(m)),
    'index.html includes Refresh Jobs tab controls in #workspace-modal'
  );

  console.log('\n🚀 Testing remaining roadmap features (SQL safety, LWW collab, LLM chart planner, Embed SDK, UI controls)...');
  assert(
    serverModule.isSafeReadOnlySql('SELECT 1 AS ok') &&
    serverModule.isSafeReadOnlySql('WITH t AS (SELECT 1) SELECT * FROM t;') &&
    !serverModule.isSafeReadOnlySql('DELETE FROM users') &&
    !serverModule.isSafeReadOnlySql('SELECT 1; DROP TABLE users') &&
    !serverModule.isSafeReadOnlySql('PRAGMA table_info(users)'),
    'server.isSafeReadOnlySql permits single-statement read-only queries and blocks DML/DDL/PRAGMA'
  );
  assert(
    serverModule.isSafeExternalHttpUrl('https://api.example.com/oauth/token') &&
    serverModule.isSafeExternalHttpUrl('http://127.0.0.1:8080/hook') &&
    !serverModule.isSafeExternalHttpUrl('http://169.254.169.254/latest/meta-data/') &&
    !serverModule.isSafeExternalHttpUrl('https://10.0.0.5/secret') &&
    !serverModule.isSafeExternalHttpUrl('file:///etc/passwd'),
    'server.isSafeExternalHttpUrl blocks SSRF metadata/private hosts while allowing public HTTPS and loopback HTTP'
  );

  const CollabManager = require('../scripts/collab.js');
  const merged = CollabManager.mergeState(
    {
      currentPageId: 'p1',
      pages: [{ id: 'p1', name: 'Page 1', widgets: [
        { id: 'w1', title: 'Local Old', _rev: { clock: 1, ts: 100, senderId: 'a' } },
        { id: 'w2', title: 'Local Only', _rev: { clock: 2, ts: 200, senderId: 'a' } }
      ] }]
    },
    {
      currentPageId: 'p1',
      pages: [{ id: 'p1', name: 'Page 1', widgets: [
        { id: 'w1', title: 'Remote New', _rev: { clock: 3, ts: 300, senderId: 'b' } },
        { id: 'w3', title: 'Remote Only', _rev: { clock: 1, ts: 150, senderId: 'b' } }
      ] }]
    }
  );
  const mergedTitles = new Map(merged.pages[0].widgets.map(w => [w.id, w.title]));
  assert(
    mergedTitles.get('w1') === 'Remote New' &&
    mergedTitles.get('w2') === 'Local Only' &&
    mergedTitles.get('w3') === 'Remote Only',
    'CollabManager.mergeState resolves per-widget conflicts via LWW _rev and preserves concurrent peer widgets'
  );

  const origFetch = global.fetch;
  let llmPlan = null;
  try {
    global.fetch = async () => ({
      ok: true,
      async json() {
        return { choices: [{ message: { content: '```json\n{"chartType":"line","xField":"Month","yField":"Revenue","aggFn":"sum","title":"Monthly Revenue"}\n```' } }] };
      }
    });
    const InsightsEngine = require('../scripts/insights.js');
    llmPlan = await InsightsEngine.planChartWithLLM(
      'show revenue trend by month',
      { id: 's1', columns: ['Month', 'Revenue'], types: { Month: 'string', Revenue: 'number' } },
      'openai',
      'test-key'
    );
  } finally {
    global.fetch = origFetch;
  }
  assert(
    llmPlan && llmPlan.chartType === 'line' && llmPlan.groupField === 'Month' && llmPlan.metricField === 'Revenue',
    'InsightsEngine.planChartWithLLM parses fenced JSON schema-validated chart intent'
  );

  const DataStudioEmbed = require('../scripts/embed-sdk.js');
  const builtEmbedUrl = DataStudioEmbed.buildUrl({ url: 'http://127.0.0.1:3000/publish/pub_1', token: 'tok', theme: 'light' });
  const mountedContainer = {
    innerHTML: '',
    children: [],
    ownerDocument: {
      createElement(tag) {
        return { tag, style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, contentWindow: { posted: [], postMessage(m, o) { this.posted.push({ m, o }); } }, remove() {} };
      }
    },
    appendChild(el) { this.children.push(el); }
  };
  const embedCtrl = DataStudioEmbed.mount(mountedContainer, { url: 'http://127.0.0.1:3000/publish/pub_1', token: 'tok' });
  embedCtrl.setTheme('light');
  embedCtrl.setFilters([{ column: 'Region', operator: 'equals', value: 'North' }]);
  assert(
    builtEmbedUrl.includes('embed=1') && builtEmbedUrl.includes('token=tok') && builtEmbedUrl.includes('theme=light') &&
    mountedContainer.children.length === 1 &&
    embedCtrl.iframe.contentWindow.posted.length === 2,
    'DataStudioEmbed mounts iframe and dispatches setTheme/setFilters postMessage controls'
  );
  assert(
    ['id="db-remote-run-btn"', 'id="oauth-fetch-btn"', 'id="publish-sensitivity"', 'id="publish-embed-snippet"', 'id="rls-sync-server-btn"', 'id="mobile-layout-btn"', 'id="wstab-usage"', 'id="wstab-subscriptions"']
      .every(marker => indexHtml.includes(marker)),
    'index.html includes all roadmap UI controls (SQL proxy, OAuth2, sensitivity, embed SDK, server RLS, mobile builder, usage, subscriptions)'
  );

  // Left-to-right widget slot placement
  const placed6 = [];
  const slots6 = [0, 1, 2, 3].map(() => {
    const p = CanvasManager.findNextSlot(placed6, 6, 5);
    placed6.push({ x: p.x, y: p.y, w: 6, h: 5 });
    return p;
  });
  assert(
    slots6[0].x === 0 && slots6[0].y === 0 &&
    slots6[1].x === 6 && slots6[1].y === 0 &&
    slots6[2].x === 0 && slots6[2].y === 5 &&
    slots6[3].x === 6 && slots6[3].y === 5,
    'CanvasManager.findNextSlot places 6-col widgets left-to-right before wrapping to next row'
  );
  const placed4 = [];
  const slots4 = [0, 1, 2, 3].map(() => {
    const p = CanvasManager.findNextSlot(placed4, 4, 4);
    placed4.push({ x: p.x, y: p.y, w: 4, h: 4 });
    return p;
  });
  assert(
    slots4[0].x === 0 && slots4[0].y === 0 &&
    slots4[1].x === 4 && slots4[1].y === 0 &&
    slots4[2].x === 8 && slots4[2].y === 0 &&
    slots4[3].x === 0 && slots4[3].y === 4,
    'CanvasManager.findNextSlot places three 4-col widgets across row 0 before wrapping'
  );

  // Auto-analyze & auto-build dashboard recommender
  const InsightsAuto = require('../scripts/insights.js');
  const salesAutoSrc = DataManager.addSource('auto_sales', 'Auto Sales', DataManager.getSampleData('sales').rows);
  const autoPlan = InsightsAuto.buildAutoDashboard('auto_sales');
  const hasOverlap = (list) => list.some((a, i) => list.some((b, j) =>
    i < j && a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  ));
  const chartKinds = autoPlan.widgets.filter(w => !['kpi', 'table'].includes(w.type));
  assert(
    autoPlan.widgets.length >= 6 &&
    autoPlan.widgets.some(w => w.type === 'kpi' && w.y === 0) &&
    autoPlan.widgets.some(w => w.type === 'line' && w.config.forecastSteps === 3) &&
    autoPlan.widgets.some(w => w.type === 'bar' && w.config.xField === 'Region') &&
    autoPlan.widgets.some(w => w.type === 'donut' && w.config.xField === 'Product') &&
    autoPlan.widgets.some(w => w.type === 'mixed') &&
    autoPlan.widgets.every(w => w.x >= 0 && w.w > 0 && w.x + w.w <= 12) &&
    !hasOverlap(autoPlan.widgets) &&
    chartKinds.every(w => Boolean(ChartEngine.buildConfig(w, salesAutoSrc.data))),
    'InsightsEngine.buildAutoDashboard generates KPI strip, forecast line, bar, donut, and mixed charts with valid non-overlapping configs'
  );
  const popAutoSrc = DataManager.addSource('auto_pop', 'Auto Population', DataManager.getSampleData('population').rows);
  const stocksAutoSrc = DataManager.addSource('auto_stocks', 'Auto Stocks', DataManager.getSampleData('stocks').rows);
  const popPlan = InsightsAuto.buildAutoDashboard('auto_pop');
  const stocksPlan = InsightsAuto.buildAutoDashboard('auto_stocks');
  assert(
    popPlan.widgets.length >= 4 && !hasOverlap(popPlan.widgets) &&
    stocksPlan.widgets.length >= 4 && !hasOverlap(stocksPlan.widgets) &&
    popPlan.widgets.some(w => w.type === 'kpi' && /GrowthRate_Pct/i.test(w.config.valueField) && w.config.aggFn === 'avg') &&
    popPlan.widgets.filter(w => !['kpi', 'table'].includes(w.type)).every(w => Boolean(ChartEngine.buildConfig(w, popAutoSrc.data))) &&
    stocksPlan.widgets.filter(w => !['kpi', 'table'].includes(w.type)).every(w => Boolean(ChartEngine.buildConfig(w, stocksAutoSrc.data))),
    'InsightsEngine.buildAutoDashboard profiles Population and Stocks datasets cleanly and uses avg aggregation on rate KPIs'
  );
  assert(
    ['id="auto-dashboard-btn"', 'id="insights-auto-build-btn"', 'id="auto-build-on-import"'].every(m => indexHtml.includes(m)),
    'index.html exposes Auto-Analyze & Build Charts button, Insights auto-build action, and auto-build-on-import toggle'
  );

  console.log('\n🏆 Testing Power BI gap-closing features (Steps 1–3)...');
  // Step 1: Undo/Redo, ER diagram, Date Range slicer filter, Smart Narrative visual
  const chartsSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'charts.js'), 'utf8');
  assert(
    ['id="undo-btn"', 'id="redo-btn"', 'id="rel-diagram-wrap"'].every(m => indexHtml.includes(m)) &&
    chartsSrc.includes("id:'dateslicer'") &&
    chartsSrc.includes("id:'narrative'"),
    'Step 1 UI controls (undo/redo, ER diagram) and visual types (dateslicer, narrative) are registered'
  );
  const dateRows = [
    { Date: '2026-01-05', Amount: 10 },
    { Date: '2026-02-10', Amount: 20 },
    { Date: '2026-03-15', Amount: 30 },
  ];
  const dateFiltered = DataManager.applyFilters(dateRows, [{ column: 'Date', op: 'between_dates', value: '2026-02-01|2026-02-28' }]);
  assert(dateFiltered.length === 1 && dateFiltered[0].Amount === 20, 'DataManager.applyFilters supports between_dates range slicer');

  // Step 2: SQLite query pushdown engine
  const pushDs = {
    id: 'test_pushdown_ds',
    name: 'Pushdown Test',
    columns: ['Region', 'Revenue'],
    rows: [
      { Region: 'North', Revenue: 100 },
      { Region: 'North', Revenue: 50 },
      { Region: 'South', Revenue: 200 },
    ]
  };
  const syncedOk = serverModule.syncDatasetToSqlite(pushDs);
  const pushedOut = serverModule.queryDatasetSqlite(pushDs, {
    user: { role: 'owner' },
    groupBy: 'Region',
    valueField: 'Revenue',
    aggFn: 'sum'
  });
  assert(
    syncedOk && pushedOut && pushedOut.engine === 'sqlite-pushdown' &&
    pushedOut.rows.length === 2 &&
    pushedOut.rows.find(r => r.Region === 'North')?.Revenue === 150 &&
    pushedOut.rows.find(r => r.Region === 'South')?.Revenue === 200,
    'server SQLite query pushdown executes GROUP BY SUM aggregations directly in SQLite'
  );

  // Step 3: Deeper DAX (VAR...RETURN, CALCULATE, ALL, FILTER, SUMX, AVERAGEX, RANKX)
  DataManager.addSource('dax_sales', 'DaxSales', [
    { Region: 'North', Units: 2, Price: 50 },
    { Region: 'North', Units: 3, Price: 100 },
    { Region: 'South', Units: 4, Price: 25 },
  ]);
  ModelManager.syncFromDataManager();
  ModelManager.measures = [];
  ModelManager.addMeasure('VarTest', 'DaxSales', 'VAR a = SUM(Units) VAR b = 10 RETURN a * b');
  ModelManager.addMeasure('SumXTest', 'DaxSales', 'SUMX(DaxSales, Units * Price)');
  ModelManager.addMeasure('AvgXTest', 'DaxSales', 'AVERAGEX(DaxSales, Units * Price)');
  ModelManager.addMeasure('CalcNorth', 'DaxSales', 'CALCULATE(SUM(Units), Region = "North")');
  ModelManager.addMeasure('CalcAll', 'DaxSales', 'CALCULATE(SUM(Units), ALL(Region))');
  ModelManager.addMeasure('FilterSum', 'DaxSales', 'CALCULATE(SUM(Units), FILTER(DaxSales, Price >= 50))');
  assert(
    ModelManager.evaluateMeasure('VarTest') === 90 &&
    ModelManager.evaluateMeasure('SumXTest') === 500 &&
    Math.abs(ModelManager.evaluateMeasure('AvgXTest') - (500 / 3)) < 0.001 &&
    ModelManager.evaluateMeasure('CalcNorth') === 5 &&
    ModelManager.evaluateMeasure('CalcAll', [{ table: 'DaxSales', column: 'Region', values: ['North'] }]) === 9 &&
    ModelManager.evaluateMeasure('FilterSum') === 5,
    'MeasureEvaluator supports VAR...RETURN, SUMX, AVERAGEX, CALCULATE, ALL, and FILTER'
  );

  // Step 4: Polish, Text widget, Pushdown helper, Auto-Detect Relationships & OLS
  assert(
    chartsSrc.includes("id:'text'") &&
    indexHtml.includes('id="rel-autodetect-btn"') &&
    indexHtml.includes('id="rls-hidden-cols"') &&
    typeof DataManager.queryPushdown === 'function',
    'Text/Banner widget, Auto-Detect button, OLS hidden cols input, and DataManager.queryPushdown are wired'
  );
  DataManager.addSource('rel_orders', 'Orders', [
    { OrderID: 1, ProductID: 'P1', Qty: 2 },
    { OrderID: 2, ProductID: 'P2', Qty: 5 },
  ]);
  DataManager.addSource('rel_products', 'Products', [
    { ProductID: 'P1', Name: 'Widget' },
    { ProductID: 'P2', Name: 'Gadget' },
  ]);
  ModelManager.relationships = [];
  const autoRels = ModelManager.autoDetectRelationships();
  assert(
    autoRels.some(r => r.from.column === 'ProductID' && r.to.column === 'ProductID'),
    'ModelManager.autoDetectRelationships detects shared key columns across tables'
  );
  const olsRole = RLSManager.createRole('NoCost', [], ['Cost']);
  RLSManager.setActiveRole(olsRole.id);
  const olsRows = DataManager.applyFilters([{ Region: 'North', Cost: 99, Revenue: 200 }], [], 'any');
  RLSManager.setActiveRole(null);
  RLSManager.deleteRole(olsRole.id);
  assert(
    olsRows.length === 1 && !('Cost' in olsRows[0]) && olsRows[0].Revenue === 200,
    'RLSManager.applyOLS hides restricted columns when an OLS role is active'
  );

  // Option 1: Transform step reorder/delete UI, Data Lineage tab, and widget SQLite pushdown toggle
  const appMeasuresSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'app-measures.js'), 'utf8');
  const appVisualsSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'app-visuals.js'), 'utf8');
  const canvasSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'canvas.js'), 'utf8');
  assert(
    ['data-mtab="lineage"', 'id="mtab-lineage"', 'id="lineage-list"', 'id="tf-steps-list"'].every(m => indexHtml.includes(m)) &&
    ['data-tf-up', 'data-tf-down', 'data-tf-del'].every(m => appMeasuresSrc.includes(m)) &&
    appVisualsSrc.includes('usePushdown') &&
    canvasSrc.includes('DataManager.queryPushdown'),
    'Option 1 wires Lineage tab, Transform step reorder/delete controls, and widget SQLite pushdown toggle'
  );

  // Agentic BI Orchestrator
  console.log('\n🤖 Testing AgentOrchestrator (Agentic BI)...');
  global.TransformEngine = TransformEngine;
  global.ModelManager = ModelManager;
  global.ChartEngine = ChartEngine;
  global.CanvasManager = CanvasManager;
  const AgentOrchestrator = require('../scripts/agent.js');
  assert(
    ['id="agent-btn"', 'id="agent-modal"', 'id="agent-goal-input"', 'id="agent-run-btn"', 'id="agent-trace"', 'scripts/agent.js']
      .every(m => indexHtml.includes(m)),
    'index.html wires Agent button, modal, trace container, and scripts/agent.js'
  );
  DataManager.addSource('agent_ds', 'AgentSales', [
    { Region: 'North', Revenue: 100 },
    { Region: 'North', Revenue: 100 },
    { Region: 'South', Revenue: 250 },
  ]);
  global.App = { state: { activeSourceId: 'agent_ds', pages: [{ id: 'p_ag', name: 'Agent', widgets: [], filters: [], crossFilters: [] }], currentPageId: 'p_ag', settings: {} } };
  const localTrace = [];
  const localAgentRes = await AgentOrchestrator.run('clean duplicates, create KPI measure, analyze and verify', {
    forceLocal: true,
    onStep: (e) => localTrace.push(e)
  });
  assert(
    localAgentRes.ok && localAgentRes.mode === 'local' &&
    localTrace.some(t => t.phase === 'plan') &&
    localTrace.some(t => t.title.includes('profile_data')) &&
    localTrace.some(t => t.title.includes('dedupe')) &&
    localTrace.some(t => t.phase === 'verify') &&
    localTrace.some(t => t.phase === 'final') &&
    DataManager.getSource('agent_ds').data.length === 2,
    'AgentOrchestrator local autonomous loop profiles, deduplicates, measures, adds widgets, and verifies'
  );
  // LLM tool-calling loop (mocked fetch: step 1 tool_call -> step 2 final)
  const origAgentFetch = global.fetch;
  let llmCallCount = 0;
  try {
    global.fetch = async () => {
      llmCallCount++;
      const payload = llmCallCount === 1
        ? '{"thought":"Check sources first","tool":"list_sources","args":{}}'
        : '{"thought":"Done","final":"Verified loaded datasets."}';
      return { ok: true, async json() { return { choices: [{ message: { content: payload } }] }; } };
    };
    const llmAgentRes = await AgentOrchestrator.run('list datasets', { apiKey: 'test-key', provider: 'openai' });
    assert(
      llmAgentRes.ok && llmAgentRes.mode === 'llm' && llmCallCount === 2 &&
      llmAgentRes.trace.some(t => t.phase === 'tool_call' && t.title.includes('list_sources')) &&
      llmAgentRes.summary.includes('Verified loaded datasets.'),
      'AgentOrchestrator LLM loop executes tool calls, feeds observations back, and terminates on final'
    );
  } finally {
    global.fetch = origAgentFetch;
  }

  console.log('\n==============================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('==============================================');

  if (failed > 0) process.exit(1);
})();
